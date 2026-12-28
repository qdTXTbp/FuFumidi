// ============================================================
// 插件安装服务：从插件平台下载 → 展示清单 → 用户确认 → 安全解压安装
// ============================================================
//
// 设计取舍（为什么是「两段式」而不是「一键装完」）：
//   平台目前没有发布签名，安装环节等于在给第三方 zip 开后门。
//   所以这里刻意拆成 download（只落缓存，不解压）与 install（用户确认后才落地），
//   中间插一个 inspect 让用户看清「这个包里到底有什么、要装到哪」。
//   将来平台加了签名，只需在 install 里加一道验签，不必改调用方。
//
// 安全约束：
//   - 解压复用 zip-safe.js 的 safeExtractAllTo（zip-slip / 解压炸弹 / 重名条目防御）
//   - 上限比通用解压严得多：插件不该有 thousands 条目或 GB 体积
//   - 只允许写用户插件目录，且目标插件 id 必须与包内 plugin.json 一致
//   - 已安装同 id 插件视为「升级」，需显式 overwrite，且旧版本先备份
'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { safeExtractAllTo } = require('./zip-safe');
const Paths = require('./paths');
const createFastDownload = require('./fast-download');
const Registry = require('./plugin-registry');
const Signature = require('./plugin-signature');
const { PLUGIN_API_VERSION, apiCompatible, apiSummary } = require('../plugin-contract');
const semver = require('semver');

/** 插件包体积上限：与平台端 MAX_UPLOAD_BYTES 对齐（20 MB） */
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
/** 解压后总大小上限：给 zip 压缩率留余量，但仍然远小于通用的 8 GiB */
const MAX_UNPACKED_BYTES = 64 * 1024 * 1024;
/** 条目数上限 */
const MAX_ENTRIES = 2000;

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/i;

/** 缓存中的待安装包：token → 元信息。token 由随机 hex 组成，用完即删 */
const pending = new Map();

function cacheDir() {
  // Paths.ensure 是内部函数没导出；tempDir() 只 ensure 了 temp 这一层，
  // 子目录（temp/plugin-install）还得自己建。
  return ensureDir(path.join(Paths.tempDir(), 'plugin-install'));
}

/** 确保目录存在（fs.mkdirSync 幂等） */
function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
  return dir;
}

/**
 * 移动目录：优先 rename（快、原子），跨设备时退回「复制 + 删除」。
 *
 * ★ 必须处理 EXDEV：fs.renameSync 在源与目标位于不同卷时会抛
 *   `EXDEV: cross-device link not permitted`。这不是边缘情况 ——
 *   数据根目录可被用户改到别的盘，而暂存目录固定在 temp 下。
 */
function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (e) { /* Optional cleanup or cache access. */ }
}

function movePath(src, dest) {
  let last = null;
  // Windows 上杀毒软件/资源管理器/旧插件运行时可能短暂占用目录，
  // rename 会返回 EPERM/EBUSY/EACCES。先重试几次，全部失败再走复制。
  for (let i = 0; i < 5; i++) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (e) {
      last = e;
      const code = e && e.code;
      if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw e;
      if (code === 'EXDEV') break;
      sleepSync(150 + i * 100);
    }
  }
  // 跨设备或持续占用：逐级复制后删源
  fs.cpSync(src, dest, { recursive: true, force: true, errorOnExist: false });
  try { fs.rmSync(src, { recursive: true, force: true }); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
}

function randToken() {
  return crypto.randomBytes(16).toString('hex');
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readInstalledManifest(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8'));
  } catch (e) {
    return null;
  }
}

/** 递归列出已安装插件：{ id, dir, name, version } */
function listInstalled(userPluginsDir) {
  const out = [];
  const seen = new Set();
  const reg = Registry.read(userPluginsDir);
  // registry 的 active 目录优先（新版本安装到 .store）
  for (const [id, rec] of Object.entries(reg.plugins || {})) {
    if (!rec || rec.removed || !rec.dir) continue;
    const dir = path.isAbsolute(rec.dir) ? rec.dir : path.join(userPluginsDir, rec.dir);
    const m = readInstalledManifest(dir);
    if (!m || !m.id) continue;
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    out.push({ id: m.id, dir, name: m.name || m.id, version: m.version || rec.version || '0.0.0', icon: m.icon || '' });
  }
  // 旧版扁平目录兼容（registry 已登记 active 的同 id 跳过）
  let entries = [];
  try { entries = fs.readdirSync(userPluginsDir, { withFileTypes: true }); } catch (e) { return out; }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    if (String(ent.name).startsWith('.')) continue;
    const dir = path.join(userPluginsDir, ent.name);
    const m = readInstalledManifest(dir);
    if (!m || !m.id || seen.has(m.id)) continue;
    if (Registry.isRemoved(userPluginsDir, m.id)) continue;
    seen.add(m.id);
    out.push({ id: m.id, dir, name: m.name || m.id, version: m.version || '0.0.0', icon: m.icon || '' });
  }
  return out;
}

// ---------------------------------------------------------------- 下载

/**
 * 下载插件包到缓存目录。只落盘、不解压、不安装。
 * @returns {{ok:true, token:string, ...}} 待安装信息
 */
async function download(opts) {
  const { baseUrl, slug, version, timeoutMs = 120000 } = opts || {};
  if (!baseUrl || !slug) return { ok: false, error: '缺少 baseUrl 或 slug' };

  const url = new URL(
    `/api/store/plugins/${encodeURIComponent(slug)}/download`,
    baseUrl.replace(/\/+$/, '')
  );
  url.searchParams.set('source', 'app');
  if (version) url.searchParams.set('version', version);

  const ctrl = new AbortController();
  const cancel = () => ctrl.abort();
  if (opts.signal?.aborted) return { ok: false, code: 'CANCELED' };
  opts.signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, timeoutMs);
  try {
    const dl = opts.downloader || createFastDownload({ fs, path });
    const res = await dl.downloadBuffer({
      url: url.toString(), headers: { Accept: 'application/zip' }, ctrl,
      maxBytes: MAX_DOWNLOAD_BYTES, onProgress: opts.onProgress,
    });
    if (opts.signal?.aborted) return { ok: false, code: 'CANCELED' };
    const ctype = String(res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || (ctype && !ctype.includes('zip') && !ctype.includes('octet-stream'))) {
      let detail = '';
      if (res.bytes.length <= 65536) {
        try { detail = String(JSON.parse(res.bytes.toString('utf8')).error || '').slice(0, 300); }
        catch (error) { /* 网关可能返回 HTML，保留 HTTP 状态。 */ }
      }
      return { ok: false, error: detail || (res.ok ? '平台返回的不是插件包' : '下载失败（HTTP ' + res.status + '）') };
    }
    if (!res.bytes.length) return { ok: false, error: '下载到的包是空的' };
    return stagePackage(res.bytes, { ...opts, serverVersion: version || res.headers.get('x-plugin-version') });
  } catch (e) {
    if (opts.signal?.aborted) return { ok: false, code: 'CANCELED' };
    if (ctrl.signal.aborted) return { ok: false, code: 'TIMEOUT', error: '下载超时' };
    if (e?.code === 'TOO_LARGE') return { ok: false, code: e.code, error: '插件包超过 ' + MAX_DOWNLOAD_BYTES / 1024 / 1024 + 'MB 上限' };
    return { ok: false, error: '下载失败：' + (e?.message || e) };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', cancel);
  }
}

function importLocal(opts) {
  const file = fs.statSync(opts.filePath);
  if (!file.isFile() || file.size > MAX_DOWNLOAD_BYTES) return { ok: false, error: '插件包大小无效' };
  return stagePackage(fs.readFileSync(opts.filePath), opts);
}

function stagePackage(buf, opts) {
  if (!buf.length || buf.length > MAX_DOWNLOAD_BYTES) return { ok: false, error: '插件包大小无效' };
  const token = randToken();
  const zipPath = path.join(cacheDir(), token + '.zip');

  const meta = {
    token,
    zipPath,
    slug: opts.slug || '',
    expectedId: opts.expectedId || '',
    size: buf.length,
    sha256: sha256(buf),
    serverVersion: opts.serverVersion || '',
    publicKey: String(opts.publicKey || ''),
    downloadedAt: Date.now(),
  };
  // 独占创建，只保留通过检查并等待用户确认的插件包。
  const fd = fs.openSync(zipPath, 'wx');
  let keep = false;
  try {
    try { fs.writeFileSync(fd, buf); } finally { fs.closeSync(fd); }
    pending.set(token, meta);
    const result = inspect(meta, opts.userPluginsDir);
    keep = result.ok;
    return result;
  } finally {
    if (!keep) {
      pending.delete(token);
      try { fs.unlinkSync(zipPath); } catch { /* 过期清理会重试。 */ }
    }
  }
}

// ---------------------------------------------------------------- 检查

/**
 * 解析已下载的包：读清单、列文件、报告将要覆盖的既有安装。
 * 这一步不解压到插件目录，只在缓存里读。
 */
function inspect(meta, userPluginsDir) {
  if (!meta || !pending.has(meta.token)) return { ok: false, error: '下载记录已失效，请重新下载' };

  let AdmZip;
  try { AdmZip = require('adm-zip'); } catch (e) { return { ok: false, error: '缺少 adm-zip 依赖' }; }

  let zip;
  try { zip = new AdmZip(meta.zipPath); } catch (e) {
    return { ok: false, error: '压缩包无法读取：' + (e && e.message || e) };
  }

  const entries = [];
  let unpacked = 0;
  try {
    for (const e of zip.getEntries()) {
      if (e.isDirectory) continue;
      const size = e.header && e.header.size ? e.header.size : 0;
      unpacked += size;
      entries.push({ name: e.entryName, size });
    }
  } catch (e) {
    return { ok: false, error: '读取压缩包条目失败：' + (e && e.message || e) };
  }

  const problems = [];
  if (entries.length === 0) problems.push('压缩包是空的');
  if (entries.length > MAX_ENTRIES) problems.push(`条目数 ${entries.length} 超过上限 ${MAX_ENTRIES}`);
  if (unpacked > MAX_UNPACKED_BYTES) {
    problems.push(`解压后约 ${(unpacked / 1024 / 1024).toFixed(1)}MB，超过上限 ${MAX_UNPACKED_BYTES / 1024 / 1024}MB`);
  }
  for (const e of entries) {
    const n = String(e.name).replace(/\\/g, '/');
    if (n.startsWith('/') || /^[a-zA-Z]:/.test(n) || n.split('/').includes('..')) {
      problems.push('包内含不安全的文件路径：' + e.name);
      break;
    }
  }

  // 定位 plugin.json（根目录或一层包装目录）
  const manifestEntry = pickManifestEntry(entries.map((e) => e.name));
  if (!manifestEntry) {
    return { ok: false, error: '包里找不到 plugin.json，不是有效的插件包', problems, fileCount: entries.length };
  }

  let manifest = null;
  try {
    const raw = zip.readAsText(manifestEntry);
    manifest = JSON.parse(raw);
  } catch (e) {
    return { ok: false, error: 'plugin.json 解析失败：' + (e && e.message || e) };
  }

  const id = String(manifest.id || '');
  if (!PLUGIN_ID_RE.test(id)) {
    return { ok: false, error: `plugin.json 里的 id「${id}」不合法`, problems };
  }
  if (!apiCompatible(manifest)) {
    return { ok: false, code: 'INCOMPATIBLE', error: '插件需要的 API 版本与当前应用不兼容（当前支持 ' + PLUGIN_API_VERSION + '）' };
  }
  if (meta.expectedId && meta.expectedId !== id) {
    return { ok: false, code: 'ID_MISMATCH', error: '插件包标识与目录不一致' };
  }
  if (meta.serverVersion && String(manifest.version) !== String(meta.serverVersion)) {
    return { ok: false, error: '包内版本与请求版本不一致' };
  }
  const sig = Signature.verify(manifest, meta.publicKey || '');
  if (sig.state === 'invalid') problems.push('插件签名验证失败：' + sig.reason);

  // 包目录名必须与 id 一致，否则解压后宿主扫不到（宿主按 plugin.json 定位）
  const rootName = manifestEntry.includes('/') ? manifestEntry.slice(0, manifestEntry.indexOf('/')) : '';
  if (rootName && rootName !== id) {
    problems.push(`包顶层目录名「${rootName}」与插件 id「${id}」不一致，解压后请注意目录层级`);
  }

  // 顶层目录 → 目标插件目录的相对偏移
  const prefix = rootName ? rootName + '/' : '';
  const targetDirName = rootName || id;

  let existing = null;
  if (userPluginsDir) {
    const found = listInstalled(userPluginsDir).find((p) => p.id === id);
    if (found) existing = found;
  }

  return {
    ok: problems.length === 0,
    token: meta.token,
    sha256: meta.sha256,
    size: meta.size,
    fileCount: entries.length,
    unpackedBytes: unpacked,
    manifest: {
      id,
      name: manifest.name || id,
      version: manifest.version || '0.0.0',
      author: manifest.author || '',
      description: String(manifest.description || '').slice(0, 300),
      entry: manifest.entry || 'index.js',
      renderer: manifest.renderer || null,
      appVersionRange: typeof manifest.appVersionRange === 'string' ? manifest.appVersionRange : '',
      ...apiSummary(manifest),
      signature: sig,
      permissionsDeclared: Array.isArray(manifest.permissions),
      permissions: Array.isArray(manifest.permissions) ? manifest.permissions.slice(0, 30).map(String) : [],
      commands: Array.isArray(manifest.commands) ? manifest.commands.slice(0, 50) : [],
    },
    files: entries
      .map((e) => ({ path: String(e.name).slice(prefix.length), size: e.size }))
      .filter((e) => e.path)
      .sort((a, b) => a.path.localeCompare(b.path)),
    targetDirName,
    prefix,
    existing: existing ? { dir: existing.dir, version: existing.version } : null,
    isUpgrade: !!existing,
    problems,
    // problems 非空时 ok=false：调用方应把这些当「警告」展示给用户，而非直接静默放行
    warnings: problems,
  };
}

/** 在条目名里找 plugin.json：优先根目录，其次路径最短的 */
function pickManifestEntry(names) {
  const cands = names.filter((n) => {
    const base = String(n).replace(/\\/g, '/').split('/').pop() || '';
    return base.toLowerCase() === 'plugin.json';
  });
  if (!cands.length) return null;
  cands.sort((a, b) => {
    const da = String(a).split('/').length, db = String(b).split('/').length;
    return da - db || String(a).length - String(b).length;
  });
  return cands[0];
}

// ---------------------------------------------------------------- 安装

/**
 * 执行安装。把缓存里的包解压到用户插件目录，然后触发 rescan。
 * @param {boolean} overwrite 是否允许覆盖已安装的同 id 插件（升级）
 */
async function install(opts) {
  const { token, userPluginsDir, overwrite = false, removePending = true } = opts || {};
  if (!token) return { ok: false, error: '缺少 token' };
  const meta = pending.get(token);
  if (!meta) return { ok: false, error: '下载记录已失效，请重新下载' };
  if (!userPluginsDir) return { ok: false, error: '缺少插件目录' };

  if (sha256(fs.readFileSync(meta.zipPath)) !== meta.sha256) {
    return { ok: false, code: 'PACKAGE_CHANGED', error: '插件包已变更，请重新下载' };
  }
  const info = inspect(meta, userPluginsDir);
  if (info.code === 'INCOMPATIBLE') return { ok: false, code: 'INCOMPATIBLE', error: info.error };
  if (info.manifest?.apiCompatible === false) return { ok: false, code: 'INCOMPATIBLE', error: '插件 API 版本不兼容' };
  const range = info.manifest?.appVersionRange;
  if (range && opts.appVersion && !semver.satisfies(opts.appVersion, range, { includePrerelease: true })) {
    return { ok: false, code: 'INCOMPATIBLE', error: '插件与当前应用版本不兼容' };
  }
  if (info.existing && semver.valid(info.existing.version) && semver.valid(info.manifest?.version)
      && semver.lt(info.manifest.version, info.existing.version) && !opts.allowDowngrade) {
    return { ok: false, code: 'DOWNGRADE', error: '请确认是否安装较旧版本' };
  }

  // inspect 里的 problems 是安全类问题（路径穿越、体积超限等），一律拒绝安装
  const fatal = (info.problems || []).filter((p) =>
    /不安全|超过上限|条目数|是空的|签名/.test(p)
  );
  if (fatal.length) {
    return { ok: false, error: '压缩包安全校验未通过', problems: fatal };
  }
  if (!info.ok || !info.manifest) {
    return { ok: false, code: info.code, error: info.error || '无法识别插件包' };
  }
  if (info.isUpgrade && !overwrite) {
    return {
      ok: false,
      needsConfirm: true,
      error: `已安装「${info.manifest.name}」${info.existing.version}，确认要升级到 ${info.manifest.version} 吗？`,
    };
  }

  ensureDir(userPluginsDir);

  // 先解压到暂存目录，校验通过后再移动到位 ——
  // 避免解到一半失败留下半个插件目录
  const stage = path.join(Paths.tempDir(), 'plugin-install', 'stage-' + token);
  try { fs.rmSync(stage, { recursive: true, force: true }); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
  ensureDir(stage);

  let AdmZip;
  try { AdmZip = require('adm-zip'); } catch (e) { return { ok: false, error: '缺少 adm-zip 依赖' }; }

  const zip = new AdmZip(meta.zipPath);
  const zs = safeExtractAllTo(zip, stage, {
    maxEntries: MAX_ENTRIES,
    maxTotalBytes: MAX_UNPACKED_BYTES,
  });
  if (!zs.ok) {
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    return { ok: false, error: '解压安全校验未通过：' + zs.error };
  }

  // 解压后定位真正的插件根（含 plugin.json 的那层）
  const srcRoot = info.prefix ? path.join(stage, info.prefix) : stage;
  const manifestPath = path.join(srcRoot, 'plugin.json');
  if (!fs.existsSync(manifestPath)) {
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    return { ok: false, error: '解压后找不到 plugin.json' };
  }
  // 清单里的 entry 必须在包里真实存在，否则装上也是坏的
  const entryRel = String(info.manifest.entry || 'index.js').replace(/\\/g, '/');
  if (!fs.existsSync(path.join(srcRoot, entryRel))) {
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    return { ok: false, error: `清单声明的入口 ${entryRel} 在包里不存在` };
  }

  // 版本目录：不覆盖、不移动正在使用的旧目录，避免 Windows EPERM。
  const versionTag = String(info.manifest.version || '0.0.0').replace(/[^\w.-]/g, '_');
  const buildId = crypto.randomBytes(4).toString('hex');
  const destDir = path.join(userPluginsDir, '.store', info.manifest.id, versionTag + '+' + buildId);
  const realDest = path.resolve(destDir);
  const realRoot = path.resolve(userPluginsDir);
  if (realDest !== realRoot && !realDest.startsWith(realRoot + path.sep)) {
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    return { ok: false, error: '目标路径越界，已中止' };
  }
  try {
    ensureDir(path.dirname(destDir));
    if (fs.existsSync(destDir)) throw new Error('版本目录已存在：' + destDir);
    movePath(srcRoot, destDir);
  } catch (e) {
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch (e2) { /* Preserve the install error. */ }
    return { ok: false, error: '安装失败：' + (e && e.message || e) };
  }

  try { fs.rmSync(stage, { recursive: true, force: true }); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }

  if (removePending) {
    pending.delete(token);
    try { fs.rmSync(meta.zipPath, { force: true }); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
  }

  const id = info.manifest.id;
  const previous = Registry.get(userPluginsDir, id);
  let settings;
  let switched = false;
  try {
    if (info.isUpgrade && opts.beforeReplace) await opts.beforeReplace(id);
    settings = opts.snapshotSettings?.(id);
    Registry.markInstalled(userPluginsDir, {
      id, version: info.manifest.version, dir: destDir,
      receipt: {
        source: meta.slug ? 'platform' : 'local',
        sha256: meta.sha256, signature: info.manifest.signature.state,
      },
      rollback: info.existing ? {
        ...info.existing, settings,
        receipt: previous?.version === info.existing.version && previous.dir &&
          path.resolve(userPluginsDir, previous.dir) === path.resolve(info.existing.dir) ? previous.receipt : null,
      } : null,
      pendingActivation: opts.verifyInstalled ? { previous, settings } : null,
    });
    switched = true;
    if (opts.verifyInstalled) {
      await opts.verifyInstalled(id, destDir);
      Registry.finalize(userPluginsDir, id);
    }
  } catch (error) {
    try {
      if (switched) {
        if (opts.beforeReplace) await opts.beforeReplace(id);
        if (settings !== undefined) opts.restoreSettings(id, settings);
        Registry.restore(userPluginsDir, id, previous);
      }
      if (opts.reload) await opts.reload(id, info.existing?.dir);
      fs.rmSync(destDir, { recursive: true, force: true });
    } catch (rollbackError) {
      return { ok: false, code: 'ROLLBACK_FAILED', error: String(rollbackError.message || rollbackError) };
    }
    return { ok: false, code: 'INSTALL_FAILED', error: String(error.message || error) };
  }

  return {
    ok: true,
    id: info.manifest.id,
    name: info.manifest.name,
    version: info.manifest.version,
    dir: destDir,
    isUpgrade: info.isUpgrade,
    upgradedFrom: info.existing ? info.existing.version : null,
    fileCount: info.fileCount,
    backupDir: info.existing?.dir || null,
  };
}

// The renderer can only select the recorded previous version, never a filesystem path.
async function rollback(opts) {
  const { id, userPluginsDir: root, expectedVersion } = opts;
  const current = Registry.get(root, id);
  const target = current?.rollback;
  if (!target || current.removed || current.pendingActivation || target.version !== expectedVersion) {
    return { ok: false, code: 'NO_ROLLBACK' };
  }
  const dir = path.resolve(root, target.dir);
  const inside = (parent, child) => child.startsWith(parent + path.sep);
  if (!inside(path.resolve(root), dir) || !inside(fs.realpathSync(root), fs.realpathSync(dir))) {
    return { ok: false, code: 'INVALID_BACKUP' };
  }
  const manifest = readInstalledManifest(dir);
  if (!manifest || manifest.id !== id || manifest.version !== target.version ||
      (manifest.appVersionRange && !semver.satisfies(opts.appVersion, manifest.appVersionRange, { includePrerelease: true }))) {
    return { ok: false, code: 'INVALID_BACKUP' };
  }
  const settings = opts.snapshotSettings(id);
  await opts.beforeReplace(id);
  try {
    Registry.markInstalled(root, {
      id, version: target.version, dir,
      pendingActivation: { previous: current, settings },
      receipt: target.receipt,
      rollback: { version: current.version, dir: current.dir, settings, receipt: current.receipt },
    });
    if (target.settings !== undefined) opts.restoreSettings(id, target.settings);
    await opts.verifyInstalled(id, dir);
    Registry.finalize(root, id);
    return { ok: true, id, version: target.version };
  } catch (error) {
    await opts.beforeReplace(id);
    opts.restoreSettings(id, settings);
    Registry.restore(root, id, current);
    await opts.reload(id, path.resolve(root, current.dir));
    return { ok: false, code: 'ROLLBACK_FAILED', error: error.message };
  }
}

/** 卸载已安装插件：先由调用方 quiesce 运行时，再把目录移到 .trash。 */
function remove(opts) {
  const { userPluginsDir, id } = opts || {};
  if (!userPluginsDir || !id) return { ok: false, error: '缺少插件目录或 id' };
  const found = listInstalled(userPluginsDir).find((p) => p.id === id);
  if (!found) {
    Registry.markRemoved(userPluginsDir, id, '');
    return { ok: true, id, removed: true };
  }
  // 先写 tombstone：即使目录被占用、移动失败，重新扫描也不会再加载它。
  Registry.markRemoved(userPluginsDir, id, found.dir);
  const trashDir = ensureDir(path.join(userPluginsDir, '.trash'));
  const dest = path.join(trashDir, id + '-' + Date.now());
  try {
    movePath(found.dir, dest);
    return { ok: true, id, trashedTo: dest };
  } catch (e) {
    return {
      ok: true,
      id,
      removed: true,
      residual: found.dir,
      warning: '插件已标记为卸载，但文件仍被占用；重启后会尝试清理：' + String((e && e.message) || e),
    };
  }
}

/** 启动时清理已卸载插件的 .trash；失败（文件占用）不阻塞启动。 */
function cleanupTrash(userPluginsDir) {
  const trash = path.join(String(userPluginsDir || ''), '.trash');
  let entries = [];
  try { entries = fs.readdirSync(trash, { withFileTypes: true }); } catch (e) { return; }
  for (const ent of entries) {
    try { fs.rmSync(path.join(trash, ent.name), { recursive: true, force: true }); } catch (e) { /* Optional cleanup or cache access. */ }
  }
}

/** 放弃一次待安装的下载 */
function discard(token) {
  const meta = pending.get(token);
  if (!meta) return { ok: false, error: '记录不存在' };
  pending.delete(token);
  try { fs.rmSync(meta.zipPath, { force: true }); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
  return { ok: true };
}

module.exports = { download, importLocal, inspect, install, rollback, remove, discard, cleanupTrash, listInstalled, MAX_DOWNLOAD_BYTES, MAX_UNPACKED_BYTES };
