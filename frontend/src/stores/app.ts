// Pinia 应用主 Store：播放 / 歌单 / 混音 / UI / 导入恢复
// 所有组件直接使用 Pinia store，store.js 兼容层已移除
import { guideActions } from '../core/guide_actions.js';
import { defineStore } from 'pinia';
import { watch } from 'vue';
import { ensureAudio, ensureEngineHealthy, readyForMidi } from '../audio';
import { parseMidi, buildSong } from '../core/midi';
import { readMidiSource, playbackData, trimMidiViews, cancelMidiJobs } from '../core/midi-resource.js';
import { sourceIndex } from '../core/midi-index.js';
import { activeVersion, addArrangement, attachVersions, forgetVersions, readVersions, saveVersion, selectVersion, summaryOf } from '../core/media-library/midi-versions.js';
import { fmtTime } from '../core/util';
import { trackColorOf } from '../core/palette';
import { practiceRange, shiftMeasures } from '../core/measure_map.js';
import { usePlaylistStore } from './playlist';
import { useTabsStore } from './tabs';
import { bridge } from '../api';
import { t } from '../core/i18n';
import { playbackPrefs } from '../core/playback_prefs';
import { seekTarget } from '../core/transport_keys';
import { bindLibraryMediaSession } from '../core/media-library/session.js';
import { libraryPlayback } from '../core/media-library/playback.js';
import { audioRecord } from '../core/media-library/split.js';

/* 音频曲目（播客 / 有声书）的播放元素与 objectURL。
   ★ 放**模块级**而不是 store state：它们是 DOM 节点与浏览器对象，塞进 reactive 会被 Proxy 包一层，
     既没必要也容易出怪问题（`instanceof`、方法接收者）。全仓库只有本文件用它们（grep 过）。 */
type AudioQueueTarget = {id:string;slot:string;ids?:string[]};
let audioEl: HTMLAudioElement | null = null;
let audioUrl = '';
let audioPath = '';
let audioSongId: string | null = null;
let audioPlayRequest = 0;
let audioSession = 0;
let detachLibrarySession: (()=>void) | undefined;
let selectionEpoch = 0;
let pendingAudioStart = 0;
let playbackHealth: ReturnType<typeof ensureEngineHealthy> | null = null;
// The visualizer and the local audio lifecycle can both notice the same
// interruption. Only one of them may rebuild the underlying context.
function healthyPlaybackEngine() {
  if (!playbackHealth) playbackHealth = ensureEngineHealthy().finally(()=>{playbackHealth=null;});
  return playbackHealth;
}
// Reopening the current recording can still be waiting for a sink switch
// after decoding finishes. A stop during that interval must cancel resume.
async function reopenLibraryAudio(select: () => Promise<true | undefined>) {
  const epoch = pendingAudioStart = selectionEpoch + 1;
  try { return !!await select() && selectionEpoch === epoch; }
  finally { if (pendingAudioStart === epoch) pendingAudioStart = 0; }
}
let unwatchQueue: (()=>void) | undefined;
let listening: ReturnType<typeof import('./listening.js').useListening> | null = null;
export function bindAudioLibrary(store: ReturnType<typeof import('./listening.js').useListening>) {
  listening = store;
  unwatchQueue?.();
  unwatchQueue=watch(()=>[store.queueIds.slice(),store.queueCursor,store.decoding],()=>audioBranch?.refresh());
}
let audioBranch: ReturnType<typeof libraryPlayback> | null = null;
export function libraryAudioElement() { return audioBranch?.current() ?? audioEl; }
export function libraryAudioSource() { return audioBranch?.input ?? null; }

// 只调整媒体元素的播放倍率。切歌时浏览器会把 playbackRate 重置为默认倍率。
function setLibraryAudioRate(el: HTMLAudioElement, rate: number) {
  if ('preservesPitch' in el) el.preservesPitch = true;
  el.defaultPlaybackRate = rate;
  el.playbackRate = rate;
}

// Metadata can arrive after another song has been selected. Only the current
// library audio element may update the shared transport, never editor previews.
function syncAudioClock(state: {
  isAudio: boolean; currentId: string | null; studioPlaying: boolean;
  totalSec: number; curSec: number; progress: number;
}) {
  const active = libraryAudioElement();
  if (!active || !audioUrl || active.currentSrc !== audioUrl || !state.isAudio ||
      state.currentId !== audioSongId || state.studioPlaying) return;
  const duration = active.duration;
  if (!Number.isFinite(duration) || duration <= 0) return;
  state.totalSec = duration;
  state.curSec = Math.max(0, Math.min(duration, active.currentTime || 0));
  state.progress = state.curSec / duration;
}

// Transport methods stay outside Pinia's serializable state.
type ProjectPlayback = { owns: (id:string|null) => boolean; toggle: () => Promise<void>; stop: () => void };
let projectPlayback: ProjectPlayback | null = null;
export function bindProjectPlayback(controls: ProjectPlayback) {
  projectPlayback = controls;
  return () => { if (projectPlayback === controls) projectPlayback = null; };
}
type SongSelection = 'manual' | 'follow' | 'tab' | 'restore' | 'rebuild';

// 同一曲目也可能从临时播放变成手动打开。只在选曲实际成功时更新标签。
function commitSongTab(source: SongSelection, id: string, name: string) {
  if (source === 'rebuild') return;
  const tabs = useTabsStore();
  if (source === 'tab') tabs.activate(id);
  else if (source === 'restore') tabs.restoreCurrent(id, name || id);
  else if (source === 'follow') tabs.follow(id, name || id);
  else tabs.open(id, name || id);
}

/* 歌曲轨道显示色的用户覆盖（usermeta kind=song）。 */
let _songMetaCache: Record<string, any> | null = null;
let _songMetaPromise: Promise<Record<string, any>> | null = null;
async function loadSongMetaMap(): Promise<Record<string, any>> {
  if (_songMetaCache) return _songMetaCache;
  if (_songMetaPromise) return _songMetaPromise;
  _songMetaPromise = (async () => {
    try {
      const r = bridge && bridge.usermeta && bridge.usermeta.list ? await bridge.usermeta.list() : null;
      _songMetaCache = (r && r.ok && r.items) ? r.items : {};
    } catch (e) { _songMetaCache = {}; }
    return _songMetaCache || {};
  })();
  const v = await _songMetaPromise;
  _songMetaPromise = null;
  return v;
}
async function hydrateTrackColors(item: any): Promise<void> {
  const song = item && item.song;
  if (!song || !Array.isArray(song.tracks) || !item.id) return;
  try {
    const map = await loadSongMetaMap();
    const colors = map['song:' + item.id] && map['song:' + item.id].trackColors;
    if (!colors || typeof colors !== 'object') return;
    for (const [k, v] of Object.entries(colors)) {
      const i = Number(k);
      if (!Number.isInteger(i) || i < 0 || i >= song.tracks.length) continue;
      if (typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v)) song.tracks[i].color = v;
    }
  } catch (e) {}
}

import { VOCAL_TABS } from '../core/workspace_tabs.js';

/* hint = 悬停解释。用户复核里点名「调教 / 声部轨 / 曲库 / 对齐偏移」这类圈内术语没有解释 ——
   导航是最需要解释的一层（新用户第一眼看到的就是它）。 */
export const VIEWS = [
  { id: 'home', label: '首页', ic: 'home', hint: '继续上次的工作、最近项目与系统状态' },
  { id: 'music', label: '音乐', ic: 'music', hint: '曲库、歌单、播放、可视化与乐谱' },
  { id: 'views', label: '工作台', ic: 'workbench', hint: '编辑 / 分析 / 调教 / 翻唱 / 台词合成' },
  { id: 'transcode', label: '创作', ic: 'create', hint: '转录 / 渲染 / 识谱 / 格式转换' },
  { id: 'resources', label: '资源', ic: 'box', hint: '模型、音色、声库、插件、识谱引擎与诊断' },
  // 保留 Ctrl+6、Ctrl+7 的顺序。歌声与台词页都在工作台中打开。
  ...VOCAL_TABS,
  // 插件中心：官方插件平台的应用内入口（下载后由主进程解压安装并立即启用）
  { id: 'plugins', label: '插件中心', ic: 'extension', hint: '扩展功能：下载后由主进程安装并立即启用' },
  { id: 'rhythm', label: '音游', ic: 'rhythm', hint: '按歌单选曲，演奏 MIDI、编写谱面或回放成绩' },
];

// 旧子视图 ID → 所属分组父视图，保留内部跳转（如“同步到乐谱”“打开播放”）
export const OLD_VIEW_TO_PARENT: Record<string, string> = {
  play: 'music', viz: 'music', score: 'music',
  edit: 'views', lyrics: 'views', analyze: 'views', arrange: 'views',
  transcribe: 'transcode', convert: 'transcode', format: 'transcode',
  singer: 'views', cover: 'views', dialogue: 'views', utau: 'views', diffsinger: 'views', banks: 'views',
};

export function viewParentOf(v: string): string {
  return OLD_VIEW_TO_PARENT[v] || (VIEWS.some(x => x.id === v) ? v : 'home');
}

const DB_NAME = 'fufumidi-db', DB_VER = 1, STORE_SONGS = 'songs';
let _dbP: Promise<any> | null = null;
let _toastTimer: any = null;
let _toastSeq = 0;
let _raf: number | null = null;
// 正在预解析的下一首曲目 id（无缝播放：切歌时省去 parseMidi 耗时）
const _preloading = new Set<string>();
// 全局 Web 弹窗（confirm/alert/prompt）：resolve 回调存模块级，避免放进响应式状态
let _dlgResolve: ((v: any) => void) | null = null;

/* 侧边栏宽度：可拖动调整，带范围限制 */
export const SIDEBAR_DEFAULT_W = 240;
export const SIDEBAR_MIN_W = 200;
export const SIDEBAR_MAX_W = 520;
function readSidebarWidth(): number {
  try {
    const v = parseInt(localStorage.getItem('fufumidi_sidebar_w') || '', 10);
    if (Number.isFinite(v) && v >= SIDEBAR_MIN_W && v <= SIDEBAR_MAX_W) return v;
  } catch (e) {}
  return SIDEBAR_DEFAULT_W;
}

function openDb(): Promise<any> {
  if (_dbP) return _dbP;
  _dbP = new Promise((res) => {
    let req: any;
    try { req = indexedDB.open(DB_NAME, DB_VER); } catch (e) { res(null); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SONGS)) db.createObjectStore(STORE_SONGS, { keyPath: 'id' });
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => res(null);
    req.onblocked = () => res(null);
  });
  return _dbP;
}
async function idbKeys(store: string): Promise<any[]> {
  const db = await openDb();
  return new Promise((res) => {
    if (!db) return res([]);
    try {
      const rq = db.transaction(store, 'readonly').objectStore(store).getAllKeys();
      rq.onsuccess = () => res(rq.result || []);
      rq.onerror = () => res([]);
    } catch (e) { res([]); }
  });
}
async function idbGet(store: string, id: string): Promise<any> {
  const db = await openDb();
  return new Promise((res) => {
    if (!db) return res(null);
    try {
      const rq = db.transaction(store, 'readonly').objectStore(store).get(id);
      rq.onsuccess = () => res(rq.result || null);
      rq.onerror = () => res(null);
    } catch (e) { res(null); }
  });
}
async function idbPut(store: string, val: any): Promise<boolean> {
  const db = await openDb();
  return new Promise((res) => {
    if (!db) return res(false);
    try {
      const tx = db.transaction(store, 'readwrite'); tx.objectStore(store).put(val);
      tx.oncomplete = () => res(true); tx.onerror = () => res(false); tx.onabort = () => res(false);
    } catch (e) { res(false); }
  });
}
async function idbDelete(store: string, id: string): Promise<boolean> {
  const db = await openDb();
  return new Promise((res) => {
    if (!db) return res(false);
    try {
      const tx = db.transaction(store, 'readwrite'); tx.objectStore(store).delete(id);
      tx.oncomplete = () => res(true); tx.onerror = () => res(false); tx.onabort = () => res(false);
    } catch (e) { res(false); }
  });
}

/* ---------------- SQLite 持久化（桌面版优先，回退 IndexedDB） ---------------- */
async function dbSongsAll(): Promise<any[]> {
  if (bridge && typeof bridge.dbSongsList === 'function') {
    try { const arr = await bridge.dbSongsList(); if (Array.isArray(arr)) return arr; } catch (e) {}
  }
  return [];
}
async function libraryIndex(): Promise<any[]> {
  if (bridge?.dbSongsPage) {
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const rows = [];
        let offset = 0, revision: number | undefined;
        for (;;) {
          const page = await bridge.dbSongsPage(offset, revision);
          if (page.stale) break;
          rows.push(...page.rows);
          if (!page.more) return rows;
          if (!(page.next > offset)) throw new Error('Invalid library cursor');
          offset = page.next;
          revision = page.revision;
        }
      }
    } catch (_) { /* 旧主进程或不支持分页的桥接使用完整快照 */ }
  }
  return dbSongsAll();
}

async function storedSongBytes(id: string): Promise<Uint8Array | null> {
  try {
    const rec = bridge?.dbSongGet ? await bridge.dbSongGet(id)
      : (await dbSongsAll()).find((row: any) => row.id === id);
    return toBytes(rec?.bytes);
  } catch (_) { return null; }
}

export async function cachedSongBytes(item: any): Promise<Uint8Array | null> {
  const cached = toBytes(item.__bytes);
  if (cached) return cached;
  if (item.__dbBytes) {
    const bytes = await storedSongBytes(item.id);
    if (bytes) return bytes;
  }
  const rec = await idbGet(STORE_SONGS, item.id).catch(() => null);
  return toBytes(rec?.bytes) || (item.__dbBytes ? null : storedSongBytes(item.id));
}

async function dbSongPut(rec: any, backfill = false): Promise<boolean> {
  try { return !!(await bridge?.dbSongsPut?.(rec, backfill)); }
  catch { return false; }
}
async function dbSongDelete(id: string): Promise<void> {
  if (bridge && typeof bridge.dbSongsDelete === 'function') {
    try { await bridge.dbSongsDelete(id); } catch (e) {}
  }
}

function cryptoId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/** 曲库文件自检的 single-flight 句柄（并发调用复用同一轮） */
let _ensureLibP: Promise<number> | null = null;

function readableMidi(raw: unknown): { bytes: Uint8Array; dur: number } | null {
  const bytes = toBytes(raw);
  if (!bytes) return null;
  try {
    const parsed = buildSong(parseMidi(bytes), { name: '' });
    if (!parsed.tracks?.length) return null;
    return { bytes, dur: Number(parsed.totalSec) || 0 };
  } catch { return null; }
}

export function fingerprintMatches(fp: string, name: string, bytes: Uint8Array) {
  // Names are editable. Only compare the byte count and FNV suffix of local fingerprints.
  const suffix = /\|\d+\|[0-9a-f]+$/i.exec(fp)?.[0];
  return !suffix || contentFp(name, bytes).endsWith(suffix.toLowerCase());
}

/* 内容指纹：名称 + 大小 + FNV-1a 哈希，用于导入去重 */
function contentFp(name: string, bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  const len = bytes.length;
  for (let i = 0; i < len; i++) {
    const b = bytes[i] ?? 0;
    h = (h ^ b) >>> 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (name || '').trim().toLowerCase() + '|' + len + '|' + h.toString(16);
}
function fpOf(song: any, name: string): string {
  if (song.meta && song.meta.fp) return song.meta.fp;
  if (song.__bytes) return contentFp(name, song.__bytes);
  return '';
}

/**
 * 把任意来源的曲目字节归一化成 Uint8Array。
 *
 * 曲目字节有三种来源形态：file:readBinary 经 IPC 回来的是 ArrayBuffer、
 * IndexedDB 里可能存着这种 ArrayBuffer、SQLite 里存的是 number[]。
 * 不归一化会出现两类问题：
 *   - Array.from(ArrayBuffer) 得到空数组 → 迁移到 SQLite 时字节丢失；
 *   - number[] 直接当 Uint8Array 用（Blob / parseMidi）会失败。
 */
function toBytes(v: any): Uint8Array | null {
  if (!v) return null;
  if (v instanceof Uint8Array) return v.length ? v : null;
  if (v instanceof ArrayBuffer) return v.byteLength ? new Uint8Array(v) : null;
  if (ArrayBuffer.isView(v)) {
    const t = new Uint8Array((v as ArrayBufferView).buffer, (v as ArrayBufferView).byteOffset, (v as ArrayBufferView).byteLength);
    return t.length ? t : null;
  }
  if (Array.isArray(v)) return v.length ? Uint8Array.from(v) : null;
  return null;
}

function useTake(item:any,row:any,bytes:Uint8Array) {
  const take=row.takes[row.active];
  if(!bytes||!fingerprintMatches(take.fp,item.name,bytes))throw Error(t('版本已失效，请重新导入'));
  const parsed=buildSong(parseMidi(bytes,{strict:true}),{name:item.name});
  item.song=parsed;
  item.__bytes=bytes;
  item.versions=summaryOf(row);
  item.meta={...item.meta,fp:take.fp,tracks:parsed.tracks.length,dur:parsed.totalSec,size:bytes.byteLength};
}
function loadLibraryTags(): Record<string, any> {
  try {
    const data = JSON.parse(localStorage.getItem('fufumidi_tags') || '{}');
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}
const normalizeQuery = (text: unknown) => String(text ?? '').normalize('NFKC').toLowerCase();

export const useAppStore = defineStore('app', {
  state: () => ({
    view: 'home' as string,
    sidebarOpen: true,
    rhythmSidebarOpen: false,
    sidebarResizing: false,
    sidebarWidth: readSidebarWidth(),
    playerbarOpen: true,
    playlists: [] as any[],
    activePlaylistId: 'default' as string,
    playlistSearch: '',
    playlistSort: 'added' as string,
    playlistFavOnly: false,
    songs: [] as any[],
    libraryTags: null as Record<string, any> | null,
    libraryMissing: [] as string[],
    libraryInaccessible: [] as string[],
    libraryBusy: false,
    currentId: null as string | null,
    pendingMidiTrack: null as null | { id:string; drum:boolean },
    pendingCoverVoice: '', // One-shot, in-memory selection from the resource manager.
    audioOutputMode: '',
    audioOutputHz: 0,
    playing: false,
    studioPlaying: false,
    curSec: 0,
    totalSec: 0,
    progress: 0,
    tempo: 1,
    loop: false,
    practice: null as { start: number; end: number } | null,
    metro: false,
    // 播放模式：order 顺序 / shuffle 随机 / repeatOne 单曲循环 / loopAll 列表循环
    playMode: (localStorage.getItem('fufumidi_playmode') || 'order') as string,
    sleepUntil: 0 as number, // 睡眠定时到期时间戳（ms），0=未启用
    sleepTimer: null as any,
    volume: 0.85,
    tracks: [] as any[],
    toastMsg: '' as any,
    confirm: null as any,
    dialog: null as any, // { kind:'confirm'|'alert'|'prompt', title, msg, okText, cancelText, value }
    importPick: null as { items: any[] } | null, // 导入目标歌单选择浮层（待导入的 item 列表）
    fileBusy: false,
    ui: {
      dotOpen: false,
      settingsOpen: false,
      settingsTab: 'appearance',
      themesOpen: false,
      wallpaperOpen: false,
      wallpaperSuggestion: false,
      // 壁纸库这次是给谁挑：'app' = 应用整窗背景，'viz' = 音符瀑布背景（可视化页的「动态壁纸」进来）
      wallpaperTarget: 'app' as 'app' | 'viz',
      guideOpen: false,
      paletteOpen: false,
      changelogOpen: false,
      immersive: false, // 可视化沉浸模式：顶栏/侧栏/播放栏一并隐去
    },
    integrity: null as any,
    changelog: null as any, // 更新日志数据 { from, to, logs: [{ver, items}] }
    gpuInstall: { active: false, percent: 0, text: '', kind: null as string | null, done: false, ok: false, error: '', ts: 0, dismissed: false }, // 常驻 GPU 安装进度（dismissed：用户已收起浮层，后台任务继续）
  }),
  getters: {
    currentSong(state): any {
      return state.songs.find((s: any) => s.id === state.currentId) || null;
    },
    totalStr(state): string {
      return fmtTime(state.totalSec);
    },
    curStr(state): string {
      return fmtTime(state.curSec);
    },
    /* 当前视图下的播放队列：全部曲目 / 收藏 / 智能列表 / 歌单，并按搜索过滤 */
    isAudio(): boolean {
      // currentSong 是**同一 store 的 getter**：在 getter 里要走 this，state 上不存在（TS2339 就是这么来的）
      return !!(this.currentSong && this.currentSong.kind === 'audio');
    },
    midiSongs(state): any[] { return state.songs.filter(s => s.kind !== 'audio' && !s.studioOnly); },
    transportQueue(): any[] {
      return this.isAudio && listening ? listening.transport(this.songs) : this.queueSongs;
    },
    playlistScope(state): any[] {
      const pl = usePlaylistStore();
      const stats = (): Record<string, { c: number; last: number }> => { try { return JSON.parse(localStorage.getItem('fufumidi_stats') || '{}'); } catch (e) { return {}; } };
      let list: any[];
      if (pl.activePlaylistId === 'all') {
        list = state.songs;
      } else if (pl.activePlaylistId === 'favorites') {
        const favs = new Set(pl.favorites);
        list = state.songs.filter(s => favs.has(s.id));
      } else if (pl.activePlaylistId === 'recent') {
        const st = stats();
        list = state.songs.filter(s => st[s.id] && st[s.id]?.last)
          .slice().sort((a, b) => (st[b.id]?.last || 0) - (st[a.id]?.last || 0)).slice(0, 100);
      } else if (pl.activePlaylistId === 'most') {
        const st = stats();
        list = state.songs.filter(s => (st[s.id]?.c || 0) > 0)
          .slice().sort((a, b) => (st[b.id]?.c || 0) - (st[a.id]?.c || 0)).slice(0, 100);
      } else {
        const ids = pl.songIds;
        const order = new Map(ids.map((id, idx) => [id, idx]));
        list = state.songs
          .filter(s => order.has(s.id))
          .slice()
          .sort((a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER));
      }
      if (listening || list.some(s => s.studioOnly)) list = list.filter(s => !s.studioOnly && (!listening || s.kind !== 'audio'));
      return list;
    },
    // Build only on first search. Pinia invalidates this on rename, tag edits or scope changes.
    libraryIndex(): { song: any; text: string }[] {
      const tags = this.libraryTags ?? loadLibraryTags();
      return this.playlistScope.map((song: any) => {
        const meta = tags[song.id];
        const fields = meta ? [song.name, meta.artist, meta.album, meta.genre,
          ...(Array.isArray(meta.tags) ? meta.tags : [])] : [song.name];
        return { song, text: normalizeQuery(fields.join('\n')) };
      });
    },
    queueSongs(): any[] {
      const query = normalizeQuery(usePlaylistStore().search).trim();
      if (!query) return this.playlistScope;
      return this.libraryIndex.filter(row => row.text.includes(query)).map(row => row.song);
    },
  },
  actions: {
    /**
     * 统一提示（P1-4）：全应用只有一个提示出口。
     *  - 普通信息：白胶囊，2.8s 自动消失
     *  - 富提示（带 hint 下一步 / detail 详情 / action 按钮）：卡片式，6s，可展开、可关闭
     * 千万别再往页面里塞自己的 msg 条 —— 那样用户永远不知道提示会出现在哪。
     */
    toast(msg: string, type = 'info', opts: any = {}) {
      const o = opts || {};
      const rich = !!(o.hint || o.detail || o.action);
      this.toastMsg = { id: ++_toastSeq, msg, type, hint: o.hint || '', detail: o.detail || '', action: o.action || null, expanded: false, rich };
      clearTimeout(_toastTimer);
      const ms = o.ms != null ? o.ms : (rich ? 6000 : 2800);
      _toastTimer = setTimeout(() => { this.toastMsg = ''; }, ms);
    },
    /** 展开/收起详情：展开时暂停自动消失，收起后给 2.4s */
    toastExpand() {
      const t = this.toastMsg;
      if (!t || typeof t !== 'object') return;
      t.expanded = !t.expanded;
      clearTimeout(_toastTimer);
      if (!t.expanded) _toastTimer = setTimeout(() => { this.toastMsg = ''; }, 2400);
    },
    toastDismiss() { clearTimeout(_toastTimer); this.toastMsg = ''; },
    /* ---------------- 全局 Web 弹窗（取代 window.confirm/alert/prompt） ---------------- */
    confirmDialog(cfg: any = {}): Promise<boolean> {
      return new Promise((resolve) => {
        _dlgResolve = (v) => resolve(!!v);
        this.dialog = { kind: 'confirm', title: cfg.title || t('提示'), msg: cfg.msg || '', okText: cfg.okText || t('确定'), cancelText: cfg.cancelText || t('取消'), value: '' };
      });
    },
    alertDialog(cfg: any = {}): Promise<void> {
      return new Promise((resolve) => {
        _dlgResolve = () => resolve(undefined);
        this.dialog = { kind: 'alert', title: cfg.title || t('提示'), msg: cfg.msg || '', okText: cfg.okText || t('确定'), value: '' };
      });
    },
    promptDialog(cfg: any = {}): Promise<string | null> {
      return new Promise((resolve) => {
        _dlgResolve = (v) => resolve(v);
        this.dialog = { kind: 'prompt', title: cfg.title || t('输入'), msg: cfg.msg || '', okText: cfg.okText || t('确定'), cancelText: cfg.cancelText || t('取消'), value: cfg.value ?? '' };
      });
    },
    // 确认/提交：confirm 返回 true，alert 返回，prompt 返回输入值
    dialogResolve(value: any = true) {
      const r = _dlgResolve;
      _dlgResolve = null;
      this.dialog = null;
      if (r) r(value);
    },
    // 取消/关闭：prompt 返回 null，confirm 返回 false，alert 直接关闭
    dialogCancel() {
      const r = _dlgResolve;
      _dlgResolve = null;
      const kind = this.dialog && this.dialog.kind;
      this.dialog = null;
      if (!r) return;
      if (kind === 'prompt') r(null);
      else if (kind === 'alert') r(undefined);
      else r(false);
    },
    /* ---------------- GPU 加速（全局共享状态机） ----------------
       设置页与应用内各功能页（如 DiffSinger「模块与声库」）共用同一套入口：
       进度统一写 gpuInstall，由 App.vue 的常驻浮层订阅 gpu:progress 展示，
       因此从哪个页面触发安装都能看到同一个进度条。 */
    /** 打开「设置 → GPU」页 */
    openGpuSettings() {
      this.ui.settingsTab = 'gpu';
      this.ui.settingsOpen = true;
    },
    /** 一键检测显卡并安装对应 GPU 加速包；成功返回 ''，失败/取消返回提示文案 */
    async installGpuAccel(): Promise<string> {
      const b: any = bridge;
      if (!b || typeof b.gpuInstallAuto !== 'function') return t('当前环境不支持安装 GPU 加速');
      if (this.gpuInstall.active) return t('GPU 加速正在安装中，请稍候');
      const gi = this.gpuInstall;
      gi.active = true; gi.done = false; gi.ok = false; gi.kind = null;
      gi.error = ''; gi.percent = 0; gi.text = t('正在检测显卡…');
      gi.ts = Date.now(); gi.dismissed = false;   // 新一轮安装：恢复浮层显示
      try {
        const r = await b.gpuInstallAuto();
        if (r && r.ok) {
          gi.ok = true; gi.percent = 100;
          gi.kind = r.kind || gi.kind;
          gi.text = r.already ? t('GPU 加速已安装（无需重复安装）') : t('GPU 加速安装完成');
          return '';
        }
        if (r && r.canceled) {
          gi.error = t('已取消安装');
          return t('已取消 GPU 加速安装');
        }
        gi.error = (r && r.error) || t('安装失败');
        return gi.error;
      } catch (e: any) {
        gi.error = String((e && e.message) || e);
        return gi.error;
      } finally {
        gi.active = false; gi.done = true; gi.ts = Date.now();
      }
    },
    async importFiles(items: any[], target?: string, opts?: { keepPlaying?: boolean; background?: boolean; linkExisting?: boolean; checkedMidi?: { bytes: Uint8Array; tracks: number; duration: number } }) {
      // target: 歌单 id | 'all'（仅加入资料库/全部曲目，不归入任何歌单）
      //         | undefined（沿用当前激活歌单，否则默认歌单）
      // opts.keepPlaying: 后台导入（如转录完成）时，若正在播放则不抢切曲目
      const requested = selectionEpoch;
      let lastAdded = '';
      let ok = 0, dup = 0, linked = 0;
      let hasAudio = false;
      const imported: string[] = [];
      const guidedImport = opts?.background ? null : guideActions.begin('library.import',items);
      for (const it of items) {
        // 音频曲目（播客/有声书/音乐音频）：不解析 MIDI，按 <audio> 播放
        if (/\.(mp3|wav|flac|m4a|ogg|aac|opus)$/i.test(it.name || '')) {
          // Desktop audio must come from an authorized file handle, never from the MIDI blob pipeline.
          if (listening && bridge?.localAudio) { this.toast(t('请从音频曲库添加文件'),'warn'); continue; }
          const aname = String(it.name).replace(/\.[^.]+$/, '');
          const abytes = it.bytes ? new Uint8Array(it.bytes) : null;
          const aitem = {
            id: cryptoId(),
            name: aname,
            kind: 'audio',
            song: null,
            __bytes: abytes,
            meta: { size: it.bytes ? it.bytes.byteLength : 0, time: Date.now(), tracks: 0, dur: 0, fp: abytes ? contentFp(aname, abytes) : '' },
          };
          this.songs.push(aitem);
          hasAudio = true;
          if (listening) listening.insert([aitem.id],listening.prefs.list);
          else imported.push(aitem.id);
          lastAdded = aitem.id;
          if (it.bytes) {
            idbPut(STORE_SONGS, { id: aitem.id, name: it.name, size: aitem.meta.size, time: aitem.meta.time, dur: 0, fp: aitem.meta.fp, bytes: abytes, kind: 'audio' });
          }
          ok++;
          continue;
        }
        const name = it.name.replace(/\.(mid|midi|kar|rmi)$/i, '');
        const bytes = it.bytes ? new Uint8Array(it.bytes) : null;
        // 内容与名字相同的曲目不重复导入；若指定了目标歌单，则把已有曲目直接加入该歌单
        const fp = bytes ? contentFp(name, bytes) : '';
        if (bytes) {
          const existed = this.songs.find(x => {
            if (x.kind === 'audio') return false;
            if (x.versions?.primaryFp===fp || x.meta.fp && x.meta.fp === fp) return true;
            if (String(x.name || '') !== name) return false;
            const xf = fpOf(x, name);
            return !!xf && xf === fp;
          });
          if (existed) {
            listening?.rememberSource(existed.id,it.sourcePath);
            if (opts?.linkExisting || (target && target !== 'all')) { imported.push(existed.id); linked++; }
            else { dup++; }
            continue;
          }
        }
        // Only reuse the summary for the exact buffer validated by the MIDI
        // worker. Like a restored library entry, decode it on first selection.
        const checked = opts?.background && opts.checkedMidi?.bytes === it.bytes ? opts.checkedMidi : null;
        let song: any = null;
        if (!checked) {
          try { song = await readMidiSource(bytes,name); }
          catch (e: any) { this.toast(t('无法解析 ') + it.name + t('：') + e.message, 'warn'); continue; }
        }
        // 每个 MIDI 曲目都必须对应一个真实 .mid 文件（<数据根目录>/midi），
        // 落盘失败也照样入库，但会在启动自检里被重建，绝不会留下「只有名字没有内容」的空壳
        const filePath = await this.writeMidiFile(name, bytes as Uint8Array);
        const item = {
          id: cryptoId(),
          name,
          song,
          __bytes: bytes,
          meta: { size: it.bytes.byteLength, time: Date.now(), tracks: checked?.tracks ?? song.tracks.length, dur: checked?.duration ?? song.totalSec, fp, path: filePath },
        };
        const publish = () => {
          this.songs.push(item);
          guidedImport?.(items);
          listening?.rememberSource(item.id,it.sourcePath);
          imported.push(item.id);
          lastAdded = item.id;
        };
        if (!checked) publish();
        const record = { id: item.id, name: it.name, size: item.meta.size, time: item.meta.time, dur: item.meta.dur, fp: item.meta.fp, path: filePath, bytes };
        const cached = await idbPut(STORE_SONGS, record);
        const indexed = await dbSongPut(record);
        if(song && bytes && bytes.byteLength>=192*1024)trimMidiViews(this.songs,this.currentId,item.id);
        // Do not lose the assistant's last copy when both library stores fail.
        if (checked) {
          if (!cached && !indexed) continue;
          publish();
        }
        ok++;
      }
      if(listening && items.some(it=>it.sourcePath))listening.persist();
      // 批量归入目标歌单（全部曲目即全局资料库，无需额外归入）
      if ((ok > 0 || linked > 0) && imported.length) {
        const plStore = usePlaylistStore();
        if (target && target !== 'all') {
          plStore.addToPlaylist(target, imported);
        } else if (!target) {
          const active = plStore.activePlaylist;
          if (active) plStore.addToPlaylist(active.id, imported);
          else plStore.addToPlaylist('default', imported);
        }
      }
      // Assistant rows already show save results and one batch notification.
      if (opts?.background && (opts.checkedMidi || opts.linkExisting)) return imported;
      if (ok > 0 || linked > 0) {
        let keptPlaying = false;
        // 文件写入期间可能已切歌或有另一批后台导入；只选择本批刚入库的曲目。
        if (lastAdded && !opts?.background && requested === selectionEpoch) {
          // 后台导入（转录完成等）正在播放时不打断当前曲目：只入库/入歌单，
          // 由用户自己决定何时切换；用户显式导入（对话框/拖放/新建）仍直接切到新曲目。
          if (opts && opts.keepPlaying && this.playing && this.currentId) {
            keptPlaying = true;
          } else {
            await this.selectSong(lastAdded);
          }
        }
        let suffix = dup ? t('，跳过 ') + dup + t(' 首重复') : '';
        if (linked) suffix = t('，加入歌单 ') + linked + t(' 首已有曲目') + suffix;
        if (target && target !== 'all') {
          const plName = usePlaylistStore().playlists.find(p => p.id === target)?.name;
          if (plName) suffix = t(' 到「') + plName + t('」') + suffix;
        }
        if (keptPlaying) suffix += t('（正在播放，未切换曲目）');
        this.toast(t('已导入 ') + ok + (hasAudio ? t(' 个文件') : t(' 首 MIDI')) + suffix);
      } else if (dup > 0) {
        this.toast(t('所选曲目已在资料库中，未重复导入'), 'warn');
      } else if (items.length) {
        this.toast(t('没有可导入的 MIDI 文件'), 'warn');
      }
      return imported;
    },
    // 用户主动导入（按钮/拖放/命令面板）：先选目标歌单，确认后再真正导入
    importWithPicker(items: any[]) {
      if (!items || !items.length) return;
      this.importPick = { items };
    },
    confirmImportTarget(targetId: string, newName?: string) {
      const p = this.importPick;
      this.importPick = null;
      if (!p || !p.items.length) return;
      if (targetId === '__new__' && newName && newName.trim()) {
        const plStore = usePlaylistStore();
        targetId = plStore.create(newName.trim());
      }
      this.importFiles(p.items, targetId);
    },
    cancelImportTarget() {
      this.importPick = null;
    },
    async restoreSongs() {
      const requested = selectionEpoch;
      // 取 SQLite 与 IndexedDB 的并集，而不是"有 SQLite 就只读 SQLite"。
      // 只读一边时，任一次写入没落库（历史上迁移就把 ArrayBuffer 写成了空字节数组），
      // 那部分曲目会从界面消失，但云同步是"IndexedDB 优先 + 补 SQLite"仍看得到它们，
      // 于是界面数量与云备份数量长期对不上。这里以 SQLite 为基准，把 IndexedDB 里缺的补进来。
      const sqliteRecs = await libraryIndex();
      const byId = new Map<string, any>();
      for (const r of sqliteRecs) if (r && r.id) byId.set(String(r.id), r);

      const backfill: any[] = [];
      // 只读主键做比对：直接 getAll() 会把整库 MIDI 字节都读进内存，几百首时开销很大
      for (const k of await idbKeys(STORE_SONGS)) {
        if (k === undefined || k === null) continue;
        const id = String(k);
        const cur = byId.get(id);
        if (cur && (audioRecord(cur) || cur.hasBytes || toBytes(cur.bytes))) continue;   // SQLite 那份已完整，无需回填
        const r = await idbGet(STORE_SONGS, k);
        if (!r || !r.id) continue;
        // A pre-split audio row can have no kind. Classify it before any MIDI
        // fingerprint, byte conversion or SQLite backfill. Leave playback bytes
        // in their original store and resolve them only on explicit playback.
        if (audioRecord(r)) {
          if (!cur || !cur.kind) byId.set(id, { ...r, ...cur, kind: 'audio', bytes: undefined });
          continue;
        }
        const fallback = toBytes(r.bytes);
        if (cur && fallback && !fingerprintMatches(cur.fp || '', cur.name || '', fallback)) continue;
        const merged = cur ? { ...cur, bytes: r.bytes } : r;
        byId.set(id, merged);
        // Keep an index row even when an IndexedDB-only track has lost its bytes.
        if (!audioRecord(merged) && (!cur || fallback)) backfill.push(merged);
      }
      // 回写 SQLite：补齐缺失记录、修正空字节记录（IndexedDB 里的 ArrayBuffer 必须先归一化，
      // 否则 Array.from(ArrayBuffer) 又会写成空数组）。写完即收敛，不会每次启动都重写。
      for (const r of backfill) {
        const rb = toBytes(r.bytes);
        await dbSongPut({ ...r, bytes: rb ? Array.from(rb) : [] }, true);
      }

      const present = new Set(this.songs.map(s => s.id));
      for (const r of byId.values()) {
        if (!r || !r.id || present.has(r.id)) continue;
        const localAudio = audioRecord(r);
        this.songs.push({
          id: r.id,
          name: String(r.name || t('未命名')).replace(/\.(mid|midi|kar|rmi)$/i, ''),
          kind: localAudio ? 'audio' : r.kind || 'midi',
          song: null,
          meta: { size: r.size || 0, time: r.time || 0, dur: r.dur || 0, fp: r.fp || '', path: r.path || '' },
          __bytes: localAudio ? null : toBytes(r.bytes), __dbBytes: !!r.hasBytes,
        });
      }
      if (listening) await listening.boot(this);
      useTabsStore().hydrate(this.songs.map(s => s.id));
      if (!this.songs.length) return;
      // 曲库索引加载期间用户已切歌或打开文件，恢复任务不能覆盖这次选择。
      if (requested === selectionEpoch) {
        let active: string | null = null;
        try { active = localStorage.getItem('fufumidi_active'); } catch (e) {}
        const target = this.songs.find(s => s.id === active) || (listening ? this.midiSongs[this.midiSongs.length-1] : this.songs[this.songs.length-1]);
        if (target) await this.selectSong(target.id, 'restore');
      }
      // 仅补齐可验证的 MIDI 镜像。无法恢复的条目保留给用户重新关联。
      this.ensureLibraryFiles().catch(() => {});
    },
    /** 云同步用：仅从内存移除曲目（DB 侧由同步逻辑负责），不触发其它副作用 */
    dropSongsLocal(ids: string[]) {
      const set = new Set(ids || []);
      for (const s of this.songs) if (s.kind === 'audio') set.delete(s.id);
      if (!set.size) return;
      this.songs = this.songs.filter((s: any) => !set.has(s.id));
      const tabs = useTabsStore();
      for (const id of set) tabs.forget(id);
    },
    /** 云同步用：把 DB 中新增的曲目补进内存（保持当前选中/播放不变） */
    async mergeSongsFromDb() {
      const recs = await libraryIndex();
      const present = new Set(this.songs.map(s => s.id));
      for (const r of recs) {
        if (!r || !r.id || present.has(r.id) || audioRecord(r)) continue;
        present.add(r.id);
        this.songs.push({
          id: r.id,
          name: String(r.name || t('未命名')).replace(/\.(mid|midi|kar|rmi)$/i, ''),
          kind: r.kind || 'midi',
          song: null,
          meta: { size: r.size || 0, time: r.time || 0, dur: r.dur || 0, fp: r.fp || '', path: r.path || '' },
          __bytes: toBytes(r.bytes), __dbBytes: !!r.hasBytes,
        });
      }
    },
    async forgetRecycledSongs(paths: string[], managedIds: string[] = []) {
      const key = (p: string) => String(p || '').replace(/\\/g, '/').toLowerCase();
      const moved = new Set(paths.map(key)), managed = new Set(managedIds);
      const ids = this.songs.filter((item: any) =>
        !item.studioOnly && (!item.kind || item.kind === 'midi') && moved.has(key(item.meta?.path)) &&
        (managed.has(item.id) || !item.__dbBytes)).map(item => item.id);
      const rows = new Set([...ids, ...managed]);
      if (!rows.size) return;
      if (this.currentId && rows.has(this.currentId)) {
        if (this.isAudio) this.releaseAudio();
        ensureAudio().player.stop();
        this.playing=false;this.currentId=null;this.tracks=[];
        try { localStorage.removeItem('fufumidi_active'); } catch {}
      }
      this.dropSongsLocal([...rows]);
      const playlist = usePlaylistStore();
      playlist.removeFromAllPlaylists([...rows]);
      playlist.favorites=playlist.favorites.filter(id => !rows.has(id));
      playlist.persistFavs();
      const db=await openDb();
      if (!db) return;
      await new Promise<void>((resolve,reject)=>{
        const tx=db.transaction(STORE_SONGS,'readwrite');
        const store=tx.objectStore(STORE_SONGS);
        for(const id of rows)store.delete(id);
        tx.oncomplete=()=>resolve();tx.onabort=tx.onerror=()=>reject(Error('INDEX'));
      });
    },
    async removeSong(id: string, opts?: { deleteFile?: boolean }) {
      if (this.songs.some(item => item.id === id && item.studioOnly)) return;
      const i = this.songs.findIndex((s: any) => s.id === id);
      if (i < 0) return;
      const wasCurrent = this.currentId === id;
      const item = this.songs[i];
      const { player } = ensureAudio();
      const requested = selectionEpoch;
      if (wasCurrent) {
        if (this.isAudio) this.releaseAudio();
        player.stop(); this.playing = false; this.currentId = null; this.tracks = [];
        try { localStorage.removeItem('fufumidi_active'); } catch (e) {}
      }
      this.songs.splice(i, 1);
      useTabsStore().forget(id);
      await forgetVersions(id).catch(()=>{});
      await idbDelete(STORE_SONGS, id);
      await dbSongDelete(id);
      // 曲目对应的真实 .mid 文件：只有「删除」语义才删磁盘文件，「移除」只解除歌单归属
      if (opts && opts.deleteFile) {
        const p = item && item.meta && item.meta.path;
        const shared = p && this.songs.some(other => other.meta?.path?.toLowerCase() === p.toLowerCase());
        if (p && !shared && bridge) { try { await bridge.deleteMidi(p); } catch (e) {} }
      }
      // 同步清理歌单与收藏中的引用：否则会残留悬空 id，歌单显示数大于实际曲目数
      try {
        const plStore = usePlaylistStore();
        plStore.removeFromAllPlaylists([id]);
        const fi = plStore.favorites.indexOf(id);
        if (fi >= 0) { plStore.favorites.splice(fi, 1); plStore.persistFavs(); }
      } catch (e) {}
      // 只有「删掉的正是当前曲目」才需要另选一首续上；
      // 否则（删除别的曲目 / 后台清理空壳）绝不能重新 selectSong —— 那会 stop+load 当前曲目，
      // 表现为「删一首歌，正在播放的音乐突然从头开始」。
      if (wasCurrent && this.songs.length && requested === selectionEpoch) {
        // 优先选择当前队列中的下一首，避免跳出歌单/搜索结果
        const q = this.queueSongs;
        await this.selectSong((q[0] || this.songs[0]).id, 'follow');
      }
    },
    /** 把字节写成曲目的真实 .mid 文件；path 用于覆盖当前曲目原文件。
     *  失败返回空串（不影响入库，后续自检会重建） */
    async writeMidiFile(name: string, bytes: any, path: string = ''): Promise<string> {
      try {
        if (!bridge || typeof bridge.writeMidi !== 'function') return '';
        const b = toBytes(bytes);
        if (!b) return '';
        const r = await bridge.writeMidi({ name, bytes: b, path: path || undefined });
        return (r && r.ok && r.path) ? String(r.path) : '';
      } catch (e) { return ''; }
    },
    /** 保存当前曲目：覆盖原 .mid、更新内存字节、IndexedDB 与 SQLite。
     *  这是编辑页「保存」按钮的后端；与「导出」不同，不弹保存对话框。 */
    async registerTakes(id:string, taskId:string, primary:string, outputs:any, files:any) {
      const item=this.midiSongs.find((s:any)=>s.id===id);
      if(!item||!outputs[primary])throw Error(t('主版本缺失'));
      const takes:any={};
      for(const [key,entry] of Object.entries(outputs) as any){
        const {bytes,tracks,duration}=entry.checkedMidi;
        takes[key]={fp:contentFp(item.name,bytes),tracks,duration,step:files[key]?.step,strength:files[key]?.strength,
          ...(key===primary?{}:{bytes:bytes.slice()})};
      }
      const primaryFp=item.versions?.primaryFp||item.meta.fp;
      if(takes[primary].fp!==primaryFp)throw Error(t('曲目已有独立修改，请另存为新曲目'));
      item.versions=summaryOf(await attachVersions({id,taskId,primary,primaryFp,takes}));
      item.__takesLoaded=true;
    },
    async addArrangementTake(d:any, base:any, arranged:any, settings:any) {
      const item=this.midiSongs.find((s:any)=>s.id===d.midiId);
      if(!item||item.__switching)throw Error(t('版本已失效，请重新导入'));
      const info=(checked:any)=>({fp:contentFp(item.name,checked.bytes),tracks:checked.tracks,duration:checked.duration});
      const primary=d.primary||'performance';
      const row=await addArrangement({
        id:item.id,primary,taskId:d.id,primaryFp:item.versions?.primaryFp||item.meta.fp,
        original:info(base),arranged:{...info(arranged),bytes:arranged.bytes.slice(),step:settings.step,strength:settings.strength},
      });
      item.versions=summaryOf(row);
      item.__takesLoaded=true;
    },
    async switchTake(key:string) {
      const item=this.currentSong;
      if(!item?.versions||item.versions.active===key||item.__switching)return;
      const switched=guideActions.begin('create.takes',item.id);
      item.__switching=true;
      try{
        const before=selectionEpoch;
        const row=await readVersions(item.id);
        if(!activeVersion(row,item.versions.primaryFp)||!Object.prototype.hasOwnProperty.call(row.takes,key))throw Error(t('版本已失效，请重新导入'));
        const bytes=key===row.primary?await cachedSongBytes({...item,__bytes:null}):toBytes(row.takes[key].bytes);
        if(!bytes||!fingerprintMatches(row.takes[key].fp,item.name,bytes))throw Error(t('版本已失效，请重新导入'));
        parseMidi(bytes,{strict:true});
        if(this.currentSong!==item||selectionEpoch!==before)return;
        const next=await selectVersion(item.id,key,row.primaryFp);
        const resume=this.playing, at=this.curSec;
        useTake(item,next,bytes);
        if(this.currentSong!==item||selectionEpoch!==before)return;
        if(await this.selectSong(item.id,'rebuild')){
          const {player}=ensureAudio();
          const target=Math.min(at,Math.max(0,item.song.totalSec-.05));
          player.seekTick(item.song.secToTick(target));
          this.curSec=target;this.progress=target/Math.max(.01,item.song.totalSec);
          switched(item.id);
          if(resume&&!this.playing)this.togglePlay();
        }
      }catch(error:any){this.toast(error?.message||t('曲目版本存储不可用'),'warn');}
      finally{item.__switching=false;}
    },
    async saveCurrentSongBytes(bytes: any): Promise<{ ok: boolean; path?: string; error?: string }> {
      const s: any = this.currentSong;
      if (s?.studioOnly) return { ok:false, error:t('请使用保存工程') };
      if (!s || !s.song) return { ok: false, error: t('没有当前曲目') };
      const b = toBytes(bytes);
      if (!b) return { ok: false, error: t('MIDI 编码为空') };
      if(s.__switching)return {ok:false,error:t('版本已切换，请重新打开曲目')};
      const variants=s.versions;
      const take={fp:contentFp(s.name,b),tracks:s.song.tracks.length,duration:s.song.totalSec};
      if(variants&&variants.active!==variants.primary){
        try{
          const saved=await saveVersion(s.id,variants.active,{...take,bytes:b.slice()},variants.primaryFp);
          s.__bytes=b;s.versions=summaryOf(saved);
          s.meta={...s.meta,size:b.byteLength,time:Date.now(),tracks:take.tracks,dur:take.duration,fp:take.fp};
          return {ok:true};
        }catch(e:any){return {ok:false,error:e.message};}
      }
      const oldPath = String((s.meta && s.meta.path) || '');
      const shared = oldPath && this.songs.some(other => other.id !== s.id && other.meta?.path?.toLowerCase() === oldPath.toLowerCase());
      const filePath = await this.writeMidiFile(s.name, b, shared ? '' : oldPath);
      if (!filePath) return { ok: false, error: t('文件写入失败') };
      const now = Date.now();
      s.__bytes = b;
      this.libraryMissing = this.libraryMissing.filter(key => key !== s.id);
      s.meta = {
        ...(s.meta || {}),
        size: b.byteLength,
        time: now,
        tracks: Array.isArray(s.song.tracks) ? s.song.tracks.length : 0,
        dur: Number(s.song.totalSec) || 0,
        fp: contentFp(s.name, b),
        path: filePath,
      };
      try {
        await idbPut(STORE_SONGS, {
          id: s.id, name: s.name, size: s.meta.size, time: now, dur: s.meta.dur,
          fp: s.meta.fp, path: filePath, bytes: b,
        });
      } catch (e) { /* IndexedDB 失败不阻断文件保存 */ }
      try {
        await dbSongPut({
          id: s.id, name: s.name, size: s.meta.size, time: now, dur: s.meta.dur,
          fp: s.meta.fp, path: filePath, bytes: Array.from(b as any),
        });
      } catch (e) { /* SQLite 失败不阻断文件保存 */ }
      if(variants){
        try{s.versions=summaryOf(await saveVersion(s.id,variants.primary,take,variants.primaryFp));}
        catch(e:any){this.toast(e.message,'warn');}
      }
      return { ok: true, path: filePath };
    },
    /** 保存某曲目的轨道显示色覆盖；color='' 表示恢复自动。 */
    async setTrackColor(index: number, color: string): Promise<boolean> {
      const item: any = this.currentSong;
      const song = item && item.song;
      if (!song || !Array.isArray(song.tracks) || !song.tracks[index] || !item.id) return false;
      const next = color && /^#[0-9a-f]{3,8}$/i.test(color) ? color : '';
      if (next) song.tracks[index].color = next; else delete song.tracks[index].color;
      const st = (this.tracks || []).find((x: any) => x.index === index);
      if (st) st.color = next || trackColorOf(song.tracks[index], index, { total: song.tracks.length, seed: song.name || item.name || '' });
      if (item.studioOnly) { song.studioRev++; return true; }
      try {
        const map = await loadSongMetaMap();
        const key = 'song:' + item.id;
        const cur = (map[key] && map[key].trackColors) ? { ...map[key].trackColors } : {};
        if (next) cur[String(index)] = next; else delete cur[String(index)];
        if (bridge && bridge.usermeta && bridge.usermeta.set) {
          const r = await bridge.usermeta.set('song', item.id, { trackColors: cur });
          if (r && r.ok) {
            _songMetaCache = { ...map, [key]: { ...(map[key] || {}), trackColors: cur } };
            return true;
          }
        }
      } catch (e) {}
      try {
        const raw = JSON.parse(localStorage.getItem('fufumidi_track_colors') || '{}');
        const bag = raw[item.id] || {};
        if (next) bag[String(index)] = next; else delete bag[String(index)];
        raw[item.id] = bag;
        localStorage.setItem('fufumidi_track_colors', JSON.stringify(raw));
      } catch (e) {}
      return true;
    },
    /** Scan by identity. A failed read, disconnected drive or malformed file never implies deletion. */
    async scanLibraryFiles(): Promise<string[]> {
      if (!bridge?.checkMidi) throw Error(t('检查未完成，请稍后重试。'));
      const entries = this.songs.filter(s => !s.studioOnly && (s.kind || 'midi') === 'midi')
        .map(s => ({ id: s.id, name: s.name, path: s.meta?.path || '' }));
      const result = await bridge.checkMidi(entries);
      if (!result?.ok || !Array.isArray(result.missing)) throw Error(t('检查未完成，请稍后重试。'));
      const paths = new Map(entries.map(s => [s.id, s.path]));
      const missing = new Set(result.missing.map(row => row.id));
      this.libraryInaccessible = (result.inaccessible || []).map(row => row.id);
      this.libraryMissing = this.songs.filter(s => missing.has(s.id) && paths.get(s.id) === (s.meta?.path || '')).map(s => s.id);
      return this.libraryMissing;
    },
    async ensureLibraryFiles(): Promise<number> {
      if (_ensureLibP) return _ensureLibP;
      _ensureLibP = this.rebuildLibraryFiles().finally(() => { _ensureLibP = null; });
      return _ensureLibP;
    },
    async rebuildLibraryFiles(): Promise<number> {
      if (this.libraryBusy || !bridge?.restoreMidi) return 0;
      this.libraryBusy = true;
      try {
        const ids = [...await this.scanLibraryFiles()];
        let restored = 0;
        for (const id of ids) {
          const result = await this.restoreLibrarySong(id, false, true).catch(() => null);
          if (result?.ok) restored++;
        }
        return restored;
      } finally { this.libraryBusy = false; }
    },
    async restoreLibrarySong(id: string, choose: boolean, missing: boolean): Promise<{ ok: boolean; message?: string }> {
      const stale = { ok: false, message: t('曲目状态已变化，请重新检查。') };
      const item = this.songs.find(s => s.id === id);
      if (!item || (item.kind || 'midi') !== 'midi' || !bridge?.restoreMidi) return stale;
      const expected = { path: item.meta?.path || '', fp: item.meta?.fp || '', time: item.meta?.time || 0, missing };
      const name = item.name;
      const current = () => this.songs.includes(item) && item.name === name &&
        (item.meta?.time || 0) === expected.time && (item.meta?.fp || '') === expected.fp &&
        (item.meta?.path || '') === expected.path;
      const previous = await idbGet(STORE_SONGS, id).catch(() => null);
      let backup = readableMidi(item.__bytes);
      if (!backup && item.__dbBytes) backup = readableMidi(await storedSongBytes(id));
      if (!backup) backup = readableMidi(previous?.bytes);
      if (!backup && !item.__dbBytes) backup = readableMidi(await storedSongBytes(id));
      let candidate = backup;
      if (choose) {
        const source = await bridge.pickFile({ filters: [{ name: t('选择对应的 MIDI 文件'), extensions: ['mid', 'midi', 'kar', 'rmi'] }] });
        if (!source) return { ok: false };
        candidate = readableMidi(await bridge.readBinary(source).catch(() => null));
        if (!candidate) return { ok: false, message: t('无法读取或解析所选 MIDI 文件。') };
        const known = backup?.bytes;
        if (known && (known.length !== candidate.bytes.length || !candidate.bytes.every((b, i) => known[i] === b))) {
          return { ok: false, message: t('所选文件与现有备份不同，请选择相同的 MIDI 文件。') };
        }
        if (!known && item.song) return { ok: false, message: t('请先保存当前编辑，再重新关联。') };
        const match = fingerprintMatches(expected.fp, name, candidate.bytes);
        if (!current()) return stale;
        const ok = await this.confirmDialog({
          title: t('重新关联 MIDI'),
          msg: [name, source, !match && t('所选文件与原曲目指纹不一致，请确认选对了文件。'),
            t('将所选文件复制到曲库，保留曲目名称、收藏和歌单。原文件保持不变。')].filter(Boolean).join('\n'),
        });
        if (!ok) return { ok: false };
      } else if (!candidate || !fingerprintMatches(expected.fp, name, candidate.bytes)) {
        return { ok: false, message: t('未找到可用的备份，请重新关联 MIDI。') };
      }
      if (!current()) return stale;
      const { bytes, dur } = candidate;
      const time = expected.time || Date.now();
      const fp = contentFp(name, bytes);
      const result = await bridge.restoreMidi({ id, expected, name, bytes, dur, fp, time });
      if (!result.ok || !result.path) {
        if (result.code === 'STALE') return stale;
        return { ok: false, message: result.code === 'WRITE_FAILED'
          ? t('曲库文件写入失败，原记录已保留。') : t('曲库索引更新失败，请重新检查。') };
      }
      if (!current()) return stale;
      const meta = { size: bytes.length, path: result.path, dur, time, fp };
      item.meta = { ...item.meta, ...meta };
      item.__bytes = bytes;
      this.libraryMissing = this.libraryMissing.filter(key => key !== id);
      const synced = await idbPut(STORE_SONGS, { ...previous, id, name, ...meta, bytes });
      return { ok: true, message: synced ? undefined : t('本地备用索引写入失败，主索引已更新。') };
    },
    releaseAudio(restoreDevice = true) {
      audioPlayRequest++;
      audioSession++;
      audioBranch?.reset(restoreDevice);
      if (audioEl) {
        audioEl.onended=audioEl.onerror=null;
        audioEl.pause();
        audioEl.removeAttribute?.('src');
        audioEl.load?.();
      }
      if (audioUrl.startsWith('blob:')) URL.revokeObjectURL(audioUrl);
      else if (audioUrl) listening?.release(audioUrl);
      audioUrl='';audioPath='';audioSongId=null;
    },
    async applyAudioOutput() {
      if(this.isAudio && this.currentId===audioSongId && audioBranch)await audioBranch.apply();
    },
    ensureAudioEl(ready?: HTMLAudioElement): any {
      // A media element remains bound to its first AudioContext, even after
      // disconnect(). Never reuse it when the engine rebuilt that context.
      if(audioBranch?.ctx.state==='closed') {
        audioBranch.dispose();
        audioBranch=null;audioEl=null;
      }
      const el=ready || audioEl || new Audio();
      if(!ready && !audioEl){el.crossOrigin='anonymous';el.preload='auto';}
      audioEl=el;
      const update=()=>syncAudioClock(this);
      el.onloadedmetadata=el.ondurationchange=el.onseeked=el.onpause=update;
      el.ontimeupdate=()=>{update();if(audioEl===el)void audioBranch?.warm();};
      const ended=()=>{
        if(!audioUrl || this.currentId!==audioSongId || this.studioPlaying || !this.playing)return;
        // The following item may be offline. A failed switch must not
        // leave the finished item appearing to play indefinitely.
        audioPlayRequest++;
        this.playing=false;
        if(this.currentId)this.clearResumePos(this.currentId);
        if(listening?.decoding)return;
        try {window.__fufumidiAutoNext?.();} catch {}
      };
      const session=audioSession;
      const ownsSource=()=>session===audioSession && audioEl===el && !audioBranch?.pcm() &&
        !!audioUrl && (el.currentSrc||el.src)===audioUrl && this.currentId===audioSongId && !this.studioPlaying;
      el.onended=()=>{
        if(ownsSource() && !el.error)ended();
      };
      el.onerror=()=>{
        // A later range request can fail after play() has already resolved,
        // e.g. an unplugged drive. Stop once and reopen on the next user play.
        if(!ownsSource() || !el.error || !this.playing)return;
        audioPlayRequest++;
        syncAudioClock(this);
        this.playing=false;
        this.saveResumePos();
        this.toast(t('音频播放失败，请检查文件或音频设备'),'warn');
      };
      try {
        const {ctx,synth}=ensureAudio();
        if(!audioBranch || audioBranch.ctx!==ctx) {
          audioBranch?.dispose();
          audioBranch=libraryPlayback({
            ctx,synth,api:bridge?.localAudio,devices:navigator.mediaDevices,
            active:()=>this.playing&&this.isAudio&&this.currentId===audioSongId&&!this.studioPlaying&&!listening?.decoding,
            recover:()=>this.healEngineDuringPlay(),
            verified:(item:any,source:any)=>listening?.verifiedSource(item,source),
            media:()=>audioEl,prefs:()=>listening?.prefs||{},volume:()=>this.volume,tempo:()=>this.tempo,
            row:()=>this.currentSong?.audio,lookup:(id:string)=>this.songs.find(item=>item.id===id)?.audio,
            nextId:()=>{
              if(!this.isAudio || this.currentId!==audioSongId || this.studioPlaying ||
                 this.playMode==='shuffle' || this.playMode==='once' || listening?.decoding)return null;
              return listening?.neighbor(this.currentId,this.playMode,1,true)?.id??null;
            },
            advance:(row:any,url:string)=>{
              const previous=this.currentId;
              const target=listening?.neighbor(previous,this.playMode,1,true);
              listening?.selectQueueItem(row.id,target?.id===row.id?target:undefined);
              audioSongId=row.id;audioUrl=url;
              this.currentId=row.id;
              audioPath=this.currentSong?.audio?.path||'';
              if(previous)this.clearResumePos(previous);
              if(listening) {
                listening.prefs.selected=row.id;
                listening.decoded=false;
                listening.savePrefs();
              }
              try {localStorage.setItem('fufumidi_active',row.id);} catch {}
              commitSongTab('follow',row.id,this.currentSong?.name||row.id);
              update();this.trackPlay();
            },
            finished:ended,clock:update,status:(s:string)=>{this.audioOutputMode=s;},
            notify:()=>{if(this.playing){this.playing=false;this.toast(t('音频播放失败，请检查文件或音频设备'),'warn');}},
            fallback:()=>{
              if(listening){listening.prefs.output='';listening.savePrefs();}
              this.toast(t('输出设备不可用，已切回系统默认'),'warn');
            },
          });
          this.audioOutputHz=ctx.sampleRate;
        }
      } catch {
        this.audioOutputHz=0;
        audioBranch=null;
        el.volume=this.volume;
      }
      return libraryAudioElement();
    },
    async selectSong(id: string, source: SongSelection = 'manual', queueTarget?: AudioQueueTarget): Promise<true | undefined> {
      const epoch = ++selectionEpoch;
      cancelMidiJobs();
      const tabClosed = () => source === 'tab' && !useTabsStore().tabs.some(tab => tab.id === id);
      const duplicate=queueTarget&&listening&&id===this.currentId&&!listening.sameSlot(queueTarget.slot);
      // 切歌前保存上一首的断点（≥30s 且未播完）
      if (this.isAudio) syncAudioClock(this);
      try {
        if (this.currentId && this.curSec >= 30) {
          const s0 = this.isAudio ? { totalSec:this.totalSec } : this.currentSong && this.currentSong.song;
          const p0 = Math.floor(this.curSec || 0);
          if (s0 && (!s0.totalSec || p0 < s0.totalSec * 0.95)) {
            const m0 = JSON.parse(localStorage.getItem('fufumidi_resume') || '{}');
            m0[this.currentId] = p0;
            localStorage.setItem('fufumidi_resume', JSON.stringify(m0));
          }
        }
      } catch (e) {}
      const item = this.songs.find((s: any) => s.id === id);
      if (!item || tabClosed()) return;
      if (source === 'tab' && this.currentId === id) {
        commitSongTab(source, id, item.name);
        return true;
      }
      // 音频曲目：不经 MIDI 解析/player，改走 <audio> 元素（仍接 EQ 效果链）
      if (item.kind === 'audio') {
        const ready=source==='follow'?audioBranch?.claim(id):null;
        const media=ready || (item.audio && listening ? await listening.prepare(id) : null);
        const bytes=item.audio ? null : await cachedSongBytes(item);
        if (selectionEpoch !== epoch || !this.songs.includes(item) || tabClosed()) {
          if(media)listening?.release(media.url);
          return;
        }
        if (!media && !bytes) { if (!item.audio) this.toast(t('请先选择音频文件'), 'warn'); return; }
        // A suspended window may have no recent frame. Capture the position
        // immediately before replacing the source, including seeks made
        // during preparation. Later seeks on the new source must win.
        const reopening=source==='rebuild' && this.currentId===id && this.isAudio;
        if (reopening) syncAudioClock(this);
        const position=reopening ? this.curSec : 0;
        ensureAudio().player.stop();
        this.releaseAudio(false);
        const el=this.ensureAudioEl(ready?.el);
        listening?.switched(this,'audio',!!media?.decoded);
        audioUrl = media ? media.url : URL.createObjectURL(new Blob([bytes!.slice().buffer]));
        audioPath = media?.source?.path||item.audio?.path||'';
        audioSongId = id;
        listening?.selectQueueItem(id,queueTarget);
        setLibraryAudioRate(el, this.tempo);
        if (!ready) el.src = audioUrl;
        try { localStorage.setItem('fufumidi_active', id); } catch (e) {}
        this.currentId = id; this.playing = false; this.curSec = 0; this.progress = 0; this.tracks = []; this.totalSec = 0;
        if(reopening)this.seekSec(position);
        if(audioBranch){
          try {
            audioBranch.mount(audioUrl,!!media?.decoded);
            await this.applyAudioOutput();
          } catch {
            if(epoch!==selectionEpoch)return;
            audioBranch.dispose();audioBranch=null;this.audioOutputHz=0;
            el.volume=this.volume;
          }
        }
        if(epoch!==selectionEpoch || this.currentId!==id)return;
        syncAudioClock(this);
        try {
          const rp = JSON.parse(localStorage.getItem('fufumidi_resume') || '{}');
          const pos = duplicate || source==='rebuild' ? 0 : Number(rp[id]);
          if(Number.isFinite(pos) && pos>=30) {
            const active=libraryAudioElement();
            const restore=()=>{
              if (epoch!==selectionEpoch || active!==libraryAudioElement())return;
              try {active.currentTime=Number.isFinite(active.duration)?Math.max(0,Math.min(pos,active.duration-0.001)):pos;} catch {}
            };
            if(active?.duration>0)restore();
            else active?.addEventListener('loadedmetadata',restore,{once:true});
            this.toast(t('已恢复上次进度 ') + fmtTime(Math.floor(pos)), 'ok');
          }
        } catch {}
        commitSongTab(source, id, item.name);
        return true;
      }
      if (!item.__takesLoaded && item.meta?.fp && !item.studioOnly && typeof indexedDB!=='undefined') {
        const row=await readVersions(id).catch(()=>null);
        if(selectionEpoch!==epoch||!this.songs.includes(item)||tabClosed())return;
        if(activeVersion(row,item.meta.fp)){
          item.versions=summaryOf(row);
          if(row.active!==row.primary){
            try{useTake(item,row,row.takes[row.active].bytes);}
            catch{
              item.versions.active=row.primary;
              this.toast(t('版本已失效，请重新导入'),'warn');
            }
          }
        }
        item.__takesLoaded=true;
      }
      if (!item.song) {
        let lastErr = null;
        const tryParse = async (bytes: any): Promise<boolean> => {
          try {
            const b = toBytes(bytes);
            if (!b) throw new Error('字节为空');
            if(selectionEpoch!==epoch)return false;
            const song=await readMidiSource(b,item.name,'selection');
            if(selectionEpoch!==epoch||!this.songs.includes(item)||tabClosed())return false;
            item.__bytes=b;
            item.song=song;
            item.meta.tracks = item.song.tracks.length;
            return true;
          } catch (e: any) { lastErr = e; return false; }
        };
        // 1) 内存中的字节缓冲（本会话导入时缓存）
        //    解析失败说明该缓冲损坏（如 SQLite 大文件字节数组异常），清掉避免下次再用坏缓存
        if (!item.__bytes && item.__dbBytes) item.__bytes = await storedSongBytes(id);
        if (item.__bytes) await tryParse(item.__bytes);
        if(selectionEpoch!==epoch)return;
        if (!item.song) { const r = await idbGet(STORE_SONGS, id); if (r?.bytes) await tryParse(r.bytes); }
        if (!item.song && !item.__dbBytes) await tryParse(await storedSongBytes(id));
        if (!item.song && item.meta && item.meta.path) {
          try { const b = await bridge?.readBinary(item.meta.path); if (b) await tryParse(b); } catch (e) {}
        }
        if (selectionEpoch !== epoch || !this.songs.includes(item)) return;
        if (!item.song) this.toast(t('无法解析已保存的 MIDI：') + ((lastErr as any)?.message || ''), 'warn');
      }
      if (!item.song || tabClosed()) return;
      listening?.cancelPrepare();
      listening?.switched(this,'midi');
      if(audioEl) this.releaseAudio();
      try { localStorage.setItem('fufumidi_active', id); } catch (e) {}
      const { player } = ensureAudio();
      player.stop();
      this.currentId = id;
      this.playing = false;
      this.curSec = 0;
      this.progress = 0;
      if (this.practice) { this.practice = null; this.loop = false; }
      player.load(item.song,playbackData(item.song));
      trimMidiViews(this.songs,id);
      // 新曲目：清空通道混音状态（音色库模式下混音台按 MIDI 通道生效，见 synth.setChannelVol）
      try { player.syn.resetChannelMix(); } catch (e) {}
      player.setScale(this.tempo);
      player.setLoop(this.loop, 0, item.song.totalTicks);
      player.setMetronome(this.metro);
      // 跳空白开关（用户偏好）随曲目一起应用：空档表按这首歌的音符重算（见 player.prepare）
      this.applyPlaybackPrefs();
      this.totalSec = item.song.totalSec;
      this.tracks = item.song.tracks.map((tr: any, i: number) => {
        // 混音台生效用的 MIDI 通道：取该轨音符用得最多的通道
        // （轨号与通道并不一一对应，一个通道上也可能有多条轨 → 那些轨会一起变化）
        let ch=sourceIndex(tr.notes)?.channel;
        if(ch==null){
          const cnt=new Map<number,number>();
          for (const n of tr.notes||[]) {
            const c=n.ch??tr.ch??0;
            cnt.set(c,(cnt.get(c)||0)+1);
          }
          ch=tr.ch??0;
          let best=-1;
          for(const [c,k] of cnt)if(k>best){best=k;ch=c;}
        }
        return {
          index: i,
          name: tr.name,
          ch,
          program: tr.program,
          uid:tr.uid,
          origProgram: tr.program,   // 混音台换音色后恢复用
          isDrum: tr.isDrum,
          vol: 1,
          mute: false,
          solo: false,
          pan: 0,
          color: trackColorOf(tr, i, { total: item.song.tracks.length, seed: item.song.name || item.name || '' }),
          noteCount: tr.notes.length,
        };
      });
      // 断点续播：上次播放 ≥30s 且未播完 → 自动跳到上次位置
      try {
        const rp = JSON.parse(localStorage.getItem('fufumidi_resume') || '{}');
        const pos = rp[id];
        if (pos && pos >= 30 && item.song.totalSec && pos < item.song.totalSec * 0.95) {
          player.seekTick(item.song.secToTick(pos));
          this.curSec = player.currentSec();
          this.progress = Math.min(1, pos / item.song.totalSec);
          this.toast(t('已恢复上次进度 ') + fmtTime(Math.floor(pos)), 'ok');
        }
      } catch (e) {}
      commitSongTab(source, id, item.name);
      return true;
    },
    cancelAudioSwitch() {
      if (!pendingAudioStart && !listening?.decoding) return;
      selectionEpoch++;
      pendingAudioStart = 0;
      listening?.cancelPrepare();
    },
    async togglePlay(restoring: unknown=false) {
      if (!this.playing && projectPlayback?.owns(this.currentId)) return projectPlayback.toggle();
      // 音频曲目：走 <audio>
      if (this.isAudio) {
        this.cancelAudioSwitch();
        if (this.playing) {
          audioPlayRequest++;
          libraryAudioElement()?.pause();
          // Native pause events are asynchronous. The PCM deck freezes
          // immediately and has no DOM pause event at all.
          syncAudioClock(this);
          this.playing=false;
          this.saveResumePos();
          return;
        }
        const staleSource=()=>!!audioEl?.error && !audioBranch?.pcm() ||
          (this.currentSong?.audio?.path||'')!==audioPath;
        if (this.currentId && (staleSource() || audioBranch && audioBranch.ctx.state!=='running')) {
          const epoch=selectionEpoch, request=++audioPlayRequest;
          this.playing=true;
          try {
            const result=await healthyPlaybackEngine();
            if (request!==audioPlayRequest || epoch!==selectionEpoch || !this.playing) return;
            this.playing=false;
            if (result.rebuilt || audioBranch?.ctx.state==='closed' || staleSource()) {
              const id=this.currentId;
              if (!await reopenLibraryAudio(()=>this.selectSong(id,'rebuild'))) return;
            }
            if (audioBranch && audioBranch.ctx.state!=='running') {
              this.toast(t('音频播放失败，请检查文件或音频设备'),'warn');
              return;
            }
          } catch {
            if (request===audioPlayRequest && epoch===selectionEpoch) {
              this.playing=false;
              this.toast(t('音频播放失败，请检查文件或音频设备'),'warn');
            }
            return;
          }
        }
        const el = this.ensureAudioEl();
        if (!el.src) { this.toast(t('请先选择音频文件'), 'warn'); return; }
        ensureAudio(); // 确保 ctx/EQ 就绪（媒体源已接入效果链）
        const request = ++audioPlayRequest;
        const item = this.currentSong;
        const src = el.src;
        // Allow a second click to pause while the browser decodes the file.
        this.playing = true;
        try { await el.play(); }
        catch (error) {
          if (request !== audioPlayRequest || this.currentSong !== item || el.src !== src) return;
          this.playing = false;
          if ((error as Error)?.name !== 'AbortError') this.toast(t('音频播放失败，请检查文件或音频设备'), 'warn');
          return;
        }
        if (request === audioPlayRequest && this.currentSong === item && el.src === src && this.playing && restoring!==true) this.trackPlay();
        return;
      }
      if (!this.currentSong) { this.toast(t('请先导入一首 MIDI'), 'warn'); return; }
      if (this.playing) {
        const { player } = ensureAudio();
        player.pause();
        this.playing = false;
        // 暂停后不会再刷新播放帧，保存断点前读取播放器实际停下的位置。
        const song = this.currentSong.song;
        if (song) {
          this.curSec = player.currentSec();
          this.progress = song.totalTicks ? player.currentTick() / song.totalTicks : 0;
        }
        this.saveResumePos(); // 暂停即记录断点
      } else {
        // ★ 播放前体检：context 被毒化（一切装载成功却永远无声，见 audio.js）时
        //   整体重建引擎；重建后旧 player 作废，必须把当前曲重新装回去再播。
        const requested = selectionEpoch;
        const rv = await healthyPlaybackEngine();
        if (!await readyForMidi()) {
          if(requested===selectionEpoch) this.toast(t('音色加载失败，请在音色工坊重新选择'),'warn');
          return;
        }
        if (requested !== selectionEpoch || !this.currentId) return;
        if (rv.rebuilt) {
          this.playing = false;
          if (!await this.selectSong(this.currentId, 'rebuild') || selectionEpoch !== requested + 1) return;
        }
        const { player } = ensureAudio();
        // 开头静音默认跳（用户 2026-10-14 定）：一上来先空几十秒很烦，播之前先挪到第一个音。
        this.skipLeadingSilenceNow();
        player.play();
        this.playing = true;
        this.trackPlay(); // 播放统计
      }
    },
    // ★ 播放中音频引擎自愈（ViewViz 的 ctx 看门狗触发）：AudioContext 会被
    //   （虚拟音频驱动之类的）环境在半途压回 suspended —— currentTick 冻结，
    //   用户侧就是「音符下落完全卡住 + 进度条不动」（2026-10-17 实测 5.2.0）。
    //   启动时的体检覆盖不到半途挂起，由可视化渲染循环盯着并调到这里。
    //   重建后旧 player 作废：把当前曲目装回去并续播（从曲首开始，胜过永久静默）。
    async healEngineDuringPlay() {
      if (!this.playing) return { rebuilt: false };
      const requested = selectionEpoch, request = audioPlayRequest;
      const rv = await healthyPlaybackEngine();
      if (rv.rebuilt && this.currentId && this.playing && requested === selectionEpoch && request === audioPlayRequest) {
        this.playing = false;
        if(this.isAudio) {
          const id=this.currentId;
          if (!await reopenLibraryAudio(()=>this.selectSong(id,'rebuild'))) return rv;
          await this.togglePlay(true);
          return rv;
        }
        if (!await readyForMidi() || !await this.selectSong(this.currentId, 'rebuild') || selectionEpoch !== requested + 1) return rv;
        const { player } = ensureAudio();
        player.play();
        this.playing = true;
      }
      return rv;
    },
    stopPlay() {
      this.cancelAudioSwitch();
      if (projectPlayback?.owns(this.currentId)) projectPlayback.stop();
      if (this.isAudio && audioEl) { audioPlayRequest++; const active=libraryAudioElement(); active.pause(); active.currentTime = 0; this.playing = false; this.curSec = 0; this.progress = 0; this.clearResumePos(this.currentId); return; }
      const { player } = ensureAudio();      player.stop();
      this.playing = false;
      this.curSec = 0;
      this.progress = 0;
      try { if (this.currentId) this.clearResumePos(this.currentId); } catch (e) {} // 手动停止 = 下次从头播
    },
    /* ---------------- 播放模式（顺序/播完就停/随机/单曲循环/列表循环） ----------------
       ★ 「播完就停」是用户 2026-10-14 要的：只放当前这一首，放完停下、不自动切下一首。
         与「顺序播放」的区别就在这 —— 顺序播放会一路放到列表末尾才停。 */
    cyclePlayMode() {
      const seq = ['order', 'once', 'shuffle', 'repeatOne', 'loopAll'];
      const i = seq.indexOf(this.playMode);
      this.playMode = seq[(i + 1) % seq.length] || 'order';
      if(this.isAudio && listening) {
        listening.prefs.playMode=this.playMode;listening.savePrefs();
        audioBranch?.refresh();
      } else try { localStorage.setItem('fufumidi_playmode', this.playMode); } catch (e) {}
      const label: Record<string, string> = { order: t('顺序播放'), once: t('播完就停'), shuffle: t('随机播放'), repeatOne: t('单曲循环'), loopAll: t('列表循环') };
      this.toast(t(label[this.playMode] || this.playMode), 'ok');
    },
    // 按模式计算下一首目标 id；dir: 1 下一首 / -1 上一首；返回 null 表示维持当前（单曲循环）或无处可去
    pickNeighborId(dir: number): string | null {
      if (this.isAudio && listening) return listening.neighbor(this.currentId,this.playMode,dir)?.id??null;
      const q = this.transportQueue;
      if (!q.length) return null;
      const cur = this.currentId;
      const idx = q.findIndex((s: any) => s.id === cur);
      if (this.playMode === 'shuffle') {
        if (q.length === 1) return q[0].id;
        const other=q.filter(s=>s.id!==cur);
        return other.length ? other[Math.floor(Math.random()*other.length)].id : q[0].id;
      }
      if (this.playMode === 'repeatOne' && dir === 1) return cur || q[0].id;
      if (idx < 0) return dir > 0 ? q[0].id : q[q.length - 1].id;
      let ni = idx + dir;
      if (ni < 0) ni = this.playMode === 'loopAll' ? q.length - 1 : 0;
      if (ni >= q.length) ni = this.playMode === 'loopAll' ? 0 : q.length - 1;
      return q[ni].id;
    },
    // 载入并播放指定曲目（上一首/下一首/自动切歌共用）
    async playSongById(id: string, source: 'manual' | 'follow' = 'manual', queueTarget?: AudioQueueTarget) {
      // ★ 先体检再选曲：若引擎需要重建，selectSong 会把曲目装进**新** player
      const requested = ++selectionEpoch;
      pendingAudioStart=this.songs.some(row=>row.id===id && row.kind==='audio')?requested:0;
      try {
        await healthyPlaybackEngine();
        if (requested !== selectionEpoch) return;
        const selected = await this.selectSong(id, source, queueTarget);
        if (!selected || this.currentId !== id || requested + 1 !== selectionEpoch) return;
      } finally {
        if (pendingAudioStart===requested) pendingAudioStart=0;
      }
      const epoch = selectionEpoch;
      if (this.isAudio) {
        const el = this.ensureAudioEl();
        const request = ++audioPlayRequest;
        this.playing=true;
        try { await el.play(); }
        catch (error) {
          if (epoch === selectionEpoch && request === audioPlayRequest) {
            this.playing = false;
            if ((error as Error)?.name !== 'AbortError') this.toast(t('音频播放失败，请检查文件或音频设备'), 'warn');
          }
          return;
        }
        if (epoch !== selectionEpoch || request !== audioPlayRequest) return;
      } else {
        if (!await readyForMidi()) {
          if(epoch===selectionEpoch)this.toast(t('音色加载失败，请在音色工坊重新选择'),'warn');
          return;
        }
        if(epoch!==selectionEpoch)return;
        ensureAudio().player.play();
      }
      this.playing = true;
      this.preloadNext();
      this.trackPlay();
    },
    // 无缝播放：播放期间按当前模式预解析下一首，自动切歌时无需再等 parseMidi
    preloadNext() {
      try {
        if(this.isAudio){audioBranch?.refresh();return;}
        if (this.playMode === 'shuffle' || this.playMode === 'once') return;   // 这两种模式不会自动切歌
        const nid = this.pickNeighborId(1);
        if (!nid || nid === this.currentId) return;
        const item = this.songs.find((s: any) => s.id === nid);
        if (!item || item.song || item.kind === 'audio' || _preloading.has(nid)) return;
        _preloading.add(nid);
        const epoch=selectionEpoch;
        (async () => {
          try {
            const bytes = await cachedSongBytes(item);
            if (bytes && !item.song) {
              try {
                const b = toBytes(bytes);
                if (!b) throw new Error('字节为空');
                if(epoch!==selectionEpoch||b.length>2*1024*1024)return;
                const song=await readMidiSource(b,item.name,'preload');
                if(epoch!==selectionEpoch||item.song||!this.songs.includes(item))return;
                item.__bytes=b;
                item.song=song;
                item.meta.tracks = item.song.tracks.length;
                trimMidiViews(this.songs,this.currentId,item.id);
              } catch { /* An interrupted prefetch must not discard the source. */ }
            }
          } catch (e) {} finally { _preloading.delete(nid); }
        })();
      } catch (e) {}
    },
    trackPlay() {
      const id = this.currentId; if (!id) return;
      if(this.isAudio && listening){listening.track(id);return;}
      try {
        const st = JSON.parse(localStorage.getItem('fufumidi_stats') || '{}');
        const e = st[id] || { c: 0, last: 0 };
        st[id] = { c: (e.c || 0) + 1, last: Date.now() };
        localStorage.setItem('fufumidi_stats', JSON.stringify(st));
      } catch (e) {}
    },
    skip(dir: number) {
      if(this.isAudio && listening){
        const next=listening.neighbor(this.currentId,this.playMode,dir);
        if(next)return this.playSongById(next.id,'follow',next);
        if(dir<0)return this.seekSec(0);
        return;
      }
      const id = this.pickNeighborId(dir);
      if (id) return this.playSongById(id, 'follow');
      else if (dir < 0) { if(this.isAudio)return this.seekSec(0); const { player } = ensureAudio(); player.seekTick(0); }
    },
    // 曲终自动处理：按播放模式决定「下一首 / 重播 / 停止」
    async handleTrackEnd() {
      if (this.currentSong?.studioOnly) {
        this.playing = false;
        this.curSec = 0;
        this.progress = 0;
        return;
      }
      const q = this.transportQueue;
      const mode = this.playMode;
      // 「播完就停」：不切歌、不复位到列表头 —— 放完这一首就停下（用户 2026-10-14 要的模式）
      if (mode === 'once') {
        if(this.isAudio)return this.stopPlay();
        this.playing = false;
        this.curSec = 0;
        this.progress = 0;
        try { if (this.currentId) this.clearResumePos(this.currentId); } catch (e) {}
        return;
      }
      if(this.isAudio && listening){
        const next=listening.neighbor(this.currentId,mode,1,true);
        if(next)await this.playSongById(next.id,'follow',next);
        else this.stopPlay();
        return;
      }
      if (mode === 'repeatOne') { if (this.currentId) await this.playSongById(this.currentId, 'follow'); return; }
      const idx = q.findIndex((s: any) => s.id === this.currentId);
      if (mode === 'shuffle' && q.length) {
        if (q.length === 1) { await this.playSongById(q[0].id, 'follow'); return; }
        const next=this.pickNeighborId(1);
        if(next) await this.playSongById(next, 'follow');
        return;
      }
      const ni = idx + 1;
      if (ni >= 0 && ni < q.length) { await this.playSongById(q[ni].id, 'follow'); return; }
      if (mode === 'loopAll' && q.length) { await this.playSongById(q[0].id, 'follow'); return; }
      // 顺序播完：复位
      this.playing = false;
      this.curSec = 0;
      this.progress = 0;
      try { if (this.currentId) this.clearResumePos(this.currentId); } catch (e) {}
    },
    /* ---------------- 断点续播 / 书签 / 睡眠定时 ---------------- */
    resumeMap(): Record<string, number> { try { return JSON.parse(localStorage.getItem('fufumidi_resume') || '{}'); } catch (e) { return {}; } },
    // 保存当前曲目播放位置（≥30s 且未播完时记录）
    saveResumePos() {
      if (!this.currentId) return;
      const pos = Math.floor(this.curSec || 0);
      const s = this.isAudio ? {totalSec:this.totalSec} : this.currentSong && this.currentSong.song;
      if (!s || pos < 30 || (s.totalSec && pos > s.totalSec * 0.95)) { this.clearResumePos(this.currentId); return; }
      try { const m = this.resumeMap(); m[this.currentId] = pos; localStorage.setItem('fufumidi_resume', JSON.stringify(m)); } catch (e) {}
    },
    /** id 允许为空（调用点常常就是 this.currentId）—— 空值直接当"没有断点"处理，不抛也不写盘 */
    clearResumePos(id: string | null | undefined) { try { if (!id) return; const m = this.resumeMap(); if (m[id]) { delete m[id]; localStorage.setItem('fufumidi_resume', JSON.stringify(m)); } } catch (e) {} },
    bookmarksFor(): any[] {
      const id = this.currentId; if (!id) return [];
      try { const m = JSON.parse(localStorage.getItem('fufumidi_bookmarks') || '{}'); return Array.isArray(m[id]) ? m[id] : []; } catch (e) { return []; }
    },
    addBookmark(label?: string) {
      if (!this.currentId) { this.toast(t('请先播放一首 MIDI'), 'warn'); return; }
      const pos = Math.floor(this.curSec || 0);
      try {
        const m = JSON.parse(localStorage.getItem('fufumidi_bookmarks') || '{}');
        const arr = Array.isArray(m[this.currentId]) ? m[this.currentId] : [];
        arr.push({ t: pos, label: label || fmtTime(pos) });
        m[this.currentId] = arr;
        localStorage.setItem('fufumidi_bookmarks', JSON.stringify(m));
        this.toast(t('已添加书签 ') + fmtTime(pos), 'ok');
      } catch (e) {}
    },
    removeBookmark(idx: number) {
      try {
        const id = this.currentId; if (!id) return;
        const m = JSON.parse(localStorage.getItem('fufumidi_bookmarks') || '{}');
        const arr = m[id] || [];
        arr.splice(idx, 1);
        m[id] = arr;
        localStorage.setItem('fufumidi_bookmarks', JSON.stringify(m));
      } catch (e) {}
    },
    setSleep(min: number) {
      if (this.sleepTimer) { clearInterval(this.sleepTimer); this.sleepTimer = null; }
      if (!min) { this.sleepUntil = 0; this.setVolume(this.volume); try { window.__fufumidiSleepFade = false; } catch (e) {} this.toast(t('已取消睡眠定时'), 'ok'); return; }
      this.sleepUntil = Date.now() + min * 60000;
      this.toast(t('睡眠定时：') + min + t(' 分钟后停止播放'), 'ok');
      this.sleepTimer = setInterval(() => {
        const left = this.sleepUntil - Date.now();
        if (left <= 0) {
          clearInterval(this.sleepTimer); this.sleepTimer = null; this.sleepUntil = 0;
          try { window.__fufumidiSleepFade = false; } catch (e) {}
          try { const { player } = ensureAudio(); player.pause(); } catch (e) {}
          try { if (this.isAudio && audioEl) libraryAudioElement()?.pause(); } catch (e) {} // 音频曲目同样停止
          this.playing = false;
          this.setVolume(this.volume);
          this.toast(t('睡眠定时到，已停止播放'), 'ok');
          return;
        }
        // 最后 15 秒线性淡出（标记睡眠淡出，避免与曲尾淡出叠加）
        if (left < 15000) { try { window.__fufumidiSleepFade = true; } catch (e) {} this.setVolume(Math.max(0.02, this.volume * (left / 10000))); }
        else { try { window.__fufumidiSleepFade = false; } catch (e) {} this.setVolume(this.volume); }
      }, 500);
    },
    jumpBookmarkSec(sec: number) {
      if (!this.currentSong || !this.currentSong.song) return;
      const s = this.currentSong.song;
      const r = Math.max(0, Math.min(1, sec / (s.totalSec || 1)));
      this.seekRatio(r);
    },
    /* ---------------- 曲目标签与封面（存 localStorage，不改动 MIDI 文件） ---------------- */
    tagsMap(): Record<string, any> {
      return this.libraryTags ??= loadLibraryTags();
    },
    songTags(id?: string) { const m = this.tagsMap(); return (id && m[id]) || {}; },
    setSongTags(id: string, patch: any) {
      try {
        const m = this.tagsMap();
        const next = { ...m, [id]: { ...m[id], ...patch } };
        localStorage.setItem('fufumidi_tags', JSON.stringify(next));
        this.libraryTags = next;
      } catch (e) {}
    },
    /** 重命名曲目：先改磁盘文件名，再同步曲库/数据库。
     *  旧实现误用 s.path（实际路径在 s.meta.path），因此只改了显示名；
     *  dbSongsPut 又传了整条 item 而不是扁平记录，重启后旧记录覆盖回来。 */
    async renameSong(id: string, name: string) {
      const n = String(name || '').trim();
      const s: any = this.songs.find((x: any) => x.id === id);
      if (!s || !n || n === s.name) return false;
      const b: any = (typeof window !== 'undefined') ? (window as any).fuBridge : null;
      if (!s.meta) s.meta = {};
      const bytes = await cachedSongBytes(s);
      if (!bytes && s.__dbBytes) { this.toast(t('无法读取曲目备份，已取消重命名'), 'warn'); return false; }
      if (!this.songs.includes(s)) return false;
      const oldPath = String(s.meta.path || s.path || '');
      if (b && typeof b.renameMidi === 'function' && oldPath) {
        let r: any = null;
        try { r = await b.renameMidi(oldPath, n); } catch (e: any) { r = { ok: false, error: String((e && e.message) || e) }; }
        if (!r || !r.ok) { this.toast(t('重命名失败：') + String((r && r.error) || ''), 'error'); return false; }
        if (r.path) s.meta.path = String(r.path);
      }
      s.name = n;
      if (s.song) s.song.name = n;
      // 异步读取字节只用于把完整记录写回 DB；不会改变 MIDI 内容。
      const size = Number(s.meta?.size) || (bytes ? bytes.length : 0);
      const time = Number(s.meta?.time) || 0;
      const dur = Number(s.meta?.dur) || 0;
      const fp = String(s.meta?.fp || '');
      const pathNow = String(s.meta?.path || '');
      try {
        await idbPut(STORE_SONGS, {
          id: s.id, name: n, kind: s.kind || 'midi', size, time, dur, fp, path: pathNow,
          bytes: bytes || new Uint8Array(0),
        });
      } catch (e) {}
      if (b && typeof b.dbSongsPut === 'function') {
        try {
          await b.dbSongsPut({
            id: s.id, name: n, kind: s.kind || 'midi', size, time, dur, fp, path: pathNow,
            bytes: bytes ? Array.from(bytes as any) : [],
          });
        } catch (e) {}
      }
      return true;
    },
    async editTags(id: string) {
      const s = this.songs.find((x: any) => x.id === id);
      if (!s) return;
      const t0 = this.songTags(id);
      const artist = await this.promptDialog({ title: t('艺术家'), value: t0.artist || '' });
      if (artist === null) return;
      const album = await this.promptDialog({ title: t('专辑'), value: t0.album || '' });
      if (album === null) return;
      const genre = await this.promptDialog({ title: t('流派'), value: t0.genre || '' });
      if (genre === null) return;
      this.setSongTags(id, { artist: artist.trim(), album: album.trim(), genre: genre.trim() });
      let cover = t0.cover || '';
      const wantCover = await this.confirmDialog({ title: t('专辑封面'), msg: t('是否为这首歌设置封面图片？'), okText: t('选择图片'), cancelText: t('跳过') });
      if (wantCover && bridge && bridge.pickCover) {
        const r = await bridge.pickCover();
        if (r && r.ok && r.dataUrl) cover = r.dataUrl;
      }
      this.setSongTags(id, { cover });
      this.toast(t('标签已保存'), 'ok');
    },
    seekRatio(r: number) {
      // 音频曲目：直接设置 currentTime
      if (this.isAudio && audioEl) {
        const active=libraryAudioElement();
        const d=active.duration||0;
        if(d)active.currentTime=Math.max(0,Math.min(d-0.001,r*d));
        this.curSec=active.currentTime;this.progress=d?this.curSec/d:0;
        return;
      }
      const s = this.currentSong && this.currentSong.song;
      if (!s) return;
      this.seekSec(Math.max(0, Math.min(1, r)) * s.totalSec);
    },
    setTempo(v: number) {
      if (!Number.isFinite(v)) return;
      this.tempo = Math.max(0.25, Math.min(4, v));
      if (this.isAudio) {
        if (audioEl && audioSongId === this.currentId) {
          setLibraryAudioRate(audioEl, this.tempo);
          void this.applyAudioOutput();
        }
        return;
      }
      const { player } = ensureAudio();
      if (this.currentSong) player.setScale(this.tempo);
    },
    /* ---------------- 播放：跳空白 / 方向键步长 / 长按倍数（用户 2026-10-14）----------------
       偏好值统一来自 core/playback_prefs.js（设置页写、App.vue 键盘读、播放器用）。 */
    applyPlaybackPrefs() {
      try {
        const { player } = ensureAudio();
        player.setSkipSilence(playbackPrefs.skipSilence, playbackPrefs.skipSilenceMin, playbackPrefs.skipSilenceLead);
      } catch (e) { /* 还没音频上下文时忽略 */ }
    },
    /** 跳到歌曲时间轴上的某个秒（不受变速影响；音频曲目直接设 currentTime）。*/
    seekSec(sec: number) {
      if (this.isAudio && audioEl) {
        const active=libraryAudioElement();
        const d=active.duration||0;
        // Rebinding after an output failure creates a fresh media element.
        // Before metadata arrives currentTime sets its default start position.
        const target=Number.isFinite(sec)?Math.max(0,sec):0;
        active.currentTime=d?Math.max(0,Math.min(d-0.001,target)):target;
        this.curSec=active.currentTime;
        this.progress = d ? this.curSec / d : 0;
        return;
      }
      const s = this.currentSong && this.currentSong.song;
      if (!s) return;
      const { player } = ensureAudio();
      const v = Math.max(0, Math.min(s.totalSec, Number(sec) || 0));
      const range = this.practice;
      if (range && (v < s.baseSec(range.start) - 1e-8 || v >= s.baseSec(range.end) - 1e-8)) {
        this.clearPracticeLoop(false);
      }
      player.seekSec(v);
      this.curSec = player.currentSec();
      this.progress = s.totalSec ? this.curSec / s.totalSec : 0;
    },
    /** 方向键快进/快退：步长与单位来自播放偏好（core/transport_keys.js）。*/
    seekByStep(dir: number, multiplier = 1) {
      if (this.isAudio && audioEl) {
        const active=libraryAudioElement();
        const d=active.duration||0;
        const step = Number(playbackPrefs.seekStep) || 5;
        const delta = playbackPrefs.seekStepUnit === "percent" ? d * step / 100 : step;
        this.seekSec((active.currentTime || 0) + (dir >= 0 ? delta : -delta));
        return;
      }
      const s = this.currentSong && this.currentSong.song;
      if (!s) return;
      const { player } = ensureAudio();
      const sec = player.currentSec();
      const step = Number(playbackPrefs.seekStep) * multiplier;
      const target = playbackPrefs.seekStepUnit === 'bar'
        ? shiftMeasures(s, sec, dir >= 0 ? step : -step)
        : seekTarget({sec,dir,step,unit:playbackPrefs.seekStepUnit,totalSec:s.totalSec,secPerBar:0});
      this.seekSec(target);
    },
    /** 临时播放倍率（长按 → 用）：只改播放器，不动 state.tempo / 工程 BPM。*/
    setTemporaryRate(mult: number) {
      const m = Number(mult) > 0 ? Number(mult) : 1;
      if (!this.currentSong) return;
      const { player } = ensureAudio();
      player.setScale(this.tempo * m);
    },
    /** 播放前跳开头静音（默认开，用户 2026-10-14 定）。*/
    skipLeadingSilenceNow() {
      if (this.isAudio) return false;
      try {
        const { player } = ensureAudio();
        return player.skipLeadingSilence(1.0, 0.5);
      } catch (e) { return false; }
    },
    /** 跳过空白时给界面一个提示（播放器的回调）。*/
    setSkipNotice(fn: ((from: number, to: number) => void) | null) {
      try {
        const { player } = ensureAudio();
        player.onSkip = fn;
      } catch (e) { /* 忽略 */ }
    },
    setPracticeLoop(a: number, b: number) {
      const s = this.currentSong?.song;
      const range = practiceRange(s, a, b);
      if (!range) return false;
      const { player } = ensureAudio();
      this.practice = range;
      this.loop = true;
      player.setLoop(true, range.start, range.end);
      // Also flush notes that may have been scheduled beyond the new end.
      player.seekTick(range.start);
      this.curSec = s.baseSec(range.start);
      this.progress = s.totalSec ? this.curSec / s.totalSec : 0;
      return true;
    },
    clearPracticeLoop(reschedule = true) {
      const { player } = ensureAudio();
      const at = player.currentTick();
      this.practice = null;
      this.loop = false;
      player.setLoop(false, 0, this.currentSong?.song?.totalTicks || 0);
      if (reschedule && player.playing) player.seekTick(at);
    },
    toggleLoop() {
      if (this.practice) { this.clearPracticeLoop(); return; }
      this.loop = !this.loop;
      const s = this.currentSong && this.currentSong.song;
      const { player } = ensureAudio();
      if (s) player.setLoop(this.loop, 0, s.totalTicks);
    },
    toggleMetro() {
      this.metro = !this.metro;
      const { player } = ensureAudio();
      player.setMetronome(this.metro);
    },
    setVolume(v: number) {
      this.volume = Math.max(0, Math.min(1, v));
      try { window.__fufumidiBaseVol = this.volume; } catch (e) {}
      const { player } = ensureAudio();
      player.syn.setVolume(this.volume);
      if (audioEl && !audioBranch) audioEl.volume=this.volume;
      audioBranch?.volume(this.volume);
    },
    setTrackVol(i: number, v: number) {
      const tr: any = this.tracks[i];
      if (!tr) return;
      const { player } = ensureAudio();
      // 同一 MIDI 通道上的轨在音色库播放时物理上分不开（SF2 只有一路混合输出）→
      // 一起变化，避免界面与实际不一致；内置合成器同样处理，保证两种模式表现一致。
      this.tracks.forEach((o: any, k: number) => {
        if (o.ch !== tr.ch) return;
        o.vol = v;
        player.syn.setTrackVol(k, v);
      });
      player.syn.setChannelVol(tr.ch, v);
    },
    toggleTrackMute(i: number) {
      const tr: any = this.tracks[i];
      if (!tr) return;
      const on = !tr.mute;
      const { player } = ensureAudio();
      this.tracks.forEach((o: any, k: number) => {
        if (o.ch !== tr.ch) return;
        o.mute = on;
        player.syn.setTrackMute(k, on);
      });
      player.syn.setChannelMute(tr.ch, on);
    },
    toggleTrackSolo(i: number) {
      const tr: any = this.tracks[i];
      if (!tr) return;
      const on = !tr.solo;
      const { player } = ensureAudio();
      this.tracks.forEach((o: any, k: number) => {
        if (o.ch !== tr.ch) return;
        o.solo = on;
        player.syn.setTrackSolo(k, on);
      });
      // 独奏是全局开关：任一通道独奏时，其余通道要立刻静掉（含正在发声的音符）
      this.tracks.forEach((o: any) => player.syn.setChannelSolo(o.ch, !!o.solo));
    },
    setTrackPan(i: number, v: number) {
      const tr: any = this.tracks[i];
      if (!tr) return;
      const { player } = ensureAudio();
      this.tracks.forEach((o: any, k: number) => {
        if (o.ch !== tr.ch) return;
        o.pan = v;
        player.syn.setTrackPan(k, v);
      });
      player.syn.setChannelPan(tr.ch, v);
    },
    /** 给某轨道换音色（混音台）：prog<0 恢复文件原音色；同一通道的多条轨会一起变 */
    setTrackProgram(i: number, prog: number) {
      const tr: any = this.tracks[i];
      if (!tr) return;
      const { player } = ensureAudio();
      this.tracks.forEach((o: any) => {
        if (o.ch !== tr.ch) return;
        o.program = (prog < 0) ? (o.origProgram != null ? o.origProgram : o.program) : prog;
      });
      player.syn.setChannelProgram(tr.ch, prog < 0 ? -1 : prog);
    },
    setView(v: string) {
      if (v !== this.view && this.playing) {
        // 播放中切页：预排最多 2s 音频再切入。目标视图的同步初始化（乐谱渲染、
        // 可视化挂载等）可能阻塞主线程数百毫秒~1s+，远超 0.18s 预排窗口，此前
        // 会出现断流卡顿；预排音符由 Web Audio 渲染线程发声，不受阻塞影响。
        try { const { player } = ensureAudio(); player.bumpAhead(); } catch (e) {}
      }
      this.view = viewParentOf(v);
      const section = ['banks', 'utau', 'diffsinger'].includes(v) ? v : '';
      this.syncHash(section ? 'singer' : (OLD_VIEW_TO_PARENT[v] ? v : ''), section);
    },
    setSidebarWidth(w: number) {
      const v = Math.round(Math.max(SIDEBAR_MIN_W, Math.min(SIDEBAR_MAX_W, w)));
      this.sidebarWidth = v;
      try { localStorage.setItem('fufumidi_sidebar_w', String(v)); } catch (e) {}
    },
    syncHash(tab = '', singTab = '') {
      if (typeof location === 'undefined') return;
      const target = '#/' + this.view + ((tab === 'lyrics' || tab === 'arrange') ? '?tab=edit&panel=' + tab : tab ? '?tab=' + encodeURIComponent(tab) : '')
        + (singTab ? '&singTab=' + encodeURIComponent(singTab) : '');
      if (location.hash !== target) {
        try { location.hash = target; } catch (e) {}
      }
    },
    startTickLoop() {
      if (_raf) return;
      detachLibrarySession = bindLibraryMediaSession({
        app:this,watch,bridge,source:()=>audioSongId,media:libraryAudioElement,
      });
      let last = 0;
      const tick = () => {
        // 播放进度以 ~30fps 节流写入响应式状态：原来 60fps 逐帧写 reactive 会让所有依赖
        // 组件（播放栏时间/进度条等）每帧重算，是播放时主线程持续占用、切界面卡顿的
        // 主因之一。30fps 对进度显示无视觉差别，响应式开销减半。逐帧平滑动画的视图
        // （可视化/歌词/卷帘）各自有独立绘制循环直接读 player，不受影响。
        const now = performance.now();
        if (this.playing && !document.hidden && now - last >= 33) {
          last = now;
          if (this.isAudio) {
            syncAudioClock(this);
          } else {
            const { player } = ensureAudio();
            const s = this.currentSong?.song;
            if (player && s) {
              this.curSec = player.currentSec();
              this.progress = s.totalTicks ? player.currentTick() / s.totalTicks : 0;
            }
          }
        }
        _raf = requestAnimationFrame(tick);
      };
      _raf = requestAnimationFrame(tick);
    },
    stopTickLoop() {
      detachLibrarySession?.();detachLibrarySession=undefined;
      if (_raf) { cancelAnimationFrame(_raf); _raf = null; }
    },
  },
});
