// ACE Music 流式 PCM（48 kHz 立体声 f32le）→ WebAudio 时间轴播放器。
// 移植自官方网页前端 lib/player.ts：整首歌保留在内存中（10 分钟约 220 MB f32），
// 边到达边排播保证无缝；支持定位重播（seek）、空档自动跨洞对齐，
// 并为波形画布维护峰值表（每 1024 帧一列 ≈ 21 ms）。
// 与视图解耦：没有 AudioContext（Node 单测 / 浏览器未解锁）时安全降级。

export const SR = 48000;
export const PEAK_BLOCK = 1024;
const SCHEDULE_AHEAD_SECONDS = 40;

function toArrayBuffer(chunk) {
  if (!chunk) return null;
  if (chunk instanceof ArrayBuffer) return chunk;
  if (ArrayBuffer.isView(chunk)) return chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength);
  if (typeof chunk === 'string' && typeof atob === 'function') {
    const bin = atob(chunk);
    const buf = new ArrayBuffer(bin.length);
    const view = new Uint8Array(buf);
    for (let i = 0; i < bin.length; i++) view[i] = bin.charCodeAt(i);
    return buf;
  }
  return null;
}

/** 把 f32le 交错立体声解成左右声道。 */
export function decodePcm(chunk) {
  const raw = toArrayBuffer(chunk);
  if (!raw || raw.byteLength < 8) return { left: new Float32Array(0), right: new Float32Array(0) };
  const f32 = new Float32Array(raw, 0, Math.floor(raw.byteLength / 4));
  const frames = Math.floor(f32.length / 2);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0, j = 0; i < frames; i++, j += 2) {
    left[i] = f32[j];
    right[i] = f32[j + 1];
  }
  return { left, right };
}

export class AcePcmPlayer {
  constructor() {
    this.ctx = null;
    this.gain = null;
    this.chunks = [];
    this.durationFrames = 0;
    this._playing = false;
    this.position = 0;
    this.sources = [];
    this.anchorFrame = 0;
    this.anchorTime = 0;
    this.scheduledTo = 0;
    this.nextTime = 0;
    this.peaks = [];
    this.listeners = new Set();
    this.endTimer = null;
  }

  subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  emit() {
    for (const fn of [...this.listeners]) {
      try { fn(); } catch (e) { /* 监听器异常不影响播放 */ }
    }
  }

  get ready() { return this.ctx !== null; }
  get playing() { return this._playing; }
  get volume() { return this.gain ? this.gain.gain.value : 0.9; }

  setVolume(value) {
    if (this.gain && this.ctx) {
      const v = Math.max(0, Math.min(1, Number(value) || 0));
      try { this.gain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02); } catch (e) { this.gain.gain.value = v; }
      this.emit();
    }
  }

  /** 确保 AudioContext 存在（不要求已 resume）。无 WebAudio 时返回 null。 */
  ensure() {
    if (this.ctx) return this.ctx;
    if (typeof window === 'undefined') return null;
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    try { this.ctx = new C({ sampleRate: SR }); }
    catch (e) { try { this.ctx = new C(); } catch (err) { return null; } }
    this.gain = this.ctx.createGain();
    this.gain.gain.value = 0.9;
    this.gain.connect(this.ctx.destination);
    return this.ctx;
  }

  /** 在用户手势内调用：创建/恢复音频上下文。 */
  async resume() {
    const ctx = this.ensure();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      try { await ctx.resume(); } catch (e) { return false; }
    }
    return ctx.state === 'running';
  }

  get currentFrame() {
    if (!this._playing || !this.ctx) return this.position;
    const elapsed = Math.max(0, this.ctx.currentTime - this.anchorTime);
    const frame = this.anchorFrame + elapsed * SR;
    return Math.min(frame, this.scheduledTo || frame);
  }

  get currentSeconds() { return this.currentFrame / SR; }
  get durationSeconds() { return this.durationFrames / SR; }

  /** 按绝对起始帧追加一段已解码音频（块按序且连续到达）。 */
  append(left, right, startFrame) {
    const frames = left.length;
    if (!frames) return;
    const start = Math.max(0, Math.floor(startFrame));
    this.chunks.push({ start, end: start + frames, left, right });
    this.durationFrames = Math.max(this.durationFrames, start + frames);
    const firstBlock = Math.floor(start / PEAK_BLOCK);
    const lastBlock = Math.floor((start + frames - 1) / PEAK_BLOCK);
    for (let block = firstBlock; block <= lastBlock; block++) {
      const from = Math.max(0, block * PEAK_BLOCK - start);
      const to = Math.min(frames, (block + 1) * PEAK_BLOCK - start);
      let peak = this.peaks[block] || 0;
      for (let i = from; i < to; i++) {
        const sample = Math.abs((left[i] + right[i]) * 0.5);
        if (sample > peak) peak = sample;
      }
      this.peaks[block] = peak;
    }
    if (this._playing) this.fillSchedule();
    this.emit();
  }

  /** 兼容旧接口：入队一块 f32le 立体声 PCM（按顺序接到时间轴末尾）。 */
  enqueue(chunk) {
    if (!this.ensure()) return false;
    const { left, right } = decodePcm(chunk);
    if (!left.length) return false;
    this.append(left, right, this.durationFrames);
    return true;
  }

  peakAt(seconds) {
    const block = Math.floor((seconds * SR) / PEAK_BLOCK);
    return this.peaks[block] || 0;
  }

  peakRange(fromSeconds, toSeconds) {
    const from = Math.floor((fromSeconds * SR) / PEAK_BLOCK);
    const to = Math.ceil((toSeconds * SR) / PEAK_BLOCK);
    let peak = 0;
    for (let b = from; b <= to && b < this.peaks.length; b++) {
      const value = this.peaks[b] || 0;
      if (value > peak) peak = value;
    }
    return peak;
  }

  stopSources() {
    for (const source of this.sources) {
      try { source.stop(); source.disconnect(); } catch (e) { /* 已自然结束 */ }
    }
    this.sources = [];
  }

  chunkAt(frame) {
    for (let i = this.chunks.length - 1; i >= 0; i--) {
      const chunk = this.chunks[i];
      if (frame >= chunk.start && frame < chunk.end) return chunk;
    }
    return undefined;
  }

  chunkAfter(frame) {
    for (const chunk of this.chunks) {
      if (chunk.end > frame) return chunk;
    }
    return undefined;
  }

  fillSchedule() {
    if (!this.ctx || !this.gain) return;
    if (this.nextTime < this.ctx.currentTime + 0.02) this.nextTime = this.ctx.currentTime + 0.05;
    // 抓取失败留下的空档：在时钟上也跳过，保持时间轴同步
    if (!this.chunkAt(this.scheduledTo)) {
      const next = this.chunkAfter(this.scheduledTo);
      if (next) {
        this.nextTime += (next.start - this.scheduledTo) / SR;
        this.scheduledTo = next.start;
      }
    }
    for (;;) {
      if (this.nextTime - this.ctx.currentTime > SCHEDULE_AHEAD_SECONDS) break;
      const chunk = this.chunkAt(this.scheduledTo);
      if (!chunk) break;
      const from = Math.max(this.scheduledTo, chunk.start);
      const to = chunk.end;
      if (to <= from) break;
      const frames = to - from;
      const buffer = this.ctx.createBuffer(2, frames, SR);
      buffer.getChannelData(0).set(chunk.left.subarray(from - chunk.start, to - chunk.start));
      buffer.getChannelData(1).set(chunk.right.subarray(from - chunk.start, to - chunk.start));
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(this.gain);
      source.start(this.nextTime);
      this.nextTime += frames / SR;
      this.scheduledTo = to;
      this.sources.push(source);
    }
  }

  async play(fromFrame) {
    const ok = await this.resume();
    if (!ok || !this.ctx || !this.gain) return false;
    if (this._playing) return true;
    if (!this.chunks.length) return false;
    const rawStart = fromFrame == null ? (this.currentFrame >= this.durationFrames ? 0 : this.currentFrame) : fromFrame;
    this.position = Math.max(0, Math.min(this.durationFrames, Math.floor(rawStart)));
    this.scheduledTo = this.position;
    this.nextTime = this.ctx.currentTime + 0.06;
    this.anchorFrame = this.position;
    this.anchorTime = this.nextTime;
    this._playing = true;
    this.stopSources();
    this.fillSchedule();
    this.watchEnd();
    this.emit();
    return true;
  }

  pause() {
    if (!this._playing) return;
    this.position = this.currentFrame;
    this._playing = false;
    this.stopSources();
    this.clearEndTimer();
    this.emit();
  }

  async toggle() {
    if (this._playing) { this.pause(); return false; }
    return this.play();
  }

  seek(seconds) {
    const clamped = Math.max(0, Math.min(Number(seconds) || 0, this.durationSeconds));
    const frame = clamped * SR;
    const wasPlaying = this._playing;
    this.position = frame;
    this._playing = false;
    this.stopSources();
    this.clearEndTimer();
    this.scheduledTo = frame;
    if (wasPlaying) void this.play(frame);
    else this.emit();
  }

  watchEnd() {
    this.clearEndTimer();
    if (typeof setInterval !== 'function') return;
    this.endTimer = setInterval(() => {
      if (!this._playing) return;
      this.fillSchedule();
      if (this.position >= this.durationFrames && this.scheduledTo >= this.durationFrames) {
        const at = this.currentFrame;
        if (at >= this.durationFrames - 32) {
          this.position = this.durationFrames;
          this._playing = false;
          this.stopSources();
          this.clearEndTimer();
          this.emit();
        }
      }
    }, 250);
  }

  clearEndTimer() {
    if (this.endTimer) { clearInterval(this.endTimer); this.endTimer = null; }
  }

  /** 停播并清空当前歌曲的时间轴（切换歌曲 / 重新生成时调用）。 */
  reset() {
    this.stopSources();
    this.clearEndTimer();
    this.chunks = [];
    this.peaks = [];
    this.durationFrames = 0;
    this.position = 0;
    this.scheduledTo = 0;
    this._playing = false;
    this.emit();
  }

  /** 兼容旧名：停止播放（保留已加载的时间轴与位置）。 */
  stop() { this.pause(); }

  close() {
    this.reset();
    if (this.ctx) {
      try { this.ctx.close(); } catch (e) { /* 可能已被关闭 */ }
    }
    this.ctx = null;
    this.gain = null;
    this.listeners.clear();
  }
}
