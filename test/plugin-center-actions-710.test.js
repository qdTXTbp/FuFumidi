'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stripTypeScriptTypes } = require('node:module');
const vm = require('node:vm');

// Run the actual setup handlers with isolated bridge promises. No Electron,
// mounted Vue app, network or user plugins are required.
function center(plugins) {
  const file = path.resolve(__dirname, '../frontend/src/views/PluginCenter.vue');
  const source = fs.readFileSync(file, 'utf8').split('<script setup lang="ts">')[1].split('</script>')[0];
  const setup = stripTypeScriptTypes(source.replace(/^import .*;$/gm, ''));
  let guard;
  const messages = [];
  const noop = () => {};
  const ui = vm.runInNewContext(setup + '\n({ askUninstall, closeUninstall, doUninstall, uninstallTarget, runCommand, localPlugins, loadLocal })', {
    useAppStore: () => ({ toast: message => messages.push(message) }),
    ref: value => ({ value }), computed: getter => ({ get value() { return getter(); } }),
    useUpdateGuard: fn => { guard = fn; }, protectWrite: fn => fn(), t: key => key,
    onMounted: noop, onBeforeUnmount: noop, ...require('./plugin-center-fixture.cjs')(), watch: noop, window: { fuBridge: { plugins } },
  });
  return { ...ui, guard, messages };
}

test('uninstall ignores double clicks and refreshes plugin state after failure before retry', async () => {
  const plugin = { id: 'sample', name: 'Sample' };
  let finish;
  let calls = 0;
  const ui = center({
    uninstall: () => ++calls === 1 ? new Promise(resolve => { finish = resolve; }) : { ok: true },
    list: () => calls === 1 ? [{ ...plugin, status: 'failed' }] : [],
    catalog: () => ({ ok: true, plugins: [] }),
  });
  ui.askUninstall(plugin);
  const removing = ui.doUninstall();
  await ui.doUninstall();
  ui.closeUninstall();
  assert.equal(calls, 1);
  assert.equal(ui.guard(), 'PLUGIN_ACTIVE');
  assert.equal(ui.uninstallTarget.value, plugin);
  finish({ ok: false, error: 'locked' });
  await removing;
  assert.equal(ui.localPlugins.value[0].status, 'failed');
  assert.equal(ui.guard(), null);
  assert.equal(ui.messages[0], 'locked');
  await ui.doUninstall();
  assert.equal(calls, 2);
  assert.equal(ui.uninstallTarget.value, null);
  assert.equal(ui.localPlugins.value.length, 0);
});

test('plugin command blocks app updates, skips double click and releases guard on IPC error', async () => {
  let fail;
  let calls = 0;
  const ui = center({
    invoke: () => ++calls === 1 ? new Promise((_, reject) => { fail = reject; }) : { ok: true },
  });
  const plugin = { id: 'sample' };
  const running = ui.runCommand(plugin, 'render');
  await ui.runCommand(plugin, 'render');
  assert.equal(calls, 1);
  assert.equal(ui.guard(), 'PLUGIN_ACTIVE');
  fail(new Error('disconnected'));
  await running;
  assert.equal(ui.guard(), null);
  await ui.runCommand(plugin, 'render');
  assert.equal(calls, 2);
  assert.equal(ui.guard(), null);
});

test('an old plugin list cannot override newer state after a stop', async () => {
  let finish;
  let calls = 0;
  const ui = center({
    list: () => ++calls === 1 ? new Promise(resolve => { finish = resolve; }) : [{ status: 'disabled' }],
  });
  const old = ui.loadLocal();
  await ui.loadLocal();
  finish([{ status: 'ready' }]);
  await old;
  assert.equal(ui.localPlugins.value[0].status, 'disabled');
});
