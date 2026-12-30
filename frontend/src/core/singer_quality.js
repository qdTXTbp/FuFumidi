import { parseWav } from './phrase_render.js';
import { starterVowel } from './openutau_lyrics.js';

export const AUDITION_STEPS = 12;
export const RENDER_STEPS = 20;

export function diagnosticLyric(language) {
  // English ARPAbet banks recognise the interjection or its bare AH phoneme.
  if (language === 'en') return 'ah';
  return language === 'zh' ? 'la' : starterVowel(language);
}

// The first consonant is normally placed *before* the written beat. Only an
// isolated audition may add time. Shift the tempo/PIT alongside all notes on
// the engine's 480-tick grid, leaving the project and export clock untouched.
export function auditionWindow(request, fast = true) {
  const steps = request.params.steps || RENDER_STEPS;
  const lead = Math.round(.18 * request.bpm / 60 * 480) / 480;
  const shift = points => (points || []).map(p => ({ ...p, beat: p.beat + lead }));
  return {
    ...request,
    params: { ...request.params, steps: fast ? Math.min(AUDITION_STEPS, steps) : steps },
    notes: request.notes.map(n => ({ ...n, startBeat: n.startBeat + lead })),
    tempoMap: shift(request.tempoMap),
    pitchCurve: shift(request.pitchCurve),
  };
}

// Use a single playback gain for the whole audition. Include the full signal
// in each active 20 ms block (including zero crossings). Exclude digital silence
// and quiet pre/post-roll so pauses don't make the rest of a phrase louder.
export function previewLevel(bytes) {
  const { data, frames, sr } = parseWav(bytes);
  if (!frames) return .6;
  const span = Math.max(1, Math.round(sr / 50));
  let energy = 0, active = 0;
  for (let i = 0; i < frames; i += span) {
    const end = Math.min(frames, i + span);
    let block = 0;
    for (let j = i; j < end; j++) block += data[j] * data[j];
    if (block > .00001 * (end - i)) {
      energy += block;
      active += end - i;
    }
  }
  return active ? Math.min(1, .075 / Math.sqrt(energy / active)) : .6;
}

// Prevent a hot floating-point stereo mix from being hard-clipped by PCM16
// conversion. Both channels share one gain, so dynamics and panning survive.
// Only an offline export buffer may be passed here, never a transport lane.
export function protectMix(buffer) {
  const channels = Array.from({length: buffer.numberOfChannels}, (_, i) => buffer.getChannelData(i));
  let peak = 0;
  for (const samples of channels) {
    for (let i = 0; i < samples.length; i++) {
      if (!Number.isFinite(samples[i])) throw Error('渲染音频无效，请重新渲染');
      peak = Math.max(peak, Math.abs(samples[i]));
    }
  }
  if (peak <= 1) return 1;
  const gain = .98 / peak;
  for (const samples of channels) {
    for (let i = 0; i < samples.length; i++) samples[i] *= gain;
  }
  return gain;
}
