'use strict';

// Offline acceptance for the reviewed source directory. Only metadata and
// generated download specifications are read. No network, models or audio.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const sources = require('../frontend/src/core/voice_sources.json');
const gpt = require('../main/gpt-packs');
const roles = require('../main/gpt-characters.json');
const characters = require('../main/gpt-character-packs');
const voices = require('../main/gpt-voices');
const runtime = require('../main/dialogue-runtime');
const { packs } = require('../main/rvc-packs');
const catalog = require('../main/rvc-catalog.json');
const rvc = require('../main/rvc');
const hf = repo => 'https://huggingface.co/' + repo;
const forum = id => 'https://www.ai-hobbyist.com/thread-' + id + '-1-1.html';
const thread = id => 'https://www.ai-hobbyist.com/forum.php?mod=viewthread&tid=' + id;
const github = page => 'https://github.com/' + page;
const modelScope = repo => 'https://www.modelscope.cn/models/' + repo;
const linkOnly = {
  gpt: [
    ...[949,953,952,955,938,951,159914].map(forum), thread(964),
    hf('Skttttt/GPT-SoVITS-Miku-Nakano-V3'), hf('MomoyamaSawa/GPT-SoVITS_KusanagiNene'),
    modelScope('Richopera/Shorekeeper-zh-gpt-sovits-v2proplus'),
    'https://www.acgnai.top/resources', modelScope('aihobbyist/Anime_GPT-Sovits_Models'),
    hf('AI-Hobbyist/GPT-SoVits-V2-models'), hf('UnlimitedBurst/GPT-SoVITS/tree/main'),
  ],
  rvc: [
    forum(572), forum(472), thread(844), hf('ArkanDash/rvc-genshin-impact'),
    github('Hanazar-Games/RVC-voice-models/releases'), github('writE857/RVC_Models'),
    hf('EthanRhys/models'), hf('biggyg/Furina-English-RVC-v2-48k'),
    'https://new.voice-models.com/model/9FW', github('IAHispano/Applio'),
  ],
};
const unconfirmed = '请核对角色包授权';
const gptReviews = {
  'Moear/AzurLane-GPT-SoVITS-V5turbo': ['v5turbo', unconfirmed],
  'Moear/AzurLane-GPT-SoVITS-V5dev': ['v5dev', unconfirmed],
  'UmaDiffusion/uma-voice-gpt-sovits-v2': ['v2', 'CC BY-NC-SA-4.0'],
  'oumaerin/AnimeVoiceTutor-Azusa-v5turbo': ['v5turbo', unconfirmed],
  'Skttttt/GPT-SoVITS-Nino-Nakano': ['v2', unconfirmed],
  'lpkpaco/Bocchi-The-Rock-GPT-SoVITS-Models': ['v2ProPlus', 'CC BY-NC-SA-4.0', 3],
  'abbuibuibui/gojosatoru': ['v2Pro', 'APACHE-2.0'],
  'chenxin199305/Chobits-Chii-TTS-GPTSoVITS': ['v2Pro', 'CC BY-NC-SA-4.0'],
  'ildyrasm/HSR-Cyrene-GPT-SoVITS': ['v2Pro', 'CC BY-NC-4.0'],
  'Waterwzy/GPT-SoVITS-firefly-finetuning': ['v2ProPlus', 'AGPL-3.0'],
  'shiqianyan/TangYuGe-GPT-SoVITS-v2Pro': ['v2Pro', 'APACHE-2.0'],
};
const rvcReviews = {
  'Moear/AzurLane-RVC-v2': [50, /未声明许可/],
  'mrmocciai/genshin-impact': [48, /^MIT$/],
  'Cinnamomo/rvc_models': [9, /^CC BY-NC-SA 4\.0$/],
  ...Object.fromEntries(['phrolova-en','Yangyang','Denia','nanpiao'].map(id =>
    ['Richopera/' + id + '-rvc-v2', [1, /Richopera.*个人非商用.*署名/]])),
};

const aihRvc = modelScope('aihobbyist/RVC_Model_Collection');

test('all 26 speech and 18 conversion source pages survive indexing, including link-only entries', async () => {
  const { indexVoiceSources } = await import(pathToFileURL(path.resolve(__dirname, '../frontend/src/core/voice_sources.js')));
  for (const [type, reviews, count] of [['gpt',gptReviews,26], ['rvc',rvcReviews,18]]) {
    const rows = sources[type];
    const {items} = indexVoiceSources(rows);
    assert.equal(rows.length, count);
    assert.equal(items.length, count);
    assert.deepEqual(items.map(i => i.row.url).sort(),
      [...linkOnly[type], ...Object.keys(reviews).map(hf), ...(type === 'rvc' ? [aihRvc] : [])].sort());
    for (const { row, link } of items) {
      assert.ok(link && row.source && row.name && ['series','voices','indexes'].includes(row.kind));
      assert.doesNotMatch([row.notice,row.license].join(' '), /可商用|不限用途|可自由分发|免授权/);
      if (!linkOnly[type].includes(row.url)) continue;
      assert.ok(!row.packs?.length && !row.pack && !row.downloadable && !row.components, row.url);
      assert.ok(!packs.some(p => p.source === row.url));
      assert.doesNotMatch(row.notice || '', /支持直装|一键安装/);
    }
  }
});

function checkFiles(spec) {
  assert.equal(spec.size, spec.components.reduce((sum, c) => sum + c.size, 0));
  assert.ok(spec.components.length > 0);
  assert.equal(new Set(spec.components.map(c => c.path)).size, spec.components.length);
  for (const part of spec.components) {
    if (spec.source === aihRvc) {
      assert.match(spec.revision, /^[a-f0-9]{40}$/);
      assert.ok(part.url.startsWith(aihRvc + '/resolve/' + spec.revision + '/'));
      assert.doesNotMatch(part.url, /[?#]/);
    } else {
      assert.match(part.url, /^https:\/\/huggingface\.co\/[^/?#]+\/[^/?#]+\/resolve\/[a-f0-9]{40}\/[^?#]+$/);
    }
    assert.match(part.sha256, /^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(part.size) && part.size > 0);
    for (const name of [part.path, decodeURIComponent(part.url.split('/resolve/')[1])]) {
      assert.ok(!name.split('/').some(v => !v || v === '.' || v === '..' || /[:\\]/.test(v)));
      assert.match(name, /\.(?:json|bin|ckpt|pt|pth|index)$/);
    }
  }
}

test('13 speech packs map to exactly one reviewed page, version, license and ordered weight pair', () => {
  assert.equal(roles.length, 13);
  assert.deepEqual(sources.gpt.flatMap(row => row.packs || []).sort(), Object.keys(characters.registry).sort());
  for (const [repo, [version,license,count=1]] of Object.entries(gptReviews)) {
    const page = sources.gpt.find(row => row.url === hf(repo));
    assert.equal(page.packs.length, count);
    assert.equal(page.license, license);
    assert.ok(page.version.toLowerCase().replaceAll(' ','').split('/').includes(version.toLowerCase()));
    assert.ok(gpt.profiles[version]);
    for (const id of page.packs) {
      const c = roles.find(role => role.id === id);
      const pack = characters.registry[id];
      assert.match(id, /^gsv_voice_[a-z_]+$/);
      assert.deepEqual([c.repo,c.version,c.license], [repo,version,license]);
      assert.equal(c.lora, version.startsWith('v5'));
      assert.ok(pack.downloadable && pack.termsRequired && pack.note.includes(license));
      assert.equal(pack.repo, page.url);
      checkFiles(pack);
      assert.deepEqual(pack.components.map(p => p.path), ['gpt.ckpt','sovits.pth']);
      for (const [i,p] of pack.components.entries()) {
        const f = c.files[i];
        assert.equal(decodeURIComponent(p.url), page.url + '/resolve/' + c.revision + '/' + f.file);
        assert.ok(f.file.endsWith(path.extname(p.path)));
        assert.deepEqual([p.size,p.sha256], [f.size,f.sha256]);
      }
    }
  }
});

test('ModelScope supplies 1265 unique, versioned pairs across four works', () => {
  const page = sources.rvc.find(row => row.url === aihRvc);
  const voices = packs.filter(p => p.source === aihRvc);
  assert.equal(voices.length,1265);
  const byFamily = {};
  for (const p of voices) {
    byFamily[p.family] = (byFamily[p.family] || 0) + 1;
    assert.ok(p.termsRequired && p.terms && p.credit && p.hasIndex && p.kind === 'voice');
    assert.equal(p.author,page.source);
    assert.equal(p.version.toUpperCase(),page.version);
    assert.match(p.license,/非商业.*署名.*禁止二次配布/);
    assert.deepEqual(p.components.map(c => c.path), ['voice.pth','voice.index']);
  }
  assert.deepEqual(byFamily, { 原神:859, '崩坏：星穹铁道':323, 崩坏3:58, 绝区零:25 });
  for (const i of [0,1]) assert.equal(new Set(voices.map(p => p.components[i].sha256)).size,voices.length);
  assert.equal(packs.filter(p => p.termsRequired).length,1376);
});

test('111 paired Hugging Face RVC downloads stay separate from dependencies and the read-only index', () => {
  const paired = packs.filter(p => p.termsRequired && p.source.startsWith('https://huggingface.co/'));
  assert.equal(paired.length,111);
  for (const [repo,[count,license]] of Object.entries(rvcReviews)) {
    const page = sources.rvc.find(row => row.url === hf(repo));
    const group = paired.filter(p => p.source === page.url);
    assert.equal(group.length,count);
    for (const p of group) {
      assert.equal(p.author,page.source);
      assert.equal(p.version.toUpperCase(),page.version);
      assert.match(p.license,license);
      assert.ok(p.terms && p.credit && p.hasIndex && p.kind === 'voice');
      assert.deepEqual(p.components.map(c => c.path), ['voice.pth','voice.index']);
      for (const part of p.components) assert.ok(part.url.startsWith(page.url + '/resolve/' + p.revision + '/'));
    }
  }
  for (const spec of packs) checkFiles(spec);
  assert.equal(packs.filter(p => p.kind === 'voice' && !p.termsRequired).length,7);
  const dependencies = packs.filter(p => p.kind === 'asset');
  assert.deepEqual(dependencies.map(p => p.id).sort(), ['rvc-hubert','rvc-rmvpe']);
  assert.ok(dependencies.every(p => p.researchOnly));
  const ids = new Set(packs.map(p => p.id));
  for (const source of catalog.repos) {
    assert.equal(source.commercial, false);
    assert.equal(source.count, catalog.models.filter(m => m.repo === source.key).length);
  }
  for (const row of catalog.models) {
    assert.ok(!ids.has(row.id) && !row.downloadable && !row.url && !row.components);
  }
});

test('six GPT profiles pin dependencies independently of RVC and reject incomplete exports', async () => {
  const base = Object.values(gpt.registry);
  assert.equal(base.length,10);
  assert.equal(base.flatMap(p => p.components).length,17);
  for (const p of base) {
    checkFiles(p);
    assert.ok(p.components.every(c => c.url.startsWith(gpt.repo + '/resolve/' + gpt.version + '/')));
    assert.match(p.note, /MIT/);
  }
  assert.deepEqual(Object.keys(gpt.profiles).sort(), ['v2','v2Pro','v2ProPlus','v4','v5dev','v5turbo']);
  const absent = path.join(__dirname, 'fixture-missing-speech-components');
  for (const [version, ids] of Object.entries(gpt.profiles)) {
    assert.ok(ids.includes('gsv_text') && ids.every(id => gpt.registry[id]));
    assert.equal(runtime.profileFiles('',absent,version),null);
    await assert.rejects(voices.exportProfile(version,absent,absent,assert.fail), /补齐模型文件/);
  }
  assert.notEqual(gpt.registry.gsv_text.components.find(c => c.path.includes('hubert-base/pytorch')).sha256,
    packs.find(p => p.id === 'rvc-hubert').components.find(c => c.path.endsWith('.bin')).sha256);
});

test('local voice scan reports the missing half without reading a checkpoint or a reference recording', t => {
  const root = path.join(__dirname,'virtual-roles');
  const names = ['gpt-only','sovits-only'];
  const stat = (name, folder) => ({ name, size:16, isFile:()=>!folder, isDirectory:()=>folder, isSymbolicLink:()=>false });
  const files = new Map([[root,stat('root',true)]]);
  names.forEach((name,i) => {
    const dir = path.join(root,name);
    files.set(dir,stat(name,true));
    files.set(path.join(dir,i ? 'sovits.pth' : 'gpt.ckpt'),stat('weight',false));
  });
  t.mock.method(fs,'readdirSync',dir=>dir === root ? names.map(name=>stat(name,true)) : []);
  t.mock.method(fs,'lstatSync',file=>files.get(file));
  const read = t.mock.method(fs,'readFileSync',()=>{ throw Error('unexpected content read'); });
  const rows = voices.listLocal(root,false);
  assert.deepEqual(rows.map(row=>row.missing), [['SoVITS'],['GPT']]);
  assert.equal(read.mock.callCount(),0);
  assert.match(rvc.noteLabel({ready:false,missing:['voice.index']}), /voice\.index/);
});
