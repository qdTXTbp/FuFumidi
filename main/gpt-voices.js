'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { registry, profiles, repo } = require('./gpt-packs');

function regular(p, folder = false) {
  try {
    const stat = fs.lstatSync(p);
    if (stat.isSymbolicLink()) return null;
    return (folder ? stat.isDirectory() : stat.isFile() && stat.size > 0) ? stat : null;
  } catch { return null; }
}

function config(dir) {
  const file = path.join(dir, 'config.json');
  if ((regular(file)?.size || Infinity) > 512 * 1024) return {};
  try {
    const obj = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return obj && typeof obj === 'object' ? obj : {};
  } catch { return {}; }
}

const label = (s, fallback = '') => typeof s === 'string' ? s.trim().slice(0, 180) || fallback : fallback;

function fabricRoot(base) {
  if (typeof base !== 'string' || !path.isAbsolute(base) || /^[/\\]{2}/.test(base)) return null;
  if (!regular(base, true)) return null;
  const data = path.join(base, 'User_Data');
  if (!regular(data, true)) return null;
  const root = path.join(data, 'characters');
  return regular(root, true) ? root : null;
}

// Never load a checkpoint, run Fabric, read reference recordings or follow a
// path supplied inside a publisher's JSON. Only two known weight names count.
function listLocal(root, fabric = true) {
  if (!root || !regular(root, true)) return [];
  const rows = [];
  let names;
  try { names = fs.readdirSync(root, { withFileTypes: true }); } catch { return rows; }
  for (const item of names) {
    if (!item.isDirectory() || item.isSymbolicLink() || item.name.startsWith('.')) continue;
    const dir = path.join(root, item.name);
    const models = fabric ? path.join(dir, 'models') : dir;
    if (!regular(dir, true) || !regular(models, true)) continue;
    const meta = config(dir);
    const kind = meta.weight_info?.sovits;
    const first = regular(path.join(models, 'gpt.ckpt'));
    const second = regular(path.join(models, 'sovits.pth'));
    if (!first && !second && !meta.name) continue;
    const missing = [];
    if (!first) missing.push('GPT');
    if (!second) missing.push('SoVITS');
    rows.push({
      name: label(meta.name, label(meta.character, label(meta.speaker, item.name))),
      version: label(meta.version, label(kind?.version)),
      source: fabric ? 'Fabric' : 'FuFumidi',
      author: label(meta.author), language: label(meta.language, label(meta.reference_language)),
      license: label(meta.license), lora: !!kind?.lora, missing,
      bytes: (first?.size || 0) + (second?.size || 0), dir,
    });
  }
  return rows;
}

async function exportProfile(version, root, output, sha256File) {
  if (!Object.hasOwn(profiles, version)) throw Error('未知模型版本');
  const files = [];
  for (const key of profiles[version]) {
    const pack = registry[key];
    const base = path.join(root, pack.dest);
    for (const part of pack.components) {
      const source = path.join(base, part.path);
      if (!regular(base, true) || regular(source)?.size !== part.size ||
        !fs.realpathSync(source).startsWith(fs.realpathSync(base) + path.sep)) throw Error('请先补齐模型文件');
      files.push({ source, ...part });
    }
  }
  const target = path.join(output, 'GPT-SoVITS-' + version);
  if (fs.existsSync(target)) throw Error('此处已有同名文件夹');
  const stage = await fs.promises.mkdtemp(path.join(output, '.gsv-'));
  try {
    for (const file of files) {
      const dest = path.join(stage, 'GPT_SoVITS', 'pretrained_models', file.path);
      await fs.promises.mkdir(path.dirname(dest), { recursive: true });
      await fs.promises.copyFile(file.source, dest, fs.constants.COPYFILE_EXCL);
      if ((await sha256File(dest)).toLowerCase() !== file.sha256) throw Error('文件校验失败 · ' + file.path);
    }
    await fs.promises.rename(stage, target);
    return target;
  } finally {
    if (fs.existsSync(stage)) await fs.promises.rm(stage, { recursive: true, force: true });
  }
}

function register({ ipcMain, app, shell, dialog, BrowserWindow, modelsDir, sha256File, engineDir, paths }) {
  const runtime=require('./dialogue-runtime');
  // The path selected in the native picker remains local to this session.
  let selected;
  let exporting = false;
  const handles = new Map();
  function detect() {
    if (selected && fabricRoot(selected)) return selected;
    try {
      const shortcut = path.join(app.getPath('desktop'), 'vedio', 'GPT-SoVITS Fabric.lnk');
      const target = regular(shortcut) && shell.readShortcutLink(shortcut).target;
      if (target && path.basename(target).toLowerCase() === 'gpt-sovits-fabric.exe') {
        const folder = path.dirname(target);
        if (fabricRoot(folder)) return folder;
      }
    } catch { /* Non-Windows hosts can use the folder picker. */ }
    return '';
  }
  const getVoice=key=>handles.get(key);
  if (engineDir && paths) require('./dialogue').register({ipcMain,app,dialog,BrowserWindow,modelsDir,engineDir,paths,
    sha256File,detect,getVoice,config});
  ipcMain.handle('gpt:voices', async (_evt, choose) => {
    if (choose === true) {
      const picked = await dialog.showOpenDialog({ title: 'GPT-SoVITS Fabric', properties: ['openDirectory'] });
      if (picked.canceled) return { canceled: true };
      if (!fabricRoot(picked.filePaths[0])) return { error: '请选择含 User_Data/characters 的 Fabric 目录' };
      selected = picked.filePaths[0];
    }
    const fabric = detect();
    const local = listLocal(fabricRoot(fabric));
    local.push(...require('./gpt-character-packs').installed(modelsDir()));
    const old = path.join(modelsDir(), 'gpt-sovits');
    if (regular(old, true)) local.push(...listLocal(path.join(old, 'voices'), false));
    const rt=runtime.detectRuntime(fabric, modelsDir());
    const previous=new Map([...handles].map(([key,role])=>[role.resolved,key]));
    handles.clear();
    const voices=[];
    for (const {dir, checks, ...row} of local) {
      try {
        const resolved=fs.realpathSync(dir);
        const key=previous.get(resolved) || randomUUID();
        const role={ ...row, dir, resolved, checks };
        const usable=!!rt && !row.missing.length && !!runtime.profileFiles(fabric,modelsDir(),row.version,role);
        handles.set(key,role);
        voices.push({ ...row, key, usable });
      } catch { /* A role might be removed while its directory is being scanned. */ }
    }
    return { voices, profiles, repo, detected: !!fabric, runtime:{
      available:!!rt, device:rt?.device || '', versions:rt?.versions || [] } };
  });
  ipcMain.handle('gpt:reveal', async (_evt, key) => {
    const file = handles.get(key);
    if (!file || !regular(file.dir, true) || fs.realpathSync(file.dir) !== file.resolved) return false;
    shell.showItemInFolder(file.dir);
    return true;
  });
  ipcMain.handle('gpt:export', async (_evt, version) => {
    if (exporting || !Object.hasOwn(profiles, version)) return { ok: false, error: '无法导出' };
    exporting = true;
    try {
      const picked = await dialog.showOpenDialog({ title: 'GPT-SoVITS', properties: ['openDirectory','createDirectory'] });
      if (picked.canceled) return { canceled: true };
      const folder = await exportProfile(version, modelsDir(), picked.filePaths[0], sha256File);
      shell.showItemInFolder(folder);
      return { ok: true };
    } catch (err) { return { ok: false, error: String(err.message || err) }; }
    finally { exporting = false; }
  });
}

module.exports = { register, listLocal, exportProfile, fabricRoot };
