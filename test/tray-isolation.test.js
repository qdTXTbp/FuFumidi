const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const main = fs.readFileSync(path.resolve(__dirname, '..', 'main.js'), 'utf8');
const setup = main.slice(main.indexOf('let _tray = null;'), main.indexOf('function bundledPython()'));
const startup = main.match(/app\.on\('before-quit', \(\) => \{ app\.isQuiting = true; \}\);\s*if \(!E2E_MODE\) setupTray\([^;]+;/);
function boot(e2e, fail = false) {
  const app = new EventEmitter(), win = new EventEmitter();
  let registered = 0, removed = 0, hidden = 0;
  win.hide = () => { hidden++; };
  class Tray extends EventEmitter {
    constructor() { super(); registered++; }
    setToolTip() {}
    setContextMenu() { if (fail) throw Error('no menu'); }
    isDestroyed() { return !!removed; }
    destroy() { removed++; }
  }
  assert.ok(startup, 'tray startup must be gated for isolated windows');
  vm.runInNewContext(setup + '\n' + startup[0], {
    app, mainWin: win, E2E_MODE: e2e, process: {}, path, __dirname,
    fs: {existsSync: () => true}, readSettings: () => ({}), console: {warn() {}},
    Tray, Menu: {buildFromTemplate: items => items}
  });
  return {app, counts: () => [registered, removed, hidden],
    close() {
      let prevented = false;
      win.emit('close', {preventDefault() { prevented = true; }});
      return prevented;
    }};
}
test('isolated QA does not register or hide to the system tray', () => {
  const qa = boot(true);
  assert.equal(qa.close(), false);
  assert.deepEqual(qa.counts(), [0, 0, 0]);
  qa.app.emit('before-quit');
  assert.equal(qa.app.isQuiting, true);
});
test('normal close keeps the single icon until explicit quit', () => {
  const normal = boot(false);
  assert.equal(normal.close(), true);
  assert.deepEqual(normal.counts(), [1, 0, 1]);
  normal.app.emit('before-quit');
  assert.equal(normal.close(), false);
  normal.app.emit('will-quit');
  assert.deepEqual(normal.counts(), [1, 1, 1]);
});
test('failure to initialize the tray menu frees the icon and allows close', () => {
  const normal = boot(false, true);
  assert.equal(normal.close(), false);
  normal.app.emit('will-quit');
  assert.deepEqual(normal.counts(), [1, 1, 0]);
});
