// ============================================================
// 翻唱模型（RVC）注册表：导入 / 列出 / 删除 / 目录
// ------------------------------------------------------------
//   · rvc-packs.js 为用户主动下载的固定校验清单。ModelScope 社区目录仅作索引。
//
//   · 导入三种形态：选文件夹（登记引用，不复制）/ 逐个选文件（复制到应用目录）/ 导入 zip（解压到应用目录）。
//     ★ 引用式导入**删除时只注销条目，不删用户的原文件** —— 那可能是他的下载目录。
//
// 每个模型一份 model.json（清单）。目录里的值只是候选，真正的 version/f0/采样率
// 由引擎加载权重后 probe 出来并回写（见 engine/engine_rvc.py probe）。
// ============================================================
'use strict';
const path = require('path');
const fs = require('fs');
const { StringDecoder } = require('node:string_decoder');
const Paths = require('./paths');
const RvcPacks = require('./rvc-packs');

/* ---------------- 目录与清单 ---------------- */
function rvcRoot() {
  return path.join(Paths.modelsDir(), 'rvc');
}
function catalogCacheFile() {
  return path.join(Paths.dataRoot(), 'rvc-catalog.json');
}
function modelsDir() {
  return Paths.modelsDir();
}

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; }
}
function writeJson(p, obj) {
  try { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(obj, null, 1), 'utf8'); return true; }
  catch (e) { return false; }
}
function hasFile(p) { try { return !!p && fs.statSync(p).isFile(); } catch (e) { return false; } }
function hasDir(p) { try { return !!p && fs.statSync(p).isDirectory(); } catch (e) { return false; } }
function readdir(dir) { try { return fs.readdirSync(dir); } catch (e) { return []; } }

const DEFAULTS = {
  // ★ 没有 filterRadius：上游当前版本已移除这个老参数（给了也是个点了没反应的旋钮）
  transpose: 0, indexRate: 0.3, rmsMixRate: 0.25,
  protect: 0.33, f0Method: 'rmvpe', chunkSec: 60, autoPredictF0: false,
};

/* ---------------- 识别：这一堆文件到底是什么模型 ---------------- */
/**
 * 文件级识别（**不加载权重**，所以只给候选值）。
 *   RVC  ：*.pth（+ 可选同目录 *.index）
 *   DDSP ：config.yaml + *.pt，仅作识别，避免误登记为 RVC。
 * ★ 采样率/版本这类只有加载才知道的东西，交给引擎 probe 回写；这里猜错了不致命。
 */
function detect(dir) {
  const files = readdir(dir);
  const all = [];
  for (const f of files) {
    const fp = path.join(dir, f);
    if (hasFile(fp)) all.push(f);
    else if (hasDir(fp)) for (const g of readdir(fp)) if (hasFile(path.join(fp, g))) all.push(f + '/' + g);
  }
  const pth = all.filter((f) => /\.pth$/i.test(f));
  const index = all.filter((f) => /\.index$/i.test(f));
  const pt = all.filter((f) => /\.pt$/i.test(f) && !/(^|\/)rmvpe\.pt$/i.test(f));
  const cfg = all.filter((f) => /(^|\/)(config|diffusion)\.ya?ml$/i.test(f));
  const manifest = readJson(path.join(dir, 'manifest.json'));
  if (manifest && manifest.engine) {
    return { engine: manifest.engine, files: manifest.files || {}, sr: manifest.sr || 0, version: manifest.version || '', from: 'manifest.json', all };
  }
  if (pth.length && all.some(f => /\.ckpt$/i.test(f)) && pth.every(f => /(^|\/)sovits[^/]*\.pth$/i.test(f))) {
    return { engine: 'gpt-sovits', files: {}, from: 'detect', all };
  }
  if (pth.length) {
    // 权重名里常带 sr（40k/48k/32k）—— 只当提示，probe 会校正
    const hint = /\b(32|40|48)k\b/i.exec(pth.join(' '));
    return { engine: 'rvc', files: { model: pth[0], index: index[0] || '' }, sr: hint ? parseInt(hint[1], 10) * 1000 : 0, version: '', from: 'detect', all };
  }
  if (cfg.length && pt.length) {
    return { engine: 'ddsp', files: { config: cfg[0], model: pt[0] }, sr: 0, version: '', from: 'detect', all };
  }
  if (pt.length) {
    return { engine: 'rvc', files: { model: pt[0], index: index[0] || '' }, sr: 0, version: '', from: 'detect', all };
  }
  return { engine: '', files: {}, sr: 0, version: '', from: 'detect', all };
}

/** 清单里的文件是否都还在（引用式导入的源目录可能被用户删掉） */
function fileState(m) {
  const dir = m.dir || '';
  const missing = [];
  let size = 0;
  for (const v of Object.values(m.files || {})) {
    if (!v) continue;
    const abs = path.isAbsolute(String(v)) ? String(v) : path.join(dir, String(v));
    if (hasFile(abs)) { try { size += fs.statSync(abs).size; } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } } }
    else missing.push(v);
  }
  return { size, missing };
}

// A model is managed only if we created a direct child of the registry.
// Folder imports always stay references, even inside the same models tree.
function entry(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}
function registryRoot(create = false) {
  const root = rvcRoot();
  if (entry(modelsDir())?.isSymbolicLink() || entry(root)?.isSymbolicLink()) throw new Error('模型目录不能是链接');
  if (create) fs.mkdirSync(root, { recursive: true });
  return root;
}
function managedDir(dir) {
  const root = registryRoot();
  return path.relative(root, path.dirname(dir)) === '' && entry(dir)?.isDirectory() &&
    path.relative(fs.realpathSync(root), path.dirname(fs.realpathSync(dir))) === '';
}
function readIndex() {
  const file = path.join(registryRoot(), 'index.json');
  const stat = entry(file);
  if (!stat) return { models: {} };
  const data = stat.isFile() && readJson(file);
  if (!data || typeof data.models !== 'object' || !data.models || Array.isArray(data.models)) {
    throw new Error('无法读取翻唱模型索引，请检查文件后重试');
  }
  return data;
}
function writeRegistry(file, data) {
  const stat = entry(file);
  if (stat && !stat.isFile()) throw new Error('模型清单不能是链接');
  const temp = file + '.' + require('node:crypto').randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 1), { flag: 'wx' });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}
// The Python loader discovers files by extension. A second .index or .pth
// could shadow a pinned pair even if the two expected files still hash OK.
// Keep listing cheap: verify metadata here, bytes at probe and conversion.
const INVALID_DOWNLOAD = '音色权重或索引缺失、已更改，请移除该音色后重新下载';
function matchesDownload(m, dir, spec) {
  const [model, index] = spec.components;
  if (m.source !== 'files' || m.id !== spec.id || m.catalogId !== spec.id ||
      path.basename(dir) !== spec.id || m.engine !== 'rvc' ||
      m.files?.model !== model.path || m.sha256 !== model.sha256 ||
      (m.files.index || '') !== (index?.path || '') || m.indexSha256 !== index?.sha256 ||
      (spec.termsRequired && (m.revision !== spec.revision || !Date.parse(m.termsAcceptedAt)))) return false;
  try {
    const expected = new Set(spec.components.map(p => p.path));
    if (fs.readdirSync(dir, { withFileTypes:true }).some(file =>
      !file.isFile() || (/\.(?:pth|pt|index)$/i.test(file.name) && !expected.has(file.name)))) return false;
    return spec.components.every(p => {
      const st = entry(path.join(dir, p.path));
      return st?.isFile() && st.size === p.size;
    });
  } catch { return false; }
}
function row(m, dir, external) {
  const spec = !external && m.catalogId && RvcPacks.packs.find(s => s.kind === 'voice' && s.id === m.catalogId);
  const invalidDownload = !!spec && !matchesDownload(m, dir, spec);
  const files = spec ? { model:spec.components[0].path, index:spec.components[1]?.path || '' } : m.files;
  const st = fileState({ files, dir });
  return { ...m, dir, external, size: st.size, missing: st.missing, invalidDownload,
    ready: !st.missing.length && !!m.engine && !m.invalidWeights && !invalidDownload };
}

/* ---------------- 列出 ---------------- */
function list() {
  const root = registryRoot();
  let idx;
  try { idx = readIndex(); } catch { idx = { models: {} }; } // Keep managed models visible if the reference index is unreadable.
  const out = [];
  for (const name of readdir(root)) {
    const dir = path.join(root, name);
    const manifest = path.join(dir, 'model.json');
    if (!managedDir(dir) || !entry(manifest)?.isFile()) continue;
    const m = readJson(manifest);
    if (!m || !m.id) continue;
    // Older folder imports could leave a manifest inside a user's source.
    // Unregister these in index.json without rewriting/deleting that folder.
    const external = m.source !== 'files' && m.source !== 'zip';
    if (external && (idx.hiddenFolders?.includes(name) || Object.hasOwn(idx.models, m.id))) continue;
    out.push(row(m, dir, external));
  }
  for (const [id, m] of Object.entries(idx.models)) {
    if (!m?.dir || id !== m.id || out.some(x => x.id === id)) continue;
    out.push(row(m, m.dir, true));
  }
  out.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh'));
  return out;
}

function find(id) {
  return list().find((m) => m.id === id) || null;
}

// Hand the worker the application's pinned hashes, never values supplied by
// the renderer or mutable local metadata. No model bytes on the UI thread.
function downloadPins(ids) {
  const selected = new Set(ids);
  const pins = {};
  for (const spec of RvcPacks.packs) {
    if (spec.kind !== 'voice' || !selected.has(spec.id)) continue;
    const dir = path.join(registryRoot(), spec.id);
    const file = path.join(dir, 'model.json');
    if (!managedDir(dir) || !entry(file)?.isFile()) continue;
    const m = readJson(file);
    if (!m?.catalogId) continue; // Independently imported voice with the same name.
    if (!matchesDownload(m, dir, spec)) throw new Error(spec.name + ' · ' + INVALID_DOWNLOAD);
    pins[spec.id] = Object.fromEntries(spec.components.map(p => [p.path, p.sha256]));
  }
  return pins;
}

/* ---------------- 导入 ---------------- */
function slug(s) {
  const base = String(s || '').trim().replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/\s+/g, '_').slice(0, 60).replace(/[. ]+$/, '');
  return !base || /^(?:__proto__|index\.json|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(base) ? 'model' : base;
}
function uniqueId(base) {
  const root = registryRoot();
  // The encoder directory must never be owned by an individual voice.
  if (/^assets$/i.test(base)) base = 'assets-voice';
  const known = new Set(list().map(m => m.id));
  let id = base, i = 2;
  while (entry(path.join(root, id)) || known.has(id)) id = base + '-' + (i++);
  return id;
}

function saveModel(model) {
  const root = registryRoot(true);
  const { external, ready, size, missing, invalidDownload, ...m } = model;
  if (external || m.source === 'folder') {
    const idx = readIndex();
    idx.models[m.id] = m;
    writeRegistry(path.join(root, 'index.json'), idx);
  } else {
    if (!managedDir(m.dir)) throw new Error('无效的模型目录');
    writeRegistry(path.join(m.dir, 'model.json'), m);
  }
}

/**
 * 导入一个文件夹：**登记引用，不复制**（每个角色权重 + index 近 180MB，复制一份纯属浪费磁盘）。
 * ★ 代价：删除时只注销条目，不动用户的原文件。
 */
function importFolder(dir, opts) {
  try { return registerFolder(dir, opts); }
  catch (e) { return { ok: false, error: e.message }; }
}

function registerFolder(dir, opts, zipId) {
  const o = opts || {};
  if (!hasDir(dir)) return { ok: false, error: '目录不存在：' + dir };
  let d = detect(dir);
  if (!d.engine && zipId) {
    const folders = readdir(dir).filter(name => entry(path.join(dir, name))?.isDirectory());
    if (folders.length === 1) {
      const folder = folders[0];
      d = detect(path.join(dir, folder));
      d.files = Object.fromEntries(Object.entries(d.files).map(([k, v]) => [k, v && path.join(folder, v)]));
    }
  }
  if (d.engine === 'gpt-sovits') return { ok: false, error: '请在 GPT-SoVITS 语音中导入此角色' };
  if (d.engine !== 'rvc' || !d.files.model) return { ok: false, error: '请选择 RVC 音色目录（.pth 或 .pt）' };
  const manifest = readJson(path.join(dir, 'manifest.json')) || {};
  const name = o.name || manifest.name || path.basename(dir);
  const m = {
    id: zipId || uniqueId(slug(o.id || manifest.id || name)),
    name,
    engine: d.engine,
    version: manifest.version || d.version || '',
    sr: Number(o.sr || manifest.sr || d.sr || 0) || 0,
    f0: manifest.f0 != null ? !!manifest.f0 : true,
    dir,
    files: o.files || manifest.files || d.files || {},
    defaults: { ...DEFAULTS, ...(manifest.defaults || {}), ...(o.defaults || {}) },
    source: zipId ? 'zip' : 'folder',
    lang: o.lang || manifest.lang || '',
    work: o.work || manifest.work || '',
    importedAt: new Date().toISOString(),
  };
  saveModel(m);
  return { ok: true, model: m, detected: d };
}

/** 逐个选文件 + 手填元数据：文件复制到 <模型目录>/rvc/<id>/ */
function importFiles(files, opts) {
  const o = opts || {};
  const picked = Object.entries(files || {}).filter(([, v]) => !!v);
  if (!picked.length) return { ok: false, error: '没有选中任何文件' };
  if (!/\.pth?$/i.test(files.model || '') || /^rmvpe\.pt$/i.test(path.basename(files.model)) ||
      (o.engine && o.engine !== 'rvc') || (files.config && /\.pt$/i.test(files.model))) {
    return { ok: false, error: '请选择 RVC 音色权重（.pth 或 .pt）' };
  }
  const root = registryRoot(true);
  const name = o.name || slug(path.basename(picked[0][1]).replace(/\.[^.]+$/, ''));
  const id = uniqueId(slug(o.id || name));
  const dest = path.join(root, id);
  let created = false;
  try {
    fs.mkdirSync(dest);
    created = true;
    const rel = {};
    for (const [k, src] of picked) {
      if (!hasFile(src)) throw new Error('缺文件：' + path.basename(src));
      const target = path.join(dest, path.basename(src));
      fs.copyFileSync(src, target, fs.constants.COPYFILE_EXCL);
      rel[k] = path.basename(src);
    }
    const m = {
      id, name,
      engine: 'rvc',
      version: o.version || '',
      sr: Number(o.sr || 0) || 0,
      f0: o.f0 !== false,
      dir: dest,
      files: rel,
      defaults: { ...DEFAULTS, ...(o.defaults || {}) },
      source: 'files',
      lang: o.lang || '', work: o.work || '',
      importedAt: new Date().toISOString(),
    };
    saveModel(m);
    return { ok: true, model: m };
  } catch (e) {
    if (created) discardOwned(dest);
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/** 导入 zip：解压到应用目录（散文件没有可引用的家），然后按文件夹那套识别 */
function importZip(zipPath, opts) {
  const o = opts || {};
  if (!hasFile(zipPath)) return { ok: false, error: '压缩包不存在：' + zipPath };
  let AdmZip;
  try { AdmZip = require('adm-zip'); } catch (e) { return { ok: false, error: '缺少 adm-zip' }; }
  const root = registryRoot(true);
  const base = slug(path.basename(zipPath).replace(/\.(zip|7z|rar)$/i, ''));
  const id = uniqueId(slug(o.id || base));
  const dest = path.join(root, id);
  let created = false;
  try {
    const z = new AdmZip(zipPath);
    fs.mkdirSync(dest);
    created = true;
    z.extractAllTo(dest, false);
    // Keep the directory and ID in sync with the Python model registry.
    const r = registerFolder(dest, { ...o, name: o.name || base }, id);
    if (!r.ok) throw new Error(r.error);
    return { ok: true, model: r.model };
  } catch (e) {
    if (created) discardOwned(dest);
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function discardOwned(dir) {
  if (!managedDir(dir)) throw new Error('无效的模型目录');
  function check(folder) {
    for (const name of fs.readdirSync(folder)) {
      const file = path.join(folder, name);
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) throw new Error('模型目录不能是链接');
      if (stat.isDirectory()) check(file);
    }
  }
  check(dir);
  fs.rmSync(dir, { recursive: true });
}

/** 只有应用复制或解压的目录可以物理删除。 */
function remove(id) {
  try {
    const m = find(id);
    if (!m) return { ok: false, error: 'not found' };
    if (m.external) {
      const idx = readIndex();
      delete idx.models[id];
      if (path.relative(registryRoot(), path.dirname(m.dir)) === '') {
        idx.hiddenFolders = [...new Set([...(idx.hiddenFolders || []), path.basename(m.dir)])];
      }
      writeRegistry(path.join(registryRoot(), 'index.json'), idx);
    } else {
      discardOwned(m.dir);
    }
    return { ok: true, removedPhysical: !m.external };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/* ---------------- 目录（ModelScope 索引快照） ---------------- */
function builtinCatalog() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'rvc-catalog.json'), 'utf8')); }
  catch (e) { return { generated: '', repos: [], langs: [], works: [], models: [] }; }
}
/** 内置快照 + 在线刷新过的缓存（缓存新就用缓存） */
function catalog() {
  const base = builtinCatalog();
  const cache = readJson(catalogCacheFile());
  const source = Array.isArray(cache?.models) && cache.generated > (base.generated || '') ? cache : base;
  const models = (source.models || []).filter(m => m?.engine === 'rvc' && m.supported !== false);
  return { generated: source.generated, refreshed: !!source.refreshed, models,
    langs: [...new Set(models.map(m => m.lang).filter(Boolean))],
    works: [...new Set(models.map(m => m.work).filter(Boolean))],
    repos: (base.repos || []).filter(r => r.engine === 'rvc').map(r => ({ ...r, count: models.length })) };
}
/** 在线刷新：重新拉文件树，写一份缓存到数据目录（失败不影响内置快照） */
async function refreshCatalog(net) {
  const url = 'https://www.modelscope.cn/api/v1/models/aihobbyist/RVC_Model_Collection/repo/files?Revision=master&Recursive=True';
  const body = await new Promise((resolve, reject) => {
    const req = net.request({ url, method: 'GET', headers: { 'user-agent': 'FuFumidi' } });
    let buf = '';
    const decoder = new StringDecoder('utf8');
    req.on('response', (res) => {
      res.on('data', (c) => { buf += decoder.write(c); });
      res.on('end', () => resolve(buf + decoder.end()));
    });
    req.on('error', reject);
    req.end();
  });
  const j = JSON.parse(body);
  const files = ((j && j.Data && j.Data.Files) || []).filter((f) => f.Type === 'blob');
  // 与 scripts/build-rvc-catalog.js 同一套规则（避免两处逻辑走偏）
  const byDir = new Map();
  for (const f of files) {
    if (!/\.pth$/i.test(f.Name)) continue;
    const dir = f.Path.split('/').slice(0, -1).join('/');
    if (!byDir.has(dir)) byDir.set(dir, { pth: f, index: null });
  }
  for (const f of files) {
    if (!/\.index$/i.test(f.Name)) continue;
    const e = byDir.get(f.Path.split('/').slice(0, -1).join('/'));
    if (e) e.index = f;
  }
  const LANGS = ['中文', '日语', '英语', '韩语'];
  const models = [];
  for (const [dir, e] of byDir) {
    const parts = dir.split('/');
    const gen = parts[0] || '';
    const sr = /40k/.test(gen) ? 40000 : /48k/.test(gen) ? 48000 : /32k/.test(gen) ? 32000 : 0;
    const hasLang = parts.length > 3 && LANGS.indexOf(parts[2]) >= 0;
    models.push({
      id: 'rvc:' + dir, name: parts[parts.length - 1] || '', work: parts[1] || '',
      lang: hasLang ? parts[2] : '未标语言', sr, gen, engine: 'rvc', repo: 'rvc',
      pth: e.pth.Path, pthSize: e.pth.Size || 0,
      index: e.index ? e.index.Path : '', indexSize: e.index ? e.index.Size || 0 : 0,
    });
  }
  if (!models.length) throw new Error('未获取到有效的 RVC 模型目录');
  const next = { generated: new Date().toISOString(), refreshed: true, models };
  if (!writeJson(catalogCacheFile(), next)) throw new Error('无法保存模型目录');
  return { ok: true, count: models.length, generated: next.generated };
}

/* ---------------- 给模型管理页的展示文案 ---------------- */
const ENGINE_LABEL = { rvc: 'RVC', ddsp: 'DDSP-SVC' };
function archLabel(m) {
  const eng = ENGINE_LABEL[m.engine] || (m.engine || '未知');
  const sr = m.sr ? (m.sr / 1000) + 'k' : '';
  return [eng, m.version, sr].filter(Boolean).join(' · ');
}
function useLabel(m) {
  const bits = [];
  if (m.work) bits.push(m.work);
  if (m.lang && m.lang !== '未标语言') bits.push(m.lang);
  return bits.join(' / ') || '翻唱音色（导入）';
}
function noteLabel(m) {
  if (m.invalidDownload) return INVALID_DOWNLOAD;
  if (m.invalidWeights) return '权重校验失败，请更换模型文件后重新校正。';
  if (!m.ready) return m.missing && m.missing.length ? ('缺文件：' + m.missing.join('、')) : '引擎未识别';
  if (m.engine === 'ddsp') return 'DDSP-SVC 尚未支持（.sf_pkg 是 SVC-Fusion 专用封装）';
  return m.external ? '引用式导入（源目录在应用外，删除只注销条目）' : '已导入';
}

/* ---------------- IPC ---------------- */
function registerRvcIpc({ ipcMain, BrowserWindow, path: _path, fs: _fs, dialog, shell, spawnEngine, engineEnv, net, sha256File }) {
  const downloads = RvcPacks.createDownloads({
    net, sha256File, registryRoot, managedDir, discardOwned, find, list,
    activate(spec, stage, dest) {
      const [part, index] = spec.components;
      const now = new Date().toISOString();
      // Activation is strictly a manifest write and a same-volume rename.
      // A model probe or FAISS lookup needs a subsequent explicit user action.
      const manifest = { id: spec.id, catalogId: spec.id, name: spec.name, source: 'files', dir: dest,
        lang: spec.lang, work: spec.family, engine: 'rvc', version: spec.version, sr: spec.sr, f0: spec.f0,
        files: { model: part.path, index: index?.path || '' }, defaults: { ...DEFAULTS, indexRate: index ? DEFAULTS.indexRate : 0 },
        license: spec.license, credit: spec.credit, sourceUrl: spec.source, sha256: part.sha256,
        termsUrl: spec.terms, importedAt: now,
        ...(index ? {indexSha256:index.sha256} : {}),
        ...(spec.termsRequired ? {termsAcceptedAt:now, author:spec.author,
          character:spec.character, revision:spec.revision} : {}) };
      writeRegistry(path.join(stage, 'model.json'), manifest);
      fs.renameSync(stage, dest);
    },
    broadcast(progress) {
      for (const win of BrowserWindow.getAllWindows()) {
        try {
          if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('rvc:downloadProgress', progress);
        } catch { /* A closed renderer must not cancel or invalidate the download. */ }
      }
    },
  });
  ipcMain.handle('rvc:download', async (_evt, id, accepted) => downloads.install(id, accepted));
  ipcMain.handle('rvc:cancelDownload', async (_evt, id) => downloads.cancel(id));
  ipcMain.handle('rvc:downloadStatus', async () => {
    try { return await downloads.status(); }
    catch (e) { return { ok: false, error: String(e.message || e) }; }
  });
  ipcMain.handle('rvc:list', async () => {
    try { return { ok: true, models: list(), root: rvcRoot() }; }
    catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  ipcMain.handle('rvc:catalog', async () => {
    try { return { ok: true, catalog: catalog() }; }
    catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  ipcMain.handle('rvc:refreshCatalog', async () => {
    try { return await refreshCatalog(net); }
    catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  ipcMain.handle('rvc:pickFolder', async (evt) => {
    const win = BrowserWindow.fromWebContents(evt.sender);
    const r = await dialog.showOpenDialog(win, { title: '选择模型目录（含 .pth 权重）', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    const dir = r.filePaths[0];
    const d = detect(dir);
    return { ok: true, dir, detected: d };
  });

  ipcMain.handle('rvc:pickFiles', async (evt) => {
    const win = BrowserWindow.fromWebContents(evt.sender);
    const r = await dialog.showOpenDialog(win, {
      title: '选择 RVC 音色权重与可选的 .index 索引',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'RVC', extensions: ['pth', 'pt', 'index'] }, { name: '全部文件', extensions: ['*'] }],
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    return { ok: true, files: r.filePaths };
  });

  ipcMain.handle('rvc:pickZip', async (evt) => {
    const win = BrowserWindow.fromWebContents(evt.sender);
    const r = await dialog.showOpenDialog(win, {
      title: '选择模型压缩包', properties: ['openFile'],
      filters: [{ name: '压缩包', extensions: ['zip'] }, { name: '全部文件', extensions: ['*'] }],
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    return { ok: true, path: r.filePaths[0] };
  });

  ipcMain.handle('rvc:importFolder', async (_e, dir, opts) => {
    try { return importFolder(dir, opts || {}); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('rvc:importFiles', async (_e, files, opts) => {
    try { return importFiles(files || {}, opts || {}); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('rvc:importZip', async (_e, p, opts) => {
    try { return importZip(p, opts || {}); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('rvc:remove', async (_e, id) => remove(id));

  /** probe：让引擎读权重，把真实的 version / f0 / 采样率回写清单 */
  ipcMain.handle('rvc:probe', async (_e, id) => {
    const m = find(id);
    if (!m) return { ok: false, error: '模型不存在：' + id };
    if (m.invalidDownload || (!m.external && m.catalogId && !(await downloads.verifyVoice(m)))) {
      return { ok:false, error:INVALID_DOWNLOAD };
    }
    return new Promise((resolve) => {
      let out = '';
      spawnEngine(['probe', '--model', String(m.dir)], {
        script: 'engine_rvc.py',
        timeoutMs: 5 * 60 * 1000,
        env: engineEnv({}),
        onLog: (line) => { out += line + '\n'; },
        onDone: (code, info) => {
          const res = info && info.result;
          try {
            // A delayed probe must not resurrect a removed or replaced model.
            const current = find(id);
            if (!current || current.dir !== m.dir || current.importedAt !== m.importedAt) {
              return resolve({ ok: false, error: '模型不存在：' + id });
            }
            if (!res?.ok) {
              if (res?.code === 'RVC_INVALID_WEIGHTS') saveModel({ ...current, invalidWeights: true });
              return resolve({ ok: false, code: res?.code, error: res?.error || out.slice(-400) || ('退出码 ' + code) });
            }
            const patch = {};
            for (const k of ['version', 'sr', 'f0', 'engine']) {
              if (res[k] != null && String(res[k]) !== String(current[k])) patch[k] = res[k];
            }
            if (Object.keys(patch).length || current.invalidWeights) {
              saveModel({ ...current, ...patch, invalidWeights: false });
            }
            resolve({ ok: true, model: find(id), patched: patch, raw: res });
          } catch (e) { resolve({ ok: false, error: e.message }); }
        },
        onError: (msg) => resolve({ ok: false, error: String(msg) }),
      });
    });
  });

  ipcMain.handle('rvc:openCatalogPage', async (_e, url) => {
    if (!RvcPacks.allowedPage(url)) return { ok: false, error: '未知的翻唱资源来源' };
    try { await shell.openExternal(url); return { ok: true }; }
    catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  return { list, find, importFolder, importFiles, importZip, remove, catalog, refreshCatalog };
}

module.exports = {
  rvcRoot, catalogCacheFile, modelsDir,
  list, find, detect, fileState, downloadPins,
  importFolder, importFiles, importZip, remove,
  catalog, refreshCatalog, builtinCatalog,
  archLabel, useLabel, noteLabel,
  registerRvcIpc,
};
