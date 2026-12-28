'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { registry, resolve } = require('../main/separation-packs');
const catalog = require('../main/models-msst-catalog');
const { archNeedsConfig, buildSeparateRequest } = require('../main/separate-common');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

test('VR denoisers use embedded metadata even with one unrelated cached YAML', () => {
  const cfg = { audio: 'test.wav', out_dir: 'test-output', sep_model: 'uvr_denoise_lite' };
  for (const arch of ['UVR-VR', 'vr', 'UVR']) {
    assert.equal(archNeedsConfig(arch), false);
    for (const configPath of [null, 'unrelated.yaml']) {
      const result = buildSeparateRequest(cfg, {
        fs: { mkdirSync() {} }, Paths: { path },
        resolveSeparateModel: () => ({ arch, exists: true, modelPath: 'UVR-DeNoise-Lite.pth', configPath }),
      });
      assert.equal(result.ok, true);
      assert.ok(result.args.includes('UVR-DeNoise-Lite.pth'));
      assert.ok(!result.args.includes('--config'));
    }
  }
  for (const arch of ['SCNet', 'BS-Roformer', 'HTDemucs']) assert.equal(archNeedsConfig(arch), true);
});

test('SCNet variants are new, distinct and point to pinned release files', () => {
  assert.equal(resolve('unknown', ''), null);
  assert.equal(resolve('__proto__', ''), null);
  const hashes = new Set();
  for (const spec of Object.values(registry)) {
    assert.equal(spec.type, 'pack');
    assert.equal(spec.kind, 'separate');
    assert.equal(spec.dest, spec.id);
    assert.equal(catalog.some(item => item[0] === spec.outName), false);
    assert.equal(spec.components.length, 2);
    assert.equal(spec.size, spec.components.reduce((sum, p) => sum + p.size, 0));
    const [weights, config] = spec.components;
    assert.match(weights.path, /\.ckpt$/);
    assert.match(config.path, /\.yaml$/);
    assert.equal(new URL('.', weights.url).href, new URL('.', config.url).href);
    for (const part of spec.components) {
      assert.equal(path.basename(part.path), part.path);
      assert.match(part.url, /^https:\/\/github\.com\/ZFTurbo\/Music-Source-Separation-Training\/releases\/download\/v[\d.]+\//);
      assert.equal(new URL(part.url).pathname.split('/').at(-1), part.path);
      assert.ok(Number.isSafeInteger(part.size) && part.size > 0);
      assert.match(part.sha256, /^[a-f0-9]{64}$/);
      assert.ok(!hashes.has(part.sha256));
      hashes.add(part.sha256);
    }
  }
});

test('missing weights or mismatched config cannot result in a runnable separation request', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-scnet-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  for (const spec of Object.values(registry)) {
    const dir = path.join(tmp, spec.id);
    fs.mkdirSync(dir);
    const get = id => resolve(id, dir);
    const cfg = { audio: path.join(tmp, 'source.wav'), out_dir: tmp, sep_model: spec.id,
      batch_size: 1, num_overlap: 3, chunk_size: 88200, stems: ['vocals', 'instrumental'] };
    const request = () => buildSeparateRequest(cfg, { fs, Paths: { path }, resolveSeparateModel: get });
    assert.equal(get(spec.id).exists, false);
    assert.equal(request().ok, false);
    for (const part of spec.components) {
      const dest = path.join(dir, part.path);
      fs.writeFileSync(dest, 'invalid');
      assert.equal(get(spec.id).exists, false);
      fs.truncateSync(dest, part.size);
    }
    const result = request();
    assert.equal(result.ok, true);
    assert.ok(result.args.includes(spec.arch));
    assert.ok(result.args.includes(get(spec.id).modelPath));
    assert.ok(result.args.includes(get(spec.id).configPath));
    assert.ok(result.args.includes('88200'));
    assert.ok(result.args.includes('vocals,instrumental'));
  }
});
