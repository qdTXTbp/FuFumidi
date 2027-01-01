import { intervalTree, nextLive, pedalSpans, heldUntil, upperTime } from './event-window.js';
// 播放器（lookahead 调度 + 变速 / 循环 / 跳转）——从 legacy FuFumidi.html 抽取
import { measureMap, meterPulse } from './measure_map.js';
import { clamp } from './util.js';
import { articulationPlan } from './expression-map.js';

/* 节拍器咔哒声：返回已排队的振荡器，交给调用方登记以便随时取消 */
function metroClick(ctx, time, accent, out) {
  time = Math.max(0, time);
  const o = ctx.createOscillator();
  o.type = 'square';
  o.frequency.value = accent ? 1760 : 1175;
  const g = ctx.createGain();
  g.gain.setValueAtTime(accent ? 0.5 : 0.3, time);
  g.gain.exponentialRampToValueAtTime(0.0001, time + 0.06);
  o.connect(g); g.connect(out);
  o.start(time); o.stop(time + 0.07);
  return o;
}

import { sortedGaps, nextSkipTarget, leadingSilenceEnd } from './skip_silence.js';

export class Player {
  constructor(synth) {
    this.syn = synth; this.ctx = synth.ctx;
    this.song = null; this.events = [];
    // 通道事件（CC / 弯音）与音符分开存放：音符靠 lookahead 建节点，通道事件只是状态变更
    this.ctlEvents = []; this.ccursor = 0;
    this._controlColumns = new Map();
    this.playing = false; this.pausedTick = 0;
    this.scale = 1; this.loop = false; this.loopStart = 0; this.loopEnd = 0;
    this.metro = false; this.metroTick = 0;
    // 已排队但还没响完的节拍器振荡器。节拍器会在预排窗口内一次排完（SF2 音序器路径下
    // 窗口可达 30s），若只翻标志位不取消这些振荡器，关掉节拍器/暂停/跳转后它们仍会
    // 按原时间轴继续响，最多约 30 秒。
    this._metroNodes = [];
    this.onEnd = null; this._timer = null;
    // 硬件 MIDI 输出等外部旁听回调：onNote(n, noteTime, noteEndTime) / onStop()
    this.onNote = null; this.onStop = null;
    // 预排窗口（秒）：基础 1.0s。主线程被重操作（切页 / 乐谱重绘）阻塞时，阻塞期间无法
    // 调度新音符——窗口越大，可容忍的阻塞越长（音符节点由 Web Audio 渲染线程按绝对时间
    // 发声；SF2 worklet 路径则把事件写入音频线程音序器）。bumpAhead 在可预见的重操作前
    // 临时扩到 2.5s。
    this.AHEAD_BASE = 1.0;
    this.aheadSec = this.AHEAD_BASE;
    this._aheadTimer = null;
    // ★ 跳过空白片段（默认关，见 skip_silence.js 顶部说明）：
    //   gaps 是"没有音符的空档"列表，在 prepare() 里按当前曲目重算。
    this.skipSilence = false;
    this.skipMinGap = 2.5;
    this.skipLead = 0.2;
    this.gaps = [];
    this.onSkip = null;          // (fromSec, toSec) => void，给界面做提示用
  }
  load(song, prepared) {
    this.song = song;
    this.pausedTick = this.loopStart = this.loopEnd = 0;
    this.loop = false;
    this.timing = { scheduled:0, late:0, expired:0, maxLateMs:0, maxWakeMs:0 };
    this._lastWake = null;
    if (prepared && prepared.song===song && !song.arrange && !song.ksMap && !song.exprMap) {
      this.meters = measureMap(song);
      this.events = prepared.events;
      this._eventTree = prepared.tree;
      this._indexControls(prepared.controls);
      this._rebuildGaps();
    } else this.prepare();
  }

  /** 设置"跳过空白片段"。on=false 即关闭（用户默认）；minGap 是最短空档秒数。*/
  setSkipSilence(on, minGap, lead) {
    this.skipSilence = !!on;
    if (Number(minGap) > 0) this.skipMinGap = Number(minGap);
    if (Number(lead) >= 0) this.skipLead = Number(lead);
    this._rebuildGaps();
  }

  _rebuildGaps() {
    if (!this.skipSilence || !this.song) { this.gaps = []; return; }
    this.gaps = sortedGaps(this.events, this.song.baseSec, this.skipMinGap);
    //   **歌曲秒**。直接拿 tick 当秒算，开头静音算出来的目标是"几万秒"，seek 被钳到曲尾，
    //   play() 又因为"已到曲尾"把位置重置成 0 —— 表现就是「开头跳空白点了没反应」。
  }

  /** 事件表换算成"歌曲秒"（events 里是 tick；空档表与 seek 都要用秒）。*/
  _eventsSec() {
    const bs = this.song && this.song.baseSec;
    if (!bs) return [];
    return this.events.map((e) => ({ start: bs(e.start), end: bs(e.end) }));
  }

  /** 开头静音（默认跳）：把播放位置挪到第一个音符前一点点。返回是否挪了。*/
  skipLeadingSilence(minSec = 1.0, lead = 0.5) {
    if (this.loop && (this.loopStart > 0 || this.loopEnd < this.song.totalTicks)) return false;
    const first=this.events.find(n=>n.end>n.start);
    const end = first ? leadingSilenceEnd([{start:this.song.baseSec(first.start),end:this.song.baseSec(first.end)}], minSec) : null;
    if (end == null) return false;
    const target = Math.max(0, end - lead);
    if (this.currentSec() >= target) return false;
    this.seekSec(target);
    return true;
  }
  prepare() {
    this.meters = measureMap(this.song);
    const arr = [];
    const st = this.song.chanStateAt;
    /* ★ 技法动作（§3.7）：`song.ksMap` + `song.exprMap` 存在时，
       PC 变成"该时刻之后的音符音色"，CC 进通道事件表，力度系数直接乘到音符速度上。
       放在播放器里做，所有 `player.load(song)` 的调用点（换音色、改 BPM、载入…）都自动跟着走。 */
    const plans = new Map();
    if (this.song && (this.song.ksMap || this.song.exprMap)) {
      for (const tr of this.song.tracks) {
        plans.set(tr, articulationPlan(tr, this.song.ksMap || {}, this.song.exprMap || {}));
      }
    }
    // P1-1c：编排页的 clip 是播放的真源。此前 arrange 只被导出读取，
    // 播放器永远读 song.tracks，导致移动/裁剪/静音片段完全不出声。
    const arrange = this.song && this.song.arrange;
    const clipList = arrange && Array.isArray(arrange.clips) ? arrange.clips : [];
    const arrangeTracks = arrange && Array.isArray(arrange.tracks) ? arrange.tracks : [];
    if (Array.isArray(arrange?.clips) && arrangeTracks.length) {
      const flags = new Map(arrangeTracks.map((t) => [String(t.id), t]));
      const anySolo = arrangeTracks.some((t) => t.solo);
      const trackIndexById = (id) => {
        const m = /^t(\d+)$/.exec(String(id || ''));
        if (m) return Number(m[1]);
        const byName = (this.song.tracks || []).findIndex((tr) => tr.name === id);
        return byName >= 0 ? byName : -1;
      };
      for (const c of clipList) {
        if (c.muted) continue;
        const flag = flags.get(String(c.trackId));
        if (flag && (flag.mute || (anySolo && !flag.solo))) continue;
        const srcIdx = trackIndexById(c.sourceTrackId || c.trackId);
        const tr = (this.song.tracks || [])[srcIdx];
        if (!tr || !Array.isArray(tr.notes)) continue;
        const clipFrom = Math.max(0, Number(c.offsetTick) || 0);
        const clipLen = Math.max(1, (Number(c.endTick) || 0) - (Number(c.startTick) || 0));
        const clipTo = clipFrom + clipLen;
        const place = Math.max(0, Number(c.startTick) || 0);
        for (const n of tr.notes) {
          if (n.muted || n.start < clipFrom || n.start >= clipTo) continue;
          const start = place + (n.start - clipFrom);
          const end = start + Math.max(1, n.end - n.start);
          const ch = n.ch != null ? n.ch : (tr.ch != null ? tr.ch : 0);
          const st0 = st ? st(ch, n.start) : null;
          arr.push({
            start, end, midi: n.midi, vel: n.vel, bend: Number(n.bend) || 0,
            trk: tr.index, ch,
            prog: st0 && st0.program != null ? st0.program : tr.program,
            bank: st0 ? st0.bank : 0,
            // 鼓通道：除了标准的 ch9，还要认 XG / GS 的「用 Bank Select MSB=127 把任意通道设成鼓」。
            // 日系 MIDI（SC-88Pro / XG 制作）常这么写，只按 ch9 判断会让那些音符走旋律音色，
            // 听感就是「手机端有牛铃、电脑端没有」。
            isDrum: ch === 9 || (st0 && st0.bank === 127),
          });
        }
      }
    } else {
    for (const tr of this.song.tracks) for (const n of tr.notes) {
      // 编辑器里静音的音符不参与发声（导出 MIDI 仍保留，避免编辑动作丢音符）
      if (n.muted) continue;
      // 通道取「音符自己的通道」，而不是轨序号：轨号与 MIDI 通道并不一一对应
      // （24 轨的文件里轨 16 才是 ch9 鼓、轨 20~22 各自是 ch15），用轨号会让
      // 轨 15~22 全挤到同一个通道，甚至被鼓轨把整条通道改成鼓组。
      // 音色/音色库同样要取「该通道在该时刻」的状态：文件里会中途换音色，
      // program/bank 是通道级状态，也可能写在别的轨里。
      const ch = n.ch != null ? n.ch : (tr.ch != null ? tr.ch : 0);
      const s = st ? st(ch, n.start) : null;
      const plan = plans.get(tr);
      const artProg = plan ? plan.progAt(n.start) : null;
      const velFactor = plan ? plan.velAt(n.start) : 1;
      arr.push({
        start: n.start, end: n.end, midi: n.midi,
        vel: n.vel == null ? n.vel : clamp(Math.round(n.vel * velFactor), 1, 127),
        trk: tr.index,                                   // 仅用于轨道音量/声像路由
        ch,
        prog: artProg != null ? artProg
          : (s && s.program != null ? s.program : tr.program),
        bank: s ? s.bank : 0,
        // 同上：ch9 或 Bank MSB=127（XG/GS 把任意通道设成鼓）
        isDrum: ch === 9 || (s && s.bank === 127),
      });
    }

    }
    arr.sort((a, b) => a.start - b.start || a.midi - b.midi);
    this.events = arr;

    // 通道事件（CC / 弯音）：音量(CC7)、声像(CC10)、表情(CC11)、延音(CC64)、弯音等
    // 「演奏信息」在 MIDI 里是通道级事件，手机端 BASSMIDI 直接播放它们，电脑端此前完全忽略。
    // 这里与音符放在同一条时间轴上调度；库号 CC0/CC32 除外（音色库选择由 synth 做缺库回退）。
    const ctl = [];
    for (const tr of this.song.tracks) {
      const plan0 = plans.get(tr);
      if (plan0) {
        for (const c of plan0.ccs) {
          // 与下面同一条规则：CC0/CC32 是库选择，交给 synth 处理，不在这里当普通 CC 发
          if (c.cc === 0 || c.cc === 32) continue;
          ctl.push({ start: c.tick || 0, kind: 'cc', ch: c.ch != null ? (c.ch & 0x0f) : (tr.ch != null ? tr.ch : 0), cc: c.cc, val: c.cv });
        }
      }
      for (const c of (tr.ccs || [])) {
        if (!c || c.cc == null || c.ch == null || c.cc === 0 || c.cc === 32) continue;
        ctl.push({ start: c.tick || 0, kind: 'cc', ch: c.ch, cc: c.cc, val: c.cv });
      }
      for (const e of (tr.events || [])) {
        if (e.type !== 'bend' || e.ch == null) continue;
        ctl.push({ start: e.tick || 0, kind: 'bend', ch: e.ch, val: e.val });
      }
    }
    ctl.sort((a, b) => a.start - b.start);
    const pedals=pedalSpans(ctl,this.song.totalTicks);
    if(pedals.size)for (const n of this.events) {
      const list=pedals.get(n.ch&15);
      if(list)n.end=heldUntil(list,n.end);
    }
    // ★ 文件里「踏板按下但没有抬起」的收尾（大量 MIDI 有这种缺陷）：
    //   FluidSynth 的 sustain 是通道级状态，CC64≥64 时所有 note-off 只把声部标记为
    //   sustained、不释放；没有 CC64=0 就一直挂着，声部越积越多、声音永不消失。
    //   这里对每个通道在曲尾补一条 CC64=0，让收尾一定落到「踏板抬起」而不是靠 panic 兜。
    //   必须在上面的 sustainIntervals 算完之后补，否则识别不出「哪段没抬起」。
    const lastSustain = new Map();
    for (const c of ctl) if (c.kind === 'cc' && c.cc === 64) lastSustain.set(c.ch & 15, c.val);
    let sustainPatched = false;
    for (const [ch, val] of lastSustain) {
      if (val >= 64) { ctl.push({ start: this.song.totalTicks || 0, kind: 'cc', ch, cc: 64, val: 0 }); sustainPatched = true; }
    }
    if (sustainPatched) ctl.sort((a, b) => a.start - b.start);
    this._indexControls(ctl);
    this._eventTree=intervalTree(this.events);
    this._rebuildGaps();
  }
  // 通道事件里第一个不早于 tick 的下标
  _indexControls(ctl) {
    this.ccursor=0;
    this.ctlEvents=ctl;
    const columns=this._controlColumns=new Map();
    for (const c of ctl) {
      const key=(c.ch&15)*129+(c.kind==='bend'?128:c.cc);
      if(!columns.has(key))columns.set(key,[]);
      columns.get(key).push(c);
    }
  }
  _firstCtlIndex(tick) {
    const ev = this.ctlEvents || [];
    let lo = 0, hi = ev.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (ev[m].start <= tick) lo = m + 1; else hi = m; }
    return lo;
  }
  // 播放/拖动到 tick 处重新开始时，补发该时刻之前已经生效的通道状态。
  // 不补的话，跳转后引擎里的音量/声像/表情/延音还是旧值（或默认值），听起来就和手机端不同。
  _applyCtlBaseline(tick) {
    if (!this.syn || !this.syn.midiEvent) return;
    const t = this.ctx.currentTime;
    const current=[];
    for (const column of this._controlColumns.values()) {
      const i=upperTime(column,tick,'start')-1;
      if(i>=0)current.push(column[i]);
    }
    // Control columns preserve their original order within each tick.
    for(const c of current.sort((a,b)=>a.start-b.start)){
      const {start,...event}=c;
      this.syn.midiEvent(t,event);
    }
  }
  noteTime(n) { return this.startSec + (this.song.baseSec(n.start) - this.song.baseSec(this.startTick)) * this.scale; }
  noteEndTime(n) { return this.startSec + (this.song.baseSec(n.end) - this.song.baseSec(this.startTick)) * this.scale; }
  play() {
    if (!this.song || this.playing) return;
    if (this.loop && (this.pausedTick < this.loopStart || this.pausedTick >= this.loopEnd)) this.pausedTick = this.loopStart;
    if (this.pausedTick >= this.song.totalTicks) this.pausedTick = 0;
    this.playing = true;
    this.startTick = this.pausedTick;
    this.startSec = this.ctx.currentTime + 0.05;
    this.cursor = this._firstIndex(this.startTick);
    this._cbCursor = this.cursor;
    this.ccursor = this._firstCtlIndex(this.startTick);
    this._applyCtlBaseline(this.startTick);
    this.metroTick = this.startTick;
    this.syn.applyRouting();
    clearInterval(this._timer);
    this._timer = setInterval(() => this._sched(), 25);
  }
  _firstIndex(tick) {
    return nextLive(this.events,this._eventTree,tick);
  }
  pause() {
    if (!this.playing) return;
    this._lastWake = null;
    const tick = this.currentTick();
    this.playing = false;
    this.pausedTick = tick;
    clearInterval(this._timer); this._timer = null;
    clearTimeout(this._aheadTimer); this._aheadTimer = null; this.aheadSec = this.AHEAD_BASE;
    this._clearMetro();
    this.syn.allStop();
    if (this.onStop) this.onStop();
  }
  // 取消所有已排队的节拍器点击声（关闭节拍器 / 暂停 / 跳转 / 变速重排时都必须调用，
  // 否则旧时间轴上的点击声会与新排的一起响）
  _clearMetro() {
    if (!this._metroNodes.length) return;
    for (const x of this._metroNodes) { try { x.o.stop(); } catch (e) {} }
    this._metroNodes.length = 0;
  }
  // 临时扩大预排窗口并立即预排一次：用于切页/重渲染等即将阻塞主线程的场景，
  // 预排的音符由 Web Audio 渲染线程按绝对时间发声，主线程阻塞不断流。
  bumpAhead(sec = 2.5, ms = 6000) {
    if (!this.playing) return;
    this.aheadSec = sec;
    // SF2 ScriptProcessor 回退路径的音符经主线程 setTimeout 触发，同步放宽迟到容忍度
    // 避免成片掉音（worklet 音序器路径不受影响）；内联合成器同步放宽 live 修剪上限，
    // 避免预排的待发声振荡器被提前杀掉。
    if (this.syn) {
      this.syn._sf2LateTol = Math.min(0.3, sec * 0.15);
      this.syn._liveLimit = 1500;
    }
    clearTimeout(this._aheadTimer);
    this._aheadTimer = setTimeout(() => {
      this.aheadSec = this.AHEAD_BASE;
      if (this.syn) { this.syn._sf2LateTol = 0.04; this.syn._liveLimit = 1024; }
    }, ms);
    this._sched();
  }
  stop() { this.pause(); this.pausedTick = 0; }
  seekTick(tick) {
    if (!this.song) return;
    this.pausedTick = clamp(tick, 0, this.song.totalTicks);
    if (this.playing) this._restartAt(this.pausedTick);
  }
  seekSec(sec) {
    if (!this.song) return;
    // sec 是歌曲时间轴上的刻度（与 currentSec / totalSec 同量纲），不随倍速伸缩
    this.seekTick(this.song.secToTick(sec));
  }
  _restartAt(tick, startSec = this.ctx.currentTime + 0.05, schedule = true) {
    this._clearMetro();
    this.syn.allStop();
    this.startTick = tick;
    this.startSec = startSec;
    this.cursor = this._firstIndex(tick);
    this._cbCursor = this.cursor;
    this.ccursor = this._firstCtlIndex(tick);
    this._applyCtlBaseline(tick);
    this.metroTick = tick;
    if (schedule) this._sched();
  }
  // setScale(speed)：speed 是「播放速度倍率」——1 = 原速，2 = 快一倍，0.5 = 慢一半，
  // 与界面上的「速度倍率 / BPM」同向（调用方直接传 state.tempo）。
  //
  // 内部一律使用 this.scale = 墙上时间 / 歌曲时间（= 1/speed），调度换算都基于它：
  // noteTime 用它把歌曲时间差放大成墙上时间差，currentTick 用它除回去。
  // 之前这里直接把 speed 赋给 this.scale，于是界面按「加速」按钮实际把曲子放慢了，
  // BPM 输入框填 240 得到一半速度 —— 方向整个是反的。收敛在这一处换算，
  // 调用方（app.ts / ViewEdit / EditorCanvas）无需各自记得取倒数。
  // ★ 顺序不能反（2026-10-14 实测踩到）：**先按旧倍率取当前位置，再改 this.scale**。
  //   currentTick() 是用 this.scale 把"墙上经过的时间"折回歌曲时间的 —— 先改倍率再取位置，
  //   等于把已经按旧倍率走过的时长按新倍率重算：从 2× 切回 1× 时位置直接回撤一半，
  //   用户长按 → 快进、松手后会觉得"被倒回去一段"。改倍速（含临时倍率）都会命中。
  setScale(speed) {
    const sp = Number(speed) > 0 ? Number(speed) : 1;
    const t = this.playing ? this.currentTick() : this.pausedTick;
    this.scale = 1 / sp;
    if (this.playing) { this.pausedTick = t; this._restartAt(t); }
  }
  setLoop(on, a, b) {
    this.loopStart = a != null ? a : 0;
    this.loopEnd = b != null ? b : this.song ? this.song.totalTicks : 0;
    this.loop = !!(on && this.loopEnd > this.loopStart);
  }
  setMetronome(on) {
    this.metro = !!on;
    this._clearMetro();   // 开关切换都可能重排时间轴，先把旧的取消掉，避免两套点击声叠加
    if (this.song) this.metroTick = this.playing ? this.currentTick() : this.pausedTick;
  }
  currentTick() {
    if (!this.playing) return this.pausedTick;
    // A seek has a short audio scheduling lead. Hold the requested position
    // during that interval so a pause or tempo change cannot rewind the head.
    if (this.ctx.currentTime <= this.startSec) return this.startTick;
    const rel = (this.ctx.currentTime - this.startSec) / this.scale;
    let sec = this.song.baseSec(this.startTick) + rel;
    // A paint or pause can run before the transport's next scheduler tick.
    // Project the same half-open interval as _sched, even after a long stall.
    if (this.loop) {
      const end = this.song.baseSec(this.loopEnd);
      if (sec >= end - 1e-9) {
        const start = this.song.baseSec(this.loopStart);
        const span = end - start;
        if (span > 0) {
          const phase = Math.max(0, sec - end) % span;
          sec = start + (phase > span - 1e-9 ? 0 : phase);
        }
      }
    }
    return this.song.secToTick(sec);
  }
  // 歌曲时间轴上的当前位置（秒），与 song.totalSec 同量纲 —— 倍速只改变它推进的快慢，
  // 不改变它的刻度。此前返回值多乘了一次 this.scale，于是倍速 ≠ 1 时：播放时间文本翻倍、
  // 曲尾淡出（按 totalSec - currentSec 判断）失效或中途误触发。
  currentSec() { return this.song.baseSec(this.currentTick()); }
  progress() { return this.song.totalSec ? this.currentSec() / this.song.totalSec : 0; }
  _sched() {
    if (!this.playing) return;
    // 孤儿音兜底：音序器里的 note-off 万一没生效（队列被清 / 时钟停走），
    // 这条音会一直响到下次 panic。每趟（25ms）扫一次「已过结束时刻仍活着的音符」，
    // 补发直连 note-off。判定与实现见 synth.sweepStuckNotes。
    if (this.syn && this.syn.sweepStuckNotes) { try { this.syn.sweepStuckNotes(); } catch (e) {} }
    // ★ 跳过空白片段：位置落在"没有音符的空档"里就直接跳到空档末尾（留 lead 余量）。
    //   放在调度最前面 —— 跳完游标已经重排，本趟不能再按旧游标往后排。
    if (this.loop) {
      const now = this.ctx.currentTime;
      const boundary = this.noteTime({start:this.loopEnd});
      if (now >= boundary) {
        // Carry scheduler lateness onto the original audio clock. Never add
        // another startup delay per pass, even after a long UI stall.
        const duration = (this.song.baseSec(this.loopEnd) - this.song.baseSec(this.loopStart)) * this.scale;
        if (duration > 0) {
          const cycle = boundary + Math.floor((now - boundary + 1e-9) / duration) * duration;
          const late = now - cycle;
          if (late <= .03) {
            // A normal scheduler tick can arrive 25 ms late. Keep the
            // downbeat in the queue at its nominal time.
            this._restartAt(this.loopStart, cycle, false);
          } else {
            const tick = this.song.secToTick(this.song.baseSec(this.loopStart) + late/this.scale);
            this._restartAt(tick, now, false);
          }
        }
      }
    }
    const bounded = this.loop && (this.loopStart > 0 || this.loopEnd < this.song.totalTicks);
    if (!bounded && this.skipSilence && this.gaps.length) {
      const from = this.currentSec();
      const to = nextSkipTarget({
        gaps: this.gaps, sec: from, lead: this.skipLead,
        totalSec: this.song ? this.song.totalSec : Infinity,
      });
      if (to != null) {
        this.seekSec(to);                 // 播放中会走 _restartAt：allStop + 重排游标
        if (this.onSkip) { try { this.onSkip(from, to); } catch (_) {} }
        return;
      }
    }
    // SF2 音序器路径：事件写入音频线程音序器后按绝对 tick 自行分发，预排窗口额外扩到
    // 30s——主线程长任务（切页 / 乐谱重绘 / 大文件渲染）阻塞远超 aheadSec 也不会断粮。
    // 其余路径（内置合成器 / ScriptProcessor 回退）维持 aheadSec（预排即创建节点，窗口大内存涨）。
    const now=this.ctx.currentTime;
    const timing=this.timing;
    if(timing && this._lastWake!=null)timing.maxWakeMs=Math.max(timing.maxWakeMs,(now-this._lastWake)*1000);
    this._lastWake=now;
    // Preserve the audio-thread lookahead. Populate distant events in small
    // batches without ever deferring imminent notes, CCs or hardware callbacks.
    const sequencer=this.syn?._sf2SeqMode;
    const ahead = now + this.aheadSec + (sequencer ? 30 : 0);
    const urgent = now + Math.max(.36,Math.min(.6,this.aheadSec));
    let scheduledBatch = 0;
    const ev = this.events;
    const cutoff = bounded ? this.noteTime({ start: this.loopEnd }) : Infinity;
    // 节点预算软上限（只对「预排即建节点」的内置合成器路径有效）。
    // 该路径的节点数 ≈ 预排窗口 ×（窗口内密度 + 尾音），而预排窗口越长越能容忍主线程卡顿，
    // 于是极密段落必然与 1024 的节点预算冲突：构造曲目 large-60k 平均 160 音符/秒、实测段落
    // 约 180 音符/秒（每音符约 4.4 个节点 ⇒ 约 790 节点/秒），1 秒窗口加尾音就顶到 1024，
    // pruneLive 于是每 25ms 丢弃一批「还排在窗口里」的节点（实测 336 节点/秒被丢）。
    // 这里改成：占用接近预算时本趟不再往后排，把「丢音」换成「预排窗口变浅」。
    // 按上述密度换算，窗口由 1.0s 收到约 0.67s；窗口只影响主线程卡顿的容忍度，不影响已经
    // 在响的内容，下一趟（25ms 后）节点随发声自然回收，继续往后排。
    // 普通曲目（库中最密 31 音符/秒，窗口内约 180 个节点）永远碰不到这个上限，行为不变。
    const limit = this.syn && this.syn._liveLimit ? this.syn._liveLimit : 0;
    const softCap = limit ? Math.floor((limit * 3) / 4) : 0;
    if (softCap && this.syn.expireLive) this.syn.expireLive();
    while (this.cursor < ev.length) {
      const n = ev[this.cursor];
      if (bounded && n.start >= this.loopEnd) break;
      if (n.end <= this.startTick) { this.cursor=nextLive(ev,this._eventTree,this.startTick,this.cursor+1); continue; }
      const t = Math.max(this.startSec, this.noteTime(n));
      if (t > ahead || (sequencer && t>urgent && scheduledBatch>=512)) break;
      const e = Math.min(cutoff, this.noteEndTime(n));
      if (e < this.ctx.currentTime - 0.03) { if(timing)timing.expired++; this.cursor++; continue; }
      if (timing) {
        timing.scheduled++;
        const late=this.ctx.currentTime-t;
        if (late>0) {timing.late++;timing.maxLateMs=Math.max(timing.maxLateMs,late*1000);}
      }
      this.syn.noteOn(t, n, e);
      scheduledBatch++;
      this.cursor++;
      if (softCap && this.syn.live.length >= softCap) break;
    }
    // 通道事件（CC / 弯音）：与音符同一条时间轴。它们是状态变更而非发声事件，
    // 迟到也要补发（跳转/主线程卡顿后直接落到最新状态），所以不做丢弃判断。
    const cev = this.ctlEvents;
    const cbatch=this.ccursor;
    while (this.ccursor < cev.length) {
      const c = cev[this.ccursor];
      const tc = this.noteTime(c);
      if (tc > ahead || tc >= cutoff || (sequencer && tc>urgent && this.ccursor-cbatch>=512)) break;
      this.syn.midiEvent(tc, c);
      this.ccursor++;
    }
    // 硬件 MIDI 旁听：与可听时刻同步（单独游标，仅推进到可听窗口内的事件才回调），
    // 否则大预排窗口会让外接音源提前 30s 发声。
    if (this.onNote) {
      if (this._cbCursor == null || this._cbCursor > this.cursor) this._cbCursor = this.cursor;
      while (this._cbCursor < this.cursor) {
        const n = this.events[this._cbCursor];
        if (n.end <= this.startTick) { this._cbCursor=Math.min(this.cursor,nextLive(ev,this._eventTree,this.startTick,this._cbCursor+1)); continue; }
        const t = Math.max(this.startSec, this.noteTime(n));
        if (t > this.ctx.currentTime + 0.35 + 1e-9) break;
        const e = Math.min(cutoff, this.noteEndTime(n));
        if (e >= this.ctx.currentTime - 0.03) this.onNote(n, t, e);
        this._cbCursor++;
      }
    } else {
      this._cbCursor = this.cursor;
    }
    if (this.metro && this.song) {
      // 丢弃已经响完的登记项，让列表长度只与预排窗口内还剩几声成正比
      const nowT = this.ctx.currentTime;
      if (this._metroNodes.length) this._metroNodes = this._metroNodes.filter(x => x.end > nowT);
      while (true) {
        const {tick,accent} = meterPulse(this.meters, this.song.tpb, this.metroTick);
        if (tick >= this.song.totalTicks) break;
        const t = this.startSec + (this.song.baseSec(tick) - this.song.baseSec(this.startTick)) * this.scale;
        if (t > ahead || t >= cutoff) break;
        if (t >= nowT - 0.03) {
          this._metroNodes.push({ o: metroClick(this.ctx, t, accent, this.syn.master), end: t + 0.07 });
        }
        this.metroTick = tick + 1;
      }
    }
    if (!this.loop && this.cursor >= ev.length && this.playing) {
      const lastEnd = ev.length ? this.noteEndTime({ end: this._endPrefix?.[ev.length - 1] ?? ev[ev.length - 1].end }) : 0;
      if (this.ctx.currentTime >= lastEnd + 0.12) {
        this.pause(); this.pausedTick = 0; this.seekTick(0);
        if (this.onEnd) this.onEnd();
      }
    }
  }
}
