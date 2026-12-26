// Zilux2 Frost 自定义标题栏 / 无边框窗口契约：纯函数 + 静态结构断言，不启动 Electron。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const rootRead = (rel) => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');

test('主进程：Windows/Linux 无边框窗口 + 窗口控制 IPC + 状态推送', () => {
  const win = rootRead('main/window.js');
  assert.match(win, /process\.platform === 'darwin' \? \{\} : \{ frame: false \}/);
  for (const ev of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) {
    assert.ok(win.includes(`win.on('${ev}', pushWindowState)`), ev);
  }
  assert.match(win, /webContents\.send\('win:state'/);
  const ipc = rootRead('main/system-ipc.js');
  for (const ch of ['win:getState', 'win:minimize', 'win:toggleMaximize', 'win:close']) {
    assert.ok(ipc.includes(`'${ch}'`), ch);
  }
  assert.match(ipc, /if \(typeof ipcMain\.on === 'function'\)/); // 单测桩里没有 .on，必须守卫
  const pre = rootRead('preload.js');
  assert.match(pre, /windowControls:\s*\{/);
  for (const m of ['minimize:', 'toggleMaximize:', 'close:', 'getState:', 'onState:']) {
    assert.ok(pre.includes(m), m);
  }
  assert.match(pre, /frameless: process\.platform !== 'darwin'/);
});

test('windowChrome：状态落到响应式对象与 html[data-maximized/data-fullscreen]，动作转发到桥', async () => {
  const mod = await import('../src/core/windowChrome.js');
  const calls = [];
  let stateCb = null;
  const savedWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: { dataset: {} } } });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      fuBridge: {
        windowControls: {
          frameless: true,
          minimize: () => calls.push('min'),
          toggleMaximize: () => calls.push('max'),
          close: () => calls.push('close'),
          getState: async () => ({ maximized: true, fullScreen: false }),
          onState: (cb) => { stateCb = cb; return () => { stateCb = null; }; },
        },
      },
    },
  });
  try {
    mod.disposeWindowChrome();
    mod.initWindowChrome();
    assert.equal(mod.windowState.supported, true);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(mod.windowState.maximized, true);
    assert.equal(document.documentElement.dataset.maximized, 'true');
    assert.equal(document.documentElement.dataset.fullscreen, 'false');
    stateCb({ maximized: false, fullScreen: true });
    assert.equal(mod.windowState.maximized, false);
    assert.equal(document.documentElement.dataset.maximized, 'false');
    assert.equal(document.documentElement.dataset.fullscreen, 'true');
    mod.minimizeWindow(); mod.toggleMaximize(); mod.closeWindow();
    assert.deepEqual(calls, ['min', 'max', 'close']);
    mod.disposeWindowChrome();
  } finally {
    if (savedWin) Object.defineProperty(globalThis, 'window', savedWin); else delete globalThis.window;
    if (savedDoc) Object.defineProperty(globalThis, 'document', savedDoc); else delete globalThis.document;
  }
});

test('windowChrome：没有窗口控制桥（浏览器 / Tauri）时 supported=false 且动作安全无操作', async () => {
  const mod = await import('../src/core/windowChrome.js');
  const savedWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  try {
    mod.disposeWindowChrome();
    mod.initWindowChrome();
    assert.equal(mod.windowState.supported, false);
    mod.minimizeWindow(); mod.toggleMaximize(); mod.closeWindow();
    mod.disposeWindowChrome();
  } finally {
    if (savedWin) Object.defineProperty(globalThis, 'window', savedWin); else delete globalThis.window;
  }
});

test('顶栏 / 窗口按钮组件：品牌 + WindowControls + 沉浸态悬停通栏', () => {
  const top = read('../src/components/TopBar.vue');
  assert.match(top, /import WindowControls from '\.\/WindowControls\.vue'/);
  assert.match(top, /class="topbar"[^>]*data-titlebar/);
  assert.match(top, /<span class="topbar-brand-name">FuFumidi<\/span>/);
  assert.ok(!top.includes('topbar-brand-mark'), '顶栏只保留 FUFUMIDI 文字，不再有蓝底 F 图标');
  assert.match(top, /<WindowControls \/>/);
  const wc = read('../src/components/WindowControls.vue');
  for (const c of ['win-min', 'win-max', 'win-close', 'ico-max', 'ico-restore']) assert.ok(wc.includes(c), c);
  assert.match(wc, /minimizeWindow\(\)/);
  assert.match(wc, /toggleMaximize\(\)/);
  assert.match(wc, /closeWindow\(\)/);
  const app = read('../src/App.vue');
  assert.match(app, /<WindowPeekBar :active="!!state\.ui\.immersive" \/>/);
  const peek = read('../src/components/WindowPeekBar.vue');
  assert.match(peek, /clientY/);
  assert.match(peek, /y <= 14/);
  assert.match(peek, /window-peekbar/);
  assert.ok(!peek.includes('topbar-brand-mark'), '沉浸通栏同样只保留文字字标');
});

test('window-chrome.css：拖拽区 / 玻璃胶囊 / 关闭红 / 最大化变形与图标切换 / 悬停通栏', () => {
  const css = read('../src/styles/window-chrome.css');
  assert.match(css, /-webkit-app-region: drag/);
  assert.match(css, /-webkit-app-region: no-drag/);
  assert.match(css, /\.win-btn\.win-close:hover\s*\{[^}]*var\(--t-close\)/);
  assert.match(css, /html\[data-maximized="true"\] \.win-btns[^{]*\{[^}]*border-radius: var\(--r-md\)/);
  assert.match(css, /html\[data-maximized="true"\] \.win-max \.ico-max\s*\{ opacity: 0/);
  assert.match(css, /html\[data-maximized="true"\] \.win-max \.ico-restore\s*\{ opacity: 1/);
  assert.match(css, /\.window-peekbar\.is-open\s*\{[^}]*transform: translate3d\(0, 0, 0\)/);
  assert.match(css, /\.win-btns\s*\{[^}]*backdrop-filter: none;/);
  assert.match(css, /\.window-peekbar\s*\{[^}]*backdrop-filter: var\(--mat-filter, none\)/);
});

test('外壳、卡片由外观面板控制，壁纸不会再被内容区强制模糊', () => {
  const brand = read('../src/styles/brand.css');
  assert.match(brand, /\.app-shell\.wallpaper-on \.app-main\s*\{[^}]*background: transparent;[^}]*backdrop-filter: none;/);
  assert.match(brand, /\.app-shell :is\(\.primary-rail,\.sidebar,\.topbar,\.playerbar,\.tc-panel\)[^{]*\{[^}]*var\(--panel-fill\)[^}]*backdrop-filter: var\(--mat-filter, none\) !important/);
  assert.match(brand, /\.app-shell\.wallpaper-on \.app-main :is\([^}]*backdrop-filter: var\(--mat-filter, none\) !important/);
  assert.doesNotMatch(brand, /backdrop-filter:\s*blur\(22px\)|var\(--glass-blur\) !important/);
  const motion = read('../src/styles/motion.css');
  for (const f of ['brand.css', 'motion.css']) {
    const src = read('../src/styles/' + f);
    assert.ok(!/background(?:-color)?:\s*var\(--ink\)/.test(src), f + ' 不应再用墨色填充做强调');
  }
  assert.match(motion, /background: var\(--accent-grad, var\(--accent\)\)/);
  const theme = read('../src/core/theme.js');
  assert.match(theme, /setProperty\('--accent-grad', `linear-gradient\(135deg, \$\{pal\.accent\} 0%, \$\{pal\.accent2\} 100%\)`\)/);
  assert.match(theme, /setProperty\('--btn-bg', pal\.accent\)/);
  const tokens = read('../src/styles/tokens.css');
  assert.match(tokens, /--accent-grad: linear-gradient/);
  assert.match(tokens, /--t-close: #e5484d/);
});

test('启动卡：窗口只有 480×300（居中，不占满屏），不再有全屏扩展交接', () => {
  const sp = rootRead('main/splash.js');
  assert.match(sp, /const SPLASH_W = 480;/);
  assert.match(sp, /const SPLASH_H = 300;/);
  assert.match(sp, /Math\.round\(area\.x \+ Math\.max\(0, \(area\.width - width\) \/ 2\)\)/);
  assert.match(sp, /Math\.round\(area\.y \+ Math\.max\(0, \(area\.height - height\) \/ 2\)\)/);
  assert.ok(!/width: area\.width/.test(sp) && !/height: area\.height/.test(sp), '不再拿 workArea 的宽高当窗口尺寸');
  assert.match(sp, /splash:dismiss/);
  assert.ok(!sp.includes('sendExpand'), '旧的 expand 握手已移除');
  const main = rootRead('main.js');
  assert.ok(main.includes("ipcMain.on('splash:dismissed', () => revealMain())"));
  assert.ok(!main.includes('sendExpand'));
  const pre = rootRead('preload-splash.js');
  assert.ok(pre.includes("'splash:dismiss'") && pre.includes('splash:dismissed'));
  const html = rootRead('frontend/public/splash.html');
  assert.ok(html.includes('id="wave"'), '新启动卡：均衡器波纹');
  assert.ok(!html.includes('BASE.w') && !html.includes('window.innerWidth'), '不再有卡片放大到全屏的弹簧');
  assert.match(html, /\.is-ready \.wave i \{ animation: none;/);
});
