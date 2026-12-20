import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planMirror, publishVersion } from '../scripts/mirror-app-release.mjs';
import { canonicalPayload, FORMAT } from '../main/update_sign.js';

test('from 7.6 CNB requires exactly the previous stable pair, plus the full and legacy packages', () => {
  const { target:version, version:base } = JSON.parse(fs.readFileSync(new URL('../scripts/release-previous.json', import.meta.url)));
  const tag = 'v' + version;
  const setup = 'FuFumidi-Setup-' + version + '.exe';
  const full = ['FuFumidi.Update.zip', 'update-transaction-manifest.json'];
  const files = [setup, setup + '.blockmap', 'latest.yml', 'FuFumidi.Install.exe', 'update-manifest.json', ...full];
  const pair = v => ['FuFumidi.Update.from-' + v + '.zip', 'update-transaction-from-' + v + '.json'];
  const delta = pair(base);
  const plan = additions => planMirror({
    tag_name: tag, draft: false, prerelease: false,
    assets: [...files, ...additions].map(name => ({ name, size: 1, digest: 'sha256:' + '0'.repeat(64) })),
  }, tag);
  assert.deepEqual(plan(delta).pairs.slice(1), [full,delta]);
  for (const invalid of [[], [delta[0]], [delta[1]], pair('7.0.0'), [...delta, ...pair('7.0.0')]]) {
    assert.throws(() => plan(invalid), /缺少发布文件|only the previous stable/);
  }
});

test('historical CNB mirror rejects a missing delta pair or either half before upload', () => {
  for (const version of ['7.5.0', '7.5.1', '7.5.0-beta.1', '7.1.0']) {
    const tag = 'v' + version;
    const setup = 'FuFumidi-Setup-' + version + '.exe';
    const files = [setup, setup + '.blockmap', 'latest.yml', 'FuFumidi.Install.exe', 'update-manifest.json',
      'FuFumidi.Update.zip', 'update-transaction-manifest.json'];
    const delta = ['FuFumidi.Update.from-7.0.0.zip', 'update-transaction-from-7.0.0.json'];
    const plan = additions => planMirror({
      tag_name: tag, draft: false, prerelease: version.includes('-'),
      assets: [...files, ...additions].map(name => ({ name, size: 1, digest: 'sha256:' + '0'.repeat(64) })),
    }, tag);
    for (const additions of [[], [delta[0]], [delta[1]]]) {
      assert.throws(() => plan(additions), /缺少发布文件 .*7\.0\.0/);
    }
    if (version === '7.5.1') {
      const current = ['FuFumidi.Update.from-7.5.0.zip', 'update-transaction-from-7.5.0.json'];
      for (const part of [[], [current[0]], [current[1]]]) {
        assert.throws(() => plan([...delta,...part]), /缺少发布文件 .*7\.5\.0/);
      }
      assert.deepEqual(plan([...delta,...current]).pairs.slice(-2), [delta,current]);
    } else assert.deepEqual(plan(delta).pairs.at(-1), delta);
  }
});

function fixture(t, version = '7.1.0') {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-mirror-'));
  t.after(() => {
    assert.deepEqual(fs.readdirSync(tmp), []);
    fs.rmdirSync(tmp);
  });
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const tag = 'v' + version;
  const setup = 'FuFumidi-Setup-' + version + '.exe';
  const source = new Map();
  const published = new Map();
  const release = { tag_name: tag, draft: false, prerelease: version.includes('-'), assets: [] };
  const actions = [];
  const add = (name, value) => {
    const bytes = Buffer.from(value);
    source.set(name, bytes);
    release.assets.push({ name, size: bytes.length, digest: 'sha256:' + crypto.hash('sha256', bytes),
      browser_download_url: 'https://github.com/' + name });
  };
  const sha512 = crypto.hash('sha512', 'test', 'base64');
  const latest = JSON.stringify({ version, path: setup, sha512, files: [{ url: setup, size: 4, sha512 }] });
  add('latest.yml', latest);
  add(setup, 'test');
  add(setup + '.blockmap', 'blockmap');
  for (const [name, manifest] of [
    ['FuFumidi.Install.exe', 'update-manifest.json'],
    ['FuFumidi.Update.zip', 'update-transaction-manifest.json'],
    ['FuFumidi.Update.from-7.0.0.zip', 'update-transaction-from-7.0.0.json'],
  ]) {
    add(name, name);
    const sha256 = crypto.hash('sha256', name);
    const sig = crypto.sign(null, Buffer.from(canonicalPayload(version, name, sha256)), privateKey);
    add(manifest, JSON.stringify({ file: name, size: name.length, version, format: FORMAT, sha256, sig: sig.toString('base64') }));
  }
  const json = body => Response.json(body);
  let dest;
  const config = { stable: '7.0.0' };
  const request = async (url, opts) => {
    const { hostname, pathname } = new URL(url);
    const file = path.basename(pathname);
    if (hostname !== 'api.cnb.cool') assert.equal(opts.headers?.authorization, undefined);
    if (hostname === 'github.com') return new Response(source.get(file));
    if (hostname === 'cnb.cool') {
      if (pathname.includes('/latest/')) return json({ version: config.stable });
      actions.push('check ' + file);
      assert.ok(published.has(file));
      return new Response(published.get(file));
    }
    if (hostname === 'uploads.example.org') {
      if (config.fail === file) return new Response(null, { status: 503 });
      actions.push('upload ' + file);
      published.set(file, Buffer.from(await opts.body.arrayBuffer()));
      return new Response();
    }
    assert.equal(hostname, 'api.cnb.cool');
    assert.equal(opts.headers.authorization, 'Bearer test');
    assert.equal(opts.redirect, 'error');
    if (opts.method === 'GET') {
      if (!dest) return new Response(null, { status: 404 });
      return json({ ...dest, assets: [...published.keys()].map(name => ({ name })) });
    }
    const body = JSON.parse(opts.body);
    if (file === 'asset-upload-url') {
      assert.equal(body.overwrite, false);
      return json({ upload_url: 'https://uploads.example.org/' + body.asset_name });
    }
    if (opts.method === 'PATCH') {
      assert.equal(body.make_latest, 'true');
      actions.push('promote');
      dest.is_latest = true;
      config.stable = version;
      return json(dest);
    }
    assert.equal(body.make_latest, 'false');
    assert.equal(body.prerelease, release.prerelease);
    dest = { ...body, is_latest: false, id: 1 };
    actions.push('create');
    return json(dest);
  };
  const run = () => publishVersion({ release, tag, tmp, request, token: 'test', repo: 'org/repo',
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    download: async (url, local) => fs.writeFileSync(local, source.get(path.basename(url))) });
  return { run, release, source, published, config, actions };
}

test('publish discovery last, read every asset back, then and only then switch stable', async t => {
  const f = fixture(t);
  await f.run();
  assert.deepEqual(f.actions.slice(-3), ['upload latest.yml', 'check latest.yml', 'promote']);
  assert.deepEqual(f.published, f.source);
  f.actions.length = 0;
  await f.run();
  assert.equal(f.actions.length, f.source.size);
  assert.ok(f.actions.every(a => a.startsWith('check ')));
});

test('partial mirror and corrupt same-size destination never promote or overwrite', async t => {
  const f = fixture(t);
  f.config.fail = 'FuFumidi.Update.zip';
  await assert.rejects(f.run(), /503/);
  assert.equal(f.config.stable, '7.0.0');
  assert.equal(f.published.has('latest.yml'), false);
  f.config.fail = null;
  const name = 'FuFumidi.Install.exe';
  f.published.set(name, Buffer.alloc(name.length));
  await assert.rejects(f.run(), /回读/);
  assert.equal(f.config.stable, '7.0.0');
  f.published.set(name, f.source.get(name));
  await f.run();
  assert.equal(f.config.stable, '7.1.0');
});

test('reject missing delta, wrong signatures, channels and backwards updates before creation', async t => {
  const f = fixture(t);
  const last = f.release.assets.pop();
  await assert.rejects(f.run(), /缺少发布文件/);
  f.release.assets.push(last);
  f.release.prerelease = true;
  await assert.rejects(f.run(), /通道/);
  f.release.prerelease = false;
  f.config.stable = '7.2.0';
  await assert.rejects(f.run(), /拒绝覆盖/);
  f.config.stable = '7.0.0';
  const payload = JSON.parse(f.source.get(last.name));
  payload.sig = Buffer.alloc(64).toString('base64');
  const wrong = Buffer.from(JSON.stringify(payload));
  f.source.set(last.name, wrong);
  last.digest = 'sha256:' + crypto.hash('sha256', wrong);
  await assert.rejects(f.run(), /签名/);
  assert.deepEqual(f.actions, []);
});

test('a prerelease stays off stable and corruption at a download mirror aborts upload', async t => {
  const f = fixture(t, '7.1.0-alpha.1');
  const name = 'FuFumidi.Update.zip';
  f.source.set(name, Buffer.alloc(name.length));
  await assert.rejects(f.run(), /下载摘要/);
  assert.ok(!f.published.has(name));
  f.source.set(name, Buffer.from(name));
  await f.run();
  assert.equal(f.config.stable, '7.0.0');
  assert.ok(!f.actions.includes('promote'));
});
