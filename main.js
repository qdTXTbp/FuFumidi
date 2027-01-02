// ============================================================
// FuFumidi —— Electron 主进程
// 纯离线本地应用：加载内置 renderer 界面 + 本地 Python 转录引擎子进程
// ============================================================
require('./main/stdio').guardOutputPipes();
const { app, BrowserWindow, session, dialog, shell, Menu, ipcMain, net, Tray, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const { spawn } = require('child_process');
function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(filePath);
    s.on('error', reject);
    s.on('data', d => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
  });
}
const { createIntegrity } = require('./integrity');
const Paths = require('./main/paths');
const { protocol, nativeImage } = require('electron');
require('./main/audio-media').registerMediaScheme(protocol);
const { installLogging } = require('./main/log');
const GpuService = require('./main/gpu');
const {
  gpuEnhanceDir,
  gpuEnhanceSite,
  gpuEnhanceView,
  installedGpuKinds,
  inferGpuKind,
  writeGpuManifest,
  installGpuSite,
  isSplitPackagePath,
  combineSplitParts,
  GPU_KINDS,
  KIND_LABEL,
  isGpuKind,
  requiredPython,
  fitsPython,
  readGpuManifest,
} = GpuService;
const { createEngineService } = require('./main/engine');
const { DEFAULT_SETTINGS, SETTINGS_PATH, readSettings, writeSettings } = require('./main/settings');
const { registerUpdateIpc } = require('./main/update');
const { verifyStartup: verifyLegacyUpdateStartup, acknowledge: acknowledgeLegacyUpdate } = require('./main/update-transaction');
const KachinaUpdate = require('./main/kachina-update');
const { registerScoreIpc } = require('./main/score');
const { registerOmrIpc } = require('./main/omr');
const { createPluginService } = require('./main/plugins');
const { registerTaskQueueIpc } = require('./main/task-queue');
const { registerVideoIpc } = require('./main/video');
const { registerPresetsIpc } = require('./main/presets');
const { registerDialogsIpc } = require('./main/dialogs');
const { registerModelsIpc } = require('./main/models');
const { registerSettingsIpc } = require('./main/settings-ipc');
const { registerDiagnosticsIpc } = require('./main/diagnostics');
const { registerFeedbackIpc } = require('./main/feedback');
const { registerSystemIpc } = require('./main/system-ipc');
const { registerGpuIpc } = require('./main/gpu-ipc');
const { createRustService } = require('./main/rust');
const { createDbService } = require('./main/db');
const { registerLibraryIpc } = require('./main/library');
const { registerProjectIpc } = require('./main/project');
const { registerExportIpc } = require('./main/export');
const { getTaskCenter, registerTaskIpc } = require('./main/taskcenter');
const { registerStorageIpc } = require('./main/storage');
const { registerWallpaperIpc } = require('./main/wallpaper');
const { registerWallpaperEngineIpc } = require('./main/wallpaper-engine');
const { registerUtauIpc } = require('./main/utau');
const { registerDiffsingerIpc } = require('./main/diffsinger');
const { developmentPython } = require('./main/development-python');
const { registerCoverIpc } = require('./main/cover');
const { registerAiIpc } = require('./main/ai-generate');
const { registerAceMusicIpc } = require('./main/ace-music');
let AceMusicService = null;
const aiCredentials = require('./main/ai-credentials').createAiCredentials(app, require('electron').safeStorage);
const { registerDawprojectIpc } = require('./main/dawproject');
const { registerPluginIpc } = require('./main/plugin-host');
const { registerRvcIpc } = require('./main/rvc');
const { createHotkeys, HOTKEY_ACTIONS } = require('./main/hotkeys');
const { registerSoundfontWorkshopIpc } = require('./main/soundfonts');
const { registerUserMetaIpc } = require('./main/usermeta');
const { createWindow, configureSession, openFileFromArgv, openPath, takePendingOpen } = require('./main/window');
const Splash = require('./main/splash');
const { pyLit, parsePyJson } = require('./main/py-util');
const DownloadRegistry = require('./main/download-registry');

const APP_ID = 'com.fufumidi.app';
app.setAppUserModelId(APP_ID);

// 统一下载管理：旁路监听各下载模块**原有**的进度 IPC，登记到任务中心。
// 不改任何事件名/字段（App.vue / ViewResources / ViewModels / ViewTranscribe 都在消费它们），
// 也不接管取消（各资源页自己的 abort 表才握着断点）。见 docs/DOWNLOADS.md。
app.on('browser-window-created', (_e, win) => {
  try {
    const wc = win.webContents;
    const origSend = wc.send.bind(wc);
    wc.send = (channel, ...args) => {
      try { DownloadRegistry.observe(channel, args[0]); } catch (_) { /* 旁路失败不许影响主链路 */ }
      return origSend(channel, ...args);
    };
  } catch (_) { /* 拿不到 webContents 时退化成不登记 */ }
});

// ---------- GPU 加速开关（须在 app ready 前设置）----------
// 动态壁纸等全屏视频渲染：启用硬件视频解码 + GPU 光栅化 + 零拷贝，
// 把解码/合成从 CPU 主线程卸载到 GPU，降低 CPU 占用。
// SAFE_GPU=1：安全渲染模式（关闭上述激进开关 + 关闭硬件加速）。
// 某些显卡/虚拟显示驱动组合下 GPU 进程会一启动就 0xC0000005，
// Chromium 在连续崩溃后触发 "GPU process isn't usable" 并 FATAL 结束整个应用
// （表现为：窗口不出现 / 窗口全黑）。此时用本模式兜底。
const SAFE_GPU = process.env.FUFUMIDI_SAFE_GPU === '1';
if (SAFE_GPU) {
  // 仅关闭硬件加速。不要再叠加 --disable-gpu（实测会让应用直接退出）。
  app.disableHardwareAcceleration();
  console.warn('[FuFumidi] SAFE_GPU=1：已关闭硬件加速');
} else {
  app.commandLine.appendSwitch('enable-gpu-rasterization');
  app.commandLine.appendSwitch('enable-zero-copy');
  app.commandLine.appendSwitch('enable-accelerated-video-decode');
  app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport,HardwareMediaKeyHandling');
  // ★ 音频服务改进程内运行：本机实测（2026-10-11，装着 网易虚拟音频/Voicemeter/Lenovo E03
  //   等虚拟音频驱动的机器）独立音频服务进程会被反复打断 —— AudioContext 以 running 出生
  //   却在数秒内被压回 suspended、resume() 的 Promise 永不返回、时钟冻结，任何重建都救不回
  //   正在坏掉的服务连接。进程内音频绕开这条 RPC 链路，实测 context 可长期保持 running。
  app.commandLine.appendSwitch('disable-features', 'AudioServiceOutOfProcess');
  // 视情况启用 angle 后端
  app.commandLine.appendSwitch('use-angle', 'default');
}
// 关闭 GPU 子进程沙箱：与 renderer 沙箱同源问题——装有虚拟显示适配器
// （向日葵/Oray IDD、MuMu 等）或第三方注入驱动的机器上，GPU 进程在沙箱内
// 一启动就以 0xC0000005 崩溃，表现为窗口不出现或全黑。
app.commandLine.appendSwitch('disable-gpu-sandbox');
// GPU 进程崩溃次数达到上限后 Chromium 会 FATAL 退出整个应用。
// 去掉这个上限：宁可退化为软件渲染，也不要整个应用起不来。
app.commandLine.appendSwitch('disable-gpu-process-crash-limit');
// Chromium 的磁盘缓存（Cache / Code Cache / GPUCache）同样不留在 C 盘用户目录。
// 只重定向「磁盘缓存」，不动 sessionData —— IndexedDB / LocalStorage 里存着曲库字节与歌单，
// 改 sessionData 等于换用户目录，会丢数据。必须在 app ready 之前设置。
try {
  const chromiumCache = Paths.cacheDir('chromium');
  if (chromiumCache) app.commandLine.appendSwitch('disk-cache-dir', chromiumCache);
} catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }

const isDev = !app.isPackaged;

// ---------- 单实例锁：保证双击 .mid 打开进同一个窗口 ----------
// ★ v6.0.0 E2E（scripts/e2e）：测试要并行起多个实例、且不抢用户正在用的窗口 →
//   由 FUFUMIDI_E2E=1 跳过单实例锁；正常启动行为完全不变。
const E2E_MODE = !!process.env.FUFUMIDI_E2E;
const gotLock = E2E_MODE ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  if (!E2E_MODE) app.on('second-instance', (_e, argv) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) { if (win.isMinimized()) win.restore(); if (!win.isVisible()) win.show(); win.focus(); }
    openFileFromArgv(argv, (p) => openPath({ BrowserWindow, fs }, p));
  });

  app.whenReady().then(async () => {
    DbService = createDbService({ app, path, fs });
    let startup;
    let kachinaStartup;
    // 兼容 7.9.1 及更早版本的升级交接：旧版本自己的更新 worker 以 FUFUMIDI_UPDATE_TOKEN
    // 启动新版本，新版本只需完成校验并回执 ready；新版自身的更新全部走 Kachina。
    if (process.env.FUFUMIDI_UPDATE_TOKEN) {
      try {
        startup = await verifyLegacyUpdateStartup({ app, dataRoot: fs.realpathSync(Paths.dataRoot()), db: DbService });
      } catch (error) {
        console.error('[update] preflight failed:', error);
        app.exit(1);
        return;
      }
    } else if (process.env.FUFUMIDI_KACHINA_TOKEN) {
      try {
        kachinaStartup = await KachinaUpdate.verifyStartup({
          app,
          dataRoot: fs.realpathSync(Paths.dataRoot()),
          db: DbService,
          token: process.env.FUFUMIDI_KACHINA_TOKEN,
          stateDir: process.env.FUFUMIDI_KACHINA_STATE,
        });
      } catch (error) {
        console.error('[update] kachina preflight failed:', error);
        KachinaUpdate.reportFailure({
          stateDir: process.env.FUFUMIDI_KACHINA_STATE,
          token: process.env.FUFUMIDI_KACHINA_TOKEN,
          error,
        });
        app.exit(1);
        return;
      }
    }
    configureSession({ session, dialog, app });
    try { installLogging({ app, dir: Paths.logDir(), fs }); } catch (e) { try { require('./main/log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    // 更新器自愈：旧事务更新（≤7.9.1）不会替换安装根的 FuFumidi.update.exe，
    // 启动时把随包副本（resources/app.asar.unpacked/updater/）同步过去。
    try {
      const updaterSync = KachinaUpdate.syncBundledUpdater({ app });
      if (updaterSync && updaterSync.updated) {
        try { require('./main/log').write('INFO', 'updater sync', 'synced bundled updater'); } catch (_) { /* 日志失败不影响启动 */ }
      }
    } catch (error) {
      try { require('./main/log').write('WARN', 'updater sync failed', String((error && error.message) || error)); } catch (_) { /* 日志失败不影响启动 */ }
    }
    registerSystemIpc({ ipcMain, integrity, BrowserWindow, path, shell, app, fs, spawnEngine, dialog });
    registerUpdateIpc({ ipcMain, shell, dialog, BrowserWindow, app, path, fs, net, readSettings, writeSettings, getDb: () => DbService });
    // 热补丁：与版本更新解耦的小改动通道，启动后延迟自动验签+静默应用。
    // 只在打包版生效（开发版直接用工作区源码），FUFUMIDI_NO_HOTPATCH=1 可彻底关闭。
    require('./main/hotpatch').registerHotpatchIpc({ ipcMain, net, app, BrowserWindow, readSettings });
    registerScoreIpc({ ipcMain, dialog, BrowserWindow, app, path, fs, runEngineInline, spawnEngine });
    registerOmrIpc({ ipcMain, BrowserWindow, app, path, fs, shell, net, bundledPython });
  // C2 TaskCenter：全局长任务中心（进度/取消/离开页面不丢）。先建中心，再把句柄分给各业务模块。
  const taskCenter = getTaskCenter({
    readGpu: require('./main/runtime-budget').nvidiaSample,
    emit: (ev) => {
      for (const w of BrowserWindow.getAllWindows()) {
        try { w.webContents.send('task:update', ev); } catch (e) { try { require('./main/log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
      }
    },
  });
    registerTaskQueueIpc({ ipcMain, BrowserWindow, app, path, fs, spawnEngine, engineWorkerConvert, cancelEngineJob: (...a) => cancelJob(...a), pluginHost, readSettings, center: taskCenter, resolveSeparateModel: (id) => (ModelsService ? ModelsService.resolveSeparateModel(id) : null),
    // 分离前自愈：MSST 模型的配置是**下载时**从上游备齐的，老安装/半装状态在这里补一次
    ensureSepConfig: (id) => (ModelsService && ModelsService.ensureSepConfig ? ModelsService.ensureSepConfig(id) : null) });
    let audioLibrary;
    const videoService = registerVideoIpc({ ipcMain, dialog, BrowserWindow, app, path, fs, runEngineInline, parsePyJson, taskCenter, getAudioLibrary: () => audioLibrary });
    registerPresetsIpc({ ipcMain, runEngineInline, parsePyJson, pyLit });
    // 用户元数据（名字/作者/来源/标签/分类/排序/顶置）：资源中心四页 + 音色工坊共用一张表
    registerUserMetaIpc({ ipcMain });
    registerDialogsIpc({ ipcMain, dialog, path, fs, app, spawnEngine });
    require('./main/rhythm').registerRhythmIpc({ ipcMain, net });
    registerDiagnosticsIpc({ ipcMain, dialog, BrowserWindow, app, path, fs, spawnEngine });
    // 问题反馈上传（收集 → 脱敏 → 打包 → 上传；写仓库的令牌只在服务端）
    registerFeedbackIpc({ ipcMain, dialog, BrowserWindow, app, path, fs, spawnEngine, net, readSettings });
    // 依赖 / 环境 / 模型目录规范化：把旧版散落在 C 盘用户目录下的重型目录
    // 一次性迁移到「工具目录」旁的 FuFumidiData（迁移期间显示进度窗）。
    // 必须在模型服务、GPU 服务之前完成，避免服务拿到半成品目录。
    await prepareDataRoot();
    // 模型目录迁移 + 内置模型 junction（须在模型服务注册前完成 junction，迁移可后台）
    try { linkBundledModels(); } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
    try { healModelsDir(); } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } // 清除断链（安装器替换 resources/models 后旧 junction 目标消失）
    migrateUserModels();
    ModelsService = registerModelsIpc({ ipcMain, BrowserWindow, app, path, fs, net, modelsDir, engineDir, sha256File, readSettings, resolvePython });
    DbService.registerDbIpc({ ipcMain });
    audioLibrary = require('./main/audio-library').registerAudioLibrary({
      ipcMain, dialog, BrowserWindow, protocol, app, shell, nativeImage, Paths,
      // 打包态用内置运行时；开发态必须带脚本名才能命中 developmentPython 的
      // resources/python（含 imageio_ffmpeg），否则回落到 PATH 上的裸 python，
      // 探针第一步 import imageio_ffmpeg 就会炸成 AUDIO_DECODE。
      resolvePython: () => bundledPython() || resolvePython('audio_probe.py'),
    });
    // 可选 Rust 核心：先建好服务，供曲库文件体检/重复检测等热点路径优先使用
    const RustService = createRustService({ app, path, fs });
    RustService.registerRustIpc({ ipcMain });
    // 曲库文件服务：每个 MIDI 曲目都必须对应一个真实 .mid 文件（<数据根目录>/midi）
    registerLibraryIpc({
      ipcMain, path, fs, shell, db: DbService,
      rustInvoke: (args, timeoutMs) => RustService.invoke(args, timeoutMs),
    });
    registerSettingsIpc({ ipcMain, readSettings, writeSettings, db: DbService, credentials: aiCredentials });
    // 歌声工程文件（.fufumidi 自包含包）：保存/打开都在这里，音频字节不过 IPC
    registerProjectIpc({ ipcMain, dialog, path, fs, spawnEngine });
    require('./main/studio-io').registerStudioIO({ ipcMain, dialog, spawnEngine });
  registerTaskIpc({ ipcMain, center: taskCenter, e2e: process.env.FUFUMIDI_E2E === '1' });
  // 常规清理不含资产、曲库和草稿。高级清理只接受分类 ID，并使用独立的系统确认框。
  let maintenance;
  const storageBusy = () => app.isQuiting || videoService?.busy() || DownloadRegistry.activeCount() > 0 ||
    taskCenter.list().some(task => ['running','paused','canceling'].includes(task.status));
  const manualCleaning = registerStorageIpc({
    ipcMain,
    busy: () => maintenance?.running() || storageBusy(),
    root: Paths.dataRoot,
    retire: () => EngineService.prepareGpuChange(),
    confirm: require('./main/storage-selection').nativeConfirmation(dialog,BrowserWindow),
    trash: item => shell.trashItem(item),
    language: () => readSettings().lang,
    forgetSongs: files => DbService.removeLibraryMirrors(files),
    clearWeb: async () => {
      const s=session.defaultSession;
      const before=await s.getCacheSize();
      await s.clearCache();
      return Math.max(0,before-await s.getCacheSize());
    },
    areas: () => [
      { id: 'models', dir: Paths.modelsDir() },
      { id: 'hfModels', dir: Paths.hfCacheDir() },
      { id: 'soundfonts', dir: Paths.soundfontsDir() },
      { id: 'voicebanks', dir: Paths.voicebanksDir() },
      { id: 'diffsinger', dir: Paths.diffsingerRoot() },
      { id: 'diffsingerVoicebanks', dir: Paths.diffsingerVoicebanksDir() },
      { id: 'gpuEnhancements', dir: Paths.gpuEnhanceRoot() },
      { id: 'cache', dir: Paths.cacheRoot() },
      { id: 'temp', dir: Paths.tempDir() },
      { id: 'autosave', dir: path.join(Paths.tempDir(), 'autosave') },
      { id: 'logs', dir: Paths.logDir() },
      { id: 'midi', dir: Paths.midiDir() },
    ],
  });
  maintenance = require('./main/storage-maintenance').registerMaintenance({
    ipcMain, app, root: Paths.dataRoot, version: app.getVersion(),
    stateDir: path.join(app.getPath('userData'), 'fufumidi'),
    systemTemp: app.getPath('temp'),
    busy: () => !!manualCleaning?.() || storageBusy() || EngineService.hasBusyWork(),
    idle: () => require('electron').powerMonitor.getSystemIdleTime() >= 30,
    clearWeb: async stopped => {
      const s = session.defaultSession, before = await s.getCacheSize();
      if (before < 512 * 1024 * 1024 || stopped()) return 0;
      await s.clearCache();
      return Math.max(0, before - await s.getCacheSize());
    },
  });
  registerExportIpc({ ipcMain, dialog, app, path, center: taskCenter, runEngineInline, parsePyJson });
    registerWallpaperIpc({ ipcMain, app, fs, net, runEngineInline, parsePyJson });
    registerWallpaperEngineIpc({ ipcMain, shell, app });
    registerUtauIpc({ ipcMain, BrowserWindow, path, fs, os, app, dialog, net, spawnEngine, createEngineSession: EngineService.createEngineSession });
    // DiffSinger 模块化集成：默认关闭；启用后才按需下载推理依赖与通用声码器（模块内自检）
    registerDiffsingerIpc({ ipcMain, BrowserWindow, path, fs, os, app, dialog, net, spawn, spawnEngine, createEngineSession: EngineService.createEngineSession, resolvePython, engineEnv, readSettings, writeSettings });
    require('./main/diffsinger-studio').registerDiffsingerStudio({
      ipcMain, BrowserWindow, dialog, app, Paths, engineDir, taskCenter, net,
      setupPython: bundledPython,
      resolvePython: () => bundledPython() || resolvePython(),
      runtime: () => {
        const python = resolvePython('engine_diffsinger.py');
        return { python, runtimeEnv: engineEnv({}, undefined, python) };
      },
    });
    // 翻唱模型（RVC）注册表：导入 / 列出 / 删除 / ModelScope 目录 —— 必须在翻唱之前，
    // 因为翻唱的音色下拉要读它。
    registerRvcIpc({ ipcMain, BrowserWindow, path, fs, dialog, shell, net, spawnEngine, engineEnv: coverEngineEnv, sha256File });
    require('./main/gpt-voices').register({ ipcMain, app, shell, dialog, BrowserWindow, modelsDir, sha256File, engineDir, paths: Paths });
    // 翻唱工作流（一首歌 → 分离 → 变声 → 混音 → 成品）：引擎是 engine_cover.py，
    // 变声这一步走 engine_rvc.py（导入的 RVC 模型）。
    registerCoverIpc({ ipcMain, BrowserWindow, path, fs, dialog, shell, center: taskCenter, spawnEngine, engineEnv: coverEngineEnv, readSettings, modelsService: ModelsService });
  // 可选 AI 接入，使用本地程序或用户明确选择的平台。
  registerAiIpc({ ipcMain, app, readSettings, dialog, credentials: aiCredentials });
  // ACE Music V1 Flash（本机作曲服务）：所有 HTTP 访问走主进程回环代理；
  // 作曲任务登记到任务中心（离开页面不丢），应用内安装（CLI / 运行时 / 模型），
  // 应用退出时关闭本应用拉起的本地服务。
  AceMusicService = registerAceMusicIpc({
    ipcMain, Paths, readSettings, writeSettings, dialog, BrowserWindow,
    getAudioLibrary: () => audioLibrary, center: taskCenter,
    FastDL: require('./main/fast-download')({ net, fs, path }),
    sha256File,
    runEngineInline,
  });
  // P2-5 DAW 互通：DAWproject 导出（渲染进程出 XML，主进程写 ZIP）
  registerDawprojectIpc({ ipcMain, dialog, BrowserWindow, app });
  // P2-1 VST3 离线渲染：宿主解释器由 plugin.host_python 指定（不在安装包内）
  registerPluginIpc({ ipcMain, app, dialog, BrowserWindow, readSettings, writeSettings, rootDir: __dirname });
    registerSoundfontWorkshopIpc({ ipcMain, BrowserWindow, app, path, fs, net });
    registerPluginsIpc({ center: taskCenter, net });
    registerGpuIpc({
      ipcMain, dialog, BrowserWindow, app, path, fs, net, spawn,
      stopEngineWorker: EngineService.prepareGpuChange, resetBaseToCpu,
      installedGpuKinds, gpuEnhanceDir, gpuEnhanceSite,
      inferGpuKind, writeGpuManifest, installGpuSite,
      isSplitPackagePath, combineSplitParts,
      GPU_KINDS, KIND_LABEL, isGpuKind, requiredPython, fitsPython, readGpuManifest,
      currentPythonMinor, pythonForMinor,
      engineDir, engineEnv, resolvePython,
      runEngineInline, parsePyJson,
    });
    /* ---------- 启动页（splash）→ 主窗口 ----------
       · 正常启动：先显示一张 480×300 的居中启动卡（窗口就是卡片大小，不占满屏），
         主窗口隐藏加载；渲染层**等曲库恢复落定**后发 app:ui-ready，启动卡在 100%
         停顿一下、播退场动画 → 主窗口全程在背后完成首帧绘制，最后聚焦主窗口并淡出启动卡。
       · E2E：跳过启动页，避免测试脚本拿到错误的窗口目标。 */
    const noSplash = process.env.FUFUMIDI_E2E === '1';
    const splash = noSplash ? null : Splash.create({ BrowserWindow, screen, rootDir: __dirname });
    /* 启动页节奏（毫秒）。
       ★ 渲染层现在要等「曲库恢复完成」才发 app:ui-ready，但"数据好了"不等于
         "动画看够了"：快机器上启动页可能只闪一下。所以这里再加两道：
         · SPLASH_MIN_MS：启动页最短露脸时间（从窗口创建算起）；
         · SPLASH_HOLD_MS：100% 之后停顿一下，让"准备就绪"可读，也更像一次收尾。 */
    const SPLASH_MIN_MS = 1800;
    const SPLASH_HOLD_MS = 550;
    const splashCreatedAt = Date.now();
    let splashReady = false;
    let splashLatest = { stage: 0, pct: 18, key: 'engine' };
    let splashDone = false;
    let splashRevealed = false;
    let splashFallback = null;

    const pushSplash = (stage, pct, key) => {
      splashLatest = { stage, pct, key };
      if (splash && splashReady) Splash.sendStatus(splash, stage, pct, key);
    };
    ipcMain.on('splash:ui-ready', () => {
      splashReady = true;
      if (splash) Splash.sendStatus(splash, splashLatest.stage, splashLatest.pct, splashLatest.key);
    });

    function finishSplash() {
      if (splashDone) return;
      splashDone = true;
      if (splashFallback) { clearTimeout(splashFallback); splashFallback = null; }
      if (!splash) return;
      Splash.sendStatus(splash, 2, 100, 'ready');
      const wait = Math.max(0, SPLASH_MIN_MS - (Date.now() - splashCreatedAt)) + SPLASH_HOLD_MS;
      setTimeout(() => {
        if (!splash || splash.isDestroyed()) { revealMain(); return; }
        // ★ 先把主窗口在启动卡背后显示出来并完成首帧绘制；再让启动卡播退场动画
        //   （上浮淡出）。退场结束会回 splash:dismissed → revealMain 聚焦主窗口。
        primeMain();
        Splash.sendDismiss(splash);
        // 正常情况下渲染层退场结束会回 splash:dismissed；这里再加一道超时兜底
        setTimeout(revealMain, 1400);
      }, wait);
    }

    /** 在启动卡背后准备主窗口（让 Chromium 先把首页首帧画完） */
    function primeMain() {
      if (splashRevealed) return;
      try {
        if (mainWin && !mainWin.isDestroyed()) {
          if (!mainWin.isVisible()) mainWin.showInactive();   // 不抢焦点
          mainWin.maximize();
        }
      } catch (e) { /* 忽略：窗口可能已关闭 */ }
    }

    /** 启动卡退场结束：确保主窗口可见并聚焦，再淡出启动窗口 */
    function revealMain() {
      if (splashRevealed) return;
      splashRevealed = true;
      try {
        if (mainWin && !mainWin.isDestroyed()) {
          if (!mainWin.isVisible()) mainWin.show();
          mainWin.maximize();
          mainWin.focus();
        }
      } catch (e) { /* 忽略：窗口可能已关闭 */ }
      if (splash) Splash.fadeOut(splash, 200);
    }

    const hiddenTest = noSplash && process.env.FUFUMIDI_E2E_HIDDEN === '1';
    const mainWin = createWindow({ BrowserWindow, shell, pluginHost, dialog, app, rootDir: __dirname, show: noSplash && !hiddenTest });
    require('./main/mcp').registerMcpIpc({ ipcMain, app, win: mainWin, rootDir: __dirname });
    if (hiddenTest) {
      mainWin.setSkipTaskbar(true);
      mainWin.webContents.setAudioMuted(true);
    }
    formatService = require('./main/format').registerFormatIpc({
      getAudioLibrary: () => audioLibrary,
      ipcMain, win: mainWin, BrowserWindow, shell, taskCenter, dialog, engineDir,
      resolvePython: () => bundledPython() || resolvePython()
    });
    publicationService = require('./main/creation-publish').registerPublication({
      ipcMain, win: mainWin, taskCenter, dialog, shell, version: app.getVersion(),
      resolvePython: () => bundledPython() || resolvePython()
    });
    const refreshIcons = afterUpdate => require('./main/windows-brand').refreshBrand({
      app, win: mainWin, shell, rootDir: __dirname, appId: APP_ID, afterUpdate,
    }).catch(err => console.warn('[icons]', err.code || err.message));
    if (!startup && !kachinaStartup) mainWin.webContents.once('did-finish-load', () => void refreshIcons(false));
    if (startup) {
      const onUpdateReady = (event) => {
        if (event.sender !== mainWin.webContents) return;
        ipcMain.removeListener('app:ui-ready', onUpdateReady);
        Promise.resolve().then(() => acknowledgeLegacyUpdate({ ...startup, db: DbService }))
          .then(() => refreshIcons(true))
          .catch((error) => { console.error('[update] startup verification failed:', error); app.exit(1); });
      };
      ipcMain.on('app:ui-ready', onUpdateReady);
    } else if (kachinaStartup) {
      const onKachinaReady = (event) => {
        if (event.sender !== mainWin.webContents) return;
        ipcMain.removeListener('app:ui-ready', onKachinaReady);
        try {
          KachinaUpdate.acknowledge({
            stateDir: kachinaStartup.stateDir,
            token: kachinaStartup.token,
            db: DbService,
            dataRoot: kachinaStartup.dataRoot,
            offlineDataRoot: kachinaStartup.offlineDataRoot,
          });
        } catch (error) {
          console.error('[update] kachina confirmation failed:', error);
          KachinaUpdate.reportFailure({
            stateDir: kachinaStartup.stateDir,
            token: kachinaStartup.token,
            error,
          });
          app.exit(1);
        }
      };
      ipcMain.on('app:ui-ready', onKachinaReady);
    }
    if (!noSplash) {
      ipcMain.on('app:ui-ready', () => finishSplash());
      ipcMain.on('splash:dismissed', () => revealMain());
      splashFallback = setTimeout(() => finishSplash(), 15000);
      mainWin.webContents.on('did-finish-load', () => pushSplash(1, 66, 'models'));
      // 启动页自身加载失败 / 主界面加载失败：都不要把用户卡在深色启动页上
      if (splash) splash.webContents.on('did-fail-load', () => setTimeout(() => finishSplash(), 600));
      mainWin.webContents.on('did-fail-load', () => finishSplash());
    }
    // Isolated UI tests must never register a second desktop tray icon.
    app.on('before-quit', () => { app.isQuiting = true; });
    if (!E2E_MODE) setupTray({ win: mainWin, app, readSettings, writeSettings, hasTasks: storageBusy, dialog, rootDir: __dirname });

    /* ---------- 操作系统级全局热键 ----------
       默认**一个都不注册**（设置里 global_hotkeys 为空）：系统级热键会和其他软件抢键，
       必须由用户在「设置 → 快捷键 → 全局热键」里显式录制并启用。
       渲染进程通过 hotkeys:apply 改键，改完立即生效；注册失败会如实回传「被占用」。 */
    const hotkeys = createHotkeys({
      readSettings,
      writeSettings,
      getWindow: () => mainWin,
    });
    hotkeys.init();
    ipcMain.handle('hotkeys:get', () => ({
      actions: HOTKEY_ACTIONS,
      ...hotkeys.getState(),
      map: hotkeys.getState().map || hotkeys.readMap(),
    }));
    ipcMain.handle('hotkeys:apply', (_e, map) => hotkeys.apply(map, { persist: true }));
    app.on('will-quit', () => hotkeys.dispose());
    Menu.setApplicationMenu(null); // 隐藏默认菜单栏，界面更清爽

    // 启动参数里带上 .mid/.midi 时（例如：双击文件 / 命令行调用）自动打开
    setTimeout(() => openFileFromArgv(process.argv, (p) => openPath({ BrowserWindow, fs }, p)), 600);
// 渲染进程就绪后主动来取「待打开的文件」。
// 为什么需要：上面这个 600ms 定时器和渲染进程的订阅是**竞态** ——
// 双击 .mid 时应用冷启动，600ms 往往早于 Vue 挂载完成，那一次 send 就丢了。
// 有了这个取件口，无论谁先谁后都不会漏。（实测：前端此前**根本没订阅** open-file，
// 所以双击等于完全没反应；订阅补上后仍需要这个兜底来消除竞态。）
ipcMain.handle('open-file:take', () => takePendingOpen());

    app.on('activate', () => {
      const wins = BrowserWindow.getAllWindows();
      if (!wins.length) {
        const win = createWindow({ BrowserWindow, shell, pluginHost, dialog, app, rootDir: __dirname });
        require('./main/mcp').registerMcpIpc({ ipcMain, app, win, rootDir: __dirname });
        return;
      }
      const win = wins[0];
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.show();
      win.focus();
    });
  });
}

// ---------- Python 路径解析（跨平台 + 内置运行时优先） ----------
// 内置运行时：打包时用 python-build-standalone 分发自包含 CPython + 预装依赖，
// 使应用在任意平台开箱即用，无需用户安装 Python。
// ---------- 系统托盘：仅显式选择时隐藏，最小化始终走系统任务栏 ----------
let _tray = null;
function setupTray({ win, app, readSettings, writeSettings, hasTasks, dialog, rootDir }) {
  const showWin = () => {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  };
  const close = require('./main/window-close').attachWindowClose({
    win, app, readSettings, writeSettings, hasTasks, dialog, reveal: showWin,
    hasTray: () => !!_tray && !_tray.isDestroyed(),
  });
  try {
    const iconCandidates = [
      path.join(rootDir, 'renderer', 'dist', 'app-icon.png'),
      path.join(process.resourcesPath || '', 'icon.png'),
      path.join(rootDir, 'build', 'icon.png'),
      path.join(rootDir, 'build', 'icon.ico'),
    ];
    const iconPath = iconCandidates.find(p => { try { return p && fs.existsSync(p); } catch (_) { return false; } });
    if (!iconPath) throw new Error('托盘图标缺失: ' + iconCandidates.join(' , '));
    _tray = new Tray(iconPath);
    app.once('will-quit', disposeTray);
    _tray.setToolTip('FuFumidi');
    _tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示主窗口', click: showWin },
      { label: '播放 / 暂停', click: () => { if (!win.isDestroyed()) win.webContents.send('tray:control', 'playpause'); } },
      { label: '下一首', click: () => { if (!win.isDestroyed()) win.webContents.send('tray:control', 'next'); } },
      { type: 'separator' },
      { label: '退出', click: () => close.quit() },
    ]));
    _tray.on('double-click', showWin);
  } catch (e) {
    console.warn('[tray] 托盘初始化失败（关闭时将询问是否退出）:', e && e.message);
    disposeTray();
  }
}
function disposeTray() {
  const tray = _tray;
  _tray = null;
  if (tray && !tray.isDestroyed()) tray.destroy();
}
function bundledPython() {
  const names = process.platform === 'win32' ? ['python.exe'] : ['python', 'python3'];
  const roots = [
    path.join(process.resourcesPath, 'python'),   // 打包后 extraResources 分发到 resources/python
    path.join(__dirname, '..', 'python'),         // 打包后随 app 分发（兼容旧布局）
    path.join(__dirname, 'python'),
    path.join(__dirname, 'engine', 'python'),
  ];
  for (const root of roots) {
    for (const n of names) {
      const p = path.join(root, n);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}
/**
 * 补齐内置 Python 运行时的 VC++ 运行库（仅 Windows，进程内只做一次）。
 *
 * 干净 Windows 不自带 VC++ 2015-2022 x64 运行库，torch / onnxruntime 会以
 * WinError 126 加载失败（表现为「模型运行时」自检里 universal / piano /
 * muscriptor 三组全 broken，转录引擎整条不可用）。
 *
 * 为什么不能只放在 resources/python 里：更新器的 ignoreFolderPath 跳过
 * resources/python，老用户更新后拿不到那份 DLL。所以在 resources/vcredist
 * （不在忽略列表，更新会带上）另存一份，首次用到引擎时补进 python 目录。
 */
let _vcDllsEnsured = false;
function ensureRuntimeDlls(pyExe) {
  if (_vcDllsEnsured || process.platform !== 'win32') return;
  _vcDllsEnsured = true;
  try {
    const pyDir = path.dirname(pyExe);
    const src = path.join(process.resourcesPath, 'vcredist');
    if (!fs.existsSync(src) || !fs.existsSync(pyDir)) return;
    for (const f of fs.readdirSync(src)) {
      if (!/\.dll$/i.test(f)) continue;
      const dst = path.join(pyDir, f);
      if (fs.existsSync(dst)) continue;
      try { fs.copyFileSync(path.join(src, f), dst); } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
    }
  } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
}
// ---- 独立 Python 3.12 引擎运行时 ----
// ROCm 增强包只有 cp312 轮子，而内置运行时是 3.11，所以需要第二套完整运行时。
// 约定：目录名 resources/python312，**必须带 .fufumidi-engine-ready 标记**才算可用——
// 标记由 scripts/bundle-python312.js 在依赖装齐后写入。没有标记就不切过去，
// 否则引擎会在一个缺依赖的 3.12 里跑，整条转录链路直接不可用。
const PY312_READY_MARK = '.fufumidi-engine-ready';
const PY312_DIRS = [
  () => path.join(process.resourcesPath, 'python312'),
  () => path.join(__dirname, '..', 'python312'),
  () => path.join(__dirname, 'python312'),
  () => path.join(__dirname, 'resources', 'python312'),
];
function bundledPython312() {
  const names = process.platform === 'win32' ? ['python.exe'] : ['python', 'python3'];
  for (const dir of PY312_DIRS) {
    let d;
    try { d = dir(); } catch (_) { continue; }
    if (!fs.existsSync(path.join(d, PY312_READY_MARK))) continue;
    for (const n of names) {
      const p = path.join(d, n);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}
/** 运行时目录里的 CPython 次版本（读 python3XX.dll，避免起子进程探测） */
function pythonMinorOfDir(dir) {
  // 注意：不要写成 readdir().map(f => f.match(re) || []).find(Boolean) ——
  // 空数组 [] 是 truthy，find(Boolean) 会命中第一个 **不匹配** 的条目并返回 []，
  // 于是拼出 'undefined.undefined'（实测就是这么冒出来的）。这里显式逐个匹配。
  try {
    for (const f of fs.readdirSync(dir)) {
      const m = /^python(\d)(\d+)\.dll$/i.exec(f);
      if (m) return m[1] + '.' + m[2];
    }
  } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
  return null;
}
/** 指定次版本的可用解释器（'3.12' 为空表示独立运行时尚未就绪） */
function pythonForMinor(minor) {
  if (String(minor) === '3.12') return bundledPython312();
  return bundledPython();
}
/** 当前实际会用的引擎 Python 次版本（供 GPU 增强包判断能否加载） */
function currentPythonMinor() {
  try {
    const exe = resolvePython('music2midi.py');
    return pythonMinorOfDir(path.dirname(exe)) || '3.12';
  } catch (_) { return '3.12'; }
}
function resolvePython(script) {
  const s = readSettings();
  if (s.engine_path && fs.existsSync(s.engine_path)) return s.engine_path;  // 用户显式指定优先
  // 装了 rocm 且有就绪的 3.12 运行时 → 切过去（ROCm 只有 cp312 轮子）。
  // 没有 3.12 运行时不硬切：那会让整个引擎跑在缺依赖的解释器上。
  // 这种情况下 rocm 的 site-packages 会被 engineEnv() 过滤掉，等价于「已安装未启用」。
  if (installedGpuKinds().indexOf('rocm') >= 0) {
    const p312 = bundledPython312();
    if (p312) { ensureRuntimeDlls(p312); return p312; }
  }
  const b = bundledPython();
  if (b) { ensureRuntimeDlls(b); return b; }                                   // 内置运行时其次
  if (process.env.FUFUMIDI_PYTHON && fs.existsSync(process.env.FUFUMIDI_PYTHON)) return process.env.FUFUMIDI_PYTHON;
  const local = developmentPython(__dirname, script, app.isPackaged, process.platform);
  if (local) return local;
  if (process.platform === 'win32') {
    // 开发机已知的完整环境（含 torch/demucs，供钢琴/人声分离模式）
    if (fs.existsSync('D:/manga-image-translator/Miniconda3/python.exe')) return 'D:/manga-image-translator/Miniconda3/python.exe';
    return 'python';
  }
  return 'python3';
}

// ---------- 引擎子进程（通用：music2midi.py / smart_midi.py） ----------
// engine 目录：打包后 engine/**/* 被 asarUnpack 到 resources/app.asar.unpacked/engine。
// Python 子进程读不了 asar 归档内的文件，必须指向真实文件系统路径。
function engineDir() {
  const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked', 'engine');
  if (fs.existsSync(path.join(unpacked, 'music2midi.py'))) return unpacked;
  return path.join(__dirname, 'engine');
}

// ---------- 数据目录规范化（依赖 / 环境 / 模型 / 缓存的唯一落点） ----------
// 默认落在「工具目录」旁的 FuFumidiData/，不挤占 C 盘；安装目录不可写时
// 自动回退用户数据目录。升级自旧版时，把旧位置的重型目录一次性迁移过来。
async function prepareDataRoot() {
  let pending = [];
  try { pending = Paths.pendingMigration(); } catch (e) { console.warn('[data-root] 检查失败:', e && e.message); }
  if (!pending.length) {
    // 记下本次用的数据根：下次换安装位置/重装时靠它把旧目录找回来（见 paths.js rememberRoot）
    try { Paths.rememberRoot(); } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
    console.log('[data-root] ' + Paths.dataRoot() + ' (from=' + Paths.rootFrom() + ')');
    return;
  }
  const totalBytes = pending.reduce((a, b) => a + (b.size || 0), 0);
  const mb = Math.ceil(totalBytes / 1048576);
  let splash = null;
  const setText = (txt, pct) => {
    if (!splash || splash.isDestroyed()) return;
    try {
      splash.webContents.executeJavaScript(
        'window.__t(' + JSON.stringify(txt) + ',' + (pct == null ? 'null' : Number(pct)) + ')', true
      ).catch(() => {});
    } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
  };
  try {
    splash = new BrowserWindow({
      width: 460, height: 180, frame: false, resizable: false, movable: false, maximizable: false,
      minimizable: false, alwaysOnTop: true, skipTaskbar: true, show: false, backgroundColor: '#12151b',
      // sandbox 置 false：见 main/window.js 同名注释——部分机器上开启沙箱会让
      // GPU/渲染子进程一启动就 0xC0000005，进而拖垮整个应用。
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false, devTools: false },
    });
    splash.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(dataRootSplashHtml()));
    splash.once('ready-to-show', () => { try { splash.show(); } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } });
  } catch (_) { splash = null; }
  setText('正在把依赖与模型迁移到工具目录（约 ' + mb + ' MB，仅首次）…', 0);
  let rep = { moved: [], failed: [] };
  try {
    rep = await Paths.runMigration(pending, (p) => {
      const verb = p.phase === 'copy' ? '正在复制' : p.phase === 'verify' ? '正在校验副本' : '正在处理';
      const pct = p.size ? Math.round((p.copied || 0) / p.size * 100) : null;
      setText(verb + ' ' + p.name + '（' + p.index + '/' + p.total + '）' + (pct != null ? ' ' + pct + '%' : ''), pct);
    });
  } catch (e) {
    console.warn('[data-root] 迁移异常:', e && e.message);
  }
  // 迁移失败项：本次运行继续沿用旧路径（旧数据仍可用），下次启动会重试
  for (const f of rep.failed) {
    try { Paths.useLegacyFor(f.name, Paths.legacyPathOf(f.name)); } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
  }
  if (splash && !splash.isDestroyed()) { try { splash.destroy(); } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } }
  try { Paths.rememberRoot(); } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
  console.log('[data-root] root=' + Paths.dataRoot() + ' (from=' + Paths.rootFrom() + ') moved=[' + rep.moved.join(',') + '] failed=' + JSON.stringify(rep.failed));
}
function dataRootSplashHtml() {
  return '<!doctype html><html><head><meta charset="utf-8"><title>FuFumidi</title><style>'
    + 'html,body{margin:0;height:100%;background:#12151b;color:#e9ebef;'
    + 'font:13px/1.7 "Microsoft YaHei",system-ui,-apple-system,sans-serif;'
    + 'display:flex;align-items:center;justify-content:center;flex-direction:column;gap:14px;user-select:none}'
    + '.t{font-size:13px;opacity:.92;padding:0 24px;text-align:center}'
    + '.s{font-size:11px;opacity:.5}'
    + '.b{width:320px;height:5px;border-radius:3px;background:#252a34;overflow:hidden}'
    + '.b i{display:block;height:100%;width:0%;border-radius:3px;background:#5b9cf8;transition:width .25s ease}'
    + '.b.ind i{width:36%;animation:r 1.15s linear infinite}'
    + '@keyframes r{0%{transform:translateX(-100%)}100%{transform:translateX(320%)}}'
    + '</style></head><body><div class="t" id="t">正在准备数据目录…</div>'
    + '<div class="b ind" id="b"><i id="i"></i></div>'
    + '<div class="s">把依赖与模型集中到工具目录，避免占用 C 盘</div>'
    + '<script>window.__t=function(s,p){'
    + 'var e=document.getElementById("t");if(e)e.textContent=s;'
    + 'var b=document.getElementById("b"),i=document.getElementById("i");'
    + 'if(!b||!i)return;'
    + 'if(p==null||p<=0){b.className="b ind";i.style.width="36%";}'
    + 'else{b.className="b";i.style.width=Math.min(100,p)+"%";}'
    + '};</script></body></html>';
}
// 模型目录双轨制：
//   用户模型 → 数据根目录（<工具目录>/FuFumidiData/models），不挤占 C 盘
//   内置模型 → resources/models（extraResources，只读分发）
// 引擎只看 FUFUMIDI_MODELS_DIR（数据根目录）；内置模型通过 NTFS junction 透出（免管理员权限）
function bundledModelsDir() {
  return Paths.bundledModelsDir();
}
function userModelsDir() {
  return Paths.modelsDir();
}
function modelsDir() {
  return userModelsDir();
}
// 为内置模型的每个顶层「目录」创建 junction（已存在同名真实目录则跳过）。
function linkBundledModels() {
  const from = bundledModelsDir(), to = userModelsDir();
  try {
    for (const name of fs.readdirSync(from)) {
      // Repairs overlay damaged components in user data. Never point writes into the app.
      if (name.toLowerCase() === "dettato") continue;
      const src = path.join(from, name);
      let st = null;
      try { st = fs.statSync(src); } catch (_) { continue; }
      if (!st.isDirectory()) continue;
      const dst = path.join(to, name);
      if (fs.existsSync(dst)) continue;
      try { fs.symlinkSync(src, dst, 'junction'); } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
    }
  } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
}
// 修复断链：安装器更新会整体替换 resources/models，旧 junction 的目标目录可能随之消失，
// 残留断链让后续 mkdir/statSync 报 ENOENT（表现为「模型下载损坏 / 无法下载」）。启动时清除断链占位。
function healModelsDir() {
  const root = userModelsDir();
  try {
    for (const name of fs.readdirSync(root)) {
      const p = path.join(root, name);
      let st = null;
      try { st = fs.statSync(p); } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
      if (!st) {
        try { fs.rmSync(p, { recursive: true, force: true }); console.warn('[models] 已移除断链占位:', name); } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
      }
    }
  } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
}
// 一次性迁移：把旧安装目录内已下载的模型复制到用户目录（升级自旧版的用户资产救援）
function migrateUserModels() {
  const to = userModelsDir();
  const flag = path.join(to, '.migrated_v1');
  if (fs.existsSync(flag)) return;
  const from = bundledModelsDir();
  try {
    fs.mkdirSync(to, { recursive: true });
    let moved = 0;
    const copyDir = (src, dst) => {
      fs.mkdirSync(dst, { recursive: true });
      for (const name of fs.readdirSync(src)) {
        const s = path.join(src, name), d = path.join(dst, name);
        const st = fs.lstatSync(s);
        if (st.isDirectory()) copyDir(s, d);
        else if (!fs.existsSync(d)) { try { fs.copyFileSync(s, d); moved++; } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } }
      }
    };
    copyDir(from, to);
    fs.writeFileSync(flag, String(new Date().toISOString()));
    console.log('[models] 用户模型迁移完成，文件数:', moved);
  } catch (e) {
    console.warn('[models] 迁移失败（忽略，下次启动重试）:', e && e.message);
  }
}
function engineEnv(extra, gpuCandidate, executable) {
  const env = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', FUFUMIDI_MODELS_DIR: modelsDir(), FUFUMIDI_MODELS_BUNDLED_DIR: bundledModelsDir() };
  // 内置 Python 必须运行在「干净」环境：宿主机的 PYTHONPATH / PYTHONHOME / PYTHONSTARTUP 等
  // 会把系统上版本不匹配或半损坏的第三方包（numpy / torch）带进来，表现为
  // 应用自检通过、转录却报 `No module named 'numpy.exceptions'`（见 issue #18）。
  // 这里只保留应用自己注入的两个编码变量，其余 PYTHON* 一律剔除。
  for (const k of Object.keys(env)) {
    if (k !== 'PYTHONIOENCODING' && k !== 'PYTHONUTF8' && /^PYTHON/i.test(k)) delete env[k];
  }
  // 依赖 / 环境 / 模型 / 缓存的统一落点：模型、torch.hub、HuggingFace、pip、
  // matplotlib、numba 的缓存与中间产物全部收进数据根目录（默认在工具目录旁），
  // 不再外泄到 C 盘的 ~/.cache、AppData\Local\pip、系统 Temp 等位置。
  Paths.applyToEnv(env);
  // 引擎侧也要能看到配置文件与版本（engine/diag.py 会打进诊断包）
  env.FUFUMIDI_SETTINGS_PATH = Paths.settingsFile();
  try { env.FUFUMIDI_APP_VERSION = app.getVersion(); } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
  // HuggingFace 令牌：主进程下载走 HTTP 头，Python 侧（huggingface_hub）只认环境变量，
  // 不注入的话引擎回退到按规格名走 HF 时会因为读不到 $HF_HOME/token 而 401
  try {
    const st = readSettings();
    if (st && st.hf_token) env.HF_TOKEN = String(st.hf_token).trim();
  } catch (_) { try { require('./main/log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
  // Match enhancement wheels to the interpreter that will actually load them.
  const minor = executable && pythonMinorOfDir(path.dirname(executable));
  GpuService.applyGpuEnv(env, minor || currentPythonMinor(), gpuCandidate);
  if (extra) Object.assign(env, extra);
  return env;
}

function coverEngineEnv(extra) {
  const py = resolvePython('engine_cover.py');
  const env = engineEnv(extra, undefined, py);
  const minor = pythonMinorOfDir(path.dirname(py)) || currentPythonMinor();
  if (installedGpuKinds().includes('rvc') && fitsPython('rvc', minor)) {
    env.FUFUMIDI_RVC_SITE = gpuEnhanceView('rvc');
    env.FUFUMIDI_RVC_PACK = path.join(gpuEnhanceDir('rvc'), 'assets');
  }
  return env;
}

// ---------- 引擎服务（main/engine.js） ----------
const EngineService = createEngineService({ resolvePython, engineDir, engineEnv });
const { spawnEngine, stopEngineWorker, runEngineInline, engineWorkerConvert, cancelJob, killAll } = EngineService;

// ---------- 插件服务（main/plugins.js） ----------
const PluginService = createPluginService({ app, path, fs, shell, ipcMain, BrowserWindow, readSettings, writeSettings, spawnEngine });
const { pluginHost, PLUGINS_USER_DIR, registerPluginsIpc } = PluginService;

function cpuFallbackWheels() {
  // 不写死文件名：运行时升过 ABI（3.11 → 3.12），写死 cp311 会在换版后静默失效。
  // 只挑与当前解释器 ABI 一致的轮子。
  const dir = path.join(process.resourcesPath, 'cpu-fallback');
  try {
    if (!fs.existsSync(dir)) return [];
    const minor = currentPythonMinor().replace('.', '');
    const pick = (name) => {
      const f = fs.readdirSync(dir).find((n) => n.toLowerCase().startsWith(name) &&
        n.indexOf('cp' + minor) >= 0 && n.endsWith('.whl'));
      return f ? path.join(dir, f) : '';
    };
    const torch = pick('torch-');
    const ort = pick('onnxruntime-');
    return torch && ort ? [torch, ort] : [];
  } catch (_) { return []; }
}
async function resetBaseToCpu() {
  try {
    const py = resolvePython();
    const sp = path.join(process.resourcesPath, 'python', 'Lib', 'site-packages');
    // Remove GPU-only metadata / legacy DirectML leftovers (torch/onnxruntime dirs are replaced by CPU wheels below)
    if (fs.existsSync(sp)) {
      for (const name of fs.readdirSync(sp)) {
        if (/^(torch_directml|onnxruntime_gpu|onnxruntime_directml)/.test(name)) {
          try { fs.rmSync(path.join(sp, name), { recursive: true, force: true }); } catch (e) { try { require('./main/log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
        }
      }
    }
    const wheels = cpuFallbackWheels();
    if (!wheels.length) return false;
    const ok = await new Promise((resolve) => {
      const c = spawn(py, ['-m', 'pip', 'install', '--no-deps', '--force-reinstall', '--no-cache-dir', '--disable-pip-version-check', ...wheels], {
        windowsHide: true,
        // 走 engineEnv：pip 的解包临时目录与各类缓存同样收进数据根目录，不落 C 盘
        env: engineEnv({ PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }),
      });
      c.on('close', code => resolve(code === 0));
      c.on('error', () => resolve(false));
    });
    return ok;
  } catch (e) { return false; }
}

// ---------- 模型/目录监听服务（在 whenReady 时注册 IPC） ----------
let ModelsService = null;
let DbService = null;
let formatService = null;
let publicationService = null;

// ---------- 退出时清理引擎子进程 ----------
let _quitting = false;
app.on('before-quit', (e) => {
  if (_quitting) return; // 二次进入（app.quit 重放）直接放行
  if (!DbService) { try { stopEngineWorker(); } catch (err) { try { require('./main/log').write('WARN', 'optional failure', String((err && err.stack) || err)); } catch (_) { /* log failure ignored */ } } if (AceMusicService) { try { void AceMusicService.dispose(); } catch (err) { /* 退出清理失败不阻塞 */ } } killAll(); if (ModelsService) ModelsService.closeAll(); return; }
  // 给渲染进程最后一刻的 SQLite 写入（歌单/收藏 fire-and-forget）留出落盘时间，再关闭数据库
  _quitting = true;
  e.preventDefault();
  const formatClosed = Promise.allSettled([formatService?.close(), publicationService?.close()]);
  killAll();
  if (ModelsService) ModelsService.closeAll();
  setTimeout(async () => {
    if (formatClosed) await Promise.race([formatClosed, new Promise(resolve => setTimeout(resolve, 3500))]);
    if (AceMusicService) {
      try { await Promise.race([AceMusicService.dispose(), new Promise(resolve => setTimeout(resolve, 900))]); }
      catch (err) { /* 退出清理失败不阻塞 */ }
    }
    try { await DbService.close(); } catch (err) { try { require('./main/log').write('WARN', 'optional failure', String((err && err.stack) || err)); } catch (_) { /* log failure ignored */ } }
    app.quit();
  }, 400);
});

// ---------- 完整性检验（settings / presets / 插件清单 误删检测与修复） ----------
const integrity = createIntegrity({
  getSettingsPath: SETTINGS_PATH,
  getPluginsUserDir: PLUGINS_USER_DIR,
  getBuiltinPluginsDir: () => path.join(__dirname, 'plugins'),
  readSettings,
  writeSettings,
  defaultSettings: DEFAULT_SETTINGS,
  isPackaged: app.isPackaged,
  getAppAsarPath: () => (app.isPackaged ? path.join(process.resourcesPath, 'app.asar') : null),
});
// 启动后后台静默检查：不打断用户，发现问题仅标记，由设置页警告条提示用户手动修复
setTimeout(() => {
  try {
    const r = integrity.check();
    if (!r.ok) {
      console.log('[FuFumidi] integrity issues:', JSON.stringify(r.issues.map(i => i.id)));
    }
  } catch (e) { console.error('[FuFumidi] integrity check failed:', String(e && e.message || e)); }
}, 2500);

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
