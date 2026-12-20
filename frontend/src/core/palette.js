/* ============================================================
   FuFumidi · 调色板常量（M2）
   ============================================================
   为什么单独一个文件：重构前有 27 个 .vue 在 <script> 里各抄一份彩虹
   （共 289 处十六进制字面值），于是"改一个颜色要翻 27 个文件"，
   而且主题切换时画布/图表里的颜色不跟着变。

   现在分两类：
   ① **能读主题的一律读主题**：轨道色 cssVar('--track-N')、元素色 cssVar('--data-N')、
      语义色 cssVar('--t-ok') … —— 运行时光标落在 documentElement 上（core/theme.js 写入），
      深浅色切换立即生效，不需要重载。
   ② **必须写死的兜底**（主题还没应用时的首帧、离屏画布）→ 放在本文件的 RAMP 里。
      全仓库**只有这里**允许出现画布用色的字面值，scripts/check-ui-tokens.mjs 会守这条线。
   ============================================================ */

/** 读主题变量（documentElement 上的内联样式，即 core/theme.js 的产物）。 */
import { themeEpoch, activeTrackColors } from './theme.js';
export { activeTrackColors, setActiveTrackColors } from './theme.js';
// Black picture during gaps must match the encoded video regardless of theme.
export const VIDEO_BLACK = '#000';

// The sky, horizon, key light and two shore layers form the background of each
// original scene. The game renders on dark artwork under either shell theme.
export const RHYTHM_SCENES = {
  sky:['#1a5893','#6ac5e2','#ffdfa0','#104875','#0c2e5b'],
  sail:['#15578c','#2daacd','#ffce8c','#10568a','#102d55'],
  rain:['#242853','#6979ac','#f7bda4','#363f75','#181d45'],
  night:['#0d1c44','#324079','#e79387','#1c4471','#131835'],
  citrus:['#692b59','#eb7859','#ffe49c','#733d61','#222e59'],
  glass:['#213882','#8389e3','#ffcfeb','#404994','#202556'],
  reed:['#124150','#389892','#ffda93','#216169','#0b3746'],
  pixel:['#20204e','#8c52bf','#ffa760','#3a3e9e','#1c2059'],
  radio:['#3b2561','#cb4e82','#ffa980','#623064','#271641'],
  beam:['#13274e','#387baf','#ffdb8c','#234874','#0d2449'],
  storm:['#0e163c','#37689b','#a2fafb','#0e4463','#0d1843'],
  tide:['#102665','#266ac1','#ffcf80','#264985','#0c2053']
};
export const RHYTHM_INK = {
  sailLight:'#fff3d4', sailShade:'#e9f7ff', stone:'#f4f3e9', tower:'#e6e6ff',
  frost:'#89cde966', snow:'#e5faff', star:'#fffbe7ab', cloud:'#fff4ee28',
  reflection:'#dbffff38', shell:'#f3d6bd', rain:'#c1faff61', cyan:'#70f1ff',
  gold:'#ffd275', ice:'#eefaff', laneA:'#83d8ff', laneB:'#85fff2',
  laneC:'#9dafff', laneD:'#ffc7e4', coat:'#152949', coatLight:'#254475',
  body:'#142e5c', fold:'#234e8a', shadeTop:'#06162cbf', shadeMid:'#07183847',
  shadeBottom:'#051128ea', laneShade:'#04132876', laneTint:'#0d214b82', edge:'#c1e0ff45',
  bar:'#e8faff1c', minorBar:'#e8faff4d', ink:'#0a2544', miss:'#ff8c9d',
  ghost:'#de9cff',
};
export const PALETTES = {
  auto:[],
  vivid:['#3485ed','#f27242','#20ad91','#de55ad','#8755ef','#d2a31e','#159fc8','#df4857'],
  muted:['#5184aa','#b1786f','#498d83','#a66e99','#8476ad','#b08e48','#43899b','#b36281'],
  distinct:['#0072b2','#e69f00','#009e73','#cc79a7','#56b4e9','#d55e00','#c4ae00','#888888'],
};

/* ↑ 本文件是全仓库唯一允许出现画布/图表颜色字面值的地方（scripts/check-ui-tokens.mjs 守着这条线）。 */

export function cssVar(name, fallback = '') {
  try {
    if (typeof document === 'undefined') return fallback;
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  } catch (e) { return fallback; }
}

/* 逐帧/逐音符读取主题色 —— 带纪元缓存。
   为什么需要它：画布代码里 g.fillStyle = '#3daeff' 这类字面值有 170 处，
   直接换成 getComputedStyle 会在热循环里每次查询样式；缓存后同一主题内只查一次，
   applyTheme 一跑（epoch +1）自动失效。这是"画布颜色跟着主题走"的关键一步。 */
const _cache = new Map();
export function themeColor(name, fallback = '') {
  let epoch = 0;
  try { epoch = themeEpoch(); } catch (e) { epoch = 0; }
  const key = epoch + '|' + name;
  if (_cache.has(key)) return _cache.get(key);
  const v = cssVar(name, fallback);
  _cache.set(key, v);
  return v;
}

/* 八轨色：与 core/theme.js 浅色档的 --track-* 一致，仅在主题未就绪时兜底 */
export const TRACK_FALLBACK = ['#3b82f6', '#14b8a6', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#06b6d4', '#ec4899'];

/* 七元素数据色：与 --data-1..7（深色档）一致，仅兜底 */
export const DATA_FALLBACK = ['#ff5530', '#ffb340', '#ffe066', '#3ecf8e', '#5ac8fa', '#7c6cff', '#ea5ec1'];

/* 波形/迷你卷帘用的十色序列：ViewConvert 与 ViewEdit 曾经各写一份（逐字节相同） */
export const VIEW_TRACK_RAMP = ['#ff5530', '#ea5ec1', '#1456f0', '#a855f7', '#3daeff', '#1ba673', '#3b82f6', '#f59e0b', '#d45656', '#17437d'];

/* 歌手/声库轨色（8 色）：原先只写在 stores/singer.ts 里 */
export const SINGER_TRACK_RAMP = ['#3d8bfd', '#ff7a45', '#36b37e', '#b37feb', '#f2b705', '#22b8cf', '#f06595', '#7f8c8d'];

/* 色觉障碍友好的定性配色（Okabe-Ito 系，8 色）：stores/singer.ts 的可访问性备选轨色。
   对红绿色盲仍可分辨，明度也拉开了 —— 着色按轨号取模时不会两轨糊在一起。 */
export const SINGER_TRACK_PALETTE_CB = ['#0072B2', '#D55E00', '#009E73', '#CC79A7', '#E69F00', '#56B4E9', '#F0E442', '#000000'];

/* 视效面板的四支起手色：左右手 / 力度低高。面板里可改，这里只是初值。
   原先直接写在 ViewViz.vue 的 setFxAny 调用里 —— 那是"用户数据"和"设计常量"混在一起。 */
export const FX_DEFAULT_COLORS = { handL: '#4f8dff', handR: '#ff7a3d', velLow: '#2f6fd0', velHigh: '#ff5530' };

/* 对比/评分图表用的五色序列 */
export const CHART_RAMP = ['#5ac8fa', '#ff9f0a', '#bf5af2', '#30d158', '#ff453a'];

/** 轨道色（8 档，读 --track-1..8） */
export function trackPalette() {
  if (activeTrackColors().length) return activeTrackColors().slice();
  return TRACK_FALLBACK.map((c, i) => cssVar('--track-' + (i + 1), c));
}

/**
 * 单条轨道的标识色 —— **全仓库唯一入口**。
 * 按轨序取 --track-1..8（跟随深浅主题），越界按 8 取模回绕（负数也回绕）。
 *
 * 为什么不能直接用 TRACK_COLORS / VIEW_TRACK_RAMP：那是 10 色固定序列，顺序与 --track-*
 * 完全不同，同一条轨在卷帘（读主题）与混音台 / 分析页（读 10 色序列）会得到两种颜色
 * —— GitHub issue #39 的根因（drum 轨 index 4：红 vs 天蓝；Voice index 3：土黄 vs 紫）。
 * 凡「这条轨是什么颜色」一律走这里；10 色序列只留给波形/视频导出这类固定画布场景。
 */
const TRACK_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
function hashSeed(seed) {
  const str = String(seed == null ? '' : seed);
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) % 360;
}
function canvasIsDark() {
  const c = cssVar('--canvas', '#ffffff').trim();
  const m = c.match(/^#([0-9a-f]{6})$/i);
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const lum = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  return lum < 0.42;
}
/**
 * 轨道标识色：不再按 8 色循环。用稳定 seed + 黄金角生成高分离度色相，
 * 并在深浅主题上使用不同明度；同一曲目的颜色稳定，不同曲目有不同起点。
 * opts: { total, seed, dark }
 */
export function trackColor(i, opts = {}) {
  const idx = Math.max(0, Math.trunc(Number(i) || 0));
  const custom = activeTrackColors();
  if (custom.length) return custom[idx % custom.length];
  const total = Math.max(1, Math.trunc(Number(opts.total) || 8));
  const base = hashSeed(opts.seed == null ? '' : opts.seed);
  const hue = (base + idx * 137.508 + Math.floor(idx / 24) * 11) % 360;
  const dark = opts.dark == null ? canvasIsDark() : !!opts.dark;
  // 前 24 轨用同一明度带保证色相可辨；之后交替明度，避免再次回到前 24 色。
  const band = Math.floor(idx / 24) % 2;
  const lum = dark ? (band ? 72 : 62) : (band ? 57 : 45);
  const sat = dark ? 68 : 72;
  return 'hsl(' + Math.round(hue) + ', ' + sat + '%, ' + lum + '%)';
}
/** 自定义色优先；非法色回退自动色。 */
export function trackColorOf(track, index, opts = {}) {
  const own = track && typeof track.color === 'string' ? track.color.trim() : '';
  if (own && TRACK_COLOR_RE.test(own)) return own;
  return trackColor(index, opts);
}
// 混音台保留通道与音量状态，只刷新已打开曲目的显示色。单轨指定颜色仍优先。
export function refreshTrackColors(item, mixer) {
  const tracks = item?.song?.tracks;
  if (!Array.isArray(tracks) || !Array.isArray(mixer)) return;
  const opts = { total: tracks.length, seed: item.song.name || item.name || '' };
  for (const row of mixer) {
    if (tracks[row.index]) row.color = trackColorOf(tracks[row.index], row.index, opts);
  }
}

/** 检查器色板的内联预设（深浅主题都能读）。 */
export const TRACK_COLOR_PRESETS = [
  '#2f6fed', '#e25822', '#0f9d76', '#c026d3', '#e0b000', '#7c3aed',
  '#0891b2', '#dc2626', '#65a30d', '#db2777', '#0d9488', '#a21caf',
  '#475569', '#b45309', '#15803d', '#be123c'
];

/** 元素数据色（7 档，读 --data-1..7） */
export function dataPalette() {
  return DATA_FALLBACK.map((c, i) => cssVar('--data-' + (i + 1), c));
}

/** 语义色：ok / warn / err / info —— 图表里标状态时用，别再用 #22c55e 这类字面值 */
export function semPalette() {
  return {
    ok: cssVar('--t-ok', '#3ecf8e'),
    warn: cssVar('--t-warn', '#ffb340'),
    err: cssVar('--t-err', '#ff6b6b'),
    info: cssVar('--t-info', '#5ac8fa'),
  };
}
