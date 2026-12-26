<!--
  声库面板 —— 从原「声库」独立页（ViewBanks.vue）并入「调教」页。

  并入原因：声库（做/装/管）与编辑器（选歌手、画音符、渲染）是同一条工作流的两半，
  分成两个顶栏入口会让用户在两个页面之间来回跳。现在它们同页、以页签切换。

  ★ 不透明底：本面板与 .sing 容器都用 --canvas / --surface 实心色。
    动态壁纸开启时 .app-main 是透明的（styles.css 的 .app-shell.wallpaper-on），
    如果这里也用 glass/半透明，密集文字会压在壁纸上看不清 —— 这正是改版前的实测问题。
-->
<script setup lang="ts">
import { bankPathKey } from '../../core/voicebank_links.js';
import { themeColor } from '../../core/palette.js';
import { computed, nextTick, onActivated, onMounted, ref } from 'vue';
import Icon from '../Icon.vue';
import { t } from '../../core/i18n.js';
import { useDiffsingerStore } from '../../stores/diffsinger';
import { useSingerStore } from '../../stores/singer';
import {
  parseOto, formatOto, decodeOtoFile, encodeOtoFile, diffOto, b64ToBytes, bytesToB64, detectEol,
} from '../../core/oto.js';

const ds = useDiffsingerStore();
const singerStore = useSingerStore();

onActivated(() => { void singerStore.loadBanks(); });
onMounted(() => {
  void singerStore.loadBanks();
  void ds.loadVocoders();      // 通用声码器候选（下拉用）
  void ds.loadSpeakers();      // 多说话人声库的说话人（下拉用）
  /* 验收桥（与其它页同一套开关）：别名表的读/改/存/试听在 CDP 里要能直接驱动 */
  if (localStorage.getItem('fufumidi_debug') === '1') {
    (window as any).__vbPanelDebug = {
      oto, otoQuery, otoShown, audition, auditionPitch,
      openOto, saveOto, restoreOto, closeOto, addOtoRow, removeOtoRow, markDirty,
      auditionAlias, auditionBatch, stopAudition, playBytes,
      // M8 音域热力图
      range, rangeQuery, rangeRows, rangeCols, rangeHover, RANGE_SPAN, CELL_W, CELL_H, GUTTER, RULER,
      openRange, closeRange, drawRange, rangeCell, noteName, onRangeMove, onRangeClick,
      parseOto, formatOto, decodeOtoFile, encodeOtoFile, diffOto, b64ToBytes, bytesToB64,
    };
  }
});

const busy = ref(false);
const msg = ref('');
/* 注：UTAU 声库制作已是调教页的独立页签（编辑器 / 声库 / 声库制作），
   面板里不再重复一块「制作」区域 —— 用户明确要求去掉。 */

/* ---- 声库体检（P2-16）：装库时就把「能不能用」算清楚，别等渲染失败 ---- */
type ProbeCheck = { id: string; level: 'ok' | 'warn' | 'error'; text: string; fix?: string };
const probe = ref<{ dir: string; name: string; busy: boolean; error: string; checks: ProbeCheck[]; stats: any } | null>(null);

/** 拿当前工程里正在用的歌词一起查覆盖（有轨在用这个库时才传） */
function lyricsFor(dir: string): string[] {
  const out: string[] = [];
  for (const tk of singerStore.tracks || []) {
    if (tk.kind !== 'voice' || bankPathKey(tk.singer) !== bankPathKey(dir)) continue;
    for (const n of tk.notes || []) if (n.lyric) out.push(String(n.lyric));
  }
  return out;
}

async function runProbe(b: any) {
  const bridge = (window as any).fuBridge;
  if (!bridge || typeof bridge.probeVoicebank !== 'function') {
    msg.value = t('当前环境不支持声库体检（请使用桌面版）');
    return;
  }
  probe.value = { dir: b.dir, name: b.name, busy: true, error: '', checks: [], stats: null };
  try {
    const r = await bridge.probeVoicebank({ voicebank: b.dir, engine: b.engine, vocoder: ds.vocoderPick,
      lyrics: b.engine === 'utau' ? lyricsFor(b.dir) : [] });
    if (!r || !r.ok) {
      if (probe.value) { probe.value.busy = false; probe.value.error = (r && r.error) || t('体检失败'); }
      return;
    }
    if (probe.value) {
      probe.value.busy = false;
      probe.value.checks = r.checks || [];
      probe.value.stats = r.stats || null;
    }
  } catch (e: any) {
    if (probe.value) { probe.value.busy = false; probe.value.error = String((e && e.message) || e); }
  }
}

/** 声库列表只有**一个**来源（singer store 的 `banks`），不按引擎分区。 */
const filter = ref<'all' | 'utau' | 'diffsinger'>('all');
const allBanks = computed(() => singerStore.banks);
const shown = computed(() =>
  filter.value === 'all' ? allBanks.value : allBanks.value.filter(b => b.engine === filter.value));
/** 某个目录被哪些轨道用着（避免误删正在用的声库） */
const usedIn = (dir: string) => singerStore.bankInUse(dir);

async function refresh() { await singerStore.loadBanks(); }

async function run(fn: () => Promise<any>) {
  busy.value = true;
  msg.value = '';
  try { msg.value = (await fn()) || ''; }
  catch (e) { msg.value = String((e && (e as any).message) || e); }
  finally { busy.value = false; }
}

/* ============================================================
   M8f 声库管理 2.0：别名表可编辑 + 试听
   ------------------------------------------------------------
   §0.2⑤ 列的两条："声库不能试听、别名表不可编辑"。
   读/判码/解析/写回全在渲染进程做（core/oto.js + core/shift_jis.js），
   主进程只负责把字节读出来 / 写回去并备份 —— 于是"编辑一个别名"不会把整库的编码换掉。
   ============================================================ */

type OtoState = {
  dir: string; name: string; busy: boolean; error: string;
  encoding: 'utf8' | 'sjis'; eol: '\r\n' | '\n'; entries: any[]; passthrough: string[]; loose: string[];
  original: any; dirty: boolean; stat: { changed: number; added: number; removed: number } | null;
};
const oto = ref<OtoState | null>(null);
const otoQuery = ref('');
const auditionPitch = ref(60);
const audition = ref<{ alias: string; busy: boolean; info: string } | null>(null);
const batchOn = ref(false);
let batchStop = false;
let audioEl: HTMLAudioElement | null = null;
let audioUrl = '';

const otoShown = computed(() => {
  const list = (oto.value && oto.value.entries) || [];
  const q = otoQuery.value.trim().toLowerCase();
  if (!q) return list;
  return list.filter((e: any) =>
    String(e.alias).toLowerCase().includes(q) || String(e.file).toLowerCase().includes(q));
});

function stopAudio() {
  if (audioEl) { try { audioEl.pause(); } catch (e) { /* 已结束 */ } }
  if (audioUrl) { try { URL.revokeObjectURL(audioUrl); } catch (e) { /* 已释放 */ } }
  audioUrl = '';
}

function playBytes(bytes: Uint8Array): Promise<void> {
  stopAudio();
  return new Promise((resolve) => {
    audioUrl = URL.createObjectURL(new Blob([bytes as any], { type: 'audio/wav' }));
    const a = new Audio(audioUrl);
    audioEl = a;
    a.onended = () => resolve();
    a.onerror = () => resolve();
    a.play().catch(() => resolve());
  });
}

async function openOto(b: any) {
  const bridge = (window as any).fuBridge;
  if (!bridge || typeof bridge.utauReadOto !== 'function') {
    msg.value = t('当前环境不支持读取 oto.ini（请使用桌面版）');
    return;
  }
  stopAudio();
  oto.value = {
    dir: b.dir, name: b.name, busy: true, error: '', encoding: 'sjis', eol: '\n',
    entries: [], passthrough: [], loose: [], original: null, dirty: false, stat: null,
  };
  try {
    const r = await bridge.utauReadOto({ voicebank: b.dir });
    if (!r || !r.ok) {
      if (oto.value) { oto.value.busy = false; oto.value.error = (r && r.error) || t('读取失败'); }
      return;
    }
    const dec = decodeOtoFile(b64ToBytes(r.base64 || ''));
    const parsed = parseOto(dec.text);
    if (oto.value) {
      oto.value.busy = false;
      oto.value.encoding = dec.encoding;
      oto.value.eol = detectEol(dec.text);      // 写回时按原样：只改数字，不把整个文件的换行符换掉
      oto.value.entries = parsed.entries;
      oto.value.passthrough = parsed.passthrough;
      oto.value.loose = parsed.loose;
      oto.value.original = parseOto(dec.text);
    }
  } catch (e: any) {
    if (oto.value) { oto.value.busy = false; oto.value.error = String((e && e.message) || e); }
  }
}

function markDirty() {
  const cur = oto.value;
  if (!cur) return;
  cur.dirty = true;
  cur.stat = diffOto(cur.original, { entries: cur.entries });
}

function restoreOto() {
  const cur = oto.value;
  if (!cur || !cur.original) return;
  cur.entries = JSON.parse(JSON.stringify(cur.original.entries || []));
  cur.dirty = false;
  cur.stat = null;
  cur.error = '';
}

function addOtoRow() {
  const cur = oto.value;
  if (!cur) return;
  cur.entries.unshift({ file: '', alias: '', offset: 0, consonant: 0, blank: 0, preutterance: 0, overlap: 0, extra: [] });
  markDirty();
}

function removeOtoRow(e: any) {
  const cur = oto.value;
  if (!cur) return;
  const i = cur.entries.indexOf(e);
  if (i >= 0) cur.entries.splice(i, 1);
  markDirty();
}

async function saveOto() {
  const cur = oto.value;
  if (!cur) return;
  const bridge = (window as any).fuBridge;
  if (!bridge || typeof bridge.utauSaveOto !== 'function') {
    msg.value = t('当前环境不支持写回 oto.ini（请使用桌面版）');
    return;
  }
  const text = formatOto({ entries: cur.entries, passthrough: cur.passthrough, loose: cur.loose }, cur.eol);
  const bytes = encodeOtoFile(text, cur.encoding);
  cur.busy = true;
  cur.error = '';
  try {
    const r = await bridge.utauSaveOto({ voicebank: cur.dir, base64: bytesToB64(bytes) });
    if (!r || !r.ok) { cur.error = (r && r.error) || t('保存失败'); return; }
    cur.dirty = false;
    cur.stat = null;
    msg.value = t('已保存 oto.ini（原文件已备份为 oto.ini.bak）');
    await singerStore.loadBanks();
  } catch (e: any) {
    cur.error = String((e && e.message) || e);
  } finally {
    cur.busy = false;
  }
}

function closeOto() {
  batchStop = true;
  batchOn.value = false;
  stopAudio();
  oto.value = null;
}

/** 试听一个别名：走真实引擎渲染一个长音（改完 oto 再听，差别是听得出来的） */
async function auditionAlias(alias: string, pitchOverride?: number) {
  const cur = oto.value || (range.value ? { dir: range.value.dir } : null);
  const bridge = (window as any).fuBridge;
  if (!cur || !bridge || typeof bridge.utauRenderTrack !== 'function') return;
  const pitch = Number.isFinite(pitchOverride as number) ? (pitchOverride as number) : auditionPitch.value;
  audition.value = { alias, busy: true, info: '' };
  try {
    const r = await bridge.utauRenderTrack({
      voicebank: cur.dir,
      notes: [{ startBeat: 0, durBeat: 2, pitch, lyric: alias }],
      sampleNote: 'C4',
      bpm: 120,
    });
    if (!r || !r.ok) {
      audition.value = { alias, busy: false, info: (r && r.error) || t('试听失败') };
      return;
    }
    const bytes = r.bytes instanceof Uint8Array ? r.bytes : new Uint8Array(r.bytes || []);
    audition.value = {
      alias, busy: false,
      info: t('已渲染 ') + bytes.length + t(' 字节 · ') + Math.round(r.duration_ms || 0) + ' ms',
    };
    await playBytes(bytes);
  } catch (e: any) {
    audition.value = { alias, busy: false, info: String((e && e.message) || e) };
  }
}

/** 连播前 N 个（按当前筛选），装库后快速过一遍听感 */
async function auditionBatch(n = 8) {
  const list = otoShown.value.slice(0, n);
  if (!list.length) return;
  batchStop = false;
  batchOn.value = true;
  try {
    for (const e of list) {
      if (batchStop) break;
      await auditionAlias(e.alias);
    }
  } finally {
    batchOn.value = false;
  }
}

function stopAudition() {
  batchStop = true;
  batchOn.value = false;
  stopAudio();
}

/* ============================================================
   M8 音域热力图（§0.2⑤ 第三条）
   ------------------------------------------------------------
   每个别名的"录制音高"来自引擎：优先读 `.frq`（resampler 自己用的基频轨迹，最权威），
   没有 .frq 的采样再现场分析。横轴是音高（C4 = 中央 C），一格 = 一个半音；
   颜色越深表示离该别名的录制音高越近（±12 半音内算可用，这是拼接引擎的常规变调余量）。
   点格子 = 用那个音高试听那个别名 —— 于是"这个库唱得到 E5 吗"可以直接听。
   ============================================================ */
const RANGE_SPAN = 14;          // 横轴：录制音高中位数 ±14 半音
const CELL_W = 18, CELL_H = 16, GUTTER = 150, RULER = 18;
const range = ref<{
  dir: string; name: string; busy: boolean; error: string; items: any[];
  medianNote: number | null; ms: number; hintHz: number | null;
} | null>(null);
const rangeQuery = ref('');
const rangeCanvas = ref<HTMLCanvasElement | null>(null);
const rangeHover = ref<{ alias: string; pitch: number; note: number | null; f0: number; delta: number; lit: boolean } | null>(null);
let rangeBase: HTMLCanvasElement | null = null;   // 底图缓存：鼠标移动只重贴一次 + 画高亮框

const rangeRows = computed(() => {
  const list = (range.value && range.value.items) || [];
  const q = rangeQuery.value.trim().toLowerCase();
  const hit = q ? list.filter((x: any) => String(x.alias).toLowerCase().includes(q)) : list.slice();
  return hit.sort((a: any, b: any) => {
    const na = a.note == null ? -1 : a.note, nb = b.note == null ? -1 : b.note;
    if (na !== nb) return na - nb;
    return String(a.alias).localeCompare(String(b.alias));
  });
});
/* 横轴范围：取音高的 2%~98% 分位再各留 ±RANGE_SPAN 半音。
   ★ 用分位数而不是"中位数 ±14"：个别离谱的别名（实测有两个落在 68/75）会把整条轴拉长，
     而中位数±14 又会让这些行连自己的中心格子都看不见。分位数两头都照顾到了。 */
const rangeCols = computed(() => {
  const list = rangeRows.value;
  const notes = list.map((x: any) => x.note).filter((n: any) => n != null).map(Number).sort((a: number, b: number) => a - b);
  if (!notes.length) return [] as number[];
  const pick = (q: number) => notes[Math.min(notes.length - 1, Math.max(0, Math.round((notes.length - 1) * q)))];
  const lo = Math.max(21, Math.round(pick(0.02) - RANGE_SPAN));
  const hi = Math.min(108, Math.round(pick(0.98) + RANGE_SPAN));
  const out: number[] = [];
  for (let p = lo; p <= hi; p++) out.push(p);
  return out;
});
/** 某个别名在某个音高上的格子状态（渲染与断言共用这一份判定） */
function rangeCell(item: any, pitch: number) {
  const note = item && item.note != null ? Number(item.note) : null;
  if (note == null) return { lit: false, alpha: 0, center: false };
  const d = Math.abs(pitch - note);
  const center = Math.round(note) === pitch;
  if (d > 12) return { lit: false, alpha: 0, center };
  return { lit: true, alpha: Math.max(0.12, 1 - d / 13), center };
}
function noteName(p: number) {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  return names[((p % 12) + 12) % 12] + (Math.floor(p / 12) - 1);
}

async function openRange(b: any) {
  const bridge = (window as any).fuBridge;
  if (!bridge || typeof bridge.utauAliasRange !== 'function') {
    msg.value = t('当前环境不支持音域分析（请使用桌面版）');
    return;
  }
  stopAudio();
  range.value = { dir: b.dir, name: b.name, busy: true, error: '', items: [], medianNote: null, ms: 0, hintHz: null };
  const t0 = performance.now();
  try {
    const r = await bridge.utauAliasRange({ voicebank: b.dir });
    if (!r || !r.ok) {
      if (range.value) { range.value.busy = false; range.value.error = (r && r.error) || t('分析失败'); }
      return;
    }
    if (range.value) {
      range.value.busy = false;
      range.value.items = r.items || [];
      range.value.medianNote = r.median_note == null ? null : Number(r.median_note);
      range.value.hintHz = r.hint_hz == null ? null : Number(r.hint_hz);
      range.value.ms = Math.round(performance.now() - t0);
    }
    await nextTick();
    drawRange();
  } catch (e: any) {
    if (range.value) { range.value.busy = false; range.value.error = String((e && e.message) || e); }
  }
}

function closeRange() {
  range.value = null;
  rangeHover.value = null;
  rangeBase = null;
  stopAudio();
}

function drawRange() {
  const cv = rangeCanvas.value;
  const cur = range.value;
  if (!cv || !cur) return;
  const rows = rangeRows.value;
  const cols = rangeCols.value;
  if (!rows.length || !cols.length) return;
  const dpr = window.devicePixelRatio || 1;
  const w = GUTTER + cols.length * CELL_W + 8;
  const h = RULER + rows.length * CELL_H + 4;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  cv.style.width = w + 'px';
  cv.style.height = h + 'px';
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const base = rangeBase && rangeBase.width === cv.width && rangeBase.height === cv.height
    ? rangeBase : document.createElement('canvas');
  base.width = cv.width; base.height = cv.height;
  rangeBase = base;
  const bctx = base.getContext('2d');
  if (!bctx) return;
  bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  bctx.clearRect(0, 0, w, h);

  const brand = (getComputedStyle(document.documentElement).getPropertyValue('--brand') || themeColor('--data-6', '#4b3fe3')).trim() || themeColor('--data-6', '#4b3fe3');
  const accent = (getComputedStyle(document.documentElement).getPropertyValue('--accent') || themeColor('--t-err', '#e8463a')).trim() || themeColor('--t-err', '#e8463a');
  const stone = (getComputedStyle(document.documentElement).getPropertyValue('--stone') || '#8a8f98').trim() || '#8a8f98';
  const ink = (getComputedStyle(document.documentElement).getPropertyValue('--ink') || '#222').trim() || '#222';

  // 顶部音名标尺
  bctx.font = '10px "FuFumidi Mochi", monospace';
  bctx.textBaseline = 'top';
  cols.forEach((p, i) => {
    const x = GUTTER + i * CELL_W;
    if (p % 12 === 0) {
      bctx.fillStyle = stone;
      bctx.fillRect(x, RULER - 4, 1, 4);
      bctx.fillText(noteName(p), x + 1, 2);
    }
  });
  // 每行
  rows.forEach((item: any, r: number) => {
    const y = RULER + r * CELL_H;
    const label = String(item.alias || item.file || '?');
    bctx.fillStyle = item.error ? themeColor('--t-err', '#c0392b') : (item.note == null ? stone : ink);
    bctx.font = '10px "FuFumidi Mochi", monospace';
    bctx.fillText(label.length > 20 ? label.slice(0, 19) + '…' : label, 4, y + 3);
    if (item.note == null) {
      bctx.fillStyle = stone;
      bctx.fillText(t('未分析'), GUTTER - 46, y + 3);
    }
    cols.forEach((p, i) => {
      const cell = rangeCell(item, p);
      if (!cell.lit) return;
      const x = GUTTER + i * CELL_W;
      bctx.globalAlpha = cell.alpha;
      bctx.fillStyle = cell.center ? accent : brand;
      bctx.fillRect(x, y + 1, CELL_W - 1, CELL_H - 2);
      bctx.globalAlpha = 1;
      if (cell.center) {
        bctx.strokeStyle = accent;
        bctx.lineWidth = 1;
        bctx.strokeRect(x + 0.5, y + 1.5, CELL_W - 2, CELL_H - 3);
      }
    });
  });
  ctx.drawImage(base, 0, 0, w, h);
  drawRangeHover(ctx);
}

function drawRangeHover(ctx: CanvasRenderingContext2D) {
  const hv = rangeHover.value;
  const cols = rangeCols.value;
  if (!hv || !cols.length) return;
  const i = cols.indexOf(hv.pitch);
  const r = rangeRows.value.findIndex((x: any) => String(x.alias) === hv.alias);
  if (i < 0 || r < 0) return;
  const x = GUTTER + i * CELL_W, y = RULER + r * CELL_H;
  ctx.save();
  ctx.strokeStyle = '#ffffff';   // ui-tokens-allow: 白+黑双层描边是「任何底色上都看得见」的手法，刻意不跟主题
  ctx.lineWidth = 2;
  ctx.strokeRect(x - 1, y, CELL_W, CELL_H - 1);
  ctx.strokeStyle = '#000000';   // ui-tokens-allow: 同上（第二层）
  ctx.lineWidth = 1;
  ctx.strokeRect(x - 1, y, CELL_W, CELL_H - 1);
  ctx.restore();
}

function onRangeMove(e: MouseEvent) {
  const cv = rangeCanvas.value;
  if (!cv) return;
  const rect = cv.getBoundingClientRect();
  const x = e.clientX - rect.left, y = e.clientY - rect.top;
  const i = Math.floor((x - GUTTER) / CELL_W);
  const r = Math.floor((y - RULER) / CELL_H);
  const rows = rangeRows.value, cols = rangeCols.value;
  if (i < 0 || r < 0 || i >= cols.length || r >= rows.length) { rangeHover.value = null; drawRange(); return; }
  const item: any = rows[r];
  const pitch = cols[i];
  const note = item.note == null ? null : Number(item.note);
  rangeHover.value = {
    alias: String(item.alias), pitch, note, f0: Number(item.f0_hz) || 0,
    delta: note == null ? 0 : Math.round((pitch - note) * 10) / 10,
    lit: rangeCell(item, pitch).lit,
  };
  drawRange();
}

function onRangeLeave() {
  if (rangeHover.value) { rangeHover.value = null; drawRange(); }
}

function onRangeClick() {
  const hv = rangeHover.value;
  if (hv) void auditionAlias(hv.alias, hv.pitch);
}
</script>

<template>
  <div class="vbp-page">
    <div class="vbp-head">
      <Icon name="box" :size="15" />
      <b>{{ t('声库管理') }}</b>
      <span class="muted small">{{ t('UTAU 与 DiffSinger 的声库都在这里；类型只作标签，不分区') }}</span>
      <span class="sp" />
      <button class="btn" :disabled="busy" @click="run(refresh)">
        <Icon name="refresh" :size="12" /> {{ t('刷新') }}
      </button>
    </div>

    <Transition name="fade">
      <p v-if="msg" class="vbp-msg small">{{ msg }}</p>
    </Transition>

    <!-- ============ 已装声库：一份混排列表 ============ -->
    <section class="vbp-card vbp-card-in" style="--i: 0" data-guide="banks-installed">
      <div class="vbp-title">
        <Icon name="mic" :size="13" /> {{ t('已装声库') }}
        <span class="sp" />
        <span class="seg">
          <button :class="{ on: filter === 'all' }" @click="filter = 'all'">{{ t('全部') }} ({{ allBanks.length }})</button>
          <button :class="{ on: filter === 'utau' }" @click="filter = 'utau'">
            UTAU ({{ allBanks.filter(b => b.engine === 'utau').length }})
          </button>
          <button :class="{ on: filter === 'diffsinger' }" @click="filter = 'diffsinger'">
            DiffSinger ({{ allBanks.filter(b => b.engine === 'diffsinger').length }})
          </button>
        </span>
      </div>

      <p v-if="!shown.length" class="muted small">{{ t('还没有声库。') }}</p>
      <ul v-else class="vbp-list">
        <li v-for="(b, i) in shown" :key="b.engine + b.dir" class="vbp-row" :style="{ '--i': i }">
          <span class="tag" :class="'e-' + b.engine">{{ b.engine === 'utau' ? 'UTAU' : 'DS' }}</span>
          <span class="nm">{{ b.name }}</span>
          <span class="dir muted small" :title="b.dir">{{ b.dir }}</span>
          <span v-if="usedIn(b.dir)" class="inuse">{{ t('使用中') }}</span>
          <button class="btn" :disabled="probe && probe.busy"
                  :title="t('体检：目录/编码/别名/缺采样/歌词覆盖一次算清')"
                  @click="runProbe(b)"><Icon name="target" :size="12" /> {{ t('体检') }}</button>
          <button v-if="b.engine === 'utau'" class="btn"
                  :title="t('打开别名表：改原音设定 / 逐条试听（写回前自动备份 oto.ini.bak）')"
                  @click="openOto(b)"><Icon name="edit" :size="12" /> {{ t('别名表') }}</button>
          <button v-if="b.engine === 'utau'" class="btn"
                  :title="t('音域热力图：每个别名的录制音高 × 可用音高，点格子直接试听那个音高')"
                  @click="openRange(b)"><Icon name="chart" :size="12" /> {{ t('音域') }}</button>
          <button v-if="b.engine === 'diffsinger'" class="btn danger"
                  :disabled="busy || usedIn(b.dir)"
                  @click="run(() => ds.deleteVoicebank(b.dir))"><Icon name="trash" :size="12" /> {{ t('删除') }}</button>
          <span v-else class="muted small">{{ t('在 UTAU 声库管理器里删除') }}</span>
        </li>
      </ul>

      <!-- 体检结果：一行一条，error 红、warn 黄，附可执行建议 -->
      <Transition name="vbp-drop">
      <div v-if="probe" class="vbp-probe">
        <div class="vbp-probe-head">
          <b>{{ t('体检：') }}{{ probe.name }}</b>
          <span v-if="probe.busy" class="muted small">{{ t('检查中…') }}</span>
          <span class="sp" />
          <button class="btn" @click="probe = null"><Icon name="close" :size="12" /> {{ t('关闭') }}</button>
        </div>
        <p v-if="probe.error" class="edt-msg small bad">{{ probe.error }}</p>
        <ul class="vbp-checks">
          <li v-for="(c, i) in probe.checks" :key="c.id" :class="c.level" class="vbp-check" :style="{ '--i': i }">
            <i>{{ c.level === 'ok' ? '✓' : (c.level === 'warn' ? '!' : '×') }}</i>
            <span class="txt">{{ c.text }}</span>
            <span v-if="c.fix" class="fix muted small">{{ c.fix }}</span>
          </li>
        </ul>
        <p v-if="probe.stats" class="muted small">
          {{ t('统计：') }}{{ JSON.stringify(probe.stats) }}
        </p>
      </div>
      </Transition>

      <!-- ============ M8f 别名表：可编辑 + 逐条试听 ============ -->
      <Transition name="vbp-drop">
      <div v-if="oto" class="vbp-probe" data-guide="banks-oto">
        <div class="vbp-probe-head">
          <b>{{ t('别名表：') }}{{ oto.name }}</b>
          <span class="tag" :title="t('写回时保持原编码与行尾')">{{ oto.encoding === 'utf8' ? 'UTF-8' : 'Shift-JIS' }} · {{ oto.eol === '\r\n' ? 'CRLF' : 'LF' }}</span>
          <span class="muted small">{{ oto.entries.length }}{{ t(' 条原音设定') }}</span>
          <span v-if="oto.dirty" class="dirty">
            {{ t('未保存') }}<template v-if="oto.stat">（{{ t('改 ') }}{{ oto.stat.changed }}/{{ t('增 ') }}{{ oto.stat.added }}/{{ t('删 ') }}{{ oto.stat.removed }}）</template>
          </span>
          <span class="sp" />
          <label class="muted small vbp-pitch" :title="t('试听用的音高（MIDI 音符号，60 = C4）')">
            {{ t('试听音高') }}
            <input type="number" class="text-input oto-num" v-model.number="auditionPitch" min="12" max="108" />
          </label>
          <button class="btn" :disabled="!otoShown.length || batchOn" @click="auditionBatch(8)">
            <Icon name="play2" :size="12" /> {{ t('连播前 8 个') }}
          </button>
          <button v-if="batchOn" class="btn danger" @click="stopAudition">
            <Icon name="stop" :size="12" /> {{ t('停止') }}
          </button>
          <button class="btn" :disabled="oto.busy || !oto.dirty" @click="restoreOto">
            <Icon name="refresh" :size="12" /> {{ t('还原') }}
          </button>
          <button class="btn primary" :disabled="oto.busy || !oto.dirty" @click="saveOto">
            <Icon name="save" :size="12" /> {{ t('保存 oto.ini') }}
          </button>
          <button class="btn" @click="closeOto"><Icon name="close" :size="12" /> {{ t('关闭') }}</button>
        </div>
        <p v-if="oto.error" class="edt-msg small bad">{{ oto.error }}</p>
        <p v-if="audition" class="muted small vbp-audition">
          {{ t('试听：') }}{{ audition.alias }} — {{ audition.busy ? t('正在渲染…') : audition.info }}
        </p>
        <div class="vbp-oto-tools">
          <input class="text-input vbp-oto-search" :placeholder="t('搜索别名 / 文件名')" v-model="otoQuery" />
          <span class="muted small">{{ otoShown.length }} / {{ oto.entries.length }}</span>
          <button class="btn sm" @click="addOtoRow"><Icon name="plus" :size="12" /> {{ t('加一条') }}</button>
          <span class="muted small">{{ t('改完点「保存 oto.ini」；引擎读的是磁盘上的文件，改完再试听就是新的。') }}</span>
        </div>
        <div class="vbp-oto-wrap">
          <table class="vbp-oto">
            <thead>
              <tr>
                <th>{{ t('别名') }}</th>
                <th>offset</th><th>consonant</th><th>blank</th><th>preutterance</th><th>overlap</th>
                <th>{{ t('文件') }}</th><th></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="e in otoShown" :key="e.file + '|' + e.alias">
                <td><input class="text-input oto-alias" v-model="e.alias" @change="markDirty" /></td>
                <td><input type="number" class="text-input oto-num" v-model.number="e.offset" step="0.5" @change="markDirty" /></td>
                <td><input type="number" class="text-input oto-num" v-model.number="e.consonant" step="0.5" @change="markDirty" /></td>
                <td><input type="number" class="text-input oto-num" v-model.number="e.blank" step="0.5" @change="markDirty" /></td>
                <td><input type="number" class="text-input oto-num" v-model.number="e.preutterance" step="0.5" @change="markDirty" /></td>
                <td><input type="number" class="text-input oto-num" v-model.number="e.overlap" step="0.5" @change="markDirty" /></td>
                <td class="muted small oto-file" :title="e.file">{{ e.file }}</td>
                <td>
                  <!-- ★ 必须套一层 inline-flex：.icon-btn 是 display:grid，直接放 td 里会竖排（上一轮的坑） -->
                  <span class="vb-tools">
                    <button class="icon-btn" :title="t('试听这个别名')" @click="auditionAlias(e.alias)"><Icon name="play2" :size="12" /></button>
                    <button class="icon-btn" :title="t('删除这一条')" @click="removeOtoRow(e)"><Icon name="trash" :size="12" /></button>
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="oto.loose.length" class="muted small">
          {{ t('有 ') }}{{ oto.loose.length }}{{ t(' 行不是标准 oto 格式，保存时会原样写回。') }}
        </p>
      </div>
      </Transition>

      <!-- ============ M8 音域热力图 ============ -->
      <Transition name="vbp-drop">
      <div v-if="range" class="vbp-probe" data-guide="banks-range">
        <div class="vbp-probe-head">
          <b>{{ t('音域热力图：') }}{{ range.name }}</b>
          <span v-if="range.busy" class="muted small">{{ t('分析中…') }}</span>
          <template v-else>
            <span class="muted small">
              {{ t('共 ') }}{{ range.items.length }}{{ t(' 个别名 · 录制音高中位数 ') }}
              {{ range.medianNote == null ? '—' : noteName(Math.round(range.medianNote)) }}
              （{{ range.ms }} ms）
            </span>
          </template>
          <span class="sp" />
          <label class="muted small vbp-pitch" :title="t('试听用的音高（MIDI 音符号，60 = C4）')">
            {{ t('试听音高') }}
            <input type="number" class="text-input oto-num" v-model.number="auditionPitch" min="12" max="108" />
          </label>
          <input class="text-input vbp-oto-search" :placeholder="t('搜索别名')" v-model="rangeQuery" @input="drawRange" />
          <button class="btn" :disabled="range.busy" @click="drawRange"><Icon name="refresh" :size="12" /> {{ t('重绘') }}</button>
          <button class="btn" @click="closeRange"><Icon name="close" :size="12" /> {{ t('关闭') }}</button>
        </div>
        <p v-if="range.error" class="edt-msg small bad">{{ range.error }}</p>
        <p class="muted small vbp-range-hint">
          {{ t('横轴 = 音高（C4 = 中央 C），一格一个半音；颜色越深表示离该别名的录制音高越近，±12 半音内算可用。点格子 = 用那个音高试听那个别名。') }}
        </p>
        <p v-if="rangeHover" class="vbp-range-readout small">
          <b>{{ rangeHover.alias }}</b>
          · {{ t('录制 ') }}{{ rangeHover.note == null ? '—' : noteName(Math.round(rangeHover.note)) }}
          <span class="muted">（{{ rangeHover.f0.toFixed(1) }} Hz）</span>
          · {{ t('试听音高 ') }}{{ noteName(rangeHover.pitch) }}
          · {{ rangeHover.delta === 0 ? t('就是录制音高') : (rangeHover.delta > 0 ? '+' : '') + rangeHover.delta + t(' 半音') }}
          <span v-if="!rangeHover.lit" class="bad">{{ t('（超出 ±12 半音，可能已经不像了）') }}</span>
        </p>
        <p v-else class="muted small vbp-range-readout">{{ t('把鼠标移到格子上看详情；点一下就用该音高试听。') }}</p>
        <div class="vbp-range-wrap">
          <canvas ref="rangeCanvas" class="vbp-range"
                  @mousemove="onRangeMove" @mouseleave="onRangeLeave" @click="onRangeClick"></canvas>
        </div>
      </div>
      </Transition>
    </section>


    <!-- ============ DiffSinger 推理组件 ============ -->
    <section class="vbp-card vbp-card-in" style="--i: 1" data-guide="banks-ds">
      <div class="vbp-title">
        <Icon name="gear" :size="13" /> {{ t('DiffSinger 推理组件') }}
        <span class="sp" />
        <button class="btn" :class="{ primary: !ds.enabled }" :disabled="busy"
                @click="run(() => ds.setEnabled(!ds.enabled))">
          <Icon :name="ds.enabled ? 'minus' : 'zap'" :size="12" /> {{ ds.enabled ? t('停用模块') : t('启用模块') }}
        </button>
      </div>
      <p class="muted small">{{ t('停用会保留已下载的组件；未启用时零占用。') }}</p>

      <div v-if="ds.enabled" class="vbp-grid">
        <div class="vbp-st" :class="{ ok: ds.depsOk }">
          <b>{{ t('Python 组件') }}</b>
          <p v-if="ds.depsOk" class="muted small">
            {{ t('就绪：') }}{{ ds.depsMissing.length === 0 ? 'onnxruntime / pyyaml' : '' }}
          </p>
          <!-- 安装进度（主进程 diffsinger:runtimeProgress → store.runtimePct/runtimeText） -->
          <div v-if="ds.runtimeInstalling" class="ds-prog">
            <div class="ds-prog-track"><i :style="{ transform: 'scaleX(' + ((Math.max(2, ds.runtimePct)) / 100) + ')' }"></i></div>
            <span class="muted small ds-prog-text">
              {{ ds.runtimeText || t('正在安装…') }} {{ Math.round(ds.runtimePct) }}%
            </span>
            <button class="btn" @click="ds.cancelRuntimeInstall()">{{ t('取消') }}</button>
          </div>
          <p v-else-if="!ds.depsOk" class="muted small">{{ ds.depsError || (t('缺失：') + ds.depsMissing.join(', ')) }}</p>
          <button v-if="!ds.depsOk && !ds.runtimeInstalling" class="btn" :disabled="busy" @click="run(() => ds.installRuntime())">
            <Icon name="download" :size="12" /> {{ t('安装') }}
          </button>
        </div>
        <div class="vbp-st" :class="{ ok: ds.vocoderInstalled }">
          <b>{{ t('声码器') }}</b>
          <p class="muted small">
            {{ ds.vocoderInstalled ? t('已安装（NSF-HiFiGAN）') : t('未安装（约 55 MB，下载后本地推理）') }}
          </p>
          <!-- 通用声码器选择。★ 只在声库**没自带** dsvocoder 时生效（自带优先）—— 文案里说清，
               否则用户会以为能强行换掉某个声库自带的声码器。 -->
          <div v-if="ds.vocoderInstalled" class="vbp-voc">
            <select class="select-input" :value="ds.vocoderPick"
                    @change="ds.setVocoder($event.target.value)">
              <option value="">{{ t('自动（用默认的那一个）') }}</option>
              <option v-for="v in ds.vocoders" :key="v.id" :value="v.path">{{ v.name }}</option>
            </select>
            <p class="muted small">{{ t('声库自带 dsvocoder 时这一项会被忽略（自带优先）') }}</p>
          </div>
          <!-- 多说话人声库：默认说话人。★ 只在真的存在多说话人声库时才显示 ——
               单说话人环境下多一个只有一个选项的下拉，纯噪声。 -->
          <div v-if="ds.speakerOptions.length > 1" class="vbp-voc">
            <select class="select-input" :value="ds.speakerPick" @change="ds.setSpeaker($event.target.value)">
              <option value="">{{ t('默认（声库声明的第一个）') }}</option>
              <option v-for="sp in ds.speakerOptions" :key="sp" :value="sp">{{ sp }}</option>
            </select>
            <p class="muted small">{{ t('多说话人声库：选本轨用哪个说话人（引擎按它的 .emb 嵌入合成；名字不在当前声库里时回落第一个）') }}</p>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
/* ★ 实心底：壁纸开启时 .app-main 透明，这里必须自己铺不透明底，否则文字压在壁纸上 */
.vbp-page { height: 100%; overflow: auto; background: var(--canvas); padding: 12px 16px 18px; }
.vbp-head { display: flex; align-items: center; gap: var(--sp-3); padding-bottom: 10px;
            border-bottom: 1px solid var(--border); flex-wrap: wrap; }
.vbp-head b { font-size: var(--fs-lg); }
.vbp-msg { margin: 8px 0 0; color: var(--brand-text); }
.vbp-card { border: 1px solid var(--border); border-radius: var(--r-md); padding: 10px 12px;
            margin-top: 12px; background: var(--surface); }
.vbp-title { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-md); margin-bottom: 8px; }
.vbp-title .sp { flex: 1; }
.vbp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: var(--sp-3); }
.vbp-st { border: 1px solid var(--border); border-radius: var(--r-md); padding: 8px 10px; background: var(--canvas); }
.vbp-st.ok { border-color: rgba(80, 190, 120, .5); }
.vbp-st b { font-size: var(--fs-sm); }
.vbp-list { list-style: none; margin: 0; padding: 0; }
.vbp-list li { display: flex; align-items: center; gap: var(--sp-2); padding: 5px 0;
               border-bottom: 1px solid var(--border); }
.vbp-list li:last-child { border-bottom: none; }
.vbp-probe { margin-top: 10px; border: 1px solid var(--border); border-radius: var(--r-md); padding: 8px 10px; background: var(--canvas); }
.vbp-probe-head { display: flex; align-items: center; gap: var(--sp-2); margin-bottom: 6px; }
.vbp-probe-head .sp { flex: 1; }
.vbp-checks { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--sp-1); }
.vbp-checks li { display: flex; align-items: baseline; gap: var(--sp-2); font-size: var(--fs-sm); }
.vbp-checks li i { font-style: normal; width: 12px; text-align: center; }
.vbp-checks li.ok i { color: var(--success-text, var(--t-ok)); }
.vbp-checks li.warn i { color: var(--warn-text, var(--t-warn)); }
.vbp-checks li.error i { color: var(--danger-text, var(--t-err)); }
.vbp-checks li .txt { flex: 0 1 auto; }
.vbp-checks li .fix { flex: 1 1 180px; }
.vbp-list .nm { font-size: var(--fs-md); flex: none; }
.vbp-list .dir { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.seg { display: inline-flex; gap: var(--sp-1); }
.seg button { font-size: var(--fs-xs); padding: 2px 9px; border-radius: var(--r-md); cursor: pointer;
              border: 1px solid var(--border); background: var(--canvas); color: inherit; }
.seg button.on { border-color: var(--brand); background: var(--brand-soft); color: var(--brand-text); }
.vbp-list .tag { font-size: var(--fs-xs); padding: 1px 5px; border-radius: var(--r-sm);
                 border: 1px solid var(--border); flex: none; }

/* ---------------- 动效：跟全局一套（0.2~0.34s + var(--ease-out)） ----------------
   ★ 这一页原来一个过渡都没有：切到「声库」页签是整页硬切，列表、体检结果都是「啪」地出现。 */
/* 两块卡片：入页时错位滑入 */
.vbp-card-in { animation: vbpCardIn var(--motion-slow) var(--ease-out) both;
               animation-delay: calc(var(--i, 0) * 60ms); }
@keyframes vbpCardIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
/* 声库行：逐行入场 + 悬停高亮（行多时延迟封顶，不然最后一行要等一秒） */
.vbp-row { animation: vbpRowIn var(--motion-slow) var(--ease-out) both;
           animation-delay: calc(min(var(--i, 0), 12) * 26ms);
           border-radius: var(--r-sm); transition: background var(--motion-base) var(--ease-out), transform var(--motion-base) var(--ease-out); }
.vbp-row:hover { background: color-mix(in srgb, var(--brand-soft) 60%, transparent); transform: translateX(2px); }
@keyframes vbpRowIn { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
/* 体检面板：高度 + 透明度一起过渡（max-height 给足余量，内容多了也不会被裁） */
.vbp-drop-enter-active, .vbp-drop-leave-active {
  transition: opacity var(--motion-base) var(--ease-out), transform var(--motion-base) var(--ease-out), max-height var(--motion-slow) var(--ease-out);
  overflow: hidden; max-height: 1200px; }
.vbp-drop-enter-from, .vbp-drop-leave-to { opacity: 0; transform: translateY(-6px); max-height: 0; }
/* 体检结果逐条入场 */
.vbp-check { animation: vbpCheckIn var(--motion-base) var(--ease-out) both;
             animation-delay: calc(min(var(--i, 0), 16) * 22ms); }
@keyframes vbpCheckIn { from { opacity: 0; transform: translateX(-4px); } to { opacity: 1; transform: none; } }
/* 分段筛选 / 卡片状态：状态变化平滑过渡，不要瞬间跳色 */
.seg button { transition: border-color var(--motion-base) var(--ease-out), background var(--motion-base) var(--ease-out), color var(--motion-base) var(--ease-out); }
.vbp-st { transition: border-color var(--motion-slow) var(--ease-out), background var(--motion-slow) var(--ease-out); }
.tag.e-utau { background: rgba(80, 190, 120, .18); }
.tag.e-diffsinger { background: rgba(64, 140, 255, .18); }
.vbp-list .inuse { font-size: var(--fs-xs); color: var(--brand-text); flex: none; }

/* ---- M8f 别名表 ---- */
.vbp-oto-tools { display: flex; align-items: center; gap: var(--sp-2); margin: 6px 0; flex-wrap: wrap; }
.vbp-oto-search { width: 200px; }
.vbp-oto-wrap { max-height: 46vh; overflow: auto; border: 1px solid var(--border); border-radius: var(--r-md); background: var(--surface); }
.vbp-oto { width: 100%; border-collapse: collapse; font-size: var(--fs-sm); }
.vbp-oto th { position: sticky; top: 0; z-index: 1; background: var(--surface-muted);
              border-bottom: 1px solid var(--border); padding: 4px 6px; text-align: left;
              white-space: nowrap; font-weight: 600; }
.vbp-oto td { border-bottom: 1px solid var(--border); padding: 2px 6px; }
.vbp-oto tr:hover td { background: color-mix(in srgb, var(--brand-soft) 45%, transparent); }
.vbp-oto .oto-num { width: 62px; padding: 2px 4px; font-size: var(--fs-sm); }
.vbp-oto .oto-alias { width: 92px; padding: 2px 4px; font-size: var(--fs-sm); }
.vbp-oto .oto-file { max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vbp-oto .vb-tools { display: inline-flex; gap: 2px; }
.vbp-pitch { display: inline-flex; align-items: center; gap: var(--sp-1); }
.vbp-pitch .oto-num { width: 54px; padding: 2px 4px; font-size: var(--fs-sm); }
.vbp-audition { margin: 4px 0; }
.vbp-probe .dirty { font-size: var(--fs-sm); color: var(--warn-text, var(--t-warn)); }

/* ---- M8 音域热力图 ---- */
.vbp-range-wrap { max-height: 52vh; overflow: auto; border: 1px solid var(--border); border-radius: var(--r-md); background: var(--surface); }
.vbp-range { display: block; cursor: crosshair; }
.vbp-range-hint { margin: 4px 0 2px; line-height: 1.6; }
.vbp-range-readout { margin: 2px 0 6px; min-height: 18px; }
.vbp-range-readout b { color: var(--brand-text); }
.vbp-range-readout .bad { color: var(--danger-text, var(--t-err)); }
.vbp-probe .tag { font-size: var(--fs-xs); padding: 1px 5px; border-radius: var(--r-sm); border: 1px solid var(--border); }
</style>

/* DS 组件安装进度条（runtimePct/runtimeText） */
.ds-prog { display: flex; align-items: center; gap: var(--sp-2); margin-top: 6px; }
.ds-prog-track { flex: 1; min-width: 60px; height: 6px; border-radius: var(--r-sm); background: var(--surface-muted); overflow: hidden; }
.ds-prog-track i { display: block; height: 100%; background: var(--brand); transition: transform var(--motion-base) var(--ease-out); }
.ds-prog-text { white-space: nowrap; }
