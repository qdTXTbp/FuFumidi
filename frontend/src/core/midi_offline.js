import { pedalRelease } from './viz.js';
import { playVoice, presetFromMode } from './synth.js';
import { activeVoice, SYNTH_MODELS, voiceSettings } from './synth_voice.js';
import { renderSongWithSf2 } from './sf2render.js';

export async function renderAudioBuffer(s, opts) {
  const sr = opts.rate || 44100;
  const scale = opts.scale || 1;
  const startSec = Math.max(0, opts.startSec || 0);
  const endSec = opts.endSec != null ? opts.endSec : (s.totalSec / scale);
  const segLen = Math.max(0, endSec - startSec);
  // Capture once for all render buckets, even if the workshop changes mid-job.
  const active = opts.voice || activeVoice();
  const mode = !opts.mode || opts.mode === 'auto' ? active.mode : opts.mode;
  const voice = mode === active.mode ? active : voiceSettings({mode});
  const TAIL = opts.tail == null ? Math.max(1.5,(voice.r || 0) + .01) : Math.min(15,Math.max(0,opts.tail));
  const totalLen = Math.max(1, Math.ceil((segLen + TAIL) * sr));
  // 当前播放使用 SF2 音色时，导出优先用同一音色离线渲染（与播放音色一致；
  // 此前恒用内置合成器渲染，导致导出与试听不符）。返回 null（内置音色）或失败时回退下方内置路径。
  if (!SYNTH_MODELS.includes(opts.mode)) try {
    const r = await renderSongWithSf2(s, { soundfont: opts.soundfont, tail: opts.tail, rate: sr, scale, startSec, endSec, onProgress: opts.onProgress, checkCancelled: opts.checkCancelled });
    opts.checkCancelled?.();
    if (r) return r;
  } catch (e) {
    opts.checkCancelled?.();
    if (opts.strictSoundfont) throw e;
    console.warn('[convert] SF2 离线渲染失败，回退内置合成器：', e && e.message || e);
  }
  const notes = [];
  const release = pedalRelease(s);
  for (const tr of s.tracks) {
    const presetName = presetFromMode(mode, tr.program, tr.isDrum);
    for (const n of tr.notes) {
      const t0 = s.baseSec(n.start) / scale - startSec;
      const e0 = s.baseSec(release ? release(n,tr) : n.end) / scale - startSec;
      if (n.muted || e0 <= 0 || t0 >= segLen) continue; // 与片段无交集
      if (e0 <= t0) continue;
      notes.push({ t: Math.max(0, t0), e: Math.min(e0,segLen), midi: n.midi, vel: n.vel, preset: presetName, bend:2 ** ((Number(n.bend) || 0) / 12), trk: tr.index });
    }
  }
  notes.sort((a, b) => a.t - b.t);
  if (!notes.length) {
    const ctx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(2, totalLen, sr);
    return await ctx.startRendering();
  }
  const BUCKET = 20, RELEASE = Math.max(.6, (voice.r || 0) + .01);
  const buckets = new Map();
  for (const n of notes) {
    const bi = Math.floor(n.t / BUCKET);
    let b = buckets.get(bi);
    if (!b) { b = { notes: [], minT: n.t, maxE: n.e }; buckets.set(bi, b); }
    b.notes.push(n);
    if (n.t < b.minT) b.minT = n.t;
    if (n.e > b.maxE) b.maxE = n.e;
  }
  const idxs = Array.from(buckets.keys()).sort((a, b) => a - b);
  const output = new AudioBuffer({length:totalLen,sampleRate:sr,numberOfChannels:2});
  for (let k = 0; k < idxs.length; k++) {
    const b = buckets.get(idxs[k]);
    const offSec = b.minT;
    const durSec = (b.maxE - b.minT) + RELEASE;
    const ctx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(2, Math.max(1, Math.ceil(durSec * sr)), sr);
    const master = ctx.createGain(); master.gain.value = 1; master.connect(ctx.destination);
    const tgs = [];
    for (let i = 0; i < s.tracks.length; i++) { const tg = ctx.createGain(); tg.gain.value = 1; tg.connect(master); tgs.push(tg); }
    const live = [];
    for (const n of b.notes) playVoice(ctx, n.t - offSec, n.midi, n.vel, n.preset, tgs[n.trk], n.e - offSec, live, n.bend, voice);
    const buf = await ctx.startRendering();
    opts.checkCancelled?.();
    mixInto(output,buf,offSec,1);
    buckets.delete(idxs[k]);
    opts.onProgress?.((k+1)/idxs.length);
  }
  return output;
}

export function mixInto(output,source,offSec,gainMul) {
  const off = Math.max(0, Math.round(offSec*output.sampleRate));
  const n = Math.min(source.length, output.length-off);
  for (let ch=0; ch<2; ch++) {
    const src = source.getChannelData(Math.min(ch,source.numberOfChannels-1));
    const dst = output.getChannelData(ch);
    if (gainMul === 1) {
      for (let k=0; k<n; k++) dst[off+k] += src[k];
    } else {
      for (let k=0; k<n; k++) dst[off+k] += src[k]*gainMul;
    }
  }
}
