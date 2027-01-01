// ============================================================
// 主进程窗口服务：创建主窗口、下载会话、文件打开辅助
// ============================================================
'use strict';
const { windowIcon } = require('./window-icon');

const path = require('path');
const fs = require('fs');

function createWindow({ BrowserWindow, shell, pluginHost, rootDir, show = true, dialog, app }) {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: '#0a0f18',
    autoHideMenuBar: true,
    // 自定义标题栏（Zilux2 Frost）：Windows / Linux 去掉系统标题栏，顶栏玻璃与窗口按钮由渲染进程画；
    // macOS 保留原生红绿灯（右上角三键不渲染）。thickFrame 保持默认 true，保留系统阴影 / 贴边 / 缩放。
    ...(process.platform === 'darwin' ? {} : { frame: false }),
    // 启动页存在时先隐藏，等 splash 扩展到位再显示（避免主窗口先闪一下）
    show: false,
    title: 'FuFumidi',
    icon: windowIcon(rootDir),
    webPreferences: {
      preload: path.join(rootDir, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // 沙箱曾默认开启。部分机器（多虚拟显示适配器 / 第三方注入驱动的环境）上
      // 开启后 GPU 进程与渲染进程一启动就以 0xC0000005 崩溃，Chromium 连续崩溃后
      // 触发 "GPU process isn't usable" FATAL，整个应用直接退出
      // （症状：窗口不出现，或窗口全黑）。这里关闭沙箱；
      // 隔离性由 contextIsolation + nodeIntegration:false + preload 桥保证。
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  win.once('ready-to-show', () => { if (show) win.show(); });
  // 自定义顶栏需要实时知道最大化 / 全屏状态：状态一变就推给渲染进程（html[data-maximized] 驱动按钮变形与图标切换）
  const pushWindowState = () => {
    try {
      if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return;
      if (!win.webContents || typeof win.webContents.send !== 'function') return;
      win.webContents.send('win:state', {
        maximized: typeof win.isMaximized === 'function' ? win.isMaximized() : false,
        fullScreen: typeof win.isFullScreen === 'function' ? win.isFullScreen() : false,
      });
    } catch (e) { /* 窗口销毁竞态：忽略 */ }
  };
  if (typeof win.on === 'function') {
    win.on('maximize', pushWindowState);
    win.on('unmaximize', pushWindowState);
    win.on('enter-full-screen', pushWindowState);
    win.on('leave-full-screen', pushWindowState);
  }
  // 渲染器就绪后补发插件渲染脚本（registerPluginsIpc 在窗口创建前已 loadAll，
  // 首次广播会落在渲染器监听之前而丢失，这里重播兜底）
  win.webContents.on('did-finish-load', () => {
    if (typeof pluginHost.broadcastScripts === 'function') pluginHost.broadcastScripts();
    pushWindowState();
  });
  let restoredAt, restoring=false;
  win.webContents.on('render-process-gone', async (_e, details) => {
    const closed = () => app?.isQuiting || win.isDestroyed() || win.webContents.isDestroyed();
    if (closed() || restoring || !['crashed','oom','abnormal-exit','launch-failed'].includes(details?.reason)) return;
    restoring=true;
    try {
      // A dead renderer cannot offer an in-page recovery control. Reload
      // only our own local entry, never the last third-party URL, at most
      // once automatically. The main process still owns running jobs.
      if (restoredAt && performance.now()-restoredAt < 60000) {
        if (!dialog) return;
        const answer=await dialog.showMessageBox(win,{type:'warning',title:'FuFumidi',
          message:'界面进程再次退出',detail:'可以重新加载工作区。已保存的数据和正在运行的后台任务会保留。',
          buttons:['重新加载','暂不处理'],defaultId:0,cancelId:1});
        if (answer.response!==0 || closed()) return;
      }
      restoredAt=performance.now();
      await win.loadFile(vueDist);
      require('./log').write('INFO','renderer recovered',String(details.reason));
    } catch (err) {
      require('./log').write('ERROR','renderer recovery failed',String(err?.code||'unknown'));
    } finally { restoring=false; }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // 加载新版 Vue+Vite 构建（renderer/dist）；老单文件界面已由 v2.2.0 前端迁移取代
  const vueDist = path.join(rootDir, 'renderer', 'dist', 'index.html');
  if (!fs.existsSync(vueDist)) {
    console.error('[FuFumidi] renderer/dist 缺失：请先执行 cd frontend && npm run build');
  }
  win.loadFile(vueDist);
  return win;
}

// ---------- 下载（导出 MIDI / WAV）→ 原生保存对话框 ----------
function configureSession({ session, dialog, app }) {
  session.defaultSession.on('will-download', (event, item) => {
    event.preventDefault();
    let name = item.getFilename();
    if (!name) name = Date.now() + '.bin';
    const ext = path.extname(name) || '.bin';
    const base = path.basename(name, ext);
    dialog.showSaveDialog({
      title: '保存文件',
      defaultPath: path.join(app.getPath('downloads'), name),
      filters: ext === '.wav'
        ? [{ name: 'WAV 音频', extensions: ['wav'] }]
        : ext === '.mid' || ext === '.midi'
          ? [{ name: 'MIDI 音频', extensions: ['mid', 'midi'] }]
          : [{ name: '文件', extensions: ['*'] }],
    }).then(({ canceled, filePath }) => {
      if (canceled || !filePath) { item.cancel(); return; }
      item.setSavePath(filePath);
      item.resume();
    }).catch(() => item.cancel());
  });
}

// ---------- 从命令行/关联文件打开 .mid ----------
function openFileFromArgv(argv, openPath) {
  if (!argv || !Array.isArray(argv)) return;
  const target = argv.find(a => /\.midi?$/i.test(a) && fs.existsSync(a));
  if (!target) return;
  openPath(target);
}

// 待打开的文件：主进程在启动 600ms 后就发 'open-file'，而渲染进程可能还没订阅上，
// 那次消息会**永久丢失**（webContents.send 对没有监听者的消息不做缓存）。
// 所以这里留一份，让渲染进程就绪后主动来取 —— 取走即清空。
let _pendingOpen = null;

function openPath({ BrowserWindow, fs: f }, filePath) {
  f.readFile(filePath, (err, buf) => {
    if (err) return;
    _pendingOpen = { bytes: new Uint8Array(buf), name: path.basename(filePath) };
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;   // 窗口还没建好：留着，等渲染进程来取
    win.webContents.send('open-file', _pendingOpen.bytes, _pendingOpen.name);
  });
}

/** 渲染进程就绪后主动取一次待打开的文件（拿过就清，避免重复导入） */
function takePendingOpen() {
  const p = _pendingOpen;
  _pendingOpen = null;
  return p;
}

module.exports = { createWindow, configureSession, openFileFromArgv, openPath, takePendingOpen };
