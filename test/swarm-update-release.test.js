'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const AdmZip = require('adm-zip');
const asar = require('@electron/asar');
const release = require('../scripts/release-updates.cjs');
const { signManifest } = require('../main/update_sign');
const tx = require('../main/update-transaction');

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-updates-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const version = '7.1.0';
  const keys = crypto.generateKeyPairSync('ed25519');
  const pub = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const dir = path.join(root, 'update');
  const app = path.join(root, 'app');
  const source = path.join(root, 'source');
  const exe = path.join(app, 'FuFumidi.exe');
  const archive = path.join(app, 'resources/app.asar');
  for (const d of [dir, source, path.dirname(archive)]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(exe, 'test exe');
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ version }));
  await asar.createPackage(source, archive);
  const sign = async (name, manifest, overrides = {}) => {
    const m = await signManifest({
      filePath: path.join(dir, name), version, privateKeyPem: keys.privateKey, ...overrides,
    });
    fs.writeFileSync(path.join(dir, manifest), JSON.stringify(m));
  };
  const full = new AdmZip();
  full.addFile('FuFumidi.exe', fs.readFileSync(exe));
  full.addFile('resources/app.asar', fs.readFileSync(archive));
  full.writeZip(path.join(dir, tx.FILE));
  await sign(tx.FILE, tx.MANIFEST);
  const deltaName = 'FuFumidi.Update.from-7.0.0.zip';
  const deltaManifest = 'update-transaction-from-7.0.0.json';
  const delta = async (extra = {}) => {
    const zip = new AdmZip();
    zip.addFile('resources/app.asar', fs.readFileSync(archive));
    zip.addFile(tx.DELTA_INDEX, Buffer.from(JSON.stringify({
      version, baseVersion: '7.0.0', unchanged: { 'FuFumidi.exe': tx.hashFile(exe) }, ...extra,
    })));
    zip.writeZip(path.join(dir, deltaName));
    await sign(deltaName, deltaManifest);
  };
  await delta();
  return { root, dir, app, version, pub, exe, sign, delta, deltaName, deltaManifest,
    check: () => release.transactions(dir, app, version, release.releaseBases(version), pub) };
}

test('7.1 ships both signed update types from the same application build', async t => {
  const f = await fixture(t);
  const rows = await f.check();
  assert.deepEqual(rows.map(r => r.name), [tx.FILE, tx.MANIFEST, f.deltaName, f.deltaManifest]);
  for (const row of rows) assert.equal(row.digest, tx.hashFile(path.join(f.dir, row.name)));
  assert.deepEqual(release.releaseBases('7.1.0-alpha.1', '7.0.0=folder;7.0.1=other'), ['7.0.0', '7.0.1']);
  assert.throws(() => release.releaseBases(f.version, '7.1.1=x'), /baseline/);
  await assert.rejects(release.transactions(f.dir, f.app, f.version, ['7.0.0']), /verification failed/);
  fs.writeFileSync(f.exe, 'stale exe');
  await assert.rejects(f.check(), /entry/);
});

test('signed deltas cannot use the wrong baseline, omit a file or reuse different bytes', async t => {
  const f = await fixture(t);
  await f.delta({ baseVersion: '6.7.16' });
  await assert.rejects(f.check(), /baseline/);
  await f.delta({ unchanged: {} });
  await assert.rejects(f.check(), /Missing update entries/);
  await f.delta({ unchanged: { 'FuFumidi.exe': 'a'.repeat(64) } });
  await assert.rejects(f.check(), /Mismatched/);
  await f.delta();
  await f.sign(f.deltaName, f.deltaManifest, { fileName: tx.FILE });
  await assert.rejects(f.check(), /Wrong release file/);
  fs.unlinkSync(path.join(f.dir, f.deltaManifest));
  await assert.rejects(f.check(), { code: 'ENOENT' });
});

test('legacy Kachina alias requires the exact signed file name, size and version', async t => {
  const f = await fixture(t);
  const file = 'FuFumidi.Install.exe';
  const manifest = 'update-manifest.json';
  const check = () => release.signedPair(f.dir, f.version, file, manifest, f.pub);
  fs.writeFileSync(path.join(f.dir, file), 'offline');
  await f.sign(file, manifest);
  assert.equal(await check(), tx.hashFile(path.join(f.dir, file)));
  await f.sign(file, manifest, { version: '7.0.0' });
  await assert.rejects(check(), /Wrong release/);
  await f.sign(file, manifest);
  fs.writeFileSync(path.join(f.dir, file), 'changed');
  await assert.rejects(check(), /verification failed/);
});

test('installer and blockmap correspond to the setup named in latest.yml', async t => {
  const f = await fixture(t);
  const setup = 'FuFumidi Setup 7.1.0.exe';
  const file = path.join(f.root, setup);
  const digest = crypto.createHash('sha512').update('setup').digest('base64');
  const check = () => release.checkInstaller(f.root, f.version, setup);
  fs.writeFileSync(file, 'setup');
  const { blake2b } = await import('@noble/hashes/blake2.js');
  const checksum = Buffer.from(blake2b(Buffer.from('setup'), { dkLen: 18 })).toString('base64');
  const writeMap = size => fs.writeFileSync(file + '.blockmap', require('node:zlib').gzipSync(JSON.stringify({
    version: '2', files: [{ name: 'file', offset: 0, sizes: [size], checksums: [checksum] }],
  })));
  writeMap(5);
  fs.writeFileSync(path.join(f.root, 'latest.yml'), JSON.stringify({
    version: f.version, path: 'FuFumidi-Setup-7.1.0.exe', sha512: digest,
    files: [{ url: 'FuFumidi-Setup-7.1.0.exe', size: 5, sha512: digest }],
  }));
  await check();
  fs.writeFileSync(file, 'stale');
  await assert.rejects(check(), /blockmap checksum/);
  fs.writeFileSync(file, 'setup');
  writeMap(4);
  await assert.rejects(check(), /Invalid installer blockmap/);
  writeMap(5);
  const latest = path.join(f.root, 'latest.yml');
  fs.writeFileSync(latest, fs.readFileSync(latest, 'utf8').replaceAll(digest, 'bad'));
  await assert.rejects(check(), /latest.yml/);
});

test('portable reuse rejects stale runtime files even for identical file sizes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'app');
  fs.mkdirSync(path.join(source, 'resources'), { recursive: true });
  const zip = new AdmZip();
  const file = path.join(root, 'release.zip');
  const runtime = path.join(source, 'resources', 'python.exe');
  fs.writeFileSync(runtime, 'abc');
  // 7-Zip stores empty files and incompressible data without deflation.
  const empty = path.join(source, 'resources', '__init__.py');
  fs.writeFileSync(empty, '');
  zip.addFile('resources/__init__.py', Buffer.alloc(0));
  zip.addFile('resources/python.exe', Buffer.from('abc'));
  zip.getEntry('resources/python.exe').header.method = 0;
  zip.writeZip(file);
  await release.checkPortable(source, file);
  fs.writeFileSync(runtime, 'def');
  await assert.rejects(release.checkPortable(source, file), /content mismatch/);
  fs.writeFileSync(runtime, 'abc');
  fs.writeFileSync(path.join(source, 'extra'), 'extra');
  await assert.rejects(release.checkPortable(source, file), /Missing portable/);
  fs.unlinkSync(runtime);
  await assert.rejects(release.checkPortable(source, file), /Unexpected portable/);
});

test('never write through a mounted previous release or staging junction', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-links-'));
  const output = path.join(root, 'release');
  const old = path.join(root, 'previous');
  fs.mkdirSync(old);
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const check = () => release.checkOutput(root, '7.1.0');
  check();
  assert.throws(() => release.checkOutput(root, '../bad'), /version/);
  fs.symlinkSync(old, output, 'junction');
  assert.throws(check, /linked/);
  fs.unlinkSync(output);
  fs.mkdirSync(path.join(output, 'update'), { recursive: true });
  check();
  fs.symlinkSync(old, path.join(output, 'update', 'staging-7.1.0'), 'junction');
  assert.throws(check, /linked/);
  assert.deepEqual(fs.readdirSync(old), []);
});
