// ============================================================
// ACE Music V1 Flash 应用内安装器（主进程）
// ============================================================
// 安装 = 三步（已存在/已就绪的步骤自动跳过）：
//   1. cli      —— 从官方 Release 下载 acemusic 命令行压缩包，校验同目录 .sha256，
//                  只提取 acemusic(.exe) 到应用数据目录 ace-music/bin。
//   2. runtime  —— 运行 `acemusic setup` 准备 uv 管理的 Python 环境
//                  （通过 ACEMUSIC_RUNTIME_DIR 指定应用数据目录内的 runtime）。
//   3. models   —— 运行 `acemusic download --models <dir>` 下载本机 GPU 对应的模型
//                  （解析 stderr 进度行 12.3% 1.23 / 4.50 GiB 12.3 MiB/s）。
// 下载走 FastDL（规范见 docs/DOWNLOADS.md），命令行与解压后的二进制校验 sha256；
// 步骤可取消，模型与运行时目录保留断点，重试即续装。
// 纯判断函数与编排分离，便于不启动 Electron 的单元测试。
'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

// 固定拉取 0.4.4：不跟随上游 `releases/latest`，避免上游发新版本后行为漂移或资产改名导致安装失败。
// 需要升级时改这里（或临时用环境变量 FUFUMIDI_ACE_CLI_VERSION 覆盖，仅接受 x.y.z 形式的版本号）。
const ACE_CLI_VERSION_PIN = '0.4.4';
function aceCliVersion(env = process.env) {
  const raw = String((env && env.FUFUMIDI_ACE_CLI_VERSION) || '').trim();
  return /^v?\d+\.\d+\.\d+$/.test(raw) ? raw.replace(/^v/, '') : ACE_CLI_VERSION_PIN;
}
function releaseBase(env = process.env) {
  return 'https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/download/v' + aceCliVersion(env) + '/';
}
function apiReleaseUrl(env = process.env) {
  return 'https://api.github.com/repos/ACE-Music/ACE-Music-V1-Flash/releases/tags/v' + aceCliVersion(env);
}
const GIB = 1024 * 1024 * 1024;
const DISK_NEED = { cli: 64 * 1024 * 1024, runtime: 4 * GIB, models: 10 * GIB };
const SOURCES = new Set(['auto', 'cnb', 'modelscope', 'huggingface']);

function cliAssetFor(platform = process.platform, arch = process.arch) {
  if (platform === 'win32' && (arch === 'x64' || arch === 'amd64')) {
    return { name: 'acemusic-windows-amd64.zip', kind: 'zip', binary: 'acemusic.exe' };
  }
  if (platform === 'linux' && arch === 'x64') {
    return { name: 'acemusic-linux-x86_64.tar.gz', kind: 'tar.gz', binary: 'acemusic' };
  }
  if (platform === 'darwin' && arch === 'arm64') {
    return { name: 'acemusic-darwin-arm64.tar.gz', kind: 'tar.gz', binary: 'acemusic' };
  }
  return null;
}

function managedBase(dataRoot) {
  return path.join(dataRoot, 'ace-music');
}

function managedCliPath(dataRoot, platform = process.platform, arch = process.arch) {
  const asset = cliAssetFor(platform, arch);
  return path.join(managedBase(dataRoot), 'bin', asset ? asset.binary : (platform === 'win32' ? 'acemusic.exe' : 'acemusic'));
}

/** 官方 Release 资产候选地址（固定版本直连 + 应用统一的 GitHub 加速镜像）。 */
function cliReleaseUrls(assetName) {
  const url = releaseBase() + assetName;
  let list = [url];
  try {
    const MS = require('./model-sources');
    if (MS && typeof MS.expandUrl === 'function') list = MS.expandUrl(url);
  } catch (e) { /* 模型源模块不可用时退回直连 */ }
  const out = [];
  for (const item of list) if (item && !out.includes(item)) out.push(item);
  return out;
}

function parseSha256(text) {
  const m = String(text || '').match(/\b([a-f0-9]{64})\b/i);
  return m ? m[1].toLowerCase() : '';
}

/** 从 GitHub API 的 release 资产里取指定文件的 sha256 digest（`sha256:<hex>`）。 */
function parseApiDigest(text, assetName) {
  try {
    const data = JSON.parse(String(text || ''));
    const assets = Array.isArray(data && data.assets) ? data.assets : [];
    const hit = assets.find((a) => a && a.name === assetName && typeof a.digest === 'string');
    const m = hit && hit.digest.match(/^sha256:([a-f0-9]{64})$/i);
    return m ? m[1].toLowerCase() : '';
  } catch (e) { return ''; }
}

function hostOfUrl(url) {
  try { return new URL(url).host.toLowerCase(); } catch (e) { return ''; }
}

/** 解析 acemusic download 的 stderr 进度行（已去 ANSI 亦可）。 */
function parseDownloadProgress(text) {
  const clean = String(text || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim();
  const m = clean.match(/^([0-9]+(?:\.[0-9]+)?)%\s+([0-9.]+)\s*\/\s*([0-9.]+)\s*GiB\s+([0-9.]+)\s*MiB\/s\s*(.*)$/);
  if (!m) return null;
  return {
    percent: Math.max(0, Math.min(100, Number(m[1]) || 0)),
    doneGiB: Number(m[2]) || 0,
    totalGiB: Number(m[3]) || 0,
    speed: Number(m[4]) || 0,
    text: String(m[5] || '').replace(/no data, trying again.*$/i, '').trim(),
  };
}

function defaultRuntimeRoot(env = process.env, platform = process.platform) {
  const e = env || process.env;
  const home = e.HOME || e.USERPROFILE || os.homedir();
  if (platform === 'win32') return path.join(e.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'acemusic', 'runtime');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'acemusic', 'runtime');
  return path.join(e.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'acemusic', 'runtime');
}

function aceConfigDir(env = process.env) {
  const e = env || process.env;
  const home = e.HOME || e.USERPROFILE || os.homedir();
  return path.join(e.XDG_CONFIG_HOME || path.join(home, '.config'), 'acemusic');
}

/** 读取 ACE 自己的 settings.json（models / audio），只作自动发现的兜底。 */
function readAceSettings(env = process.env) {
  try {
    const file = path.join(aceConfigDir(env), 'settings.json');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch (e) { return {}; }
}

/** 运行时目录里是否存在已就绪的 uv 环境（任一 revision 带 ready 标记且解释器在场）。 */
function runtimeReady(root) {
  if (!root) return '';
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (e) { return ''; }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const base = path.join(root, ent.name);
    let mark = '';
    try { mark = fs.readFileSync(path.join(base, 'ready'), 'utf8').trim(); } catch (e) { continue; }
    if (mark !== ent.name) continue;
    const candidates = process.platform === 'win32'
      ? [path.join(base, 'venv', 'Scripts', 'python.exe'), path.join(base, 'venv', 'python.exe')]
      : [path.join(base, 'venv', 'bin', 'python'), path.join(base, 'venv', 'python')];
    for (const py of candidates) {
      try { if (fs.statSync(py).isFile()) return base; } catch (e) { /* 下一个候选 */ }
    }
  }
  return '';
}

/** 单个模型文件夹是否完整：config.json + 至少一个非空 .safetensors。 */
function folderReady(dir) {
  try {
    if (!fs.statSync(path.join(dir, 'config.json')).isFile()) return false;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.isFile() && /\.safetensors$/i.test(ent.name)) {
        const st = fs.statSync(path.join(dir, ent.name));
        if (st.size > 1024 * 1024) return true;
      }
    }
  } catch (e) { /* 不存在或不可读都算未就绪 */ }
  return false;
}

/** 语言模型（lm-*）、dit、decoder 三类文件夹是否齐全。 */
function inspectModels(modelsDir) {
  if (!modelsDir) return { ready: false, dir: '', lm: '', missing: ['lm', 'dit', 'decoder'] };
  let names = [];
  try {
    names = fs.readdirSync(modelsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch (e) { names = []; }
  const missing = [];
  let lm = '';
  for (const name of names) {
    if (!/^lm(?:-|$)/i.test(name)) continue;
    if (folderReady(path.join(modelsDir, name))) { lm = name; break; }
  }
  if (!lm) missing.push('lm');
  for (const part of ['dit', 'decoder']) {
    if (!names.includes(part) || !folderReady(path.join(modelsDir, part))) missing.push(part);
  }
  return { ready: missing.length === 0, dir: modelsDir, lm, missing };
}

function diskNeedFor(steps) {
  return (steps || []).reduce((sum, step) => sum + (DISK_NEED[step] || 0), 0);
}

/**
 * 检查用户手动选择的本机目录是否像一份 ACE Music 安装：
 * 兼容「安装根目录（含 models/、outputs/、bin/ 或 runtime/）」「模型目录本身」
 * 以及应用托管目录（<dataRoot>/ace-music）。只做本地文件结构探测，不执行任何命令。
 */
function inspectExistingDir(rootDir, platform = process.platform) {
  const raw = String(rootDir || '').trim();
  if (!raw) return null;
  const base = path.resolve(raw);
  let st;
  try { st = fs.statSync(base); } catch (e) { return null; }
  if (!st.isDirectory()) return null;
  const exe = platform === 'win32' ? 'acemusic.exe' : 'acemusic';
  const modelsCandidates = [];
  for (const cand of [path.join(base, 'models'), base]) {
    if (inspectModels(cand).ready && !modelsCandidates.includes(cand)) modelsCandidates.push(cand);
  }
  const outCandidates = [];
  for (const m of modelsCandidates) {
    const out = path.basename(m).toLowerCase() === 'models'
      ? path.join(path.dirname(m), 'outputs')
      : path.join(base, 'outputs');
    if (!outCandidates.includes(out)) outCandidates.push(out);
  }
  if (!outCandidates.length) outCandidates.push(path.join(base, 'outputs'));
  const cliCandidates = [];
  for (const rel of [exe, path.join('bin', exe), path.join('.local', 'bin', exe), path.join('runtime', 'bin', exe), path.join('runtime', exe)]) {
    const file = path.join(base, rel);
    try {
      if (fs.statSync(file).isFile() && !cliCandidates.includes(file)) cliCandidates.push(file);
    } catch (e) { /* 下一个候选 */ }
  }
  const runtimeCandidates = [];
  for (const rel of ['runtime', '.runtime', path.join('runtime', 'acemusic')]) {
    const dir = path.join(base, rel);
    if (runtimeReady(dir) && !runtimeCandidates.includes(dir)) runtimeCandidates.push(dir);
  }
  return { root: base, models: modelsCandidates, out: outCandidates, cli: cliCandidates, runtime: runtimeCandidates };
}

function checkAbort(ctrl, guard) {
  if ((ctrl && ctrl.signal && ctrl.signal.aborted) || (guard && guard.aborted)) {
    throw Object.assign(new Error('安装已取消'), { cancelled: true, code: 'ACE_CANCELLED' });
  }
}

function lastLine(text) {
  const lines = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return lines[lines.length - 1] || '';
}

function killTree(child) {
  try {
    if (process.platform === 'win32' && child.pid) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    }
  } catch (e) { /* 回落到 child.kill */ }
  try { child.kill(); } catch (e) { /* 进程可能已退出 */ }
}

/** 运行外部命令行，逐行/逐段回调 stdout/stderr（\r 进度也可用）。 */
function runTool(exe, args, opts = {}) {
  const { ctrl, guard, env, timeoutMs = 0, onLine, onStderr } = opts;
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(exe, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { reject(e); return; }
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer = null;
    let bufOut = '';
    let bufErr = '';
    const cleanup = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (ctrl && ctrl.signal) ctrl.signal.removeEventListener('abort', onAbort);
    };
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    const onAbort = () => {
      killTree(child);
      finish(reject, Object.assign(new Error('安装已取消'), { cancelled: true, code: 'ACE_CANCELLED' }));
    };
    if (ctrl && ctrl.signal) {
      if (ctrl.signal.aborted) { onAbort(); return; }
      ctrl.signal.addEventListener('abort', onAbort, { once: true });
    }
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        killTree(child);
        finish(reject, new Error('命令超时：' + path.basename(exe)));
      }, timeoutMs);
    }
    const feed = (chunk, which) => {
      const text = chunk.toString('utf8');
      if (which === 'out') { if (stdout.length < 65536) stdout += text.slice(0, 4096); }
      else if (stderr.length < 65536) stderr += text.slice(0, 4096);
      let buf = which === 'out' ? bufOut + text : bufErr + text;
      const parts = buf.split(/\r\n|\n|\r/);
      buf = parts.pop() || '';
      if (buf.length > 8192) { parts.push(buf.slice(-4096)); buf = ''; }
      if (which === 'out') bufOut = buf; else bufErr = buf;
      const fn = which === 'out' ? onLine : (onStderr || onLine);
      if (!fn) return;
      for (const part of parts) {
        const line = part.trim();
        if (line) fn(line);
      }
    };
    child.stdout.on('data', (d) => feed(d, 'out'));
    child.stderr.on('data', (d) => feed(d, 'err'));
    child.on('error', (e) => finish(reject, e));
    child.on('close', (code) => {
      if (settled) return;
      const flush = (buf, which) => {
        const line = String(buf || '').trim();
        const fn = which === 'out' ? onLine : (onStderr || onLine);
        if (line && fn) fn(line);
      };
      flush(bufOut, 'out');
      flush(bufErr, 'err');
      finish(resolve, { code: typeof code === 'number' ? code : -1, stdout, stderr });
    });
  });
}

async function findFile(root, name, depth) {
  if (depth < 0) return '';
  let entries;
  try { entries = await fsp.readdir(root, { withFileTypes: true }); } catch (e) { return ''; }
  for (const ent of entries) {
    const full = path.join(root, ent.name);
    if (ent.isFile() && ent.name === name) return full;
    if (ent.isDirectory()) {
      const hit = await findFile(full, name, depth - 1);
      if (hit) return hit;
    }
  }
  return '';
}

/**
 * 创建安装器。依赖注入便于测试：
 *   FastDL: { downloadFast, downloadBuffer, checkDiskSpace }
 *   sha256File(path): Promise<hex>
 *   dataRoot(): 应用数据根目录
 *   runTool(exe, args, opts): 可替换的命令执行器（默认 runTool）
 */
// 0.4.4 预编译命令行已镜像到 CNB 自建模型仓库（FuFuCloud-mirror/Models@model-packs-v1），
// 三个平台归档均与上游 GitHub Release 的 size + sha256 核对过；国内默认走 CNB。
const CNB_CLI_VERSION = '0.4.4';
const CNB_CLI_ASSETS = {
  'acemusic-windows-amd64.zip': 'acemusic-0.4.4-windows-amd64.zip',
  'acemusic-linux-x86_64.tar.gz': 'acemusic-0.4.4-linux-x86_64.tar.gz',
  'acemusic-darwin-arm64.tar.gz': 'acemusic-0.4.4-darwin-arm64.tar.gz',
};
const CLI_LOCK = {
  '0.4.4/acemusic-windows-amd64.zip': {
    size:8708765, sha256:'fbe5b9e5c09e906ddbc8ee8b6d4da29b1766ed8e12ae1ba3868c26d37539beba',
  },
  '0.4.4/acemusic-linux-x86_64.tar.gz': {
    size:9178637, sha256:'4ed1e0592d9155d9fdc27cb68340428e2e141c0feb3c63147d2780dd3488f5fe',
  },
  '0.4.4/acemusic-darwin-arm64.tar.gz': {
    size:8766238, sha256:'77ea72d336dfb01c4fd33ee30a4965b3816435d54af7576409b49bfba7a10c65',
  },
};
/** 固定版本 0.4.4 在 CNB 自建仓的下载地址；其它版本或未知资产返回空串（回退上游 GitHub）。 */
function cnbCliUrl(assetName, version = aceCliVersion()) {
  if (version !== CNB_CLI_VERSION) return '';
  const asset = CNB_CLI_ASSETS[assetName];
  if (!asset) return '';
  try {
    const MS = require('./model-sources');
    return MS.cnbReleaseUrl(MS.PACKS_TAG, asset);
  } catch (e) { return ''; }
}
/** 命令行下载候选地址：CNB 自建仓优先（下载源选“国外/GitHub”时排到最后），其余为上游 GitHub 及加速镜像。 */
function cliDownloadUrls(assetName) {
  const urls = cliReleaseUrls(assetName);
  const mirror = cnbCliUrl(assetName);
  if (!mirror) return urls;
  let preferGithub = false;
  try { preferGithub = require('./model-sources').currentSource() === 'github'; } catch (e) { preferGithub = false; }
  if (preferGithub) { if (!urls.includes(mirror)) urls.push(mirror); }
  else urls.unshift(mirror);
  return [...new Set(urls)];
}
function createAceInstaller({ FastDL, sha256File, dataRoot, cliLock=CLI_LOCK, runTool: run = runTool, platform = process.platform, arch = process.arch }) {
  /**
   * 并发向所有候选源取安装包校验值：直连 GitHub + 各加速镜像的 `.sha256` 文件，
   * 外加 GitHub API release 资产的 `digest` 字段。最先返回有效 sha256 的源胜出，其余立即取消。
   * （旧实现串行逐个等 8 秒超时：直连超时 + 几个失效镜像就会拖到 40~50 秒才失败，
   *   且最终只报最后一个源的错误。并发竞速后总耗时 = 最快可用源的延迟，上限 = 单源超时。）
   * @param {string[]} extraUrls 额外优先尝试的校验文件地址（如下载实际成功的那个镜像）
   * @returns {Promise<{hash:string, sourceUrl:string}>} sourceUrl 为校验文件对应的安装包地址（API 来源为空）
   */
  async function fetchChecksum(assetName, ctrl, guard, extraUrls = []) {
    const shaUrls = [];
    for (const u of [...(extraUrls || []), ...cliReleaseUrls(assetName + '.sha256')]) {
      if (u && !shaUrls.includes(u)) shaUrls.push(u);
    }
    const jobs = shaUrls.map((url) => ({ url, kind: 'sha' }));
    jobs.push({ url: apiReleaseUrl(), kind: 'api' });
    let lastErr = null;
    let winner = null;
    let settled = false;
    const cancels = [];
    await new Promise((resolve) => {
      let pending = jobs.length;
      const finish = () => { if (!settled) { settled = true; resolve(); } };
      const cancelAll = () => { for (const fn of cancels) { try { fn(); } catch (e) { /* 已结束 */ } } };
      const tick = () => { if (pending <= 0) finish(); };
      for (const job of jobs) {
        const local = new AbortController();
        let unlink = () => {};
        if (ctrl && ctrl.signal) {
          const onAbort = () => { try { local.abort(); } catch (e) { /* 已中止 */ } };
          if (!ctrl.signal.aborted) {
            ctrl.signal.addEventListener('abort', onAbort, { once: true });
            unlink = () => { try { ctrl.signal.removeEventListener('abort', onAbort); } catch (e) { /* 清理失败不影响结果 */ } };
          }
        }
        cancels.push(() => { unlink(); try { local.abort(); } catch (e) { /* 已中止 */ } });
        if (ctrl && ctrl.signal && ctrl.signal.aborted) { pending -= 1; continue; }
        const run = async () => {
          const buf = await FastDL.downloadBuffer({
            url: job.url, ctrl: local,
            maxBytes: job.kind === 'api' ? 512 * 1024 : 4096,
            connectMs: 10000, stallMs: 10000,
          });
          if (buf.ok === false) throw Error('HTTP '+buf.status);
          const text = Buffer.from(buf.bytes ?? buf).toString('utf8');
          const hash = job.kind === 'api' ? parseApiDigest(text, assetName) : parseSha256(text);
          if (!hash) return null;
          return { hash, sourceUrl: job.kind === 'sha' ? job.url.replace(/\.sha256(?=$|\?)/i, '') : '' };
        };
        Promise.resolve().then(run).then((val) => {
          pending -= 1;
          if (settled) return;
          if (val && val.hash) { winner = val; cancelAll(); finish(); return; }
          tick();
        }, (e) => {
          pending -= 1;
          lastErr = e || lastErr;
          if (settled) return;
          tick();
        });
      }
      if (pending <= 0) finish();
    });
    checkAbort(ctrl, guard);
    if (winner) return winner;
    throw new Error('无法获取命令行校验文件（已尝试 ' + jobs.length + ' 个下载源）：' + ((lastErr && lastErr.message) || 'network error'));
  }

  async function extractBinary(archive, asset, outFile, workDir) {
    if (asset.kind === 'zip') {
      const AdmZip = require('adm-zip');
      const zip = new AdmZip(archive);
      const entry = zip.getEntries().find((e) => !e.isDirectory && String(e.entryName).replace(/\\/g, '/') === asset.binary);
      if (!entry) throw new Error('安装包内缺少 ' + asset.binary);
      await fsp.writeFile(outFile, entry.getData());
    } else {
      const tmpDir = await fsp.mkdtemp(path.join(workDir, 'extract-'));
      try {
        const r = await run('tar', ['-xzf', archive, '-C', tmpDir], { timeoutMs: 60000 });
        if (r.code !== 0) throw new Error('解压安装包失败：' + (lastLine(r.stderr) || ('exit ' + r.code)));
        const bin = await findFile(tmpDir, asset.binary, 4);
        if (!bin) throw new Error('安装包内缺少 ' + asset.binary);
        await fsp.copyFile(bin, outFile);
      } finally {
        try { await fsp.rm(tmpDir, { recursive: true, force: true }); } catch (e) { /* 清理失败不影响结果 */ }
      }
    }
    if (platform !== 'win32') {
      try { fs.chmodSync(outFile, 0o755); } catch (e) { /* 运行校验兜底 */ }
    }
  }

  async function downloadCli({ ctrl, guard, report }) {
    const asset = cliAssetFor(platform, arch);
    if (!asset) throw Object.assign(new Error('当前平台没有可用的 ACE Music 预编译命令行'), { code: 'ACE_UNSUPPORTED' });
    checkAbort(ctrl, guard);
    const base = managedBase(dataRoot());
    const dir = path.join(base, 'downloads');
    fs.mkdirSync(dir, { recursive: true });
    const archive = path.join(dir, asset.name);
    const pin = cliLock[aceCliVersion()+'/'+asset.name];
    let expected = pin?.sha256 || '';
    let preferred = '';
    let checksumErr = null;
    if (!expected) try {
      const chk = await fetchChecksum(asset.name, ctrl, guard);
      expected = chk.hash;
      preferred = chk.sourceUrl || '';
    } catch (e) {
      checkAbort(ctrl, guard);
      // 校验文件暂时取不到时不直接失败：先让 FastDL 多源并行测速下载安装包，
      // 下完再用「实际下载成功的那个源」补取一次校验值；仍取不到才报错。
      checksumErr = e;
    }
    let valid = false;
    if (expected) {
      try {
        valid = fs.statSync(archive).isFile() && (await sha256File(archive)).toLowerCase() === expected;
      } catch (e) { valid = false; }
    }
    if (!expected && fs.existsSync(archive)) {
      // Never install from an unverified cache. Retry metadata before spending bandwidth again.
      report({fraction:0,text:'重试获取 SHA-256'});
      expected = (await fetchChecksum(asset.name,ctrl,guard)).hash;
      valid = (await sha256File(archive)).toLowerCase()===expected;
    }
    if (!valid && fs.existsSync(archive)) {
      try { fs.unlinkSync(archive); } catch (e) { /* 覆盖下载会处理 */ }
    }
    if (!valid) {
      const urls = cliDownloadUrls(asset.name);
      const prefer = preferred && urls.includes(preferred) ? preferred : urls[0];
      let servedHost = '';
      await FastDL.downloadFast({
        urls,
        dest: archive,
        preferredUrl: prefer,
        measureRoutes:true,
        ...(pin ? {singleStream:true,expectSize:pin.size,expectedSha256:expected,resumeKey:expected} : {}),
        headers: { 'user-agent': 'FuFumidi' },
        isUserAbort: guard,
        ctrl,
        label: asset.name,
        minSize: 1024 * 1024,
        maxSize: 256 * 1024 * 1024,
        onProgress: (p) => {
          if (p && p.host) servedHost = String(p.host).toLowerCase();
          const percent=Math.min(99,Math.floor(p.percent ?? (p.total ? 100*(p.received||0)/p.total : 0)));
          const route=p.transport==='node'?'直连':p.transport==='chromium'?'系统网络':'';
          report({fraction:percent/100, text:'acemusic CLI · '+percent+'% · '+servedHost+' '+route});
        },
      });
      checkAbort(ctrl, guard);
      report({fraction:1,text:'SHA-256 · '+asset.name});
      if (!expected) {
        const extra = servedHost ? cliReleaseUrls(asset.name + '.sha256').filter((u) => hostOfUrl(u) === servedHost) : [];
        try {
          const chk = await fetchChecksum(asset.name, ctrl, guard, extra);
          expected = chk.hash;
        } catch (e) {
          checkAbort(ctrl, guard);
          // Keep the archive in downloads only. A retry must still validate it before extraction.
          throw checksumErr || e;
        }
      }
      const got = (await sha256File(archive)).toLowerCase();
      if (got !== expected) {
        try { fs.unlinkSync(archive); } catch (e) { /* 下次重下 */ }
        throw new Error('命令行安装包校验失败，请重试');
      }
    }
    checkAbort(ctrl, guard);
    const binDir = path.join(base, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const target = path.join(binDir, asset.binary);
    const suffix = platform === 'win32' ? '.exe' : '';
    const tmp = path.join(binDir, '.acemusic.new-' + process.pid + '-' + Date.now() + suffix);
    try {
      await extractBinary(archive, asset, tmp, dir);
      checkAbort(ctrl, guard);
      const ver = await run(tmp, ['--version'], { ctrl, guard, timeoutMs: 30000 });
      if (ver.code !== 0 || !/acemusic/i.test(String(ver.stdout || ''))) {
        throw new Error('命令行无法运行：' + (lastLine(ver.stderr || ver.stdout) || ('exit ' + ver.code)));
      }
      checkAbort(ctrl, guard);
      try { fs.unlinkSync(target); } catch (e) { if (e.code !== 'ENOENT') throw new Error('无法替换正在使用的 acemusic 命令行：' + e.message); }
      fs.renameSync(tmp, target);
      try { fs.unlinkSync(archive); } catch (e) { /* 安装包缓存清理失败不影响结果 */ }
      return { path: target, version: String(ver.stdout || '').trim() };
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (err) { /* 清理失败忽略 */ }
      throw e;
    }
  }

  /**
   * 按 steps 顺序安装。steps: ('cli'|'runtime'|'models')[]。
   * report({ percent: 0..100, text, fraction, done })。
   */
  async function install({ steps, dirs, runtimeRoot, modelsDir, source = 'auto', precision: requested = 'auto', env = {}, ctrl, guard, report }) {
    const list = (Array.isArray(steps) ? steps : []).filter((s) => s === 'cli' || s === 'runtime' || s === 'models');
    const send = (percent, text, extra) => {
      if (!report) return;
      try { report({ percent: Math.max(0, Math.min(100, Number(percent) || 0)), text: String(text || ''), ...(extra || {}) }); } catch (e) { /* report 失败不影响安装 */ }
    };
    const weights = { cli: 6, runtime: 20, models: 74 };
    const total = list.reduce((n, s) => n + weights[s], 0) || 1;
    const ranges = {};
    let cursor = 0;
    for (const step of list) {
      const span = (weights[step] / total) * 100;
      ranges[step] = { start: cursor, span };
      cursor += span;
    }
    if (requested!=='auto' && !require('./ace-flash').precisions.includes(requested)) throw Error('Invalid ACE precision');
    const src = SOURCES.has(source) ? source : 'auto';
    const envBase = { ...process.env, ...(env || {}) };
    const envRuntime = runtimeRoot ? { ...envBase, ACEMUSIC_RUNTIME_DIR: runtimeRoot } : envBase;
    // CNB hosts CLI/model assets, while upstream setup selects its Python mirrors independently.
    // Keep automatic mode and existing cache/runtime paths; explicitly honor domestic/official selection.
    const setupSource = src === 'cnb' || src === 'modelscope' ? 'mirror' : src === 'huggingface' ? 'official' : (envRuntime.ACEMUSIC_DOWNLOAD_SOURCE || 'auto');
    const envSetup = { ...envRuntime, ACEMUSIC_DOWNLOAD_SOURCE: setupSource };
    const out = { cli: '', runtime: '', models: '', version: '' };
    let cli = dirs && dirs.cli ? dirs.cli : '';
    const hadSteps = new Set();

    for (const step of list) {
      checkAbort(ctrl, guard);
      const range = ranges[step];
      const at = (fraction) => range.start + range.span * Math.max(0, Math.min(1, fraction || 0));
      if (step === 'cli') {
        hadSteps.add('cli');
        send(at(0), '下载 acemusic 命令行…');
        const res = await downloadCli({
          ctrl, guard,
          report: (p) => send(at(p.fraction * 0.92), p.text),
        });
        cli = res.path;
        out.cli = res.path;
        out.version = res.version || '';
        send(at(0.98), '命令行已安装');
      } else if (step === 'runtime') {
        hadSteps.add('runtime');
        if (!cli) throw new Error('缺少 acemusic 命令行，无法准备 Python 环境');
        if (runtimeRoot && runtimeReady(runtimeRoot)) { send(at(1), 'Python 运行环境已就绪'); continue; }
        const setupLabel = setupSource === 'mirror' ? '国内 Python/PyTorch 镜像优先' : setupSource === 'official' ? '官方 Python/PyTorch 源' : '自动选择 Python/PyTorch 源';
        // uv setup reports activities, not aggregate bytes. Do not manufacture progress from log count.
        send(at(0), '准备 Python 运行环境（' + setupLabel + '，复用已有缓存；进度待定）…');
        const reportSetup = (line) => {
          const clean = String(line || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim();
          if (clean) send(at(0), clean.slice(0, 120));
        };
        const result = await run(cli, ['setup'], {
          ctrl, guard, env: envSetup,
          onStderr: reportSetup,
          onLine: reportSetup,
        });
        if (result.code !== 0) throw new Error('Python 运行环境准备失败：' + (lastLine(result.stderr) || ('exit ' + result.code)));
        if (runtimeRoot && !runtimeReady(runtimeRoot)) throw new Error('Python 运行环境未就绪（未找到 ready 标记）');
        out.runtime = runtimeRoot || '';
        send(at(1), 'Python 运行环境已就绪');
      } else if (step === 'models') {
        hadSteps.add('models');
        if (!cli) throw new Error('缺少 acemusic 命令行，无法下载模型');
        if (!modelsDir) throw new Error('未指定模型目录');
        fs.mkdirSync(modelsDir, { recursive: true });
        send(at(0), '下载模型（约 8–13 GB）…');
        if ((src==='auto' || src==='cnb') && platform==='win32' && FastDL.downloadMany && aceCliVersion()==='0.4.4') {
          let precision=requested==='auto' ? '' : requested;
          if (!precision) try {
            const hw=await run(cli,['hardware','--json'],{ctrl,guard,env:envRuntime,timeoutMs:15000});
            precision=JSON.parse(hw.stdout).recommended.precision;
          } catch (error) {
            checkAbort(ctrl,guard);
            if (src==='cnb') throw error;
          }
          if (precision) {
            await require('./ace-flash').install({precision,source:src,modelsDir,FastDL,sha256File,ctrl,guard,
              check:()=>checkAbort(ctrl,guard), report:(fraction,text)=>send(at(fraction*0.99),text)});
            if (!inspectModels(modelsDir).ready) throw Error('ACE Music 模型下载不完整');
            out.models=modelsDir;
            send(at(1),'模型下载完成');
            continue;
          }
        }
        if (src==='cnb') throw Error('CNB 需要 Windows 版 ACE Music 0.4.4');
        const args = ['download', '--models', modelsDir];
        if (src !== 'auto') args.push('--source', src);
        if (requested!=='auto') args.push('--precision',requested);
        let lastPct = 0;
        let general = '';
        const result = await run(cli, args, {
          ctrl, guard, env: envRuntime,
          onStderr: (line) => {
            const clean = String(line || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim();
            if (!clean) return;
            const parsed = parseDownloadProgress(clean);
            if (parsed) {
              lastPct = Math.max(lastPct, parsed.percent);
              const speed = parsed.speed > 0 ? ' · ' + parsed.speed.toFixed(1) + ' MiB/s' : '';
              send(at(0.98 * lastPct / 100), '下载模型 ' + (Math.round(parsed.percent * 10) / 10) + '%' + speed + (parsed.text ? ' · ' + parsed.text.slice(0, 48) : ''));
            } else if (clean.length > 3) {
              general = clean;
              send(at(0.98 * lastPct / 100), clean.slice(0, 120));
            }
          },
          onLine: (line) => {
            const clean = String(line || '').trim();
            if (clean && !clean.startsWith('{')) { general = clean; send(at(0.98 * lastPct / 100), clean.slice(0, 120)); }
          },
        });
        const check = inspectModels(modelsDir);
        if (result.code !== 0 && !check.ready) {
          throw new Error('模型下载失败：' + (lastLine(result.stderr) || general || ('exit ' + result.code)));
        }
        if (!check.ready) throw new Error('模型下载不完整（缺少 ' + check.missing.join('、') + '），已下载部分会保留，可重试续装');
        out.models = modelsDir;
        send(at(1), '模型下载完成');
      }
    }
    send(100, '安装完成', { done: true });
    return { ok: true, ...out, steps: [...hadSteps] };
  }

  return { install, managedCliPath: () => managedCliPath(dataRoot(), platform, arch), baseDir: () => managedBase(dataRoot()) };
}

module.exports = {
  SOURCES,
  DISK_NEED,
  ACE_CLI_VERSION_PIN,
  CNB_CLI_ASSETS,
  aceCliVersion,
  cliAssetFor,
  cliReleaseUrls,
  cnbCliUrl,
  cliDownloadUrls,
  managedBase,
  managedCliPath,
  parseSha256,
  parseApiDigest,
  parseDownloadProgress,
  defaultRuntimeRoot,
  aceConfigDir,
  readAceSettings,
  runtimeReady,
  folderReady,
  inspectModels,
  inspectExistingDir,
  diskNeedFor,
  runTool,
  createAceInstaller,
};
