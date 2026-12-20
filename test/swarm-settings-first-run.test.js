'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

function profile(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-settings-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const mod = {exports:{}};
  const source = fs.readFileSync(require.resolve('../main/settings.js'), 'utf8');
  vm.runInNewContext(source, {module:mod, process, require: id =>
    id === 'electron' ? {app:{getPath:() => root}} : require(id)});
  return mod.exports;
}

test('a new profile gets language selection and onboarding, persisted choices survive restart', t => {
  const s = profile(t);
  const fresh = s.readSettings();
  assert.equal(fresh.guide_done, false);
  assert.equal(fresh.first_run_done, false);
  assert.equal(fresh.lang, '');
  assert.equal(fs.existsSync(s.SETTINGS_PATH()), false);
  s.writeSettings({...fresh, lang:'ja', first_run_done:true, guide_done:true});
  const restored = s.readSettings();
  assert.equal(restored.lang, 'ja');
  assert.equal(restored.guide_done, true);
  assert.equal(restored.first_run_done, true);
});

test('corrupt preferences are preserved separately and do not trigger onboarding', t => {
  const s = profile(t);
  const file = s.SETTINGS_PATH();
  fs.mkdirSync(path.dirname(file), {recursive:true});
  fs.writeFileSync(file, '{broken');
  assert.equal(s.readSettings().guide_done, true);
  const backup = fs.readdirSync(path.dirname(file)).find(name => name.startsWith('settings.json.corrupt-'));
  assert.equal(fs.readFileSync(path.join(path.dirname(file),backup),'utf8'), '{broken');
});
