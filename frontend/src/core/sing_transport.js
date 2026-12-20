// 歌声合成的播放传输器：把**伴奏**与**渲染结果**同时播放。
//
// ## 为什么用 Web Audio 而不是两个 <audio>
//
// 两个 <audio> 各自 `play()` 会有几十毫秒的启动偏差，而且会随时间漂移 ——
// 对"听着伴奏对齐歌词"来说，偏差比不同步更难受。
//
// 这里用**共享的 AudioContext**（复用 `audio.js` 的单例，避免多上下文互相抢时钟），
// 把两条都解码成 `AudioBuffer`，再用 **同一个 `start(when, offset)`** 启动 ——
// 两条源共享同一个时钟，是**采样级同步**。
//
// ## 为什么每次 seek 都要重建 source
//
// `AudioBufferSourceNode` 是**一次性**的（start 后不能再 start）。
// 所以 pause/seek 的做法是：停掉旧 source（保留位置）→ 下次 play 时重建。
// 这是 Web Audio 的标准用法，不是取巧。

import { ensureAudio, getCtx } from '../audio.js';
import { busTail, createMixGraph } from './studio_bus.js';
import { buildFxChain } from './track_fx.js';
import { preparePoints } from './curve_engine.js';
import { envelopeFrom } from './track_automation.js';
import { automationEnvelope, automationValueAt, hasClipFor } from './automation_clip.js';

// 进度驱动：浏览器用 rAF（与刷新同步）；Node（测试）退回定时器。
// ★ 不硬依赖 rAF —— 同步逻辑本身与渲染无关，测试不该为了它引一个 DOM 垫片。
const raf = (fn) => {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(fn);
  const h = setTimeout(fn, 16);
  // ★ Node 下 unref：进度定时器不该拖住进程退出（否则测试跑完不结束）
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};
const caf = (h) => (typeof cancelAnimationFrame === 'function'
  ? cancelAnimationFrame(h) : clearTimeout(h));

/**
 * 淡入淡出：在 buffer 上原地加斜坡（比接 GainNode 简单，且 seek 无状态）。
 *
 * ★ 边界：淡入 + 淡出**超过整段长度**时不能各自铺满 ——
 *   否则中段会被两头各乘一次（200ms 淡入 + 200ms 淡出铺在 22ms 的短音频上，
 *   中段只剩 0.25 倍）。这里按比例收缩到恰好相接。
 */
export function applyFades(buf, fadeInMs, fadeOutMs, skipMs = 0, trimMs = 0) {
  const sr = buf.sampleRate;
  const start = Math.max(0, Math.round(skipMs * sr / 1000));
  const n = buf.length - start - Math.max(0, Math.round(trimMs * sr / 1000));
  if (n <= 0) return buf;
  let inN = Math.min(n, Math.max(0, Math.round((fadeInMs || 0) / 1000 * sr)));
  let outN = Math.min(n, Math.max(0, Math.round((fadeOutMs || 0) / 1000 * sr)));
  if (inN + outN > n) {
    const k = n / (inN + outN);
    inN = Math.floor(inN * k);
    outN = n - inN;
  }
  if (!inN && !outN) return buf;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < inN; i++) d[start + i] *= i / inN;
    for (let i = 0; i < outN; i++) d[start + n - 1 - i] *= i / outN;
  }
  return buf;
}

// 分块结果仅归本次解码所有，交给 decodeAudioData 转移，避免再复制整首。
export async function readTrackAudio(bridge, path, active = () => true, expectedStamp = undefined) {
  if (!path) return null;
  if (typeof bridge?.readAudioBlock !== 'function') return bridge?.readBinary?.(path) ?? null;
  let data, stamp = expectedStamp, offset = 0;
  while (active()) {
    const part = await bridge.readAudioBlock(path, offset, stamp);
    if (!part || !part.stamp || (stamp && part.stamp !== stamp) || !Number.isSafeInteger(part.total) || part.total <= 0
        || part.total > 256 * 1024 * 1024 || !(part.bytes instanceof Uint8Array)
        || !part.bytes.length || part.bytes.length > 4 * 1024 * 1024
        || offset + part.bytes.length > part.total || !active()) return null;
    if (!data) {
      data = new Uint8Array(part.total);
      stamp = part.stamp;
    } else if (part.total !== data.length || stamp !== part.stamp) return null;
    data.set(part.bytes, offset);
    offset += part.bytes.length;
    if (offset === data.length) return data;
  }
  return null;
}

const projectRates = new Set([44100, 48000, 96000, 192000]);

function projectRate(options) {
  const sr = typeof options === 'object' ? (options?.sampleRate ?? 0) : (options ?? 0);
  if (sr !== 0 && !projectRates.has(sr)) throw new RangeError('不支持此工程采样率。');
  return sr;
}

function offlineContext() {
  return typeof window !== 'undefined' && (window.OfflineAudioContext || window.webkitOfflineAudioContext);
}

function laneLength(lane) {
  return Math.max(0, lane.buf.duration - ((lane.skipMs || 0) + (lane.trimMs || 0)) / 1000);
}

function fxTail(lane) {
  let tail = 0;
  for (const fx of lane.fx || []) {
    if (!fx || fx.enabled === false || fx.params?.mix === 0) continue;
    if (fx.type === 'reverb') tail += Math.min(6, Math.max(.2, Number(fx.params?.seconds) || 2));
    if (fx.type === 'delay') {
      const time = Math.min(1, Math.max(0, Number(fx.params?.timeMs ?? 220) / 1000));
      const feedback = Math.min(.9, Math.max(0, Number(fx.params?.feedback ?? .3)));
      // 反馈尾音衰减到 -60 dB，串联的效果逐段累加。
      tail += time * (feedback ? Math.ceil(Math.log(.001) / Math.log(feedback)) : 1);
    }
  }
  return tail;
}

export function needsMix(lane) {
  return !!(lane.gainDb || lane.fx?.some(f => f && f.enabled !== false) ||
    lane.volPoints?.length || lane.panPoints?.length ||
    lane.clips?.some(c => c.trackId === lane.trackId && ['curve.VOL', 'curve.PAN', 'track.gain'].includes(c.parameterId)));
}

// 播放和导出只在起点、倍率、目标上下文上有区别。曲线按工程秒采样，节点按墙钟秒调度。
function scheduleLane(ctx, lane, when, from, rate, nodes, graph) {
  const startSec = (lane.startMs || 0) / 1000;
  if (from < startSec) { when += (startSec - from) / rate; from = startSec; }
  const remaining = laneLength(lane) - (from - startSec);
  if (remaining <= 0) return null;
  const length = remaining / rate;
  const src = ctx.createBufferSource();
  src.buffer = lane.buf;
  let head = src;
  const chain = lane.fx?.length ? buildFxChain(ctx, lane.fx) : null;
  if (chain?.input && chain.output) {
    src.connect(chain.input);
    head = chain.output;
    if (nodes) nodes.push(...chain.nodes);
  }
  const gain = ctx.createGain();
  const scale = SingTransport._gain(lane.gainDb);
  gain.gain.value = lane.muted ? 0 : scale;
  const clips = (lane.clips || []).filter(c => c?.trackId === lane.trackId);
  const steps = Math.max(256, Math.min(65536, Math.ceil(remaining * 20) + 1));
  const envelope = (points, abbr) => automationEnvelope(points, abbr, clips,
    lane.trackId, lane.bpm, from, from + remaining, steps, lane.tempoMap);
  const hasVol = lane.volPoints?.length || hasClipFor(clips, lane.trackId, 'VOL');
  const gainClips = clips.filter(c => c.parameterId === 'track.gain')
    .map(c => ({ ...c, points: preparePoints(c.points) }));
  const hasGain = gainClips.length > 0;
  if (!lane.muted && (hasVol || hasGain) && gain.gain.setValueCurveAtTime) {
    const values = hasVol ? envelope(lane.volPoints, 'VOL') : new Float32Array(steps).fill(1);
    const gains = hasGain ? envelopeFrom([], lane.bpm, from, from + remaining, steps,
      'VOL', lane.tempoMap, beat => automationValueAt(gainClips,
        { trackId: lane.trackId, parameterId: 'track.gain', beat }, lane.gainDb || 0) ?? (lane.gainDb || 0)) : null;
    for (let i = 0; i < steps; i++) values[i] *= gains ? gains[i] : scale;
    gain.gain.setValueCurveAtTime(values, when, length);
  }
  head.connect(gain);
  nodes?.push(gain);
  let tail = gain;
  if (ctx.createStereoPanner && (lane.panPoints?.length || hasClipFor(clips, lane.trackId, 'PAN'))) {
    const panner = ctx.createStereoPanner();
    panner.pan.setValueCurveAtTime?.(envelope(lane.panPoints, 'PAN'), when, length);
    gain.connect(panner);
    tail = panner;
    nodes?.push(panner);
  }
  tail.connect(graph ? graph.input(lane.bus) : ctx.destination);
  if (src.playbackRate) src.playbackRate.value = rate;
  src.start(when, from - startSec + (lane.skipMs || 0) / 1000, remaining);
  return src;
}

export class SingTransport {
  /**
   * @param {AudioContext} [ctx] 注入音频上下文（不传则用 `audio.js` 的单例）。
   *   ★ 做成可注入是为了能在 Node 里跑同步逻辑的测试 —— 断言"两条源拿到同一个
   *   when"不需要真的音频设备。
   */
  constructor(ctx) {
    /** @type {AudioContext|undefined} */
    this._ctx = ctx;
    /** @type {{buf: AudioBuffer, gainDb: number, muted: boolean, skipMs: number, label: string,
     *          fx?: any[], bpm?: number, tempoMap?: any[], volPoints?: any[], panPoints?: any[]}[]} */
    this.lanes = [];
    this.failedTracks = [];
    this._loadRevision = 0;
    this._decodeCtx = null;
    this._srcs = [];
    /** 每次起播新建的效果/增益节点 —— 停止时要一并断开，否则延迟的反馈环会留尾巴 */
    this._nodes = [];
    /** 本次播放的起点（ms，相对工程 0） */
    this._offsetMs = 0;
    /** ctx.currentTime 里"工程 0"对应的时刻 */
    this._originAt = 0;
    /** 播放倍率（0.25 ~ 2）：变速试听。1 = 原速。见 setRate()。 */
    this._rate = 1;
    /* 循环区间（工程 ms，P1-6）：A 起点 / B 终点 / 开关。
       ★ 放在传输器里而不是页面里，是因为"到 B 回 A"必须发生在**时钟**那一层 ——
       靠 UI 定时器去 seek 会有肉眼可见的漂移与爆音。 */
    this._loopA = 0;
    this._loopB = 0;
    this._loopOn = false;
    this.playing = false;
    /** 变更通知（UI 用来刷新进度条） */
    this.onTick = null;
    this._raf = 0;
  }

  get ctx() { return this._ctx || getCtx(); }

  /** 总时长（ms）= 各轨的最大值 */
  get durationMs() {
    return this.lanes.reduce((a, l) => Math.max(a, ((l.startMs || 0) / 1000 + laneLength(l) + (l.muted ? 0 : (fxTail(l) + busTail(this.busSettings)) * this._rate)) * 1000), 0);
  }

  get positionMs() {
    if (!this.ctx) return this._offsetMs;
    if (!this.playing) return this._offsetMs;
    // ★ 变速：位置按 **倍率缩放** 走 —— 1.5× 时 1 秒墙钟 = 1.5 秒工程时间
    return Math.max(0, Math.min(this.durationMs,
      (this.ctx.currentTime - this._originAt) * 1000 * this._rate));
  }

  /**
   * 播放倍率（0.25 ~ 2）：变速试听用。
   * ★ 播放中改倍率要**先停车再按当前位置重起** —— 只改 `playbackRate` 的话，
   *   `_originAt` 还是旧倍率下的时间原点，进度会瞬间跳一段。
   */
  setRate(r) {
    const v = Math.max(0.25, Math.min(2, Number(r) || 1));
    if (v === this._rate) return this._rate;
    const wasPlaying = this.playing;
    const at = this.positionMs;
    if (wasPlaying) this._kill();
    this._rate = v;
    this._offsetMs = at;
    if (wasPlaying) this.play(at);
    else this._notify();
    return v;
  }

  get rate() { return this._rate; }

  /** 循环区间状态（只读快照，UI 直接 v-bind 用） */
  get loop() { return { a: this._loopA, b: this._loopB, on: this._loopOn }; }

  /**
   * 设置循环区间。a/b 单位 ms，自动排序并夹在 [0, durationMs] 内。
   * 传入 on 可同时开关；不传则保留原开关状态。
   */
  setLoop(a, b, on) {
    const d = this.durationMs || 0;
    const clamp = (v) => Math.max(0, Math.min(d || Number.MAX_SAFE_INTEGER, Number(v) || 0));
    const x = clamp(a), y = clamp(b);
    this._loopA = Math.min(x, y);
    this._loopB = Math.max(x, y);
    if (on != null) this._loopOn = !!on;
    if (this._loopB - this._loopA < 20) this._loopOn = false;   // 区间太小＝没意义，直接关掉
    this._notify();
    return this.loop;
  }

  clearLoop() { this._loopA = 0; this._loopB = 0; this._loopOn = false; this._notify(); }

  /**
   * 装载一批轨道。**重复调用会整体替换**（清空旧 lane）。
   *
   * @param {{label:string, buffer?:AudioBuffer, bytes?:Uint8Array|ArrayBuffer, filePath?:string, probe?:()=>Promise<string|undefined>, read?:(active:()=>boolean,stamp?:string)=>Promise<Uint8Array|ArrayBuffer|null>, gainDb?:number,
   *          muted?:boolean, startMs?:number, skipMs?:number, trimMs?:number, fadeIn?:number, fadeOut?:number}[]} items
   * @param {number|{sampleRate?:number}} [options] 工程采样率。0 或未指定时沿用播放设备。
   */
  async load(items, options) {
    const sr = projectRate(options);
    // 只在浏览器里、且还没拿到 ctx 时才去建单例（Node 下没有 window）
    if (!this._ctx && !getCtx() && typeof window !== 'undefined') ensureAudio();
    const ctx = this.ctx;
    if (!ctx) throw new Error('音频上下文不可用');
    // decodeAudioData resamples to its context's rate. Decode directly at the
    // project rate, even when the monitor runs at a lower hardware rate.
    let decoder = ctx;
    if (sr && sr !== ctx.sampleRate) {
      const Off = offlineContext();
      if (!Off) throw new Error('不支持此工程采样率。');
      decoder = this._decodeCtx?.sampleRate === sr ? this._decodeCtx : new Off(1, 1, sr);
    }
    this.stop();
    const revision = ++this._loadRevision;
    const active = () => revision === this._loadRevision;
    const out = [], failed = [];
    // 只复用上次和本次装载的解码结果。外部文件先核对文件标识，读取时逐块复验。
    const decoded = new WeakMap(), external = new Map();
    for (const it of items) {
      if (!active()) return -1;
      if (!it) continue;
      let buf;
      try {
        const stamp = it.probe && it.filePath ? await it.probe() : undefined;
        if (!active()) return -1;
        if (it.probe && !stamp) throw new Error('audio source unavailable');
        const key = stamp && JSON.stringify([it.filePath, stamp, it.fadeIn, it.fadeOut, it.skipMs, it.trimMs]);
        const prior = it.read ? (key && (external.get(key) || this._external?.get(key)))
          : (decoded.get(it.bytes) || this._decoded?.get(it.bytes));
        if (it.buffer) {
          buf = it.buffer;
        } else if (prior && prior.ctx === decoder && prior.fadeIn === it.fadeIn && prior.fadeOut === it.fadeOut
            && prior.skipMs === it.skipMs && prior.trimMs === it.trimMs) {
          buf = prior.buf;
        } else {
          const bytes = it.read ? await it.read(active, stamp) : it.bytes;
          if (!active()) return -1;
          if (!bytes?.byteLength) throw new Error('empty audio');
          const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
          // 渲染缓存仍需用于 A/B 和导出，不能转移它的底层内存。
          const ab = it.read && !raw.byteOffset && raw.byteLength === raw.buffer.byteLength
            ? raw.buffer : raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
          buf = await decoder.decodeAudioData(ab);
          if (!active()) return -1;
          applyFades(buf, it.fadeIn, it.fadeOut, it.skipMs, it.trimMs);
        }
        const entry = {ctx:decoder, buf, fadeIn:it.fadeIn, fadeOut:it.fadeOut, skipMs:it.skipMs, trimMs:it.trimMs};
        if (!it.read && !it.buffer) decoded.set(it.bytes, entry);
        else if (key) external.set(key, entry);
      } catch (e) {
        if (!it.muted) failed.push(it.label || it.trackId || '?');
        continue;
      }
      if (!active()) return -1;
      out.push({
        buf,
        label: it.label || '',
        bus:it.bus || 'audio',
        gainDb: it.gainDb || 0,
        muted: !!it.muted,
        startMs: Math.max(0,Number(it.startMs) || 0),
        skipMs: Math.max(0, it.skipMs || 0),
        trimMs: Math.max(0, it.trimMs || 0),
        /* ---- P1：本轨独享效果链 + 自动化子轨 ---- */
        fx: Array.isArray(it.fx) ? it.fx.slice() : [],
        bpm: it.bpm || 120,
        /* 多点变速（[{beat,bpm}]，拍单位）：VOL/PAN 自动化的 sec→beat 换算要用 */
        tempoMap: Array.isArray(it.tempoMap) ? it.tempoMap.slice() : [],
        volPoints: Array.isArray(it.volPoints) ? it.volPoints.slice() : [],
        panPoints: Array.isArray(it.panPoints) ? it.panPoints.slice() : [],
        /* automation clip 覆盖层：trackId 用来过滤，clips 保持共享（只读） */
        trackId: it.trackId || '',
        clips: Array.isArray(it.clips) ? it.clips : [],
      });
    }
    if (!active()) return -1;
    this.busSettings = options?.mix || null;
    this.failedTracks = failed;
    this._decodeCtx = decoder === ctx ? null : decoder;
    this._decoded = decoded;
    this._external = external;
    this.lanes = out;
    this._offsetMs = 0;
    return out.length;
  }

  clear() {
    ++this._loadRevision;
    this._decodeCtx = null;
    this._decoded = null;
    this._external = null;
    this.failedTracks = [];
    this.stop();
    this.lanes = [];
    this._offsetMs = 0;
  }

  /** 遵循轨增益控件范围，最终 WAV 编码时统一限幅。 */
  static _gain(db) {
    return Math.pow(10, Math.max(-60, Math.min(6, db || 0)) / 20);
  }

  /** 从 `fromMs` 开始播放（不传则从**当前位置**继续） */
  play(fromMs) {
    if (!this.lanes.length) return false;
    if (!this._ctx && !getCtx() && typeof window !== 'undefined') ensureAudio();
    const ctx = this.ctx;
    if (!ctx) return false;
    // ★ 先算好起播位置，再停旧的源 —— 早先误调了 `stop()`（它会把 `_offsetMs`
    //   清成 0），导致"暂停后继续"永远从头开始。
    const at = fromMs == null ? this._offsetMs : Math.max(0, fromMs);
    this._kill();                       // 只停源，不动 `_offsetMs`
    // 留一点点调度余量，避免"when 已经在过去"导致立刻起播的爆音
    const when = ctx.currentTime + 0.03;
    this._originAt = when - at / (1000 * this._rate);
    this._offsetMs = at;

    this.graph = createMixGraph(ctx,this.busSettings,this._nodes,true);
    this.graph?.setVolume(this.monitorVolume ?? 1);
    for (const lane of this.lanes) {
      const src = scheduleLane(ctx, lane, when, at / 1000, this._rate, this._nodes,this.graph);
      if (src) this._srcs.push(src);
    }
    this.playing = this._srcs.length > 0;
    if (this.playing) this._pump();
    return this.playing;
  }

  /**
   * 离线混音导出：把当前所有 lane（伴奏 + **每一条**已渲染的声部轨）按播放时同一套
   * 增益 / 音量自动化 / 声像 / 效果链混成一个 AudioBuffer。
   *
   * ★ 以前「导出 WAV」只给**当前这一条轨**，用户想听成品得自己去外面混 ——
   *   传声器里明明已经在把伴奏和人声混着放了，导出没有理由不给成品。
   * @param {number|{sampleRate?:number}} [options] 工程采样率。0 或未指定时沿用首条可听轨道。
   */
  async renderOffline(options) {
    const requested = projectRate(options);
    if (this.failedTracks.length) return null;
    const lanes = (this.lanes || []).filter(
      (l) => l && l.buf && !l.muted && laneLength(l) > 0);
    if (!lanes.length) return null;
    const Off = offlineContext();
    if (!Off) return null;
    const sr = requested || lanes[0].buf.sampleRate || 44100;
    // 倍率仅用于试听。成品始终按工程速度导出，混响和延迟保留尾声。
    const totalSec = Math.max(...lanes.map(l => (l.startMs || 0) / 1000 + laneLength(l) + Math.max(options?.dryStem ? 0 : .3, fxTail(l) + busTail(this.busSettings))));
    const frames = Math.max(1, Math.ceil(totalSec * sr));
    if (!Number.isSafeInteger(frames) || frames > 0x7fffffff) {
      throw new RangeError('离线混音时长超出当前采样率的上限。');
    }
    const ctx = new Off(2, frames, sr);
    const graph = createMixGraph(ctx,this.busSettings);
    for (const lane of lanes) scheduleLane(ctx, lane, 0, 0, 1, undefined, graph);
    return await ctx.startRendering();
  }

  pause() {
    if (!this.playing) return;
    this._offsetMs = this.positionMs;              // 先记位置再停
    this._kill();
    this._notify();
  }

  stop() {
    this._kill();
    this._offsetMs = 0;
    this._notify();
  }

  /**
   * 切换音频输出设备（`AudioContext.setSinkId`，Chrome/Chromium 110+）。
   * 不支持或设备失效时静默保留当前输出 —— 输出设备是偏好不是功能开关。
   * @param {string} deviceId  空 = 回到系统默认
   */
  async setSink(deviceId) {
    try {
      const ctx = this.ctx;
      if (ctx && typeof ctx.setSinkId === 'function') {
        await ctx.setSinkId(deviceId || '');
      }
    } catch (_) { /* 保留当前输出 */ }
  }

  seek(ms) {
    const wasPlaying = this.playing;
    const at = Math.max(0, Math.min(this.durationMs, ms));
    this._kill();
    this._offsetMs = at;
    if (wasPlaying) this.play(at);
    else this._notify();
  }

  updateBus(mix) {
    this.busSettings = mix;
    this.graph?.update(mix);
  }

  _kill() {
    this.graph = null;
    for (const s of this._srcs) {
      try { s.onended = null; s.stop(); } catch (_) { /* 已停止 */ }
      try { s.disconnect(); } catch (_) { /* 未连接 */ }
    }
    for (const n of this._nodes) {
      try { n.disconnect(); } catch (_) { /* 未连接 */ }
    }
    this._srcs = [];
    this._nodes = [];
    this.playing = false;
    if (this._raf) { caf(this._raf); this._raf = 0; }
  }

  _pump() {
    if (this._raf) { caf(this._raf); this._raf = 0; }
    const step = () => {
      if (!this.playing) return;
      /* 循环区间：到 B 立刻回到 A。seek() 会重建源并再次 _pump()，
         所以这里**必须直接 return**，否则同一个 rAF 链会分裂成两条。 */
      const bEff = Math.min(this._loopB, this.durationMs);
      if (this._loopOn && bEff - this._loopA > 20 && this.positionMs >= bEff) {
        this.seek(this._loopA);
        return;
      }
      if (this.positionMs >= this.durationMs - 1) {   // 播完
        this._kill();
        this._offsetMs = this.durationMs;
        this._notify();
        return;
      }
      this._notify();
      this._raf = raf(step);
    };
    this._raf = raf(step);
  }

  _notify() { if (this.onTick) this.onTick(this.positionMs, this.playing); }
}

let _inst = null;

/** 进程级单例（与其它视图共用同一个 AudioContext） */
export function getTransport() {
  if (!_inst) _inst = new SingTransport();
  return _inst;
}
