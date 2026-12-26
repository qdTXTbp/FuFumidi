// ============================================================
// 自定义顶栏（Zilux2 Frost 风格无边框窗口）：窗口状态桥 + 三个窗口动作
// ============================================================
// 主进程 main/window.js 在 maximize / unmaximize / enter-full-screen / leave-full-screen
// 时推送 `win:state`；这里把它落到响应式状态，并同步 <html> 上的 data-maximized /
// data-fullscreen —— 窗口按钮胶囊的圆角变形与最大化/还原图标切换都由这两个属性驱动（纯 CSS）。
// 纯浏览器 / Tauri（windowControls 桥缺省）时 supported=false，顶栏自动不渲染窗口按钮，不报错。
import { reactive } from 'vue';

export const windowState = reactive({
  supported: false,
  maximized: false,
  fullScreen: false,
  ready: false,
});

let inited = false;
let offState = null;

function api() {
  try { return (typeof window !== 'undefined' && window.fuBridge && window.fuBridge.windowControls) || null; } catch (e) { return null; }
}

function applyState(s) {
  if (!s || typeof s !== 'object') return;
  windowState.maximized = !!s.maximized;
  windowState.fullScreen = !!s.fullScreen;
  windowState.ready = true;
  if (typeof document !== 'undefined') {
    try {
      document.documentElement.dataset.maximized = windowState.maximized ? 'true' : 'false';
      document.documentElement.dataset.fullscreen = windowState.fullScreen ? 'true' : 'false';
    } catch (e) { /* 忽略：非浏览器环境 */ }
  }
}

export function initWindowChrome() {
  if (inited) return windowState;
  inited = true;
  // 重置（单测/热重载会反复 init）：上一次的 supported/状态不能泄漏到无桥环境
  windowState.supported = false;
  windowState.maximized = false;
  windowState.fullScreen = false;
  windowState.ready = false;
  const wc = api();
  // macOS 保留原生红绿灯（preload 会带 frameless:false）；没有桥时同样不渲染自定义三键
  if (!wc || wc.frameless === false) return windowState;
  windowState.supported = true;
  try {
    const p = typeof wc.getState === 'function' ? wc.getState() : null;
    if (p && typeof p.then === 'function') p.then(applyState).catch(() => {});
  } catch (e) { /* 主进程未就绪：等 onState 推送兜底 */ }
  try {
    if (typeof wc.onState === 'function') offState = wc.onState(applyState);
  } catch (e) { /* 事件订阅失败不影响按钮 */ }
  return windowState;
}

export function disposeWindowChrome() {
  try { if (typeof offState === 'function') offState(); } catch (e) { /* 忽略 */ }
  offState = null;
  inited = false;
  windowState.supported = false;
  windowState.maximized = false;
  windowState.fullScreen = false;
  windowState.ready = false;
}

export function minimizeWindow() {
  try { api()?.minimize?.(); } catch (e) { /* 忽略 */ }
}
export function toggleMaximize() {
  try { api()?.toggleMaximize?.(); } catch (e) { /* 忽略 */ }
}
export function closeWindow() {
  try { api()?.close?.(); } catch (e) { /* 忽略 */ }
}
