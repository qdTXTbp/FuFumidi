'use strict';

// Keep the on-disk folder as the singer ID. Only a verified release may also
// satisfy a catalogue entry. Never trust a receipt supplied inside an import.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { crc32 } = require('node:zlib');
const legacy = require('./diffsinger-legacy-imports.json');
const receiptName = '.fufumidi-release';

const digest = rows => createHash('sha256').update(JSON.stringify(rows)).digest('hex');

async function archiveRelease(bytes, registry) {
  const candidates = registry.filter(item => item.size === bytes.length);
  if (!candidates.length) return '';
  const hash = createHash('sha256');
  const chunk = 4 * 1024 * 1024;
  for (let i = 0; i < bytes.length; i += chunk) {
    hash.update(bytes.subarray(i, i + chunk));
    if (i + chunk < bytes.length) await new Promise(resolve => setImmediate(resolve));
  }
  const sha = hash.digest('hex');
  return candidates.some(item => item.sha256 === sha) ? sha : '';
}

function writeReceipt(dir, source, archive = '') {
  fs.writeFileSync(path.join(dir, receiptName), JSON.stringify({ source, archive }), { flag:'wx' });
}

function receipt(dir) {
  const file = path.join(dir, receiptName);
  try {
    const st = fs.lstatSync(file, {throwIfNoEntry:false});
    if (!st) return null;
    if (st.isFile() && st.size <= 512) {
      const row = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (['download','import'].includes(row?.source) && typeof row.archive === 'string') return row;
    }
  } catch { /* Malformed receipts do not fall back to matching folder names. */ }
  return {};
}

function sourceFor(dir, item) {
  if (!dir) return '';
  return receipt(dir)?.source || (managedName(path.basename(dir)) === item.dirName ? 'legacy' : 'import');
}

function bankDirectories(root) {
  let folders;
  try { folders = fs.readdirSync(root, {withFileTypes:true}); }
  catch { return []; }
  return folders.filter(d => d.isDirectory() && !d.name.startsWith('.'))
    .map(d => path.join(root,d.name))
    .filter(dir => fs.existsSync(path.join(dir,'dsconfig.yaml')))
    .sort((a,b) => a.localeCompare(b,'en',{numeric:true}));
}

// Older manual imports have no receipt. The table contains only metadata
// from SHA-256-verified ZIPs. Gate the expensive pass on all relative names
// and lengths, then check every file against the ZIP central directory CRCs.
// This is a migration hint, never a substitute for download verification.
const verified = new Map();
async function verifyFiles(dir, files) {
  const rows = [];
  for (const [name,size] of files) {
    let crc = 0;
    for await (const block of fs.createReadStream(path.join(dir,name), {highWaterMark:1024*1024})) {
      crc = crc32(block,crc);
    }
    rows.push([name,size,crc]);
  }
  return digest(rows);
}

async function legacyArchive(dir, profiles = legacy) {
  const files = [];
  function scan(folder,depth) {
    if (depth > 5) return false;
    for (const entry of fs.readdirSync(folder,{withFileTypes:true})) {
      if (!depth && entry.name === receiptName) continue;
      const file = path.join(folder,entry.name);
      if (entry.isDirectory()) {
        if (!scan(file,depth+1)) return false;
      } else {
        if (!entry.isFile() || files.length >= 128) return false;
        const st = fs.lstatSync(file);
        const name = path.relative(dir,file).split(path.sep).join('/');
        files.push([name,st.size,st.mtimeMs,st.ctimeMs,st.ino]);
      }
    }
    return true;
  }
  try {
    if (!scan(dir,0)) return '';
    files.sort((a,b)=>a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    const layout = digest(files.map(([name,size])=>[name,size]));
    const profile = profiles.find(p=>p.layout === layout);
    if (!profile) return '';
    const key = digest(files);
    if (verified.get(dir)?.key !== key) verified.set(dir,{key, result:verifyFiles(dir,files)});
    return await verified.get(dir).result === profile.contents ? profile.archive : '';
  } catch {
    verified.delete(dir);
    return '';
  }
}

const managedName = name => name.replace(/_\d+$/, '');
async function catalogFolders(root, runtime, {registry,status}) {
  const byArchive = new Map(registry.map(row=>[row.sha256,row]));
  const byName = new Map(registry.map(row=>[row.dirName,row]));
  const result = new Map();
  for (const dir of bankDirectories(root)) {
    const stamp = receipt(dir);
    const name = path.basename(dir);
    // Pre-receipt downloads use the original installer naming convention.
    // New imports, including unrelated same-name folders, cannot claim it.
    let item = !stamp && (byName.get(name) || byName.get(managedName(name)));
    if (!item) {
      const archive = stamp?.archive || (!stamp || stamp.source === 'import' ? await legacyArchive(dir) : '');
      item = archive && byArchive.get(archive);
    }
    if (!item) continue;
    const current = result.get(item.dirName);
    if (current) {
      const previous = status(item,current,runtime);
      const next = status(item,dir,runtime);
      if (previous.installed && (!next.installed || sourceFor(current,item) !== 'import' || stamp?.source !== 'download')) continue;
      if (!previous.installed && !next.installed && previous.transferSize <= next.transferSize) continue;
    }
    result.set(item.dirName,dir);
  }
  return result;
}

module.exports = { archiveRelease, bankDirectories, catalogFolders, legacyArchive, receiptName, sourceFor, writeReceipt };
