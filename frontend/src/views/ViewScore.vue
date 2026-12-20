<script setup>
import { useUpdateGuard } from '../core/updateGuard';
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount, onActivated, onDeactivated, nextTick } from 'vue';
import ExportCompatibility from '../components/ExportCompatibility.vue';
import ExportHistory from '../components/ExportHistory.vue';
import Icon from '../components/Icon.vue';
import { useAppStore } from '../stores/app';
import { getPlayer } from '../audio.js';

const app = useAppStore();
const state = app;
const currentSong = computed(() => app.currentSong);
const toast = (m, t) => app.toast(m, t);
const importFiles = (items) => app.importFiles(items);
const setView = (v) => app.setView(v);
import { t } from '../core/i18n.js';
import { esc, clamp } from '../core/util.js';
import { workbenchRange, setWorkbenchRange } from '../core/workbench_range.js';
import { trackColorOf } from '../core/palette.js';
import { encodeImportedScore, parseMusicXMLToSong } from '../core/musicxml.js';
import { songToAbc, jianpuData, tabData, detectSf, ABC_KEY_NAMES } from '../core/score.js';
import { scoreMeasureMap } from '../core/measure_map.js';
import { noteWindow } from '../core/note_window.js';
import { songToMusicXMLTrack, songToMusicXML, buildFullScore } from '../core/musicxml_out.js';
import { openXmlBatch } from '../core/xml_batch_state.js';
import { recordExport } from '../core/export_history.js';

const mode = ref('staff');       // staff | score(总谱) | jianpu | guitar | bass
const modeLabel = computed(() => ({ staff: t('五线谱'), score: t('总谱'), jianpu: t('简谱'), guitar: t('吉他六线谱'), bass: t('贝斯四线谱') }[mode.value] || ''));
// 总谱模式与单轨五线谱共用同一个 Verovio 容器与刻版流程，差别只在喂哪份 MusicXML：
//   staff → songToMusicXMLTrack(当前轨)；score → buildFullScore(全曲所有声部，带谱表括号)
const isStaffLike = computed(() => mode.value === 'staff' || mode.value === 'score');
const fullScoreParts = computed(() => tracks.value.filter((x) => !x.tr.isDrum).length);
/** 工具栏右侧状态：总谱模式报「声部数 / 小节数 / 拍号」，单轨模式报「轨名 / 拍号 / 调号 / 音符数」。 */
const defStatus = computed(() => {
  const s = song.value;
  if (!s) return t('未加载');
  const sig = currentBar.value.num + '/' + currentBar.value.den;
  if (mode.value === 'score') {
    return t('总谱') + ' · ' + fullScoreParts.value + t(' 个声部') + ' · ' + (s.bars || 0) + t(' 小节') + ' · ' + sig;
  }
  const tr = selTrack.value;
  const key = ABC_KEY_NAMES[clamp((s.keySig && s.keySig.sf != null) ? s.keySig.sf : detectSf(tr ? tr.notes : []), -7, 7)] || 'C';
  return (tr ? (tr.name || t('音轨 ') + (trackSel.value + 1)) : '') + ' · ' + sig + ' · ' + key + ' · ' + (tr ? tr.notes.length : 0) + t(' 音符');
});
const track = ref(0);
const fontSz = ref(22);
const follow = ref(true);
const zoom = ref(1);
const opts = reactive({ simple: true, grid: true, beam: false, multi: false });
const status = ref('');

const scoreEl = ref(null);
const scrollEl = ref(null);
const showOpts = ref(false);
const exporting = ref(false);
useUpdateGuard(() => exporting.value ? 'WORK_ACTIVE' : null);
function rememberExport(kind, name, path = '') {
  recordExport({ kind, name, path });
}
const midiBusy = ref(false);
const previewOpen = ref(false);
const previewBusy = ref(false);
const previewPages = ref([]);
const previewIdx = ref(0);
const splitOpen = ref(false);
const splitContent = ref(null);

let scoreVerovio = null;
let tune = null;
let flow = [], measureFlow = [];
let lastLine = null, lastTick = -1;
const paged = ref(false), page = ref(0), pageCount = ref(0);
let previewGeneration = 0;
let lastStaffKey = '';   // 最近一次五线谱刻版的条件指纹（自验证复用：指纹+谱面实况一致才跳过重刻）
let activationTimer = 0;     // 激活后延迟重刻定时器（避开切页 enter 过渡，防卡顿）
let engraving = false;       // Verovio 刻版进行中（异步全程，含 timemap 构建）
let engraveDirty = false;    // 刻版期间条件又变了 → 完成后重调度一次
let playingSet = new Set(); // 当前高亮的 SVG 元素
let resizeObserver = null;   // 滚动容器宽度监听（折叠侧栏等布局变化触发重排）
let _scoreRO = null;         // 关闭/复用辅助句柄

const song = computed(() => (currentSong.value && currentSong.value.song) || null);
const meters = computed(() => scoreMeasureMap(song.value));
const currentBar = computed(() => {
  const map = meters.value;
  return map.at(Math.min(map.count-1, map.indexAt((song.value?.secToTick(state.curSec) || 0) + 1e-7)));
});
function goToBar(number) {
  if (!song.value || !Number.isFinite(number)) return;
  const bar = meters.value.at(clamp(Math.round(number)-1, 0, meters.value.count-1));
  app.seekSec(midiToSec(song.value, bar.start));
  lastTick = -1;
  tickFollow(true);
}
const shared = computed(() => workbenchRange(song.value));
function selectBar() {
  const bar = currentBar.value;
  setWorkbenchRange(song.value, { from: bar.start, to: bar.end });
}
function loopSelection() {
  const range = shared.value;
  if (!range) return;
  if (!app.setPracticeLoop(range.from, range.to)) return toast(t('练习区间至少需要 0.1 秒'), 'warn');
  setWorkbenchRange(song.value, null);
}
const paletteRevision = ref(0);
function refreshColors() { paletteRevision.value++; }
const scoreColors = computed(() => {
  void paletteRevision.value;
  const s = song.value;
  return s ? s.tracks.map((tr, i) => trackColorOf(tr, i, { total:s.tracks.length, seed:s.name || currentSong.value?.name || '' })) : [];
});
function loopBar() {
  const bar = currentBar.value;
  if (!app.setPracticeLoop(bar.start, bar.end)) toast(t('练习区间至少需要 0.1 秒'), 'warn');
}
function displayPage(index) {
  page.value = clamp(index, 0, Math.max(0, pageCount.value-1));
  const sheets = scoreEl.value?.children;
  if (!sheets) return;
  for (let i=0; i<sheets.length; ++i) sheets[i].classList.toggle('sheet-hidden', paged.value && i !== page.value);
}
function browsePage(delta) {
  follow.value = false;
  displayPage(page.value + delta);
  scrollEl.value.scrollTop = 0;
}
watch(paged, () => {
  displayPage(page.value);
  if (follow.value) tickFollow(true);
  else if (scrollEl.value) scrollEl.value.scrollTop = scoreEl.value.children[page.value]?.offsetTop || 0;
});
watch(follow, on => { if (on) tickFollow(true); });
const allTracks = computed(() => (song.value ? song.value.tracks : []));
// 乐谱只显示有音符的轨道，空轨道（如轨道1）自动隐藏
const tracks = computed(() => allTracks.value
  .map((tr, idx) => ({ tr, idx, name: tr.name, notes: tr.notes, noteCount: tr.notes.length }))
  .filter(x => x.notes && x.notes.length));

const trackSel = computed({
  get: () => clamp(track.value, 0, Math.max(0, tracks.value.length - 1)),
  set: v => { track.value = parseInt(v, 10) || 0; },
});
const selTrack = computed(() => tracks.value[trackSel.value]?.tr || null);
const selTrackIdx = computed(() => tracks.value[trackSel.value]?.idx ?? 0);

/* ---------------- 状态 ---------------- */
// 乐谱只有一个渲染器：Verovio（见下方 loadVerovio / renderStaff）。
// 这里原来还挂着 abcjs 的加载函数，但它没有任何调用点，abcjs 也已从 vendor 删除 ——
// 保留一个永远不会被调用的「备用渲染器」只会让人以为有第二条路径。
function setStatus(x) { status.value = x; }
function cssVar(name, fb) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fb;
  } catch (e) { return fb; }
}

function midiToSec(s, tick) {
  return s.baseSec ? s.baseSec(tick) : (tick / Math.max(1, s.tpb)) * (60000 / (s.initialBpm || 120)) / 1000;
}

/* ---------------- 五线谱（Verovio / v2.1 乐谱引擎） ---------------- */
let verovioLoading = null;
async function loadVerovio() {
  if (window.verovio && window.verovio.toolkit) return true;
  if (verovioLoading) return verovioLoading;
  verovioLoading = new Promise((resolve, reject) => {
    // Emscripten Module 全局污染会破坏 Verovio 的 Toolkit 初始化：加载期间临时摘除。
    // 但 js-synth(libfluidsynth) 的运行时也挂在全局 Module 上，且其 ccall 在调用期读取
    // 全局 Module——永久置 undefined 会让后续音色切换报「func is not a function」。
    // 故仅在 SF2 合成器未加载时摘除，且无论成败都恢复快照（当前 verovio 构建的
    // Module 是闭包内私有，本就互不影响，此操作只为兼容旧构建）。
    const savedModule = window.Module;
    if (!window.JSSynth) { try { window.Module = undefined; } catch (e) {} }
    const restoreModule = () => { try { window.Module = savedModule; } catch (e) {} };
    const sc = document.createElement('script');
    sc.src = './vendor/verovio-toolkit-wasm.js';
    sc.onload = () => {
      const start = Date.now();
      const wait = () => {
        try {
          const v = window.verovio;
          if (v && v.toolkit && v.module && typeof v.module.cwrap === 'function') {
            const ctor = v.module.cwrap('vrvToolkit_constructor', 'number', []);
            if (typeof ctor === 'function') { restoreModule(); resolve(true); return; }
          }
        } catch (e) {}
        if (Date.now() - start > 15000) { restoreModule(); reject(new Error(t('Verovio 组件初始化超时'))); return; }
        setTimeout(wait, 80);
      };
      wait();
    };
    sc.onerror = () => { restoreModule(); reject(new Error(t('Verovio 组件加载失败'))); };
    document.head.appendChild(sc);
  });
  return verovioLoading;
}

async function renderStaff() {
  const el = scoreEl.value, s = song.value;
  const tr = selTrack.value;
  const sc = scrollEl.value;
  const isFull = mode.value === 'score';
  if (!el) return;
  el.innerHTML = '';
  el.style.cssText = '';
  splitOpen.value = false;
  tune = null; flow = []; measureFlow = []; playingSet.clear();
  pageCount.value = 0;
  lastLine = null; lastTick = -1;
  const key = renderKeyOf();
  if (sc) { sc.scrollTop = 0; sc.scrollLeft = 0; }
  if (!s || (!isFull && (!tr || !tr.notes.length))) { el.innerHTML = '<div class="score-empty">' + esc(t('该轨道没有音符')) + '</div>'; setStatus(t('暂无数据')); return; }
  if (isFull && !fullScoreParts.value) { el.innerHTML = '<div class="score-empty">' + esc(t('没有可刻入总谱的声部')) + '</div>'; setStatus(t('暂无数据')); return; }
  setStatus(t('正在生成…'));
  try { await loadVerovio(); } catch (e) { el.innerHTML = '<div class="score-empty">' + esc(String(e.message || e)) + '</div>'; setStatus(t('生成失败')); return; }
  if (el !== scoreEl.value || !el.isConnected || !isStaffLike.value || s !== song.value || key !== renderKeyOf()) {
    engraveDirty = !!scoreEl.value;
    return;
  }
  const vrv = window.verovio;
  if (!vrv || !vrv.toolkit) { el.innerHTML = '<div class="score-empty">' + esc(t('Verovio 组件未加载（离线资源缺失）')) + '</div>'; setStatus(t('生成失败')); return; }

  try {
    const vpW = sc ? sc.clientWidth : 900;
    const padL = sc ? (parseFloat(getComputedStyle(sc).paddingLeft) || 0) : 0;
    const padR = sc ? (parseFloat(getComputedStyle(sc).paddingRight) || 0) : 0;
    const pageW = Math.max(300, vpW - padL - padR - 8);
    const scalePct = Math.max(30, Math.round(100 * zoom.value));
    /* ★ Verovio 的 pageWidth 是**排版宽度（单位）**，输出 SVG 的像素宽 = pageWidth × scale/100。
       所以缩放到 45% 时必须把 pageWidth 放大回去，否则谱面只占容器的一半宽 ——
       实测那个状态下 Verovio 会因为"纸太窄"把行数翻好几倍（76 行 → 10 页），
       「预览总谱」直接变成一屏看两小节。 */
    const layoutW = Math.round(pageW * 100 / scalePct);
    const built = isFull ? buildFullScore(s) : {noteMap: new Map()};
    const xml = isFull ? built.xml : songToMusicXMLTrack(s, selTrackIdx.value, built.noteMap);

    if (scoreVerovio && scoreVerovio.destroy) { try { scoreVerovio.destroy(); } catch (e) {} }
    scoreVerovio = new vrv.toolkit();
    scoreVerovio.setOptions({
      pageWidth: layoutW,
      pageHeight: Math.min(60000, Math.max(1100, Math.round(layoutW * Math.SQRT2), isFull ? fullScoreParts.value*230 : 0)),
      // ★ 下限从 100 放到 30：总谱一行有二十几行谱表，只能放大不能缩小的话
      //   一屏连三行谱表都看不全，「预览总谱」就无从谈起（实测就是这样）。
      scale: scalePct,
      adjustPageHeight: true,
      pageMarginLeft: 30, pageMarginRight: 20, pageMarginTop: 50, pageMarginBottom: 24,
      footer: 'none', header: 'none',
      spacingLinear: 0.45, spacingNonLinear: 0.8,
      // 总谱一行有十几到二十几行谱表：行距要留够，否则符头/连音线会黏在一起
      spacingStaff: isFull ? 8 : 5,
      // 总谱不做垂直压缩（压缩会把小字号的乐器名与力度记号叠在一起）
      condense: isFull ? 'none' : 'auto',
    });
    const loadRes = scoreVerovio.loadData(xml);
    if (loadRes === false || loadRes < 0) { el.innerHTML = '<div class="score-empty">' + esc(t('MusicXML 加载失败')) + '</div>'; setStatus(t('生成失败')); return; }
    const pages = scoreVerovio.getPageCount();
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < pages; i++) {
      const sheet = document.createElement('div');
      sheet.className = 'score-sheet';
      sheet.innerHTML = scoreVerovio.renderToSVG(i+1, {}) || '';
      if (!sheet.querySelector('svg')) throw new Error(t('生成失败'));
      fragment.appendChild(sheet);
      // Every MusicXML part uses the same measure map. Verovio emits a
      // shared measure per bar, even for pages containing only rests.
      for (const bar of sheet.querySelectorAll('.measure')) {
        measureFlow.push({ line: bar.closest('.system') || bar, page:i });
      }
      for (const node of sheet.querySelectorAll('.note')) {
        const info = built.noteMap.get(node.id);
        if (!info) continue;
        const start = info.sourceTick ?? info.tick;
        const end = info.sourceEnd ?? (info.tick + info.dur);
        node.dataset.tick = String(start);
        flow.push({ start, end, node, line: node.closest('.system') || node, page:i });
      }
    }
    // Fall back to note positions if the renderer coalesces bars.
    if (measureFlow.length !== meters.value.count) measureFlow = [];
    el.appendChild(fragment);
    el.style.width = pageW + 'px';
    el.classList.toggle('fu-grid', !!opts.grid);
    pageCount.value = pages;
    displayPage(page.value);
    flow.sort((a,b) => a.start-b.start);
    tune = noteWindow(flow);
    lastTick = -1;
    tickFollow();
    setStatus(t('渲染完成'));
  } catch (e) {
    el.innerHTML = '<div class="score-empty">' + t('乐谱解析失败：') + esc(String(e.message || e)) + '</div>';
    tune = null; setStatus(t('生成失败'));
  }
}

/* ---------------- 简谱 / TAB（HTML 渲染） ---------------- */
function trackBlocks(multi, fn) {
  if (!song.value) return [];
  const idxs = multi ? song.value.tracks.map((_, i) => i).filter(i => song.value.tracks[i].notes.length) : [selTrackIdx.value];
  return idxs.filter(ti => song.value.tracks[ti]).map(ti => {
    const r = fn(song.value, ti);
    return { ti, name: song.value.tracks[ti].name || (t('音轨 ') + (ti + 1)), ...r };
  });
}

const jianpuBlocks = computed(() => trackBlocks(opts.multi, jianpuData));
const jianpuWindows = computed(() => jianpuBlocks.value.filter(b => b.cells).map(b => ({
  ti: b.ti,
  visit: noteWindow(b.cells.map((cell, i) => ({start:cell.start, end:cell.end, i}))),
})));
const tabBlocks = computed(() => trackBlocks(opts.multi, (s, ti) =>
  tabData(s, ti, mode.value === 'guitar' ? [64, 59, 55, 50, 45, 40] : [43, 38, 33, 28])
));
const tabPlaced = computed(() => tabBlocks.value.reduce((a, b) => a + (b.placed || 0), 0));

/* ---------------- 渲染调度 ---------------- */
let renderRaf = 0;
let pendingWhileDeactivated = false; // 停用期间被搁置的渲染请求（激活时补渲染）
function scheduleRender() {
  if (renderRaf) return;
  // KeepAlive 停用中组件脱离 DOM，clientWidth 恒为 0——此刻刻版必按 300px 最小宽度雕刻，
  // 且回页后 ResizeObserver 因尺寸与上次记录一致不再触发，谱面会永久挤在左侧。留待激活时渲染。
  const sc = scrollEl.value;
  if (sc && !sc.isConnected) { pendingWhileDeactivated = true; return; }
  // 五线谱刻版（Verovio loadData/renderToSVG）是重主线程操作。条件未变（同曲/同轨/
  // 同缩放/同网格/同宽）且谱面已在 DOM 时直接复用 KeepAlive 缓存，切页零重刻零卡顿。
  if (isStaffLike.value) {
    const key = renderKeyOf();
    const el = scoreEl.value;
    const hasSvg = !!(el && el.isConnected && el.querySelector('svg'));
    // 自验证复用：指纹（曲/轨/缩放/网格/宽）与上次刻版一致且谱面实存 → 跳过重刻。
    // 不依赖失效标记（任何真实变化都会改变指纹，虚假失效无法击穿）
    const willSkip = lastStaffKey !== '' && key === lastStaffKey && hasSvg && tune;
    if (willSkip) return;
    if (engraving) { engraveDirty = true; return; } // 刻版进行中：完成后按脏标记重调度
    lastStaffKey = key;
  }
  // 播放中先扩预排窗口防断流
  try { const p = getPlayer(); if (p && p.playing) p.bumpAhead(2.5, 8000); } catch (e) {}
  renderRaf = requestAnimationFrame(() => { renderRaf = 0; doRender(); });
}
// 五线谱刻版条件指纹：任一变化才需要重刻。宽度按 48px 桶取整——滚动条出现/消失
// 等造成的 ≤10px 抖动不触发重刻；真实布局变化（拖侧栏/缩放窗口）仍跨桶重刻
function renderKeyOf() {
  const sc = scrollEl.value;
  const s = song.value;
  const tr = selTrack.value;
  const wBucket = sc ? Math.round(sc.clientWidth / 48) * 48 : 0;
  return [mode.value === 'score' ? 'full' : 'staff', state.currentId || '', s ? (s.totalTicks + ':' + s.tracks.length) : '', tr ? tr.notes.length : -1,
    selTrackIdx.value, zoom.value.toFixed(2), opts.grid ? 1 : 0, opts.beam ? 1 : 0, opts.simple ? 1 : 0, wBucket].join('|');
}
function doRender() {
  if (isStaffLike.value) {
    // 在途标记覆盖整个异步刻版（含 timemap）：期间的新调度请求只置脏标记，
    // 完成后若条件已变再补一次，避免清空 DOM 造成的 hasSvg 误判引发重复刻版
    engraving = true;
    renderStaff().catch(() => {}).finally(() => {
      engraving = false;
      if (engraveDirty) { engraveDirty = false; nextTick(scheduleRender); }
    });
  }
  else setStatus('');
  // 非五线谱模式由响应式数据自动渲染
}

function changeMode() {
  lastStaffKey = '';
  // 进入总谱：默认缩小到看得见整行（用户随后仍可自由缩放）
  if (mode.value === 'score') zoom.value = fitZoomForScore();
  scheduleRender();
}
function changeTrack() { lastStaffKey = ''; scheduleRender(); }
function setZoom(v) {
  zoom.value = clamp(parseFloat(v) || 1, 0.3, 1.8);
  scheduleRender();
}
/** 切到总谱时按声部数给一个合适的初始缩放：声部多就自动缩小，先把整行谱表看全。 */
function fitZoomForScore() {
  const n = fullScoreParts.value;
  if (n > 12) return 0.45;
  if (n > 6) return 0.6;
  if (n > 3) return 0.8;
  return 1;
}

// 曲目/模式/缩放等变化是否需要重刻由 renderKeyOf 指纹判定，这里只负责触发调度
watch(song, () => { lastStaffKey = ''; nextTick(scheduleRender); });
watch([song, mode, trackSel, zoom], () => {
  previewGeneration++;
  splitOpen.value = false;
  tune = null;
  flow = [];
  measureFlow = [];
  lastLine = null;
  pageCount.value = 0;
  previewPages.value = [];
  previewOpen.value = previewBusy.value = false;
  page.value = 0;
  lastTick = -1;
});
watch([mode, trackSel, () => opts.simple, () => opts.grid, () => opts.beam, zoom], () => { scheduleRender(); });

watch([song, mode, trackSel, () => opts.multi], () => {
  lastTick = -1;
  highlightNotes(new Set());
});

function highlightNotes(playing) {
  for (const n of playingSet) if (!playing.has(n)) n.classList.remove('fu-play');
  for (const n of playing) if (!playingSet.has(n)) n.classList.add('fu-play');
  playingSet = playing;
}

// 跟随播放
function tickFollow(force = false) {
  const s = song.value, sc = scrollEl.value;
  if (!s || !sc || !sc.isConnected) return;
  const p = state.playing ? getPlayer() : null;
  const tick = p?.song ? p.currentTick() : s.secToTick(state.curSec);
  if (!force && tick === lastTick) return;
  lastTick = tick;
  /* 简谱 / 吉他 / 贝斯（HTML 渲染）：无 Verovio tune，独立实现视角跟随 */
  if (!isStaffLike.value) {
    if (mode.value === 'jianpu') {
      const playing = new Set();
      let target = null;
      for (const {ti, visit} of jianpuWindows.value) {
        let block;
        visit(tick,tick,({i}) => {
          block ??= sc.querySelector('.jianpu[data-ti="' + ti + '"]');
          const cell = block?.children[i];
          const note = cell?.querySelector('.jp-note');
          if (!note) return;
          playing.add(note);
          if (!target || ti === selTrackIdx.value) target = cell;
        });
      }
      highlightNotes(playing);
      if (!target || (!force && !follow.value)) return;
      const r = target.getBoundingClientRect(), sr = sc.getBoundingClientRect();
      if (r.top < sr.top + 32 || r.bottom > sr.bottom - 32) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } else {
      if (!force && !follow.value) return;
      // TAB（吉他/贝斯）：文本行无法映射单个音符，按 tick 比例滚动视口（粗略跟随）
      const total = s.totalTicks || 1;
      const target = clamp((tick / total) * (sc.scrollHeight - sc.clientHeight), 0, Math.max(0, sc.scrollHeight - sc.clientHeight));
      if (Math.abs(sc.scrollTop - target) > 60) sc.scrollTo({ top: target, behavior: 'smooth' });
    }
    return;
  }
  if (!tune) return;
  const playing = new Set();
  tune(tick, tick, it => playing.add(it.node));
  highlightNotes(playing);
  if (!force && !follow.value) return;
  let it;
  if (measureFlow.length) {
    it = measureFlow[Math.min(measureFlow.length - 1, meters.value.indexAt(tick + 1e-7))];
  } else {
    let lo = 0, hi = flow.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (flow[mid].start <= tick) lo = mid + 1;
      else hi = mid;
    }
    it = flow[Math.max(0,lo-1)];
  }
  if (!it || (!force && it.line === lastLine)) return;
  lastLine = it.line;
  if (it.page !== page.value) displayPage(it.page);
  const box = it.line.getBoundingClientRect(), view = sc.getBoundingClientRect();
  if (box.top < view.top || box.bottom > view.bottom || force) {
    const target = sc.scrollTop + box.top - view.top - Math.max(10, (view.height-box.height)/2);
    sc.scrollTo({top:Math.max(0,target), behavior:force || paged.value ? 'instant' : 'smooth'});
  }
}

/* ---------------- 导出 PNG（五线谱，多页自动打包 ZIP） ---------------- */
function dataUrlToBytes(dataUrl) {
  const b64 = String(dataUrl).split(',')[1] || '';
  return Array.from(atob(b64), c => c.charCodeAt(0));
}
/** 真正的谱面页 SVG：过滤 Verovio 里隐藏/装饰性的小 SVG（否则会生成 20×29 的空白页）。 */
function scorePageSvgs() {
  if (!scoreEl.value || !tune || !isStaffLike.value) return [];
  return Array.from(scoreEl.value.querySelectorAll(':scope > .score-sheet > svg')).filter((svg) => {
    const w = svg.clientWidth || svg.getBoundingClientRect().width || parseFloat(svg.getAttribute('width')) || 0;
    const h = svg.clientHeight || svg.getBoundingClientRect().height || parseFloat(svg.getAttribute('height')) || 0;
    return w > 0 && h > 0 && !!svg.querySelector('g.system');
  });
}

async function rasterizeSvg(svg) {
  const displayW = svg.clientWidth || svg.getBoundingClientRect().width || parseFloat(svg.getAttribute('width')) || 986;
  const displayH = svg.clientHeight || svg.getBoundingClientRect().height || parseFloat(svg.getAttribute('height')) || 600;
  if (!displayW || !displayH) throw new Error(t('生成失败'));
  // 导出必须是白底黑谱：应用主题是深色，直接把 SVG 画到 canvas 上会得到黑谱 + 深底。
  const clone = svg.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('style', 'color:#000;background:#fff'); /* ui-tokens-allow 导出克隆用纸白/墨黑，不随主题变 */
  // Verovio 已按谱表分页。保留整张纸及内部嵌套 SVG，过高的总谱由打印端等比缩放。
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml' }));
  const img = new Image();
  try {
    img.src = url;
    await img.decode();
  } finally {
    URL.revokeObjectURL(url);
  }
  const w = img.naturalWidth || displayW;
  const h = img.naturalHeight || displayH;
  const scale = Math.min(2, 16384 / Math.max(w, h), Math.sqrt(32000000 / (w * h)));
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(w * scale));
  cv.height = Math.max(1, Math.round(h * scale));
  const g = cv.getContext('2d');
  g.fillStyle = '#ffffff'; /* ui-tokens-allow 固定白色纸张 */
  g.fillRect(0, 0, cv.width, cv.height);
  g.drawImage(img, 0, 0, cv.width, cv.height);
  const data = cv.toDataURL('image/png');
  if (!data.startsWith('data:image/png;base64,')) throw new Error(t('生成失败'));
  return data;
}

async function exportStaffPng() {
  const svgs = scorePageSvgs();
  if (!svgs.length) { toast(t('当前没有可导出的五线谱'), 'warn'); return; }
  exporting.value = true;
  const bridge2 = window.fuBridge;
  const base = (song.value ? song.value.name : 'score').replace(/\.[^.]+$/, '');
  try {
    const tiles = [];
    for (const svg of svgs) {
      const data = dataUrlToBytes(await rasterizeSvg(svg));
      tiles.push({ name: base + '-p' + String(tiles.length + 1).padStart(3, '0') + '.png', data });
    }
    if (!tiles.length) { toast(t('没有可导出的乐谱'), 'warn'); return; }
    if (tiles.length === 1) {
      if (bridge2 && bridge2.saveBinary) {
        const r = await bridge2.saveBinary({ name: tiles[0].name, data: new Uint8Array(tiles[0].data) });
        if (r && r.ok) { toast(t('已导出乐谱 PNG：') + r.path, 'ok'); rememberExport('PNG', tiles[0].name, r.path || ''); }
        else if (r && !r.canceled) toast(t('PNG 导出失败'), 'warn');
      } else {
        const blob = new Blob([new Uint8Array(tiles[0].data)], { type: 'image/png' });
        const a = document.createElement('a'); a.download = tiles[0].name; a.href = URL.createObjectURL(blob); a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        toast(t('已导出 PNG'));
        rememberExport('PNG', tiles[0].name, '');
      }
    } else if (bridge2 && bridge2.exportScorePngZip) {
      const r = await bridge2.exportScorePngZip({ name: base, tiles });
      if (r && r.ok) { toast(t('已导出乐谱 PNG 分页包：') + r.path, 'ok'); rememberExport('PNG ZIP', base, r.path || ''); }
      else if (!(r && r.canceled)) toast(t('PNG 导出失败'), 'warn');
    } else {
      toast(t('乐谱过长，请使用 PDF 导出完整版'), 'warn');
    }
  } catch (e) {
    toast(t('PNG 导出失败：') + String(e.message || e), 'warn');
  } finally {
    exporting.value = false;
  }
}

/* ---------------- MusicXML 导入 ---------------- */
async function importMusicXML() {
  const b = window.fuBridge;
  if (!b || !b.pickMusicXML || !b.readBinary) { toast(t('当前环境不支持 MusicXML 导入'), 'warn'); return; }
  midiBusy.value = true;
  try {
    const p = await b.pickMusicXML();
    if (!p) return;
    const buf = await b.readBinary(p);
    if (!buf) { toast(t('无法读取 MusicXML 文件'), 'warn'); return; }
    const text = new TextDecoder('utf-8').decode(new Uint8Array(buf));
    const base = p.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
    const song = parseMusicXMLToSong(text, base + '.mid');
    const bytes = encodeImportedScore(song);
    await importFiles([{ name: base + '.mid', bytes }]);
    setView('score');
    toast(t('已导入 MusicXML：') + base, 'ok');
  } catch (e) {
    toast(t('MusicXML 导入失败：') + String(e.message || e), 'warn');
  } finally { midiBusy.value = false; }
}

/* ---------------- MusicXML 导出 ---------------- */
async function exportMusicXML() {
  const s = song.value;
  if (!s) { toast(t('请先载入 MIDI 文件'), 'warn'); return; }
  const b = window.fuBridge;
  try {
    const xml = songToMusicXML(s);
    const bytes = new TextEncoder().encode(xml);
    const name = (s.name || 'score').replace(/\.midi?$/i, '') + '.musicxml';
    if (b && b.saveBinary) {
      const r = await b.saveBinary({ name, data: Array.from(bytes) });
      if (r && r.ok) { toast(t('已导出 MusicXML：') + r.path, 'ok'); rememberExport('MusicXML', name, r.path || ''); }
      else if (r && !r.canceled) toast(t('MusicXML 导出失败'), 'warn');
    } else {
      const blob = new Blob([bytes], { type: 'application/vnd.recordare.musicxml+xml' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast(t('已导出 MusicXML'), 'ok');
      rememberExport('MusicXML', name, '');
    }
  } catch (e) {
    toast(t('MusicXML 导出失败：') + (e.message || e), 'warn');
  }
}

/** 6.3.3：导出当前声部的 MusicXML 分谱（不是整份总谱）。 */
async function exportPartMusicXML() {
  const s = song.value;
  if (!s) { toast(t('请先载入 MIDI 文件'), 'warn'); return; }
  try {
    const ti = Math.max(0, Math.min(s.tracks.length - 1, Number(selTrackIdx.value) || 0));
    const tr = s.tracks[ti] || {};
    const xml = songToMusicXMLTrack(s, ti);
    const bytes = new TextEncoder().encode(xml);
    const base = (s.name || 'score').replace(/\.[^.]+$/, '');
    const safe = String(tr.name || ('Part ' + (ti + 1))).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60);
    const name = base + '-' + safe + '.musicxml';
    const b = window.fuBridge;
    if (b && b.saveBinary) {
      const r = await b.saveBinary({ name, data: Array.from(bytes) });
      if (r && r.ok) { toast(t('已导出分谱：') + r.path, 'ok'); rememberExport('MusicXML Part', name, r.path || ''); }
      else if (r && !r.canceled) toast(t('分谱导出失败'), 'warn');
    } else { toast(t('当前环境不支持导出'), 'warn'); }
  } catch (e) { toast(t('分谱导出失败：') + (e.message || e), 'warn'); }
}

/* ---------------- PDF 导出（IPC printToPDF） ---------------- */
async function scorePages(svgs) {
  const inkPages = [];
  for (const svg of svgs) inkPages.push(await rasterizeSvg(svg));
  return inkPages;
}
async function exportPdf(print = false, fromPreview = false) {
  if (exporting.value) return;
  const b = window.fuBridge;
  exporting.value = true;
  try {
    const base = (song.value ? song.value.name : 'score').replace(/\.[^.]+$/, '');
    const inkPages = fromPreview ? previewPages.value.slice() : await scorePages(scorePageSvgs());
    if (!inkPages.length) { toast(t('没有可导出的乐谱'), 'warn'); return; }
    if (!b || !b.exportScorePdfPages) { toast(t('当前环境不支持 PDF 导出'), 'warn'); return; }
    const r = await b.exportScorePdfPages({ name: base, pages: inkPages, print });
    if (print) {
      if (!r?.ok && !r?.canceled) toast(t('打印失败') + ' · ' + (r?.error || ''), 'warn');
      return;
    }
    if (r && r.ok) toast(t('已导出乐谱 PDF：') + r.path, 'ok');
    if (r && r.ok) rememberExport('PDF', base, r.path || '');
    else if (r && !r.canceled) toast(t('PDF 导出失败：') + ((r && r.error) || ''), 'warn');
  } catch (e) {
    toast(t('PDF 导出失败：') + String(e.message || e), 'warn');
  } finally { exporting.value = false; }
}

/* ---------------- 乐谱分屏（点击音符定位） ---------------- */
function openScoreSplit() {
  if (!song.value || !scoreEl.value || !tune) { toast(t('请先载入并渲染五线谱'), 'warn'); return; }
  if (mode.value !== 'staff') { toast(t('请先切换至五线谱模式'), 'warn'); return; }
  const source = tune;
  splitOpen.value = true;
  nextTick(() => {
    const dst = splitContent.value;
    if (!dst || !scoreEl.value || source !== tune) { splitOpen.value = false; return; }
    dst.innerHTML = scoreEl.value.innerHTML;
    if (scoreEl.value.style.width) dst.style.width = scoreEl.value.style.width;
    dst.querySelectorAll('.note').forEach(n => {
      n.style.cursor = 'pointer';
      n.addEventListener('click', () => {
        const tick = parseInt(n.getAttribute('data-tick'), 10);
        if (!Number.isFinite(tick) || !splitOpen.value || source !== tune) return;
        app.seekSec(midiToSec(song.value, tick));
        tickFollow(true);
        toast(t('已定位到音符 @ ') + tick, 'ok');
        splitOpen.value = false;
      });
    });
  });
}

/* ---------------- 分页预览（SVG 栅格化为 PNG 图集弹窗） ---------------- */
async function previewScore() {
  if (!isStaffLike.value) { toast(t('请先切换到五线谱或总谱模式'), 'warn'); return; }
  const svgs = scoreEl.value ? scorePageSvgs() : [];
  if (!svgs.length) { toast(t('请先渲染五线谱'), 'warn'); return; }
  const generation = ++previewGeneration;
  previewOpen.value = true;
  previewBusy.value = true;
  previewPages.value = [];
  previewIdx.value = 0;
  try {
    const valid = await scorePages(svgs);
    if (generation !== previewGeneration) return;
    if (!valid.length) throw new Error('empty');
    previewPages.value = valid;
    previewIdx.value = 0;
  } catch (e) {
    if (generation !== previewGeneration) return;
    toast(t('预览失败：') + String(e.message || e), 'warn');
  } finally { if (generation === previewGeneration) previewBusy.value = false; }
}

function previewStep(d) {
  if (!previewPages.value.length) return;
  previewIdx.value = Math.max(0, Math.min(previewPages.value.length - 1, previewIdx.value + d));
}

/* ---------------- 点击定位播放头 ---------------- */
function onScoreClick(e) {
  const tick = Number(e.target.closest('[data-tick]')?.dataset.tick);
  if (!song.value || (isStaffLike.value && !tune) || !Number.isFinite(tick)) return;
  app.seekSec(midiToSec(song.value,tick));
  tickFollow();
}
function openEditorAtTick(e) {
  if (e.target.closest('[data-tick]')) setView('edit');
}

/* ---------------- 生命周期 ---------------- */
let followRaf = 0;
// 高刷屏 rAF 可达 300fps：谱面跟随播放限流到 ~60fps，避免 5 倍滚动同步与重排
const MIN_FRAME_MS = 15;
let lastFollow = 0;
function loop(ts) {
  followRaf = requestAnimationFrame(loop);
  const now = ts || performance.now();
  if (now - lastFollow < MIN_FRAME_MS) return;
  lastFollow = now;
  tickFollow();
}
/** 「变谱」页交接过来的一次性请求：以总谱模式打开（见 ViewScoreConvert.openAsFullScore）。 */
function takeScoreModeHandoff() {
  const want = window.__fufumidiScoreMode;
  if (!want) return;
  try { delete window.__fufumidiScoreMode; } catch (e) { window.__fufumidiScoreMode = ''; }
  if (want !== mode.value) { mode.value = want; changeMode(); }
}
onActivated(() => {
  takeScoreModeHandoff();
  // KeepAlive 重新激活：补渲染停用期间搁置的请求。是否需要重刻由 renderKeyOf
  // （含容器宽度）判定——宽度在停用期间变化时 key 失配自动重刻，未变化则复用缓存。
  pendingWhileDeactivated = false;
  // 恢复「谱面跟随播放」循环（停用期间已在 onDeactivated 中停掉，避免后台空转）
  if (!followRaf) followRaf = requestAnimationFrame(loop);
  nextTick(() => {
    // 需要重刻时推迟到 enter 过渡（0.28s）结束后，重刻的主线程阻塞不参与切页动画
    clearTimeout(activationTimer);
    activationTimer = setTimeout(scheduleRender, 320);
  });
});
// KeepAlive 保活期间停掉跟随循环，否则离开乐谱页后仍每帧 tickFollow
onDeactivated(() => { if (followRaf) { cancelAnimationFrame(followRaf); followRaf = 0; } });
onMounted(() => {
  window.addEventListener('fufu:appearance', refreshColors);
  takeScoreModeHandoff();
  clearTimeout(activationTimer);
  activationTimer = setTimeout(scheduleRender, 320);
  followRaf = requestAnimationFrame(loop);
  // 容器宽度变化（折叠侧边栏 / 隐藏播放栏 / 拖宽 / 窗口缩放 / 全屏）时重新按新宽度雕刻，
  // 避免谱面按旧宽度刻版后拥挤在左侧。rAF 合并 + >1px 阈值 + 防抖，防滚动条出现/消失造成振荡。
  let roW = 0, roTimer = 0, roPending = false;
  const dropRO = () => {
    cancelAnimationFrame(roPending);
    clearTimeout(roTimer);
  };
  const slot = () => {
    roPending = 0;
    const el = scrollEl.value;
    const w = el ? el.clientWidth : 0;
    // 是否重刻交给 renderKeyOf（含宽度）判定，这里不再强制失效——避免 RO 在
    // 切页重连时以瞬时宽度误判触发整页重刻（卡顿复发根因）
    if (w > 0 && Math.abs(w - roW) > 1) {
      roW = w;
      clearTimeout(roTimer);
      roTimer = setTimeout(scheduleRender, 120);
    }
  };
  resizeObserver = new ResizeObserver((entries) => {
    const el = scrollEl.value;
    if (!el) return;
    cancelAnimationFrame(roPending);
    roPending = requestAnimationFrame(slot);
  });
  if (scrollEl.value) resizeObserver.observe(scrollEl.value);
  _scoreRO = { dropRO, observe: () => { try { resizeObserver.observe(scrollEl.value); } catch (e) {} } };
});
onBeforeUnmount(() => {
  window.removeEventListener('fufu:appearance', refreshColors);
  clearTimeout(activationTimer);
  previewGeneration++;
  scoreVerovio?.destroy?.();
  scoreVerovio = null;
  cancelAnimationFrame(followRaf);
  if (renderRaf) cancelAnimationFrame(renderRaf);
  if (resizeObserver) { try { resizeObserver.disconnect(); } catch (e) {} resizeObserver = null; }
  if (_scoreRO) { try { _scoreRO.dropRO(); } catch (e) {} _scoreRO = null; }
});
</script>

<template>
  <div class="score-view">

    <div class="score-toolbar">
      <div class="score-field score-track">
        <span class="score-label">{{ t('乐谱轨道') }}</span>
        <span class="trk-sel">
          <span class="trk-dot" :style="{ background: (selTrack ? scoreColors[selTrackIdx] : 'var(--stone)') }"></span>
          <select class="select-input" :value="trackSel" @change="trackSel = $event.target.value" :disabled="!tracks.length || mode === 'score'" :title="mode === 'score' ? t('总谱模式显示全部声部') : ''">
            <option v-for="(tr, i) in tracks" :key="i" :value="i">{{ tr.name || (t('音轨 ') + (i + 1)) }}</option>
          </select>
        </span>
      </div>

      <div class="score-modes" role="tablist" :aria-label="t('乐谱')">
        <button v-for="m in ['staff','score','jianpu','guitar','bass']" :key="m" class="score-mode" :class="{ on: mode === m }" @click="mode = m; changeMode()">
          {{ { staff: t('五线谱'), score: t('总谱'), jianpu: t('简谱'), guitar: t('吉他六线谱'), bass: t('贝斯四线谱') }[m] }}
        </button>
        <select v-if="mode === 'jianpu'" class="select-input score-fontsize" :value="fontSz" @change="fontSz = parseInt($event.target.value, 10) || 22" :title="t('简谱字号')">
          <option :value="18">{{ t('简谱小') }}</option>
          <option :value="22">{{ t('简谱中') }}</option>
          <option :value="28">{{ t('简谱大') }}</option>
        </select>
      </div>

      <div class="score-actions">
        <button class="btn sm primary" @click="previewScore" :disabled="!isStaffLike || previewBusy" :title="t('分页预览')">
          <Icon name="eye" :size="14" />{{ previewBusy ? t('生成中…') : t('预览') }}
        </button>
        <button class="btn sm" @click="exportPdf()" :disabled="!isStaffLike || exporting" :title="t('将全部谱页导出为 PDF')">
          <Icon name="save" :size="14" />{{ t('导出') }} PDF
        </button>
        <span class="score-sep"></span>
        <button class="btn sm" :class="{ active: follow }" @click="follow = !follow" :title="t('跟随播放')">
          <Icon name="play2" :size="14" />{{ t('跟随播放') }}
        </button>
        <div class="score-pop-wrap">
          <button class="btn sm" @click="showOpts = !showOpts" :title="t('显示选项')">
            <Icon name="eye" :size="14" />{{ t('显示') }}
          </button>
          <Transition name="pop">
            <div v-if="showOpts" class="score-pop" @mouseleave="showOpts = false">
              <label><input type="checkbox" v-model="opts.simple" @change="changeMode()" />{{ t('简化记谱') }}</label>
              <label><input type="checkbox" v-model="opts.grid" @change="changeMode()" />{{ t('四分音符网格') }}</label>
              <label><input type="checkbox" v-model="opts.beam" @change="changeMode()" />{{ t('自动连线') }}</label>
              <label><input type="checkbox" v-model="opts.multi" @change="changeMode()" />{{ t('多轨显示') }}</label>
            </div>
          </Transition>
        </div>
        <span class="score-sep"></span>
        <button class="btn sm" @click="importMusicXML" :disabled="midiBusy" :title="t('导入 MusicXML 文件')"><Icon name="import" :size="14" />{{ t('导入') }}</button>
        <button class="btn sm" @click="exportMusicXML" :disabled="!song" :title="t('导出 MusicXML（整份总谱，每个声部一条 part）')"><Icon name="save" :size="14" />{{ t('XML') }}</button>
        <button class="btn sm" @click="openXmlBatch([state.currentId])" :disabled="!state.songs.length" :title="t('批量导出 MIDI / MusicXML')"><Icon name="save" :size="14" />{{ t('批量导出') }}</button>
        <button class="btn sm" @click="exportPartMusicXML" :disabled="!song" :title="t('导出当前声部的 MusicXML 分谱')"><Icon name="save" :size="14" />{{ t('分谱') }}</button>
        <button class="btn sm" @click="exportStaffPng" :disabled="!isStaffLike || exporting" :title="mode === 'score' ? t('导出总谱 PNG') : ''"><Icon name="save" :size="14" />{{ t('PNG') }}</button>
        <button class="btn sm" @click="openScoreSplit" :disabled="!isStaffLike || !song" :title="t('分屏查看乐谱并点击定位')"><Icon name="viz" :size="14" />{{ t('分屏') }}</button>
      </div>
    </div>

    <ExportCompatibility v-if="song" :song="song" format="score" />
    <ExportHistory />
    <div class="score-subbar">
      <span class="score-live"><span class="pulse" :class="{ on: state.playing }"></span><span>{{ status || defStatus }}</span></span>
      <span class="score-spacer"></span>
      <span class="score-zoom-label">{{ t('缩放') }}</span>
      <div class="zoom-fab">
        <button class="icon-btn" @click="setZoom(zoom - 0.1)" :title="t('缩小')"><Icon name="minus" :size="14" /></button>
        <span class="zf-pct">{{ Math.round(zoom * 100) }}%</span>
        <button class="icon-btn" @click="setZoom(zoom + 0.1)" :title="t('放大')"><Icon name="plus" :size="14" /></button>
      </div>
    </div>

    <div v-if="song" class="score-practice">
      <button class="btn sm" :disabled="!currentBar.index" @click="goToBar(currentBar.index)" :title="t('上一小节')">‹</button>
      <label>{{ t('小节') }}
        <input type="number" min="1" :max="meters.count" :value="currentBar.index+1"
          @change="goToBar($event.target.valueAsNumber); $event.target.value=currentBar.index+1"
          @keydown.enter="$event.target.blur()" />
      </label>
      <span>/ {{ meters.count }} · {{ currentBar.num }}/{{ currentBar.den }}</span>
      <button class="btn sm" :disabled="currentBar.index+1 >= meters.count" @click="goToBar(currentBar.index+2)" :title="t('下一小节')">›</button>
      <button class="btn sm" @click="selectBar">{{ t('选择') }} · {{ t('小节') }} {{ currentBar.index+1 }}</button>
      <template v-if="shared">
        <span>{{ midiToSec(song,shared.from).toFixed(2) }} – {{ midiToSec(song,shared.to).toFixed(2) }} s</span>
        <button class="btn sm" @click="loopSelection">{{ t('循环选区') }}</button>
        <button class="btn sm" @click="setWorkbenchRange(song,null)">{{ t('取消选区') }}</button>
      </template>
      <button class="btn sm" @click="loopBar">{{ t('循环本小节') }}</button>
      <button v-if="app.practice" class="btn sm active" @click="app.clearPracticeLoop()">{{ t('结束练习循环') }}</button>
      <template v-if="isStaffLike && pageCount">
        <span class="score-spacer"></span>
        <button class="btn sm" :aria-pressed="paged" :class="{active:paged}" @click="paged=!paged">{{ paged ? t('分页阅读') : t('连续滚动') }}</button>
        <button v-if="paged" class="btn sm" :disabled="!page" @click="browsePage(-1)">{{ t('上一页') }}</button>
        <span>{{ page+1 }} / {{ pageCount }}</span>
        <button v-if="paged" class="btn sm" :disabled="page+1>=pageCount" @click="browsePage(1)">{{ t('下一页') }}</button>
      </template>
    </div>
    <div class="score-scroll" ref="scrollEl">
      <div ref="scoreEl" id="abcScore" v-show="isStaffLike" @click="onScoreClick" @dblclick="openEditorAtTick"></div>
      <div v-if="mode === 'jianpu'" @click="onScoreClick" @dblclick="openEditorAtTick">
        <div v-for="b in jianpuBlocks" :key="b.ti" class="score-block">
          <div class="score-block-name"><span class="trk-dot" :style="{ background:scoreColors[b.ti] }"></span> {{ b.name }}</div>
          <div v-if="b.error" class="score-empty">{{ b.error }}</div>
          <template v-else>
            <div v-if="b.truncated" class="score-empty" style="padding:8px">{{ t('该轨道音符过多') }}{{ t('（') }}{{ b.total }}{{ t('），') }}{{ t('简谱仅显示前') }} {{ b.max }} {{ t('个音符') }}</div>
            <div class="jianpu" :data-ti="b.ti" :style="{ fontSize: fontSz + 'px' }">
              <span v-for="(c, i) in b.cells" :key="i" class="jp-cell" :data-ni="i" :data-tick="c.start">
                <span class="jp-note" :class="c.cls">{{ c.acc }}{{ c.num }}{{ c.dots }}</span>
                <span v-if="c.dash" class="jp-dash">{{ c.dash }}</span>
              </span>
            </div>
          </template>
        </div>
      </div>
      <div v-if="mode === 'guitar' || mode === 'bass'">
        <div v-for="b in tabBlocks" :key="b.ti" class="score-block">
          <div class="score-block-name"><span class="trk-dot" :style="{ background:scoreColors[b.ti] }"></span> {{ b.name }}</div>
          <div v-if="b.error" class="score-empty">{{ b.error }}</div>
          <template v-else>
            <div class="score-empty" style="padding:6px">{{ t('自动把位（按音高就近排布，可编辑视图调整音高）') }} · {{ b.placed }} {{ t('音') }}</div>
            <div class="tab-sys">
              <div v-for="(sys, si) in b.systems" :key="si" class="tab-sys-block">
                <div v-for="(l, li) in sys" :key="li" class="tab-line">{{ l }}</div>
              </div>
            </div>
          </template>
        </div>
      </div>
    </div>

    <div class="score-legend">
      <span class="lg-item"><span class="dot" style="background:var(--data-3)"></span>{{ t('正在播放音符') }}</span>
      <span class="lg-item"><span class="dot" style="background:var(--accent)"></span>{{ t('升降号自动按调号判定') }}</span>
    </div>

    <Transition name="ov">
      <div v-if="previewOpen" class="pv-overlay" @click.self="previewOpen = false">
      <div class="pv-card pv-viewer-card">
        <div class="pv-head">
          <div class="pv-title"><b>{{ t('乐谱分页预览') }}</b><small v-if="previewPages.length">{{ previewIdx + 1 }} / {{ previewPages.length }}</small></div>
          <div class="pv-head-actions">
            <button class="btn sm" :disabled="exporting || !previewPages.length" @click="exportPdf(false, true)">PDF</button>
            <button class="btn sm primary" :disabled="exporting || !previewPages.length" @click="exportPdf(true, true)">{{ t('打印乐谱') }}</button>
            <button v-if="previewPages.length > 1" class="btn sm ghost" @click="previewStep(-1)" :disabled="previewIdx === 0">{{ t('上一页') }}</button>
            <button v-if="previewPages.length > 1" class="btn sm ghost" @click="previewStep(1)" :disabled="previewIdx >= previewPages.length - 1">{{ t('下一页') }}</button>
            <button class="icon-btn" @click="previewOpen = false" :title="t('关闭')"><Icon name="plus" :size="14" style="transform:rotate(45deg)" /></button>
          </div>
        </div>
        <div class="pv-body">
          <div v-if="previewBusy" class="score-empty">{{ t('正在生成预览…') }}</div>
          <div v-else-if="!previewPages.length" class="score-empty">{{ t('没有可预览的乐谱页') }}</div>
          <div v-else class="pv-viewer">
            <button class="pv-arrow" :disabled="previewIdx === 0" @click="previewStep(-1)" :title="t('上一页')"><Icon name="back" :size="18" /></button>
            <div class="pv-paper"><img :src="previewPages[previewIdx]" alt="score page" /></div>
            <button class="pv-arrow" :disabled="previewIdx >= previewPages.length - 1" @click="previewStep(1)" :title="t('下一页')"><Icon name="forward" :size="18" /></button>
          </div>
        </div>
        <div v-if="previewPages.length > 1" class="pv-thumbs">
          <button v-for="(p, i) in previewPages" :key="i" class="pv-thumb" :class="{ on: i === previewIdx }" @click="previewIdx = i">
            <img :src="p" alt="" /><span>{{ i + 1 }}</span>
          </button>
        </div>
      </div>
      </div>
    </Transition>

    <Transition name="ov">
      <div v-if="splitOpen" class="pv-overlay" @click.self="splitOpen = false">
      <div class="pv-card">
        <div class="pv-head">
          <b>{{ t('乐谱分屏') }}</b>
          <button class="icon-btn" @click="splitOpen = false" :title="t('关闭')"><Icon name="plus" :size="14" style="transform:rotate(45deg)" /></button>
        </div>
        <div ref="splitContent" class="split-body"></div>
      </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.score-view { display: flex; flex-direction: column; height: 100%; background: var(--canvas); }
.score-toolbar {
  position: relative;           /* .score-pop 的定位基准（否则会跑到窗口右上角） */
  display: flex; align-items: center; gap: var(--sp-2);
  padding: 8px 14px; border-bottom: 1px solid var(--hairline);
  flex-wrap: nowrap; overflow-x: auto; flex: none;
}
.tb-label { font-size: var(--fs-sm); color: var(--stone); font-weight: 600; }
.trk-sel { display: inline-flex; align-items: center; gap: var(--sp-2); }
.trk-dot { display:inline-block; width: 9px; height: 9px; border-radius: 50%; flex: none; }
.sep { width: 1px; height: 20px; background: var(--hairline); margin: 0 2px; }
.tb-status { display: inline-flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-sm); color: var(--steel); min-width: 0; }
.tb-status .pulse { width: 7px; height: 7px; border-radius: 50%; background: var(--stone); flex: none; }
.tb-status .pulse.on { background: var(--success-text); box-shadow: 0 0 0 0 rgba(27,166,115,.5); animation: pulse 1.4s var(--ease-in-out) infinite; }
@keyframes pulse { 0% { box-shadow: 0 0 0 0 rgba(27,166,115,.5); } 70% { box-shadow: 0 0 0 6px rgba(27,166,115,0); } 100% { box-shadow: 0 0 0 0 rgba(27,166,115,0); } }
.zoom-fab { display: inline-flex; align-items: center; gap: 2px; }
.zf-pct { font-size: var(--fs-xs); color: var(--stone); min-width: 40px; text-align: center; font-variant-numeric: tabular-nums; }
.score-pop {
  position: absolute; top: calc(100% + 6px); right: 10px; z-index: var(--z-ctx);
  background: var(--canvas); border: 1px solid var(--hairline);
  border-radius: var(--r-md); box-shadow: var(--shadow);
  padding: 10px 12px; display: flex; flex-direction: column; gap: var(--sp-2);
  font-size: var(--fs-md); color: var(--ink); min-width: 140px;
}
.score-pop label { display: flex; align-items: center; gap: var(--sp-2); cursor: pointer; }
.score-pop input { accent-color: var(--ink); }
/* 显示选项下拉开合动画 */
.pop-enter-active, .pop-leave-active { transition: opacity var(--motion-fast) var(--ease-out), transform var(--motion-base) var(--ease-spring); transform-origin: top right; }
.pop-enter-from, .pop-leave-to { opacity: 0; transform: scale(.96) translateY(-5px); }

.score-scroll { flex: 1; overflow: auto; padding: 6px 10px 20px; scrollbar-gutter: stable; }
.score-block { margin-bottom: 14px; border-bottom: 1px dashed var(--hairline); padding-bottom: 8px; }
.score-block-name { font-size: var(--fs-sm); color: var(--stone); margin-bottom: 4px; }

.score-empty { color: var(--stone); font-size: var(--fs-md); padding: 18px 12px; line-height: 1.8; text-align: center; }
.jianpu { display: block; padding: 14px 8px; line-height: 2; color: var(--ink); }
.jp-cell { cursor: pointer; display: inline-block; margin: 2px 8px; white-space: nowrap; }
.jp-note { font-weight: 700; color: var(--t-err); }
.jp-long::after { content: ' —'; color: var(--stone); }
.jp-half::after { content: ' -'; color: var(--stone); }
.jp-8 { text-decoration: underline; }
.jp-16 { text-decoration: underline double; }
.jp-dash { color: var(--stone); font-size: var(--fs-lg); margin-left: 4px; }
.tab-sys { display: flex; flex-direction: column; gap: var(--sp-4); padding: 12px 8px; }
.tab-line { font-family: var(--mono); font-size: var(--fs-md); line-height: 1.55; white-space: pre; overflow-x: auto; color: var(--steel); padding: 1px 0; }

.score-legend {
  display: flex; gap: var(--sp-4); flex-wrap: wrap; align-items: center;
  padding: 8px 14px; border-top: 1px solid var(--hairline);
  font-size: var(--fs-xs); color: var(--stone); flex: none;
}
.lg-item { display: inline-flex; align-items: center; gap: var(--sp-2); }
.lg-item .dot { width: 7px; height: 7px; border-radius: 50%; }

/* Verovio 五线谱：强制使用主题文字色，避免深色主题下黑音符融入背景 */
.score-practice { display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-2); padding:var(--sp-1) 0; color:var(--text2); font-size:var(--fs-sm); }
.score-practice input { width:72px; color:var(--text); background:var(--surface); border:1px solid var(--hairline); border-radius:var(--r-sm); }
:deep(#abcScore .score-sheet > svg) { display:block; max-width:100%; height:auto; margin:0 auto; }
:deep(#abcScore .sheet-hidden) { visibility:hidden; overflow:hidden; height:0; }
:deep(#abcScore [data-tick]) { cursor:pointer; }
:deep(#abcScore) { color: var(--ink) !important; background: transparent; }
:deep(#abcScore svg) { color: var(--ink) !important; }
:deep(#abcScore svg svg) { color: var(--ink) !important; }
:deep(#abcScore svg *) {
  stroke: currentColor !important;
  fill: currentColor !important;
}
:deep(#abcScore .fu-play *) { fill: var(--t-warn) !important; stroke: var(--t-warn) !important; }
:deep(#abcScore .fu-play .abcjs-notehead) { stroke: var(--t-stage) !important;   /* 琥珀底上的反相墨色：浅色档 data-3 是深琥珀 */ stroke-width: 2 !important; }
:deep(#abcScore .fu-play .abcjs-stem) { stroke: var(--t-warn) !important; stroke-width: 2.2 !important; }
/* 简谱跟随播放高亮（HTML 渲染模式） */
.jp-note.fu-play { background: var(--data-3) !important; color: var(--t-stage) !important; border-radius: var(--r-sm); box-shadow: 0 0 0 2px rgba(255, 216, 102, 0.35); }
:deep(#abcScore .abcjs-note) { cursor: pointer; }
:deep(#abcScore svg .abcjs-ending) { display: none; }
:deep(#abcScore.fu-grid) { background-image: repeating-linear-gradient(to right, var(--hairline) 0 1px, transparent 1px var(--fu-beatw, 56px)); }

/* 分页预览弹窗 */
.pv-overlay {
  position: fixed; inset: 0; z-index: var(--z-modal);
  background: rgba(10, 10, 10, 0.28);
  display: flex; align-items: center; justify-content: center;
  padding: 30px;
}
.pv-card {
  width: 780px; max-width: 96vw; max-height: 88vh;
  background: var(--canvas); border: 1px solid var(--hairline);
  border-radius: var(--r-lg); box-shadow: var(--shadow-lg);
  display: flex; flex-direction: column; overflow: hidden;
}
.pv-head {
  display: flex; align-items: center; justify-content: space-between;
  padding: 12px 16px; border-bottom: 1px solid var(--hairline);
  font-size: var(--fs-lg); font-weight: 700; color: var(--ink);
  flex: none;
}
.pv-body { flex: 1; overflow-y: auto; padding: 14px 16px; display: flex; flex-direction: column; gap: var(--sp-4); }
.pv-page { border: 1px solid var(--hairline); border-radius: var(--r-md); overflow: hidden; }
.pv-page-name { font-size: var(--fs-xs); color: var(--stone); padding: 5px 10px; border-bottom: 1px solid var(--hairline); }
.pv-page img { width: 100%; display: block; background: var(--canvas); }
.split-body { flex: 1; overflow: auto; padding: 14px 16px; }
.split-body svg { max-width: 100%; display: block; margin: 0 auto; background: var(--canvas); }

/* ===== 6.2.0 乐谱页重排：页头 / 模式 / 动作 / 谱面 ===== */
.score-view { display: flex; flex-direction: column; height: 100%; gap: var(--sp-3); padding: 12px 16px 10px; background: transparent; min-height: 0; }
.score-head { display: flex; align-items: center; gap: var(--sp-4); padding: 15px 18px; border: 1px solid var(--hairline); border-radius: var(--r-lg); background: linear-gradient(120deg, color-mix(in srgb, var(--accent-sapphire) 15%, var(--surface)), color-mix(in srgb, var(--accent-sky) 5%, var(--surface)) 58%, var(--surface)); box-shadow: var(--shadow-sm); flex: none; }
.score-emblem { width: 46px; height: 46px; flex: none; border-radius: var(--r-lg); display: grid; place-items: center; color: var(--accent-sky); background: color-mix(in srgb, var(--accent-sky) 12%, transparent); border: 1px solid color-mix(in srgb, var(--accent-sky) 24%, transparent); }
.score-head-copy { min-width: 0; flex: 1; }
.score-kicker { font-size: var(--fs-xs); letter-spacing: .16em; color: var(--accent-sky); margin-bottom: 1px; }
.score-title-row { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.score-title-row h1 { margin: 0; font-size: var(--fs-xl); line-height: 1.2; color: var(--text); }
.score-mode-badge { padding: 1px 8px; border-radius: var(--r-pill); border: 1px solid color-mix(in srgb, var(--accent-sky) 30%, transparent); color: var(--accent-sky); background: color-mix(in srgb, var(--accent-sky) 8%, transparent); font-size: var(--fs-xs); }
.score-badge-soft { padding: 1px 8px; border-radius: var(--r-pill); border: 1px solid var(--hairline); color: var(--text3); font-size: var(--fs-xs); }
.score-head-copy p { margin: 3px 0 0; color: var(--text2); font-size: var(--fs-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.score-head-actions { display: flex; align-items: center; gap: var(--sp-2); flex: none; }
.score-toolbar { position: relative; display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; padding: 8px 10px; border: 1px solid var(--hairline); border-radius: var(--r-lg); background: color-mix(in srgb, var(--surface) 72%, transparent); flex: none; }
.score-field { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; }
.score-label { font-size: var(--fs-xs); color: var(--text3); white-space: nowrap; }
.score-track .select-input { min-width: 150px; max-width: 220px; }
.score-modes { display: flex; align-items: center; gap: 2px; padding: 3px; border: 1px solid var(--hairline); border-radius: var(--r-pill); background: color-mix(in srgb, var(--canvas) 45%, transparent); }
.score-mode { border: 0; background: transparent; color: var(--text2); padding: 5px 10px; border-radius: var(--r-pill); font-size: var(--fs-sm); cursor: pointer; white-space: nowrap; }
.score-mode:hover { color: var(--text); background: color-mix(in srgb, var(--accent-sky) 8%, transparent); }
.score-mode.on { color: var(--text); background: color-mix(in srgb, var(--accent-sapphire) 24%, var(--surface)); font-weight: 600; }
.score-fontsize { height: 28px; margin-left: 4px; width: 88px; }
.score-actions { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; margin-left: auto; }
.score-pop-wrap { position: relative; }
.score-sep { width: 1px; height: 20px; background: var(--hairline); margin: 0 2px; }
.score-subbar { display: flex; align-items: center; gap: var(--sp-2); padding: 0 4px; flex: none; min-height: 28px; }
.score-live { display: inline-flex; align-items: center; gap: var(--sp-2); min-width: 0; color: var(--text2); font-size: var(--fs-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.score-live .pulse { width: 7px; height: 7px; border-radius: 50%; background: var(--text3); flex: none; }
.score-live .pulse.on { background: var(--success-text); animation: pulse 1.4s var(--ease-in-out) infinite; }
.score-spacer { flex: 1; }
.score-zoom-label { font-size: var(--fs-xs); color: var(--text3); }
.zoom-fab { display: inline-flex; align-items: center; gap: 1px; padding: 2px; border: 1px solid var(--hairline); border-radius: var(--r-pill); background: color-mix(in srgb, var(--surface) 65%, transparent); }
.zf-pct { min-width: 42px; text-align: center; color: var(--text2); font-family: var(--font-num); font-size: var(--fs-xs); }
.score-scroll { flex: 1; min-height: 0; overflow: auto; margin: 0; padding: 14px 18px 24px; border: 1px solid var(--hairline); border-radius: var(--r-lg); background: color-mix(in srgb, var(--canvas) 58%, transparent); scrollbar-gutter: stable; }
.score-scroll #abcScore { max-width: 100%; }
.score-legend { display: flex; gap: var(--sp-4); flex-wrap: wrap; align-items: center; padding: 8px 12px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: color-mix(in srgb, var(--surface) 52%, transparent); font-size: var(--fs-xs); color: var(--text3); flex: none; }
.score-legend .lg-item { display: inline-flex; align-items: center; gap: var(--sp-2); }
.score-legend .dot { width: 7px; height: 7px; border-radius: 50%; }
.score-pop { right: 0; top: calc(100% + 6px); min-width: 160px; }
.score-pop-wrap .score-pop { position: absolute; }
.btn.sm.active { border-color: color-mix(in srgb, var(--accent-sky) 38%, var(--hairline)); color: var(--accent-sky); background: color-mix(in srgb, var(--accent-sky) 8%, transparent); }
@media (max-width: 1050px) {
  .score-head { align-items: flex-start; }
  .score-head-actions { flex-wrap: wrap; }
  .score-actions { margin-left: 0; }
  .score-track .select-input { max-width: 160px; }
}


/* 乐谱分页预览：单页查看 + 缩略图条 */
.pv-viewer-card { width: min(1080px, 96vw); max-height: 92vh; }
.pv-title { display: flex; align-items: baseline; gap: var(--sp-2); min-width: 0; }
.pv-title small { color: var(--text3); font-family: var(--font-num); font-size: var(--fs-xs); }
.pv-head-actions { display: flex; align-items: center; gap: var(--sp-2); }
.pv-viewer { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; gap: var(--sp-2); padding: 14px 8px; background: color-mix(in srgb, var(--canvas) 60%, transparent); border-radius: var(--r-md); }
.pv-paper { flex: 1; min-width: 0; height: 100%; max-height: 66vh; display: flex; align-items: center; justify-content: center; overflow: auto; background: #fff; border-radius: var(--r-sm); box-shadow: 0 10px 30px rgba(0,0,0,.18); padding: 10px; } /* ui-tokens-allow 分页预览纸面（导出所见即所得，固定纸白） */
.pv-paper img { max-width: 100%; max-height: 64vh; width: auto; height: auto; object-fit: contain; display: block; }
.pv-arrow { flex: none; width: 34px; height: 46px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: color-mix(in srgb, var(--surface) 80%, transparent); color: var(--text2); display: grid; place-items: center; cursor: pointer; }
.pv-arrow:hover:not(:disabled) { color: var(--accent-sky); border-color: color-mix(in srgb, var(--accent-sky) 35%, var(--hairline)); }
.pv-arrow:disabled { opacity: .3; cursor: default; }
.pv-thumbs { flex: none; display: flex; gap: var(--sp-2); overflow-x: auto; padding: 8px 2px 2px; }
.pv-thumb { position: relative; width: 74px; height: 100px; flex: none; padding: 0; border: 1px solid var(--hairline); border-radius: var(--r-sm); overflow: hidden; background: #fff; cursor: pointer; opacity: .72; } /* ui-tokens-allow 缩略图纸面 */
.pv-thumb.on { border-color: var(--accent-sky); opacity: 1; box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent-sky) 35%, transparent); }
.pv-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.pv-thumb span { position: absolute; right: 3px; bottom: 3px; min-width: 16px; height: 16px; line-height: 16px; border-radius: var(--r-sm); background: color-mix(in srgb, var(--canvas) 72%, transparent); color: var(--text2); font: var(--fs-xs) var(--font-num); text-align: center; }

</style>
