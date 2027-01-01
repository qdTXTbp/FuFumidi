<script>
// 24 × 24，线宽 1.8，统一继承按钮前景色。图形在模块内共享。
const P = {
  home: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  play2: '<circle cx="12" cy="12" r="9.5"/><path d="M10 8l6 4-6 4z"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  rhythm: '<path d="M5 7.5c1-2 3.6-2.8 7-1.4 3.4-1.4 6-.6 7 1.4 1.2 2.5 3.2 9.6 1.8 11-1.6 1.6-4.1-1.6-5.5-3h-6.6c-1.4 1.4-3.9 4.6-5.5 3-1.4-1.4.6-8.5 1.8-11zM6 11h4m-2-2v4m6-.7h.1m2.6-2.6h.1"/>',
  edit: '<path d="M13 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M18 3l3 3-9 9-4 1 1-4z"/>',
  viz: '<path d="M2.5 11v2M6.3 7v10M10.1 3v18M13.9 8v8M17.7 5v14M21.5 10v4"/>',
  chart: '<path d="M3 3v18h18M8 16v-5m5 5V5m5 11V9"/>',
  score: '<path d="M3 4h9M3 9h7M3 14h4M3 19h3M15 16V5l6 2v4"/><ellipse cx="12" cy="17.5" rx="3.1" ry="2.4"/>',
  transcribe: '<path d="M2 10v4m4-8v12m4-10v7M20 16V4l-6 2v4"/><ellipse cx="17" cy="17.5" rx="3" ry="2.5"/>',
  convert: '<path d="M3 7h17l-4-4m4 4-4 4M21 17H4l4 4m-4-4 4-4"/>',
  import: '<path d="M12 3h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7M2 12h13M10 7l5 5-5 5"/>',
  upload: '<path d="M12 16V4m-4 4 4-4 4 4M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  menu: '<circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="19" cy="12" r="1.2" fill="currentColor"/><circle cx="5" cy="12" r="1.2" fill="currentColor"/>',
  play: '<polygon points="5 3 19 12 5 21 5 3"/>',
  pause: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  record: '<circle cx="12" cy="12" r="7" fill="currentColor" stroke="none"/>',
  prev: '<polygon points="19 20 9 12 19 4 19 20"/><line x1="5" y1="19" x2="5" y2="5"/>',
  next: '<polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/>',
  loop: '<path d="M3 11V9a3 3 0 0 1 3-3h15l-4-4m4 4-4 4M21 13v2a3 3 0 0 1-3 3H3l4 4m-4-4 4-4"/>',
  shuffle: '<polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/>',
  metro: '<path d="M10 3h4l3.5 18H6.5L10 3z"/><line x1="12" y1="14" x2="16.8" y2="6.2"/><circle cx="17.2" cy="5.6" r="1.3"/>',
  volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
  trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  toTray: '<path d="M12 3v10m-4-4 4 4 4-4M4 13v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/>',
  minus: '<line x1="5" y1="12" x2="19" y2="12"/>',
  chevron: '<polyline points="6 9 12 15 18 9"/>',
  back: '<polyline points="15 18 9 12 15 6"/>',
  forward: '<polyline points="9 18 15 12 9 6"/>',
  info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
  kbd: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M7 12h.01M12 12h.01M17 12h.01M8 15h8"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  // 曲线锁定（M6c）：锁上 = 画布只读
  lock: '<rect x="3.5" y="11" width="17" height="10" rx="2"/><path d="M7.5 11V7a4.5 4.5 0 0 1 9 0v4"/>',
  unlock: '<rect x="3.5" y="11" width="17" height="10" rx="2"/><path d="M7.5 11V7a4.5 4.5 0 0 1 8.6-1.9"/>',
  save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>',
  palette: '<path d="M12 21a9 9 0 1 1 9-9c0 1.66-1.34 3-3 3h-1.5a1.5 1.5 0 0 0-1.06 2.56c.4.4.56 1 .31 1.56A1.5 1.5 0 0 1 14.5 21H12z"/><circle cx="7.5" cy="12" r="1.2" fill="currentColor"/><circle cx="12" cy="7.5" r="1.2" fill="currentColor"/><circle cx="16.5" cy="10.5" r="1.2" fill="currentColor"/>',
  spark: '<path d="M10 4c1 6 2 7 8 8-6 1-7 2-8 9-1-7-2-8-8-9 6-1 7-2 8-8zM18 2v5m-2.5-2.5h5M19 17v4m-2-2h4"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
  // 多轨叠置里表示「这条轨在卷帘里被藏起来了」；不画这个的话眼睛图标按下去了也没区别
  'eye-off': '<path d="M17.94 17.94A10.6 10.6 0 0 1 12 20c-7 0-11-8-11-8a18.5 18.5 0 0 1 5.06-5.94M9.9 4.24A9.1 9.1 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/>',
  zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  logo: '<path d="M10 18V5l9-2v11" fill="none" stroke="currentColor" stroke-width="2.4"/><ellipse cx="10" cy="18" rx="2.7" ry="3.3" fill="currentColor" stroke="none"/><ellipse cx="19" cy="14" rx="2.7" ry="3.3" fill="currentColor" stroke="none"/>',
  cursor: '<path d="M3 3l7.07 16.97 2.51-7.39 7.39-2.51L3 3z"/>',
  pencil: '<path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/><line x1="12" y1="20" x2="21" y2="20"/>',
  erase: '<path d="M10 20H7l-4-4a2 2 0 0 1 0-3L13 3a2 2 0 0 1 3 0l5 5a2 2 0 0 1 0 3l-9 9H9m-2-11 8 8m-4 3h10"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v0a5.5 5.5 0 0 1-5.5 5.5H11"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5v0A5.5 5.5 0 0 0 9.5 20H13"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  paste: '<rect x="8" y="3" width="8" height="4" rx="1"/><path d="M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 12h6m-6 4h4"/>',
  cresc: '<path d="M21 5 3 12l18 7"/>',
  dim: '<path d="M3 5l18 7-18 7"/>',
  target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  quantize: '<path d="M11 3v18M2 12h5M4 9l3 3-3 3M11 5h10v4H11M11 15h7v4h-7"/>',
  cclane: '<path d="M3 18h3m4-2 4-8m4-2h3"/><circle cx="8" cy="18" r="2"/><circle cx="16" cy="6" r="2"/>',
  drum: '<ellipse cx="12" cy="10" rx="9" ry="3"/><path d="M3 10v7c0 4 18 4 18 0v-7M7 12l2 7 3-6 3 6 2-7M4 3l5 6m11-6-5 6"/>',
  drag: '<circle cx="9" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.2" fill="currentColor" stroke="none"/>',
  wallpaper: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
  /* 插件中心：拼图块（沿用同一套 24×24 / stroke 1.8 圆头圆角语言） */
  extension: '<path d="M3 6h5V5a2.5 2.5 0 0 1 5 0v1h5v5h1a2.5 2.5 0 0 1 0 5h-1v5h-5v-1a2.5 2.5 0 0 0-5 0v1H3v-5h1a2.5 2.5 0 0 0 0-5H3z"/>',
  box: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="3"/><line x1="10" y1="4" x2="10" y2="20"/>',
  player: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="M7 8l4 2.5L7 13zM6 16h12M14 10.5h3"/>',
  close: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  search: '<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  task: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="m7 9 1.5 1.5L11 7m3 2h3M7 15h10"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  dialogue: '<path d="M7 18H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-7l-5 3z"/><path d="M7.5 10v2m3-5v8m3-6v4m3-3v2"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/>',
  utau: '<path d="M2 18h8M14 6h8M2 13h3c7 0 7-11 16-11M13 16l6-6 3 3-6 6-4 1z"/>',
  heart: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" fill="currentColor" stroke="none"/>',
  'heart-o': '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" fill="none"/>',
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  sun: '<circle cx="12" cy="12" r="4.4"/><line x1="12" y1="2.2" x2="12" y2="4.4"/><line x1="12" y1="19.6" x2="12" y2="21.8"/><line x1="2.2" y1="12" x2="4.4" y2="12"/><line x1="19.6" y1="12" x2="21.8" y2="12"/><line x1="4.9" y1="4.9" x2="6.6" y2="6.6"/><line x1="17.4" y1="17.4" x2="19.1" y2="19.1"/><line x1="4.9" y1="19.1" x2="6.6" y2="17.4"/><line x1="17.4" y1="6.6" x2="19.1" y2="4.9"/>',
  modeOrder: '<line x1="3" y1="6" x2="15" y2="6"/><line x1="3" y1="12" x2="13" y2="12"/><line x1="3" y1="18" x2="11" y2="18"/><polyline points="15 14 21 18 15 22"/>',
  /* 播放模式「播完就停」：▷ + ■（实心停止方块）——
     用户 2026-10-14 反馈它不该和「下一首」「跳过空白」共用 ▷| 那一族形状，所以三者各自成图：
       modeOnce = ▷■  播完就停（播一个，然后停住）
       skipGap  = ▷▷  跳过空白（往前跳过去）
       next     = ▷|  下一首（跳到下一首，竖条=曲末/下一条） */
  modeOnce: '<polygon points="4 5 13 12 4 19 4 5"/><rect x="16" y="7.5" width="6.5" height="9" rx="1.5" fill="currentColor" stroke="none"/>',
  skipGap: '<polygon points="3 6 10.5 12 3 18 3 6"/><polygon points="12 6 19.5 12 12 18 12 6"/>',
  repeat1: '<path d="M21 9a9 9 0 1 0 0 6M21 4v5h-5M10 10l2.5-2v8"/>',
  refresh: '<path d="M21 9a9 9 0 1 0 0 6M21 3v6h-6"/>',
  check: '<polyline points="20 6.5 9.5 17 4 11.5"/>',
  cut: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/>',
  split: '<line x1="12" y1="2.5" x2="12" y2="21.5" stroke-dasharray="3 3"/><polyline points="7.5 8 3.5 12 7.5 16"/><polyline points="16.5 8 20.5 12 16.5 16"/>',
  merge: '<line x1="12" y1="2.5" x2="12" y2="21.5" stroke-dasharray="3 3"/><polyline points="3.5 8 7.5 12 3.5 16"/><polyline points="20.5 8 16.5 12 20.5 16"/>',
  filter: '<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>',
  list: '<line x1="8.5" y1="6" x2="21" y2="6"/><line x1="8.5" y1="12" x2="21" y2="12"/><line x1="8.5" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1.3" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1.3" fill="currentColor" stroke="none"/>',
  layers: '<polygon points="12 2.5 22 7.5 12 12.5 2 7.5"/><polyline points="2 12 12 17 22 12"/><polyline points="2 16.5 12 21.5 22 16.5"/>',
  sliders: '<path d="M3 8h3m6 0h9M3 16h9m6 0h3"/><circle cx="9" cy="8" r="3"/><circle cx="15" cy="16" r="3"/>',
  cloud: '<path d="M17.5 19a4.5 4.5 0 0 0 .5-8.97A6 6 0 0 0 6.2 11.2 3.9 3.9 0 0 0 7 19h10.5z"/>',
  pin: '<path d="M6 3h12l-2 4v5l3 3v1H5v-1l3-3V7zM12 16v6"/>',
  warn: '<path d="M10.3 4a2 2 0 0 1 3.4 0l8 14A2 2 0 0 1 20 21H4a2 2 0 0 1-1.7-3zM12 9v4m0 4h.01"/>',
  workbench: '<rect x="3" y="3" width="7" height="8" rx="1.5"/><rect x="14" y="3" width="7" height="4" rx="1.5"/><rect x="3" y="15" width="7" height="6" rx="1.5"/><rect x="14" y="11" width="7" height="10" rx="1.5"/>',
  create: '<path d="M3 18l10-10 3 3L6 21H3zM10 11l3 3M6 3v5M3.5 5.5h5M18 2v5M15.5 4.5h5M19 15v5m-2.5-2.5h5"/>',
  performance: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M7 5v14m5-14v14m5-14v14"/><path d="M7 6v6m5-6v6" stroke-width="3.5"/>',
  roll: '<path d="M7 3v18M3 5h4M3 10h4M3 15h4M3 20h4M11 17h4M15 12h6M11 7h7"/>',
  lyrics: '<path d="M21 14a3 3 0 0 1-3 3h-8l-5 4v-4a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h13a3 3 0 0 1 3 3zM7 9h9M7 13h5"/>',
  arrange: '<path d="M3 5h7v4H3zM14 5h7v4h-7zM3 14h12v4H3zM19 14h2v4h-2z"/>',
  export: '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7M9 12h13M17 7l5 5-5 5"/>',
  scan: '<path d="M3 8V4h4m10 0h4v4M3 16v4h4m10 0h4v-4M15 14V8l3 1.5"/><ellipse cx="12" cy="15" rx="3" ry="2.5"/>',
  bookmark: '<path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16l-6-4zM9 9h6m-3-3v6"/>',
  mixer: '<path d="M5 3v5m0 4v9M3 8h4v4H3zM12 3v10m0 4v4m-2-8h4v4h-4zM19 3v3m0 4v11M17 6h4v4h-4z"/>',
  fx: '<path d="M2 12h4l3-7 5 14 3-7h5M19 3v5m-2.5-2.5h5"/>',
  midiOut: '<circle cx="12" cy="12" r="9.5"/><path d="M12 21v-3M6.5 13h.01M8 9h.01M12 7h.01M16 9h.01M17.5 13h.01" stroke-width="2.5"/>',
  compact: '<path d="M4 3h16M4 21h16M8 7l4 4 4-4M8 17l4-4 4 4"/>',
  repeatAll: '<path d="M21 9a9 9 0 1 0 0 6M21 4v5h-5M8 10h5M8 14h8"/>',
  command: '<path d="M9 9H6a3 3 0 1 1 3-3v12a3 3 0 1 1-3-3h12a3 3 0 1 1-3 3V6a3 3 0 1 1 3 3z"/>',
  help: '<circle cx="12" cy="12" r="9.5"/><path d="M9 9a3 3 0 1 1 4.5 2.6Q12 12.4 12 14M12 17.5h.01"/>',
  storage: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 4 16 4 16 0V6M4 12c0 4 16 4 16 0"/>',
  installed: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M7.5 12l3 3 6-6"/>',
  model: '<path d="M9 6 6 15m9-9 3 9M9 18h6"/><circle cx="12" cy="5" r="3"/><circle cx="5" cy="18" r="3"/><circle cx="19" cy="18" r="3"/>',
  update: '<path d="M21 9a9 9 0 1 0 0 6M21 4v5h-5M8 12l4-4 4 4m-4-4v9"/>',
  render: '<path d="M3 17v2a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-2M4 8v3m4-6v9m4-12v15m4-12v9m4-6v3"/>',
  splitAudio: '<path d="M2 9v6m4-9v12m4-6h2l4-6h5m-9 6 4 6h5M18 3l3 3-3 3m0 6 3 3-3 3"/>',
  audioFile: '<path d="M5 21V3h9l5 5v13zM14 3v5h5M9 14v2m3-4v6m3-5v4"/>',
  video: '<rect x="2" y="6" width="13" height="12" rx="2"/><path d="M15 10l7-4v12l-7-4"/>',
};

const warned = new Set();
</script>

<script setup>
import { computed } from 'vue';
const props = defineProps({ name: { type: String, required: true }, size: { type: Number, default: 16 } });
const shape = computed(() => {
  const name = props.name;
  if (Object.hasOwn(P, name)) return P[name];
  if (import.meta.env.DEV && !warned.has(name)) {
    warned.add(name);
    console.warn('[Icon] 未定义的图标名：' + name);
  }
  return P.help;
});
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
       stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="shape"></svg>
</template>
