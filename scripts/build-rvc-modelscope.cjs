'use strict';

// Explicit build-time opt-in: query the reviewed revision and check only short
// binary headers (no unpickling, model loading, audio or weight files on disk).
// node scripts/build-rvc-modelscope.cjs --verify-upstream [--check]
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');

const repo = 'aihobbyist/RVC_Model_Collection';
const revision = 'caa8496bb4db1f176aab70fb2e7f1a07cf9193ce';
const source = 'https://www.modelscope.cn/models/' + repo;
const api = 'https://www.modelscope.cn/api/v1/models/' + repo + '/repo/files';
const target = path.join(__dirname, '../main/rvc-modelscope.json');
const roots = [
  ...['中文','日语','英语','韩语'].map(lang => ({ root:'48k（新版）/原神/' + lang, family:'原神', lang, sr:48000 })),
  ...['中文','日语','英语'].map(lang => ({ root:'48k（新版）/星铁/' + lang, family:'崩坏：星穹铁道', lang, sr:48000 })),
  { root:'48k（新版）/崩三/中文', family:'崩坏3', lang:'中文', sr:48000 },
  { root:'40k（旧版）/绝区零（已更新1.0）', family:'绝区零', lang:'未标语言', sr:40000 },
];
const pathToken = name => typeof name === 'string' && name.length > 0 &&
  !/[\/\\\x00-\x1f]/.test(name) && name !== '.' && name !== '..';

function pairs(group, files) {
  // Recursive listing at the repo root stops at 3000 entries. Scope each
  // query to a single work/language, then accept an exact sibling pair only.
  assert.ok(Array.isArray(files) && files.length > 0 && files.length < 3000, 'Incomplete tree ' + group.root);
  const folders = new Map();
  for (const file of files) {
    if (file.Type !== 'blob' || !file.Path.startsWith(group.root + '/') || !/\.(pth|index)$/i.test(file.Name)) continue;
    const parts = file.Path.slice(group.root.length + 1).split('/');
    if (parts.length !== 2 || !parts.every(pathToken) || parts[1] !== file.Name) continue;
    const [character] = parts;
    if (!folders.has(character)) folders.set(character, []);
    folders.get(character).push(file);
  }
  const voices = [];
  for (const character of [...folders.keys()].sort()) {
    const folder = folders.get(character);
    if (folder.length !== 2 || !folder.every(f => !f.InCheck && String(f.Mode) === '33188' &&
      /^[a-f0-9]{64}$/.test(f.Sha256) && Number.isSafeInteger(f.Size) && f.Size > 0)) continue;
    const model = folder.find(f => f.Name.endsWith('.pth'));
    const index = folder.find(f => /^added_IVF\d+_Flat_nprobe_1_.+_v2\.index$/.test(f.Name));
    if (!model || !index) continue;
    if (group.sr === 48000 && model.Name !== character + '.pth') continue;
    if (group.sr === 40000 && !index.Name.endsWith('_1_' + model.Name.slice(0,-4) + '_v2.index')) continue;
    const info = f => ({ file:f.Name, size:f.Size, sha256:f.Sha256 });
    const key = group.root + '/' + character;
    const id = 'aih-' + createHash('sha256').update(key).digest('hex').slice(0,20);
    voices.push({ id, character, model:info(model), index:info(index) });
  }
  assert.ok(voices.length, 'No complete pairs in ' + group.root);
  return { ...group, voices };
}

function checkHeader(bytes, sr, isModel) {
  if (isModel) {
    assert.equal(bytes.readUInt32LE(0), 0x04034b50);
    assert.ok(bytes.subarray(0,160).includes('/data.pkl'));
    const cfg = bytes.indexOf('config');
    const ver = bytes.indexOf('version',cfg);
    assert.ok(cfg > 0 && ver > cfg && bytes.subarray(cfg,ver).includes(sr / 1000 + 'k') &&
      bytes.subarray(cfg,ver).includes('f0') && bytes.subarray(ver,ver + 45).includes('v2'), 'Unexpected RVC metadata');
  } else {
    assert.ok(['IwFl','IxF2'].includes(bytes.subarray(0,4).toString('ascii')));
    assert.equal(bytes.readUInt32LE(4),768);
    assert.ok(bytes.readUInt32LE(8) > 0);
  }
}

async function probe(file, sr, model) {
  const size = model ? 62000 : 128;
  const url = source + '/resolve/' + revision + '/' + file.Path.split('/').map(encodeURIComponent).join('/');
  // Small Git (non-LFS) files return 200 even for a successful range.
  // Check their normal GET headers instead; cancel after the short prefix.
  const range = file.IsLFS;
  const res = await fetch(url, { signal:AbortSignal.timeout(20000), headers:range ? { Range:'bytes=0-' + (size-1) } : {} });
  const reader = res.body.getReader();
  try {
    assert.equal(res.status, range ? 206 : 200);
    if (range) assert.equal(res.headers.get('content-range'),'bytes 0-' + (size-1) + '/' + file.Size);
    else assert.equal(Number(res.headers.get('content-length')),file.Size);
    const bytes = Buffer.alloc(size);
    for (let n = 0; n < size;) {
      const { done, value } = await reader.read();
      assert.ok(!done, 'Incomplete response ' + file.Path);
      n += Buffer.from(value).copy(bytes,n);
    }
    checkHeader(bytes, sr, model);
  } finally { await reader.cancel(); }
}

async function generate(loadFiles, verify) {
  const groups = [], seen = new Set();
  for (const group of roots) {
    const files = await loadFiles(group.root);
    const byPath = new Map(files.map(f => [f.Path,f]));
    const section = pairs(group,files);
    const jobs = [];
    for (const voice of section.voices) {
      for (const item of [voice.model,voice.index]) {
        assert.ok(!seen.has(item.sha256), 'Duplicate file ' + item.file);
        seen.add(item.sha256);
        const file = byPath.get(group.root + '/' + voice.character + '/' + item.file);
        jobs.push(() => verify(file,group.sr,item === voice.model));
      }
    }
    let next = 0;
    await Promise.all(Array.from({length:4},async () => {
      while (next < jobs.length) await jobs[next++]();
    }));
    groups.push(section);
  }
  return {repo,revision,groups};
}

async function main() {
  assert.ok(process.argv.includes('--verify-upstream'),'Use --verify-upstream to run public range checks');
  const result = await generate(async root => {
    const url = api + '?Revision=' + revision + '&Recursive=True&Root=' + encodeURIComponent(root);
    const res = await fetch(url,{signal:AbortSignal.timeout(30000)});
    assert.equal(res.status,200);
    return (await res.json()).Data.Files;
  },async (...args) => {
    await probe(...args);
    await new Promise(resolve => setTimeout(resolve,120));
  });
  if (process.argv.includes('--check')) assert.deepEqual(result,require(target));
  else fs.writeFileSync(target,JSON.stringify(result,null,2) + '\n');
}
if (require.main === module) main().catch(e => { console.error(e); process.exitCode = 1; });
module.exports = { pairs, checkHeader, generate, repo, revision, roots };
