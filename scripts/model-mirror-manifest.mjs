#!/usr/bin/env node
// 生成「自托管模型仓库」的模型包资产清单（供上传到国内 CNB / 国外 GitHub 两端使用）。
//
// 用法：
//   node scripts/model-mirror-manifest.mjs                       # 写到 docs/model-mirror-manifest.json
//   node scripts/model-mirror-manifest.mjs --out <path>          # 写到指定文件
//   node scripts/model-mirror-manifest.mjs --print               # 只打印摘要
//
// 约定（见 docs/DOWNLOADS.md §2.5 与 main/model-sources.js）：
//   · 国内：CNB   FuFuCloud-mirror/Models
//   · 国外：GitHub monologue82/Models
//   · 模型包统一 Release 标签 `model-packs-v1`，资产名 = <packId>__<包内相对路径，/ → __>
// 每条记录给出 asset / size / sha256 / 原上游 sourceUrl 与双端下载地址，
// 上传脚本按 domestic / international 两个 URL 逐个 PUT 即可。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MS = require(path.join(ROOT, 'main', 'model-sources.js'));
const packs = require(path.join(ROOT, 'main', 'model-packs.js'));

const args = process.argv.slice(2);
const printOnly = args.includes('--print');
const outIdx = args.indexOf('--out');
const outFile = outIdx >= 0 && args[outIdx + 1]
  ? path.resolve(args[outIdx + 1])
  : path.join(ROOT, 'docs', 'model-mirror-manifest.json');

const entries = [];
for (const spec of Object.values(packs.registry)) {
  for (const part of spec.components) {
    if (!part || !part.path || !part.url) continue;
    const asset = MS.packAssetName(spec.id, part.path);
    entries.push({
      packId: spec.id,
      kind: spec.kind || '',
      path: part.path,
      tag: MS.PACKS_TAG,
      asset,
      size: part.size || 0,
      sha256: part.sha256 || '',
      sourceUrl: part.url,
      domestic: MS.cnbReleaseUrl(MS.PACKS_TAG, asset),
      international: MS.githubReleaseUrl(MS.PACKS_TAG, asset),
    });
  }
}
entries.sort((a, b) => a.packId.localeCompare(b.packId) || a.path.localeCompare(b.path));

const byPack = new Map();
let totalBytes = 0;
for (const e of entries) {
  byPack.set(e.packId, (byPack.get(e.packId) || 0) + 1);
  totalBytes += e.size;
}
const manifest = {
  generatedAt: new Date().toISOString(),
  repos: {
    domestic: { provider: 'cnb', repo: MS.MODELS_REPO.cnb, prefix: 'https://cnb.cool/' + MS.MODELS_REPO.cnb + '/' },
    international: { provider: 'github', repo: MS.MODELS_REPO.github, prefix: 'https://github.com/' + MS.MODELS_REPO.github + '/' },
  },
  packsTag: MS.PACKS_TAG,
  assetPattern: '<packId>__<path with "/" replaced by "__">',
  packs: Object.fromEntries([...byPack.entries()].sort(([a], [b]) => a.localeCompare(b))),
  count: entries.length,
  totalBytes,
  entries,
};

if (!printOnly) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(manifest, null, 1) + '\n', 'utf8');
  console.log('已写出 ' + path.relative(ROOT, outFile));
}
console.log('模型包 ' + byPack.size + ' 个 · 资产 ' + entries.length + ' 份 · 合计 ' + (totalBytes / 1048576).toFixed(1) + ' MiB');
console.log('  国内：' + manifest.repos.domestic.prefix + '-/releases/download/' + MS.PACKS_TAG + '/<asset>');
console.log('  国外：' + manifest.repos.international.prefix + 'releases/download/' + MS.PACKS_TAG + '/<asset>');
