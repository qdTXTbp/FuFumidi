'use strict';

// Audit the shipped catalog offline. No model downloads, Electron process
// or default user-data directory are needed for any of these checks.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { deps, registry, catalogue } = require('../main/diffsinger-packages');
const { WORKS, BY_PATH, STATS, msFileUrl } = require('../main/diffsinger-ms-catalog');
const authors = require('../main/diffsinger-singers.json');

function https(value) {
  const url = new URL(value);
  assert.equal(url.protocol, 'https:');
  assert.equal(url.username + url.password, '');
  return url;
}

function archive(url, size, digest) {
  https(url);
  assert.ok(Number.isSafeInteger(size) && size > 0);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.notEqual(digest, '0'.repeat(64));
}

test('every direct download has an unambiguous archive, directory, terms and vocoder policy', () => {
  const ids = new Set(), folders = new Set(), hashes = new Set(), urls = new Set();
  for (const [version, spec] of Object.entries(deps)) {
    assert.equal(spec.id, version);
    assert.ok(spec.name.endsWith(version));
    assert.ok(https(spec.url).pathname.endsWith('/' + spec.name + '.oudep'));
    archive(spec.url, spec.size, spec.sha);
  }
  for (const item of registry) {
    assert.match(item.id, /^[a-z0-9_][a-z0-9_.-]*$/i);
    assert.ok(item.dirName && !/^[.]|[<>:"/\\|?*\u0000-\u001f]|[. ]$/.test(item.dirName));
    archive(item.ghUrl, item.size, item.sha256);
    for (const [set, value] of [[ids,item.id],[folders,item.dirName.normalize('NFC').toLowerCase()],
      [hashes,item.sha256],[urls,item.ghUrl]]) {
      assert.ok(!set.has(value), item.id + ' duplicates ' + value);
      set.add(value);
    }
    assert.ok(item.author.trim() && item.license.trim() && item.name.trim() && item.lang.trim());
    https(item.termsUrl);
    https(item.officialUrl);
    assert.equal(Number(item.builtIn === true) + Number(Object.hasOwn(deps, item.vocoder)), 1,
      item.id + ' must bundle a vocoder or specify a pinned dependency');
  }
});

test('the role list excludes all placeholders and the three incomplete sr5_2 archives', () => {
  const rows = WORKS.flatMap(w => w.categories.flatMap(c => c.models));
  const listed = new Map(registry.filter(m => m.workId).map(m => [m.path, m]));
  assert.equal(rows.length, STATS.total);
  assert.equal(BY_PATH.size, rows.length);
  assert.equal(rows.filter(m => m.placeholder).length, STATS.placeholder);
  const unsupported = new Set(['可可利亚', '帕姆', '昔涟']);
  for (const row of rows) {
    const pkg = listed.get(row.path);
    if (row.placeholder || (row.workId === 'starrail' && unsupported.has(row.name))) {
      assert.equal(pkg, undefined, row.name + ' cannot be advertised as a complete bank');
      continue;
    }
    assert.ok(pkg, row.path);
    assert.equal(pkg.ghUrl, msFileUrl(row.path));
    assert.equal(https(pkg.ghUrl).searchParams.get('FilePath'), row.path);
    assert.equal(pkg.sha256, row.sha256);
    assert.equal(pkg.size, row.size);
    assert.equal(pkg.workId, row.workId);
    assert.equal(pkg.termsUrl, 'https://www.ai-hobbyist.com/thread-' +
      (row.workId === 'starrail' ? '884' : '829') + '-1-1.html');
  }
  assert.equal(listed.size, STATS.available - unsupported.size);
  assert.equal(registry.length, authors.length + listed.size);
});

test('an empty offline catalog shows no installed package and counts each missing dependency once per request', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-ds-catalog-'));
  t.after(() => fs.rmdirSync(root));
  const result = catalogue(new Map(), root);
  const cards = result.works.flatMap(w => w.categories.flatMap(c => c.models));
  assert.equal(result.stats.total, registry.length);
  assert.equal(result.stats.installed, 0);
  assert.equal(cards.length, registry.length);
  assert.equal(new Set(cards.map(m => m.path)).size, cards.length);
  const byId = new Map(registry.map(m => [m.id,m]));
  for (const m of cards) {
    const entry = byId.get(m.registryId);
    assert.ok(entry, m.name);
    assert.equal(m.installed, false);
    assert.equal(m.needsRepair, false);
    assert.equal(m.dependency, entry.vocoder || '');
    assert.equal(m.transferSize, entry.size + (deps[entry.vocoder]?.size || 0));
    assert.equal(m.terms, entry.termsUrl);
    assert.equal(m.url, entry.officialUrl);
    assert.equal(m.license, entry.license);
    assert.equal(m.ghUrl, undefined);
  }
  assert.deepEqual(fs.readdirSync(root), []);
});

test('short nsf_hifigan aliases choose the matching family when both pinned vocoders are present', t => {
  const { resolveVocoder } = require('../main/singing-resources');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-ds-voice-'));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const bank = path.join(root, 'voice');
  fs.mkdirSync(bank);
  const create = (dir, name) => {
    fs.mkdirSync(dir, { recursive:true });
    const file = name + '.onnx';
    fs.writeFileSync(path.join(dir, 'vocoder.yaml'), 'name: ' + name + '\nmodel: ' + file + '\n');
    fs.writeFileSync(path.join(dir, file), 'mock');
    return path.join(dir, file);
  };
  const first = create(path.join(root, 'vocoder'), deps['2025.02'].name);
  const secondary = path.join(root, 'Dependency', 'alternate');
  create(secondary, deps['2024.02'].name);
  fs.writeFileSync(path.join(bank, 'dsconfig.yaml'), 'vocoder: nsf_hifigan\n');
  assert.equal(resolveVocoder(root, bank, ''), secondary);
  assert.equal(resolveVocoder(root, bank, first), first);
  fs.writeFileSync(path.join(bank, 'dsconfig.yaml'), 'vocoder: pc_nsf_hifigan\n');
  assert.equal(resolveVocoder(root, bank, ''), first);
  create(path.join(bank, 'dsvocoder'), 'local');
  assert.equal(resolveVocoder(root, bank, first), '');
});
