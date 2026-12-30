'use strict';
const {inspect, unchanged} = require('./audio-probe');

const HZ = 48000;
const samples = sec => Math.round(sec * HZ);

// Keep atempo inside its overlap-add range. Each stage needs a half-window of
// silence to avoid advancing sharp attacks after rests. The extra preroll and
// tail let the first/last windows settle without reading past CUE boundaries.
function tempoFilters(rate) {
  if (rate === 1) return [];
  const factors = rate < .5 ? [.5, 2 * rate] : rate > 2 ? [2, rate / 2] : [rate];
  // Shorten the WSOLA window at extreme ratios. asetrate only relabels
  // samples, paired here to preserve pitch, sample count and bandwidth.
  const divisor = rate < .5 ? 4 : rate <= .65 || rate > 2 ? 2 : 1;
  const filters = ['adelay=4096S:all=1', 'apad=pad_len=4096'];
  if (divisor > 1) filters.push('asetrate=' + (HZ / divisor));
  for (const factor of factors) {
    filters.push('adelay=' + (1024 / divisor) + 'S:all=1', 'atempo=' + factor);
  }
  if (divisor > 1) filters.push('asetrate=' + HZ);
  filters.push('atrim=start_sample=' + Math.round(4096 / rate));
  return filters;
}

function audioWindow(row, {startSec = 0, rate = 1}, duration) {
  const cue = row.startSec ?? 0;
  const first = samples(cue + startSec);
  const count = samples(duration);
  // Only an explicit CUE end can shorten this window. Container durations
  // are sometimes rounded or estimated. Let the decoder reach the actual EOF.
  const end = Math.min(row.endSec == null ? Infinity : samples(row.endSec),
    first + Math.max(1, samples(duration * rate)));
  if (!Number.isFinite(cue) || cue < 0 || !Number.isSafeInteger(first) ||
      !Number.isSafeInteger(end) || first >= end || !Number.isSafeInteger(count) || count < 1 ||
      (Number.isFinite(row.duration) && startSec >= row.duration)) throw Error('AUDIO_RANGE');

  // Indexed PCM and FLAC can seek cheaply. Leave a whole second of preroll
  // for resampling. VBR/primed codecs are decoded from the same origin as
  // analysis, so demuxer seeks cannot introduce a variable leading delay.
  const seekable = (row.container === 'flac' && row.codec === 'flac') ||
    (['wav', 'aiff', 'caf'].includes(row.container) && /^pcm_/.test(row.codec));
  const seekSec = seekable ? Math.max(0, Math.floor(first / HZ) - 1) : 0;
  const skip = seekSec * HZ;
  const filter = [
    'aresample=' + HZ,
    'atrim=start_sample=' + (first - skip) + ':end_sample=' + (end - skip),
    'asetpts=N/SR/TB',
    ...tempoFilters(rate),
    'apad=whole_len=' + count, 'atrim=end_sample=' + count, 'asetpts=N/SR/TB',
  ].join(',');
  return {filter, seekSec};
}

async function localAudioInput(library, opts, signal) {
  const {localAudio, duration, fps} = opts;
  if (!localAudio || typeof localAudio !== 'object' ||
      Object.keys(localAudio).some(k => !['id', 'startSec', 'rate'].includes(k)) ||
      opts.audio != null || opts.audioOffset != null) throw Error('AUDIO_SOURCE');
  const {id, startSec = 0, rate = 1} = localAudio;
  if (typeof id !== 'string' || !/^[\w:-]{1,128}$/.test(id)) throw Error('AUDIO_ID');
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(fps) || fps < 1 || fps > 240 ||
      !Number.isFinite(startSec) || startSec < 0 ||
      !Number.isFinite(rate) || rate < .25 || rate > 4) throw Error('AUDIO_RANGE');
  if (!library?.source || !library.probe?.processAudio) throw Error('AUDIO_UNAVAILABLE');
  signal.throwIfAborted();
  const row = await library.source(id);
  if (!row || row.id !== id) throw Error('AUDIO_MISSING');
  const source = await inspect(row.path);
  if (row.size != null && !unchanged(row, source)) throw Error('AUDIO_CHANGED');
  const {filter, seekSec} = audioWindow(row, localAudio, duration);
  signal.throwIfAborted();
  return {
    // processAudio opens input 0 under its protocol and demuxer allowlists.
    // Explicit maps prevent an embedded cover or captured browser audio from
    // replacing the rendered picture or getting mixed into the soundtrack.
    args: ['-map', '1:v:0', '-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1',
      '-sn', '-dn', '-af', filter, '-ar', String(HZ), '-ac', '2', '-c:a', 'aac', '-b:a', '256k',
      // Keep the encoder's negative priming packet and signal the exact
      // playback start through an MP4 edit list. No second 1024-sample trim.
      '-use_editlist', '1', '-movie_timescale', String(HZ)],
    async mux(args) {
      await library.probe.processAudio(source.path, args, {signal, seekSec, timeout: 1800000});
      signal.throwIfAborted();
      if (!unchanged(source, await inspect(source.path))) throw Error('AUDIO_CHANGED');
    },
  };
}

module.exports = {localAudioInput};
