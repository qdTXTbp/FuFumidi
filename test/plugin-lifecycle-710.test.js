'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createRequire, stripTypeScriptTypes } = require('node:module');
const { createHash } = require('node:crypto');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const AdmZip = require('adm-zip');
const root = path.resolve(__dirname, '..');
const { ref, computed } = createRequire(path.join(root, 'frontend/package.json'))('vue');
const id = 'fixture-710';

function fixture(dir, version, broken = false) {
  const zip = new AdmZip();
  const manifest = {
    id, name: 'Fixture', description: 'Offline test', author: 'Test', version,
    entry: 'index.js', renderer: 'ui.js', apiVersion: 1,
    commands: ['version', 'save'], permissions: ['commands', 'settings', 'ui'],
  };
  const entry = broken ? "ctx.settings.set('broken', true); throw new Error('activation rejected');" :
    "ctx.commands.register('version', () => '" + version + "');" +
    "ctx.commands.register('save', () => { ctx.settings.set('saved', '" + version + "'); return ctx.settings.get(); });";
  zip.addFile('plugin.json', Buffer.from(JSON.stringify(manifest)));
  zip.addFile('index.js', Buffer.from('module.exports = ctx => { ' + entry + ' };'));
  zip.addFile('ui.js', Buffer.from('// Fixture UI ' + version));
  const file = path.join(dir, version + '.zip');
  fs.writeFileSync(file, zip.toBuffer());
  return file;
}

// Use the real plugin IPC handlers, ZIP installer, registry and worker. Only the
// file picker, cache paths and network catalog are replaced. No Electron startup.
function backend(dir) {
  const sender = new EventEmitter(), handlers = new Map(), events = new EventEmitter();
  let file;
  const electron = { dialog: { showOpenDialog: async () => ({filePaths: [file]}) } };
  const paths = {tempDir: () => dir};
  function load(fileName, deps) {
    const filename = path.join(root, 'main', fileName);
    const req = createRequire(filename);
    const mod = { exports: {} };
    vm.compileFunction(fs.readFileSync(filename, 'utf8'), ['require','module','__dirname'], {filename})(
      key => Object.hasOwn(deps, key) ? deps[key] : req(key), mod, path.join(dir, 'empty-app/main'));
    return mod.exports;
  }
  const installer = load('plugin-install.js', { './paths':paths });
  const { createPluginService } = load('plugins.js', {electron, './paths':paths, './plugin-install':installer});
  const settingsPath = path.join(dir, 'settings.json');
  const readSettings = () => JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  const writeSettings = settings => fs.writeFileSync(settingsPath, JSON.stringify(settings));
  writeSettings({ plugins_enabled:[], plugins:{}, plugin_signing_pubkey:'fixture' });
  const service = createPluginService({
    app:{getPath:() => dir, getVersion:() => '7.1.0'}, fs, path, readSettings, writeSettings,
    ipcMain:{ handle:(k,fn) => handlers.set(k,fn), on(){} },
    BrowserWindow:{ getAllWindows:() => [{isDestroyed:() => false, webContents:{ send:(...args) => events.emit(...args) }}] },
  });
  service.registerPluginsIpc();
  const bridge = {
    catalog: async () => ({ok:true, plugins:[]}),
    onState(fn) { events.on('plugins:state',fn); return () => events.off('plugins:state',fn); },
  };
  for (const name of ['list','importZip','confirmInstall','cancelInstall','setEnabled','invoke','getUi','rollback','uninstall','installedList']) {
    bridge[name] = async (...args) => handlers.get('plugins:' + name)({sender}, ...args);
  }
  return { bridge, service, readSettings, choose: value => { file = value; } };
}

function center(plugins) {
  const filename = path.join(root,'frontend/src/views/PluginCenter.vue');
  const source = fs.readFileSync(filename,'utf8').split('<script setup lang="ts">')[1].split('</script>')[0];
  const setup = stripTypeScriptTypes(source.replace(/^import .*;$/gm, ''));
  let guard, mount, unmount;
  const messages = [];
  const ui = vm.runInNewContext(setup + '\n({download,confirm,doInstall,cancel,loadLocal,localPlugins,openDetails,closeDetails,detailTarget,' +
    'togglePlugin,openPlugin,uiPlugin,runCommand,rollback,askUninstall,uninstallKeepSettings,doUninstall,installError,tab})', {
    ref, computed, window:{fuBridge:{plugins}}, useUpdateGuard:fn => { guard = fn; }, t:x=>x, protectWrite:fn=>fn(),
    ...require('./plugin-center-fixture.cjs')(), onMounted:fn=>{mount=fn;}, onBeforeUnmount:fn=>{unmount=fn;},
    useAppStore:()=>({toast:(text, kind)=>messages.push({text,kind}), confirmDialog:async()=>true}),
  });
  mount();
  return { ...ui, guard, unmount, messages,
    // Installation triggers a store watcher which refreshes the tab asynchronously.
    async doInstall() {
      await ui.doInstall();
      await new Promise(resolve => setImmediate(resolve));
    },
    current:()=>ui.localPlugins.value.find(p=>p.id===id) };
}

function isolated(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-plugin-710-'));
  const host = backend(dir);
  const ui = center(host.bridge);
  t.after(async () => {
    ui.unmount();
    await host.service.pluginHost.quiesce(id);
    fs.rmSync(dir, {recursive:true, force:true});
  });
  async function preview(version,broken) {
    const file = fixture(dir,version,broken);
    host.choose(file);
    await ui.download();
    const pkg = ui.confirm.value;
    assert.ok(pkg, JSON.stringify(ui.messages));
    assert.equal(pkg.manifest.version,version);
    assert.equal(pkg.sha256,createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
    return pkg;
  }
  return { ...host, ui, preview, dir };
}

test('local ZIP preview, cancel, confirmation, details and worker enable/disable', async t => {
  const {ui,bridge,preview} = isolated(t);
  const first = await preview('1.0.0');
  assert.equal(first.manifest.signature.state, 'unsigned');
  assert.deepEqual(Array.from(first.manifest.permissions),['commands','settings','ui']);
  assert.equal(first.fileCount,3);
  assert.equal(ui.guard(),'PLUGIN_ACTIVE');
  assert.equal((await bridge.installedList()).plugins.length,0);
  ui.cancel();
  assert.equal(ui.guard(),null);
  assert.equal((await bridge.confirmInstall(first.token)).ok,false);
  const approved = await preview('1.0.0');
  await ui.doInstall();
  assert.equal(ui.tab.value,'installed',ui.installError.value);
  assert.equal(ui.current().status,'disabled');
  ui.openDetails(ui.current());
  const detail = ui.detailTarget.value;
  assert.equal(detail.description,'Offline test');
  assert.equal(detail.receipt.source,'local');
  assert.equal(detail.receipt.sha256,approved.sha256);
  assert.equal(detail.hasUi,true);
  assert.equal((await bridge.getUi(id)).ok,false);
  await ui.togglePlugin(detail,true,true);
  assert.equal(ui.detailTarget.value.status,'ready');
  assert.equal(ui.uiPlugin.value.status,'ready');
  assert.deepEqual(Array.from(ui.detailTarget.value.userCommands),['version','save']);
  assert.equal((await bridge.getUi(id)).code,'// Fixture UI 1.0.0');
  assert.equal((await bridge.invoke(id,'version',{})).result,'1.0.0');
  ui.uiPlugin.value = null;
  await ui.togglePlugin(ui.current(),false);
  assert.equal(ui.detailTarget.value.status,'disabled');
  assert.equal((await bridge.invoke(id,'version',{})).ok,false);
  assert.equal((await bridge.getUi(id)).ok,false);
});

test('active upgrade, failed activation preservation, rollback and uninstall with or without settings', async t => {
  const {ui,bridge,preview,readSettings} = isolated(t);
  const first = await preview('1.0.0');
  await ui.doInstall();
  await ui.togglePlugin(ui.current(),true);
  await ui.runCommand(ui.current(),'save');
  assert.deepEqual(readSettings().plugins[id],{saved:'1.0.0'});
  const next = await preview('2.0.0');
  assert.equal(next.existing.version,'1.0.0');
  await ui.doInstall();
  assert.equal(ui.current().previousVersion,'1.0.0',ui.installError.value);
  assert.equal((await bridge.invoke(id,'version',{})).result,'2.0.0');
  await ui.runCommand(ui.current(),'save');
  const dir = ui.current().dir;
  await preview('3.0.0',true);
  await ui.doInstall();
  assert.match(ui.installError.value,/activation rejected/);
  assert.equal(ui.confirm.value.failed,true);
  ui.cancel();
  assert.equal(ui.current().status,'ready');
  assert.equal(ui.current().dir,dir);
  assert.equal(ui.current().version,'2.0.0');
  assert.equal(ui.current().receipt.sha256,next.sha256);
  assert.equal(ui.current().previousVersion,'1.0.0');
  assert.equal((await bridge.invoke(id,'version',{})).result,'2.0.0');
  assert.deepEqual(readSettings().plugins[id],{saved:'2.0.0'});
  await ui.rollback(ui.current());
  assert.equal(ui.current().receipt.sha256,first.sha256);
  assert.equal((await bridge.invoke(id,'version',{})).result,'1.0.0');
  assert.deepEqual(readSettings().plugins[id],{saved:'1.0.0'});
  for (const keep of [true,false]) {
    ui.askUninstall(ui.current());
    ui.uninstallKeepSettings.value=keep;
    await ui.doUninstall();
    assert.equal(ui.current(),undefined);
    assert.deepEqual(readSettings().plugins_enabled,[]);
    assert.equal((await bridge.installedList()).plugins.length,0);
    assert.deepEqual(readSettings().plugins[id],keep ? {saved:'1.0.0'} : undefined);
    if (keep) {
      await preview('1.0.0');
      await ui.doInstall();
      assert.equal(ui.current().status,'disabled');
    }
  }
});

test('a failed rollback returns control only when the pre-rollback version is usable', async t => {
  const {ui,bridge,preview,readSettings} = isolated(t);
  // Disabled plugins are installed without running their entry. The broken v1
  // only attempts activation when rolling back an already active v2.
  await preview('1.0.0', true);
  await ui.doInstall();
  const second = await preview('2.0.0');
  await ui.doInstall();
  await ui.togglePlugin(ui.current(),true);
  await ui.runCommand(ui.current(),'save');
  await ui.rollback(ui.current());
  assert.match(ui.messages.at(-1).text,/activation rejected/);
  assert.equal(ui.guard(),null);
  assert.equal(ui.current().status,'ready');
  assert.equal(ui.current().version,'2.0.0');
  assert.equal(ui.current().receipt.sha256,second.sha256);
  assert.deepEqual(readSettings().plugins[id],{saved:'2.0.0'});
  assert.equal((await bridge.invoke(id,'version',{})).result,'2.0.0');
});

test('a changed local preview is rejected without interrupting the active plugin', async t => {
  const {ui,bridge,preview,dir} = isolated(t);
  const first = await preview('1.0.0');
  await ui.doInstall();
  await ui.togglePlugin(ui.current(),true);
  const update = await preview('2.0.0');
  const staged = path.join(dir,'plugin-install', update.token + '.zip');
  fs.appendFileSync(staged, 'changed');
  await ui.doInstall();
  assert.equal(ui.confirm.value.failed,true);
  assert.ok(ui.installError.value);
  assert.equal(fs.existsSync(staged),false);
  assert.equal(ui.current().receipt.sha256,first.sha256);
  assert.equal((await bridge.invoke(id,'version',{})).result,'1.0.0');
  ui.cancel();
  const retry = await preview('2.0.0');
  assert.equal(retry.existing.version,'1.0.0');
  ui.cancel();
});
