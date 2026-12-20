'use strict';
// Worker 线程内的插件宿主：每个 worker-mode 插件跑在独立线程中，
// 通过 postMessage 与主进程桥接 ctx 能力。
const { parentPort } = require('worker_threads');
const path = require('path');
const fs = require('fs');
const vm = require('vm');

// 与 plugin-host.js 共用同一份白名单/黑名单与沙箱全局对象（见 plugin-sandbox-context.js）。
// 抽出来之前这里少给了 structuredClone，导致同一个插件在 worker 模式下行为不同。
const { createSandboxGlobals, SANDBOX_ALLOWED_BUILTINS, SANDBOX_DENIED_BUILTINS } = require('./plugin-sandbox-context');
const { hasCapability, apiVersionOf } = require('./plugin-contract');

function loadPluginModule(entryPath, pluginRoot) {
  const sandboxContext = vm.createContext(createSandboxGlobals({ version: 'worker-sandbox' }));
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
      if (r !== pluginRoot && !r.startsWith(pluginRoot + path.sep)) throw new Error('插件 require 越界：' + request);
      if (cache.has(r)) return cache.get(r).exports;
      const mod = { exports: {} };
      cache.set(r, mod);
      const codeSrc = fs.readFileSync(r, 'utf8');
      const fn = vm.runInContext('(function(require,module,exports,__filename,__dirname){' + codeSrc + '\n})', sandboxContext, { filename: r });
      fn((req) => load(req, r), mod, mod.exports, r, path.dirname(r));
      return mod.exports;
    }
    if (SANDBOX_ALLOWED_BUILTINS.has(request)) return require(request);
    if (SANDBOX_DENIED_BUILTINS.has(request)) throw new Error('插件 require 被沙箱拒绝：' + request);
    throw new Error('插件 require 未在白名单中：' + request);
  }
  return load(entryPath, null);
}

let pl = null;
let loadedModule = null;
let pendingEngine = null;
let listeners = [];

const post = (msg) => parentPort.postMessage(msg);

function createCtx() {
  const m = pl.manifest;
  const can = (cap) => hasCapability(m, cap);
  return {
    id: pl.id,
    manifest: m,
    commands: {
      register(name, fn) { if (typeof fn === 'function') pl.commands.set(String(name), fn); },
      list() { return Array.from(pl.commands.keys()); },
    },
    events: can('events') ? {
      on(name, cb) { if (typeof cb !== 'function') return () => {}; const l = { name, cb }; listeners.push(l); return () => { listeners = listeners.filter(x => x !== l); }; },
      emit(name, payload) { post({ type: 'ctx:event:emit', name, payload }); },
    } : null,
    engine: can('engine') ? {
      run(args, opts = {}) {
        if (!Array.isArray(args)) return Promise.resolve({ code: -1, result: null, out: '', err: 'engine.run 参数必须是数组' });
        if (pendingEngine) return Promise.resolve({ code: -1, result: null, out: '', err: 'engine.run 正在运行' });
        return new Promise((resolve) => {
          pendingEngine = resolve;
          post({ type: 'ctx:engine:run', args, opts });
        });
      },
    } : (apiVersionOf(m) === null ? {
      run() { return Promise.resolve({ code: -1, result: null, out: '', err: '插件没有 engine.run 权限' }); },
    } : null),
    settings: can('settings') ? {
      get(key) { const base = pl.settings || {}; return key ? base[key] : base; },
      set(key, val) {
        const base = pl.settings || {};
        if (typeof key === 'object' && key !== null) Object.assign(base, key); else base[key] = val;
        pl.settings = base;
        post({ type: 'ctx:settings:set', key, val });
        return { ...base };
      },
    } : null,
    ui: can('ui') ? {
      broadcast(name, payload) { post({ type: 'ctx:ui', name: 'broadcast', eventName: String(name || ''), payload }); },
      notify(text, type) { post({ type: 'ctx:ui', name: '__toast', payload: { text: String(text || ''), type: type || 'info' } }); },
    } : null,
    log: (...args) => { post({ type: 'ctx:log', line: args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ') }); },
    app: can('app') ? {
      getSongMeta() { return pl.songMeta; },
    } : null,
  };
}

parentPort.on('message', async (msg) => {
  if (!msg) return;
  if (msg.type === 'load') {
    try {
      const m = msg.manifest;
      const pluginRoot = path.resolve(msg.pluginDir);
      const entryPath = path.resolve(msg.pluginDir, m.entry);
      if (!entryPath.startsWith(pluginRoot + path.sep)) throw new Error('entry 越界');
      pl = {
        id: m.id,
        dir: pluginRoot,
        entryPath,
        manifest: m,
        commands: new Map(),
        settings: msg.settings || {},
        songMeta: msg.songMeta || null,
      };
      const mod = loadPluginModule(entryPath, pluginRoot);
      loadedModule = mod;
      const ctx = createCtx();
      if (mod && typeof mod.activate === 'function') await mod.activate(ctx);
      else if (typeof mod === 'function') await mod(ctx);
      else throw new Error('entry 需导出 activate(ctx) 或导出函数');
      post({ type: 'ready', commands: Array.from(pl.commands.keys()) });
    } catch (e) {
      post({ type: 'load:error', error: String((e && e.message) || e) });
    }
    return;
  }
  if (msg.type === 'invoke') {
    try {
      const fn = pl && pl.commands.get(String(msg.command));
      if (!fn) post({ type: 'invoke:result', requestId: msg.requestId, ok: false, error: '命令不存在：' + msg.command });
      else {
        const r = await fn(msg.payload);
        post({ type: 'invoke:result', requestId: msg.requestId, ok: true, result: r === undefined ? null : r });
      }
    } catch (e) {
      post({ type: 'invoke:result', requestId: msg.requestId, ok: false, error: String((e && e.message) || e) });
    }
    return;
  }
  if (msg.type === 'event') {
    for (const l of listeners.slice()) {
      if (l.name === msg.name) { try { l.cb(msg.payload); } catch (e) {} }
    }
    return;
  }
  if (msg.type === 'deactivate') {
    try { if (loadedModule && typeof loadedModule.deactivate === 'function') await loadedModule.deactivate(); } catch (e) {}
    try { post({ type: 'deactivated' }); } catch (e) {}
    return;
  }
  if (msg.type === 'engine:result') {
    if (pendingEngine) { pendingEngine(msg.result); pendingEngine = null; }
    return;
  }
  if (msg.type === 'settings:update') {
    pl.settings = msg.settings || {};
    return;
  }
});
