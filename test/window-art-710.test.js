'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { windowIcon } = require('../main/window-icon');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-art-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const resources = path.join(root, 'resources');
  const application = path.join(resources, 'app');
  const ui = path.join(application, 'renderer', 'dist');
  const build = path.join(application, 'build');
  fs.mkdirSync(ui, { recursive: true });
  fs.mkdirSync(build, { recursive: true });
  const write = file => fs.writeFileSync(file, path.basename(file));
  return { root, resources, application, ui, build, write };
}

test('window artwork follows the updated application before the old on-disk resources', t => {
  const { application, resources, ui, build, write } = fixture(t);
  assert.equal(windowIcon(application, resources), undefined);
  for (const file of [path.join(build, 'icon.ico'), path.join(build, 'icon.png'),
    path.join(resources, 'icon.png'), path.join(ui, 'app-icon.png')]) {
    write(file);
    assert.equal(windowIcon(application, resources), file);
  }
});

test('missing or empty window artwork falls back without reading an unrelated working directory icon', t => {
  const { application, resources, ui, build, write } = fixture(t);
  fs.mkdirSync(path.join(ui, 'app-icon.png'));
  fs.writeFileSync(path.join(resources, 'icon.png'), '');
  const icon = path.join(build, 'icon.ico');
  write(icon);
  assert.equal(windowIcon(application, resources), icon);
  assert.equal(windowIcon(application, ''), icon);
});

test('startup, main and editing guide windows all pass the same current icon to Electron', t => {
  const { application, ui, write } = fixture(t);
  const currentIcon = path.join(ui, 'app-icon.png');
  write(currentIcon);
  write(path.join(ui, 'index.html'));
  write(path.join(ui, 'splash.html'));
  const main = path.join(application, 'main');
  fs.mkdirSync(main);
  for (const file of ['system-ipc.js', 'window-close.js', 'window-icon.js', 'window.js', 'splash.js'])
    fs.copyFileSync(path.resolve(__dirname, '..', 'main', file), path.join(main, file));
  // No Electron data directories or settings are needed for this IPC handler.
  fs.writeFileSync(path.join(main, 'paths.js'), 'module.exports = {};');
  const windows = [];
  class BrowserWindow {
    constructor(options) {
      windows.push(this);
      this.options = options;
      this.webContents = { on() {}, setWindowOpenHandler() {} };
    }
    once() {}
    setMenuBarVisibility() {}
    loadFile(file) { this.file = file; }
  }
  const screen = { getPrimaryDisplay: () => ({ workArea: { width: 960, height: 600 } }) };
  require(path.join(main, 'splash.js')).create({ BrowserWindow, rootDir: application, screen });
  require(path.join(main, 'window.js')).createWindow({ BrowserWindow, rootDir: application });
  const handlers = new Map();
  require(path.join(main, 'system-ipc.js')).registerSystemIpc({
    BrowserWindow, path, fs, ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
  });
  assert.equal(typeof handlers.get('win:answerClose'), 'function');
  handlers.get('guide:openEdit')();
  assert.deepEqual(windows.map(w => path.basename(w.file)), ['splash.html', 'index.html', 'edit-guide.html']);
  for (const w of windows) assert.equal(w.options.icon, currentIcon);
});

test('favicon and startup avatar are exactly the medium and large source ICO frames', () => {
  const base = path.resolve(__dirname, '..');
  const bytes = fs.readFileSync(path.join(base, 'build/icon.ico'));
  const frames = new Map();
  for (let i = 0; i < bytes.readUInt16LE(4); i++) {
    const entry = 6 + i * 16;
    const size = bytes[entry] || 256;
    const offset = bytes.readUInt32LE(entry + 12);
    frames.set(size, bytes.subarray(offset, offset + bytes.readUInt32LE(entry + 8)));
  }
  for (const [size, file] of [[64, 'favicon.png'], [128, 'splash-logo.png']]) {
    const image = fs.readFileSync(path.join(base, 'frontend/public', file));
    assert.ok(frames.has(size) && frames.get(size).equals(image), file);
  }
});
