// ============================================================
// 启动窗口（splash）
//
// 2026-12-26 重做：窗口本身就是一张 480×300 的启动卡（居中 · 无边框 · 置顶），
// 不再覆盖整个 workArea，也没有「卡片弹簧放大到满屏」的交接动画。
// 进度 / 阶段由主进程推给渲染层；就绪后主进程发 splash:dismiss，卡片上浮淡出，
// 渲染层回 splash:dismissed 后主进程聚焦主窗口并淡出本窗口。
//
// 为什么不用透明窗口 / 逐帧 setBounds：
//   · 透明窗口在部分显卡与远程桌面上容易闪烁甚至崩溃；
//   · 逐帧改 OS 窗口尺寸在 Windows 上会有明显重绘抖动；
//   · 动画都在渲染层（纯 CSS transform/opacity），窗口创建后尺寸不再变化。
// ============================================================
'use strict';
const { windowIcon } = require('./window-icon');

const path = require('path');
const fs = require('fs');

/** 启动卡窗口尺寸（也是页面内容尺寸）：小窗口居中，不占满屏。 */
const SPLASH_W = 480;
const SPLASH_H = 300;

/** 打包后读 renderer/dist/splash.html；源码环境回退到 frontend/public */
function splashFile(rootDir) {
  const cands = [
    path.join(rootDir, 'renderer', 'dist', 'splash.html'),
    path.join(rootDir, 'frontend', 'public', 'splash.html'),
  ];
  for (const p of cands) {
    try { if (fs.existsSync(p)) return p; } catch (e) { /* 忽略：继续找下一个 */ }
  }
  return cands[0];
}

function create({ BrowserWindow, screen, rootDir }) {
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(SPLASH_W, area.width);
  const height = Math.min(SPLASH_H, area.height);
  const win = new BrowserWindow({
    x: Math.round(area.x + Math.max(0, (area.width - width) / 2)),
    y: Math.round(area.y + Math.max(0, (area.height - height) / 2)),
    width,
    height,
    frame: false,
    backgroundColor: '#0a101b',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    show: false,
    hasShadow: true,
    title: 'FuFumidi',
    icon: windowIcon(rootDir),
    webPreferences: {
      preload: path.join(rootDir, 'preload-splash.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // 与主窗口一致：部分机器开启沙箱会让 GPU/渲染子进程启动即崩溃
      sandbox: false,
      backgroundThrottling: false,
      devTools: false,
    },
  });
  try { win.setMenuBarVisibility(false); } catch (e) { /* 无边框窗口没有菜单栏 */ }
  win.loadFile(splashFile(rootDir));
  win.once('ready-to-show', () => { try { win.show(); } catch (e) { /* 窗口可能已被销毁 */ } });
  return win;
}

function send(win, channel, payload) {
  if (!win || win.isDestroyed()) return;
  try { win.webContents.send(channel, payload); } catch (e) { /* 页面尚未就绪 */ }
}

function sendStatus(win, stage, pct, key, text) {
  send(win, 'splash:status', { stage, pct, key, text });
}
function sendDismiss(win) { send(win, 'splash:dismiss'); }
function destroy(win) {
  try { if (win && !win.isDestroyed()) win.destroy(); } catch (e) { /* 忽略 */ }
}
/** 窗口整体淡出（Windows/macOS 支持 setOpacity；不支持时直接销毁） */
function fadeOut(win, ms = 200) {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) { resolve(); return; }
    const steps = Math.max(1, Math.round(ms / 16));
    let i = 0;
    let ok = true;
    const timer = setInterval(() => {
      i += 1;
      try { win.setOpacity(Math.max(0, 1 - i / steps)); } catch (e) { ok = false; }
      if (i >= steps || !ok) {
        clearInterval(timer);
        destroy(win);
        resolve();
      }
    }, 16);
  });
}

module.exports = { create, sendStatus, sendDismiss, fadeOut, destroy, SPLASH_W, SPLASH_H };
