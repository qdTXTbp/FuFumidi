// Pinia：DiffSinger 调教工作台共享状态
// 语义：一个 DiffSinger 工程 = 选定的声库 + 音符序列（音高/歌词/时长，拍制坐标）
//       + BPM + 调教参数（颤音/音分偏移）。模块未启用时本 store 只保留只读状态。
import { defineStore } from 'pinia';
import { bridge, isDesktop } from '../api';
import { parseMidi, buildSong } from '../core/midi.js';
import type { DiffsingerLyricSuggestion } from '../types/ipc';

export interface DsNote {
  id: string;
  startBeat: number;   // 起点（拍，四分音符=1）
  durBeat: number;     // 时长（拍）
  pitch: number;       // MIDI 音高号（60=C4）
  lyric: string;       // 歌词（查声库词典 / 音素）
  vibrato: boolean;
  vibDepth: number;    // 颤音深度（音分）
  vibFreq: number;     // 颤音频率 Hz
  vibFade: number;     // 颤音渐入（ms）
  pitchOffset: number; // 音分偏移 -100..100
}

export const DS_NOTE_DEFAULTS = { vibrato: false, vibDepth: 25, vibFreq: 5.5, vibFade: 0, pitchOffset: 0 };

/** 撤销快照：音符列表 + 选区 + 音高曲线（可视化谱面用）。DsNote 是扁平结构，浅拷贝逐项即可。 */


/* 从曲库曲目读取 MIDI 字节：内存缓存 → IndexedDB → 磁盘镜像 */
async function readSongBytes(song: any): Promise<Uint8Array | null> {
  if (!song) return null;
  if (song.__bytes) return song.__bytes;
  if (bridge?.dbSongGet) {
    const record = await bridge.dbSongGet(song.id).catch(() => null);
    if (record?.bytes?.length) return new Uint8Array(record.bytes);
  }
  try {
    const req = indexedDB.open('fufumidi-db', 1);
    const db: any = await new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
    const row: any = await new Promise((res) => {
      try {
        const rq = db.transaction('songs', 'readonly').objectStore('songs').get(song.id);
        rq.onsuccess = () => res(rq.result || null);
        rq.onerror = () => res(null);
      } catch (e) { res(null); }
    });
    if (row && row.bytes) return new Uint8Array(row.bytes);
  } catch (e) {}
  if (isDesktop && bridge && typeof bridge.readBinary === 'function' && song.meta && song.meta.path) {
    try {
      const r = await bridge.readBinary(song.meta.path);
      const rr = r as any;                  // Uint8Array | {ok,bytes} 两种返回形态
      if (rr && rr.ok && rr.bytes) return new Uint8Array(rr.bytes);
    } catch (e) {}
  }
  return null;
}

/* IndexedDB 打开（与 app store 同库同表结构） */

// 最近一次渲染的 WAV 字节（不进响应式状态，供「导出 WAV」使用）
let _lastWavBytes: Uint8Array | null = null;
export function getLastWavBytes(): Uint8Array | null { return _lastWavBytes; }

export const useDiffsingerStore = defineStore('diffsinger', {
  state: () => ({
    /* 模块状态（主进程为准） */
    enabled: true,   // ★ 默认启用：不再要求用户先手动点「启用模块」
    ready: false,
    depsOk: false,
    depsMissing: [] as string[],
    depsError: '',
    depsSkipped: false,
    vocoderInstalled: false,
    vocoderDir: '',
    /** 通用声码器候选（数据根 vocoder/ 与通用组件位 Dependency/）；**不含**声库自带的 dsvocoder */
    vocoders: [] as { id: string; name: string; path: string }[],
    /** 已装声库声明的说话人并集（多说话人声库的「默认说话人」下拉用） */
    speakerOptions: [] as string[],
    /** 用户选的默认说话人；空 = 引擎用声库声明的第一个 */
    speakerPick: (typeof localStorage !== 'undefined' && localStorage.getItem('fufumidi_ds_speaker_v2')) || '',
    /** 用户选中的通用声码器路径；空串 = 自动（用数据根里那一个默认的） */
    vocoderPick: (typeof localStorage !== 'undefined' && localStorage.getItem('fufumidi_ds_vocoder_v2')) || '',
    checking: false,

    /* 组件安装 */
    runtimeInstalling: false,
    runtimePct: 0,
    runtimeText: '',
    runtimeError: '',

    /* 声库 */
    voicebanks: [] as { name: string; dir: string; size?: number }[],
    registry: [] as any[],
    catalogRevision: 0,
    vbProgress: {} as Record<string, { percent: number; phase?: string; done?: boolean; error?: string; speed?: number; received?: number; total?: number; host?: string; text?: string; canceled?: boolean; canceling?: boolean }>,
    voicebankInfo: null as any,
    inspecting: false,
    /** ModelScope 声库下载进度（跨页签存活；见 initMsProgress 的说明） */
    msProgress: {} as Record<string, any>,
    _msOff: null as null | (() => void),

    /* 工程 */
    /** ★ 轨道级语言（照搬新版上游 USingerTrack.Language）。
     *  OpenUtau 是在轨道上选歌手语言的，**不从歌词自动判断** ——
     *  多语言声库（en/ja/ko/zh）用哪套词典由此决定。 */

    /* 渲染 */

    /* 范围渲染预览 —— 只合成选区内音符（可带前后文） */
    /** 上次范围渲染返回的选区元信息（秒） */
    /** 上次渲染使用的推理链路与后端 */
    /** 推理后端偏好：auto / cpu / cuda / dml */
    /** 推理后端信息（来自 status.gpu） */
    gpu: null as any,
  }),
  getters: {
    hasBridge(): boolean {
      return isDesktop && !!bridge && typeof (bridge as any).diffsingerStatus === 'function';
    },
  },
  actions: {
    /* ---------------- 持久化 ---------------- */
    // ★ 歌曲数据（bpm / notes / 声库 / 音高曲线）已迁到 `stores/singer.ts`，
    //   本 store 只持模块状态，不再落盘工程内容。
    persist() { /* 模块状态由主进程 status 权威，无需本地缓存 */ },
    init() { /* no-op：保留调用点，避免宿主初始化顺序变化 */ },


    /** force=true 跳过主进程 30s 依赖缓存强制重探（GPU 增强包安装/卸载后调用） */
    async loadStatus(force = false) {
      if (!this.hasBridge) return;
      this.checking = true;
      try {
        const s = await (bridge as any).diffsingerStatus(force ? { force: true } : undefined);
        if (s && s.ok) {
          this.enabled = !!s.enabled;
          this.ready = !!s.ready;
          this.depsOk = !!(s.deps && s.deps.ok);
          this.depsMissing = (s.deps && s.deps.missing) || [];
          this.depsError = (s.deps && s.deps.error) || '';
          this.depsSkipped = !!(s.deps && s.deps.skipped);
          this.vocoderInstalled = !!(s.vocoder && s.vocoder.installed);
          this.vocoderDir = (s.vocoder && s.vocoder.dir) || '';
          this.gpu = s.gpu || null;
        }
      } catch (e) {}
      this.checking = false;
    },
    /** 拉取通用声码器候选（进「声库」面板时调一次）。 */
  async loadVocoders() {
    try {
      const b = (window as any).fuBridge;
      if (!b || !b.diffsingerVocoders) return;
      const r = await b.diffsingerVocoders();
      if (r && r.ok) this.vocoders = r.items || [];
    } catch (e) { /* 拉不到就只显示「自动」，不影响渲染 */ }
  },

  /** 选通用声码器（空串 = 自动）。落 localStorage：这是界面偏好，不随曲目走。 */
  setVocoder(p: string) {
    this.vocoderPick = p || '';
    try {
      if (this.vocoderPick) localStorage.setItem('fufumidi_ds_vocoder_v2', this.vocoderPick);
      else localStorage.removeItem('fufumidi_ds_vocoder_v2');
    } catch (e) {}
  },

  /** 拉取已装声库的说话人并集（进「声库」面板时调一次）。 */
  async loadSpeakers() {
    try {
      const b = (window as any).fuBridge;
      if (!b || !b.diffsingerSpeakers) return;
      const r = await b.diffsingerSpeakers();
      if (r && r.ok) this.speakerOptions = r.speakers || [];
    } catch (e) { /* 拉不到就不显示下拉，不影响渲染 */ }
  },

  /** 选默认说话人（空 = 自动）。落 localStorage：界面偏好，不随曲目走。 */
  setSpeaker(name: string) {
    this.speakerPick = name || '';
    try {
      if (this.speakerPick) localStorage.setItem('fufumidi_ds_speaker_v2', this.speakerPick);
      else localStorage.removeItem('fufumidi_ds_speaker_v2');
    } catch (e) {}
  },

  async setEnabled(on: boolean): Promise<string> {
      if (!this.hasBridge) return '桌面版不可用';
      const r = await (bridge as any).diffsingerSetEnabled(!!on);
      if (r && r.ok) {
        this.enabled = !!r.enabled;
        await this.loadStatus();
        return '';
      }
      return (r && r.error) || '操作失败';
    },

    /* ---------------- 组件安装（启用后才允许） ---------------- */
    async installRuntime(): Promise<string> {
      if (!this.hasBridge) return '桌面版不可用';
      if (this.runtimeInstalling) return '组件安装已在进行中';
      this.runtimeInstalling = true;
      this.runtimePct = 0;
      this.runtimeText = '';
      this.runtimeError = '';
      let off = () => {};
      try {
        off = (bridge as any).onDiffsingerRuntimeProgress((p: any) => {
          if (!p) return;
          if (typeof p.percent === 'number' && p.percent >= 0) this.runtimePct = p.percent;
          if (p.text) this.runtimeText = String(p.text);
          if (p.phase === 'error') this.runtimeError = p.text || '安装失败';
        });
        const r = await (bridge as any).diffsingerInstallRuntime();
        if (r && r.ok) {
          await this.loadStatus();
          await this.loadVocoders();
          return '';
        }
        return (r && r.error) || '安装失败';
      } catch (e) {
        return String((e as any) && (e as any).message || e);
      } finally {
        off();
        this.runtimeInstalling = false;
      }
    },
    async cancelRuntimeInstall() {
      if (this.hasBridge) { try { await (bridge as any).diffsingerCancelRuntimeInstall(); } catch (e) {} }
      this.runtimeInstalling = false;
    },
    async uninstallRuntime(alsoVoicebanks: boolean): Promise<string> {
      if (!this.hasBridge) return '桌面版不可用';
      const r = await (bridge as any).diffsingerUninstallRuntime({ alsoVoicebanks });
      if (r && r.ok) { await this.loadStatus(); await this.refreshVoicebanks(); return ''; }
      return (r && r.error) || '清理失败';
    },

    /* ---------------- 声库管理 ---------------- */
    async refreshVoicebanks() {
      if (!this.hasBridge) return;
      try {
        const r = await (bridge as any).diffsingerListVoicebanks();
        // ★ 只维护「已装列表」——「当前用哪个声库」是**轨道**的事（`singer.ts`），
        //   本 store 不再持有 selected 语义。
        this.voicebanks = (r && r.list) || [];
        this.catalogRevision++;
      } catch (e) {}
    },
    async refreshRegistry() {
      if (!this.hasBridge) return;
      try {
        const r = await (bridge as any).diffsingerVoicebankRegistry();
        this.registry = (r && r.list) || [];
      } catch (e) {}
    },
    async refreshImport(result: { kind?: string; dir?: string }) {
      await this.loadStatus();
      if (result.kind === 'vocoder') {
        await this.loadVocoders();
        // Primary is the automatic selection, imported alternatives have a
        // distinct configuration folder in Dependency.
        this.setVocoder(this.vocoders.find(v => v.path === result.dir)?.path || '');
        this.catalogRevision++;
      } else {
        await this.refreshVoicebanks();
      }
    },
    async importZip(): Promise<string> {
      if (!this.hasBridge) return '桌面版不可用';
      const r = await (bridge as any).diffsingerImportVoicebankZip();
      if (r && r.ok) { await this.refreshImport(r); return ''; }
      if (r && r.canceled) return '';
      return (r && r.error) || '导入失败';
    },
    async importZipFromPath(p: string): Promise<string> {
      if (!this.hasBridge) return '桌面版不可用';
      const r = await (bridge as any).diffsingerImportVoicebankZip(p);
      if (r && r.ok) { await this.refreshImport(r); return ''; }
      return (r && r.error) || '导入失败';
    },
    async deleteVoicebank(dir: string): Promise<string> {
      if (!this.hasBridge) return '桌面版不可用';
      const r = await (bridge as any).diffsingerDeleteVoicebank(dir);
      if (r && r.ok) { await this.refreshVoicebanks(); return ''; }
      return (r && r.error) || '删除失败';
    },
    async downloadVoicebank(id: string): Promise<string> {
      if (!this.hasBridge) return '桌面版不可用';
      let off = () => {};
      if (this.vbProgress[id] && !this.vbProgress[id].done) return '';
      this.vbProgress = { ...this.vbProgress, [id]: { percent: 0, phase: 'download' } };
      try {
        off = (bridge as any).onDiffsingerVoicebankProgress((p: any) => {
          if (!p || p.id !== id) return;
          // ★ 百分比只增不减：换源/续传时若真的从头下，进度条也不该往回跳（与声库下载同一口径）
          const prevPct = Number((this.vbProgress[id] || {}).percent) || 0;
          this.vbProgress = {
            ...this.vbProgress,
            [id]: {
              percent: p.done ? (p.canceled || p.error ? 0 : 100) : Math.max(prevPct, Number(p.percent) || 0),
              phase: p.phase, done: p.done, error: p.error || '', canceling: !p.done && this.vbProgress[id]?.canceling,
              speed: Number(p.speed) || 0, received: Number(p.received) || 0,
              total: Number(p.total) || 0, host: p.host || '', text: p.text || '', canceled: !!p.canceled,
            },
          };
        });
        const r = await (bridge as any).diffsingerDownloadVoicebank(id);
        if (r && r.ok) { await this.refreshVoicebanks(); return ''; }
        if (r && r.canceled) return '';   // 用户主动取消：不是错误，不弹失败提示
        return (r && r.error) || '下载失败';
      } catch (e) {
        return String((e as any) && (e as any).message || e);
      } finally {
        this.vbProgress = { ...this.vbProgress, [id]: { ...this.vbProgress[id], percent: this.vbProgress[id]?.percent || 0, done: true } };
        off();
      }
    },
    /* ---------------- ModelScope 声库下载进度（共享） ----------------
     * ★ 以前这套状态和监听都放在 DiffSingerCatalog 组件里，而它是 `v-if="curTab === 'diffsinger'"`
     *   挂载的 —— **下到一半切页签，组件卸载 = 监听和进度一起消失**，回来就什么也看不到，
     *   用户看到的就是「下载弹窗没了」（下载其实还在后台跑）。
     *   现在状态与监听都放在 store：组件卸载不影响，切回来立刻能看到真实进度。
     */
    initMsProgress() {
      if (this._msOff || !this.hasBridge) return;
      try {
        const off = (bridge as any).onDiffsingerMsProgress((p: any) => this.msApply(p));
        this._msOff = typeof off === 'function' ? off : null;
      } catch (e) { this._msOff = null; }
    },
    /** 合并一条进度事件（**只增不减**：换源/重试时百分比不回跳） */
    msApply(p: any) {
      if (!p || !p.id) return;
      const cur = this.msProgress[p.id] || {};
      const next: any = {
        ...cur,
        percent: Math.max(Number(cur.percent) || 0, Number(p.percent) || 0),
        received: Number(p.received) || 0,
        total: Number(p.total) || Number(cur.total) || 0,
        speed: Number(p.speed) || 0,
        phase: p.phase || cur.phase || '',
        text: p.text || '',
        error: p.error || '',
      };
      if (p.phase === 'error') { next.active = false; next.done = false; next.error = p.error || '下载失败'; }
      else if (p.phase === 'canceled') { next.active = false; next.done = false; next.percent = 0; }
      else if (p.done || p.phase === 'done') { next.active = false; next.percent = 100; next.done = true; next.phase = 'done'; }
      else next.active = true;
      this.msProgress = { ...this.msProgress, [p.id]: next };
    },
    msSet(name: string, patch: any) {
      this.msProgress = { ...this.msProgress, [name]: { ...(this.msProgress[name] || {}), ...patch } };
    },

    async cancelVoicebankDownload(id: string) {
      const current = this.vbProgress[id];
      if (!this.hasBridge || !current || current.done || current.canceling) return;
      this.vbProgress = { ...this.vbProgress, [id]: { ...current, canceling: true } };
      try { await (bridge as any).diffsingerCancelVoicebankDownload(id); }
      catch {
        const pending = this.vbProgress[id];
        if (pending && !pending.done) this.vbProgress = { ...this.vbProgress, [id]: { ...pending, canceling:false } };
      }
    },
    /** 解析一个声库（目录由调用方给 —— 原来读 `this.voicebankDir`）。 */
    async inspect(dir: string): Promise<string> {
      if (!this.hasBridge || !dir) { this.voicebankInfo = null; return ''; }
      this.inspecting = true;
      try {
        const r = await (bridge as any).diffsingerInspectVoicebank({ voicebank: dir, vocoder: this.vocoderPick });
        this.voicebankInfo = r && r.ok ? r : null;
        return (r && r.ok) ? '' : ((r && r.error) || '声库解析失败');
      } catch (e) {
        this.voicebankInfo = null;
        return String((e as any) && (e as any).message || e);
      } finally {
        this.inspecting = false;
      }
    },
    /** 导入基底旋律（从曲库 MIDI）：replace=true 先清空现有音符 */
    /** 正在取候选的歌词（null = 无输入框激活） */
    suggestFor: null as null | { id: string; text: string },
    suggestItems: [] as DiffsingerLyricSuggestion[],
    suggestOpen: false,
    /** 请求候选。`language` 取**轨道级**设置，不是从歌词猜的。 */
    /** 点选候选 → 写进该音符的歌词 */


    /** 在每次会改变音符的操作**之前**调用，压入当前快照 */

    /** primary 传 null 时保留当前主选（若仍在选区内），否则取第一个 */

    /** 按相对量平移：起点与音高同时变化（多选整体拖动） */
    /** 按绝对量设置时长（右缘拖拽；多选取新的统一时长） */

    /**
     * 从曲库曲目导入 MIDI：解析全部轨道，返回轨道摘要供 UI 选择；
     * 选定后由 applyMidiTrack 落音符。失败返回错误字符串。
     */
    /** 把选中轨道的音符落进工程（tick → 拍） */

    /** 把选区设为「某个音符」或「全部音符」的便捷入口 */
  },
});
