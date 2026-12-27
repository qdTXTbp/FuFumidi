// UI 打磨契约（静态）：窄窗口排版、歌词空态、可视化小面板 idle 占位。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('首页：≤1440 视口（内容区约 700px）改单栏 hero + 紧凑状态条', () => {
  const home = read('../src/views/ViewHome.vue');
  // 双栏 1.6fr / .72fr 在 1280 视口会把 Hero 挤到 ~440px，标题被截成「Des...」。
  assert.match(home, /@media \(max-width: 1440px\) \{\s*\.home-top \{ grid-template-columns: 1fr; \}/);
  // 单栏后状态卡压成四列状态行，别把音游/工作台入口挤出首屏。
  assert.match(home, /\.home-status \{ display: grid; grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(home, /\.home-status-head \{ grid-column: 1 \/ -1;/);
  assert.match(home, /\.home-status-sep \{ display: none; \}/);
  // head 的换行阈值保持 1100（1280 下标题和按钮还排得下）。
  assert.match(home, /@media \(max-width: 1100px\) \{ \.home-head \{ align-items: flex-start; flex-direction: column; \}/);
});

test('演奏页：≤1400 视口混音/概览改单栏，避免轨道行被挤成两行', () => {
  const play = read('../src/views/ViewPlay.vue');
  assert.match(play, /@media \(max-width: 1400px\) \{\s*\.play-grid \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(play, /\.play-grid \{[^}]*align-items: start;/);
});

test('首页装饰均衡器：有缓慢呼吸动画且由 --i 错开相位', () => {
  const home = read('../src/views/ViewHome.vue');
  assert.match(home, /'--i': n/);
  assert.match(home, /\.home-wave i \{[^}]*animation: fu-home-wave/);
  assert.match(home, /@keyframes fu-home-wave/);
});

test('歌词空态：图标 + 标题 + 提示 + 两个操作（聚焦输入框 / 导入文本）', () => {
  const lyr = read('../src/components/editor/LyricsLane.vue');
  assert.match(lyr, /class="lyr-empty"/);
  assert.match(lyr, /class="lyr-empty-ic"/);
  assert.match(lyr, /@click="focusAdd"/);
  assert.match(lyr, /function focusAdd\(\)/);
  assert.match(lyr, /<input ref="addInput"/);
  assert.match(lyr, /@click="importText"/);
});

test('玻璃材质下设置面板仍是实底白（不被 html[data-material] 的 68% 透明底压掉）', () => {
  const brand = read('../src/styles/brand.css');
  const css = read('../src/styles.css');
  // 材质规则包含 .settings-card 且优先级高（html[data-material] .settings-card）→ 盖掉 brand.css 的实底白；
  // 玻璃下只剩 68% 透明度，背后首页文字直接可读。用 .overlay .settings-card 提高优先级压回来。
  assert.match(css, /html\[data-material\] \.settings-card,/);
  assert.match(brand, /html\[data-material\] \.overlay \.settings-card\s*\{[^}]*background:\s*var\(--canvas\) !important;/);
  assert.match(brand, /html\[data-material\] \.overlay \.settings-card\s*\{[^}]*backdrop-filter:\s*none !important;/);
});

test('可视化小面板：无播放时频谱/波形也画 idle 提示（原来只有和弦有）', () => {
  const viz = read('../src/views/ViewViz.vue');
  assert.match(viz, /if \(!app\.playing\) drawPanelHint\(ctx2d, w, h, t\('播放时显示频谱'\)\);/);
  assert.match(viz, /if \(!app\.playing\) drawPanelHint\(ctx2d, w, h, t\('播放时显示波形'\)\);/);
  assert.match(viz, /function drawPanelHint\(/);
});
