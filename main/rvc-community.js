'use strict';

// Read-only discovery. Only build-time pins in rvc-packs.js can install;
// neither master metadata nor a user cache can add a URL to the downloader.
const snapshot = require('./rvc-modelscope.json');
const endpoint = 'https://www.modelscope.cn/api/v1/models/aihobbyist/RVC_Model_Collection/repo/files';
const direct = new Map();
for (const { root, voices } of snapshot.groups) {
  for (const voice of voices) {
    const dir = root + '/' + voice.character;
    direct.set(dir + '/' + voice.model.file, voice);
  }
}

function browseOnly(row) {
  if (row?.engine !== 'rvc' || row.supported === false) return false;
  const pinned = direct.get(row.pth);
  if (!pinned) return true;
  // Keep a different upstream version at the same path. Older cached rows
  // have no fingerprints, so only compare the available file lengths there.
  return !!((row.pthSha256 && row.pthSha256 !== pinned.model.sha256) ||
    (row.indexSha256 && row.indexSha256 !== pinned.index.sha256) ||
    (row.pthSize && row.pthSize !== pinned.model.size) ||
    (row.indexSize && row.indexSize !== pinned.index.size));
}

async function readTree(fetchJson) {
  // The public API truncates global recursive listings at 3000 rows. List
  // versions then works, splitting a large work further by language if needed.
  const blobs = [], seen = new Set();
  async function visit(root, recursive) {
    if (seen.has(root) || seen.size >= 64) throw new Error('模型目录层级异常');
    seen.add(root);
    const prefix = root ? root + '/' : '';
    const query = async deep => {
      const url = endpoint + '?Revision=master&Recursive=' + (deep ? 'True' : 'False') +
        (root ? '&Root=' + encodeURIComponent(root) : '');
      const files = (await fetchJson(url))?.Data?.Files;
      if (!Array.isArray(files) || !files.length) throw new Error('未获取到有效的 RVC 模型目录');
      return files;
    };
    let files = await query(recursive);
    if (recursive && files.length >= 3000) {
      recursive = false;
      files = await query(false);
    }
    if (files.length >= 3000) throw new Error('模型目录不完整');
    for (const f of files) {
      if (typeof f?.Path !== 'string' || !f.Path.startsWith(prefix) || f.InCheck) continue;
      if (f.Type === 'blob') blobs.push(f);
      else if (!recursive && f.Type === 'tree' && f.Path === prefix + f.Name &&
        f.Name !== '.' && f.Name !== '..' && !/[\/\\]/.test(f.Name)) await visit(f.Path, Boolean(root));
    }
  }
  await visit('',false);
  return blobs;
}

function buildRows(files) {
  const folders = new Map();
  for (const f of files) {
    if (!/\.(pth|index)$/i.test(f.Name)) continue;
    const dir = f.Path.slice(0,f.Path.lastIndexOf('/'));
    if (!folders.has(dir)) folders.set(dir,{});
    const folder = folders.get(dir);
    if (/\.pth$/i.test(f.Name)) folder.model = f;
    else folder.index = f;
  }
  const rows = [];
  for (const [dir,{model,index}] of folders) {
    if (!model) continue;
    const parts = dir.split('/');
    const gen = parts[0];
    const lang = parts.length > 3 && ['中文','日语','英语','韩语'].includes(parts[2]) ? parts[2] : '未标语言';
    const sr = /40k/.test(gen) ? 40000 : /48k/.test(gen) ? 48000 : /32k/.test(gen) ? 32000 : 0;
    const row = {
      id:'rvc:' + dir, name:parts.at(-1), work:parts[1] || '', lang, sr, gen, engine:'rvc', repo:'rvc',
      pth:model.Path, pthSize:model.Size || 0, index:index?.Path || '', indexSize:index?.Size || 0,
    };
    // A changed fingerprint only marks a different version for browsing.
    // It is never handed to installation or to the voice registry.
    if (direct.has(row.pth)) {
      row.pthSha256 = model.Sha256;
      row.indexSha256 = index?.Sha256;
    }
    if (browseOnly(row)) rows.push(row);
  }
  if (!rows.length && ![...folders.values()].some(item => item.model)) throw new Error('未获取到有效的 RVC 模型目录');
  return rows;
}

module.exports = { readTree, buildRows, browseOnly };
