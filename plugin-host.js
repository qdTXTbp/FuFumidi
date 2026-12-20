// ============================================================
// plugin-host.js —— FuFumidi 插件宿主（主进程）
//
// 第三方插件结构（目录名不限，须含 plugin.json）：
//   <pluginsRoot>/<anyDir>/plugin.json
//   {
//     "id": "my-tool",                 // 唯一 ID（小写字母/数字/-/_）
//     "name": "我的工具",               // 展示名
//     "version": "1.0.0",
//     "author": "作者名",
//     "description": "一句话说明",
//     "entry": "index.js",             // 必填：CommonJS 入口，导出 activate(ctx)
//     "renderer": "ui.js",             // 可选：注入到界面执行的主脚本（浏览器环境）
//     "commands": ["cmd-a", "cmd-b"]   // 可选：声明可在界面触发的命令
//   }
//
// 插件入口（entry）：
//   module.exports = {
//     activate(ctx) { ctx.commands.register('hello', async (payload) => '你好'); },
//     deactivate()  { /* 可选：卸载清理 */ }
//   };
//
// ctx 提供受控 API：commands / events / engine / settings / ui / log / app。
// 隔离：单插件激活、命令、事件监听全部 try/catch，任何异常只记日志，不拖垮主进程。
// 引擎调用走统一 spawnEngine，带超时与结果解析，插件内死循环由超时兜底。
// ============================================================
const path = require('path');
const fs = require('fs');
const vm = require('vm');
const { Worker } = require('worker_threads');

const ID_RE = /^[a-z0-9][a-z0-9_-]*$/i;


// 白名单/黑名单与沙箱全局对象只有一处定义（plugin-sandbox-context.js）：
// 这里原来是抄的一份，与 plugin-worker.js 的副本已经漂移过（structuredClone 只在 host 侧）。
const { createSandboxGlobals, SANDBOX_ALLOWED_BUILTINS, SANDBOX_DENIED_BUILTINS } = require('./plugin-sandbox-context');
const { PLUGIN_API_VERSION, apiCompatible, hasCapability, apiSummary, apiVersionOf } = require('./plugin-contract');

/**
 * 在受限 vm 上下文中加载插件 CommonJS 入口，并给插件一个白名单 require。
 * 相对路径只能访问插件目录内文件；内置模块白名单仅允许安全模块；
 * fs/net/child_process 等高风险内置模块一律拒绝。
 */
function loadPluginModule(entryPath, pluginRoot) {
  const sandboxContext = vm.createContext(createSandboxGlobals({ version: 'sandbox' }));
  const cache = new Map();

  function load(request, parentFile) {
    if (request.startsWith('.') || path.isAbsolute(request)) {
      const base = path.resolve(parentFile ? path.dirname(parentFile) : path.dirname(entryPath), request);
      let resolved = base;
      if (!path.extname(base)) {
        if (fs.existsSync(base + '.js')) resolved = base + '.js';
        else if (fs.existsSync(base + '.json')) resolved = base + '.json';
        else resolved = base;
      }
      const r = path.resolve(resolved);
      if (r !== pluginRoot && !r.startsWith(pluginRoot + path.sep)) {
        throw new Error('插件 require 越界：' + request);
      }
      if (cache.has(r)) return cache.get(r).exports;
      const mod = { exports: {} };
      cache.set(r, mod);
      const code = fs.readFileSync(r, 'utf8');
      const fn = vm.runInContext(
        '(function(require,module,exports,__filename,__dirname){' + code + '\n})',
        sandboxContext,
        { filename: r }
      );
      fn(
        (req) => load(req, r),
        mod,
        mod.exports,
        r,
        path.dirname(r)
      );
      return mod.exports;
    }

    if (SANDBOX_ALLOWED_BUILTINS.has(request)) return require(request);
    if (SANDBOX_DENIED_BUILTINS.has(request)) {
      throw new Error('插件 require 被沙箱拒绝：' + request);
    }
    throw new Error('插件 require 未在白名单中：' + request);
  }

  return load(entryPath, null);
}

class PluginHost {
  /**
   * @param {object} deps
   * @param {() => object} deps.getSettings       读取当前设置对象
   * @param {(s:object)=>object} deps.saveSettings 保存设置（返回合并后对象）
   * @param {(args:Array, opts:object)=>import('child_process').ChildProcess} deps.spawnEngine
   *        统一引擎子进程（已带超时/结果解析/中文路径适配）
   * @param {(channel:string, payload:any)=>void} deps.broadcast 发送到所有渲染窗口
   */
  constructor(deps) {
    this._get = deps.getSettings;
    // 重要：插件设置保存必须“读当前完整设置 → 合并 → 写回”，
    // 否则启动时插件激活会把 {plugins:...} 当成整份设置写盘，
    // 抹掉 guide_done / theme / lang 等所有应用设置（导致新手引导每次出现）。
    this._save = (s) => deps.saveSettings({ ...(deps.getSettings()), ...(s || {}) });
    this._spawnEngine = deps.spawnEngine;
    this._broadcast = deps.broadcast;
    this._dirs = [];            // 扫描根目录（用户目录优先）
    this._plugins = new Map();  // id -> 插件运行时
    this._listeners = new Map();// 预留
    this._songMeta = deps.getSongMeta || null;
    this._curId = null;         // _settingsObj 上下文辅助
    this._workerRequests = new Map();
    this._workerRequestId = 0;
  }

  /** 设置扫描根目录（先扫描的目录优先级更高） */
  setRoots(dirs) { this._dirs = dirs.filter(Boolean); }

  /** 重新扫描并加载全部插件（启用状态持久化在设置里） */
  loadAll() {
    const seen = new Set();
    for (const root of this._dirs) {
      if (!fs.existsSync(root)) continue;
      let entries = [];
      const removed = new Set();
      let reg = null;
      try { reg = JSON.parse(fs.readFileSync(path.join(root, '.registry.json'), 'utf8')); } catch (e) {}
      if (reg && reg.plugins) {
        for (const [id, v] of Object.entries(reg.plugins)) if (v && v.removed) removed.add(id);
      }
      // registry 的 active 版本优先；旧版扁平目录作为 legacy 回退。
      if (reg && reg.plugins) {
        for (const [id, rec] of Object.entries(reg.plugins)) {
          if (!rec || rec.removed || !rec.dir) continue;
          const activeDir = path.isAbsolute(rec.dir) ? rec.dir : path.join(root, rec.dir);
          try {
            this._loadPlugin(activeDir);
            seen.add(id);
          } catch (e) { this._log('插件加载失败：' + activeDir + ' — ' + (e && e.message)); }
        }
      }
      try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (e) { continue; }
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        // .trash/.backup/.store/.staging 是内部目录，不能当插件扫描
        if (String(ent.name).startsWith('.')) continue;
        const dir = path.join(root, ent.name);
        try {
          const id = this._manifestId(dir);
          if (removed.has(id) || seen.has(id)) continue;
          this._loadPlugin(dir);
          seen.add(id);
        } catch (e) { this._log('插件加载失败：' + dir + ' — ' + (e && e.message)); }
      }
    }
    // 清理：目录已消失的插件卸载
    for (const [id, pl] of this._plugins) {
      if (!seen.has(id)) { try { this._deactivate(pl); } catch (e) {} this._plugins.delete(id); }
    }
    return this.list();
  }

  /** 重播所有已加载插件的渲染脚本（供窗口 did-finish-load 后补发，避免启动时序丢失） */
  broadcastScripts(id) {
    for (const pl of this._plugins.values()) {
      if ((id && id !== pl.id) || pl.stopping || !pl.enabled || pl.status !== 'ready' || !pl.manifest.renderer) continue;
      const rp = this._rendererFile(pl);
      if (!rp || !fs.existsSync(rp)) continue;
      try { this._broadcast('plugins:script', { id: pl.id, code: fs.readFileSync(rp, 'utf8') }); }
      catch (e) { this._log(`插件 ${pl.id} 渲染脚本重播失败：${e.message}`); }
    }
  }

  _rendererFile(pl) {
    if (!pl || !pl.manifest || !pl.manifest.renderer) return null;
    const root = path.resolve(pl.dir);
    const file = path.resolve(root, String(pl.manifest.renderer));
    if (file !== root && !file.startsWith(root + path.sep)) return null;
    return file;
  }

  _manifestId(dir) {
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8'));
    return m.id;
  }

  _loadWorkerPlugin(dir, manifest) {
    const pluginRoot = path.resolve(dir);
    const worker = new Worker(path.join(__dirname, 'plugin-worker.js'));
    const settings = this._get()?.plugins?.[manifest.id] || {};
    worker.postMessage({ type: 'load', pluginDir: pluginRoot, manifest, songMeta: this._songMeta?.() || null, settings });
    const pl = {
      id: manifest.id,
      dir: pluginRoot,
      manifest,
      enabled: this._enabledSet().has(manifest.id),
      commands: new Map(),
      listeners: [],
      ctx: null,
      worker,
      status: 'starting',
    };
    this._plugins.set(manifest.id, pl);
    pl.startTimer = setTimeout(() => {
      if (this._plugins.get(pl.id) !== pl || pl.status !== 'starting' || pl.stopping) return;
      this._runtimeStatus(pl, 'failed', '插件加载超时：' + pl.id);
      void worker.terminate();
    }, 5000);
    pl.startTimer.unref();
    worker.on('message', (msg) => this._handleWorkerMessage(pl, msg));
    worker.on('error', (error) => {
      if (!pl.stopping) this._runtimeStatus(pl, 'failed', error.message);
      this._failWorkerRequests(pl, '插件已停止：' + error.message);
    });
    worker.on('exit', (code) => {
      if (!pl.stopping && pl.status !== 'failed') this._runtimeStatus(pl, 'failed', 'Worker exited (' + code + ')');
      this._failWorkerRequests(pl, '插件已停止');
    });
    this._log(`已加载插件（Worker）：${manifest.name}（${manifest.id}）`);
    return pl;
  }

  _handleWorkerMessage(pl, msg) {
    if (!msg || !msg.type || this._plugins.get(pl.id) !== pl) return;
    // During graceful deactivation the worker may still persist its cleanup
    // settings (ctx.settings.set) before sending the deactivated acknowledgement;
    // every other message is ignored once stopping has begun.
    if (pl.stopping && msg.type !== 'ctx:settings:set') return;
    if (msg.type === 'ready') {
      if (pl.status !== 'starting') return;
      if (pl.pendingSettings) {
        try { this._savePluginSettings(pl, pl.pendingSettings); }
        catch (e) {
          this._runtimeStatus(pl, 'failed', e.message);
          void pl.worker.terminate();
          return;
        }
        delete pl.pendingSettings;
      }
      for (const c of (msg.commands || [])) pl.commands.set(String(c), async () => {});
      this._runtimeStatus(pl, 'ready');
      this.broadcastScripts(pl.id);
      return;
    }
    if (msg.type === 'load:error') {
      this._runtimeStatus(pl, 'failed', msg.error);
      void pl.worker.terminate();
      return;
    }
    if (msg.type === 'invoke:result') {
      if (this._workerRequests.get(msg.requestId)?.pl !== pl) return;
      this._settleWorkerRequest(msg.requestId, { ok: !!msg.ok, result: msg.result, error: msg.error });
      return;
    }
    if (msg.type === 'ctx:engine:run') {
      if (!this._can(pl, 'engine')) {
        try { pl.worker.postMessage({ type: 'engine:result', result: { code: -1, result: null, out: '', err: '插件没有 engine.run 权限' } }); } catch (_) {}
        return;
      }
      if (!Array.isArray(msg.args)) {
        try { pl.worker.postMessage({ type: 'engine:result', result: { code: -1, result: null, out: '', err: 'engine.run 参数必须是数组' } }); } catch (_) {}
        return;
      }
      const self = this;
      const send = (result) => { try { pl.worker.postMessage({ type: 'engine:result', result }); } catch (_) {} };
      const timeoutMs = Math.max(1000, Math.min(6 * 60 * 60 * 1000, Number(msg.opts?.timeoutMs) || 30 * 60 * 1000));
      try {
        self._spawnEngine(msg.args, {
          script: typeof msg.opts?.script === 'string' && msg.opts.script ? msg.opts.script : 'music2midi.py',
          onLog: (line) => self._broadcast('plugins:log', { id: pl.id, line }),
          timeoutMs,
          onDone: (code, r) => send({ code, result: r.result, out: r.out, err: r.err }),
          onError: (e) => send({ code: -1, result: null, out: '', err: String(e) }),
        });
      } catch (e) {
        send({ code: -1, result: null, out: '', err: String((e && e.message) || e) });
      }
      return;
    }
    if (msg.type === 'ctx:settings:set') {
      if (!this._can(pl, 'settings')) return;
      if (!['starting', 'ready'].includes(pl.status)) return;
      const patch = typeof msg.key === 'object' && msg.key !== null ? msg.key : { [msg.key]: msg.val };
      if (pl.status === 'starting') pl.pendingSettings = { ...pl.pendingSettings, ...patch };
      else {
        try { this._savePluginSettings(pl, patch); }
        catch (e) { this._broadcast('plugins:log', { id: pl.id, line: e.message }); }
      }
      return;
    }
    if (msg.type === 'ctx:log') {
      this._broadcast('plugins:log', { id: pl.id, line: msg.line });
      return;
    }
    if (msg.type === 'ctx:ui') {
      if (!this._can(pl, 'ui')) return;
      this._broadcast('plugins:ui', {
        id: pl.id, name: msg.name, payload: msg.payload,
        ...(msg.name === 'broadcast' ? { eventName: msg.eventName } : {}),
      });
      return;
    }
    if (msg.type === 'ctx:event:emit') {
      if (!this._can(pl, 'events')) return;
      this.emit(msg.name, msg.payload);
      return;
    }
  }

  _savePluginSettings(pl, patch) {
    const plugins = this._get()?.plugins || {};
    const next = { ...plugins[pl.id], ...patch };
    JSON.stringify(next); // Refuse non-serializable worker values before touching persisted settings.
    this._save({ plugins: { ...plugins, [pl.id]: next } });
  }

  _settleWorkerRequest(requestId, response) {
    const request = this._workerRequests.get(requestId);
    if (!request) return false;
    this._workerRequests.delete(requestId);
    clearTimeout(request.timer);
    try { request.resolve(response); } catch (e) { /* resolver already settled */ }
    return true;
  }

  /** Reject in-flight worker commands when their worker stops, so callers never hang until the 5 min timeout. */
  _failWorkerRequests(pl, error) {
    for (const [requestId, request] of Array.from(this._workerRequests.entries())) {
      if (!pl || request.pl === pl) this._settleWorkerRequest(requestId, { ok: false, error: error || '插件已停止' });
    }
  }

  _runtimeStatus(pl, status, error = '') {
    clearTimeout(pl.startTimer);
    pl.status = status;
    pl.error = error;
    if (status === 'failed') this._failWorkerRequests(pl, error || '插件已停止');
    if (error) this._broadcast('plugins:log', { id: pl.id, line: error });
    this._broadcast('plugins:state', { id: pl.id, status, error });
  }

  async waitUntilReady(id, dir, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const pl = this._plugins.get(id);
      if (!pl || (dir && path.resolve(pl.dir) !== path.resolve(dir))) throw new Error('插件未加载：' + id);
      if (pl.status === 'failed') throw new Error(pl.error);
      if (pl.status !== 'starting') return;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    const pl = this._plugins.get(id);
    if (pl?.status === 'starting' && (!dir || path.resolve(pl.dir) === path.resolve(dir))) {
      this._runtimeStatus(pl, 'failed', '插件加载超时：' + id);
      if (pl.worker) await pl.worker.terminate();
    }
    throw new Error('插件加载超时：' + id);
  }

  _loadPlugin(dir) {
    const mfPath = path.join(dir, 'plugin.json');
    if (!fs.existsSync(mfPath)) return;
    const manifest = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
    if (!manifest || typeof manifest.id !== 'string' || !ID_RE.test(manifest.id)) {
      throw new Error('plugin.json 缺少合法 id');
    }
    if (!apiCompatible(manifest)) {
      throw new Error('插件需要 API 版本 ' + manifest.apiVersion + '，当前仅支持 ' + PLUGIN_API_VERSION);
    }
    if (this._plugins.has(manifest.id)) {
      return; // 同 ID 插件已加载（更高优先级目录），跳过
    }
    // 沙箱边界：插件目录必须在允许的根目录内，entry 不允许越界
    const pluginRoot = path.resolve(dir);
    const rootOk = this._dirs.some(root => {
      const r = path.resolve(root);
      return pluginRoot === r || pluginRoot.startsWith(r + path.sep);
    });
    if (!rootOk) throw new Error('插件目录不在允许的根目录内：' + dir);
    const entryPath = manifest.entry ? path.resolve(dir, manifest.entry) : null;
    if (entryPath && entryPath !== pluginRoot && !entryPath.startsWith(pluginRoot + path.sep)) {
      throw new Error('entry 路径越界：' + manifest.entry);
    }
    if (!entryPath || !fs.existsSync(entryPath)) throw new Error('entry 不存在：' + (manifest.entry || ''));
    if (manifest.renderer) {
      const rendererPath = path.resolve(pluginRoot, String(manifest.renderer));
      if (rendererPath !== pluginRoot && !rendererPath.startsWith(pluginRoot + path.sep)) {
        throw new Error('renderer 路径越界：' + manifest.renderer);
      }
    }
    if (!this._enabledSet().has(manifest.id)) {
      this._plugins.set(manifest.id, {
        id: manifest.id, dir: pluginRoot, manifest, enabled: false, status: 'disabled',
        commands: new Map(), listeners: [],
      });
      return;
    }
    // 默认 worker 隔离；只有显式 sandbox:'main' 的受信任内置插件才跑主进程 vm。
    if (manifest.sandbox !== 'main' || !pluginRoot.startsWith(path.resolve(__dirname, 'plugins') + path.sep)) return this._loadWorkerPlugin(dir, manifest);
    const pl = {
      id: manifest.id,
      dir,
      manifest,
      enabled: this._enabledSet().has(manifest.id),
      commands: new Map(),
      listeners: [],
      ctx: null,
    };
    pl.ctx = this._makeCtx(pl);
    try {
      const mod = loadPluginModule(entryPath, pluginRoot);
      pl.module = mod;
      if (mod && typeof mod.activate === 'function') mod.activate(pl.ctx);
      else if (typeof mod === 'function') mod(pl.ctx);
      else throw new Error('entry 需导出 activate(ctx) 或导出函数');
    } catch (e) {
      this._plugins.set(manifest.id, pl);
      this._runtimeStatus(pl, 'failed', e.message);
      return;
    }
    pl.status = 'ready';
    this._plugins.set(manifest.id, pl);
    if (pl.enabled && manifest.renderer) {
      const rp = this._rendererFile(pl);
      if (rp && fs.existsSync(rp)) {
        try { this._broadcast('plugins:script', { id: manifest.id, code: fs.readFileSync(rp, 'utf8') }); }
        catch (e) { this._log(`插件 ${manifest.id} 渲染脚本读取失败：${e.message}`); }
      }
    }
    this._log(`已加载插件：${manifest.name}（${manifest.id}）`);
  }

  _can(pl, cap) {
    return hasCapability(pl.manifest, cap);
  }

  _makeCtx(pl) {
    const m = pl.manifest;
    const self = this;
    const can = (cap) => hasCapability(m, cap);
    const pluginSettings = () => {
      const s = self._get() || {};
      return (s.plugins && s.plugins[m.id]) || {};
    };
    return {
      id: pl.id,
      manifest: m,
      commands: {
        register(name, fn) { if (typeof fn === 'function') pl.commands.set(String(name), fn); },
        list() { return Array.from(pl.commands.keys()); },
      },
      events: can('events') ? {
        on(name, cb) {
          if (typeof cb !== 'function') return () => {};
          const l = { name, cb };
          pl.listeners.push(l);
          return () => { pl.listeners = pl.listeners.filter(x => x !== l); };
        },
        emit(name, payload) { self.emit(name, payload); },
      } : null,
      engine: can('engine') ? {
        /**
         * 运行引擎 Python 脚本。script 可为 engine/ 下文件名或绝对路径。
         * 返回 Promise<{ code, result, out, err }>（result 为 ###RESULT 解析对象）
         */
        run(args, opts = {}) {
          return new Promise((resolve) => {
            try {
              self._spawnEngine(args, {
                script: opts.script || 'music2midi.py',
                onLog: (line) => self._broadcast('plugins:log', { id: pl.id, line }),
                timeoutMs: opts.timeoutMs || 30 * 60 * 1000,
                onDone: (code, r) => resolve({ code, result: r.result, out: r.out, err: r.err }),
                onError: (e) => resolve({ code: -1, result: null, out: '', err: String(e) }),
              });
            } catch (e) { resolve({ code: -1, result: null, out: '', err: String(e) }); }
          });
        },
      } : (apiVersionOf(m) === null ? {
        run() { return Promise.resolve({ code: -1, result: null, out: '', err: '插件没有 engine.run 权限' }); },
      } : null),
      settings: can('settings') ? {
        get(key) {
          const base = pluginSettings();
          return key ? (base[key] ?? undefined) : base;
        },
        set(key, val) {
          const s = self._get() || {};
          const base = pluginSettings();
          if (typeof key === 'object' && key !== null) Object.assign(base, key);
          else base[key] = val;
          self._save({ plugins: { ...(s.plugins || {}), [m.id]: base } });
          return { ...base };
        },
      } : null,
      ui: can('ui') ? {
        broadcast(name, payload) { self._broadcast('plugins:ui', { id: pl.id, name, payload }); },
        notify(text, type) { self._broadcast('plugins:ui', { id: pl.id, name: '__toast', payload: { text: String(text || ''), type: type || 'info' } }); },
      } : null,
      log: (...args) => {
        const line = args.map(a => (typeof a === 'string' ? a : safeStr(a))).join(' ');
        self._broadcast('plugins:log', { id: pl.id, line });
      },
      app: can('app') ? {
        getSongMeta() { return self._songMeta ? self._songMeta() : null; },
      } : null,
    };
  }

  /** 应用级事件广播到所有已启用插件 */
  emit(name, payload) {
    for (const pl of this._plugins.values()) {
      if (pl.stopping || !pl.enabled || pl.status === 'failed') continue;
      if (pl.worker) { try { pl.worker.postMessage({ type: 'event', name, payload }); } catch (e) {} continue; }
      for (const l of pl.listeners) {
        if (l.name !== name) continue;
        try { l.cb(payload); } catch (e) { this._log(`插件 ${pl.id} 处理事件 ${name} 出错：${e.message}`); }
      }
    }
  }

  async _deactivate(pl) {
    pl.stopping = true;
    clearTimeout(pl.startTimer);
    this._failWorkerRequests(pl, '插件已停用');
    if (pl.worker) {
      try { pl.worker.postMessage({ type: 'deactivate' }); } catch (e) {}
      setImmediate(() => { try { pl.worker.terminate(); } catch (e) {} });
      return;
    }
    try {
      if (pl.ctx && pl.module && typeof pl.module.deactivate === 'function') await pl.module.deactivate();
    } catch (e) { this._log(`插件 ${pl.id} 卸载出错：${e.message}`); }
  }

  isBuiltin(id) {
    const pl = this._plugins.get(id);
    if (!pl || !pl.dir) return false;
    const builtinRoot = path.resolve(path.join(__dirname, 'plugins'));
    const dir = path.resolve(pl.dir);
    return dir === builtinRoot || dir.startsWith(builtinRoot + path.sep);
  }

  /** 升级/卸载前彻底停掉插件，等待 worker 退出；失败也返回，由上层决定是否继续。 */
  async quiesce(id) {
    const pl = this._plugins.get(id);
    if (!pl) return true;
    pl.stopping = true;
    this._failWorkerRequests(pl, '插件已停用');
    try {
      if (pl.worker) {
        const worker = pl.worker;
        // An activation failure may have already terminated the worker.
        if (worker.threadId === -1) return true;
        await new Promise((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return; done = true;
            clearTimeout(timer);
            worker.removeListener('message', onMessage);
            worker.removeListener('exit', finish);
            resolve();
          };
          const onMessage = (msg) => { if (msg && msg.type === 'deactivated') finish(); };
          const timer = setTimeout(finish, 1500);
          worker.on('message', onMessage);
          worker.once('exit', finish);
          try { worker.postMessage({ type: 'deactivate' }); } catch (e) { finish(); }
        });
        if (worker.threadId !== -1) {
          let timer;
          try {
            await Promise.race([worker.terminate(), new Promise(resolve => { timer = setTimeout(resolve, 1000); })]);
          } catch (e) {} finally { clearTimeout(timer); }
        }
      } else {
        try { await this._deactivate(pl); } catch (e) {}
      }
    } finally {
      if (this._plugins.get(id) === pl) this._plugins.delete(id);
    }
    return true;
  }

  // ---- 启用状态 ----
  _enabledSet() {
    const s = this._get() || {};
    const arr = Array.isArray(s.plugins_enabled) ? s.plugins_enabled : [];
    return new Set(arr);
  }
  async setEnabled(id, enabled) {
    const pl = this._plugins.get(id);
    if (!pl) return false;
    const set = this._enabledSet();
    if (enabled) set.add(id); else set.delete(id);
    this._save({ plugins_enabled: Array.from(set) });
    await this.quiesce(id);
    this.loadAll();
    if (enabled) {
      try { await this.waitUntilReady(id, pl.dir); }
      catch (error) {
        // A plugin that cannot activate must not remain persisted as enabled and
        // retry/fail on every start (isolation: only this plugin is disabled).
        const rollback = this._enabledSet();
        rollback.delete(id);
        this._save({ plugins_enabled: Array.from(rollback) });
        const failed = this._plugins.get(id);
        if (failed) failed.enabled = false;
        throw error;
      }
    }
    return true;
  }

  // ---- 命令调用（来自渲染层） ----
  async invoke(id, command, payload) {
    const pl = this._plugins.get(id);
    if (pl?.stopping) return { ok: false, error: '插件已停用' };
    if (pl?.status === 'failed' || pl?.status === 'starting') return { ok: false, error: pl.error || '插件正在启动' };
    if (pl && pl.worker) {
      if (!pl.enabled) return { ok: false, error: '插件未启用：' + id };
      let payloadSize = 0;
      try { payloadSize = payload == null ? 0 : JSON.stringify(payload).length; } catch (e) { return { ok: false, error: '命令参数无法序列化' }; }
      if (payloadSize > 1024 * 1024) return { ok: false, error: '命令参数过大：' + payloadSize };
      const requestId = ++this._workerRequestId;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (!this._workerRequests.has(requestId)) return;
          this._settleWorkerRequest(requestId, { ok: false, error: '命令执行超时（5 分钟），插件已停止' });
          try { pl.worker.terminate(); } catch (e) {}
          pl.enabled = false;
          try {
            const set = this._enabledSet(); set.delete(id);
            this._save({ plugins_enabled: Array.from(set) });
          } catch (e) {}
          this._runtimeStatus(pl, 'failed', '命令执行超时，插件已停止');
          this._log('插件 ' + id + ' 命令超时，已停止该插件');
        }, 5 * 60 * 1000);
        this._workerRequests.set(requestId, { pl, timer, resolve });
        try { pl.worker.postMessage({ type: 'invoke', requestId, command, payload }); }
        catch (e) { this._settleWorkerRequest(requestId, { ok: false, error: String((e && e.message) || e) }); }
      });
    }

    if (!pl) return { ok: false, error: '插件不存在：' + id };
    if (!pl.enabled) return { ok: false, error: '插件未启用：' + id };
    const fn = pl.commands.get(String(command));
    if (typeof fn !== 'function') return { ok: false, error: '命令不存在：' + command };
    // 沙箱加固：限制命令负载大小与执行时长，避免恶意/失控插件占满主进程。
    const PAYLOAD_LIMIT = 1024 * 1024;
    const COMMAND_TIMEOUT_MS = 30_000;
    try {
      const size = payload == null ? 0 : JSON.stringify(payload).length;
      if (size > PAYLOAD_LIMIT) return { ok: false, error: '命令参数过大：' + size };
      let timer = null;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('命令执行超时（30s）')), COMMAND_TIMEOUT_MS);
      });
      try {
        const r = await Promise.race([Promise.resolve(fn(payload)), timeout]);
        return { ok: true, result: r === undefined ? null : r };
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch (e) {
      this._log(`插件 ${id} 命令 ${command} 出错：${e.message}`);
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  /** 读取旧版 renderer 脚本，交给前端 iframe 宿主执行。 */
  getUi(id) {
    const pl = this._plugins.get(id);
    if (!pl) return { ok: false, error: '插件不存在：' + id };
    if (pl.stopping || !pl.enabled || pl.status !== 'ready') return { ok: false, error: '插件未就绪' };
    if (!pl.manifest || !pl.manifest.renderer) return { ok: false, error: '插件没有界面' };
    const file = path.resolve(pl.dir, String(pl.manifest.renderer));
    const root = path.resolve(pl.dir);
    if (file !== root && !file.startsWith(root + path.sep)) return { ok: false, error: 'UI 路径越界' };
    try {
      const code = fs.readFileSync(file, 'utf8');
      return { ok: true, id: pl.id, name: pl.manifest.name || pl.id, code };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  list() {
    return Array.from(this._plugins.values()).map(pl => ({
      id: pl.id,
      dir: pl.dir,
      name: pl.manifest.name || pl.id,
      version: pl.manifest.version || '',
      author: pl.manifest.author || '',
      description: pl.manifest.description || '',
      icon: pl.manifest.icon || '',
      builtin: this.isBuiltin(pl.id),
      ...apiSummary(pl.manifest),
      permissionsDeclared: Array.isArray(pl.manifest.permissions),
      appVersionRange: typeof pl.manifest.appVersionRange === 'string' ? pl.manifest.appVersionRange : '',
      permissions: Array.isArray(pl.manifest.permissions) ? pl.manifest.permissions.slice(0, 30) : [],
      enabled: !pl.stopping && pl.enabled,
      status: pl.stopping ? 'disabled' : pl.status,
      error: pl.error || '',
      hasUi: !!(pl.manifest && pl.manifest.renderer),
      commands: Array.from(pl.commands.keys()),
      userCommands: Array.isArray(pl.manifest.commands)
        ? pl.manifest.commands.filter((command) => typeof command === 'string' && pl.commands.has(command))
        : [],
    }));
  }

  _log(line) {
    try { this._broadcast('plugins:log', { id: '*', line }); } catch (e) {}
    console.log('[plugins]', line);
  }
}

function safeStr(v) {
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}

module.exports = PluginHost;
