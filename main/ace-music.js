// ============================================================
// ACE Music V1 Flash 本地作曲服务接入（主进程）
// ============================================================
// ACE Music 的服务只监听本机回环（默认 127.0.0.1:23765，被占用时顺延到
// 23784），没有鉴权，也不发 CORS 头 —— 渲染进程既无法直接读取，也不该拿到
// 任意地址的请求能力。所有 HTTP 访问都收口在这里：只允许回环地址、只允许
// 已知 /api/ 路径、请求字段白名单、长度与数值范围校验、响应体积上限。
//
// 契约：每个 ace:* 处理器返回 { ok: true, ... } 或 { ok: false, code, error }。
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const Flash = require('./ace-flash');
const AceInstall = require('./ace-install');
const { encodeAudio } = require('./audio-encode');

const SERVICE = 'acemusic';
const PORT_MIN = 23765;
const PORT_MAX = 23784;
const MAX_JSON = 512 * 1024;
const MAX_IMAGE = 6 * 1024 * 1024;
const MAX_UPLOAD = 300 * 1024 * 1024; // ACE /api/library/upload 上限
const MAX_AUDIO = 512 * 1024 * 1024;
const PCM_FRAMES_MAX = 1536000; // 服务端 /pcm 单次 32 s @ 48 kHz 硬上限
const AUDIO_FORMATS = new Set(['flac', 'mp3', 'wav']);
const SCORE_FORMATS = new Set(['abc', 'midi', 'musicxml']);
const SORT_VALUES = new Set(['newest', 'oldest', 'liked']);
const ID_RE = /^[a-f0-9]{6,64}$/i;

let cachedEndpoint = '';
let cachedAt = 0;
let examplesCache = null;
const coverCache = new Map();
let starting = false;

function aceError(code, message, status) {
  const err = new Error(message || code);
  err.code = code;
  if (status) err.status = status;
  return err;
}

function isLoopbackHost(host) {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

/** 只接受 http://回环地址:端口，不带凭据/查询/片段/路径。 */
function normalizeEndpoint(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text || text.length > 200) return '';
  let u;
  try { u = new URL(text); } catch (e) { return ''; }
  if (u.protocol !== 'http:' || !isLoopbackHost(u.hostname)) return '';
  if (u.username || u.password || u.search || u.hash) return '';
  if (u.pathname !== '/' && u.pathname !== '') return '';
  const port = Number(u.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return '';
  return 'http://' + u.hostname + ':' + port;
}

function validId(id) {
  const s = String(id == null ? '' : id);
  return ID_RE.test(s) ? s : '';
}

function intIn(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n);
  return r >= min && r <= max ? r : null;
}

function numIn(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n >= min && n <= max ? n : null;
}

function textIn(value, maxLen) {
  if (value == null) return '';
  if (typeof value !== 'string') return null;
  if (value.length > maxLen) return null;
  return value;
}

/** 作曲请求白名单：只转发 ACE 明确支持的字段，其它一律丢弃。 */
function sanitizeCreate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'invalid request' };
  const src = raw;
  const caption = textIn(src.caption, 2000);
  if (caption == null) return { ok: false, error: 'caption too long' };
  if (!caption.trim()) return { ok: false, error: 'caption is required' };
  const body = { caption: caption.trim() };
  const lyrics = textIn(src.lyrics == null ? '' : src.lyrics, 16000);
  if (lyrics == null) return { ok: false, error: 'lyrics too long' };
  if (lyrics.trim()) body.lyrics = lyrics;
  if (src.duration != null && src.duration !== '') {
    const d = numIn(src.duration, 0.08, 600);
    if (d == null) return { ok: false, error: 'duration out of range' };
    body.duration = Math.round(d * 100) / 100;
  }
  if (src.max_duration != null && src.max_duration !== '') {
    const d = numIn(src.max_duration, 0.08, 600);
    if (d == null) return { ok: false, error: 'max_duration out of range' };
    body.max_duration = Math.round(d * 100) / 100;
  }
  if (src.seed != null && src.seed !== '') {
    const s = intIn(src.seed, 0, 2147483647);
    if (s == null) return { ok: false, error: 'seed out of range' };
    body.seed = s;
  }
  for (const key of ['abc', 'music', 'streaming']) {
    if (typeof src[key] === 'boolean') body[key] = src[key];
  }
  const score = textIn(src.score == null ? '' : src.score, 60000);
  if (score == null) return { ok: false, error: 'score too long' };
  if (score.trim()) body.score = score;
  if (src.bpm != null && src.bpm !== '') {
    const b = numIn(src.bpm, 20, 300);
    if (b == null) return { ok: false, error: 'bpm out of range' };
    body.bpm = Math.round(b * 10) / 10;
  }
  const keyscale = textIn(src.keyscale == null ? '' : src.keyscale, 48);
  if (keyscale == null) return { ok: false, error: 'keyscale too long' };
  if (keyscale.trim()) body.keyscale = keyscale.trim();
  if (src.timesignature != null && src.timesignature !== '') {
    const ts = intIn(src.timesignature, 1, 16);
    if (ts == null) return { ok: false, error: 'timesignature out of range' };
    body.timesignature = ts;
  }
  if (src.batch != null && src.batch !== '') {
    const batch = intIn(src.batch, 1, 4);
    if (batch == null) return { ok: false, error: 'batch out of range' };
    if (batch > 1) body.batch = batch;
  }
  const encoded = Buffer.byteLength(JSON.stringify(body), 'utf8');
  if (encoded > 60 * 1024) return { ok: false, error: 'request too large' };
  return { ok: true, body };
}

function sanitizeSongPatch(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'invalid request' };
  const out = {};
  if (raw.title != null) {
    const title = textIn(raw.title, 200);
    if (title == null) return { ok: false, error: 'title too long' };
    out.title = title.trim();
  }
  if (raw.rating != null) {
    const r = Number(raw.rating);
    if (![1, -1, 0].includes(r)) return { ok: false, error: 'rating must be 1, -1 or 0' };
    out.rating = r;
  }
  if (!Object.keys(out).length) return { ok: false, error: 'nothing to update' };
  return { ok: true, body: out };
}

function sanitizeRetake(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'invalid request' };
  const out = {};
  if (raw.seconds != null && raw.seconds !== '') {
    const s = numIn(raw.seconds, 0.08, 600);
    if (s == null) return { ok: false, error: 'seconds out of range' };
    out.seconds = Math.round(s * 100) / 100;
  }
  if (raw.seed != null && raw.seed !== '') {
    const s = intIn(raw.seed, 0, 2147483647);
    if (s == null) return { ok: false, error: 'seed out of range' };
    out.seed = s;
  }
  if (raw.abc_prefix != null) {
    const a = textIn(raw.abc_prefix, 60000);
    if (a == null) return { ok: false, error: 'abc_prefix too long' };
    if (a.trim()) out.abc_prefix = a;
  }
  if (!Object.keys(out).length) return { ok: false, error: 'nothing to retake' };
  return { ok: true, body: out };
}

function mapNetError(err) {
  const code = err && err.code;
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EHOSTUNREACH' || code === 'ENOTFOUND' || code === 'EADDRNOTAVAIL') {
    return aceError('ACE_OFFLINE', 'ACE Music service is not reachable');
  }
  if (code === 'ETIMEDOUT' || code === 'ACE_TIMEOUT') return aceError('ACE_TIMEOUT', 'ACE Music service timed out');
  return aceError('ACE_NET', String((err && err.message) || err || 'network error'));
}

function rawRequest(endpoint, method, urlPath, opts = {}) {
  const base = new URL(endpoint);
  const timeoutMs = Math.max(1000, Number(opts.timeoutMs) || 15000);
  const maxBytes = Number(opts.maxBytes) || MAX_JSON;
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); fn(value); };
    const headers = { ...(opts.headers || {}) };
    let payload = opts.body;
    if (opts.json !== undefined) {
      payload = Buffer.from(JSON.stringify(opts.json), 'utf8');
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
    } else if (payload && !Buffer.isBuffer(payload) && typeof payload !== 'string') {
      payload = Buffer.from(JSON.stringify(payload), 'utf8');
    }
    if (payload != null) headers['Content-Length'] = Buffer.byteLength(payload);
    const req = http.request({
      protocol: 'http:',
      hostname: base.hostname,
      port: Number(base.port) || 80,
      path: urlPath,
      method,
      headers,
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          req.destroy();
          done(reject, aceError('ACE_TOO_LARGE', 'ACE Music response is too large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => done(resolve, { status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', (err) => done(reject, mapNetError(err)));
    });
    const timer = setTimeout(() => {
      req.destroy();
      done(reject, aceError('ACE_TIMEOUT', 'ACE Music service timed out'));
    }, timeoutMs);
    req.on('error', (err) => done(reject, mapNetError(err)));
    if (payload != null) req.write(payload);
    req.end();
  });
}

async function apiJson(endpoint, method, apiPath, opts = {}) {
  if (!/^\/api\/[a-z0-9/_-]*$/i.test(apiPath.split('?')[0])) {
    throw aceError('ACE_PATH', 'unsupported API path');
  }
  const res = await rawRequest(endpoint, method, apiPath, { ...opts, maxBytes: opts.maxBytes || MAX_JSON });
  let data = null;
  if (res.body.length) {
    try { data = JSON.parse(res.body.toString('utf8')); }
    catch (e) { if (res.status >= 200 && res.status < 300) throw aceError('ACE_BAD_RESPONSE', 'ACE Music returned invalid JSON'); }
  }
  if (res.status < 200 || res.status >= 300) {
    const message = (data && (data.error || data.errmsg)) || ('ACE Music returned HTTP ' + res.status);
    throw aceError('ACE_HTTP', String(message), res.status);
  }
  return data;
}

async function apiBinary(endpoint, apiPath, opts = {}) {
  if (!/^\/api\/[a-z0-9/_-]*$/i.test(apiPath.split('?')[0])) {
    throw aceError('ACE_PATH', 'unsupported API path');
  }
  const res = await rawRequest(endpoint, 'GET', apiPath, { ...opts, maxBytes: opts.maxBytes || MAX_IMAGE });
  if (res.status < 200 || res.status >= 300) {
    let message = 'ACE Music returned HTTP ' + res.status;
    try {
      const data = JSON.parse(res.body.toString('utf8'));
      if (data && data.error) message = String(data.error);
    } catch (e) { /* 非 JSON 错误页：保留状态码文案 */ }
    throw aceError('ACE_HTTP', message, res.status);
  }
  return res.body;
}

async function probeIdentity(endpoint) {
  try {
    const res = await rawRequest(endpoint, 'GET', '/api/identity', { timeoutMs: 350, maxBytes: 4096 });
    if (res.status !== 200) return null;
    const data = JSON.parse(res.body.toString('utf8'));
    return data && data.service === SERVICE ? String(data.version || '') : null;
  } catch (e) {
    return null;
  }
}

async function discoverEndpoint(settings, opts = {}) {
  const preferred = normalizeEndpoint(settings && settings['ace.endpoint']);
  if (preferred && (await probeIdentity(preferred)) !== null) {
    cachedEndpoint = preferred;
    cachedAt = Date.now();
    return preferred;
  }
  if (!opts.force && cachedEndpoint && Date.now() - cachedAt < 4000) {
    if ((await probeIdentity(cachedEndpoint)) !== null) return cachedEndpoint;
    cachedEndpoint = '';
    cachedAt = 0;
  }
  const ports = [];
  for (let port = PORT_MIN; port <= PORT_MAX; port++) ports.push(port);
  const probes = await Promise.all(ports.map(async (port) => {
    const endpoint = 'http://127.0.0.1:' + port;
    return (await probeIdentity(endpoint)) !== null ? endpoint : '';
  }));
  const hit = probes.find(Boolean) || '';
  if (hit) { cachedEndpoint = hit; cachedAt = Date.now(); }
  else { cachedEndpoint = ''; cachedAt = 0; }
  return hit;
}

async function requireEndpoint(settings) {
  const endpoint = await discoverEndpoint(settings);
  if (!endpoint) throw aceError('ACE_OFFLINE', 'ACE Music service is not running');
  return endpoint;
}

function resolveCli(settings, extraCandidates) {
  const configured = String((settings && settings['ace.cli']) || '').trim();
  if (configured) return fs.existsSync(configured) ? configured : '';
  const exe = process.platform === 'win32' ? 'acemusic.exe' : 'acemusic';
  const candidates = [];
  for (const item of Array.isArray(extraCandidates) ? extraCandidates : []) if (item) candidates.push(item);
  candidates.push(path.join(os.homedir(), '.local', 'bin', exe));
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs.slice(0, 40)) candidates.push(path.join(dir, exe));
  for (const candidate of candidates) {
    try { if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate; } catch (e) { /* 跳过不可访问的候选路径 */ }
  }
  return '';
}

function autoDirs() {
  const home = os.homedir();
  const roots = [path.join('D:', 'ACE Music v1 Flash'), path.join(home, 'ACE Music v1 Flash'), path.join(home, 'Documents', 'ACE Music')];
  const dataHome = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  return {
    models: [...roots.map((r) => path.join(r, 'models')), path.join(dataHome, 'acemusic', 'models')],
    outputs: roots.map((r) => path.join(r, 'outputs')),
  };
}

function firstDir(paths) {
  for (const p of paths) {
    if (!p) continue;
    try { if (fs.existsSync(p) && fs.statSync(p).isDirectory()) return p; } catch (e) { /* 继续下一个候选 */ }
  }
  return '';
}

function resolveDirs(settings, svcConfig, srvSettings, deps, ownSettings) {
  const s = settings || {};
  const cfg = svcConfig && typeof svcConfig === 'object' ? svcConfig : {};
  const srv = srvSettings && typeof srvSettings === 'object' ? srvSettings : {};
  const own = ownSettings && typeof ownSettings === 'object' ? ownSettings : AceInstall.readAceSettings();
  const auto = autoDirs();
  let fallbackOut = '';
  try { fallbackOut = path.join(deps.Paths.dataRoot(), 'ace-music', 'library'); } catch (e) { fallbackOut = path.join(os.homedir(), 'ACE Music', 'outputs'); }
  const models = String(s['ace.models'] || cfg.models || srv.models || own.models || '').trim() || firstDir(auto.models);
  const out = String(s['ace.out'] || cfg.out || cfg.audio || srv.audio || own.audio || '').trim() || firstDir(auto.outputs) || fallbackOut;
  return { models, out };
}

function configOf(settings) {
  const s = settings || {};
  return {
    cli: String(s['ace.cli'] || ''),
    models: String(s['ace.models'] || ''),
    out: String(s['ace.out'] || ''),
    endpoint: String(s['ace.endpoint'] || ''),
    abc2midi: String(s['ace.abc2midi'] || ''),
    abc2xml: String(s['ace.abc2xml'] || ''),
  };
}

function detectImageMime(buf) {
  if (!buf || buf.length < 2) return '';
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xFF && buf[1] === 0xD8) return 'image/jpeg';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return '';
}

function safeFileBase(title, id) {
  const clean = String(title || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  const short = String(id || '').slice(0, 8);
  return (clean ? clean + '-' : 'ace-') + short;
}

function runCli(cli, args, timeoutMs, extraEnv) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let finished = false;
    let child;
    const env = extraEnv && Object.keys(extraEnv).length ? { ...process.env, ...extraEnv } : undefined;
    try {
      child = spawn(cli, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String(e.message || e) });
      return;
    }
    const finish = (result) => { if (finished) return; finished = true; clearTimeout(timer); resolve(result); };
    const timer = setTimeout(() => {
      try { child.kill(); } catch (e) { /* 进程可能已结束 */ }
      finish({ code: -1, stdout: out, stderr: err, timedOut: true });
    }, Math.max(2000, Number(timeoutMs) || 120000));
    child.stdout.on('data', (d) => { if (out.length < 8192) out += d.toString('utf8').slice(0, 2048); });
    child.stderr.on('data', (d) => { if (err.length < 8192) err += d.toString('utf8').slice(0, 2048); });
    child.on('error', (e) => finish({ code: -1, stdout: out, stderr: String(e.message || e) }));
    child.on('close', (code) => finish({ code: typeof code === 'number' ? code : -1, stdout: out, stderr: err }));
  });
}

async function getExamples(endpoint) {
  if (examplesCache && Date.now() - examplesCache.at < 10 * 60 * 1000) return examplesCache.list;
  const res = await rawRequest(endpoint, 'GET', '/examples.json', { timeoutMs: 15000, maxBytes: 4 * 1024 * 1024 });
  if (res.status < 200 || res.status >= 300) throw aceError('ACE_HTTP', 'ACE Music returned HTTP ' + res.status, res.status);
  let data;
  try { data = JSON.parse(res.body.toString('utf8')); }
  catch (e) { throw aceError('ACE_BAD_RESPONSE', 'ACE Music returned invalid examples'); }
  const list = Array.isArray(data) ? data : (Array.isArray(data && data.examples) ? data.examples : []);
  const clean = list.filter((x) => x && typeof x === 'object' && x.id).map((x) => ({
    id: String(x.id || ''),
    language: String(x.language || ''),
    family: String(x.family || ''),
    style: String(x.style || ''),
    caption: String(x.caption || ''),
    lyrics: String(x.lyrics || ''),
  }));
  examplesCache = { at: Date.now(), list: clean };
  return clean;
}

function registerAceMusicIpc(deps) {
  const { ipcMain, Paths, readSettings, writeSettings, getAudioLibrary, dialog, BrowserWindow, center } = deps;
  const read = () => { try { return readSettings() || {}; } catch (e) { return {}; } };
  const managedCli = () => AceInstall.managedCliPath(Paths.dataRoot());
  const resolveCliHere = (settings) => resolveCli(settings, [managedCli()]);

  // ---------- 安装状态（应用内安装：命令行 / Python 运行时 / 模型） ----------
  const installSnapshot = { running: false, step: '', percent: 0, text: '', error: '', code: '' };
  let installRun = null;

  function runtimeRootOf(settings) {
    return String(settings['ace.runtimeDir'] || '').trim()
      || String(process.env.ACEMUSIC_RUNTIME_DIR || '').trim()
      || AceInstall.defaultRuntimeRoot();
  }
  function runtimeStateOf(settings) {
    const external = String(process.env.ACEMUSIC_PYTHON || '').trim();
    const dir = runtimeRootOf(settings);
    const ready = AceInstall.runtimeReady(dir);
    if (ready) return { ready: true, external: false, dir, revision: path.basename(ready) };
    if (external) return { ready: true, external: true, dir: external };
    return { ready: false, external: false, dir };
  }
  function installTargets(settings) {
    const base = AceInstall.managedBase(Paths.dataRoot());
    const rs = resolveDirs(settings, null, null, deps);
    const explicitRuntime = String(settings['ace.runtimeDir'] || '').trim() || String(process.env.ACEMUSIC_RUNTIME_DIR || '').trim();
    const rt = runtimeStateOf(settings);
    return {
      base,
      modelsDir: rs.models || path.join(base, 'models'),
      outDir: rs.out || path.join(base, 'outputs'),
      runtimeRoot: rt.external ? '' : (explicitRuntime || path.join(base, 'runtime')),
      runtimeManaged: !explicitRuntime,
      runtime: rt,
    };
  }
  function installInfoOf(settings, dirsIn) {
    const cliPath = resolveCliHere(settings);
    const tgt = installTargets(settings);
    const models = AceInstall.inspectModels((dirsIn && dirsIn.models) || tgt.modelsDir);
    const rt = tgt.runtime;
    const needs = [];
    if (!cliPath) needs.push('cli');
    if (!rt.ready && !rt.external) needs.push('runtime');
    if (!models.ready) needs.push('models');
    return {
      cli: {
        ready: !!cliPath,
        path: cliPath || '',
        managed: !!cliPath && path.resolve(cliPath) === path.resolve(managedCli()),
      },
      runtime: { ready: !!rt.ready, external: !!rt.external, dir: rt.dir },
      models: { ready: models.ready, dir: models.dir, missing: models.missing },
      precisions: Flash.inventory(tgt.modelsDir), precision: settings['ace.precision'] || 'auto',
      dirs: { models: tgt.modelsDir, out: tgt.outDir, runtime: tgt.runtimeRoot },
      ready: needs.length === 0,
      needs,
      running: installSnapshot.running,
      step: installSnapshot.step,
      percent: installSnapshot.percent,
      text: installSnapshot.text,
      error: installSnapshot.error,
      code: installSnapshot.code,
    };
  }
  async function checkAceCli(cliPath) {
    if (!cliPath) return { ok: false, path: '', version: '', error: '未找到 acemusic 命令行' };
    try {
      const run = typeof deps.aceRunTool === 'function' ? deps.aceRunTool : AceInstall.runTool;
      const r = await run(cliPath, ['--version'], { timeoutMs: 15000 });
      const out = String(r.stdout || '').trim();
      if (r.code === 0 && /acemusic/i.test(out)) {
        return { ok: true, path: cliPath, version: out.split(/\r?\n/)[0].slice(0, 120), error: '' };
      }
      const lines = String(r.stderr || out || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      return { ok: false, path: cliPath, version: '', error: lines[lines.length - 1] || ('exit ' + r.code) };
    } catch (e) {
      return { ok: false, path: cliPath, version: '', error: String((e && e.message) || e) };
    }
  }

  async function validateExistingInstall(rootDir, cliOverride) {
    const found = AceInstall.inspectExistingDir(rootDir);
    if (!found) return { ok: false, code: 'ACE_BAD_DIR', error: '所选路径不是有效的文件夹' };
    const settings = read();
    const autoCli = resolveCliHere(settings);
    const cliPath = cliOverride || found.cli[0] || autoCli || '';
    const cli = await checkAceCli(cliPath);
    const modelsDir = found.models[0] || '';
    const models = AceInstall.inspectModels(modelsDir);
    const foundRuntime = found.runtime[0] || '';
    const rt = runtimeStateOf(settings);
    const runtimeDir = foundRuntime || (rt.ready && !rt.external ? rt.dir : '');
    const outDir = found.out[0] || '';
    return {
      ok: true,
      dir: found.root,
      valid: !!(cli.ok && models.ready),
      missing: [...(!cli.ok ? ['cli'] : []), ...(!models.ready ? ['models'] : [])],
      checks: {
        cli,
        models: { ok: models.ready, dir: modelsDir, missing: models.missing },
        runtime: {
          ok: !!runtimeDir || !!rt.external,
          external: !!rt.external,
          dir: runtimeDir || rt.dir,
          from: foundRuntime ? 'dir' : (rt.ready ? 'detected' : ''),
        },
        out: outDir,
      },
    };
  }

  async function pickPath(event, kind) {
    const win = BrowserWindow && typeof BrowserWindow.fromWebContents === 'function' ? BrowserWindow.fromWebContents(event.sender) : null;
    if (!dialog || typeof dialog.showOpenDialog !== 'function') return { ok: false, code: 'ACE_DIALOG', error: '无法打开选择框' };
    if (kind === 'cli') {
      const filters = process.platform === 'win32' ? [{ name: 'acemusic', extensions: ['exe'] }] : undefined;
      return dialog.showOpenDialog(win, { title: '选择 acemusic 命令行程序', properties: ['openFile'], filters });
    }
    const title = kind === 'models' ? '选择模型目录' : kind === 'out' ? '选择作品库目录' : '选择 ACE Music 安装目录（含 models 或 acemusic 程序）';
    return dialog.showOpenDialog(win, { title, properties: ['openDirectory'] });
  }

  wrap('ace:pick-existing', async (event) => {
    let picked;
    try { picked = await pickPath(event, 'existing'); }
    catch (e) { return { ok: false, code: 'ACE_DIALOG', error: String((e && e.message) || e) }; }
    if (!picked || picked.canceled || !picked.filePaths || !picked.filePaths[0]) return { ok: true, cancelled: true };
    return validateExistingInstall(picked.filePaths[0]);
  });

  wrap('ace:use-existing', async (_e, raw) => {
    const dir = raw && typeof raw === 'object' && typeof raw.dir === 'string' ? raw.dir.trim().slice(0, 1000) : '';
    if (!dir) return { ok: false, code: 'ACE_BAD_INPUT', error: '请选择安装目录' };
    const check = await validateExistingInstall(dir);
    if (!check.ok) return check;
    if (!check.valid) {
      return { ok: false, code: 'ACE_INVALID_INSTALL', error: '校验未通过：需要有效的 acemusic 命令行和完整模型目录', check };
    }
    const cur = read();
    const next = { ...cur };
    next['ace.cli'] = check.checks.cli.path;
    next['ace.models'] = check.checks.models.dir;
    if (check.checks.out) next['ace.out'] = check.checks.out;
    if (!String(cur['ace.runtimeDir'] || '').trim() && check.checks.runtime.dir && check.checks.runtime.ok && !check.checks.runtime.external) {
      const def = AceInstall.defaultRuntimeRoot();
      if (path.resolve(check.checks.runtime.dir) !== path.resolve(def)) next['ace.runtimeDir'] = check.checks.runtime.dir;
    }
    try { writeSettings(next); }
    catch (e) { return { ok: false, code: 'ACE_CONFIG_FAILED', error: String((e && e.message) || e) }; }
    cachedEndpoint = '';
    cachedAt = 0;
    try { fs.mkdirSync(check.checks.out || path.join(AceInstall.managedBase(Paths.dataRoot()), 'outputs'), { recursive: true }); }
    catch (e) { /* 输出目录创建失败不阻止使用 */ }
    let install = null;
    try { install = installInfoOf(next); } catch (e) { /* 状态刷新失败由页面重新查询 */ }
    return { ok: true, dir: check.dir, check, install };
  });

  wrap('ace:pick-path', async (event, raw) => {
    const kind = raw && typeof raw === 'object' && ['cli', 'models', 'out'].includes(raw.kind) ? raw.kind : '';
    if (!kind) return { ok: false, code: 'ACE_BAD_INPUT', error: '无效的路径类型' };
    let picked;
    try { picked = await pickPath(event, kind); }
    catch (e) { return { ok: false, code: 'ACE_DIALOG', error: String((e && e.message) || e) }; }
    if (!picked || picked.canceled || !picked.filePaths || !picked.filePaths[0]) return { ok: true, cancelled: true };
    const file = picked.filePaths[0];
    if (kind === 'cli') {
      const check = await checkAceCli(file);
      if (!check.ok) return { ok: false, code: 'ACE_INVALID_CLI', error: '所选程序无法作为 acemusic 运行：' + (check.error || '未知错误'), path: file };
      return { ok: true, kind, path: file, version: check.version };
    }
    if (kind === 'models') {
      const info = AceInstall.inspectModels(file);
      if (!info.ready) return { ok: false, code: 'ACE_INVALID_MODELS', error: '所选目录模型不完整（缺少 ' + info.missing.join('、') + '）', path: file };
      return { ok: true, kind, path: file };
    }
    return { ok: true, kind, path: file };
  });

  function abortInstall() {
    const run = installRun;
    if (!run) return false;
    run.guard.aborted = true;
    try { run.ctrl.abort(); } catch (e) { /* 已中止 */ }
    return true;
  }
  function runInstall(raw) {
    if (installRun) return { ok: true, already: true, install: installInfoOf(read()) };
    const src = raw && typeof raw === 'object' && AceInstall.SOURCES.has(raw.source) ? String(raw.source) : 'auto';
    const settings = read();
    const tgt = installTargets(settings);
    const cliPath = resolveCliHere(settings);
    const precision = raw?.precision ?? settings['ace.precision'] ?? 'auto';
    if (precision!=='auto' && !Flash.precisions.includes(precision)) return {ok:false,error:'Invalid ACE precision'};
    const selected = Flash.inventory(tgt.modelsDir).find(p=>p.id===precision);
    const changed = precision !== (settings['ace.precision'] || 'auto');
    const steps = [];
    if (!cliPath) steps.push('cli');
    if (!tgt.runtime.ready && !tgt.runtime.external) steps.push('runtime');
    if (changed || selected?.remaining || !AceInstall.inspectModels(tgt.modelsDir).ready) steps.push('models');
    if (!steps.length) return { ok: true, already: true, install: installInfoOf(settings) };
    if (!deps.FastDL || !deps.sha256File) {
      return { ok: false, code: 'ACE_INSTALL_UNAVAILABLE', error: '安装器依赖未注入' };
    }
    try {
      fs.mkdirSync(tgt.modelsDir, { recursive: true });
      fs.mkdirSync(tgt.outDir, { recursive: true });
      deps.FastDL.checkDiskSpace(path.join(tgt.modelsDir, '.ace-install'), AceInstall.diskNeedFor(selected ? steps.filter(s=>s!=='models') : steps)+(selected?.remaining || 0));
    } catch (e) {
      return { ok: false, code: 'ACE_NO_SPACE', error: String((e && e.message) || e) };
    }
    const ctrl = new AbortController();
    const guard = { aborted: false };
    let task = null;
    if (center && typeof center.register === 'function') {
      try {
        task = center.register({
          kind: 'aceInstall',
          title: '安装 ACE 作曲组件',
          cancelable: true,
          onCancel: () => { abortInstall(); },
        });
      } catch (e) { task = null; }
    }
    installSnapshot.running = true;
    installSnapshot.step = steps[0] || '';
    installSnapshot.percent = 0;
    installSnapshot.text = '准备安装…';
    installSnapshot.error = '';
    installSnapshot.code = '';
    const run = { ctrl, guard, task, steps, source: src, base: tgt.base, target: tgt, lastText: '' };
    installRun = run;
    void (async () => {
      let lastPct = -1;
      const weights = { cli: 6, runtime: 20, models: 74 };
      const totalWeight = steps.reduce((n, s) => n + weights[s], 0) || 1;
      const report = (p) => {
        if (!p || installRun !== run) return;
        const pct = Math.max(0, Math.min(100, Number(p.percent) || 0));
        const text = String(p.text || '');
        installSnapshot.percent = pct;
        if (text) installSnapshot.text = text;
        let acc = 0;
        for (const s of steps) {
          const end = acc + (weights[s] / totalWeight) * 100;
          if (pct <= end + 0.001) { installSnapshot.step = s; break; }
          acc = end;
        }
        if (task) {
          const note = text && text !== run.lastText ? text : undefined;
          if (note) run.lastText = text;
          if (Math.abs(pct - lastPct) >= 0.5 || note) {
            lastPct = pct;
            try { task.progress(pct / 100, note); } catch (e) { /* 任务已结束 */ }
          }
        }
      };
      try {
        const makeInstaller = typeof deps.aceInstallerFactory === 'function'
          ? deps.aceInstallerFactory
          : AceInstall.createAceInstaller;
        const installer = makeInstaller({
          FastDL: deps.FastDL,
          sha256File: deps.sha256File,
          dataRoot: () => Paths.dataRoot(),
        });
        const res = await installer.install({
          steps,
          dirs: { cli: cliPath || installer.managedCliPath(), out: tgt.outDir },
          runtimeRoot: tgt.runtimeRoot,
          modelsDir: tgt.modelsDir,
          source: src, precision,
          ctrl, guard, report,
        });
        if (installRun !== run) return;
        const cur = read();
        const next = { ...cur };
        let dirty = false;
        if (changed) { next['ace.precision'] = precision; dirty = true; }
        if (res.cli && steps.includes('cli')) { next['ace.cli'] = res.cli; dirty = true; }
        if (!String(cur['ace.models'] || '').trim()) { next['ace.models'] = tgt.modelsDir; dirty = true; }
        if (!String(cur['ace.out'] || '').trim()) { next['ace.out'] = tgt.outDir; dirty = true; }
        if (tgt.runtimeManaged && steps.includes('runtime') && tgt.runtimeRoot) { next['ace.runtimeDir'] = tgt.runtimeRoot; dirty = true; }
        if (dirty) { try { writeSettings(next); } catch (e) { /* 设置写入失败不否定已完成安装 */ } }
        cachedEndpoint = '';
        cachedAt = 0;
        installSnapshot.running = false;
        installSnapshot.step = '';
        installSnapshot.percent = 100;
        installSnapshot.text = '安装完成';
        installSnapshot.error = '';
        installSnapshot.code = '';
        installRun = null;
        if (task) {
          try { task.done({ cli: res.cli || cliPath, models: tgt.modelsDir, runtime: tgt.runtimeRoot }); } catch (e) { /* 任务已结束 */ }
        }
      } catch (e) {
        if (installRun !== run) return;
        installSnapshot.running = false;
        const cancelled = !!(guard.aborted || (e && (e.cancelled || e.code === 'ACE_CANCELLED')));
        if (cancelled) {
          installSnapshot.step = '';
          installSnapshot.code = 'ACE_CANCELLED';
          installSnapshot.error = '';
          installSnapshot.text = '已取消安装';
          if (center && task && typeof center.markCanceled === 'function') {
            try { center.markCanceled(task.id); } catch (err) { /* 任务已结束 */ }
          }
        } else {
          installSnapshot.code = (e && e.code) || 'ACE_INSTALL_FAILED';
          installSnapshot.error = String((e && e.message) || e || '安装失败');
          installSnapshot.text = '安装失败';
          if (task) { try { task.fail(new Error(installSnapshot.error)); } catch (err) { /* 任务已结束 */ } }
        }
        installRun = null;
      }
    })();
    return { ok: true, started: true, steps, install: installInfoOf(settings) };
  }

  async function buildStatus() {
    const settings = read();
    const cli = resolveCliHere(settings);
    const endpoint = await discoverEndpoint(settings);
    if (!endpoint) {
      const dirs = resolveDirs(settings, null, null, deps);
      return {
        ok: true, found: false, installed: !!cli, cli,
        dirs,
        config: configOf(settings),
        install: installInfoOf(settings, dirs),
      };
    }
    const safe = (p) => p.catch(() => null);
    const [identity, info, startup, cover, svc, srv, launch] = await Promise.all([
      safe(apiJson(endpoint, 'GET', '/api/identity', { timeoutMs: 1500 })),
      safe(apiJson(endpoint, 'GET', '/api/info', { timeoutMs: 3000 })),
      safe(apiJson(endpoint, 'GET', '/api/startup', { timeoutMs: 3000 })),
      safe(apiJson(endpoint, 'GET', '/api/cover', { timeoutMs: 1500 })),
      safe(apiJson(endpoint, 'GET', '/api/service/config', { timeoutMs: 1500 })),
      safe(apiJson(endpoint, 'GET', '/api/settings', { timeoutMs: 1500 })),
      safe(apiJson(endpoint, 'GET', '/api/launch', { timeoutMs: 3000 })),
    ]);
    if (!identity || identity.service !== SERVICE) {
      cachedEndpoint = '';
      cachedAt = 0;
      const dirs = resolveDirs(settings, null, null, deps);
      return {
        ok: true, found: false, installed: !!cli, cli,
        dirs,
        config: configOf(settings),
        install: installInfoOf(settings, dirs),
      };
    }
    const infoObj = info && typeof info === 'object' ? info : {};
    const startupObj = startup && typeof startup === 'object' ? startup : {};
    const coverObj = cover && typeof cover === 'object' ? cover : {};
    const launchObj = launch && typeof launch === 'object' ? launch : {};
    const gpu = launchObj.hardware && Array.isArray(launchObj.hardware.gpus) && launchObj.hardware.gpus[0]
      ? launchObj.hardware.gpus[0] : null;
    const dirs = resolveDirs(settings, svc, srv, deps);
    return {
      ok: true,
      found: true,
      endpoint,
      version: String(identity.version || ''),
      readiness: String(infoObj.readiness || (info ? 'ready' : 'unknown')),
      busy: !!infoObj.busy,
      current: infoObj.current || null,
      running: Array.isArray(infoObj.running) ? infoObj.running.filter((x) => typeof x === 'string') : [],
      queued: Array.isArray(infoObj.queued) ? infoObj.queued.filter((x) => typeof x === 'string') : [],
      lmBackend: String(infoObj.lm_backend || ''),
      flashPrecision: String(infoObj.flash_precision || ''),
      audioBackend: String(infoObj.audio_backend || ''),
      audioDevice: String(infoObj.audio_device || ''),
      warmupSeconds: Number(infoObj.warmup_seconds) || 0,
      hardware: {
        gpuName: gpu ? String(gpu.name || '') : '',
        gpuBytes: gpu ? Number(gpu.total_bytes) || 0 : 0,
        precision: String((launchObj.applied && launchObj.applied.precision) || (launchObj.recommended && launchObj.recommended.precision) || infoObj.flash_precision || ''),
        tier: String((launchObj.recommended && launchObj.recommended.tier) || ''),
        staged: !!(launchObj.applied && launchObj.applied.staged),
      },
      startup: {
        readiness: String(startupObj.readiness || ''),
        seconds: Number(startupObj.seconds) || 0,
        models: Array.isArray(startupObj.models) ? startupObj.models.filter((m) => m && typeof m === 'object').map((m) => ({
          name: String(m.name || ''),
          status: String(m.status || ''),
          seconds: Number(m.seconds) || 0,
          error: m.error ? String(m.error).slice(0, 300) : '',
        })) : [],
      },
      cover: {
        ready: String(coverObj.ready || '') === 'ready' || coverObj.ready === true,
        device: String(coverObj.device || ''),
      },
      installed: !!cli,
      cli,
      dirs,
      config: configOf(settings),
      install: installInfoOf(settings, dirs),
    };
  }

  function wrap(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
      try {
        return await fn(event, ...args);
      } catch (e) {
        return {
          ok: false,
          code: (e && e.code) || 'ACE_ERROR',
          error: String((e && e.message) || e || 'ACE error'),
          ...(e && e.status ? { status: e.status } : {}),
        };
      }
    });
  }

  // ---------- 任务中心登记 ----------
  // 作曲是长任务：在主进程登记到任务中心，离开作曲页也能看到进度 / 取消 / 完成，
  // 完成后可从任务中心一键回到作曲页打开成曲。ACE 服务独立进程，不占推理排队。
  const monitorMs = Math.max(100, Number(deps.monitorIntervalMs) || 1000);
  const monitors = new Map();
  let spawnedByApp = false;
  let disposed = false;

  function stageKeyOf(stage) {
    return ['plan', 'abc', 'music', 'dit', 'decoder'].includes(stage) ? stage : '';
  }
  function monitorText(key) {
    switch (key) {
      case 'plan': return '规划曲式与配器';
      case 'abc': return '编写乐谱';
      case 'music': return '生成音乐';
      case 'dit': return '渲染音频窗口';
      case 'decoder': return '解码音频';
      default: return '';
    }
  }
  function applyMonitorEvent(ev, mon) {
    if (!ev || typeof ev !== 'object') return;
    const seq = Number(ev.seq);
    if (Number.isFinite(seq)) mon.seq = Math.max(mon.seq, seq);
    switch (ev.event) {
      case 'lm_progress':
        if (ev.stage) mon.stageKey = stageKeyOf(String(ev.stage));
        break;
      case 'stage_end':
        if (!mon.stageKey && ev.stage) mon.stageKey = stageKeyOf(String(ev.stage));
        break;
      case 'dit':
      case 'decoder':
        mon.stageKey = ev.event;
        break;
      case 'audio': {
        const end = Number(ev.end);
        if (Number.isFinite(end) && end > mon.audioEnd) mon.audioEnd = end;
        const rate = Number(ev.sample_rate);
        if (Number.isFinite(rate) && rate > 0) mon.sampleRate = rate;
        break;
      }
      case 'metadata':
        if (ev.metadata && Number(ev.metadata.duration) > 0) mon.target = Number(ev.metadata.duration);
        break;
      case 'error':
        mon.error = String(ev.message || 'error');
        break;
      default:
        break;
    }
  }
  function monitorPercent(mon, status) {
    if (status === 'complete') return 1;
    if (mon.audioEnd > 0 && mon.target > 0) {
      const seconds = mon.audioEnd / (mon.sampleRate || 48000);
      return Math.max(0.01, Math.min(0.96, seconds / mon.target));
    }
    switch (mon.stageKey) {
      case 'plan': return 0.06;
      case 'abc': return 0.14;
      case 'music': return 0.28;
      case 'dit':
      case 'decoder': return 0.55;
      default: return 0.02;
    }
  }
  function dropMonitor(sid) {
    const mon = monitors.get(sid);
    if (!mon) return null;
    mon.stopped = true;
    if (mon.timer) { clearTimeout(mon.timer); mon.timer = null; }
    monitors.delete(sid);
    return mon;
  }
  async function stopAceSession(sid) {
    try {
      const endpoint = await requireEndpoint(read());
      await apiJson(endpoint, 'POST', '/api/sessions/' + sid + '/stop', { json: {}, timeoutMs: 10000 });
    } catch (e) { /* 取消请求失败由监视器读到 stopped 兜底 */ }
  }
  function monitorStatus(mon) {
    try {
      const snap = mon.handle && typeof mon.handle.snapshot === 'function' ? mon.handle.snapshot() : null;
      return snap && snap.status ? String(snap.status) : 'running';
    } catch (e) { return 'running'; }
  }
  function ensureMonitor(sid, title, target) {
    if (!center || disposed || !sid || monitors.has(sid)) return;
    const cleanTitle = String(title || '未命名').replace(/\s+/g, ' ').trim().slice(0, 80) || '未命名';
    let handle;
    try {
      handle = center.register({
        kind: 'ace',
        title: 'ACE 作曲：' + cleanTitle,
        cancelable: true,
        onCancel: () => { void stopAceSession(sid); },
      });
    } catch (e) { return; }
    if (!handle) return;
    const mon = {
      sid, handle, title: cleanTitle, timer: null, stopped: false, fails: 0, seq: 0,
      stageKey: '', audioEnd: 0, sampleRate: 48000, target: Number(target) > 0 ? Number(target) : 0,
      error: '', lastPct: -1, lastStage: '',
    };
    monitors.set(sid, mon);
    mon.timer = setTimeout(() => { void pollMonitor(sid, mon); }, Math.min(monitorMs, 400));
    if (mon.timer.unref) mon.timer.unref();
  }
  async function pollMonitor(sid, mon) {
    if (mon.stopped || disposed || monitors.get(sid) !== mon) return;
    mon.timer = null;
    if (monitorStatus(mon) !== 'running') { dropMonitor(sid); return; }
    let data = null;
    try {
      const endpoint = await requireEndpoint(read());
      data = await apiJson(endpoint, 'GET', '/api/sessions/' + sid + '/events?since=' + mon.seq, { timeoutMs: 12000 });
    } catch (e) {
      mon.fails += 1;
      const offline = !!(e && e.code === 'ACE_OFFLINE');
      if (mon.fails >= 20 || offline) {
        dropMonitor(sid);
        try { mon.handle.fail(new Error(offline ? 'ACE 服务已停止' : String((e && e.message) || 'ACE 服务连接失败'))); } catch (err) { /* 任务已结束 */ }
        return;
      }
      if (mon.stopped || monitors.get(sid) !== mon) return;
      mon.timer = setTimeout(() => { void pollMonitor(sid, mon); }, Math.min(monitorMs * 2, 4000));
      if (mon.timer.unref) mon.timer.unref();
      return;
    }
    mon.fails = 0;
    const list = Array.isArray(data && data.events) ? data.events : [];
    for (const ev of list.slice(0, 256)) applyMonitorEvent(ev, mon);
    const status = String((data && data.status) || '');
    if (status === 'complete') {
      dropMonitor(sid);
      try { mon.handle.done({ sessionId: sid, title: mon.title }); } catch (e) { /* 任务已结束 */ }
      return;
    }
    if (status === 'failed') {
      dropMonitor(sid);
      try { mon.handle.fail(new Error(mon.error || 'ACE 生成失败')); } catch (e) { /* 任务已结束 */ }
      return;
    }
    if (status === 'stopped' || status === 'canceled') {
      dropMonitor(sid);
      if (center && typeof center.markCanceled === 'function') {
        try { center.markCanceled(mon.handle.id); } catch (e) { /* 任务已结束 */ }
      }
      return;
    }
    const pct = monitorPercent(mon, status);
    let text = '';
    if (status === 'paused' || status === 'pausing') text = '已暂停';
    else if (status === 'queued' || status === 'created') text = '等待空闲模型';
    else text = monitorText(mon.stageKey);
    let logText = '';
    if (text && text !== mon.lastStage) { logText = text; mon.lastStage = text; }
    if (Math.abs(pct - mon.lastPct) >= 0.01 || logText) {
      mon.lastPct = pct;
      try { mon.handle.progress(pct, logText || undefined); } catch (e) { /* 任务已结束 */ }
    }
    if (!mon.stopped && monitors.get(sid) === mon) {
      mon.timer = setTimeout(() => { void pollMonitor(sid, mon); }, monitorMs);
      if (mon.timer.unref) mon.timer.unref();
    }
  }
  function cancelMonitors(reason) {
    for (const sid of [...monitors.keys()]) {
      const mon = dropMonitor(sid);
      if (!mon) continue;
      if (center && typeof center.markCanceled === 'function') {
        try { center.markCanceled(mon.handle.id); } catch (e) { /* 任务已结束 */ }
      } else if (reason) {
        try { mon.handle.fail(new Error(reason)); } catch (e) { /* 任务已结束 */ }
      }
    }
  }
  function registerCreatedSessions(session, fallbackTitle, duration) {
    if (!center || !session || typeof session !== 'object') return;
    const title = (session.song && session.song.title) || session.title
      || (session.options && session.options.caption) || fallbackTitle || '未命名';
    const ids = new Set();
    if (validId(session.id)) ids.add(String(session.id));
    if (Array.isArray(session.batch)) for (const item of session.batch) { if (validId(item)) ids.add(String(item)); }
    for (const id of ids) ensureMonitor(id, title, duration);
  }
  async function dispose() {
    if (disposed) return;
    disposed = true;
    if (installRun) {
      abortInstall();
      try { if (installRun.task) installRun.task.fail(new Error('应用正在退出')); } catch (e) { /* 任务已结束 */ }
      installRun = null;
      installSnapshot.running = false;
    }
    for (const sid of [...monitors.keys()]) {
      const mon = dropMonitor(sid);
      if (mon) {
        try { mon.handle.fail(new Error('应用正在退出')); } catch (e) { /* 任务已结束 */ }
      }
    }
    const stop = spawnedByApp;
    spawnedByApp = false;
    if (!stop) return;
    try {
      const endpoint = cachedEndpoint || await discoverEndpoint(read());
      if (endpoint) await apiJson(endpoint, 'POST', '/api/shutdown', { json: {}, timeoutMs: 1500 });
    } catch (e) { /* 退出清理不阻塞 */ }
  }

  wrap('ace:status', () => buildStatus());

  wrap('ace:install', async (_e, raw) => runInstall(raw));

  wrap('ace:install-cancel', async () => {
    if (!installRun) return { ok: true, idle: true };
    if (center && installRun.task && typeof center.cancel === 'function') {
      const r = center.cancel(installRun.task.id);
      if (r && r.ok) return { ok: true, stopping: true };
    }
    abortInstall();
    return { ok: true, stopping: true };
  });

  wrap('ace:config', async (_e, patch) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return { ok: false, code: 'ACE_BAD_INPUT', error: 'invalid config' };
    const cur = read();
    const next = { ...cur };
    for (const [key, setting] of [['cli', 'ace.cli'], ['models', 'ace.models'], ['out', 'ace.out'], ['endpoint', 'ace.endpoint'], ['abc2midi', 'ace.abc2midi'], ['abc2xml', 'ace.abc2xml']]) {
      if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
      const value = textIn(patch[key] == null ? '' : String(patch[key]), 500);
      if (value == null || /[\r\n\0]/.test(value)) return { ok: false, code: 'ACE_BAD_INPUT', error: 'invalid config value' };
      next[setting] = value.trim();
    }
    writeSettings(next);
    cachedEndpoint = '';
    cachedAt = 0;
    return buildStatus();
  });

  wrap('ace:start', async () => {
    const settings = read();
    const cs = await buildStatus();
    if (cs.found) return { ok: true, already: true, status: cs };
    if (starting) return { ok: true, starting: true, status: cs };
    const cli = resolveCliHere(settings);
    if (!cli) return { ok: false, code: 'ACE_NOT_INSTALLED', error: 'acemusic CLI not found' };
    const dirs = resolveDirs(settings, null, null, deps);
    if (!dirs.models || !fs.existsSync(dirs.models)) return { ok: false, code: 'ACE_NOT_CONFIGURED', error: 'models folder not found' };
    try { fs.mkdirSync(dirs.out, { recursive: true }); } catch (e) { return { ok: false, code: 'ACE_BAD_DIR', error: String(e.message || e) }; }
    starting = true;
    try {
      const env = { ...process.env };
      const runtimeDir = String(settings['ace.runtimeDir'] || '').trim();
      if (runtimeDir) env.ACEMUSIC_RUNTIME_DIR = runtimeDir;
      const child = spawn(cli, ['service', 'start', '--models', dirs.models, '--out', dirs.out,
        ...(Flash.precisions.includes(settings['ace.precision']) ? ['--precision',settings['ace.precision']] : [])], {
        detached: true, stdio: 'ignore', windowsHide: true, env,
      });
      spawnedByApp = true;
      child.on('error', () => { starting = false; spawnedByApp = false; });
      child.unref();
    } catch (e) {
      starting = false;
      return { ok: false, code: 'ACE_START_FAILED', error: String(e.message || e) };
    }
    setTimeout(() => { starting = false; }, 8000);
    return { ok: true, started: true, cli, dirs };
  });

  wrap('ace:stop', async () => {
    const settings = read();
    const endpoint = await discoverEndpoint(settings);
    if (!endpoint) {
      spawnedByApp = false;
      cancelMonitors();
      return { ok: true, already: true };
    }
    try { await apiJson(endpoint, 'POST', '/api/shutdown', { json: {}, timeoutMs: 15000 }); }
    catch (e) { if (e.status !== 202 && e.code !== 'ACE_OFFLINE') throw e; }
    cachedEndpoint = '';
    cachedAt = 0;
    spawnedByApp = false;
    cancelMonitors();
    return { ok: true, stopping: true };
  });

  wrap('ace:create', async (_e, raw) => {
    const payload = sanitizeCreate(raw);
    if (!payload.ok) return { ok: false, code: 'ACE_BAD_INPUT', error: payload.error };
    const endpoint = await requireEndpoint(read());
    const session = await apiJson(endpoint, 'POST', '/api/sessions', { json: payload.body, timeoutMs: 30000 });
    registerCreatedSessions(session, payload.body.caption, payload.body.duration || 0);
    return { ok: true, session };
  });

  wrap('ace:session', async (_e, id) => {
    const sid = validId(id);
    if (!sid) return { ok: false, code: 'ACE_BAD_ID', error: 'invalid session id' };
    const endpoint = await requireEndpoint(read());
    const session = await apiJson(endpoint, 'GET', '/api/sessions/' + sid);
    return { ok: true, session };
  });

  wrap('ace:sessions', async (_e, query) => {
    const q = query && typeof query === 'object' ? query : {};
    const offset = intIn(q.offset == null ? 0 : q.offset, 0, 1000000) || 0;
    const sort = SORT_VALUES.has(String(q.sort || '')) ? String(q.sort) : 'newest';
    const search = textIn(q.q == null ? '' : String(q.q), 120);
    if (search == null) return { ok: false, code: 'ACE_BAD_INPUT', error: 'query too long' };
    const endpoint = await requireEndpoint(read());
    const params = new URLSearchParams();
    if (search.trim()) params.set('q', search.trim());
    params.set('sort', sort);
    params.set('offset', String(offset));
    const data = await apiJson(endpoint, 'GET', '/api/sessions?' + params.toString(), { timeoutMs: 20000 });
    const sessions = Array.isArray(data && data.sessions) ? data.sessions.filter((s) => s && typeof s === 'object' && validId(s.id)) : [];
    return { ok: true, sessions, more: !!(data && data.more) };
  });

  wrap('ace:events', async (_e, id, since) => {
    const sid = validId(id);
    if (!sid) return { ok: false, code: 'ACE_BAD_ID', error: 'invalid session id' };
    const seq = intIn(since == null ? 0 : since, 0, 1e12) || 0;
    const endpoint = await requireEndpoint(read());
    const data = await apiJson(endpoint, 'GET', '/api/sessions/' + sid + '/events?since=' + seq, { timeoutMs: 15000 });
    return {
      ok: true,
      events: Array.isArray(data && data.events) ? data.events.filter((ev) => ev && typeof ev === 'object').slice(0, 256) : [],
      status: String((data && data.status) || ''),
    };
  });

  wrap('ace:control', async (_e, id, action) => {
    const sid = validId(id);
    if (!sid) return { ok: false, code: 'ACE_BAD_ID', error: 'invalid session id' };
    if (!['pause', 'resume', 'stop'].includes(action)) return { ok: false, code: 'ACE_BAD_INPUT', error: 'invalid action' };
    const endpoint = await requireEndpoint(read());
    const session = await apiJson(endpoint, 'POST', '/api/sessions/' + sid + '/' + action, { json: {}, timeoutMs: 15000 });
    return { ok: true, session };
  });

  wrap('ace:retake', async (_e, id, raw) => {
    const sid = validId(id);
    if (!sid) return { ok: false, code: 'ACE_BAD_ID', error: 'invalid session id' };
    const payload = sanitizeRetake(raw);
    if (!payload.ok) return { ok: false, code: 'ACE_BAD_INPUT', error: payload.error };
    const endpoint = await requireEndpoint(read());
    const session = await apiJson(endpoint, 'POST', '/api/sessions/' + sid + '/retake', { json: payload.body, timeoutMs: 30000 });
    const nextId = session && validId(session.id);
    if (nextId) ensureMonitor(String(nextId), '重录片段', 0);
    return { ok: true, session };
  });

  wrap('ace:update', async (_e, id, raw) => {
    const sid = validId(id);
    if (!sid) return { ok: false, code: 'ACE_BAD_ID', error: 'invalid session id' };
    const payload = sanitizeSongPatch(raw);
    if (!payload.ok) return { ok: false, code: 'ACE_BAD_INPUT', error: payload.error };
    const endpoint = await requireEndpoint(read());
    const song = await apiJson(endpoint, 'POST', '/api/sessions/' + sid + '/song', { json: payload.body, timeoutMs: 15000 });
    return { ok: true, song };
  });

  wrap('ace:delete', async (_e, id) => {
    const sid = validId(id);
    if (!sid) return { ok: false, code: 'ACE_BAD_ID', error: 'invalid session id' };
    const endpoint = await requireEndpoint(read());
    await apiJson(endpoint, 'POST', '/api/library', { json: { action: 'delete_song', id: sid }, timeoutMs: 30000 });
    coverCache.delete(sid);
    dropMonitor(sid);
    return { ok: true };
  });

  wrap('ace:score', async (_e, id) => {
    const sid = validId(id);
    if (!sid) return { ok: false, code: 'ACE_BAD_ID', error: 'invalid session id' };
    const endpoint = await requireEndpoint(read());
    const data = await apiJson(endpoint, 'POST', '/api/sessions/' + sid + '/score', { json: {}, timeoutMs: 600000 });
    return { ok: true, abc: String((data && data.abc) || ''), source: String((data && data.source) || ''), seconds: Number((data && data.seconds) || 0) };
  });

  wrap('ace:examples', async () => {
    const endpoint = await requireEndpoint(read());
    const examples = await getExamples(endpoint);
    return { ok: true, examples };
  });

  wrap('ace:prompts', async (_e, op, payload) => {
    const endpoint = await requireEndpoint(read());
    const body = payload && typeof payload === 'object' ? payload : {};
    if (op === 'list') {
      const data = await apiJson(endpoint, 'GET', '/api/prompts');
      return { ok: true, prompts: Array.isArray(data && data.prompts) ? data.prompts : [] };
    }
    if (op === 'save') {
      const name = textIn(body.name == null ? '' : String(body.name), 80);
      const caption = textIn(body.caption == null ? '' : String(body.caption), 2000);
      const lyrics = textIn(body.lyrics == null ? '' : String(body.lyrics), 16000);
      const language = textIn(body.language == null ? '' : String(body.language), 32);
      const style = textIn(body.style == null ? '' : String(body.style), 64);
      if (name == null || caption == null || lyrics == null || language == null || style == null) return { ok: false, code: 'ACE_BAD_INPUT', error: 'prompt too long' };
      if (!caption.trim()) return { ok: false, code: 'ACE_BAD_INPUT', error: 'caption is required' };
      const prompt = await apiJson(endpoint, 'POST', '/api/prompts', { json: { action: 'save', name: name.trim(), caption: caption.trim(), lyrics, language, style }, timeoutMs: 15000 });
      return { ok: true, prompt };
    }
    if (op === 'delete') {
      const id = textIn(body.id == null ? '' : String(body.id), 64);
      if (!id) return { ok: false, code: 'ACE_BAD_INPUT', error: 'prompt id required' };
      await apiJson(endpoint, 'POST', '/api/prompts', { json: { action: 'delete', id }, timeoutMs: 15000 });
      return { ok: true };
    }
    return { ok: false, code: 'ACE_BAD_INPUT', error: 'unknown prompt action' };
  });

  wrap('ace:cover', async (_e, id) => {
    const sid = validId(id);
    if (!sid) return { ok: false, code: 'ACE_BAD_ID', error: 'invalid session id' };
    if (coverCache.has(sid)) return { ok: true, data: coverCache.get(sid) };
    const endpoint = await requireEndpoint(read());
    try {
      const buf = await apiBinary(endpoint, '/api/sessions/' + sid + '/cover', { timeoutMs: 15000, maxBytes: MAX_IMAGE });
      const mime = detectImageMime(buf);
      const data = mime ? 'data:' + mime + ';base64,' + buf.toString('base64') : '';
      if (coverCache.size > 240) coverCache.clear();
      coverCache.set(sid, data);
      return { ok: true, data };
    } catch (e) {
      if (e.status === 404 || e.status === 400) return { ok: true, data: '' };
      throw e;
    }
  });

  wrap('ace:pcm', async (_e, id, start, end) => {
    const sid = validId(id);
    if (!sid) return { ok: false, code: 'ACE_BAD_ID', error: 'invalid session id' };
    const s = intIn(start, 0, 1e12);
    const e = intIn(end, 0, 1e12);
    if (s == null || e == null || e <= s || e - s > PCM_FRAMES_MAX) return { ok: false, code: 'ACE_BAD_RANGE', error: 'invalid pcm range' };
    const endpoint = await requireEndpoint(read());
    const buf = await apiBinary(endpoint, '/api/sessions/' + sid + '/pcm?start=' + s + '&end=' + e, {
      timeoutMs: 30000, maxBytes: (e - s) * 8,
    });
    return { ok: true, data: buf };
  });

  function audioFileBase(title) {
    let clean = String(title || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 60);
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(clean)) clean = '_' + clean;
    return clean || 'ace-song';
  }

  /* ---------- 成曲导出：HTTP 优先，服务/引擎不可用时直读落盘兜底 ----------
   * ACE 的 /flac|/mp3|/wav 由引擎进程实时转码：生成结束后引擎退出（空闲回收），
   * 导出就会 502。但会话的 PCM 本来就落在 <out>/versions/<sid>/audio.f32，
   * 直接读出来补 RIFF 头成 WAV，压缩格式再用应用内 ffmpeg 转码 —— 导出不再依赖引擎存活。 */
  function wavFromPcm(raw, sampleRate) {
    const rate = Number(sampleRate) > 0 ? Math.round(Number(sampleRate)) : 48000;
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + raw.length, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(3, 20); // IEEE float
    header.writeUInt16LE(2, 22); // 立体声
    header.writeUInt32LE(rate, 24);
    header.writeUInt32LE(rate * 8, 28);
    header.writeUInt16LE(8, 32);
    header.writeUInt16LE(32, 34);
    header.write('data', 36);
    header.writeUInt32LE(raw.length, 38);
    return Buffer.concat([header, raw]);
  }

  async function readDiskSamples(dir) {
    try {
      const text = await fsp.readFile(path.join(dir, 'events.jsonl'), 'utf8');
      let samples = 0;
      for (const line of text.split('\n')) {
        if (!line || line.length > 2 * 1024 * 1024) continue;
        try {
          const ev = JSON.parse(line);
          const n = Number(ev && ev.samples);
          if (Number.isFinite(n) && n > samples) samples = n;
        } catch (e) { /* 跳过坏行 */ }
      }
      return samples;
    } catch (e) { return 0; }
  }

  async function exportFromDisk(sid, fmt, titleHint) {
    let dirs;
    try { dirs = resolveDirs(read(), null, null, deps); } catch (e) { return null; }
    const dir = path.join(String(dirs.out || ''), 'versions', sid);
    if (!path.isAbsolute(dir)) return null;
    let raw;
    try { raw = await fsp.readFile(path.join(dir, 'audio.f32')); } catch (e) { return null; }
    if (!raw || raw.length < 8) return null;
    const totalFrames = Math.floor(raw.length / 8);
    const wanted = (await readDiskSamples(dir)) || totalFrames;
    const frames = Math.max(1, Math.min(wanted, totalFrames));
    let title = titleHint || '';
    if (!title) {
      try {
        const song = JSON.parse(await fsp.readFile(path.join(dir, 'song.json'), 'utf8'));
        if (song && typeof song.title === 'string') title = song.title;
      } catch (e) { /* 没有标题就用通用名 */ }
    }
    const wav = wavFromPcm(raw.subarray(0, frames * 8));
    if (fmt === 'wav') return { bytes: wav, ext: 'wav', title };
    try {
      // encodeAudio 可注入（纯 node 测试环境没有 Electron，真实实现走应用内 ffmpeg）
      const encode = typeof deps.encodeAudio === 'function' ? deps.encodeAudio : encodeAudio;
      const enc = await encode({
        format: fmt,
        bytes: wav,
        runEngineInline: typeof deps.runEngineInline === 'function' ? deps.runEngineInline : null,
      });
      if (enc && enc.ok && enc.bytes && enc.bytes.length) return { bytes: enc.bytes, ext: fmt, title };
    } catch (e) { /* 引擎不可用：落 WAV 兜底（曲库与下载都接受 WAV） */ }
    return { bytes: wav, ext: 'wav', title };
  }

  async function exportAudioBytes(id, format, titleHint) {
    const sid = validId(id);
    if (!sid) throw aceError('ACE_BAD_ID', 'invalid session id');
    const fmt = AUDIO_FORMATS.has(format) ? format : 'flac';
    try {
      const endpoint = await requireEndpoint(read());
      const buf = await apiBinary(endpoint, '/api/sessions/' + sid + '/' + fmt, { timeoutMs: 600000, maxBytes: MAX_AUDIO });
      return { bytes: buf, ext: fmt, title: titleHint || '' };
    } catch (e) {
      const fallback = await exportFromDisk(sid, fmt, titleHint);
      if (!fallback) throw e;
      return fallback;
    }
  }

  async function exportAudioFile(id, format, title) {
    const sid = validId(id);
    if (!sid) throw aceError('ACE_BAD_ID', 'invalid session id');
    const out = await exportAudioBytes(sid, format, title);
    const dir = path.join(deps.Paths.dataRoot(), 'ace-music', sid);
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, audioFileBase(out.title) + '.' + out.ext);
    const tmp = file + '.tmp-' + process.pid;
    await fsp.writeFile(tmp, out.bytes);
    await fsp.rename(tmp, file);
    return { path: file, bytes: out.bytes.length, format: out.ext };
  }

  wrap('ace:export-audio', async (_e, id, format) => {
    const out = await exportAudioFile(id, format || 'flac');
    return { ok: true, path: out.path, bytes: out.bytes };
  });

  wrap('ace:save-audio', async (event, id, title, format) => {
    const sid = validId(id);
    if (!sid) return { ok: false, code: 'ACE_BAD_ID', error: 'invalid session id' };
    const fmt = AUDIO_FORMATS.has(format) ? format : 'flac';
    const out = await exportAudioBytes(sid, fmt, title);
    const win = BrowserWindow && BrowserWindow.fromWebContents ? BrowserWindow.fromWebContents(event.sender) : null;
    const base = safeFileBase(title || (out.title || ''), sid) + '.' + out.ext;
    const picked = await dialog.showSaveDialog(win, {
      defaultPath: base,
      filters: [{ name: out.ext.toUpperCase(), extensions: [out.ext] }],
    });
    if (!picked || picked.canceled || !picked.filePath) return { ok: true, cancelled: true };
    await fsp.writeFile(picked.filePath, out.bytes);
    return { ok: true, path: picked.filePath, bytes: out.bytes.length, format: out.ext };
  });

  wrap('ace:import-audio', async (_e, id) => {
    const sid = validId(id);
    if (!sid) return { ok: false, code: 'ACE_BAD_ID', error: 'invalid session id' };
    // 用作品标题命名落盘文件：音频曲库以文件名作为默认标题，<sid>.flac 会变成一串哈希。
    let title = '';
    try {
      const endpoint = await requireEndpoint(read());
      const data = await apiJson(endpoint, 'GET', '/api/sessions/' + sid, { timeoutMs: 12000 });
      const session = data && data.session && typeof data.session === 'object' ? data.session : data;
      if (session && typeof session === 'object') {
        title = (session.song && session.song.title) || session.title || (session.options && session.options.caption) || '';
      }
    } catch (e) { /* 取不到标题时回退到通用文件名 */ }
    const out = await exportAudioFile(sid, 'flac', title);
    const lib = typeof getAudioLibrary === 'function' ? getAudioLibrary() : null;
    if (!lib || typeof lib.addPaths !== 'function') return { ok: false, code: 'ACE_AUDIO_LIB', error: 'audio library unavailable' };
    const result = await lib.addPaths([out.path]);
    // importAudio 的返回值是 {count,duplicates,failures,errors,...}（rows 只走 emit 批量事件），
    // 成功 = count 1 或 duplicates ≥1（同指纹已在曲库）。
    const okImport = !!result && (Number(result.count) === 1 || Number(result.duplicates) >= 1);
    if (!okImport) {
      return { ok: false, code: 'ACE_IMPORT_FAILED', error: (result && Array.isArray(result.errors) && result.errors[0] && result.errors[0].error) || 'import failed' };
    }
    const rows = result && Array.isArray(result.rows) ? result.rows : [];
    return { ok: true, path: out.path, audioId: (rows[0] && rows[0].id) || '', duplicate: Number(result.duplicates) >= 1 && Number(result.count) !== 1, row: rows[0] || null };
  });

  wrap('ace:export-score', async (_e, id, format) => {
    const sid = validId(id);
    if (!sid) return { ok: false, code: 'ACE_BAD_ID', error: 'invalid session id' };
    const fmt = SCORE_FORMATS.has(format) ? format : 'midi';
    const endpoint = await requireEndpoint(read());
    if (fmt === 'abc') {
      const data = await apiJson(endpoint, 'POST', '/api/sessions/' + sid + '/score', { json: {}, timeoutMs: 600000 });
      return { ok: true, format: 'abc', text: String((data && data.abc) || ''), source: String((data && data.source) || '') };
    }
    const cli = resolveCliHere(read());
    if (!cli) return { ok: false, code: 'ACE_NOT_INSTALLED', error: 'acemusic CLI not found' };
    // MIDI/MusicXML 导出依赖用户自装的 abc2midi / abc2xml（官方约定）；设置里给了路径就透传。
    const s = read();
    const env = {};
    if (s['ace.abc2midi']) env.ACEMUSIC_ABC2MIDI = s['ace.abc2midi'];
    if (s['ace.abc2xml']) env.ACEMUSIC_ABC2XML = s['ace.abc2xml'];
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ace-score-'));
    const tempFile = path.join(tempDir, 'score.' + (fmt === 'midi' ? 'mid' : 'musicxml'));
    try {
      const run = await runCli(cli, ['score', sid, '--format', fmt, '-o', tempFile, '--quiet'], 180000, env);
      if (run.code !== 0 || !fs.existsSync(tempFile)) {
        const detail = String(run.stderr || run.stdout || '').trim().split(/\r?\n/).slice(-1)[0] || ('exit ' + run.code);
        return { ok: false, code: run.timedOut ? 'ACE_TIMEOUT' : 'ACE_SCORE_FAILED', error: detail.slice(0, 300) };
      }
      const buf = await fsp.readFile(tempFile);
      return { ok: true, format: fmt, data: buf, bytes: buf.length };
    } finally {
      try { await fsp.rm(tempDir, { recursive: true, force: true }); } catch (e) { /* 临时目录清理失败不影响结果 */ }
    }
  });

  async function uploadAudioFile(file) {
    const stat = await fsp.stat(file);
    if (!stat.isFile() || stat.size <= 0) return { ok: false, code: 'ACE_BAD_INPUT', error: 'audio file missing' };
    if (stat.size > MAX_UPLOAD) return { ok: false, code: 'ACE_TOO_LARGE', error: 'audio file exceeds 300 MB' };
    const endpoint = await requireEndpoint(read());
    const buf = await fsp.readFile(file);
    const name = encodeURIComponent(path.basename(file));
    const res = await rawRequest(endpoint, 'POST', '/api/library/upload', {
      body: buf,
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': name,
        'X-Workspace': encodeURIComponent('default'),
      },
      timeoutMs: 300000,
      maxBytes: MAX_JSON,
    });
    let data = null;
    try { data = res.body.length ? JSON.parse(res.body.toString('utf8')) : null; } catch (e) { data = null; }
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, code: 'ACE_HTTP', status: res.status, error: String((data && data.error) || ('HTTP ' + res.status)) };
    }
    const session = data && (data.session || data.song || data);
    return { ok: true, session, id: session && validId(session.id) ? session.id : '' };
  }

  wrap('ace:upload-audio', async (_e, audioId) => {
    const lib = typeof getAudioLibrary === 'function' ? getAudioLibrary() : null;
    if (!lib || typeof lib.source !== 'function') return { ok: false, code: 'ACE_AUDIO_LIB', error: 'audio library unavailable' };
    const aid = String(audioId == null ? '' : audioId);
    if (!aid || aid.length > 200) return { ok: false, code: 'ACE_BAD_INPUT', error: 'invalid audio id' };
    const row = await lib.source(aid);
    const file = row && row.path;
    if (!file) return { ok: false, code: 'ACE_BAD_INPUT', error: 'audio file missing' };
    return uploadAudioFile(file);
  });

  wrap('ace:upload-file', async (event) => {
    const win = BrowserWindow && typeof BrowserWindow.fromWebContents === 'function' ? BrowserWindow.fromWebContents(event.sender) : null;
    if (!dialog || typeof dialog.showOpenDialog !== 'function') return { ok: false, code: 'ACE_DIALOG', error: '无法打开选择框' };
    let picked;
    try {
      picked = await dialog.showOpenDialog(win, {
        title: '选择要上传到 ACE 作品库的音频',
        properties: ['openFile'],
        filters: [{ name: '音频', extensions: ['flac', 'mp3', 'wav', 'm4a', 'ogg', 'aac'] }],
      });
    } catch (e) { return { ok: false, code: 'ACE_DIALOG', error: String((e && e.message) || e) }; }
    if (!picked || picked.canceled || !picked.filePaths || !picked.filePaths[0]) return { ok: true, cancelled: true };
    return uploadAudioFile(picked.filePaths[0]);
  });

  return { dispose };
}

module.exports = {
  registerAceMusicIpc,
  normalizeEndpoint,
  sanitizeCreate,
  sanitizeSongPatch,
  sanitizeRetake,
  validId,
  safeFileBase,
  detectImageMime,
  _internals: { discoverEndpoint, probeIdentity, rawRequest, apiJson, resolveCli, resolveDirs, getExamples },
};
