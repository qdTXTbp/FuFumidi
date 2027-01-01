'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');
const { verifyRuntimeDependencies } = require('../scripts/package-asar.cjs');
const root = path.resolve(__dirname, '..');
const manifest = require('../package.json');
const lock = require('../package-lock.json').packages;

test('production and lockfile include js-yaml and its argparse dependency', () => {
  assert.equal(manifest.dependencies['js-yaml'], '4.3.2');
  assert.equal(manifest.devDependencies['js-yaml'], undefined);
  assert.deepEqual(manifest.dependencies, lock[''].dependencies);
  assert.deepEqual(manifest.devDependencies, lock[''].devDependencies);
  assert.equal(lock['node_modules/js-yaml'].version, '4.3.2');
  for (const name of ['js-yaml', 'argparse']) assert.ok(!lock['node_modules/' + name].dev);
});

test('ASAR runtime audit follows real production files without host resolution', t => {
  // Read-only view of the files that assemble() copies, without creating a build.
  const engineManifests = ['engine/dettato-lock.json', 'engine/dettato-native-lock.json', 'engine/tsumugi-assets.json'];
  const entries = new Set([...engineManifests, 'package.json', 'main.js', 'preload.js', 'preload-splash.js',
    'shared/mcp-app.json', 'shared/mcp-editor.json',
    'integrity.js', 'plugin-contract.js', 'plugin-host.js', 'plugin-worker.js', 'plugin-sandbox-context.js']);
  for (const dir of ['main', ...Object.keys(lock).filter(d => d && !lock[d].dev)]) {
    for (const name of fs.readdirSync(path.join(root, dir), { recursive: true })) {
      entries.add(dir + '/' + name.replace(/\\/g, '/'));
    }
  }
  const archive = 'in-memory.asar';
  const normalize = n => n.replace(/\\/g, '/');
  const modified = new Map();
  t.mock.method(asar, 'listPackage', () => [...entries]);
  t.mock.method(asar, 'statFile', (_file, name) => {
    const stat = fs.statSync(path.join(root, normalize(name)));
    return { size: stat.isFile() ? stat.size : 0 };
  });
  t.mock.method(asar, 'extractFile', (_file, name) => {
    const key = normalize(name);
    assert.ok(entries.has(key), key);
    return modified.get(key) || fs.readFileSync(path.join(root, key));
  });
  verifyRuntimeDependencies(archive);
  for (const name of [...engineManifests, 'shared/mcp-app.json', 'shared/mcp-editor.json', 'node_modules/js-yaml/package.json', 'node_modules/js-yaml/index.js',
    'node_modules/js-yaml/lib/loader.js', 'node_modules/argparse/argparse.js']) {
    entries.delete(name);
    assert.throws(() => verifyRuntimeDependencies(archive), /ASAR/, name);
    entries.add(name);
  }
  modified.set('main.js', Buffer.from("require('unlisted-package');"));
  assert.throws(() => verifyRuntimeDependencies(archive), /unlisted-package/);
});
