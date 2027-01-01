'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { safeExtractAllTo } = require('./zip-safe');
const Offline = require('./update-offline');

// Electron has one main process. Keep ownership across awaits and through the
// hand-off to PowerShell. The next process is guarded by its startup token.
let owner;
function acquire() {
  if (owner || process.env.FUFUMIDI_UPDATE_TOKEN) return null;
  const token = owner = Symbol('application files');
  return () => { if (owner === token) owner = undefined; };
}

const FILE = 'FuFumidi.Update.zip';
const MANIFEST = 'update-transaction-manifest.json';
const ROOT_FILES = new Set([
  'fufumidi.exe', 'chrome_100_percent.pak', 'chrome_200_percent.pak', 'd3dcompiler_47.dll',
  'dxcompiler.dll', 'dxil.dll', 'ffmpeg.dll', 'icudtl.dat', 'libegl.dll', 'libglesv2.dll',
  'licenses.chromium.html', 'license.electron.txt', 'resources.pak', 'snapshot_blob.bin',
  'v8_context_snapshot.bin', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll', 'version',
  'resources/app.asar', 'resources/icon.png',
]);
const REQUIRED = ['fufumidi.exe', 'resources/app.asar'];
const DELTA_INDEX = 'fufumidi-delta.json';
function packagesFor(assets, current, platform = process.platform, arch = process.arch) {
  if (platform !== 'win32' || arch !== 'x64' || !Array.isArray(assets)) return [];
  const candidates = [
    { file: 'FuFumidi.Update.from-' + current + '.zip', manifest: 'update-transaction-from-' + current + '.json', baseVersion: current },
    { file: FILE, manifest: MANIFEST },
  ];
  return candidates.flatMap((pkg) => {
    const find = (name) => assets.find((asset) => asset?.name === name && asset.browser_download_url);
    const asset = find(pkg.file);
    const signed = find(pkg.manifest);
    return asset && signed ? [{ ...pkg, asset, signed }] : [];
  });
}

function checkSpace(root, entries, database) {
  let required = 32 * 1024 * 1024;
  for (const entry of entries) {
    required += entry.header.size;
    required += fs.statSync(path.join(root, entry.entryName), { throwIfNoEntry: false })?.size || 0;
  }
  // The worker keeps the original library plus a second copy while restoring.
  // Its volume can be different from both the download and program volumes.
  const library = database && fs.statSync(database, { throwIfNoEntry: false });
  if (library) {
    const reserve = 2 * library.size;
    if (fs.statSync(root).dev === library.dev) required += reserve;
    else {
      const space = fs.statfsSync(path.dirname(database));
      const needed = reserve + 32 * 1024 * 1024;
      if (space.bavail * space.bsize < needed) {
        throw Object.assign(new Error('Insufficient library rollback space'), {
          code: 'ENOSPC', volume: 'library', required: needed,
        });
      }
    }
  }
  const stats = fs.statfsSync(root);
  if (stats.bavail * stats.bsize < required) {
    throw Object.assign(new Error('Insufficient update staging space'), { code: 'ENOSPC', required });
  }
  return required;
}

function hashFile(file) {
  const hash = crypto.createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    let count;
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) !== 0) hash.update(buffer.subarray(0, count));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

function allowedFile(relative) {
  if (!/^[A-Za-z0-9_.@ +()/-]+$/.test(relative)
      || relative.split('/').some((part) => !part || part === '.' || part === '..' || /[. ]$/.test(part)
        || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) return false;
  const lower = relative.toLowerCase();
  // This subdirectory is reserved exclusively for our fixed offline payload.
  if (lower === Offline.PREFIX || lower.startsWith(Offline.PREFIX + '/')) {
    return Offline.inventory().some(g => g.files.some(e => g.stage + '/' + e.path === relative));
  }
  return ROOT_FILES.has(lower) || /^locales\/[a-z0-9-]+\.pak$/.test(lower)
    || lower.startsWith('resources/app.asar.unpacked/');
}

function findFiles(directory, prefix = '') {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const name = prefix + entry.name;
    if (entry.isFile() && allowedFile(name)) files.push(name);
    else if (entry.isDirectory() && /^(locales|resources|resources\/app\.asar\.unpacked)(\/|$)/i.test(name)
        && (!name.startsWith('resources/') || name.startsWith('resources/app.asar.unpacked'))) {
      files.push(...findFiles(path.join(directory, entry.name), name + '/'));
    }
  }
  return files;
}

function validateFiles(files, full = true) {
  const normalized = new Set();
  for (const file of files) {
    if (!allowedFile(file) || normalized.has(file.toLowerCase())) throw new Error('Unexpected update entry: ' + file);
    normalized.add(file.toLowerCase());
  }
  for (const name of (full ? REQUIRED : [])) {
    if (!normalized.has(name)) throw new Error('Missing update entry: ' + name);
  }
}

function assertPlainPath(root, file) {
  let target = root;
  for (const part of file.split('/')) {
    target = path.join(target, part);
    const entry = fs.lstatSync(target, { throwIfNoEntry: false });
    if (entry?.isSymbolicLink()) throw new Error('Update target is a link: ' + target);
  }
}

function prepare(opts) {
  // Electron patches fs so any path ending in .asar is treated as an archive,
  // including our freshly staged / hashed resources/app.asar. Radio silence for
  // asar interception during this synchronous prepare only; restore immediately.
  const previousNoAsar = process.noAsar;
  process.noAsar = true;
  try { return prepareInner(opts); }
  finally {
    if (previousNoAsar === undefined) delete process.noAsar;
    else process.noAsar = previousNoAsar;
  }
}

function prepareInner(opts) {
  const { archive, root, dataRoot, version, previousDbMode, database, baseVersion } = opts || {};
  const zip = new (require('adm-zip'))(archive);
  const entries = zip.getEntries().filter((entry) => !entry.isDirectory);
  const files = entries.map((entry) => entry.entryName);
  const hashes = Object.create(null);
  const hasDelta = files.includes(DELTA_INDEX);
  if (hasDelta !== !!baseVersion) throw new Error('Invalid update package type');
  if (hasDelta) {
    validateFiles(files.filter((file) => file !== DELTA_INDEX), false);
    const index = JSON.parse(zip.readAsText(DELTA_INDEX));
    if (index.baseVersion !== baseVersion || index.version !== version) throw new Error('Differential version mismatch');
    const unchanged = Object.keys(index.unchanged);
    const changed = files.filter((file) => file !== DELTA_INDEX);
    validateFiles([...unchanged, ...changed]);
    for (const file of unchanged) {
      assertPlainPath(root, file);
      if (hashFile(path.join(root, file)) !== index.unchanged[file]) throw new Error('Differential base mismatch: ' + file);
    }
    Object.assign(hashes, index.unchanged);
    files.splice(files.indexOf(DELTA_INDEX), 1);
  } else { validateFiles(files); }
  for (const file of files) {
    const destination = path.resolve(root, file).toLowerCase();
    const data = path.resolve(dataRoot).toLowerCase();
    if (destination === data || destination.startsWith(data + path.sep)) {
      throw new Error('Update target overlaps the data directory: ' + file);
    }
    assertPlainPath(root, file);
  }
  fs.accessSync(dataRoot, fs.constants.R_OK);
  const stagingBytes = checkSpace(root, entries, database);
  const work = fs.mkdtempSync(path.join(root, '.fufumidi-update-'));
  try {
    const extracted = safeExtractAllTo(zip, path.join(work, 'stage'), {
      maxEntries: 15000, maxTotalBytes: 1400 * 1024 * 1024,
    });
    if (!extracted.ok) throw new Error(extracted.error);
    for (const file of files) hashes[file] = hashFile(path.join(work, 'stage', file));
    const state = { rollbackFormat: 2, stagingBytes, work, root, dataRoot, version, previousDbMode, database, files, hashes, pid: process.pid, token: crypto.randomUUID() };
    // Reopen only the profile owning the saved DB. Do not replay arbitrary
    // command-line flags or user-controlled filenames on the detached child.
    if (database && opts.customProfile === true) state.customProfile = true;
    fs.writeFileSync(path.join(work, 'transaction.json'), JSON.stringify(state), { flag: 'wx' });
    return state;
  } catch (error) {
    fs.rmSync(work, { recursive: true, force: true });
    throw error;
  }
}

function psSingle(value) { return "'" + String(value).replace(/'/g, "''") + "'"; }

// WMI starts outside Electron's environment. Only preserve documented path
// overrides and startup switches. Never enumerate credentials or AI settings.
const RESTART_ENV = [
  'CACHE_DIR', 'DATA_ROOT', 'DIFFSINGER_ROOT', 'DIFFSINGER_VB_DIR', 'DISABLE_GPU',
  'E2E', 'E2E_DATA_ROOT', 'E2E_HIDDEN', 'GPU_KINDS', 'INSTALL_ROOT', 'MIDI_DIR', 'MODELS_BUNDLED_DIR',
  'MODELS_DIR', 'NO_HOTPATCH', 'PLUGIN_DIRS', 'PLUGIN_PYTHON', 'PYTHON', 'SAFE_GPU',
  'SETTINGS_PATH', 'SOUNDFONTS_DIR', 'TEMP_DIR', 'WE_DIR',
];

function workerEntry(script, recover, env) {
  // The worker is started from WMI. Putting `-ExecutionPolicy Bypass` on that command
  // line made PowerShell exit before its engine even started on Windows 11 (the WMI
  // create still returned 0), so the app waited 90 s for `started` and reported
  // "Update worker did not start". Start it under the default policy instead and
  // widen this process's scope from inside the entry (the staged scripts are local
  // files, so RemoteSigned already allows them; this also covers Restricted hosts).
  const lines = [
    '$ErrorActionPreference = "Stop"',
    'try { Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction Stop } catch { }',
  ];
  for (const name of RESTART_ENV) {
    const key = 'FUFUMIDI_' + name;
    const value = env[key];
    if (typeof value === 'string') lines.push('$env:' + key + ' = ' + psSingle(value));
  }
  lines.push('& ' + psSingle(script) + (recover ? ' -Recover -ParentPid ' + process.pid : ''));
  lines.push('exit $LASTEXITCODE');
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

// A WMI-created `powershell.exe -ExecutionPolicy Bypass -File ...` exited before its
// engine started (Win32_Process.Create still returned 0) — the worker never wrote
// `started` and the update failed as "Update worker did not start". `-Command` is not
// affected; the entry widens its own process scope.
function workerArgs(entry) {
  return ['-NoProfile', '-NonInteractive', '-Command', "& '" + String(entry).replace(/'/g, "''") + "'"];
}

function launch(state, recover = false) {
  const script = path.join(state.work, 'apply.ps1');
  // An interrupted 7.0 upgrade left its original (journal-only) recovery
  // script here. Never re-run that copy: use the current packaged worker.
  if (recover) {
    const root = path.dirname(state.work);
    const equal = (a,b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
    assertPlainPath(root, path.basename(state.work));
    for (const file of ['transaction.json', 'apply.ps1', 'worker-entry.ps1', 'stage', 'backup', 'recovered-additions'])
      assertPlainPath(state.work, file);
    const record = JSON.parse(fs.readFileSync(path.join(state.work, 'transaction.json'), 'utf8'));
    if (!equal(record.root, root) || !equal(record.work, state.work)) throw new Error('Update recovery path mismatch');
    validateFiles(record.files, false);
    // Electron treats app.asar as a directory. Check the physical files.
    const previous = process.noAsar;
    process.noAsar = true;
    try {
      for (const file of record.files) {
        const data = path.resolve(record.dataRoot).toLowerCase();
        const target = path.resolve(root, file).toLowerCase();
        if (target === data || target.startsWith(data + path.sep)) throw new Error('Recovery target overlaps data directory');
        assertPlainPath(root, file);
        for (const folder of ['stage', 'backup', 'recovered-additions'])
          assertPlainPath(path.join(state.work, folder), file);
      }
    } finally {
      if (previous === undefined) delete process.noAsar;
      else process.noAsar = previous;
    }
  }
  const incoming = path.join(state.work, 'worker-' + crypto.randomUUID() + '.tmp');
  fs.copyFileSync(path.join(__dirname, 'update-transaction.ps1'), incoming, fs.constants.COPYFILE_EXCL);
  // A retry may start from the restored 7.0 ASAR, which reuses apply.ps1.
  // Publish the complete worker before any program files can be restored.
  fs.renameSync(incoming, script);
  const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const entry = path.join(state.work, 'worker-entry.ps1');
  fs.writeFileSync(entry, workerEntry(script, recover, process.env), 'utf8');
  // Electron/Windows puts spawned children in a job object that is killed as
  // soon as the main process exits. A directly spawned PowerShell worker would
  // write started/waiting, then die before it could replace files (observed).
  // Create the worker through WMI Win32_Process.Create instead: it runs in the
  // WMI provider, survives Electron exit, and only then touches the install.
  // Do not use Node detached:true either: DETACHED_PROCESS makes Windows
  // PowerShell exit 0 without running the script.
  const quoteWin = (value) => '"' + String(value).replace(/"/g, '\\"') + '"';
  const workerCmd = [psExe, ...workerArgs(entry)].map(quoteWin).join(' ');
  const helper = [
    "$ErrorActionPreference='Stop'",
    `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${psSingle(workerCmd)}; CurrentDirectory = ${psSingle(state.work)} }`,
    "if ($r.ReturnValue -ne 0) { Write-Error ('Win32_Process.Create failed: ' + $r.ReturnValue); exit 1 }",
  ].join('; ');
  const encoded = Buffer.from(helper, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    const broker = spawn(psExe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
      windowsHide: true, stdio: 'ignore',
    });
    broker.once('error', reject);
    broker.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error('Failed to start update worker (WMI helper exit ' + code + ')'));
    });
  });
}

async function recoverInterrupted(app) {
  if (!app.isPackaged || process.platform !== 'win32' || process.env.FUFUMIDI_UPDATE_TOKEN) return false;
  const root = path.dirname(process.execPath);
  let result;
  try {
    result = JSON.parse(fs.readFileSync(path.join(root, '.fufumidi-update-result.json'), 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error.code === 'ENOENT') Offline.resume(root, () => require('./paths').dataRoot());
    return false;
  }
  if (result.phase === 'complete') Offline.resume(root, () => require('./paths').dataRoot());
  // rollbackFailed is not terminal: a file lock held by AV/indexing at the first
  // rollback attempt can prevent Restore-ProgramFiles from finishing. Retry the
  // same journaled rollback on the next launch after the lock is released.
  if (!['replacing', 'verifying', 'rollbackFailed'].includes(result.phase) || !Number.isSafeInteger(result.runnerPid)) return false;
  try {
    process.kill(result.runnerPid, 0);
    // A manual launch must not write the library during a live replacement.
    app.quit();
    return true;
  }
  catch (error) { if (error.code !== 'ESRCH') return false; }
  const work = path.resolve(result.work);
  if (path.dirname(work).toLowerCase() !== root.toLowerCase() || !path.basename(work).startsWith('.fufumidi-update-')) return false;
  await launch({ work }, true);
  app.quit();
  return true;
}

async function verifyStartup({ app, dataRoot, db }) {
  const work = process.env.FUFUMIDI_UPDATE_WORK;
  const token = process.env.FUFUMIDI_UPDATE_TOKEN;
  if (!work || !token) throw new Error('Missing update credentials');
  const root = path.dirname(process.execPath);
  if (path.dirname(path.resolve(work)).toLowerCase() !== root.toLowerCase()
      || !path.basename(work).startsWith('.fufumidi-update-')) throw new Error('Invalid update directory');
  const state = JSON.parse(fs.readFileSync(path.join(work, 'transaction.json'), 'utf8'));
  if (state.token !== token || state.version !== app.getVersion()
      || path.resolve(dataRoot).toLowerCase() !== path.resolve(state.dataRoot).toLowerCase()) throw new Error('Update startup mismatch');
  checkRuntimeRequirements(root, app.getAppPath ? app.getAppPath() : path.join(root, 'resources', 'app.asar'));
  const offline = Offline.applicable(state.version);
  if (offline) Offline.preflight(root, dataRoot);
  if (state.database) {
    const digest = fs.readFileSync(path.join(work, 'database.sha256'), 'utf8');
    await db.verifyUpdateDatabase(state.database, digest);
  }
  fs.accessSync(dataRoot, fs.constants.R_OK);
  const status = await db.status();
  if (!status.ok || (state.previousDbMode === 'sqlite' && status.mode !== 'sqlite')) throw new Error('Unable to open library');
  return offline ? { work, token, offlineDataRoot: dataRoot } : { work, token };
}

async function acknowledge({ work, token, db, offlineDataRoot }) {
  fs.writeFileSync(path.join(work, 'ready'), token, { flag: 'wx' });
  const deadline = Date.now() + 15000;
  const result = path.join(path.dirname(work), '.fufumidi-update-result.json');
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The Windows worker replaces this file while we poll. A missing or
    // temporarily locked path is not proof of either commit or rollback.
    let raw;
    try { raw = fs.readFileSync(result, 'utf8'); }
    catch (error) {
      if (['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code)) continue;
      throw error;
    }
    const record = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (record.work !== work) continue;
    if (record.phase === 'rolledBack' || record.phase === 'rollbackFailed') {
      throw new Error('Update did not commit: ' + record.phase);
    }
    if (record.phase === 'complete') {
      db.commitUpdate();
      if (offlineDataRoot) Offline.resume(path.dirname(work), () => offlineDataRoot);
      delete process.env.FUFUMIDI_UPDATE_WORK;
      delete process.env.FUFUMIDI_UPDATE_TOKEN;
      return;
    }
  }
  throw new Error('Update commit timed out');
}

/** Fail closed when a transactional app update expects a Python runtime that the
 * installed resources/python does not provide. The caller rolls the update back;
 * moving the bundled runtime itself requires the full installer path. */
function checkRuntimeRequirements(root, appPath) {
  let req;
  try {
    req = JSON.parse(fs.readFileSync(path.join(appPath, 'runtime-requirements.json'), 'utf8'));
  } catch (_) { throw new Error('Missing runtime requirements manifest'); }
  if (!req || req.runtimeApi !== 1) throw new Error('Unsupported runtime requirements manifest');
  if (req.python) {
    const dll = String(req.python.dll || '');
    const m = /^python(\d)(\d+)\.dll$/i.exec(dll);
    if (!m || (req.python.abi && String(req.python.abi).toLowerCase() !== ('cp' + m[1] + m[2]))) {
      throw new Error('Invalid Python runtime requirement');
    }
    const pyRoot = path.join(root, 'resources', 'python');
    if (!fs.existsSync(path.join(pyRoot, 'python.exe')) || !fs.existsSync(path.join(pyRoot, dll))) {
      throw new Error('Bundled Python runtime does not satisfy ' + String(req.python.version || req.python.abi || dll) + '; use the full installer');
    }
  }
  return req;
}

module.exports = { acquire, FILE, MANIFEST, DELTA_INDEX, packagesFor, hashFile, allowedFile, findFiles, validateFiles, prepare, workerEntry, workerArgs, launch, verifyStartup, acknowledge, recoverInterrupted, checkRuntimeRequirements };
