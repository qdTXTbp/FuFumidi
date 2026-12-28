// 生成翻唱模型目录快照（RVC 模型目录）：ModelScope 两个社区仓库 → main/rvc-catalog.json
//
//   node scripts/build-rvc-catalog.js
//
// 这里只列出供手动浏览的条目。已收录的直装版本由 build-rvc-modelscope.cjs
// 单独固定版本、大小及校验值，在线目录无权改变这些值。
//
// 仓库结构（实测 2026-10-10）：
//   RVC  48k（新版）/原神/{中文|英语|日语|韩语}/角色/角色.pth + 同名目录里的 added_*.index
//        40k（旧版）/作品/角色/xx.pth            ← 这一层没有语言目录
//   DDSP 原神|星穹铁道/.../*.sf_pkg              ← SVC-Fusion 专用封装，本轮不接
'use strict';
const fs = require('fs');
const path = require('path');
const community = require('../main/rvc-community');

const REPOS = [
  {
    key: 'rvc',
    ns: 'aihobbyist',
    name: 'RVC_Model_Collection',
    engine: 'rvc',
    site: 'https://www.modelscope.cn/models/aihobbyist/RVC_Model_Collection',
    license: 'CC-BY-NC-4.0',
    commercial: false,
    credits: ['红血球AE3803', '白菜工厂1145号员工', 'YSJS有所建树', '小虫哥_', 'prts.wiki'],
  },
  {
    // 只登记、不接入：.sf_pkg 是 SVC-Fusion 的专用封装（README 明说需配合 SVC-Fusion 使用）
    key: 'ddsp',
    ns: 'aihobbyist',
    name: 'ACG-DDSP-Model',
    engine: 'ddsp',
    site: 'https://www.modelscope.cn/models/aihobbyist/ACG-DDSP-Model',
    license: 'CC-BY-NC-4.0',
    commercial: false,
    credits: ['红血球AE3803'],
    supported: false,
  },
];

const LANGS = ['中文', '日语', '英语', '韩语'];
const UNKNOWN_LANG = '未标语言';

async function fetchJson(url) {
  const r = await fetch(url, { headers: { 'user-agent': 'FuFumidi' } });
  if (!r.ok) throw new Error(url + ' → HTTP ' + r.status);
  return r.json();
}

/** DDSP 的旧索引不参与 RVC 搜索或下载。 */
async function fileTree(repo) {
  if (repo.key === 'rvc') return community.readTree(fetchJson);
  const url = `https://www.modelscope.cn/api/v1/models/${repo.ns}/${repo.name}/repo/files?Revision=master&Recursive=True`;
  const files = (await fetchJson(url))?.Data?.Files;
  if (!Array.isArray(files) || !files.length || files.length >= 3000) throw new Error('DDSP 目录不完整');
  return files.filter(f => f.Type === 'blob');
}
/** DDSP（.sf_pkg，本轮只登记不接入） */
function buildDdsp(files) {
  const out = [];
  for (const f of files) {
    if (!/\.sf_pkg$/i.test(f.Name)) continue;
    const parts = f.Path.split('/');
    const work = parts[0] || '';
    const group = parts.length > 2 ? parts[parts.length - 2] : '';
    out.push({
      id: 'ddsp:' + f.Path,
      name: f.Name.replace(/\.sf_pkg$/i, ''),
      work, group, lang: UNKNOWN_LANG, sr: 0, gen: '.sf_pkg',
      engine: 'ddsp', supported: false,
      pth: f.Path, pthSize: f.Size || 0, index: '', indexSize: 0,
    });
  }
  return out;
}

async function main() {
  const models = [];
  const repos = [];
  for (const repo of REPOS) {
    // Leave the last complete snapshot untouched if either repository fails.
    const files = await fileTree(repo);
    const list = repo.key === 'rvc' ? community.buildRows(files) : buildDdsp(files);
    for (const m of list) models.push({ ...m, repo: repo.key });
    repos.push({
      key: repo.key, engine: repo.engine, name: repo.name, site: repo.site,
      license: repo.license, commercial: repo.commercial, credits: repo.credits,
      supported: repo.supported !== false, count: list.length,
    });
    console.log('[rvc-catalog] ' + repo.name + '：' + list.length + ' 个模型');
  }
  const langs = [];
  for (const l of LANGS) if (models.some((m) => m.lang === l)) langs.push(l);
  if (models.some((m) => m.lang === UNKNOWN_LANG)) langs.push(UNKNOWN_LANG);
  const works = [...new Set(models.map((m) => m.work).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh'));
  const catalog = {
    generated: new Date().toISOString(),
    note: '目录只做索引，不含权重。CC-BY-NC-4.0：禁止商用，必须署名训练者。',
    repos, langs, works, models,
  };
  const dest = path.join(__dirname, '..', 'main', 'rvc-catalog.json');
  fs.writeFileSync(dest, JSON.stringify(catalog), 'utf8');
  const kb = (fs.statSync(dest).size / 1024).toFixed(0);
  console.log('[rvc-catalog] → ' + dest + '（' + models.length + ' 个模型，' + kb + ' KB）');
}

main().catch((e) => { console.error(e); process.exit(1); });
