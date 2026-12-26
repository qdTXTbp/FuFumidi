'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pipCommand } = require('../main/python-pip');
const { checkPackagedPip } = require('../scripts/release-updates.cjs');

function layout(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu pip-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const app = path.join(root, 'release', 'win-unpacked');
  const resources = path.join(app, 'resources');
  const python = path.join(resources, 'python');
  const site = path.join(python, 'Lib', 'site-packages');
  fs.mkdirSync(path.join(site, 'pip-25.0.1.dist-info'), {recursive:true});
  fs.writeFileSync(path.join(site, 'pip-25.0.1.dist-info', 'METADATA'), 'Name: pip\nVersion: 25.0.1\n');
  fs.mkdirSync(path.join(python, 'Lib', 'ensurepip', '_bundled'), {recursive:true});
  return { root, app, resources, python, site };
}

test('pruning keeps pip usable alongside its metadata while removing unused packages', t => {
  const { root, python, site } = layout(t);
  const pruner = path.join(root, 'scripts', 'prune-python-unused.cjs');
  fs.mkdirSync(path.dirname(pruner));
  fs.copyFileSync(path.join(__dirname, '../scripts/prune-python-unused.cjs'), pruner);
  for (const name of ['pip', 'matplotlib', 'sympy', 'networkx', 'fontTools', 'seaborn']) {
    fs.mkdirSync(path.join(site, name));
    fs.writeFileSync(path.join(site, name, '__main__.py'), '# placeholder');
  }
  execFileSync(process.execPath, [pruner], { env: { ...process.env, FUFUMIDI_PY: python } });
  assert.ok(fs.existsSync(path.join(site, 'pip', '__main__.py')));
  assert.ok(fs.existsSync(path.join(site, 'pip-25.0.1.dist-info', 'METADATA')));
  for (const name of ['matplotlib', 'sympy', 'networkx', 'fontTools']) {
    assert.ok(fs.existsSync(path.join(site, name, '__main__.py')), 'MIROS dependency ' + name);
  }
  assert.ok(!fs.existsSync(path.join(site, 'seaborn')));
});

test('release gate rejects metadata-only and incomplete copies before invoking the interpreter', t => {
  const { app, python, site } = layout(t);
  fs.writeFileSync(path.join(python, 'python.exe'), 'not executable');
  assert.throws(() => checkPackagedPip(app), /pip\/__init__\.py/);
  fs.mkdirSync(path.join(site, 'pip'));
  fs.writeFileSync(path.join(site, 'pip', '__init__.py'), '# placeholder');
  assert.throws(() => checkPackagedPip(app), /pip\/__main__\.py/);
});

test('only a bundled Python missing pip may use the offline wheel after an app-only update', t => {
  const { root, resources, python, site } = layout(t);
  const exe = path.join(python, 'python.exe');
  const normal = ['-m', 'pip'];
  assert.deepEqual(pipCommand('python', resources), normal);
  assert.deepEqual(pipCommand(undefined, resources), normal);
  assert.deepEqual(pipCommand(path.join(root, 'python.exe'), resources), normal);
  assert.deepEqual(pipCommand(exe, path.join(root, 'other')), normal);
  const fallback = pipCommand(exe, resources);
  assert.ok(fallback.includes('-I') && fallback.includes('-c'));
  assert.match(fallback.at(-1), /ensurepip\.version\(\)/);
  assert.doesNotMatch(fallback.at(-1), /bootstrap\(|https?:|subprocess/);
  fs.mkdirSync(path.join(site, 'pip'));
  fs.writeFileSync(path.join(site, 'pip', '__main__.py'), '# placeholder');
  assert.deepEqual(pipCommand(exe, resources), fallback);
  fs.writeFileSync(path.join(site, 'pip', '__init__.py'), '# placeholder');
  assert.deepEqual(pipCommand(exe, resources), normal);
});
