// Real installed-version upgrade smoke: launch 6.7.16, import a song, install 7.0.0 in place,
// launch 7.0.0 and verify the song was migrated and retained. Cloud/manual use only.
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
const installDir = process.env.FUFUMIDI_E2E_INSTALL_DIR;
const newInstaller = process.env.FUFUMIDI_E2E_NEW_INSTALLER;
if (!installDir || !newInstaller) throw new Error('missing FUFUMIDI_E2E_INSTALL_DIR / FUFUMIDI_E2E_NEW_INSTALLER');
const exe = path.join(installDir, 'FuFumidi.exe');
const asarPath = path.join(installDir, 'resources', 'app.asar');
const appVersion = () => JSON.parse(asar.extractFile(asarPath, 'package.json').toString('utf8')).version;
assert.equal(appVersion(), '6.7.16', 'old installer version');

const dataRoot = path.join(ARTIFACTS, 'upgrade-616-700-' + Date.now());
const userDataDir = path.join(ARTIFACTS, 'upgrade-ud-616-700-' + Date.now());
fs.mkdirSync(dataRoot, { recursive: true });
fs.mkdirSync(userDataDir, { recursive: true });
function installedVersions() {
  const out = [];
  const roots = ['C:/'];
  const programs = path.join(process.env.LOCALAPPDATA || '', 'Programs');
  if (programs) roots.push(programs);
  for (const root of roots) {
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) {}
    for (const e of entries) {
      if (!e.isDirectory() || !/^FuFumidi/i.test(e.name)) continue;
      const p = path.join(root, e.name, 'resources', 'app.asar');
      if (!fs.existsSync(p)) continue;
      let v = '?';
      try { v = JSON.parse(asar.extractFile(p, 'package.json').toString('utf8')).version; } catch (_) {}
      out.push(e.name + '=' + v);
    }
  }
  return out;
}
const MIDI = Array.from(encodeMidi([{
  name: 'Upgrade Legacy', ch: 0, program: 0,
  notes: [{ start: 0, end: 480, midi: 60, vel: 100, ch: 0 }, { start: 480, end: 960, midi: 64, vel: 90, ch: 0 }],
  ccs: [], events: [],
}], { division: 480 }));

let oldApp = null;
try {
  process.env.FUFUMIDI_E2E_EXECUTABLE = exe;
  console.log('installed versions before:', installedVersions());
  oldApp = await launchApp({ args: ['--lang=zh-CN'], env: { FUFUMIDI_E2E_DATA_ROOT: dataRoot }, userDataDir });
  await oldApp.waitFor('!!window.__fufumidiE2E', { timeout: 20000, message: '6.7.16 E2E hook' });
  assert.equal(await oldApp.eval('window.__fufumidiE2E.songCount()'), 0, 'isolated dataRoot starts empty');
  await oldApp.eval("window.__fufumidiE2E.importMidi('upgrade-616.mid', " + JSON.stringify(MIDI) + ')');
  await oldApp.waitFor('window.__fufumidiE2E.hasSong() && window.__fufumidiE2E.songCount() >= 1', { timeout: 20000, message: '6.7.16 imported song' });
  await sleep(3000); // let 6.7.16's 1.2 s persistence timer flush to the dataRoot
  console.log('6.7.16: imported song; data files:', fs.readdirSync(dataRoot).join(', '));
  await oldApp.close();
  oldApp = null;
  await sleep(800);
  // Belt and suspenders: make sure no old renderer/helper still holds app.asar open.
  spawnSync('taskkill', ['/IM', 'FuFumidi.exe', '/F'], { stdio: 'ignore' });
  await sleep(1200);

  // NSIS /D needs a Windows path with backslashes (the env value uses forward slashes).
  const winInstallDir = installDir.replace(/\//g, '\\');
  console.log('running 7.0.0 installer with /D=' + winInstallDir);
  const inst = spawnSync(newInstaller, ['/S', '/D=' + winInstallDir], { stdio: 'inherit', timeout: 900000 });
  if (inst.error) throw inst.error;
  if (inst.status !== 0) throw new Error('7.0.0 installer exit code ' + inst.status);
  console.log('7.0.0 installer exit', inst.status, inst.signal);
  // @electron/asar caches its filesystem map by archive path; the pre-upgrade read cached 6.7.16 offsets.
  asar.uncache(asarPath);
  let afterVersion = null, afterErr = null;
  for (let i = 0; i < 20; i++) {
    try { afterVersion = appVersion(); if (afterVersion === '7.0.0') break; } catch (e) { afterErr = e; }
    await sleep(500);
  }
  console.log('installed versions after:', installedVersions());
  let asarStat = null; try { asarStat = fs.statSync(asarPath); } catch (_) {}
  console.log('asar after upgrade:', afterVersion, afterErr && afterErr.message, asarStat ? { size: asarStat.size, mtime: asarStat.mtime } : 'missing');
  if (afterVersion !== '7.0.0') { try { console.log('asar head hex:', fs.readFileSync(asarPath).subarray(0, 32).toString('hex')); } catch (_) {} }
  assert.equal(afterVersion, '7.0.0', 'installed app.asar after in-place upgrade (uncached)');

  process.env.FUFUMIDI_E2E_EXECUTABLE = exe;
  const newApp = await launchApp({ args: ['--lang=zh-CN'], env: { FUFUMIDI_E2E_DATA_ROOT: dataRoot }, userDataDir });
  try {
    await newApp.waitFor('!!window.__fufumidiE2E', { timeout: 20000, message: '7.0.0 E2E hook' });
    const runtimeVersion = await newApp.eval('window.fuBridge.getVersion()');
    console.log('7.0.0 runtime version after in-place upgrade =', runtimeVersion);
    assert.equal(runtimeVersion, '7.0.0', 'installed runtime reports 7.0.0');
    await newApp.waitFor('window.__fufumidiE2E.songCount() >= 1', { timeout: 25000, message: '7.0.0 sees migrated song' });
    const count = await newApp.eval('window.__fufumidiE2E.songCount()');
    console.log('7.0.0: songCount after in-place upgrade =', count);
    assert.equal(count, 1, 'one migrated song in 7.0.0');
    await newApp.screenshot('upgrade-616-700');
  } finally { await newApp.close(); }
} finally { if (oldApp) await oldApp.close(); }
console.log('UPGRADE_OK 6.7.16 -> 7.0.0: installed app version updated and the song survived');
