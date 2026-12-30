// ============================================================
// 主进程系统 IPC：环境探针、完整性、帮助窗口与打开输出位置
// ============================================================
'use strict';
const { windowIcon } = require('./window-icon');
const Paths = require('./paths');

function registerSystemIpc({ ipcMain, integrity, BrowserWindow, path, shell, app, fs, spawnEngine }) {
  // 环境探针
  ipcMain.handle('engine:probe', () => new Promise((resolve) => {
    let acc = '';
    try {
      spawnEngine(['probe'], {
        onLog: (l) => { acc += '\n' + l; },
        onDone: () => {
          const m = acc.match(/\{[\s\S]*\}/);
          try { resolve(m ? JSON.parse(m[0]) : { ok: false, raw: acc }); }
          catch { resolve({ ok: false, raw: acc }); }
        },
        onError: (e) => resolve({ ok: false, error: e }),
      });
    } catch (e) { resolve({ ok: false, error: String(e) }); }
  }));

  // CUDA 统一内存（cudaMallocManaged）可行性实验：独立脚本，不改变转录主流程
  ipcMain.handle('gpu:unifiedMemoryExperiment', () => new Promise((resolve) => {
    let acc = '';
    try {
      spawnEngine(['--mb', '256', '--json'], {
        script: 'cuda_um_experiment.py',
        timeoutMs: 90000,
        onLog: (l) => { acc += '\n' + l; },
        onDone: () => {
          const m = acc.match(/\{[\s\S]*\}/);
          try { resolve(m ? JSON.parse(m[0]) : { ok: false, error: '实验脚本没有返回 JSON', raw: acc.slice(-400) }); }
          catch (e) { resolve({ ok: false, error: '解析实验输出失败：' + String(e && e.message || e), raw: acc.slice(-400) }); }
        },
        onError: (e) => resolve({ ok: false, error: String(e) }),
      });
    } catch (e) { resolve({ ok: false, error: String((e && e.message) || e) }); }
  }));

  // 完整性检验：校验 settings / presets / 插件清单，返回问题列表
  ipcMain.handle('integrity:check', () => {
    try { return integrity.check(); } catch (e) { return { ok: false, issues: [], error: String(e && e.message || e) }; }
  });
  // 一键修复：按问题 id 数组执行修复，返回逐项结果
  ipcMain.handle('integrity:repair', (_e, ids) => {
    try { return integrity.repair(ids); } catch (e) { return { ok: false, results: [], error: String(e && e.message || e) }; }
  });

  /* 沉浸模式：把窗口切成真全屏。
     ★ 为什么必须走主进程：原生标题栏（最小化/最大化/关闭那一行）在 web 内容**之外**，
       CSS 藏不掉它 —— 只有 setFullScreen 能收掉。退出沉浸时恢复窗口态。 */
  ipcMain.handle('win:setFullScreen', (evt, on) => {
    try {
      const win = BrowserWindow.fromWebContents(evt.sender);
      if (!win) return { ok: false, error: 'no window' };
      win.setFullScreen(!!on);
      return { ok: true, fullScreen: win.isFullScreen() };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });

  /* 自定义标题栏（Zilux2 Frost）：窗口控制由渲染进程的圆形玻璃按钮触发。
     关闭仍走 win.close()，与系统关闭按钮同语义（共用询问、托盘和退出逻辑）。 */
  const windowOf = (evt) => {
    try { return (BrowserWindow && typeof BrowserWindow.fromWebContents === 'function') ? BrowserWindow.fromWebContents(evt.sender) : null; }
    catch (e) { return null; }
  };
  const alive = (win) => !!win && !(typeof win.isDestroyed === 'function' && win.isDestroyed());
  require('./window-close').registerCloseIpc(ipcMain);
  ipcMain.handle('win:getState', (evt) => {
    const win = windowOf(evt);
    return {
      maximized: !!(alive(win) && typeof win.isMaximized === 'function' && win.isMaximized()),
      fullScreen: !!(alive(win) && typeof win.isFullScreen === 'function' && win.isFullScreen()),
    };
  });
  if (typeof ipcMain.on === 'function') {
    ipcMain.on('win:minimize', (evt) => {
      const win = windowOf(evt);
      if (alive(win) && typeof win.minimize === 'function') win.minimize();
    });
    ipcMain.on('win:toggleMaximize', (evt) => {
      const win = windowOf(evt);
      if (!alive(win)) return;
      if (typeof win.isMaximized === 'function' && win.isMaximized()) win.unmaximize();
      else if (typeof win.maximize === 'function') win.maximize();
    });
    ipcMain.on('win:close', (evt) => {
      const win = windowOf(evt);
      if (alive(win) && typeof win.close === 'function') win.close();
    });
  }

  ipcMain.handle('guide:openEdit', () => {
    const rootDir = path.join(__dirname, '..');
    const win = new BrowserWindow({
      width: 900, height: 700, title: 'FuFumidi 编辑功能说明', backgroundColor: '#0a0f18',
      autoHideMenuBar: true, icon: windowIcon(rootDir),
    });
    win.loadFile(path.join(rootDir, 'renderer', 'edit-guide.html'));
    return { ok: true };
  });

  // 读取与指定文件同目录的同名 .lrc 歌词（音频/MIDI 断点歌词自动加载用）
  // 返回 base64 原始字节：渲染端自行做 UTF-8/Shift-JIS 解码（日文 LRC 常为 SJIS）
  ipcMain.handle('sys:readSidecarLyrics', async (_e, filePath) => {
    try {
      if (!filePath || typeof filePath !== 'string') return { ok: false, error: 'no path' };
      const dir = path.dirname(filePath);
      const base = path.basename(filePath).replace(/\.[^.]+$/, '');
      for (const cand of [base + '.lrc', base + '.LRC']) {
        const p = path.join(dir, cand);
        if (fs.existsSync(p)) {
          const buf = await fs.promises.readFile(p);
          return { ok: true, path: p, b64: buf.toString('base64'), bytes: buf.length };
        }
      }
      return { ok: false, error: 'not found' };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });

  // 选择封面图片 → data URL（供曲目标签封面）
  ipcMain.handle('sys:pickCover', async () => {
    try {
      const { dialog } = require('electron');
      const r = await dialog.showOpenDialog({
        properties: ['openFile'],
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }],
      });
      if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
      const p = r.filePaths[0];
      const buf = await fs.promises.readFile(p);
      const ext = path.extname(p).slice(1).toLowerCase() || 'png';
      const mime = ext === 'jpg' ? 'jpeg' : ext;
      if (buf.length > 6 * 1024 * 1024) return { ok: false, error: '图片过大（>6MB）' };
      return { ok: true, dataUrl: 'data:image/' + mime + ';base64,' + buf.toString('base64') };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });

  // 开机自启：查询 / 设置（登录时启动）
  ipcMain.handle('app:autostart:get', () => {
    try { return { ok: true, openAtLogin: !!app.getLoginItemSettings().openAtLogin }; }
    catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });
  ipcMain.handle('app:autostart:set', (_e, open) => {
    try {
      app.setLoginItemSettings({ openAtLogin: !!open, path: process.execPath });
      return { ok: true, openAtLogin: !!app.getLoginItemSettings().openAtLogin };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });

  // 清除用户数据：下载的模型 / 下载的音色 / 资源中心安装的依赖（GPU 增强包等）/ 播放类本地数据
  // 不删除 MIDI 曲库、歌单与收藏（这些可在应用内自行管理）
  ipcMain.handle('app:clearUserData', async (_e, scopes) => {
    const list = Array.isArray(scopes) ? scopes : ['models', 'soundfonts', 'deps', 'playdata'];
    const done = [];
    try {
      const ud = app.getPath('userData');
      // 新旧两处都要清：数据根目录（工具目录旁）与旧版 userData 位置
      const legacySf = path.join(ud, 'fufumidi', 'soundfonts');
      const rm = (p) => { try { fs.rmSync(p, { recursive: true, force: true }); return true; } catch (e) { return false; } };
      if (list.includes('models')) {
        rm(Paths.modelsDir());
        rm(path.join(ud, 'fufumidi', 'models'));
        done.push('models');
      }
      if (list.includes('soundfonts')) {
        rm(Paths.soundfontsDir());
        rm(legacySf);
        done.push('soundfonts');
      }
      if (list.includes('deps')) {
        // 资源中心安装的依赖：GPU 增强包（CUDA / ROCm / XPU 实际装到这里的 site-packages）
        // 及其残留的 pip 下载缓存。这些都是可在资源中心重新安装的，按「清除数据」语义一并清掉。
        rm(Paths.gpuEnhanceRoot());
        rm(path.join(ud, 'fufumidi', 'gpu-enhancements'));
        rm(Paths.pipCacheDir());
        rm(path.join(ud, 'fufumidi', 'pip-cache'));
        // 第三方缓存（HF / matplotlib / numba）：同样可在下次使用时自动重建
        rm(Paths.cacheRoot());
        done.push('deps');
      }
      if (list.includes('playdata')) { done.push('playdata'); }
      // 清空模型后需要重建内置模型 junction → 提示前端重启应用
      const needRestart = done.includes('models') || done.includes('deps');
      return { ok: true, done, needRestart };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });

  // 数据目录概览：依赖 / 环境 / 模型 / 缓存的统一落点（供设置页与资源中心展示）
  ipcMain.handle('system:dataRoot', async () => {
    try { return await Paths.overview(); }
    catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });
  // 在资源管理器中打开数据根目录（或某个子目录）
  ipcMain.handle('system:openDataRoot', (_e, sub) => {
    try {
      const sub2 = String(sub == null ? '' : sub);
      // 只允许数据根目录下的子目录名：拒绝 .. 与路径分隔符，避免被拼出任意路径
      const root = Paths.dataRoot();
      let target = root;
      if (sub2 && !/[\\/]/.test(sub2) && sub2 !== '.' && sub2 !== '..') {
        const cand = Paths.legacyOf(sub2) || path.join(root, sub2);
        if (fs.existsSync(cand)) target = cand;
      }
      shell.openPath(target);
      return { ok: true, dir: target };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });
  // 打开输出位置：文件存在则在资源管理器/访达中定位；否则打开其所在目录，再兜底下载目录
  ipcMain.handle('shell:openOutput', async (_e, p) => {
    try {
      if (p && fs.existsSync(p)) { shell.showItemInFolder(p); return { ok: true }; }
      if (p) {
        const dir = path.dirname(p);
        if (fs.existsSync(dir)) { shell.openPath(dir); return { ok: true }; }
      }
      const dl = app.getPath('downloads');
      if (fs.existsSync(dl)) shell.openPath(dl);
      return { ok: true };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });
}

module.exports = { registerSystemIpc };
