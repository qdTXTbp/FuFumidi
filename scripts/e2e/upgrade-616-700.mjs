// Manual GitHub Actions smoke test. Each baseline gets a fresh Windows runner.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { launchApp, ARTIFACTS } from './lib.mjs';
import { encodeMidi } from '../../frontend/src/core/midi.js';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const baseline = process.env.FUFUMIDI_E2E_BASELINE;
const target = require('../../package.json').version;
const installDir = path.resolve(process.env.FUFUMIDI_E2E_INSTALL_DIR || '');
const newInstaller = path.resolve(process.env.FUFUMIDI_E2E_NEW_INSTALLER || '');
assert.equal(process.platform, 'win32');
assert.equal(process.env.GITHUB_ACTIONS, 'true', 'only run on the Windows CI runner');
assert.equal(baseline, require('../release-baselines.cjs').previousStable(target).version);
assert.equal(installDir, path.resolve('C:/FuFumidiUpgradeTest'));
assert.equal(newInstaller, path.resolve(process.env.RUNNER_TEMP, 'FuFumidi-candidate.exe'));
assert.equal(fs.realpathSync.native(installDir), installDir);
const exe = path.join(installDir, 'FuFumidi.exe');
const asarPath = path.join(installDir, 'resources', 'app.asar');
function appVersion() {
  asar.uncache(asarPath);
  return JSON.parse(asar.extractFile(asarPath, 'package.json').toString('utf8')).version;
}
assert.equal(appVersion(), baseline, 'old installer version');
const dataRoot = path.join(installDir, 'FuFumidiData');
fs.mkdirSync(ARTIFACTS, { recursive: true });
const userDataDir = fs.mkdtempSync(path.join(ARTIFACTS, 'upgrade-ud-'));
fs.mkdirSync(dataRoot, { recursive: true });
assert.equal(fs.realpathSync.native(dataRoot), dataRoot);
const MIDI = Array.from(encodeMidi([{
  name: 'Upgrade Legacy', ch: 0, program: 0,
  notes: [{ start: 0, end: 480, midi: 60, vel: 100, ch: 0 }, { start: 480, end: 960, midi: 64, vel: 90, ch: 0 }],
  ccs: [], events: [],
}], { division: 480 }));

let oldApp = null;
try {
  process.env.FUFUMIDI_E2E_EXECUTABLE = exe;
  console.log('upgrade', baseline, '->', target);
  oldApp = await launchApp({ args: ['--lang=zh-CN'], env: { FUFUMIDI_E2E_DATA_ROOT: dataRoot }, userDataDir });
  await oldApp.waitFor('!!window.__fufumidiE2E', { timeout: 20000, message: baseline + ' E2E hook' });
  assert.equal(await oldApp.eval('window.__fufumidiE2E.songCount()'), 0, 'isolated dataRoot starts empty');
  await oldApp.eval("window.__fufumidiE2E.importMidi('upgrade-616.mid', " + JSON.stringify(MIDI) + ')');
  await oldApp.waitFor('window.__fufumidiE2E.hasSong() && window.__fufumidiE2E.songCount() >= 1', { timeout: 20000, message: baseline + ' imported song' });
  await sleep(3000); // let the old persistence timer flush to the dataRoot
  console.log(baseline, 'imported song, data files', fs.readdirSync(dataRoot).join(', '));
  await oldApp.close();
  oldApp = null;
  await sleep(800);
  const fixtures = new Map([
    ['personal.mid', Buffer.from(MIDI)],
    ['FuFumidiData/models/fixture.bin', Buffer.from([0, 255, 37])],
    ['FuFumidiData/voicebanks/示例/oto.ini', Buffer.from('a.wav=a,0,1,2,3,4')],
    ['FuFumidiData/plugins/fixture/settings.json', Buffer.from('{"enabled":true}')],
  ]);
  for (const [name, bytes] of fixtures) {
    const file = path.join(installDir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes, { flag: 'wx' });
  }
  const checkData = () => {
    for (const [name, bytes] of fixtures) {
      assert.deepEqual(fs.readFileSync(path.join(installDir, name)), bytes, name);
    }
  };
  const inst = spawnSync(newInstaller, ['/S', '/D=' + installDir], {
    stdio: 'inherit', timeout: 900000, windowsHide: true,
  });
  if (inst.error) throw inst.error;
  assert.equal(inst.status, 0, 'installer exit code');
  for (let i = 0; i < 20; i++) {
    try { if (appVersion() === target) break; } catch { /* replacing app.asar */ }
    await sleep(500);
  }
  assert.equal(appVersion(), target, 'installed ASAR version');
  checkData();
  require('../check-asar-version.js').verifyVersion(asarPath);
  require('../check-windows-artwork.cjs').verify(installDir, path.join(installDir, 'FuFumidi.update.exe'));
  require('../check-rvc-bundle.cjs').checkRvcBundle(path.join(asarPath + '.unpacked', 'engine'));

  process.env.FUFUMIDI_E2E_EXECUTABLE = exe;
  const newApp = await launchApp({ args: ['--lang=zh-CN'], env: { FUFUMIDI_E2E_DATA_ROOT: dataRoot }, userDataDir });
  try {
    await newApp.waitFor('!!window.__fufumidiE2E', { timeout: 20000, message: target + ' E2E hook' });
    const runtimeVersion = await newApp.eval('window.fuBridge.getVersion()');
    assert.equal(runtimeVersion, target, 'new runtime version');
    await newApp.waitFor('window.__fufumidiE2E.songCount() >= 1', { timeout: 25000, message: 'migrated song' });
    assert.equal(await newApp.eval('window.__fufumidiE2E.songCount()'), 1);
    checkData();
    await newApp.screenshot('upgrade-' + baseline + '-' + target);
  } finally { await newApp.close(); }
} finally { if (oldApp) await oldApp.close(); }
console.log('UPGRADE_OK', baseline, '->', target);
