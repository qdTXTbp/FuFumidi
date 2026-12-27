// ============================================================
// DiffSinger 模块化集成 IPC
// ------------------------------------------------------------
// 设计原则（与「安装后 100% 离线」的应用定位一致）：
//   1. DiffSinger 是**完全可选**模块 —— 未启用时零下载、零推理依赖安装，
//      应用行为与原先完全一致；
//   2. 启用（settings.diffsinger_enabled）后才按需安装两类组件：
//      a) Python 推理依赖（onnxruntime / pyyaml，pip 安装，流式日志）；
//      b) 通用 NSF-HiFiGAN 声码器（openvpi 社区声码器，多源断点续传下载）；
//   3. 声库独立管理（本地导入 zip / 公开声库一键下载），与 UTAU 声库同级存放；
//   4. 渲染走 engine/engine_diffsinger.py（ONNX 推理），复用引擎 JSON 协议。
//
// 目录约定（数据根目录下，不占 C 盘）：
//   <root>/diffsinger/
//     runtime.json          组件安装状态（声码器文件名 / 安装时间）
//     vocoder/              通用 NSF-HiFiGAN（onnx + 配置）
//   <root>/diffsinger-voicebanks/<name>/   声库（含 dsconfig.yaml）
// ============================================================
'use strict';
const Paths = require('./paths');
const { pipCommand } = require('./python-pip');
const { modelFile, vocoders, resolveVocoder } = require('./singing-resources');
const { randomUUID } = require('node:crypto');
const { deliverVoice } = require('./singing-output');
const { StringDecoder } = require('node:string_decoder');
const { safeExtractAllTo } = require('./zip-safe');
const createFastDownload = require('./fast-download');

function registerDiffsingerIpc({ ipcMain, BrowserWindow, path, fs, os, app, dialog, net, spawn, spawnEngine, createEngineSession, resolvePython, engineEnv, readSettings, writeSettings }) {

  /* ---------------- 目录与常量 ---------------- */
  const dsRoot = () => Paths.diffsingerRoot();
  const vbRoot = () => Paths.diffsingerVoicebanksDir();
  const vocoderDir = () => path.join(dsRoot(), 'vocoder');
  const runtimeFile = () => path.join(dsRoot(), 'runtime.json');

  // ---- 常驻引擎会话（惰性创建：首次渲染才 spawn，避免拖慢启动/白占内存）----
  // 省每次渲染的 Python 启动 + torch import + 声库加载固定开销（调参时 3-6s/次）。
  // 请求失败由调用方回退一次性 spawn —— 功能永远可用，只是慢。
  let _dsSession = null;
  const dsSession = () => {
    if (!_dsSession && createEngineSession) _dsSession = createEngineSession('engine_diffsinger.py', ['serve']);
    return _dsSession;
  };
  const dropSession = () => {
    if (_dsSession) { try { _dsSession.kill(); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } } _dsSession = null; }
  };

  // Pin the author's release, never mirror the bank or its voice. New banks
  // ship their matching vocoder or use an explicitly imported dependency.
  const DS_PY_DEPS = ['onnxruntime', 'pyyaml'];
  const VOCODER_SPEC = { id: 'bank-vocoder', name: 'dsvocoder', size: 0 };
  const VB_REGISTRY = [{
    id: 'chiaki_183',
    dirName: 'CHiAKi-1.8.3',
    name: 'CHiAKi 1.8.3',
    author: 'Chiaki.C',
    size: 451352979,
    sha256: '2fe632a2b28c7151422da4b1c9d706477717b1d86bbd69615d5c3c33ad6540b3',
    lang: '中文 · 日本語 · English',
    desc: '多语歌手，含专用声码器',
    license: '作品须署名 CHiAKi。禁止单独销售或分发声库，使用前请查看作者条款。',
    ghUrl: 'https://huggingface.co/chiakic/chiaki-diffsinger/resolve/v1.8.3/Chiaki.zip',
    officialUrl: 'https://huggingface.co/chiakic/chiaki-diffsinger',
  }];

  /* ---------------- 小工具 ---------------- */
  // ★ 模块**默认启用、不再需要手动点一次「启用模块」**。
  //   这里恒为 true：老用户 settings.json 里可能存着 diffsinger_enabled=false，
  //   若还按它拦截，那些人升级后会突然"AI 歌声合成不可用" —— 所以彻底不再据此拦截。
  //   `diffsinger:setEnabled` 仍保留（前端还有「禁用」开关），但它只影响显式关闭。
  const enabled = () => true;
  function readRuntime() {
    try { return JSON.parse(fs.readFileSync(runtimeFile(), 'utf8')); } catch (e) { return {}; }
  }
  function writeRuntime(patch) {
    try {
      fs.mkdirSync(dsRoot(), { recursive: true });
      const cur = readRuntime();
      fs.writeFileSync(runtimeFile(), JSON.stringify({ ...cur, ...patch, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
    } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
  }
  // Validate both files before changing the live resource. A second imported
  // vocoder remains selectable alongside the default; never flatten its files
  // over a different model's YAML. Preserve licenses with their weights.
  function installVocoder(stage, imported) {
    const source = findInTree(stage, 'vocoder.yaml');
    const model = source && modelFile(source, 'vocoder.yaml');
    if (!model) throw new Error('配置或模型权重缺失，请修复后再使用。');
    const file = path.relative(source, model);
    if (file.startsWith('..' + path.sep)) throw new Error('声码器模型路径无效');
    const primary = vocoderDir();
    const extra = imported && fs.existsSync(primary);
    const parent = extra ? path.join(dsRoot(), 'Dependency') : dsRoot();
    fs.mkdirSync(parent, { recursive: true });
    const dest = extra ? path.join(parent, path.basename(model, path.extname(model)) + '-' + randomUUID().slice(0, 8)) : primary;
    const tmp = fs.mkdtempSync(path.join(parent, '.vocoder-'));
    let prior;
    try {
      fs.copyFileSync(path.join(source, 'vocoder.yaml'), path.join(tmp, 'vocoder.yaml'));
      const target = path.join(tmp, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(model, target);
      for (const name of fs.readdirSync(source)) {
        if (/^(?:NOTICE|LICENSE)(?:[.-].*)?$|^oudep\.yaml$/i.test(name) && fs.statSync(path.join(source, name)).isFile()) {
          fs.copyFileSync(path.join(source, name), path.join(tmp, name));
        }
      }
      if (!modelFile(tmp, 'vocoder.yaml')) throw new Error('配置或模型权重缺失，请修复后再使用。');
      if (fs.existsSync(dest)) {
        if (extra || fs.lstatSync(dest).isSymbolicLink()) throw new Error('声码器目录不可替换');
        prior = path.join(parent, '.vocoder-previous-' + randomUUID());
        fs.renameSync(dest, prior);
      }
      try { fs.renameSync(tmp, dest); }
      catch (err) {
        if (prior) fs.renameSync(prior, dest);
        throw err;
      }
      if (!extra) writeRuntime({ vocoder: imported ? { file, imported } : { file, spec: VOCODER_SPEC.id } });
      return dest;
    } finally {
      if (fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  function findInTree(root, fileName, depth = 4) {
    // 深度受限地查找文件（声库根可能是 zip 解压后的子目录）
    if (depth < 0 || !root || !fs.existsSync(root)) return null;
    if (fs.existsSync(path.join(root, fileName))) return root;
    let names = [];
    try { names = fs.readdirSync(root); } catch (e) { return null; }
    for (const n of names) {
      const p = path.join(root, n);
      let isDir = false;
      try { isDir = fs.statSync(p).isDirectory(); } catch (e) { continue; }
      if (!isDir) continue;
      const r = findInTree(p, fileName, depth - 1);
      if (r) return r;
    }
    return null;
  }
  function dirBytes(root) {
    let sum = 0;
    try {
      for (const n of fs.readdirSync(root)) {
        const p = path.join(root, n);
        const st = fs.statSync(p);
        if (st.isDirectory()) sum += dirBytes(p); else sum += st.size;
      }
    } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    return sum;
  }
  // A previous manual import may own the unsuffixed directory. Detect the
  // installed copy even if the downloader had to pick a unique suffix.
  function catalogFolders(root) {
    let dirs = [];
    try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.openutau-')).map(d => d.name); }
    catch { /* no banks installed */ }
    const result = new Map();
    dirs.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    for (const name of dirs) {
      const dir = path.join(root, name);
      if (!fs.existsSync(path.join(dir, 'dsconfig.yaml'))) continue;
      result.set(name, dir);
      const base = name.replace(/_\d+$/, '');
      if (!result.has(base)) result.set(base, dir);
    }
    return result;
  }

  function installCatalogBank(source, name) {
    if (!source || !fs.existsSync(path.join(source, 'dsconfig.yaml'))) {
      throw new Error('声库包里没有 dsconfig.yaml（包结构可能已变更）');
    }
    const root = vbRoot();
    fs.mkdirSync(root, { recursive: true });
    let dest = path.join(root, name);
    for (let i = 2; fs.existsSync(dest); i++) dest = path.join(root, name + '_' + i);
    const tmp = fs.mkdtempSync(path.join(root, '.install-'));
    try {
      fs.cpSync(source, tmp, { recursive: true });
      fs.renameSync(tmp, dest);
      return dest;
    } finally {
      if (fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  /** 剥掉压缩包/文件夹外层多余的包裹目录：返回真正含内容的目录 */
  function stripWrapperDir(dir, maxDepth = 3) {
    let cur = dir;
    for (let i = 0; i < maxDepth; i++) {
      let entries = [];
      try { entries = fs.readdirSync(cur); } catch (e) { return cur; }
      const dirs = [], files = [];
      for (const n of entries) {
        try { (fs.statSync(path.join(cur, n)).isDirectory() ? dirs : files).push(n); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
      }
      // 平台噪音目录忽略（macOS zip 会带 __MACOSX）
      const realDirs = dirs.filter(n => n !== '__MACOSX' && !n.startsWith('.'));
      if (realDirs.length !== 1 || files.length) return cur;
      const cand = path.join(cur, realDirs[0]);
      // 只有候选里才有「实质内容」时才继续下钻
      let inner = [];
      try { inner = fs.readdirSync(cand); } catch (e) { return cur; }
      const hasPayload = inner.some(n => /dsconfig\.ya?ml$/i.test(n) || /\.onnx$/i.test(n))
        || inner.some(n => { try { return fs.statSync(path.join(cand, n)).isDirectory(); } catch (e) { return false; } });
      if (!hasPayload) return cur;
      cur = cand;
    }
    return cur;
  }

  /** 在目录树里定位声库根（含 dsconfig.yaml 且不是子模型目录的那层）
   *  返回 { root, name } 或 null。优先选层级最浅的那个（避免误命中 dsdur/dspitch 子配置）。 */
  function detectVoicebankRoot(start) {
    const found = [];
    const walk = (d, depth) => {
      if (depth > 4) return;
      let entries = [];
      try { entries = fs.readdirSync(d); } catch (e) { return; }
      if (entries.includes('dsconfig.yaml')) {
        const score = voicebankRootScore(d);
        if (score > 0) found.push({ root: d, depth, score });
        return; // 命中就不再往这个子树里找（子模型目录另有自己的 dsconfig）
      }
      for (const n of entries) {
        if (n === '__MACOSX' || n.startsWith('.')) continue;
        const p = path.join(d, n);
        let isDir = false;
        try { isDir = fs.statSync(p).isDirectory(); } catch (e) { continue; }
        if (isDir) walk(p, depth + 1);
      }
    };
    walk(start, 0);
    if (!found.length) return null;
    found.sort((a, b) => (b.score - a.score) || (a.depth - b.depth));

    // 声库显示名：character.txt 的 name= 优先，其次 dsconfig 的 name，最后目录名
    const best = found[0].root;
    let name = '';
    try {
      const ct = path.join(best, 'character.txt');
      if (fs.existsSync(ct)) {
        const m = fs.readFileSync(ct, 'utf8').match(/^\s*name\s*=\s*(.+?)\s*$/mi);
        if (m) name = m[1].trim();
      }
    } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    if (!name) {
      try {
        const y = fs.readFileSync(path.join(best, 'dsconfig.yaml'), 'utf8');
        const m = y.match(/^\s*name\s*:\s*(.+?)\s*$/mi);
        if (m) name = m[1].replace(/^["']|["']$/g, '').trim();
      } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    }
    if (!name) name = path.basename(best);
    return { root: best, name };
  }

  /** 给一个 dsconfig.yaml 所在目录打分：主声库根的特征（有 acoustic / 顶层 onnx）分高 */
  function voicebankRootScore(dir) {
    let score = 0;
    let cfg = '';
    try { cfg = fs.readFileSync(path.join(dir, 'dsconfig.yaml'), 'utf8'); } catch (e) { return 0; }
    // 主声库根：dsconfig 里带 acoustic 字段，且同级目录有 onnx
    if (/^\s*acoustic\s*:/mi.test(cfg)) score += 10;
    if (/^\s*(vocoder|sample_rate|hop_size)\s*:/mi.test(cfg)) score += 2;
    try {
      if (fs.readdirSync(dir).some(n => /\.onnx$/i.test(n))) score += 5;
    } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    const base = path.basename(dir).toLowerCase();
    // 子模型目录明显不是根
    if (/^(dsdur|dspitch|dsvariance|dsvocoder|dsacoustic)$/.test(base)) score -= 20;
    return score;
  }

  /** 汇总声库内识别到的模型与词典，用于导入后展示 / 排查 */
  function collectModelSummary(root) {
    const models = { acoustic: '', linguistic: '', dur: '', pitch: '', variance: '', vocoder: '', hasVocoderDir: false };
    const files = [];
    const walk = (d, depth) => {
      if (depth > 3) return;
      let entries = [];
      try { entries = fs.readdirSync(d); } catch (e) { return; }
      for (const n of entries) {
        const p = path.join(d, n);
        let isDir = false;
        try { isDir = fs.statSync(p).isDirectory(); } catch (e) { continue; }
        if (isDir) { walk(p, depth + 1); continue; }
        if (/\.onnx$/i.test(n)) files.push({ name: n, rel: path.relative(root, p).replace(/\\/g, '/'), size: (() => { try { return fs.statSync(p).size; } catch (e) { return 0; } })() });
      }
    };
    walk(root, 0);
    const pick = (re) => { const f = files.find(f => re.test(f.rel) || re.test(f.name)); return f ? f.rel : ''; };
    models.acoustic = pick(/aco|acoustic/i);
    models.linguistic = pick(/linguistic/i);
    models.dur = pick(/(^|[/\\])dur|\.dur\./i);
    models.pitch = pick(/\.pitch\.|pit\.|pitch_/i);
    models.variance = files.find(f => /variance|var\./i.test(f.name) && !/linguistic/i.test(f.name))?.rel || '';
    models.vocoder = pick(/hifigan|vocoder|dspvocoder/i);
    // Report the same files the engine reads. Ria's acoustic weight has no
    // "acoustic" in its name, and dsvariance also contains a linguistic model.
    const configured = (folder, fields) => {
      const dir = path.join(root, folder);
      const config = path.join(dir, 'dsconfig.yaml');
      if (!fs.existsSync(config)) return;
      try {
        if (fs.statSync(config).size > 1024 * 1024) return;
        const yaml = require('js-yaml');
        const data = yaml.load(fs.readFileSync(config, 'utf8'), { schema: yaml.JSON_SCHEMA });
        for (const field of fields) {
          if (!data || !Object.hasOwn(data, field)) continue;
          const file = modelFile(dir, 'dsconfig.yaml', 1, { model: data[field] });
          models[field] = file ? path.relative(root, file).replace(/\\/g, '/') : '';
        }
      } catch { /* The full voicebank inspection reports malformed configurations. */ }
    };
    configured('', ['acoustic']);
    configured('dsdur', ['linguistic', 'dur']);
    configured('dspitch', ['pitch']);
    configured('dsvariance', ['variance']);
    models.hasVocoderDir = fs.existsSync(path.join(root, 'dsvocoder'));
    models.totalOnnx = files.length;
    models.files = files.slice(0, 40);
    return models;
  }

  /* ---------------- 通用下载器（多源测速选最快 + 分段并发 + 断点续传） ----------------
     实现见 main/fast-download.js，与「模型下载」共用同一条链路。

     为什么换掉旧实现：旧版是「按固定顺序单连接 + 25 秒无字节才换源」，在真实网络下
     表现为「有时 50MB/s、有时几百 KB」—— 只要排在第一位的源只是**慢**（而不是断），
     看门狗永远不触发，于是一路以几百 KB/s 爬完整个上百 MB 的声库包。
     现在改为：① 各候选源先用一小段实测速度，按速度选最快的；② 支持 Range 的源
     切 4 段并发下载（对象存储/Release 单连接普遍被限速）；③ 单连接兜底路径里再加
     「低速轮换」，慢源会被主动放弃并换到下一个（已下字节通过 .part 续传）。 */
  const _dlAborts = new Map();
  const FastDL = createFastDownload({ net, fs, path });

  async function downloadWithMirrors({ urls, out, minSize, expectSize, onProgress, isUserAbort }) {
    const entry = isUserAbort || {};
    return await FastDL.downloadFast({
      urls,
      dest: out,
      minSize, expectSize,
      headers: { 'user-agent': 'FuFumidi' },
      isUserAbort: entry,
      ctrl: entry.ctrl || null,
      onProgress,
    });
  }

  /* ---------------- 状态查询 ---------------- */
  // 依赖检测结果短缓存：避免每次进入页面都起一个 Python 子进程
  let _depsCache = { at: 0, data: null };
  function checkDeps(force) {
    const now = Date.now();
    if (!force && _depsCache.data && now - _depsCache.at < 30000) return Promise.resolve(_depsCache.data);
    return new Promise((resolve) => {
      try {
        spawnEngine(['deps', '--check'], {
          script: 'engine_diffsinger.py',
          timeoutMs: 60000,
          onDone: (code, r) => {
            const data = (r && r.result && r.result.ok) ? r.result : { ok: false, missing: [], installed: [], error: (r && (r.err || r.out || '') || '').slice(-300) || ('引擎退出码 ' + code) };
            _depsCache = { at: Date.now(), data };
            resolve(data);
          },
          onError: (e) => {
            const data = { ok: false, missing: DS_PY_DEPS, installed: [], error: String(e) };
            _depsCache = { at: Date.now(), data };
            resolve(data);
          },
        });
      } catch (err) {
        resolve({ ok: false, missing: DS_PY_DEPS, installed: [], error: String((err && err.message) || err) });
      }
    });
  }

  ipcMain.handle('diffsinger:status', async (_evt, opts) => {
    try {
      const enabledNow = enabled();
      // force：跳过 30s 短缓存重新探测。GPU 增强包安装/卸载后必须用它，
      // 否则「推理后端」会继续显示安装前的 provider 列表（用户以为没生效）。
      const force = !!(opts && opts.force);
      const deps = enabledNow ? await checkDeps(force) : { ok: false, missing: DS_PY_DEPS, installed: [], skipped: true };
      const rt = readRuntime();
      const vocoderInstalled = vocoders(dsRoot()).length > 0 || [...catalogFolders(vbRoot()).values()]
        .some(dir => !!modelFile(path.join(dir, 'dsvocoder'), 'vocoder.yaml'));
      let voicebanks = [];
      try {
        voicebanks = fs.readdirSync(vbRoot())
          .filter(n => { try { return fs.statSync(path.join(vbRoot(), n)).isDirectory(); } catch (e) { return false; } })
          .filter(n => !!findInTree(path.join(vbRoot(), n), 'dsconfig.yaml', 0));
      } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
      return {
        ok: true,
        enabled: enabledNow,
        deps: { installed: deps.installed || [], missing: deps.missing || [], ok: !!(deps.ok), error: deps.error || '', skipped: !!deps.skipped },
        gpu: deps.gpu || null,
        vocoder: { installed: vocoderInstalled, dir: vocoderDir(), spec: VOCODER_SPEC, runtime: rt },
        voicebankDir: vbRoot(),
        voicebankCount: voicebanks.length,
        ready: enabledNow && !!(deps.ok) && vocoderInstalled,
      };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  /* ---------------- 启用 / 禁用 ---------------- */
  // 启用只写设置，不自动下载任何东西；组件由用户在界面上确认后安装。
  // 禁用保留已下载数据（可随时重新启用复用），如需释放磁盘用 uninstallRuntime。
  ipcMain.handle('diffsinger:setEnabled', async (_e, on) => {
    try {
      const s = readSettings();
      s.diffsinger_enabled = !!on;
      writeSettings(s);
      return { ok: true, enabled: !!on };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  /* ---------------- 组件安装（依赖 + 声码器） ---------------- */
  // installRuntime：启用 DiffSinger 后手动触发。步骤：
  //   1) pip 安装推理依赖（onnxruntime / pyyaml），流式输出安装日志；
  //   2) 下载通用 NSF-HiFiGAN 声码器（多源 + 断点续传 + 进度）。
  const _runtimeBusy = { active: false };
  // 组件安装的中止信号：旧实现只用 _runtimeBusy.active 当「忙碌」标志，
  // 而下载器读的是 .aborted —— 两边对不上，导致「取消安装」对声码器下载完全无效。
  const _runtimeAbort = { aborted: false, ctrl: null };
  ipcMain.handle('diffsinger:installRuntime', async (evt) => {
    if (!enabled()) return { ok: false, error: '请先启用 DiffSinger 模块' };
    if (_runtimeBusy.active) return { ok: false, error: '组件安装已在进行中' };
    const win = BrowserWindow.fromWebContents(evt.sender);
    const send = (p) => { if (win && !win.isDestroyed()) win.webContents.send('diffsinger:runtimeProgress', p); };
    _runtimeBusy.active = true;
    _runtimeAbort.aborted = false;
    _runtimeAbort.ctrl = new AbortController();
    try {
      // ---- 步骤 1：Python 依赖 ----
      send({ phase: 'deps', percent: 0, text: '正在检查 Python 推理依赖…', done: false });
      const before = await checkDeps(true);
      if (!(before && before.ok)) {
        const py = resolvePython();
        // pip 源策略：用户下载源偏好「国内优先」时先用清华镜像，失败换官方；
        // 其余情况先官方源，失败换清华镜像。
        const mirrorFirst = (readSettings && readSettings().download_source) === 'cnb';
        const pkgs = DS_PY_DEPS.filter(d => !(before.installed || []).includes(d));
        const runPip = (extraArgs) => new Promise((resolvePip) => {
          const args = [...pipCommand(py), 'install', '--no-input', '--disable-pip-version-check', ...extraArgs, ...(pkgs.length ? pkgs : DS_PY_DEPS)];
          const child = spawn(py, args, {
            windowsHide: true,
            env: engineEnv({ PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }),
          });
          let outBuf = '';
          let lastSend = 0;
          const outDec = new StringDecoder('utf8');
          const errDec = new StringDecoder('utf8');
          const pump = (d, dec) => {
            outBuf += dec.write(d);
            // pip 进度条用 \r 刷新：按 \r 也切段，限频发送
            const lines = outBuf.split(/[\r\n]+/);
            outBuf = lines.pop();
            const now = Date.now();
            if (now - lastSend < 400) return;
            lastSend = now;
            const text = lines.filter(Boolean).slice(-3).join(' | ');
            if (text) send({ phase: 'deps', percent: -1, text: text.slice(0, 300), done: false });
          };
          child.stdout.on('data', (d) => pump(d, outDec));
          child.stderr.on('data', (d) => pump(d, errDec));
          child.on('error', (e) => resolvePip({ ok: false, error: String(e) }));
          child.on('close', (code) => { outBuf += outDec.end() + errDec.end(); resolvePip({ ok: code === 0, code }); });
        });
        send({ phase: 'deps', percent: 40, text: '正在安装推理依赖（onnxruntime / pyyaml）…', done: false });
        let r = await runPip(mirrorFirst ? ['-i', 'https://pypi.tuna.tsinghua.edu.cn/simple'] : []);
        if (!r.ok) {
          // 换镜像再来一轮（默认源失败 → 清华镜像；镜像先行失败 → 官方源）
          send({ phase: 'deps', percent: 60, text: '首选源失败，正在切换 pip 源重试…', done: false });
          r = await runPip(mirrorFirst ? [] : ['-i', 'https://pypi.tuna.tsinghua.edu.cn/simple']);
        }
        if (!r.ok) {
          throw new Error('推理依赖安装失败（pip 退出码 ' + r.code + '）。请检查网络或手动执行：pip install ' + DS_PY_DEPS.join(' '));
        }
        const after = await checkDeps(true);
        if (!(after && after.ok)) {
          throw new Error('依赖安装后校验未通过：' + ((after && after.error) || '未知错误'));
        }
      }
      send({ phase: 'deps', percent: 100, text: '推理依赖就绪', done: true, step: 'deps' });

      // The current singer contains its own compatible vocoder.
      send({ phase: 'vocoder', percent: 100, text: 'DiffSinger 组件安装完成', done: true, step: 'all' });
      return { ok: true };
    } catch (err) {
      const msg = String((err && err.message) || err);
      const canceled = !!(err && err.cancelled) || _runtimeAbort.aborted;
      send({ phase: canceled ? 'canceled' : 'error', percent: 0, text: canceled ? '已取消安装' : msg, done: true });
      return { ok: false, error: canceled ? '' : msg, canceled };
    } finally {
      _runtimeBusy.active = false;
      _runtimeAbort.aborted = false;
      _runtimeAbort.ctrl = null;
      _dlAborts.delete(path.join(Paths.tempDir(), 'diffsinger-dl', 'vocoder.zip'));
    }
  });

  ipcMain.handle('diffsinger:cancelRuntimeInstall', async () => {
    _runtimeAbort.aborted = true;   // 让下载器（而不是只看 active 标志）真正感知中止
    _runtimeBusy.active = false;
    const keys = [..._dlAborts.keys()];
    for (const k of keys) {
      const ent = _dlAborts.get(k);
      try { if (ent && ent.ctrl) ent.ctrl.abort(); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    }
    return { ok: true };
  });

  // 清理运行时数据（保留/一并清理声库可选）。只在数据根目录内的约定路径上生效。
  ipcMain.handle('diffsinger:uninstallRuntime', async (_e, opts) => {
    try {
      const alsoVoicebanks = !!(opts && opts.alsoVoicebanks);
      const root = path.resolve(dsRoot());
      const inDataRoot = (p) => {
        try { return path.resolve(p).startsWith(path.resolve(Paths.dataRoot()) + path.sep); } catch (e) { return false; }
      };
      if (inDataRoot(root)) { try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } } }
      if (alsoVoicebanks) {
        const vdir = path.resolve(vbRoot());
        if (inDataRoot(vdir)) { try { fs.rmSync(vdir, { recursive: true, force: true }); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } } }
      }
      _depsCache = { at: 0, data: null };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  /* ---------------- 声库管理 ---------------- */
  ipcMain.handle('diffsinger:listVoicebanks', () => {
    try {
      const root = vbRoot();
      if (!fs.existsSync(root)) return { ok: true, list: [] };
      const list = [];
      for (const name of fs.readdirSync(root)) {
        if (name.startsWith('.openutau-')) continue;
        const dir = path.join(root, name);
        let isDir = false;
        try { isDir = fs.statSync(dir).isDirectory(); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
        if (!isDir) continue;
        const cfgDir = findInTree(dir, 'dsconfig.yaml', 0);
        if (cfgDir) list.push({ name, dir: cfgDir, size: dirBytes(dir) });
      }
      return { ok: true, list };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  // 导入本地声库：zip / .oudep（依赖包）/ 已解压的文件夹
  // directPath：拖拽导入时由渲染端传入，跳过文件对话框
  require('./openutau-package').registerOpenUtauPackage({ipcMain,dialog,vbRoot,summary:collectModelSummary});

  ipcMain.handle('diffsinger:importVoicebankZip', async (_e, directPath) => {
    try {
      let picked = null;
      if (directPath && typeof directPath === 'string' && fs.existsSync(directPath)) {
        picked = directPath;
      } else {
        const r = await dialog.showOpenDialog({
          properties: ['openFile', 'openDirectory'],
          filters: [{ name: 'DiffSinger 声库', extensions: ['zip', 'oudep'] }],
        });
        if (r.canceled || !r.filePaths || !r.filePaths.length) return { ok: false, canceled: true };
        picked = r.filePaths[0];
      }

      const isDir = (() => { try { return fs.statSync(picked).isDirectory(); } catch (e) { return false; } })();
      const isOudep = /\.oudep$/i.test(picked);
      let stage = null;
      let cleanupStage = false;

      if (!isDir) {
        if (!/\.(zip|oudep)$/i.test(picked)) {
          return { ok: false, error: '不支持的文件类型：请选择 .zip / .oudep 声库包，或直接选择已解压的声库文件夹' };
        }
        const AdmZip = require('adm-zip');
        const zip = new AdmZip(picked);
        const dlDir = path.join(Paths.tempDir(), 'diffsinger-dl');
        fs.mkdirSync(dlDir, { recursive: true });
        stage = path.join(dlDir, 'import-' + Date.now());
        const _zsafe = safeExtractAllTo(zip, stage);

        if (!_zsafe.ok) throw new Error('压缩包安全校验未通过：' + _zsafe.error);
        cleanupStage = true;
      } else {
        stage = picked;
      }

      try {
        // ---- 依赖包（.oudep）：装到通用声码器位 ----
        if (isOudep) {
          const vDir = installVocoder(stage, true);
          return { ok: true, kind: 'vocoder', name: path.basename(picked), dir: vDir };
        }

        // ---- 声库包：定位含 dsconfig.yaml 的目录 ----
        const info = detectVoicebankRoot(stage);
        if (!info) {
          throw new Error('没有找到 dsconfig.yaml。请确认这是 DiffSinger / OpenUTAU 声库（压缩包内应含 dsconfig.yaml 与 *.onnx），或直接选择已解压的声库文件夹');
        }
        const { root: cfgDir, name: detectedName } = info;

        // 名字优先级：压缩包/文件夹名 → character.txt 的 name= → dsconfig 的 name
        let name = isDir
          ? path.basename(picked.replace(/[/\\]+$/, ''))
          : path.basename(picked, path.extname(picked));
        name = String(name || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
        if (!name) name = detectedName || ('voicebank_' + Date.now());

        if (isDir && path.resolve(cfgDir) === path.resolve(picked)) {
          // 用户直接选了「已经是声库根」的文件夹：复制一份到声库库，不原地注册
        }
        const root = vbRoot();
        fs.mkdirSync(root, { recursive: true });
        let dest = path.join(root, name);
        let i = 2;
        while (fs.existsSync(dest)) { dest = path.join(root, name + '_' + i++); }

        fs.mkdirSync(dest, { recursive: true });
        for (const n of fs.readdirSync(cfgDir)) {
          const p = path.join(cfgDir, n);
          let st;
          try { st = fs.statSync(p); } catch (e) { continue; }
          const target = path.join(dest, n);
          if (st.isDirectory()) fs.cpSync(p, target, { recursive: true });
          else fs.copyFileSync(p, target);
        }

        const check = detectVoicebankRoot(dest);
        if (!check) throw new Error('安装后未找到 dsconfig.yaml（可能解压失败或权限不足）');

        // 收集声库摘要，便于前端展示与排查
        const models = collectModelSummary(dest);
        return {
          ok: true, kind: 'voicebank', name, dir: dest, size: dirBytes(dest),
          models, detectedName, fromDir: isDir,
        };
      } finally {
        if (cleanupStage) {
          try { if (stage && fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true }); } catch (e2) { try { require('./log').write('WARN', 'optional failure', String((e2 && e2.stack) || e2)); } catch (_) { /* log failure ignored */ } }
        }
      }
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  ipcMain.handle('diffsinger:deleteVoicebank', async (_e, dir) => {
    try {
      if (!dir || typeof dir !== 'string') return { ok: false, error: '参数错误' };
      const rootResolved = path.resolve(vbRoot());
      const resolved = path.resolve(dir);
      if (!resolved.startsWith(rootResolved + path.sep)) return { ok: false, error: '只能删除已导入的声库目录' };
      if (!fs.existsSync(resolved)) return { ok: false, error: '声库不存在' };
      fs.rmSync(resolved, { recursive: true, force: true });
      // 清理可能残留的空父目录（声库根在子目录时）
      let cur = path.dirname(resolved);
      while (cur.length > rootResolved.length) {
        try {
          if (fs.readdirSync(cur).length) break;
          fs.rmdirSync(cur);
        } catch (e) { break; }
        cur = path.dirname(cur);
      }
      return { ok: true, dir: resolved };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  /* ---------------- 公开声库下载 ---------------- */
  ipcMain.handle('diffsinger:voicebankRegistry', () => {
    try {
      const dirs = catalogFolders(vbRoot());
      return {
        ok: true, dir: vbRoot(),
        list: VB_REGISTRY.map((it) => {
          const dir = dirs.get(it.dirName);
          return {
            id: it.id, name: it.name, author: it.author, lang: it.lang, desc: it.desc,
            license: it.license, officialUrl: it.officialUrl,
            installed: !!dir, dir: dir || path.join(vbRoot(), it.dirName), size: dir ? dirBytes(dir) : it.size,
          };
        }),
      };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  ipcMain.handle('diffsinger:downloadVoicebank', async (_e, id) => {
    const win = BrowserWindow.fromWebContents(_e.sender);
    const send = (p) => { if (win && !win.isDestroyed()) win.webContents.send('diffsinger:voicebankProgress', p); };
    const it = VB_REGISTRY.find(x => x.id === id);
    if (!it) return { ok: false, error: '未知声库: ' + id };
    const dir = catalogFolders(vbRoot()).get(it.dirName);
    if (dir) {
      send({ id, percent: 100, done: true, phase: 'done' });
      return { ok: true, existed: true, name: it.name, dir };
    }
    if (!enabled()) return { ok: false, error: '请先启用 DiffSinger 模块' };
    const dlDir = path.join(Paths.tempDir(), 'diffsinger-dl');
    fs.mkdirSync(dlDir, { recursive: true });
    const zipPath = path.join(dlDir, it.id + '.zip');
    if (_dlAborts.has(zipPath)) return { ok: false, error: '声库下载中' };
    const entry = { isUserAbort: false, aborted: false, ctrl: new AbortController() };
    _dlAborts.set(zipPath, entry);
    try {
      const vUrls = [it.ghUrl];
      await downloadWithMirrors({
        urls: vUrls,
        out: zipPath,
        minSize: 5e5, expectSize: it.size,
        isUserAbort: entry,
        onProgress: (p) => send({
          id, phase: 'download',
          percent: p.total ? Math.min(88, Math.round(p.received / p.total * 88)) : 0,
          received: p.received, total: p.total, done: false,
          error: p.error || '', host: p.host, speed: p.speed || 0,
          text: p.text || (p.error ? '' : (p.host ? ('来源 ' + p.host) : '')),
        }),
      });
      const digest = require('node:crypto').createHash('sha256');
      for await (const part of fs.createReadStream(zipPath)) digest.update(part);
      if (digest.digest('hex') !== it.sha256) {
        await fs.promises.unlink(zipPath);
        throw new Error('声库校验失败，请重新下载');
      }
      if (entry.aborted) return { ok: false, canceled: true };
      send({ id, phase: 'extract', percent: 90, done: false });
      const AdmZip = require('adm-zip');
      const zip = new AdmZip(zipPath);
      const stage = path.join(dlDir, it.id + '-extract');
      try { fs.rmSync(stage, { recursive: true, force: true }); } catch (e2) { try { require('./log').write('WARN', 'optional failure', String((e2 && e2.stack) || e2)); } catch (_) { /* log failure ignored */ } }
      fs.mkdirSync(stage, { recursive: true });
      const _zsafe = safeExtractAllTo(zip, stage);

      if (!_zsafe.ok) throw new Error('压缩包安全校验未通过：' + _zsafe.error);
      const finalDir = installCatalogBank(detectVoicebankRoot(stage)?.root, it.dirName);
      try { fs.rmSync(stage, { recursive: true, force: true }); } catch (e2) { try { require('./log').write('WARN', 'optional failure', String((e2 && e2.stack) || e2)); } catch (_) { /* log failure ignored */ } }
      try { fs.rmSync(zipPath, { force: true }); } catch (e2) { try { require('./log').write('WARN', 'optional failure', String((e2 && e2.stack) || e2)); } catch (_) { /* log failure ignored */ } }
      if (!findInTree(finalDir, 'dsconfig.yaml', 0)) throw new Error('安装后未找到 dsconfig.yaml');
      send({ id, phase: 'done', percent: 100, done: true });
      return { ok: true, name: it.name, dir: finalDir, size: dirBytes(finalDir) };
    } catch (err) {
      const canceled = !!(err && err.cancelled) || entry.aborted;
      const msg = canceled ? '' : String((err && err.message) || err);
      send({ id, phase: canceled ? 'canceled' : 'error', percent: 0, done: true, error: msg, canceled });
      return { ok: false, error: msg, canceled };
    } finally {
      _dlAborts.delete(zipPath);
    }
  });

  ipcMain.handle('diffsinger:cancelVoicebankDownload', async (_e, id) => {
    const it = VB_REGISTRY.find(x => x.id === id);
    if (!it) return { ok: false, error: '未知声库' };
    const key = path.join(Paths.tempDir(), 'diffsinger-dl', it.id + '.zip');
    const ent = _dlAborts.get(key);
    // ent 就是下载器持有的那个 entry，标记 + abort 都能被立刻感知
    if (ent) { ent.isUserAbort = true; ent.aborted = true; try { ent.ctrl.abort(); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } } }
    return { ok: true };
  });

  // Keep the existing IPC shape so all entry points see the same catalogue.
  ipcMain.handle('diffsinger:msCatalog', () => {
    try {
      const root = vbRoot(), dirs = catalogFolders(root);
      const models = VB_REGISTRY.map(it => ({
        name: it.name, work: 'Hugging Face', workId: 'author', category: it.author,
        desc: it.desc, path: 'author/' + it.id, registryId: it.id, size: it.size,
        url: it.officialUrl, author: it.author, lang: it.lang, license: it.license,
        installed: dirs.has(it.dirName), dir: dirs.get(it.dirName) || '',
      }));
      const work = { id: 'author', label: 'Hugging Face', source: 'Hugging Face' };
      return {
        ok: true, repoUrl: VB_REGISTRY[0].officialUrl, author: VB_REGISTRY[0].author,
        license: VB_REGISTRY[0].license, dir: root,
        stats: { total: models.length, available: models.length, placeholder: 0,
          works: [{ ...work, models: models.length, categories: models.length }] },
        works: [{ ...work, categories: models.map(m => ({
          source: m.registryId, label: m.author, models: [m],
        })) }],
      };
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  });
  ipcMain.handle('diffsinger:msDownload', () => ({ ok: false, error: '旧版声库已停用' }));
  ipcMain.handle('diffsinger:msCancelDownload', () => ({ ok: true }));

  /* ---------------- 声库信息与渲染 ---------------- */
  // 统一的「启用 + 组件就绪」前置检查：错误信息给出分步指引
  function precheck(voicebank) {
    if (!enabled()) return { ok: false, error: 'DiffSinger 模块未启用：请到「模块与声库」页启用并安装组件' };
    if (!voicebank || typeof voicebank !== 'string' || !fs.existsSync(voicebank)) {
      return { ok: false, error: '未选择声库或声库目录不存在' };
    }
    return { ok: true };
  }

  // 歌词输入建议（仿 SV2 的「输入即候选」）。
  // cfg = { text, language, voicebank }
  // ★ language 是**轨道级**设置（照搬新版上游 USingerTrack.Language），
  //   不从歌词自动判断 —— 与 OpenUtau 一致。
  ipcMain.handle('diffsinger:suggestLyric', (evt, cfg) => new Promise((resolve) => {
    const c = cfg || {};
    const args = ['suggest', String(c.text == null ? '' : c.text)];
    if (c.language) args.push('--language', String(c.language));
    if (c.voicebank) args.push('--voicebank', String(c.voicebank));
    args.push('--limit', String(c.limit || 12));
    try {
      spawnEngine(args, {
        script: 'engine_diffsinger.py',
        onDone: (code, r) => {
          if (r && r.result && r.result.ok) return resolve(r.result);
          resolve({ ok: false, items: [], error: (r && r.result && r.result.error) || ('引擎退出码 ' + code) });
        },
        onError: (e) => resolve({ ok: false, items: [], error: String(e) }),
      });
    } catch (err) {
      resolve({ ok: false, items: [], error: String((err && err.message) || err) });
    }
  }));

  // 通用声码器候选（供「通用声码器」下拉）。
  // ★ 只列**通用**的：数据根 vocoder/ 下的目录与 .onnx、以及通用组件位 Dependency/。
  //   **声库自带的 dsvocoder/ 不列** —— 引擎语义是"自带优先、覆盖只在没自带时生效"，
  //   把它列出来只会让人以为能强行换掉某个声库自带的声码器。
  // 多说话人声库的说话人**并集**（供界面「默认说话人」下拉）。
  // ★ 直接读各声库 dsconfig.yaml 的 speakers:，不起 Python —— 只是一次目录扫描。
  //   条目是**嵌入文件基名**（不含 .emb）；引擎按名字匹配当前声库，匹配不上回落第一个。
  ipcMain.handle('diffsinger:speakers', async () => {
    const items = [];
    const all = new Set();
    try {
      const root = Paths.diffsingerVoicebanksDir();
      if (fs.existsSync(root)) {
        for (const n of fs.readdirSync(root)) {
          const dir = path.join(root, n);
          let st = null;
          try { st = fs.statSync(dir); } catch (e) { continue; }
          if (!st.isDirectory()) continue;
          let txt = '';
          try { txt = fs.readFileSync(path.join(dir, 'dsconfig.yaml'), 'utf8'); } catch (e) { continue; }
          const names = [];
          let inBlock = false;
          for (const raw of txt.split(/\r?\n/)) {
            const t = raw.split('#')[0].replace(/\s+$/, '');
            if (!t.trim()) continue;
            const m = t.match(/^\s*speakers\s*:\s*(.*)$/);
            if (m) {
              const rest = m[1].trim();
              if (rest.startsWith('[')) {
                for (const s of rest.replace(/^\[|\]$/g, '').split(',')) {
                  const q = s.trim().replace(/^["']|["']$/g, '');
                  if (q) names.push(q);
                }
              }
              inBlock = true;
              continue;
            }
            if (inBlock) {
              if (/^\s*-/.test(t)) {
                const q = t.trim().replace(/^-\s*/, '').replace(/^["']|["']$/g, '');
                if (q) names.push(q);
              } else if (!/^\s/.test(t)) { inBlock = false; }
            }
          }
          if (names.length) items.push({ dir, name: n, speakers: names });
          for (const s of names) all.add(s);
        }
      }
    } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    return { ok: true, items, speakers: [...all] };
  });

  ipcMain.handle('diffsinger:vocoders', async () => ({
    ok: true, items: vocoders(dsRoot()), dir: vocoderDir(),
  }));

  ipcMain.handle('diffsinger:inspectVoicebank', (evt, cfg) => new Promise((resolve) => {
    const { voicebank } = cfg || {};
    const pre = precheck(voicebank);
    if (!pre.ok) return resolve(pre);
    try {
      const args = ['inspect', '--voicebank', String(voicebank)];
      const vocoder = resolveVocoder(dsRoot(), voicebank, cfg.vocoder);
      if (vocoder) args.push('--vocoder', vocoder);
      spawnEngine(args, {
        script: 'engine_diffsinger.py',
        onDone: (code, r) => {
          if (r && r.result && r.result.ok) return resolve(r.result);
          const err = (r && r.result && r.result.error)
            || (r && (r.err || r.out || '').slice(-400))
            || ('引擎退出码 ' + code);
          resolve({ ok: false, error: err });
        },
        onError: (e) => resolve({ ok: false, error: String(e) }),
      });
    } catch (err) {
      resolve({ ok: false, error: String((err && err.message) || err) });
    }
  }));

  // 渲染 DiffSinger 工程 → 人声 WAV。
  // cfg = { voicebank, notes: [{startBeat, durBeat, pitch, lyric, ...}], bpm, tempoMap?, outPath?, vocoder? }
  // notes 用「拍」为单位（四分音符=1），引擎侧按 bpm 换算秒；tempoMap 是多点变速
  //（[{beat,bpm}]，拍单位），给了就覆盖单点 bpm —— 导入的 ustx 变速段靠它生效。
  // outPath 给了走「直写模式」：引擎产物直接落目标路径、不回传字节（逐轨导出用）。
  ipcMain.handle('diffsinger:render', (evt, cfg) => new Promise((resolve) => {
    const { voicebank, notes, bpm, tempoMap, outPath } = cfg || {};
    const range = (cfg && cfg.range) || null;
    const device = (cfg && cfg.device) || 'auto';
    const pitchCurve = (cfg && cfg.pitchCurve) || null;   // P3 音高曲线：[{beat, cents}]
    const pre = precheck(voicebank);
    if (!pre.ok) return resolve(pre);
    if (!notes || !Array.isArray(notes) || !notes.length) return resolve({ ok: false, error: '没有音符可渲染' });
    const win = BrowserWindow.fromWebContents(evt.sender);
    const send = (p) => { if (win && !win.isDestroyed()) win.webContents.send('diffsinger:renderProgress', p); };
    let notesJson, tempoJson, out;
    let settled = false;
    const done = (r) => {
      if (settled) return;
      settled = true;
      for (const file of [notesJson, tempoJson, out]) {
        if (file) try { fs.unlinkSync(file); } catch (_) { /* 无产物 */ }
      }
      resolve(r);
    };
    const failed = e => done({ ok: false, error: String(e.message || e) });
    const deliver = r => deliverVoice(r, out, outPath, {
      duration_ms: r.duration_ms, warnings: r.warnings || [],
      engineVersion: r.engine_version || '', pipeline: r.pipeline || '',
      device: r.device || null, range: r.range || null,
      ...(r.phrase_stats ? { phraseStats: r.phrase_stats } : {}),
    }).then(done, failed);
    try {
      const requestId = randomUUID();
      out = path.join(Paths.tempDir(), 'fufumidi', 'diffsinger_render_' + requestId + '.wav');
      fs.mkdirSync(path.dirname(out), { recursive: true });
      // 音符序列走「@临时文件」而不是命令行字面量：
      // Windows CreateProcess 的命令行上限约 32K 字符，而 DiffSinger 每个音符要带
      // 颤音/音分等 10 个字段（约 150 字节），整曲（数百音符）必然触发
      // spawn ENAMETOOLONG。engine_utau.py 早已采用同一约定（--notes @file）。
      notesJson = path.join(Paths.tempDir(), 'fufumidi', `diffsinger_notes_${requestId}.json`);
      // 有音高曲线时载荷升级为 {notes, pitchCurve}（引擎兼容裸 list，见 engine_diffsinger.py）
      fs.writeFileSync(notesJson, JSON.stringify(
        (pitchCurve && pitchCurve.length) ? { notes, pitchCurve } : notes
      ), 'utf8');
      const params = (cfg && cfg.params) || {};
      const args = [
        'render',
        '--voicebank', String(voicebank),
        '--notes', '@' + notesJson,
        '--bpm', String(Math.max(20, Math.min(400, Number(bpm) || 120))),
        '--out', out,
      ];
      if (Array.isArray(tempoMap) && tempoMap.length) {
        tempoJson = path.join(Paths.tempDir(), 'fufumidi', `diffsinger_tempo_${requestId}.json`);
        fs.writeFileSync(tempoJson, JSON.stringify(tempoMap), 'utf8');
        args.push('--tempo-map', '@' + tempoJson);
      }
      // ★ 轨道级参数（前端 singer.ts 一直在发 params）：以前整包丢掉，
      //   多语声库因此永远按 zh 音素化、采样深度/步数也调不动。
      if (params.language) args.push('--language', String(params.language));
      if (Number.isFinite(Number(params.depth))) args.push('--depth', String(Number(params.depth)));
      if (Number.isFinite(Number(params.steps))) args.push('--steps', String(Math.round(Number(params.steps))));
      // 范围渲染：只合成选区内音符（带前后文），未传或 full 时整曲渲染
      let rangeArg = null;
      if (range && !range.full && range.startBeat != null && range.endBeat != null
          && Number(range.endBeat) > Number(range.startBeat)) {
        rangeArg = { startBeat: Number(range.startBeat), endBeat: Number(range.endBeat) };
        args.push('--start-beat', String(rangeArg.startBeat), '--end-beat', String(rangeArg.endBeat));
        const ctx = range.contextSec == null ? 0.5 : Math.max(0, Math.min(10, Number(range.contextSec)));
        args.push('--context-sec', String(ctx));
      }
      // 推理后端：auto 交给引擎按可用性自动选择（GPU 优先）
      if (device && device !== 'auto') args.push('--device', String(device));
      if (params.speaker) args.push('--speaker', String(params.speaker));
      const vocoder = resolveVocoder(dsRoot(), voicebank, params.vocoder || cfg.vocoder);
      if (vocoder) args.push('--vocoder', vocoder);
      // ---- 常驻会话优先（省 Python 启动 + torch import + 声库加载固定开销）----
      // 会话失败（进程崩溃/超时）→ 丢掉会话、回退一次性 spawn：功能永远可用。
      // 引擎业务错误（缺声库/无音符等 ok=false）不回退 —— 回退也是同样错误。
      const runFallback = () => {
        if (settled) return;
        try {
          if (fs.existsSync(out)) fs.unlinkSync(out);
          spawnEngine(args, {
            script: 'engine_diffsinger.py',
            timeoutMs: 20 * 60 * 1000,
            onProgress: send,
            onDone: (code, r) => {
              if (code === 0 && r?.result?.ok) return deliver(r.result);
              const error = r?.result?.error || (r?.err || r?.out || '').slice(-600) || ('引擎退出码 ' + code);
              done({ ok: false, error });
            },
            onError: failed,
          });
        } catch (e) { failed(e); }
      };
      const sess = dsSession();
      if (!sess) return runFallback();
      const retry = () => {
        if (_dsSession === sess) dropSession();
        runFallback();
      };
      // 仅常驻进程内复用试听片段。选区、直写导出和独立进程回退均使用原始参数。
      const sessionArgs = cfg?.phrasePreview === true && !outPath && !range
        ? [...args, '--phrase-preview'] : args;
      Promise.resolve().then(() => sess.request(sessionArgs, {
        onProgress: send, timeoutMs: 20 * 60 * 1000,
      })).then(r => {
        if (r?.ok) return deliver(r);
        if (r?.ok === false) return done({ ok: false, error: r.error || '引擎返回失败', warnings: r.warnings || [] });
        retry();
      }, retry);
    } catch (err) {
      done({ ok: false, error: String((err && err.message) || err) });
    }
  }));

  /* ---------------- 统一声库清单（UTAU + DiffSinger 融合） ---------------- */
  // 音频制作侧允许在 UTAU 声库与 DiffSinger AI 声库之间切换；两个工作台共享同一份
  // 清单，避免各自维护一套列表。返回每条带 kind 标签：
  //   kind: 'utau' | 'diffsinger'
  // UTAU 声库来自 Paths.voicebanksDir()，DiffSinger 来自 Paths.diffsingerVoicebanksDir()。
  ipcMain.handle('voicebank:unified', () => {
    const scan = (root, kind) => {
      const out = [];
      try {
        if (!root || !fs.existsSync(root)) return out;
        for (const name of fs.readdirSync(root)) {
          const dir = path.join(root, name);
          try { if (!fs.statSync(dir).isDirectory()) continue; } catch (e) { continue; }
          // DiffSinger 声库必须含 dsconfig.yaml 才算有效
          let ok = true;
          if (kind === 'diffsinger') {
            try {
              if (!fs.existsSync(path.join(dir, 'dsconfig.yaml'))
                  && !findInTree(dir, 'dsconfig.yaml', 1)) ok = false;
            } catch (e) { ok = false; }
          }
          if (!ok) continue;
          let size = 0;
          try { size = dirBytes(dir); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
          out.push({ kind, name, dir, size, id: kind + ':' + name });
        }
      } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
      return out;
    };
    // 两侧各自容错：任一目录不可访问（未创建 / 权限）时不连累另一侧
    let utauRoot = '', dsRoot = '';
    try { utauRoot = Paths.voicebanksDir(); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    try { dsRoot = Paths.diffsingerVoicebanksDir(); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    try {
      const utau = scan(utauRoot, 'utau');
      const ds = scan(dsRoot, 'diffsinger');
      return {
        ok: true,
        list: [...utau, ...ds],
        utauRoot,
        diffsingerRoot: dsRoot,
        utauCount: utau.length,
        diffsingerCount: ds.length,
      };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });
}

module.exports = { registerDiffsingerIpc };
