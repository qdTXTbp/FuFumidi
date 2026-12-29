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
// Artwork inks for the six editable stage presets. UI chrome uses the active app theme.
export const RHYTHM_STAGE_COLORS = [
  ['#061e43','#184a73','#78eaff','#c2b5ff','#eef9ff'],
  ['#161133','#382865','#c0dbff','#ebaaff','#f4edff'],
  ['#351d21','#77442d','#ffe5ba','#ffd16b','#fff4d4'],
  ['#4d395b','#b8748f','#a7e4ff','#ffd4e9','#fffaff'],
  ['#090c1a','#1b203e','#51ffba','#ff63ad','#edfff9'],
  ['#19283e','#385876','#dbf6ff','#ffddad','#fff8de'],
  ['#0a2430','#0e5f48','#9ffad1','#ffefa4','#faffee'],
  ['#3b2116','#a46536','#f5bc68','#ffeec5','#fffbdf'],
  ['#321e42','#963856','#ffbbca','#ffdf92','#fff0f0'],
  ['#073b40','#4e7962','#a9edec','#e3ffd0','#f5fffb'],
  ['#26112b','#632047','#ffa69f','#ffe6bc','#fff1d5'],
  ['#042842','#126193','#8be6ff','#a3ffe4','#e7fcff'],
  ['#132b50','#3a7592','#baecff','#d6e2ff','#f6fbff'],
  ['#042147','#23557b','#ffe693','#9eefff','#fff9e2'],
  ['#0b2523','#16795c','#76fadf','#e3ff96','#eefff0'],
  ['#401927','#aa4939','#ff945b','#ffe998','#fff0db'],
  ['#110e36','#622db6','#c3adff','#f3a5ff','#f4efff'],
  ['#290a21','#a12830','#ff666e','#ffbe83','#fff6d5'],
  ['#24223a','#604871','#b1edff','#f6ceff','#edf6ff'],
  ['#080f30','#193c62','#90e8ff','#ff8ed3','#f0faff'],
  ['#191a42','#3e4f8b','#e4cbff','#a8f3fe','#fffad9'],
  ['#0b272c','#23613f','#a2eaa2','#fbe697','#fff4c8'],
  ['#1a0c28','#542758','#ff9745','#db9dff','#fff5cc'],
  ['#143446','#3a6571','#90f1ff','#b1f6d9','#f2fffa'],
  ['#111838','#454680','#eff8ff','#eeccfb','#fff7ef']
];
export const RHYTHM_INK = {
  missCore:'#d25755', missRing:'#ff967f', missText:'#ff6d60', noteWhite:'#fffefa',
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

// Concert hall, painted in code and independent of the download catalogue.
export const RECITAL_HALL = Object.freeze({
  vault:'#080e27', sky:'#11254d', air:'#293f75', haze:'#8578a6', rose:'#f0ac9c', azure:'#5fa6cc',
  gold:'#ffd890', dark:'#080f25', metal:'#85664c', stone:'#182848', drape:'#162a61', pearl:'#fff2cf',
});
// Single-ink sleeves. These keys also identify existing catalogue entries.
export const RHYTHM_SLEEVE_COLORS = Object.freeze({
  sky:'#345db2', sail:'#167466', rain:'#8e4679', night:'#4c50ae', citrus:'#b54b38',
  glass:'#7851a5', reed:'#32744e', pixel:'#ad3f68', radio:'#286582', beam:'#995f20',
  storm:'#495876', tide:'#14748a', polar:'#5b468d', garden:'#65742f', orbit:'#944450',
  feather:'#9a4e28', chapel:'#446b9b', serpent:'#27635b', harp:'#954985', carnival:'#9e3e55'
});

// Vinyl sleeves and music library.
export const RHYTHM_LIBRARY = Object.freeze({
  ink:'#171322', mid:'#34305e', violet:'#665699', iris:'#bca4e6', blush:'#f6cbd4',
  grain:'#070812', plum:'#453050', record:'#181621', groove:'#59566a',
  cream:'#fff6e8', parchment:'#f2e2bf', tobacco:'#653237', clay:'#9f4d50',
  lemon:'#ffdf74', honey:'#ffbd52', coral:'#ff656f', ember:'#f79058', charcoal:'#33364c',
  turquoise:'#49cbd4', surf:'#8ae8ee', mint:'#7be8cb', sage:'#438c86', spruce:'#194963',
  steel:'#406599', ocean:'#326ab2', bay:'#279dc3', evening:'#788cda', teal:'#1b6a88',
  sky:'#67b4f4', peach:'#ffb28e', purple:'#7048ad', petal:'#ffc4da', lilac:'#cba8fd',
  midnight:'#101535', mauve:'#9f80b8', rose:'#d2628c', brass:'#ae7745', sand:'#ffe8ac',
});

// Canopy, skyline, ground, taps, holds, beams and highlights.
export const RHYTHM_CONCERT_COLORS = [
  ['#21161b','#452546','#ff91c7','#a75afa','#e53383','#ff4794','#fff6a8'],
  ['#262d4c','#3c425e','#ffc674','#fe962d','#ed7296','#f52a7b','#fff26e'],
  ['#1f2e4c','#23536c','#c8ff66','#c4ef32','#51e8ba','#45ffc4','#f4ffc1'],
  ['#21354b','#4f473d','#ffc85a','#ffcb35','#ff9069','#ffb937','#fff491'],
  ['#2a3443','#403e43','#ffba58','#ffb74a','#e34938','#f96035','#fff5ae'],
  ['#30234a','#38306a','#66dfff','#05d9f3','#4376ff','#656bff','#9cffff'],
  ['#30244e','#36316c','#84deff','#68f4e7','#7e96ff','#546cff','#b2ffff'],
  ['#182b42','#323a61','#83cbff','#92cbd9','#7774fe','#3c97ff','#f599dc'],
  ['#001431','#004855','#2cfff3','#20d8df','#ffde05','#f3ed58','#dcffdd'],
  ['#25354e','#534953','#ffb740','#ffaa18','#e37a30','#ffb821','#fff394'],
  ['#141844','#2b2468','#f2a3ff','#9383ed','#f883ca','#d770ff','#ffd8ff'],
  ['#0d2244','#125362','#40ff98','#1bec8b','#95ed35','#25ffa2','#ffff9d'],
  ['#091637','#11306b','#11abff','#1ac9ff','#4d8eff','#147bff','#72faff'],
  ['#21314d','#373856','#ff753a','#f84b0b','#ffa217','#ffbb1b','#fff64a'],
  ['#0c2040','#125069','#66fff8','#86fecc','#4bcefd','#11d6ed','#b1ffff'],
  ['#17132e','#401d33','#ff6834','#fe8c13','#c22a2f','#ff5929','#ffc33e'],
  ['#24174c','#441f7b','#f981ff','#e599ff','#8dacf8','#7777fe','#ffdcff'],
  ['#2c0b0b','#56210f','#f87612','#e55331','#b51d22','#ff3929','#ffac25'],
  ['#15203c','#25315a','#abeaff','#f9a8d4','#94d2e8','#55c0ff','#fff8fa'],
  ['#202d43','#433446','#ffad25','#ffbd06','#c067da','#9835ed','#fdff77'],
  ['#070e36','#16285a','#aac1ff','#8fa4fe','#ffd692','#ffe27c','#f5ffff'],
  ['#170c32','#35265a','#b396ff','#e7acfd','#8dbafe','#5898ff','#f2dcff'],
  ['#001023','#003846','#20eef1','#e9aa4e','#40cbcf','#16c9de','#aafff5'],
  ['#342862','#393b95','#72aeff','#6ab5ff','#bca0ff','#f99afb','#cdffff'],
  ['#070f40','#0a1a5a','#a4baff','#3578ff','#ff98b7','#fda9fe','#f2ffff'],
  ['#031B2D','#004853','#7CFFDF','#97DDFF','#6FDFA7','#48EFC1','#BFFFF0']
];
export const RHYTHM_SETTINGS = Object.freeze({
  night:'#232336',sky:'#7e8995',paper:'#eee6d8',gold:'#d9bf87',ink:'#435068',yellow:'#ffcc33',
  slate:'#293443',mint:'#83c934',ivory:'#fffbee',snow:'#ffffff',black:'#232323',azure:'#bad4e1'
});

// Six-lane stage materials. Each style has a pair of hand colours, a dark
// support, a highlight, neutral lettering and separate sustain/miss inks.
export const STAGE_MATERIALS = {
  classic:{deep:'#071019',base:'#131e2c',front:'#243548',rim:'#566a7e',left:'#5ddacb',right:'#ff9674',trim:'#ffc870',snow:'#fffef6',hold:'#f6dd87',miss:'#ff566e'},
  theatre:{deep:'#030d23',base:'#102750',front:'#185781',rim:'#529caf',left:'#64def1',right:'#ffd896',trim:'#ffd78f',snow:'#fff6df',hold:'#edacc1',miss:'#fe726e'},
  prism:{deep:'#0a0b29',base:'#191646',front:'#323674',rim:'#8e88db',left:'#65eeff',right:'#db9eff',trim:'#96ffd7',snow:'#f6faff',hold:'#84facd',miss:'#ff6d88'}
};
