'use strict';

// Offline checks only. The nested bank below contains no real weights.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const singers = require('../main/diffsinger-singers.json');
const legacy = require('../main/diffsinger-legacy-imports.json');
const { registry, status, deps } = require('../main/diffsinger-packages');

const byId = new Map(singers.map(item => [item.id, item]));
const brapa = 'Team-BRAPA/diffsinger-models';
const baishuo = 'BaiShuoQwQ/DiffSinger_VoiceBanks_release';
const releases = [
  ['brapa_apollo_110', brapa, 'i4', 'Apollo_DS_v110.zip'],
  ['brapa_evelyn_110', brapa, 'i4', 'Evelyn_DS_v110.zip'],
  ['brapa_yohji_110', brapa, 'i4', 'Yohji_DS_v110.zip'],
  ['brapa_kyoumishii_120', brapa, 'i4', 'Kyoumishii_DS_v120.zip'],
  ['brapa_reo_120', brapa, 'i4', 'Reo_DS_v120.zip'],
  ['brapa_umidaji_120', brapa, 'i4', 'Umidaji_DS_v120.zip'],
  ['brapa_pururu_110', brapa, 'i4', 'Pururu_DS_v110.zip'],
  ['labei_1101', 'KakaruHayate/LaBei4DiffSinger', 'v1.1.0.1', 'LaBei_Rasubeku_DiffSinger1.1dur.zip', '2024.02'],
  ['baishuo_lang_10', baishuo, 'lang_V1.0', 'DiffSinger_lang.zip'],
  ['baishuo_ji_10', baishuo, 'ji_V1.0', 'DiffSinger_ji.zip', '2024.02'],
  ['baishuo_yoko_20', baishuo, 'Yoko_V2.0', 'yoko.0814.zip'],
];

test('the new singer links use the audited author releases and vocoder policies', () => {
  for (const [id, repo, tag, file, dependency] of releases) {
    const it = byId.get(id);
    assert.ok(it, id);
    assert.equal(it.officialUrl, 'https://github.com/' + repo + '/releases/tag/' + tag);
    assert.equal(it.ghUrl, 'https://github.com/' + repo + '/releases/download/' + tag + '/' + file);
    assert.ok(it.termsUrl.startsWith('https://github.com/' + repo + (repo === baishuo ? '/' : '#')));
    assert.equal(it.vocoder, dependency);
    assert.equal(it.builtIn === true, !dependency);
    if (repo === brapa) {
      assert.match(it.lang, /中文.*日本語.*English/);
      assert.match(it.license, /Team BRAPA.*CC BY-NC 4\.0/);
    }
  }
});

test('the two NC-NS banks warn about voice conversion and service access before download', () => {
  for (const id of ['baishuo_lang_10', 'baishuo_ji_10']) {
    const item = byId.get(id);
    assert.match(item.desc, /禁止用于变声/);
    assert.match(item.license, /^禁止.*RVC.*禁止.*接口.*网络服务。/);
    assert.match(item.license, /非商用.*AI.*DiffSinger.*NC-NS/);
  }
  const yoko = byId.get('baishuo_yoko_20');
  assert.match(yoko.license, /允许.*变声/);
  assert.doesNotMatch(yoko.license, /NC-NS/);
  assert.equal(singers.filter(it => /Yoko/i.test(it.name)).length, 1);
});

test('old manual imports resolve to unique releases by content, including both 2024.02 dependencies', () => {
  const profiles = new Map(legacy.map(row => [row.archive, row]));
  assert.equal(profiles.size, legacy.length);
  assert.equal(new Set(legacy.map(row => row.layout)).size, legacy.length);
  for (const row of legacy) {
    assert.ok(registry.some(it => it.sha256 === row.archive));
    assert.match(row.layout, /^[a-f0-9]{64}$/);
    assert.match(row.contents, /^[a-f0-9]{64}$/);
  }
  for (const [id, repo, , file] of releases) {
    if (repo !== brapa || id === 'brapa_evelyn_110') assert.equal(profiles.get(byId.get(id).sha256)?.name, file);
  }
});

test('BRAPA nested banks need both sets of embeddings and a compatible bundled vocoder', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-ds-nested-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const item = byId.get('brapa_apollo_110');
  const bank = path.join(root, item.dirName);
  function put(file, data = 'fixture') {
    const name = path.join(bank, file);
    fs.mkdirSync(path.dirname(name), { recursive: true });
    fs.writeFileSync(name, data);
  }
  const shared = 'use_lang_id: true\nspeakers: [embeds/apollo-legacy, embeds/apollo-soft]\n';
  put('dsconfig.yaml', shared + 'phonemes: dsmain/phonemes.json\nlanguages: dsmain/languages.json\n' +
    'acoustic: dsmain/acoustic.onnx\nvocoder: dsvocoder\nmel_base: e\n');
  put('dsdur/dsconfig.yaml', shared + 'phonemes: files/phonemes.json\nlanguages: files/languages.json\n' +
    'linguistic: files/linguistic.onnx\ndur: files/dur.onnx\n');
  const vocoder = 'name: tgm_hifigan_v110\nmodel: tgm_hifigan_v110.onnx\nmel_base: e\n';
  put('dsvocoder/vocoder.yaml', vocoder);
  const files = [
    'dsmain/phonemes.json', 'dsmain/languages.json', 'dsmain/acoustic.onnx',
    'dsdur/files/phonemes.json', 'dsdur/files/languages.json', 'dsdur/files/linguistic.onnx',
    'dsdur/files/dur.onnx', 'dsdur/dsdict-zh.yaml', 'embeds/apollo-legacy.emb', 'embeds/apollo-soft.emb',
    'dsdur/embeds/apollo-legacy.emb', 'dsdur/embeds/apollo-soft.emb', 'dsvocoder/tgm_hifigan_v110.onnx',
  ];
  files.forEach(file => put(file));
  const state = () => status(item, bank, root);
  assert.equal(state().installed, true);
  for (const file of files) {
    fs.unlinkSync(path.join(bank, file));
    const missing = state();
    assert.equal(missing.needsRepair, true, file);
    assert.equal(missing.transferSize, item.size, file);
    assert.equal(missing.dependency, '', file);
    put(file);
  }
  put('dsvocoder/vocoder.yaml', vocoder + 'hop_size: 256\n');
  assert.equal(state().installed, false);
  put('dsvocoder/vocoder.yaml', vocoder);
  assert.equal(state().installed, true);

  // A missing shared model can be repaired separately when the archive has no bundled vocoder.
  fs.unlinkSync(path.join(bank, 'dsvocoder/vocoder.yaml'));
  for (const id of ['labei_1101', 'baishuo_ji_10']) {
    const pending = status(byId.get(id), bank, root);
    assert.equal(pending.dependencyOnly, true);
    assert.equal(pending.transferSize, deps['2024.02'].size);
  }
});
