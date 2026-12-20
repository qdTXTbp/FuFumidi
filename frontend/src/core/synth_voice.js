// Shared by the live engine, the Soundfont workshop and offline jobs. Only
// settings are persistent. Per-context oscillators and waves are never shared.
const defaults = {
  wavetable:{ a:.035, d:.26, s:.64, r:.4, brightness:.58 },
  pluck:{ a:.001, d:.48, s:.43, r:.24, brightness:.73 },
  fm:{ a:.003, d:.45, s:.3, r:.28, brightness:.62 },
  subtractive:{ a:.012, d:.23, s:.52, r:.18, brightness:.55 },
};
export const SYNTH_MODELS = Object.freeze(Object.keys(defaults));
const key = 'fufumidi_builtin_voice_v1';
let active = null;
const bound = (value,min,max,fallback) => Number.isFinite(value) ? Math.min(max,Math.max(min,value)) : fallback;

export function voiceSettings(input) {
  const mode = input?.mode;
  if (!SYNTH_MODELS.includes(mode)) return { mode:'auto' };
  const d = defaults[mode];
  return {
    mode,
    a:bound(input.a,.001,2,d.a),
    d:bound(input.d,.001,3,d.d),
    s:bound(input.s,0,1,d.s),
    r:bound(input.r,.005,3,d.r),
    brightness:bound(input.brightness,0,1,d.brightness),
  };
}

export function activeVoice() {
  if (active) return active;
  let saved;
  try { saved = JSON.parse(localStorage.getItem(key)); } catch {}
  return active = Object.freeze(voiceSettings(saved));
}

export function setActiveVoice(input) {
  active = Object.freeze(voiceSettings(input));
  try { localStorage.setItem(key,JSON.stringify(active)); return true; }
  catch { return false; }
}

// Cache harmonic tables by context and brightness. PeriodicWave uses the
// browser's band-limited tables at different pitches, including high notes.
const tables = new WeakMap();
function wave(ctx, brightness) {
  let map = tables.get(ctx);
  if (!map) tables.set(ctx,map = new Map());
  const index = Math.round(brightness * 100);
  if (!map.has(index)) {
    const real = new Float32Array(65);
    const imag = new Float32Array(65);
    const blend = index / 100;
    for (let n = 1; n < imag.length; n++) {
      const warm = (n % 2 ? 1 : .18) / (n * n);
      const bright = (n % 3 ? .82 : 1.4) / n;
      imag[n] = warm * (1 - blend) + bright * blend;
    }
    if (map.size === 8) map.delete(map.keys().next().value);
    map.set(index,ctx.createPeriodicWave(real,imag));
  }
  return map.get(index);
}

// A seeded Karplus–Strong string. A symmetric damping filter keeps the loop
// delay integral. Root pitches are spaced one octave apart so the total cache
// remains bounded even under pitch automation and dense chords.
const strings = new WeakMap();
function stringVoice(ctx, freq) {
  const sr = 24000;
  const octave = Math.min(9,Math.max(1,Math.round(Math.log2(freq / 8.1757989156))));
  const period = Math.max(5, Math.round(sr / (8.1757989156 * 2 ** octave)));
  let map = strings.get(ctx);
  if (!map) strings.set(ctx,map = new Map());
  if (!map.has(period)) {
    const buf = ctx.createBuffer(1,sr * 5,sr);
    const data = buf.getChannelData(0);
    let seed = 109 + period, mean = 0;
    for (let i = 0; i < period; ++i) {
      seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
      data[i] = seed / 2147483648 - 1;
      mean += data[i];
    }
    const loss = Math.exp(-1.65 * period / sr);
    // Keep the fundamental strong, and the excitation free of DC.
    for (let i = 0; i < period; ++i)
      data[i] = .5 * (data[i] - mean / period) + .5 * Math.sin(2 * Math.PI * i / period);
    const damping = Math.min(.22, .00007 * period * period);
    for (let i = period; i < data.length; ++i) {
      const j = i - period;
      data[i] = loss * ((1 - damping * 2) * data[j] + damping *
        (data[j ? j - 1 : period - 1] + data[j + 1]));
    }
    map.set(period,buf);
  }
  const source = ctx.createBufferSource();
  source.buffer = map.get(period);
  source.playbackRate.value = freq * period / sr;
  return source;
}

export function modelVoice(ctx, time, freq, out, voice, register) {
  const b = voice.brightness;
  const osc = (type,hz) => {
    const node = ctx.createOscillator();
    node.frequency.value = hz;
    if (type === 'wavetable') node.setPeriodicWave(wave(ctx,b));
    else node.type = type;
    node.start(time);
    register(node);
    return node;
  };
  if (voice.mode === 'wavetable') {
    osc('wavetable',freq).connect(out);
    return;
  }
  if (voice.mode === 'fm') {
    const carrier = osc('sine',freq);
    const depth = ctx.createGain();
    const deviation = Math.min(freq * (b * 5 + .1), Math.max(0,ctx.sampleRate * .44 - 3 * freq));
    depth.gain.setValueAtTime(deviation,time);
    depth.gain.linearRampToValueAtTime(deviation * .085,time + voice.a + voice.d);
    osc('sine',Math.min(ctx.sampleRate * .45, freq * 2)).connect(depth);
    depth.connect(carrier.frequency);
    carrier.connect(out);
    return;
  }
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  const cutoff = h => Math.min(ctx.sampleRate * .44, freq * (1.1 + h) + 150);
  filter.frequency.setValueAtTime(cutoff(18 * b), time);
  filter.Q.value = .65;
  filter.connect(out);
  if (voice.mode === 'pluck') {
    const string = stringVoice(ctx,freq);
    string.connect(filter);
    string.start(time);
    register(string);
    return;
  }
  filter.frequency.exponentialRampToValueAtTime(cutoff(3 * b), time + voice.a + voice.d);
  const detune = ctx.createGain();
  detune.gain.value = .32;
  osc('square',freq * .996).connect(detune);
  detune.connect(filter);
  osc('sawtooth',freq).connect(filter);
}
