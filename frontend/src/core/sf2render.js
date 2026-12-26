// ============================================================
// SF2 离线渲染：用当前音色工坊所选 SF2 音色把整曲渲染为 AudioBuffer，
// 供转换导出（WAV / 视频）使用——保证导出音频与播放音色一致。
// 此前导出恒用内置合成器（playVoice 预设），与播放时的 SF2 音色不符。
//
// 实现：js-synthesizer 的主线程 Synthesizer（非 worklet）+ libfluidsynth WASM，
// 在音符和控制器事件处切块，单块最多 2048 帧，定时让出主线程。
// 通道/音色映射与 synth.noteOn 的 SF2 路径一致（逐音符用文件真实通道与 program/bank）。
// ============================================================
import { SF2_SYNTH_SETTINGS, indexSf2Presets, resolveSf2Bank } from './synth.js';
import { t } from './i18n.js';

let _libLoading = null;     // js-synthesizer.min.js + libfluidsynth 胶水（主线程）
let _renderSyn = null;      // 常驻离线合成器（同一 SF2/采样率重复导出免重载）
let _renderSynKey = '';

function loadScript(src) {
  return new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve(true);
    s.onerror = () => resolve(false);
    document.head.appendChild(s);
  });
}

async function ensureLib() {
  const w = window || {};
  if (w.JSSynth && w.Module) return true;
  if (!_libLoading) {
    _libLoading = (async () => {
      if (!w.JSSynth) {
        const ok = await loadScript('./vendor/js-synth/js-synthesizer.min.js');
        if (!ok || !(window || {}).JSSynth) throw new Error(t('js-synthesizer 脚本加载失败'));
      }
      if (!(window || {}).Module) {
        const ok = await loadScript('./vendor/js-synth/libfluidsynth-2.4.6-with-libsndfile.js');
        if (!ok || !(window || {}).Module) throw new Error(t('libfluidsynth 运行时加载失败'));
      }
      return true;
    })().catch((e) => { _libLoading = null; throw e; });
  }
  return _libLoading;
}

// 读取 .sf2 内容：与 synth.js 的 _readSf2Buffer 相同的解析规则
async function readSf2Buffer(source) {
  const isRel = source === 'web:generaluser' || (typeof source === 'string' && (source[0] === '.' || source[0] === '/'));
  if (isRel) {
    const paths = source === 'web:generaluser'
      ? ['../vendor/soundfonts/GeneralUser.sf2', './vendor/soundfonts/GeneralUser.sf2']
      : [source];
    for (const p of paths) {
      try { const res = await fetch(p); if (res.ok) return await res.arrayBuffer(); } catch (e) {}
    }
    return null;
  }
  const bridge = (typeof window !== 'undefined') ? window.fuBridge : null;
  if (bridge && bridge.readSoundFont) {
    try { const ab = await bridge.readSoundFont(source); return ab || null; } catch (e) { return null; }
  }
  try { const res = await fetch(source); if (res.ok) return await res.arrayBuffer(); } catch (e) { return null; }
}

async function ensureRenderSynth(source, sampleRate) {
  const key = source + '|' + sampleRate;
  if (_renderSyn && _renderSynKey === key) return _renderSyn;
  await ensureLib();
  const JSSynth = (window || {}).JSSynth;
  if (!JSSynth || !JSSynth.Synthesizer) throw new Error(t('JSSynth.Synthesizer 不可用'));
  await JSSynth.waitForReady();
  const buf = await readSf2Buffer(source);
  if (!buf) throw new Error(t('无法读取音色文件'));
  if (_renderSyn) { try { _renderSyn.close(); } catch (e) {} _renderSyn = null; }
  const syn = new JSSynth.Synthesizer();
  syn.init(sampleRate, SF2_SYNTH_SETTINGS);
  await syn.loadSFont(new Uint8Array(buf));
  // 库里实际存在的 (bank, preset)：导出时与实时回放采用同一套「缺库退回 0 号库」规则
  syn.__presets = indexSf2Presets(buf);
  _renderSyn = syn;
  _renderSynKey = key;
  return syn;
}

// 当前生效的 SF2 来源（'internal' / 空返回 null）
export function activeSf2Source() {
  let v = null;
  try { v = window.__fufumidi_activeSoundfont || localStorage.getItem('fufumidi_soundfont') || null; } catch (e) { v = window.__fufumidi_activeSoundfont || null; }
  if (!v || v === 'internal') return null;
  return v;
}

// 整曲离线渲染 → AudioBuffer（2 通道）。opts:
//   rate 采样率 | scale 速度倍率 | startSec/endSec 导出切片（秒，归一化到片段起点）
//   onProgress(0..1) 进度回调
// 返回 null 表示当前未使用 SF2（调用方回退内置合成器渲染路径）
// The render synth has mutable channel state. Yield between blocks without
// allowing another export to reset the synth in the middle of the first one.
let renderQueue = Promise.resolve();
export function renderSongWithSf2(song, opts = {}) {
  const task = renderQueue.then(() => renderExclusive(song,opts));
  renderQueue = task.then(()=>undefined,()=>undefined);
  return task;
}
async function renderExclusive(song, opts) {
  opts.checkCancelled?.();
  const source = opts.soundfont === undefined ? activeSf2Source() : opts.soundfont;
  if (!source || !song) return null;
  const sr = opts.rate || 44100;
  const scale = opts.scale || 1;
  const startSec = Math.max(0, opts.startSec || 0);
  const endSec = opts.endSec != null ? opts.endSec : (song.totalSec / scale);
  const segLen = Math.max(0, endSec - startSec);
  const TAIL = opts.tail == null ? 1.5 : Math.min(15,Math.max(0,opts.tail));
  const totalLen = Math.max(1, Math.ceil((segLen + TAIL) * sr));

  const syn = await ensureRenderSynth(source, sr);
  opts.checkCancelled?.();
  try { syn.midiSystemReset ? syn.midiSystemReset() : syn.reset(); } catch (e) {}

  // 音符事件（与 synth.noteOn 的 SF2 路径相同的通道/音色映射）：
  // 通道取「音符自己的通道」，音色/音色库取「该通道在该时刻」的状态（中途换音色同样生效）。
  const evs = [];
  const chanState = song.chanStateAt;
  for (const tr of song.tracks) {
    for (const n of tr.notes) {
      const ch = n.ch != null ? n.ch : (tr.ch != null ? tr.ch : 0);
      const s = chanState ? chanState(ch, n.start) : null;
      const t0 = song.baseSec(n.start) / scale - startSec;
      const e0 = song.baseSec(n.end) / scale - startSec;
      if (n.muted || e0 <= 0 || t0 >= segLen) continue;
      if (e0 <= t0) continue;
      evs.push({
        t: Math.max(0, t0), on: 1, key: n.midi, vel: n.vel, ch,
        isDrum: ch === 9 || (s && s.bank === 127),   // ch9 或 XG/GS 的 Bank MSB=127 鼓通道
        prog: s && s.program != null ? s.program : (tr.program || 0),
        bank: s ? (s.bank || 0) : 0,
      });
      evs.push({ t: Math.max(0, Math.min(segLen,e0)), on: 0, key: n.midi, ch });
    }
  }
  // 通道事件（CC / 弯音）：与实时回放同一套处理（见 player.prepare）。它们是通道状态，
  // 所以片段起点之前的记录会被压到 0 秒按序补发，等于给出这个片段的初始通道状态。
  // 库号 CC0/CC32 除外（音色库由上面的逐音符映射处理）。
  for (const tr of song.tracks) {
    for (const c of (tr.ccs || [])) {
      if (!c || c.cc == null || c.ch == null || c.cc === 0 || c.cc === 32) continue;
      const time = song.baseSec(c.tick || 0) / scale - startSec;
      if (time >= segLen) continue;
      evs.push({ t: Math.max(0,time), kind: 'cc', ch: c.ch, cc: c.cc, val: c.cv });
    }
    for (const e of (tr.events || [])) {
      if (e.type !== 'bend' || e.ch == null) continue;
      const time = song.baseSec(e.tick || 0) / scale - startSec;
      if (time >= segLen) continue;
      evs.push({ t: Math.max(0,time), kind: 'bend', ch: e.ch, val: e.val });
    }
  }
  for (let ch=0; ch<16; ch++) evs.push({t:segLen,kind:'cc',ch,cc:64,val:0});
  for (const event of evs) event.frame = Math.round(event.t*sr);
  const priority = e => e.kind ? 0 : e.on ? 2 : 1;
  evs.sort((a,b) => a.frame-b.frame || a.t-b.t || priority(a)-priority(b));

  const BLOCK = 2048;
  const octx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(2, 1, sr);
  const out = octx.createBuffer(2, totalLen, sr);
  const outL = out.getChannelData(0), outR = out.getChannelData(1);
  let lastYield = performance.now();
  const drumCh = new Set();          // 已设为鼓组的通道
  const chProg = [], chBank = [];    // 各通道当前的 program / 音色库（仅在变化时下发）
  let pos = 0, ei = 0, lastP = 0;
  while (pos < totalLen) {
    while (ei < evs.length && evs[ei].frame <= pos) {
      const e = evs[ei++];
      try {
        if (e.kind === 'cc') { syn.midiControl(e.ch, e.cc, e.val); continue; }
        if (e.kind === 'bend') { syn.midiPitchBend(e.ch, e.val); continue; }
        if (e.on) {
          if (e.isDrum) {
            if (!drumCh.has(e.ch)) { syn.midiSetChannelType(e.ch, true); drumCh.add(e.ch); }
          } else {
            const { bank, prog } = resolveSf2Bank(syn.__presets, e.bank, e.prog);
            // 与实时播放同一规则：切库后必须重发一次 program change，否则 bank 不生效
            // （CC0 只改库号，下一个 PC 才真正换预设；prog 数值没变时会被缓存判断吞掉）。
            if (chBank[e.ch] !== bank) { syn.midiControl(e.ch, 0, bank); chBank[e.ch] = bank; chProg[e.ch] = undefined; }
            if (chProg[e.ch] !== prog) { syn.midiProgramChange(e.ch, prog); chProg[e.ch] = prog; }
          }
          syn.midiNoteOn(e.ch, e.key, e.vel);
        } else {
          syn.midiNoteOff(e.ch, e.key);
        }
      } catch (err) {}
    }
    // render() 无返回值（失败经异常抛出），直接渲染到切片视图
    const next = Math.min(pos + BLOCK,totalLen,evs[ei]?.frame ?? totalLen);
    syn.render([outL.subarray(pos, next), outR.subarray(pos, next)]);
    if (performance.now()-lastYield >= 32) {
      await new Promise(resolve=>setTimeout(resolve,0));
      opts.checkCancelled?.();
      lastYield = performance.now();
    }
    pos = next;
    if (opts.onProgress) {
      const p = pos / totalLen;
      if (p - lastP >= 0.02) { lastP = p; try { opts.onProgress(p); } catch (e) {} }
    }
  }

  return out;
}
