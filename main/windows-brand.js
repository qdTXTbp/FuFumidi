'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const digest = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 24);
const canonical = file => path.resolve(file).replace(/^\\\\\?\\(?=[a-z]:\\)/i, '').toLowerCase();
const same = (a, b) => !!a && path.isAbsolute(a) && canonical(a) === canonical(b);

function locations(app, env = process.env) {
  const list = [app.getPath('desktop')];
  if (env.PUBLIC) list.push(path.join(env.PUBLIC, 'Desktop'));
  const roaming = app.getPath('appData');
  for (const base of [roaming, env.ProgramData].filter(Boolean)) {
    const programs = path.join(base, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    list.push(programs, path.join(programs, 'FuFumidi'), path.join(programs, 'Startup'));
  }
  const quick = path.join(roaming, 'Microsoft', 'Internet Explorer', 'Quick Launch');
  const pinned = path.join(quick, 'User Pinned');
  list.push(quick, path.join(pinned, 'TaskBar'), path.join(pinned, 'StartMenu'), path.join(pinned, 'ImplicitAppShortcuts'));
  return [...new Set(list)];
}

// A machine-wide shortcut cannot depend on a single user's private profile.
// Use the installation's embedded icon there. Private pins can use the
// content-addressed copy so Explorer sees a new path when the artwork changes.
function sharedLocations(env = process.env) {
  const dirs = [];
  if (env.PUBLIC) dirs.push(path.join(env.PUBLIC, 'Desktop'));
  if (env.ProgramData) {
    const programs = path.join(env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    dirs.push(programs, path.join(programs, 'FuFumidi'), path.join(programs, 'Startup'));
  }
  return dirs;
}

// Notify only the changed paths. No command interpolation, cache deletion or Explorer restart.
const notifyScript = `
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class ShellEvents { [DllImport("shell32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)] public static extern void SHChangeNotify(int ev, uint flags, string item, IntPtr other); }'
$items = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json
foreach ($item in $items) { [ShellEvents]::SHChangeNotify(0x2000,0x2005,$item,[IntPtr]::Zero) }
`;
function notifyExplorer(files) {
  const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    const child = execFile(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(notifyScript, 'utf16le').toString('base64')], { windowsHide: true, timeout: 15000 },
    err => err ? reject(err) : resolve());
    child.stdin.on('error', reject);
    child.stdin.end(Buffer.from(JSON.stringify(files)).toString('base64'));
  });
}

async function storeFile(file, bytes) {
  const tmp = file + '.' + randomUUID();
  await fs.writeFile(tmp, bytes, { flag: 'wx' });
  try { await fs.rename(tmp, file); }
  finally { await fs.rm(tmp, { force: true }); }
}

async function syncIcons({ win, shell, exe, appId, version, dirs, cache, bytes, afterUpdate, notify,
  sharedDirs = [], onIconReady }) {
  const shared = new Set(sharedDirs.map(canonical));
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== 65536 || !bytes.readUInt16LE(4)) throw Error('Invalid app icon');
  await fs.mkdir(cache, { recursive: true });
  if (!(await fs.lstat(cache)).isDirectory()) throw Error('Invalid icon cache');
  const icon = path.join(cache, 'FuFumidi-' + digest(bytes) + '.ico');
  const marker = path.join(cache, 'current');
  const read = file => fs.readFile(file).catch(err => { if (err.code !== 'ENOENT') throw err; return Buffer.alloc(0); });
  const needsCopy = !(await read(icon)).equals(bytes);
  if (needsCopy) await storeFile(icon, bytes);
  onIconReady?.(icon);
  if (!win.isDestroyed()) win.setAppDetails({
    appId, appIconPath: icon, appIconIndex: 0, relaunchCommand: '"' + exe + '"', relaunchDisplayName: 'FuFumidi',
  });
  // A new pin or an installer rewriting a .lnk can arrive after commit.
  // Check file metadata before skipping COM and Explorer on normal launches.
  const links = new Map();
  let failed = 0;
  let unreadable = false;
  async function remember(link) {
    try {
      const stat = await fs.lstat(link);
      if (stat.isFile() && stat.nlink === 1) links.set(link, [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);
    } catch (err) { if (err.code !== 'ENOENT') failed++; }
  }
  async function scan(dir, includeGroups) {
    try {
      if (!(await fs.lstat(dir)).isDirectory()) return;
      const entries = await fs.readdir(dir, { withFileTypes: true });
      await Promise.all(entries.filter(e => e.isFile() && /\.lnk$/i.test(e.name))
        .map(e => remember(path.join(dir, e.name))));
      // Only this shell folder groups pins in per-app subdirectories.
      if (includeGroups) {
        for (const e of entries) if (e.isDirectory()) await scan(path.join(dir, e.name), false);
      }
    } catch (err) { if (err.code !== 'ENOENT') failed++; }
  }
  for (const dir of dirs) await scan(dir, path.basename(dir) === 'ImplicitAppShortcuts');
  const files = [...links.keys()].sort();
  const fingerprint = () => digest(JSON.stringify([version, exe, icon, appId, [...shared], files.map(f => [f, links.get(f)])]));
  // Electron can return a generic COM error for both a transient lock and
  // a permanently malformed third-party link. Retry these once per day.
  const retryKey = () => fingerprint() + '-' + Math.floor(Date.now() / 86400000);
  if (!afterUpdate && !needsCopy && !failed) {
    const previous = (await read(marker)).toString();
    if (previous === fingerprint() || previous === retryKey()) return;
  }
  await fs.rm(marker, { force: true });
  const changed = [exe, icon];
  for (const link of files) {
    let data;
    try { data = shell.readShortcutLink(link); }
    catch (err) {
      if (err.code === 'EBUSY' || err.code === 'EAGAIN') failed++;
      else unreadable = true;
      continue;
    }
    if (!same(data.target, exe)) continue;
    changed.push(link);
    const targetIcon = shared.has(canonical(path.dirname(link))) ? exe : icon;
    const current = item => same(item.icon, targetIcon) && item.iconIndex === 0 && item.appUserModelId === appId;
    if (current(data)) continue;
    try {
      if (!shell.writeShortcutLink(link, 'update', { icon: targetIcon, iconIndex: 0, appUserModelId: appId })) failed++;
      else {
        await remember(link);
        const saved = shell.readShortcutLink(link);
        if (!same(saved.target, exe) || !current(saved)) failed++;
      }
    } catch { failed++; }
  }
  await notify(changed);
  if (failed) throw Error('Some Windows shortcut locations could not be refreshed');
  await storeFile(marker, unreadable ? retryKey() : fingerprint());
}

async function refreshBrand({ app, win, shell, rootDir, appId, afterUpdate }) {
  if (!app.isPackaged || process.platform !== 'win32' || process.env.FUFUMIDI_E2E || process.env.FUFUMIDI_UPDATE_TOKEN) return;
  let ready = false;
  const onIconReady = icon => {
    ready = true;
    app.emit('fufumidi:windows-brand-ready', icon);
  };
  try {
    const bytes = await fs.readFile(path.join(rootDir, 'renderer', 'dist', 'app-icon.ico'));
    await syncIcons({ win, shell, exe: process.execPath, appId, version: app.getVersion(), dirs: locations(app),
      cache: path.join(app.getPath('userData'), 'shell-icons'), bytes, afterUpdate, notify: notifyExplorer,
      sharedDirs: sharedLocations(), onIconReady });
  } finally {
    // Keep file associations functional even when icon storage is unavailable.
    if (!ready) onIconReady('');
  }
}

module.exports = { refreshBrand, syncIcons, notifyExplorer, locations };
