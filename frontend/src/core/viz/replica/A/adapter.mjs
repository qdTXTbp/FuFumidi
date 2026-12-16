/* ============================================================
 * FuFumidi 7.0 · A 包适配层（Replica A / 镜头与落点精修）
 * ------------------------------------------------------------
 * 把 FuFumidi 现有曲目文档（core/midi.js buildSong 的产物：
 * currentSong.song，tick 域、tracks[].notes[]、tempoMap[]、baseSec()）
 * 映射成 A renderer 的输入（秒域、pitch/velocity 0–1、tempoMap[{time,bpm}]），
 * 并提供带 resize / seek / destroy 的宿主控制器。
 *
 * 本文件只依赖 ./orchestra.mjs；不访问 DOM、网络或音频，不改全局状态。
 * 原样保留的 A renderer 见 ./orchestra.mjs（sha256 fdf57b31…6459）。
 * ============================================================ */
import { prepareOrchestraSong, drawOrchestra, createOrchestra } from './orchestra.mjs';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const numOrNull = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));

/** 当前曲目条目（app.currentSong = { id, name, song: {...} }）或裸 song 文档 → 裸 song 文档。 */
function unwrapSong(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return { doc: null, wrapperName: '' };
  const inner = source.song;
  if (inner && typeof inner === 'object' && !Array.isArray(inner) &&
      (Array.isArray(inner.tracks) || Array.isArray(inner.tempoMap) || typeof inner.baseSec === 'function' ||
       inner.tpb != null || Array.isArray(inner.notes))) {
    return { doc: inner, wrapperName: typeof source.name === 'string' ? source.name : '' };
  }
  return { doc: source, wrapperName: '' };
}

/* ---------------- tick → 秒 ----------------
 * 真实 song 文档带 baseSec(tick)（tempoMap 展开 + SMPTE 的权威换算，与 player 同源）。
 * 序列化/手写的曲目可能没有这个函数：按 tpb + tempoMap[].tick/us 积分兜底。
 * 不静默把 tick 当秒。 */
function makeTickToSec(song) {
  if (typeof song.baseSec === 'function') {
    return (tick) => { const t = Number(song.baseSec(tick)); return Number.isFinite(t) ? t : 0; };
  }
  const tpb = numOrNull(song.tpb) > 0 ? Number(song.tpb) : 480;
  const smpte = song.smpte;
  if (smpte && numOrNull(smpte.fps) > 0 && numOrNull(smpte.ticksPerFrame) > 0) {
    const perSec = Number(smpte.fps) * Number(smpte.ticksPerFrame);
    return (tick) => (Number(tick) || 0) / perSec;
  }
  const raw = Array.isArray(song.tempoMap) ? song.tempoMap : [];
  const rawSegs = [];
  for (const e of raw) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
    const tick = numOrNull(e.tick), us = numOrNull(e.us ?? e.microsecondsPerQuarter);
    if (tick == null || tick < 0 || us == null || us <= 0) continue;
    rawSegs.push({ tick, us });
  }
  if (rawSegs.length) {
    rawSegs.sort((a, b) => a.tick - b.tick);
    const segs = [];
    for (const s of rawSegs) {
      if (segs.length && s.tick === segs[segs.length - 1].tick) segs[segs.length - 1].us = s.us;
      else segs.push({ tick: s.tick, us: s.us });
    }
    if (segs[0].tick > 0) segs.unshift({ tick: 0, us: numOrNull(song.initialBpm) > 0 ? 60e6 / Number(song.initialBpm) : 500000 });
    segs[0].sec = 0;
    for (let i = 1; i < segs.length; i++) {
      segs[i].sec = segs[i - 1].sec + (segs[i].tick - segs[i - 1].tick) * segs[i - 1].us / 1e6 / tpb;
    }
    return (tick) => {
      const t = Number(tick);
      if (!Number.isFinite(t)) return 0;
      let lo = 0, hi = segs.length;
      while (lo + 1 < hi) { const m = (lo + hi) >> 1; if (segs[m].tick <= t) lo = m; else hi = m; }
      const s = t >= segs[0].tick ? segs[lo] : { tick: 0, us: segs[0].us, sec: 0 };
      return s.sec + (t - s.tick) * s.us / 1e6 / tpb;
    };
  }
  const bpm = numOrNull(song.initialBpm) > 0 ? Number(song.initialBpm) : (numOrNull(song.bpm) > 0 ? Number(song.bpm) : 120);
  return (tick) => (Number(tick) || 0) * 60 / (bpm * tpb);
}

function bpmOfEntry(e) {
  if (Array.isArray(e)) return numOrNull(e[1]);
  const us = numOrNull(e.us ?? e.microsecondsPerQuarter);
  if (us != null && us > 0) return 60000000 / us;
  return numOrNull(e.bpm);
}

/* FuFumidi tempoMap = [{ tick, us, sec }]（us = 每四分音符微秒数，tick 域）。
 * 输出 A 需要的 [{ time(秒), bpm }]。建曲时若缺 baseSec 则用上面的积分。 */
function mapTempoMap(song, tickToSec) {
  const list = Array.isArray(song.tempoMap) ? song.tempoMap : (Array.isArray(song.tempos) ? song.tempos : []);
  const byTime = new Map();
  const initial = numOrNull(song.initialBpm) > 0 ? Number(song.initialBpm)
    : (numOrNull(song.bpm) > 0 ? Number(song.bpm) : 120);
  byTime.set(0, initial);
  for (const e of list) {
    if (!e) continue;
    let time = null, bpm = null;
    if (Array.isArray(e)) { time = numOrNull(e[0]); bpm = numOrNull(e[1]); }
    else if (typeof e === 'object') {
      bpm = bpmOfEntry(e);
      const tick = numOrNull(e.tick);
      if (tick != null) time = tickToSec(tick);
      else time = numOrNull(e.time ?? e.start ?? e.startSec ?? e.seconds ?? e.sec);
    }
    if (time == null || !Number.isFinite(time) || time < 0 || bpm == null || !(bpm > 0)) continue;
    byTime.set(time, bpm);
  }
  return [...byTime.entries()].sort((a, b) => a[0] - b[0]).map(([time, bpm]) => ({ time, bpm }));
}

function trackChannel(v) { const n = numOrNull(v); return n == null ? null : clamp(Math.round(n), 0, 15); }
function trackProgram(v) { const n = numOrNull(v); return n == null ? null : clamp(Math.round(n), 0, 127); }

/**
 * 把 FuFumidi 曲目文档映射成 A 可消费的普通 song 对象（尚未 prepare）。
 *
 * @param {object|null} source FuFumidi 的 song 文档（currentSong.song），或 currentSong 条目本身。
 * @param {{ title?: string }} [options] 可选的标题覆盖。
 * @returns {{ title: string, duration: number, tempoMap: {time:number,bpm:number}[], tracks: {index:number,name:string}[], notes: object[] }}
 *
 * 映射规则：
 *  - 时间：note.start/end（tick）经 song.baseSec 得秒；缺 baseSec 时按 tpb + tempoMap[].us 积分。
 *  - 力度：FuFumidi 的 note.vel 是 MIDI 0–127，统一 /127 → A 的 0–1（避开 A 把 1 当满力度的歧义）。
 *  - 乐器：按通道解析歌曲级 chanStateAt(ch, tick) 的 program（含中途换音色），否则退回 track.program；
 *          保留 track / channel / isDrum / trackName，供 A 选声部族与标签（GM 名/鼓件名/轨名）。
 *  - 过滤：无效、负起点、零时长、力度 <= 0 的音符与 A prepare 一样不进入结果。
 *  - 时长：优先 song.totalSec（与播放器/视频导出同一时间轴），否则取最后音符结束时刻。
 */
export function mapFuFumidiSong(source, options = {}) {
  if (!options || typeof options !== 'object') options = {};
  const { doc, wrapperName } = unwrapSong(source);
  const song = doc && typeof doc === 'object' ? doc : {};
  const tickToSec = makeTickToSec(song);
  const tempoMap = mapTempoMap(song, tickToSec);
  const tracks = [];
  const notes = [];
  const rawTracks = Array.isArray(song.tracks) ? song.tracks : [];
  let maxEnd = 0;
  rawTracks.forEach((tr0, ti) => {
    const tr = tr0 && typeof tr0 === 'object' ? tr0 : {};
    const trackName = tr.name != null ? String(tr.name) : '';
    tracks.push({ index: ti, name: trackName });
    const trCh = trackChannel(tr.ch ?? tr.channel);
    const baseCh = trCh == null ? 0 : trCh;
    const trProgram = trackProgram(tr.program);
    const trackDrum = tr.isDrum === true || trCh === 9;
    const list = Array.isArray(tr.notes) ? tr.notes : [];
    for (const n of list) {
      if (!n || typeof n !== 'object') continue;
      const startTick = numOrNull(n.start), endTick = numOrNull(n.end), midiRaw = numOrNull(n.midi);
      if (startTick == null || endTick == null || midiRaw == null) continue;
      if (startTick < 0 || endTick <= startTick) continue;
      const rawVel = n.vel == null ? 90 : numOrNull(n.vel);
      if (rawVel == null || rawVel <= 0) continue;
      const start = tickToSec(startTick), end = tickToSec(endTick);
      const duration = end - start;
      if (!(duration > 0) || !Number.isFinite(start) || !Number.isFinite(end)) continue;
      const pitch = clamp(Math.round(midiRaw), 0, 127);
      const chVal = n.ch ?? n.channel;
      const channel = trackChannel(chVal) ?? baseCh;
      const isDrum = n.isDrum === true || channel === 9 || (trackDrum && chVal == null);
      let program = null;
      if (typeof song.chanStateAt === 'function') {
        try {
          const st = song.chanStateAt(channel, startTick);
          const p = st && st.program != null ? numOrNull(st.program) : null;
          if (p != null) program = clamp(Math.round(p), 0, 127);
        } catch (e) { /* 坏 chanStateAt 不应毁掉整首歌 */ }
      }
      if (program == null) program = trProgram;
      const note = {
        start, duration, end, pitch,
        velocity: clamp(rawVel, 0, 127) / 127,
        channel, track: ti, isDrum, trackName,
      };
      if (program != null) note.program = program;
      notes.push(note);
      if (end > maxEnd) maxEnd = end;
    }
  });
  let duration = numOrNull(song.totalSec);
  if (duration == null || duration <= 0) duration = numOrNull(song.duration ?? song.durationSec);
  duration = Math.max(duration == null ? 0 : duration, maxEnd);
  const rawTitle = options.title ?? song.title ?? song.name ?? wrapperName;
  const title = rawTitle == null ? '' : String(rawTitle).trim();
  return { title: title || '本地 MIDI', duration, tempoMap, tracks, notes };
}

/* 只挑 A 认识的渲染/准备选项；适配层自己的 dpr/autoResize/resizeTarget 不传给 A。 */
function orchestraOptions(options = {}) {
  if (!options || typeof options !== 'object') options = {};
  const out = {};
  if (options.labels !== undefined) out.labels = options.labels === 'off' ? false : options.labels;
  if (options.layout !== undefined) out.layout = options.layout;
  if (options.focus !== undefined) out.focus = options.focus !== false;
  if (options.terraces !== undefined) out.terraces = options.terraces === true;
  if (options.useCurrentTransform !== undefined) out.useCurrentTransform = options.useCurrentTransform === true;
  return out;
}

/**
 * FuFumidi song → A 的 prepared 曲目（调用 prepareOrchestraSong）。
 * 适合视频导出：prepare 一次，然后每帧直接 drawOrchestra(ctx, 秒, prepared, W, H, 渲染选项)。
 */
export function prepareFuFumidiSong(source, options = {}) {
  if (!options || typeof options !== 'object') options = {};
  return prepareOrchestraSong(mapFuFumidiSong(source, options), orchestraOptions(options));
}

function isPrepared(v) {
  return !!(v && typeof v === 'object' && Array.isArray(v.tiles) && Array.isArray(v.lanes) && v.tempo && typeof v.tempo.beat === 'function');
}

/**
 * 一帧渲染（视频导出 / 截图用）。
 * @param {CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D} ctx
 * @param {number} seconds 歌曲绝对秒（不是 tick）。
 * @param {object} sourceOrPrepared FuFumidi song 文档，或 prepareFuFumidiSong() 的产物。
 * @param {number} width 输出像素宽（若宿主已对 ctx 做过变换，用 useCurrentTransform:true）。
 * @param {number} height 输出像素高。
 * @param {object} [options] {labels, layout, focus, terraces, useCurrentTransform}
 */
export function drawFuFumidiFrame(ctx, seconds, sourceOrPrepared, width, height, options = {}) {
  if (!options || typeof options !== 'object') options = {};
  const prepared = isPrepared(sourceOrPrepared) ? sourceOrPrepared : prepareFuFumidiSong(sourceOrPrepared, options);
  return drawOrchestra(ctx, seconds, prepared, width, height, orchestraOptions(options));
}

function readCanvasOf(target) {
  if (!target || typeof target !== 'object') return null;
  if (target.canvas && typeof target.canvas === 'object') return target.canvas;
  return target;
}

function defaultDpr() {
  const g = typeof globalThis !== 'undefined' && Number(globalThis.devicePixelRatio) > 0 ? Number(globalThis.devicePixelRatio) : 1;
  return Math.min(Math.max(g, 1), 2);   // 高 DPI 上限 2，宿主可用 options.dpr / resize(..., dpr) 覆盖
}

/**
 * 给 FuFumidi 宿主用的有状态控制器（内部就是 A 的 createOrchestra）。
 *
 *   const viz = createFuFumidiVizA(canvas, { labels: 'auto', autoResize: true });
 *   viz.setSong(app.currentSong?.song);   // 或直接传 app.currentSong
 *   // rAF: viz.seek(player.currentSec())   // 秒，不是 tick
 *   // 卸载: viz.destroy()
 *
 * @param {HTMLCanvasElement|OffscreenCanvas|CanvasRenderingContext2D} target
 * @param {{labels?: 'auto'|'all'|false|'off', layout?: 'auto'|'wide'|'portrait', focus?: boolean,
 *          terraces?: boolean, useCurrentTransform?: boolean, autoResize?: boolean,
 *          dpr?: number, resizeTarget?: Element}} [options]
 * @returns {{setSong:Function, renderAt:Function, seek:Function, resize:Function,
 *            getState:Function, getMappedSong:Function, destroy:Function, readonly canvas:any}}
 */
export function createFuFumidiVizA(target, options = {}) {
  if (!options || typeof options !== 'object') options = {};
  const aOptions = orchestraOptions(options);
  const inner = createOrchestra(target, aOptions);
  const canvas = readCanvasOf(target);
  let disposed = false;
  let lastSeconds = 0;
  let duration = 0.05;
  let mapped = null;
  let ro = null;
  let win = null;

  function currentDpr() {
    const own = Number(options.dpr);
    if (Number.isFinite(own) && own > 0) return own;
    return defaultDpr();
  }

  function resize(width, height, dpr = currentDpr()) {
    if (disposed) return null;
    const w = Number(width), h = Number(height);
    if (!(Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0)) return null;
    const r = Number(dpr);
    inner.resize(w, h, Number.isFinite(r) && r > 0 ? r : currentDpr());
    lastSeconds = clamp(lastSeconds, 0, duration);
    return { width: canvas.width, height: canvas.height };
  }

  function measureAndSync() {
    if (disposed) return;
    const el = options.resizeTarget || canvas;
    if (!el) return;
    let w = 0, h = 0;
    if (typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      if (r) { w = Number(r.width) || 0; h = Number(r.height) || 0; }
    }
    if (!(w > 0) && el.clientWidth > 0) w = Number(el.clientWidth);
    if (!(h > 0) && el.clientHeight > 0) h = Number(el.clientHeight);
    if (w > 0 && h > 0) resize(w, h, currentDpr());
  }

  function setSong(source) {
    if (disposed) return null;
    mapped = mapFuFumidiSong(source, options);
    const initial = inner.setSong(mapped);
    if (disposed || !initial) return null;
    duration = Number(initial.duration) > 0 ? Number(initial.duration) : 0.05;
    lastSeconds = clamp(lastSeconds, 0, duration);
    inner.renderAt(lastSeconds);
    return inner.getState(lastSeconds);
  }

  function renderAt(seconds) {
    if (disposed) return null;
    const t = Number(seconds);
    lastSeconds = clamp(Number.isFinite(t) ? t : 0, 0, duration);
    const result = inner.renderAt(lastSeconds);
    return result === undefined ? null : result;
  }

  function seek(seconds) { return renderAt(seconds); }

  function getState(seconds) {
    if (disposed) return null;
    const t = seconds == null ? lastSeconds : Number(seconds);
    return inner.getState(Number.isFinite(t) ? t : lastSeconds);
  }

  function getMappedSong() { return disposed ? null : mapped; }

  function destroy() {
    if (disposed) return;
    disposed = true;
    if (ro && typeof ro.disconnect === 'function') { try { ro.disconnect(); } catch (e) {} }
    ro = null;
    if (win && typeof win.removeEventListener === 'function') { try { win.removeEventListener('resize', measureAndSync); } catch (e) {} }
    win = null;
    try { inner.destroy(); } catch (e) {}
    mapped = null;
    lastSeconds = 0;
    duration = 0;
  }

  /* 窗口/元素尺寸变化：优先 ResizeObserver；没有就退回 window.resize（并补挂 window.resize 以感知 dpr 变化）。
   * 显式 resize(w,h,dpr) 仍可随时由宿主导出链路调用。 */
  if (options.autoResize !== false) {
    const RO = typeof globalThis !== 'undefined' && typeof globalThis.ResizeObserver === 'function' ? globalThis.ResizeObserver : null;
    const el = options.resizeTarget || canvas;
    if (RO && el) {
      try { ro = new RO(() => measureAndSync()); ro.observe(el); } catch (e) { ro = null; }
    }
    if (typeof window !== 'undefined' && window && typeof window.addEventListener === 'function') win = window;
    else if (typeof globalThis !== 'undefined' && typeof globalThis.addEventListener === 'function') win = globalThis;
    if (win) { try { win.addEventListener('resize', measureAndSync); } catch (e) {} }
    measureAndSync();
  }

  return Object.freeze({
    setSong, renderAt, seek, resize, getState, getMappedSong, destroy,
    get canvas() { return canvas; },
  });
}
