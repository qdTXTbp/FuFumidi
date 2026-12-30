// ============================================================
// 云同步核心（渲染层）：账号 + 歌单/曲目双向同步
//
// 设计要点（跨端对齐）：
// - 稳定标识统一用「文件名（含扩展名）」，与手机端曲库一致；
//   电脑端本地仍用自己的随机 id，两者通过文件名映射。
// - 曲目字节：电脑端 SQLite 里存的是 bytes(number[])，传输用 base64。
// - 删除：本地删除后下次同步上报墓碑(deleted)，从而传播到其他设备。
// - 冲突：登录时本机与云端都有存档 -> 交给界面选择保留哪一侧。
// ============================================================

import { t } from './i18n.js';
import { AUDIO_STATE, SPLIT_SNAPSHOT, audioKey, localAudioIds, midiForSync, syncPlaylist, syncFingerprint, midiSyncBytes, midiSyncKey, midiSyncRecord } from './media-library/split.js';

// 主用自定义域名（国内可直连），失败自动回退 workers.dev 兜底
const BASES = [
  'https://fusync.de5.net',
  'https://fufumidi-cloud-sync.fumivoice.workers.dev',
];
let activeBase: string = BASES[0] || '';

const ACC_KEY = 'cloud_account';
const DEV_KEY = 'cloud_device_id';
const LINKED_KEY = 'cloud_linked_users';
const KNOWN_SONGS_KEY = 'cloud_known_songs';
const KNOWN_PLAYLISTS_KEY = 'cloud_known_playlists';
const PL_STATE_KEY = 'cloud_playlist_state';

// 每批搬运的曲目数：与后端 MAX_BATCH 保持一致，避免单个请求/响应过大
const BATCH = 6;
// 单次请求超时：没有超时时，请求一旦挂起就会永远停在「同步中」，用户无法判断是慢还是卡死
const REQ_TIMEOUT_MS = 60000;

/* ---------------- 同步进度（供界面显示） ---------------- */
export interface SyncProgress {
  /** prepare=读本地/比对，upload=上传字节，download=下载字节，playlist=写歌单，done=完成 */
  phase: 'prepare' | 'upload' | 'download' | 'playlist' | 'done';
  text: string;
  done?: number;
  total?: number;
}
let _onProgress: ((p: SyncProgress) => void) | null = null;
/** 注册进度回调（同步结束后传 null 注销） */
export function setSyncProgressHandler(fn: ((p: SyncProgress) => void) | null) { _onProgress = fn; }
function report(phase: SyncProgress['phase'], text: string, done?: number, total?: number) {
  try { _onProgress?.({ phase, text, done, total }); } catch (e) {}
}

function br(): any { return (window as any).fuBridge; }

function cryptoId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/* ---------------- base64 <-> 字节 ---------------- */
function bytesToB64(arr: Uint8Array): string {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < arr.length; i += chunk) {
    s += String.fromCharCode(...arr.subarray(i, i + chunk));
  }
  return btoa(s);
}
function b64ToBytes(b64: string): Uint8Array {
  if (!b64 || typeof b64 !== 'string') throw new Error(t('曲库读取失败'));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* ---------------- HTTP（主域名 + 回退） ---------------- */
function hostOf(base: string): string {
  return base.replace(/^https?:\/\//, '');
}
/** 取响应片段用于报错：折叠空白并截断，避免把整页 HTML 塞进提示 */
function snippet(text: string): string {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return t('空响应');
  return s.length > 120 ? s.slice(0, 120) + '…' : s;
}

async function httpJson(path: string, opts: { method?: string; token?: string; body?: any; verify?: () => void } = {}): Promise<any> {
  const { method = 'GET', token, body } = opts;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const candidates = [activeBase, ...BASES.filter((b) => b !== activeBase)];
  const failures: string[] = [];
  for (const base of candidates) {
    opts.verify?.();
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), REQ_TIMEOUT_MS);
      let res: Response;
      try {
        res = await fetch(base + path, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: ctrl.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      const text = await res.text();
      let data: any = null;
      try { data = JSON.parse(text); } catch (e) { data = null; }

      if (!data) {
        // 非 JSON：多为网关错误页 / WAF 挑战页 / 运营商劫持页（状态码可能是 200），
        // 也可能来自 Worker 超限（Error 1102）。这类失败源于链路而非业务，
        // 换备用域名重试往往能通；把所有尝试理由汇总报出，便于定位真正原因。
        failures.push(`${hostOf(base)}${t('（')}HTTP ${res.status}${t(' 非 JSON 响应：')}${snippet(text)}${t('）')}`);
        continue;
      }
      if (data.ok === false) {
        // 服务端明确给出的业务错误（未登录、密码错误、人机验证失败…）：换域名结果一样，直接抛出
        const err: any = new Error(data.error || `HTTP ${res.status}`);
        err.business = true;
        throw err;
      }
      if (!res.ok) {
        failures.push(`${hostOf(base)}${t('（')}HTTP ${res.status}${t('：')}${snippet(text)}${t('）')}`);
        continue;
      }
      activeBase = base;
      return data;
    } catch (e: any) {
      if (e && e.business) throw e;
      failures.push(`${hostOf(base)}${t('（')}${(e && e.message) || t('连接失败')}${t('）')}`);
    }
  }
  throw new Error(t('无法连接云服务，已尝试：') + failures.join(t('；')));
}

/* ---------------- 本地数据读取 ---------------- */
interface LocalSong {
  id: string; name: string; size?: number; time?: number; dur?: number; fp?: string; bytes?: Uint8Array; kind?: string; path?: string; invalidBytes?: boolean;
}

// Load the local-only ownership journal before the first catalogue exchange.
// Startup can race the audio store's restoration from SQLite. Check those
// backups only when the primary key is absent. Never send or write them.
type AudioBoundary = { ids: Set<string>; privateLists: string[] };
async function audioBoundary() {
  const b = br();
  const backup = async (key:string) => {
    if (localStorage.getItem(key) != null || typeof b?.dbKvGet !== 'function') return null;
    return b.dbKvGet(key);
  };
  const [fallback,journal] = await Promise.all([backup(AUDIO_STATE),backup(SPLIT_SNAPSHOT)]);
  function decoded(value: any) {
    if (value == null) return null;
    const row=typeof value==='string'?JSON.parse(value):value;
    const object=(v:any)=>v && typeof v==='object' && !Array.isArray(v);
    const arrays=['ids','playlists','queueIds','libraryOrder','favorites','links','transcriptions','privateLists'];
    // Old versions may omit newer keys. Never treat a corrupted string as
    // a list of single-character IDs or a missing ownership journal.
    if (!object(row) || row.version!=null && row.version!==1 ||
        arrays.some(k=>row[k]!=null && !Array.isArray(row[k])) ||
        ['stats','queueCursor'].some(k=>row[k]!=null && !object(row[k])) ||
        row.playlists?.some((p:any)=>!object(p) || p.songIds!=null && !Array.isArray(p.songIds)))
      throw new Error(t('曲库读取失败'));
    return row;
  }
  let last: AudioBoundary | undefined;
  let prevState: string | null, prevSnapshot: string | null;
  return () => {
    const raw=localStorage.getItem(AUDIO_STATE), saved=localStorage.getItem(SPLIT_SNAPSHOT);
    if (last && raw===prevState && saved===prevSnapshot) return last;
    if (last && (prevState!=null && raw==null || prevSnapshot!=null && saved==null))
      throw new Error(t('曲库读取失败'));
    const state=decoded(raw ?? fallback), original=decoded(saved ?? journal);
    const ids=localAudioIds(state,original) as Set<string>;
    const privateLists=new Set<string>(state?.privateLists || []);
    for (const list of state?.playlists || []) if (list.id && list.id!=='default') privateLists.add(list.id);
    // A crash can leave no marker. Older clients also persisted an empty
    // privateLists array on restart. Neither should tombstone an audio list.
    for (const list of original?.playlists || []) {
      if (list.id!=='default' && list.songIds?.length &&
          list.songIds.every((id:string)=>ids.has(id)||audioKey(id))) privateLists.add(list.id);
    }
    prevState=raw;
    prevSnapshot=saved;
    last={ids,privateLists:[...privateLists]};
    return last;
  };
}

function referencesAudio(row:any,protectedIds:Set<string>) {
  let meta=row?.meta;
  if (typeof meta==='string' && meta) {
    try { meta=JSON.parse(meta); } catch { return true; }
  }
  return [row?.localId,meta?.localId].some(id=>audioKey(id)||protectedIds.has(id));
}

async function localSongs() {
  const candidates = await idbSongs();
  const b = br();
  const rows = typeof b?.dbSongsList === 'function' ? await b.dbSongsList() : [];
  if (!Array.isArray(rows)) throw new Error(t('曲库读取失败'));
  const boundary=await audioBoundary(), state=boundary();
  const protectedIds=new Set(state.ids);
  const hiddenNames = new Set<string>(), unverified = new Set<string>();
  const otherNames = new Map<string, string>();
  const unavailable = (row: LocalSong) => !midiForSync(row) || !midiSyncKey(cloudKeyOf(row.name));
  // Examine BOTH mirrors, even when the first has bytes. An audio marker or
  // a malformed blob vetoes that id. Absent bytes may use a valid other copy.
  function inspect(row: LocalSong, invalid: boolean) {
    if (unavailable(row)) protectedIds.add(row.id);
    else if (invalid) unverified.add(row.id);
  }
  for (const song of candidates.values()) inspect(song, !!song.invalidBytes);
  for (const row of rows) {
    if (!row?.id) continue;
    const bytes = unavailable(row) ? null : verifiedBytes(row.bytes);
    inspect(row, bytes === false);
    const cached = candidates.get(row.id);
    if (!cached) candidates.set(row.id, { ...row, bytes: bytes || undefined });
    else {
      if (row.name !== cached.name) otherNames.set(row.id, cloudKeyOf(row.name));
      if (!cached.bytes && bytes) cached.bytes = bytes;
      if (unavailable(cached) !== unavailable(row)) unverified.add(row.id);
    }
  }
  const songs: LocalSong[] = [];
  for (const row of candidates.values()) {
    if (!row.bytes && !protectedIds.has(row.id)) unverified.add(row.id);
    if (unverified.has(row.id) || protectedIds.has(row.id)) {
      protectedIds.add(row.id);
      hiddenNames.add(cloudKeyOf(row.name));
      const alias = otherNames.get(row.id);
      if (alias) hiddenNames.add(alias);
    } else songs.push(row);
  }
  // A genuine MIDI sharing only a title with an audio item still syncs.
  for (const s of songs) hiddenNames.delete(cloudKeyOf(s.name));
  return { songs, protectedIds, hiddenNames, unverified, boundary, state };
}

async function localPlaylists(state:AudioBoundary): Promise<any[]> {
  // 歌单的真实来源是渲染层 localStorage（见 stores/playlist.ts 的 persist()），
  // SQLite 只是备份来源。此前只读 SQLite，一旦它尚未回填就会上传空歌单，
  // 导致云端 playlists 长期为空、手机端看不到歌单结构。
  try {
    const raw = localStorage.getItem('fufumidi_playlists_v1');
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length) return arr.filter(p => syncPlaylist(p.id, state));
    }
  } catch (e) { throw new Error(t('曲库读取失败')); }
  const b = br();
  if (!b || typeof b.dbPlaylistsList !== 'function') return [];
  const arr = await b.dbPlaylistsList();
  return Array.isArray(arr) ? arr.filter(p => syncPlaylist(p.id,state)) : [];
}

/** 归一化字节来源：IndexedDB 里可能是 Uint8Array，也可能是 ArrayBuffer/其它 TypedArray 视图 */
function pickBytes(v: any): Uint8Array | null {
  if (!v) return null;
  // 转录、文件夹导入等走 file:readBinary（经 IPC 回来的是 ArrayBuffer），
  // 早期版本把它原样写进了 IndexedDB。只认 Uint8Array/数组的话，这些曲目会被
  // 误判成「本机找不到 MIDI 内容」——播放没问题（播放路径用 new Uint8Array(r.bytes)
  // 能正确转换），只有云同步读不出来。
  if (v instanceof Uint8Array) return v.length ? v : null;
  if (v instanceof ArrayBuffer) return v.byteLength ? new Uint8Array(v) : null;
  if (ArrayBuffer.isView(v)) {
    const t = new Uint8Array((v as ArrayBufferView).buffer, (v as ArrayBufferView).byteOffset, (v as ArrayBufferView).byteLength);
    return t.length ? t : null;
  }
  if (Array.isArray(v)) return v.length ? new Uint8Array(v) : null;
  return null;
}

// null means missing (another mirror may supply it), false means invalid
// (quarantine the entire id). Avoid cloning large, mislabeled audio arrays.
function verifiedBytes(value: any): Uint8Array | null | false {
  if (value == null || value.byteLength === 0 || value.length === 0) return null;
  if (Array.isArray(value) && value[0] !== 77 && value[0] !== 82) return false;
  const bytes = pickBytes(value);
  return bytes && midiSyncBytes(bytes) ? bytes : false;
}

function safeMirror(row: any): boolean {
  return !row || (midiForSync(row) && verifiedBytes(row.bytes) !== false);
}

/**
 * 曲库的真实来源：IndexedDB `fufumidi-db` / `songs`。
 * 导入时文件名与原始字节都写在这里，界面启动也是从这里恢复曲库
 * （见 store.js 的 restoreSongs）；SQLite 只是备份副本，可能长期为空。
 * 因此「本地有哪些曲目、有没有字节」必须以它为准。
 */
function idbSongs(): Promise<Map<string, LocalSong>> {
  return new Promise((resolve,reject) => {
    const out = new Map<string, LocalSong>();
    let req: IDBOpenDBRequest;
    if (typeof indexedDB === 'undefined') return resolve(out);
    try { req = indexedDB.open('fufumidi-db', 1); } catch (e) { return reject(e); }
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('songs')) d.createObjectStore('songs', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const db = req.result;
      try {
        // Stream old records one at a time, keeping at most the metadata for audio.
        const rq = db.transaction('songs','readonly').objectStore('songs').openCursor();
        rq.onsuccess = () => {
          const cursor = rq.result;
          if (!cursor) { db.close(); resolve(out); return; }
          const r = cursor.value;
          const eligible = midiForSync(r);
          const bytes = eligible ? verifiedBytes(r.bytes) : null;
          if (r?.id) out.set(String(r.id), {
            id:String(r.id), name:String(r.name || ''), kind:r.kind, path:r.path,
            size:Number(r.size) || 0, time:Number(r.time) || 0,
            dur:Number(r.dur) || 0, fp:r.fp || '',
            // The projection intentionally omits nested audio metadata. Keep
            // its veto so a stale SQLite MIDI blob cannot reclaim this ID.
            bytes:bytes || undefined, invalidBytes:!eligible || bytes === false,
          });
          cursor.continue();
        };
        rq.onerror = () => { db.close(); reject(new Error(t('曲库读取失败'))); };
      } catch (e) { db.close(); reject(e); }
    };
    req.onerror = req.onblocked = () => reject(new Error(t('曲库读取失败')));
  });
}

// Queue puts and tombstones in a single transaction. An abort must never
// look like a successful pull or leave the other mirror ahead of this one.
function idbCommit(rows: LocalSong[], removed: string[], verify:()=>void): Promise<void> {
  if ((!rows.length && !removed.length) || typeof indexedDB === 'undefined') return Promise.resolve();
  return new Promise((resolve,reject) => {
    const req = indexedDB.open('fufumidi-db', 1);
    let blocked = false;
    function fail() { blocked = true; reject(new Error(t('曲库读取失败'))); }
    req.onerror = req.onblocked = fail;
    req.onsuccess = () => {
      const db = req.result;
      if (blocked) { db.close(); return; }
      let tx: IDBTransaction | undefined;
      try {
        verify();
        tx = db.transaction('songs', 'readwrite');
        const store = tx.objectStore('songs');
        tx.oncomplete = () => resolve();
        tx.onabort = fail;
        // Test the live value inside the write transaction as another window
        // could have moved this id to the audio library during IPC.
        const transaction = tx;
        function apply(id: string, row?: LocalSong) {
          const read = store.get(id);
          read.onsuccess = () => {
            try { verify(); } catch { transaction.abort(); return; }
            if (!safeMirror(read.result)) { transaction.abort(); return; }
            if (row) store.put(row);
            else store.delete(id);
          };
        }
        for (const id of removed) apply(id);
        for (const row of rows) apply(row.id,row);
      } catch {
        try { tx?.abort(); } catch {}
        fail();
      } finally { db.close(); }
    };
  });
}

async function commitLocal(rows: LocalSong[], removed: string[], lists: any[], dropped: string[], verify:()=>void) {
  const b = br();
  const undo: (() => Promise<any>)[] = [];
  const changed = new Set([...removed,...rows.map(s => s.id)]);
  const prior = new Map<string, any>();
  if (changed.size) {
    if (b.dbSongGet) {
      for (const id of changed) prior.set(id, await b.dbSongGet(id));
    } else {
      for (const row of await b.dbSongsList()) if (changed.has(row.id)) prior.set(row.id, row);
    }
  }
  for (const old of prior.values()) if (!safeMirror(old)) throw new Error(t('曲库读取失败'));
  const previousLists = lists.length || dropped.length ? await b.dbPlaylistsList?.() : [];
  const saved = new Map<string,any>((previousLists || []).map((p:any) => [p.id,p]));
  async function write(action: () => Promise<any>, restore: () => Promise<any>) {
    verify();
    if (await action() === false) throw new Error(t('曲库读取失败'));
    undo.push(restore);
  }
  try {
    // The main process bridge currently exposes individual writes. Hold the
    // old records until IndexedDB succeeds. No filesystem mirror is written yet.
    for (const row of rows) {
      const old = prior.get(row.id);
      await write(() => b.dbSongsPut({...row,bytes:Array.from(row.bytes!)}),
        () => old ? b.dbSongsPut(old) : b.dbSongsDelete(row.id));
    }
    for (const id of removed) {
      const old = prior.get(id);
      if (old) await write(() => b.dbSongsDelete(id), () => b.dbSongsPut(old));
    }
    for (const p of lists) {
      const old = saved.get(p.id);
      await write(() => b.dbPlaylistsPut(p), () => old ? b.dbPlaylistsPut(old) : b.dbPlaylistsDelete(p.id));
    }
    for (const id of dropped) {
      const old = saved.get(id);
      if (old) await write(() => b.dbPlaylistsDelete(id), () => b.dbPlaylistsPut(old));
    }
    verify();
    await idbCommit(rows,removed,verify);
  } catch (err) {
    let failed = false;
    for (const restore of undo.reverse()) {
      try { if (await restore() === false) failed = true; } catch { failed = true; }
    }
    if (failed) throw new Error(t('同步失败') + t('：') + t('曲库读取失败'));
    throw err;
  }
  if (b.dbCloudSongPut) for (const row of rows) {
    try { await b.dbCloudSongPut(row.name, Array.from(row.bytes!)); } catch {}
  }
}
function kvGet(key: string): Promise<any> {
  const b = br();
  if (!b || typeof b.dbKvGet !== 'function') return Promise.resolve(null);
  return b.dbKvGet(key).catch(() => null);
}
function kvSet(key: string, value: any): Promise<any> {
  const b = br();
  if (!b || typeof b.dbKvSet !== 'function') return Promise.resolve(false);
  return b.dbKvSet(key, value).catch(() => false);
}

async function deviceId(): Promise<string> {
  let d = await kvGet(DEV_KEY);
  if (!d) { d = cryptoId() + cryptoId(); await kvSet(DEV_KEY, d); }
  return d;
}

/** 归一化云曲目标识：文件名（无扩展名时补 .mid） */
function cloudKeyOf(name: string): string {
  const n = String(name || '').trim();
  if (!n) return '';
  return /\.[a-z0-9]+$/i.test(n) ? n : `${n}.mid`;
}

/* ---------------- 账号 ---------------- */
export async function getAccount(): Promise<{ email: string; userId: string; token: string } | null> {
  return (await kvGet(ACC_KEY)) || null;
}
async function setAccount(a: any) { await kvSet(ACC_KEY, a); }

export async function cloudStatus() {
  const acc = await getAccount();
  return { ok: true, account: acc ? { email: acc.email, userId: acc.userId } : null };
}

/** 云同步曲目的落盘目录（与本地曲库分开），供界面展示 */
export async function cloudSongsDir(): Promise<string> {
  const b = br();
  if (!b || typeof b.dbCloudSongDir !== 'function') return '';
  try { return String(await b.dbCloudSongDir()) || ''; } catch (e) { return ''; }
}

export interface CloudSyncOutcome {
  ok: boolean;
  error?: string;
  conflict?: boolean;
  localN?: number;
  cloudN?: number;
  uploadedSongs?: number;
  downloadedSongs?: number;
  uploadedPlaylists?: number;
  appliedSongs?: number;
  appliedPlaylists?: number;
  /** 本地拿不到字节、因而无法备份的曲目数（需要提示用户） */
  missingBytes?: number;
  removedSongIds?: string[];
  playlists?: any[];
  changed?: boolean;
  /** 冲突对比用：本机/云端的曲目数 */
  localSongs?: number;
  cloudSongs?: number;
}

/* ---------------- 同步主流程 ---------------- */
async function syncInner(acc: any, mode: 'merge' | 'push' | 'pull'): Promise<CloudSyncOutcome> {
  const now = Date.now();

  report('prepare', t('正在读取本机曲库…'));
  const local = await localSongs();
  const { songs, hiddenNames, protectedIds, unverified } = local;
  const lists = await localPlaylists(local.state);
  const privateList = (p: any) => (p.songIds || []).some((id: string) => audioKey(id) || protectedIds.has(id));
  const heldLists = new Set(lists.filter(privateList).map(p => p.id));
  const playlists = lists.filter(p => !heldLists.has(p.id));
  report('prepare', t('本机 ') + songs.length + t(' 首，正在与云端比对…'));

  const audioState = local.state;
  const previousSongs: string[] = (await kvGet(KNOWN_SONGS_KEY)) || [];
  const knownSongs = previousSongs.filter(k => midiSyncKey(k) && !hiddenNames.has(k));
  const knownPls: string[] = ((await kvGet(KNOWN_PLAYLISTS_KEY)) || []).filter((id:string) => syncPlaylist(id,audioState) && !heldLists.has(id));
  const plState: Record<string, { hash: string; ts: number }> = (await kvGet(PL_STATE_KEY)) || {};

  // Recheck on every network retry, including the transition from metadata
  // to bytes. Ordinary playback stats can change without aborting a sync.
  let checked=audioState;
  const verify=()=>{
    const current=local.boundary();
    if(current===checked)return;
    if (songs.some(s=>current.ids.has(s.id)) || knownPls.some(id=>!syncPlaylist(id,current)) ||
        playlists.some(p=>!syncPlaylist(p.id,current) || (p.songIds||[]).some((id:string)=>current.ids.has(id))))
      throw new Error(t('曲库读取失败'));
    checked=current;
  };

  // A push tombstones *omitted* records on the server. A filtered catalogue
  // must not silently erase an earlier valid version. Probe without sending
  // any local records. Only an actual collision blocks replacement.
  if (mode === 'push' && (unverified.size || heldLists.size || previousSongs.some(k => midiSyncKey(k) && hiddenNames.has(k)))) {
    const probe = await httpJson('/sync', { method:'POST', token:acc.token, verify,
      body:{ deviceId:await deviceId(), mode:'pull', songs:[], playlists:[] } });
    if (!Array.isArray(probe.songs) || !Array.isArray(probe.playlists) ||
        probe.songs.some((r:any) => hiddenNames.has(r.id) || referencesAudio(r,protectedIds)) ||
        probe.playlists.some((p:any) => heldLists.has(p.id)))
      throw new Error(t('本机有无法核验的曲目或歌单。已停止覆盖云端，请改用合并同步。'));
  }

  // ---- 组装曲目元数据（不含字节；字节由 /songs/put 分批上传）----
  const songMeta: any[] = [];
  const localNames = new Set<string>();
  const metaByKey = new Map<string, { local: LocalSong; updatedAt: number; meta: any }>();
  for (const s of songs) {
    const key = cloudKeyOf(s.name);
    if (!s.bytes || !midiSyncKey(key)) continue;
    localNames.add(key);
    const meta = { size: s.bytes.length, dur: Number(s.dur) || 0, fp:syncFingerprint(s.fp), localId: s.id };
    const updatedAt = Number(s.time) || 0;
    songMeta.push({ id: key, name: key, meta, updatedAt, deleted: false });
    metaByKey.set(key, { local: s, updatedAt, meta });
  }
  if (mode !== 'pull') {
    for (const k of knownSongs) {
      if (!localNames.has(k)) songMeta.push({ id: k, name: k, meta: null, updatedAt: now, deleted: true });
    }
  }

  // ---- 组装歌单（本地 id -> 文件名），时间戳仅在内容变化时更新 ----
  const idToName = new Map<string, string>();
  for (const s of songs) idToName.set(s.id, cloudKeyOf(s.name));

  const plPayload: any[] = [];
  const localPlIds = new Set<string>();
  const nextPlState: Record<string, { hash: string; ts: number }> = {};
  for (const p of playlists) {
    localPlIds.add(p.id);
    const names = (p.songIds || []).map((id: string) => idToName.get(id)).filter(Boolean);
    const hash = JSON.stringify([p.name || '', names]);
    const prev = plState[p.id];
    const ts = prev && prev.hash === hash ? prev.ts : now;
    nextPlState[p.id] = { hash, ts };
    plPayload.push({ id: p.id, name: p.name || '', songIds: names, updatedAt: ts, deleted: false });
  }
  if (mode !== 'pull') {
    for (const id of knownPls) {
      if (!localPlIds.has(id)) plPayload.push({ id, name: '', songIds: [], updatedAt: now, deleted: true });
    }
  }

  // ---- 请求服务器（只搬元数据，响应因此很小）----
  const res = await httpJson('/sync', {
    method: 'POST',
    token: acc.token, verify,
    body: { deviceId: await deviceId(), mode, songs: songMeta, playlists: plPayload },
  });

  if (!Array.isArray(res.songs) || !Array.isArray(res.playlists)) throw new Error(t('曲库读取失败'));
  const denied = new Set<string>(hiddenNames);
  for (const r of res.songs) {
    if (r && (!midiSyncRecord(r) || referencesAudio(r,protectedIds))) denied.add(r.id);
  }
  // An untrusted remote tombstone must not sever the local playlist reference
  // to an unrelated MIDI which happens to have the same display name.
  for (const p of lists) {
    if ((p.songIds || []).some((id:string) => denied.has(idToName.get(id) || ''))) heldLists.add(p.id);
  }
  const cloudSongs: any[] = res.songs.filter((r:any) => r && !denied.has(r.id));
  const cloudMap = new Map<string, any>();
  for (const r of cloudSongs) if (r && r.id) cloudMap.set(String(r.id), r);

  // ---- 分批上传本地新增/有更新的字节 ----
  // 服务端额外下发的云端全量清单（含未变更项）。没有它时，未变更曲目的 hasData 无从得知，
  // 会被判定成"云端没有"从而每次同步都重传整库 —— 旧服务端不下发该字段，此时退回原判定。
  const cloudAllMap = new Map<string, any>();
  let haveCloudAll = false;
  if (Array.isArray(res.cloudMeta)) {
    haveCloudAll = true;
    for (const r of res.cloudMeta) if (r && r.id) cloudAllMap.set(String(r.id), r);
  }
  const toUpload: string[] = [];
  if (mode !== 'pull') {
    for (const [key, info] of metaByKey) {
      if (denied.has(key)) continue;
      const sv = (haveCloudAll ? cloudAllMap : cloudMap).get(key);
      // 云端没有、云端只有空壳(!hasData)、或本地更新 -> 才需要把字节送上去
      if (!sv || !sv.hasData || info.updatedAt > (Number(sv.updatedAt) || 0)) toUpload.push(key);
    }
  }
  let uploadedSongs = 0;
  if (toUpload.length) report('upload', t('准备上传 ') + toUpload.length + t(' 首…'), 0, toUpload.length);
  else if (mode !== 'pull') report('upload', t('本机曲目均无改动，无需上传'), 0, 0);
  for (let i = 0; i < toUpload.length; i += BATCH) {
    const batch = toUpload.slice(i, i + BATCH).map((key) => {
      const info = metaByKey.get(key)!;
      if (!info.local.bytes || !midiSyncBytes(info.local.bytes)) throw new Error(t('曲库读取失败'));
      return { id: key, name: key, meta: info.meta, updatedAt: info.updatedAt, data: bytesToB64(info.local.bytes) };
    });
    const r = await httpJson('/songs/put', { method: 'POST', token: acc.token, verify, body: { songs: batch } });
    uploadedSongs += Number(r.saved) || 0;
    report('upload', t('已上传 ') + Math.min(i + BATCH, toUpload.length) + '/' + toUpload.length + t(' 首…'), Math.min(i + BATCH, toUpload.length), toUpload.length);
  }

  // Validate the entire download *before* applying any tombstones. A failed
  // later batch cannot leave a partial pull or destroy a good local version.
  const keepNames = new Set<string>(), toDownload: string[] = [];
  const byName = new Map(songs.map(s => [cloudKeyOf(s.name), s]));
  const staged = new Map<string, Uint8Array>();
  for (const [key, r] of cloudMap) {
    if (r.deleted) continue;
    keepNames.add(key);
    const exist = byName.get(key);
    if (r.hasData && (!exist || (Number(r.updatedAt) || 0) > (Number(exist.time) || 0))) toDownload.push(key);
  }
  const invalidMidi = () => new Error(t('云端 MIDI 校验失败，已保留本机曲目和歌单。'));
  if (toDownload.length) report('download', t('准备下载 ') + toDownload.length + t(' 首…'), 0, toDownload.length);
  for (let i = 0; i < toDownload.length; i += BATCH) {
    const ids = toDownload.slice(i, i + BATCH);
    const r = await httpJson('/songs/get', { method: 'POST', token: acc.token, verify, body: { ids } });
    for (const item of (r.songs || [])) {
      const key = item?.id;
      if (!ids.includes(key)) continue;
      if (staged.has(key) || !midiSyncRecord(item) || referencesAudio(item,protectedIds)) throw invalidMidi();
      let bytes: Uint8Array;
      try { bytes = b64ToBytes(item.data); } catch { throw invalidMidi(); }
      if (!midiSyncBytes(bytes)) throw invalidMidi();
      staged.set(key, bytes);
      report('download', t('已下载 ') + staged.size + '/' + toDownload.length + t(' 首…'), staged.size, toDownload.length);
    }
    if (ids.some(key => !staged.has(key))) throw new Error(t('曲库读取失败'));
  }
  // Re-read both mirrors after network I/O. Do not overwrite simultaneous
  // imports, moves or changes to audio membership using an old name match.
  const latest = await localSongs();
  const current = new Map(latest.songs.map(s => [cloudKeyOf(s.name), s]));
  const removedSongIds: string[] = [], idbRows: LocalSong[] = [];
  for (const [key, old] of byName) {
    if (denied.has(key)) continue;
    const remove = cloudMap.get(key)?.deleted || (mode === 'pull' && !keepNames.has(key));
    if (!remove && !staged.has(key)) continue;
    const value = current.get(key);
    if (!value || old.id !== value.id || old.time !== value.time || old.fp !== value.fp ||
        old.bytes!.length !== value.bytes!.length || old.bytes!.some((b,i) => value.bytes![i] !== b))
      throw new Error(t('曲库读取失败'));
    if (remove) {
      removedSongIds.push(old.id);
      current.delete(key);
    }
  }
  for (const [key, bytes] of staged) {
    const sv = cloudMap.get(key), exist = current.get(key);
    if (latest.hiddenNames.has(key) || referencesAudio(sv,latest.protectedIds) || (exist && !byName.has(key)))
      throw new Error(t('曲库读取失败'));
    const row: LocalSong = {
      id: exist?.id || cryptoId(), name:key, size:bytes.length, bytes, kind:'midi',
      time:Number(sv.updatedAt) || now, dur:Number(sv.meta?.dur) || exist?.dur || 0,
      fp:syncFingerprint(sv.meta?.fp) || exist?.fp || '',
    };
    idbRows.push(row);
    current.set(key,row);
  }
  const downloadedSongs = idbRows.length;
  report('playlist', t('正在写入歌单…'));
  const finalPls: any[] = [], writeLists: any[] = [], dropLists: string[] = [];
  const keepPlIds = new Set<string>();
  const localPlsNow = await localPlaylists(latest.state);
  if (JSON.stringify(lists) !== JSON.stringify(localPlsNow)) throw new Error(t('曲库读取失败'));
  const latestAudio = latest.state;
  for (const r of res.playlists) {
    const id = r?.id;
    if (r?.deleted || !syncPlaylist(id, latestAudio) || heldLists.has(id)) continue;
    const names = (r.songIds || []).filter((key: string) => current.has(key) && !denied.has(key));
    const pl = { id, name: r.name || '', songIds:names.map((n:string) => current.get(n)!.id) };
    keepPlIds.add(id);
    writeLists.push(pl);
    finalPls.push(pl);
    if (!nextPlState[id]) nextPlState[id] = { hash: JSON.stringify([pl.name, names]), ts: Number(r.updatedAt) || now };
  }
  for (const p of localPlsNow) {
    if (keepPlIds.has(p.id)) continue;
    if (mode === 'pull' && p.id !== 'default' && !heldLists.has(p.id)) dropLists.push(p.id);
    else finalPls.push(p);
  }
  let checkedWrites=latestAudio;
  function verifyWrites() {
    verify();
    const next=latest.boundary();
    if(checkedWrites===next)return;
    if (dropLists.some(id=>!syncPlaylist(id,next)) || writeLists.some(p=>!syncPlaylist(p.id,next)) ||
        idbRows.some(row=>next.ids.has(row.id)||referencesAudio(cloudMap.get(row.name),next.ids)))
      throw new Error(t('曲库读取失败'));
    checkedWrites=next;
  }
  await commitLocal(idbRows,removedSongIds,writeLists,dropLists,verifyWrites);
  // ---- 记录本次已知集合（供下次生成墓碑）----
  const knownSongsNext = Array.from(new Set([...(mode === 'pull' ? [] : knownSongs), ...localNames, ...keepNames]));
  const knownPlsNext = Array.from(new Set([...(mode === 'pull' ? [] : knownPls), ...localPlIds, ...keepPlIds]));
  await kvSet(KNOWN_SONGS_KEY, knownSongsNext);
  await kvSet(KNOWN_PLAYLISTS_KEY, knownPlsNext);
  await kvSet(PL_STATE_KEY, nextPlState);

  report('done', t('同步完成'));
  return {
    ok: true,
    uploadedSongs,
    downloadedSongs,
    uploadedPlaylists: plPayload.filter((x) => !x.deleted).length,
    appliedSongs: downloadedSongs,
    appliedPlaylists: finalPls.length,
    missingBytes: unverified.size,
    removedSongIds,
    playlists: finalPls,
    changed: uploadedSongs > 0 || downloadedSongs > 0 || (res.playlists || []).length > 0 || removedSongIds.length > 0 || mode !== 'merge',
  };
}

/** 本设备已关联（同步过）的账号集合：同一账号再次登录不再误报冲突 */
async function linkedUsers(): Promise<string[]> {
  const arr = (await kvGet(LINKED_KEY)) || [];
  return Array.isArray(arr) ? arr : [];
}
async function markLinked(userId: string) {
  if (!userId) return;
  const list = await linkedUsers();
  if (!list.includes(userId)) await kvSet(LINKED_KEY, [...list, userId]);
}

/** 本机存档规模（用于冲突对比展示）。
 *  电脑端总会存在一个空的「默认歌单」，它不算"有存档"，
 *  否则全新设备登录会被误判为"两边都有存档"而多弹一次冲突。 */
async function localCounts() {
  const { songs, protectedIds, state } = await localSongs();
  const pls = (await localPlaylists(state)).filter(
    (p) => !(p.songIds || []).some((id:string) => protectedIds.has(id) || audioKey(id))
      && (p.id !== 'default' || (p.songIds || []).length > 0),
  );
  return { localSongs: songs.length, localPlaylists: pls.length };
}

/** 登录后对齐本机与云端：冲突则交界面选择，否则自动建档/合并 */
async function reconcile(acc: any, counts: any): Promise<CloudSyncOutcome> {
  const { localSongs: ls, localPlaylists: lp } = await localCounts();
  const cloudSongs = Number(counts && counts.cloudSongs) || 0;
  const cloudPls = Number(counts && counts.cloudPlaylists) || 0;
  // 有曲目或有歌单都算"有存档"（只有曲目没有歌单也要能建档）
  const hasLocal = ls > 0 || lp > 0;
  const hasCloud = cloudSongs > 0 || cloudPls > 0;

  // 已关联过的账号：正常同步，不打扰
  if ((await linkedUsers()).includes(acc.userId)) {
    const mode = (!hasCloud && hasLocal) ? 'push' : 'merge';
    return await syncInner(acc, mode as any);
  }

  // 首次在本设备登录该账号：两边都有存档 -> 交给用户选择
  if (hasLocal && hasCloud) {
    return { ok: true, conflict: true, localN: lp, cloudN: cloudPls, localSongs: ls, cloudSongs };
  }

  let out: CloudSyncOutcome = { ok: true, localSongs: ls, cloudSongs };
  if (!hasCloud && hasLocal) out = await syncInner(acc, 'push');
  else if (hasCloud && !hasLocal) out = await syncInner(acc, 'pull');
  await markLinked(acc.userId);
  return out;
}

async function doAuth(path: string, email: string, password: string, turnstile?: string | null): Promise<CloudSyncOutcome> {
  try {
    const res = await httpJson(path, {
      method: 'POST',
      body: { email, password, turnstile: turnstile || null, deviceId: await deviceId() },
    });
    if (!res.token) return { ok: false, error: t('服务器未发放会话') };
    const acc = { email: res.email || email, userId: res.userId, token: res.token };
    await setAccount(acc);
    const out = await reconcile(acc, res);
    return { ...out, ok: out.ok !== false };
  } catch (e: any) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

export function cloudLogin(email: string, password: string, turnstile?: string | null) {
  return doAuth('/auth/login', email, password, turnstile);
}
export function cloudRegister(email: string, password: string, turnstile?: string | null) {
  return doAuth('/auth/register', email, password, turnstile);
}

export async function cloudLogout(): Promise<CloudSyncOutcome> {
  const acc = await getAccount();
  if (acc && acc.token) { try { await httpJson('/auth/logout', { method: 'POST', token: acc.token }); } catch (e) {} }
  await setAccount(null);
  // 保留"已关联账号"记录：退出后再登同一账号不应再次要求选择存档
  return { ok: true };
}

export interface CloudCounts {
  ok: boolean;
  error?: string;
  localSongs: number;
  localPlaylists: number;
  cloudSongs: number;
  cloudPlaylists: number;
}

/** 手动同步前的存档对话：取回本机与云端规模，供用户选择以哪一侧为准。 */
export async function cloudFetchCounts(): Promise<CloudCounts> {
  const local = await localCounts();
  const acc = await getAccount();
  if (!acc || !acc.token) return { ok: false, error: t('未登录'), ...local, cloudSongs: 0, cloudPlaylists: 0 };
  try {
    const res = await httpJson('/counts', { token: acc.token });
    return {
      ok: true, ...local,
      cloudSongs: Number(res.cloudSongs) || 0,
      cloudPlaylists: Number(res.cloudPlaylists) || 0,
    };
  } catch (e: any) {
    return { ok: false, error: e && e.message ? e.message : String(e), ...local, cloudSongs: 0, cloudPlaylists: 0 };
  }
}

export async function cloudSync(mode: 'merge' | 'push' | 'pull' = 'merge'): Promise<CloudSyncOutcome> {
  const acc = await getAccount();
  if (!acc || !acc.token) return { ok: false, error: t('未登录') };
  try { return await syncInner(acc, mode); }
  catch (e: any) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
}

/** 冲突解决：local=保留本机覆盖云端；cloud=保留云端覆盖本机 */
export async function cloudResolveConflict(choose: 'local' | 'cloud'): Promise<CloudSyncOutcome> {
  const acc = await getAccount();
  if (!acc || !acc.token) return { ok: false, error: t('未登录') };
  try {
    const out = await syncInner(acc, choose === 'cloud' ? 'pull' : 'push');
    await markLinked(acc.userId);
    return out;
  } catch (e: any) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
}
