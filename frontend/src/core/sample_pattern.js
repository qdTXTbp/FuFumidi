// Audio stays in its original file. Only slice positions (ms) and musical
// trigger positions (beats) belong in the project and undo history.
import { phraseClock } from './tempo_clock.js';
import { sampleMidiOptions } from './sample_midi.js';

export const MAX_SLICES = 16;
export const MAX_STEPS = 64;
export const STEP_SIZES = [0.125, 0.25, 1 / 3, 0.5, 1, 2, 4];
const clamp = (n, lo, hi, fallback) => Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
const integer = (n, lo, hi, fallback) => Math.round(clamp(n, lo, hi, fallback));

export function normalizeSamplePattern(input, durationMs) {
  const x = input && typeof input === 'object' ? input : {};
  const limit = clamp(durationMs, 0, Number.MAX_SAFE_INTEGER, 0);
  const min = Math.min(1, limit);
  const fromMs = clamp(x.fromMs, 0, limit - min, 0);
  const toMs = clamp(x.toMs, fromMs + min, limit, Math.min(limit, fromMs + 2000));
  const cuts = [];
  if (Array.isArray(x.cuts)) {
    const sorted = x.cuts.slice(0, MAX_SLICES - 1).filter(Number.isFinite).sort((a, b) => a - b);
    for (const ms of sorted) {
      if (ms >= (cuts.at(-1) ?? fromMs) + 1 && ms <= toMs - 1) cuts.push(ms);
    }
  }
  const steps = Array.isArray(x.steps) && x.steps.length
    ? x.steps.slice(0, MAX_STEPS).map(s => ({
      pad: Number.isInteger(s?.pad) && s.pad >= 0 && s.pad <= cuts.length ? s.pad : -1,
      pitch: integer(s?.pitch, -24, 24, 0),
    }))
    : [0, 0, 0, 0].map(pad => ({ pad, pitch:0 }));
  return {
    fromMs, toMs, cuts, steps,
    stepBeats: STEP_SIZES.includes(x.stepBeats) ? x.stepBeats : .5,
    startBeat: clamp(x.startBeat, 0, 100000, 0),
    repeats: integer(x.repeats, 1, 32, 1),
    pitch: integer(x.pitch, -24, 24, 0),
    gainDb: clamp(x.gainDb, -48, 6, 0),
    fadeIn: clamp(x.fadeIn, 0, 500, 3),
    fadeOut: clamp(x.fadeOut, 0, 500, 5),
    reverse: x.reverse === true,
    fit: x.fit === true,
    ...(x.midi && typeof x.midi === 'object' ? {midi:sampleMidiOptions(x.midi,cuts.length+1)} : {}),
    // A project keeps timing edits only. Reopening requires an explicit file
    // selection, so projects cannot read or play arbitrary local video paths.
    ...(x.video && typeof x.video === 'object' ? { video:{
      offsetMs:clamp(x.video.offsetMs,-86400000,86400000,0),
      pads:Array.from({length:cuts.length + 1},(_,i) => {
        const pad = x.video.pads?.[i];
        return {
          startMs:clamp(pad?.startMs,0,86400000,null),
          speed:clamp(pad?.speed,.125,8,1),
          freeze:pad?.freeze === true,
        };
      }),
    }} : {}),

  };
}

// A local energy rise suggests a cut. Look at every channel so a right-only
// transient is retained. Snap the cut to the quietest nearby sample.
export function slicePoints(buffer, fromMs, toMs, count, transients = false) {
  const sr = buffer.sampleRate;
  const left = Math.max(0, Math.round(fromMs * sr / 1000));
  const end = Math.min(buffer.length, Math.round(toMs * sr / 1000));
  const n = integer(count, 1, MAX_SLICES, 4);
  if (end <= left || n === 1) return [];
  const span = end - left;
  const channels = Array.from({length: buffer.numberOfChannels}, (_, i) => buffer.getChannelData(i));
  const peaks = [];
  if (transients) {
    const hop = Math.max(1, Math.round(sr * .008));
    let prev = 0;
    for (let i = left; i < end; i += hop) {
      let power = 0;
      for (const data of channels) {
        for (let j = i; j < Math.min(i + hop, end); j += 3) power += data[j] * data[j];
      }
      const rise = power - prev;
      if (prev > 0 || i > left) {
        if (rise > .01 && rise > prev * .4) peaks.push({ i, rise });
      }
      prev = power;
    }
  }
  const cuts = [];
  const gap = Math.min(span / (2 * n), sr * .04);
  for (const { i } of peaks.sort((a, b) => b.rise - a.rise)) {
    if (i - left < gap || end - i < gap || cuts.some(x => Math.abs(x - i) < gap)) continue;
    cuts.push(i);
    if (cuts.length === n - 1) break;
  }
  if (!cuts.length && !transients) {
    for (let j = 1; j < n; j++) cuts.push(Math.round(left + span * j / n));
  }
  const radius = Math.min(Math.floor(gap / 3), Math.round(sr * .002));
  return cuts.sort((a, b) => a - b).map(i => {
    let best = i, bestLevel = Infinity;
    for (let j = i - radius; j <= i + radius; j++) {
      let level = Math.abs(j - i) * 1e-7;
      for (const data of channels) level += Math.abs(data[j]);
      if (level < bestLevel) { bestLevel = level; best = j; }
    }
    return best * 1000 / sr;
  });
}

// Insert a boundary without changing the identity of later pads.
export function splitSample(p, ms) {
  const edges = [p.fromMs, ...p.cuts, p.toMs];
  const pad = edges.findIndex((v, i) => ms >= v + 1 && ms <= edges[i + 1] - 1);
  if (pad < 0 || p.cuts.length >= MAX_SLICES - 1) return null;
  const cuts = p.cuts.slice();
  cuts.splice(pad, 0, ms);
  const patch = { cuts, steps: p.steps.map(s => s.pad > pad ? { ...s, pad:s.pad + 1 } : s) };
  if (p.midi && p.midi.pad > pad) patch.midi = {...p.midi,pad:p.midi.pad+1};
  if (p.video) {
    const pads = p.video.pads.slice();
    const prev = pads[pad];
    pads.splice(pad + 1,0,{ ...prev, startMs:prev.startMs == null ? null
      : prev.startMs + (prev.freeze ? 0 : (ms - edges[pad]) * prev.speed) });
    patch.video = { ...p.video,pads };
  }
  return patch;
}

// Bounded overview work even at high source rates.
export function samplePeaks(buffer, width = 640) {
  const channels = Array.from({length:buffer.numberOfChannels}, (_, i) => buffer.getChannelData(i));
  const scale = buffer.length / width;
  const stride = Math.max(1, Math.floor(scale / 512));
  let path = '';
  for (let x = 0; x < width; x++) {
    let peak = 0;
    const stop = (x + 1) * scale;
    for (const data of channels) {
      for (let i = Math.floor(x * scale); i < stop; i += stride)
        peak = Math.max(peak, Math.abs(data[i]));
    }
    const h = Math.max(1, Math.min(39, Math.round(peak * 39)));
    path += 'M' + x + ' ' + (40 - h) + 'v' + (2 * h);
  }
  return path;
}

// All starts are mapped independently through the tempo map. Summing rounded
// grid lengths would drift over long repetitions and at mid-step tempo changes.
export function samplePlan(pattern, durationMs, bpm, tempoMap) {
  const p = normalizeSamplePattern(pattern, durationMs);
  const clock = phraseClock(bpm, tempoMap);
  const edges = [p.fromMs, ...p.cuts, p.toMs];
  const events = [];
  const count = p.steps.length * p.repeats;
  const ticks = [];
  for (let i = 0; i < count; ++i) {
    const startBeat = p.startBeat + i * p.stepBeats;
    const start = clock(startBeat);
    const span = clock(startBeat + p.stepBeats) - start;
    ticks.push(start);
    const { pad, pitch } = p.steps[i % p.steps.length];
    if (pad < 0 || !(edges[pad + 1] > edges[pad])) continue;
    const speed = 2 ** (clamp(p.pitch + pitch, -24, 24, 0) / 12);
    const offset = edges[pad] / 1000;
    const source = edges[pad + 1] / 1000 - offset;
    const length = p.fit ? span : Math.min(span, source / speed);
    if (length > 0) events.push({ pad, index:i, start, length, offset, source, speed });
  }
  return { pattern:p, events, ticks, start:clock(p.startBeat),
    end:clock(p.startBeat + count * p.stepBeats) };
}

export function sampleOutputFrames(plan, rate, preview = false) {
  const seconds = preview ? plan.end - plan.start : plan.end;
  const frames = Math.round(seconds * rate);
  // Bound the stereo float buffers and the contiguous save-copy IPC payload.
  if (!Number.isSafeInteger(frames) || frames < 1 || frames > 16 * 1024 * 1024)
    throw new RangeError('sample-size');
  return frames;
}
