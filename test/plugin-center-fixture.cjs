'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire, stripTypeScriptTypes } = require('node:module');
const frontend = createRequire(path.resolve(__dirname, '../frontend/package.json'));
const { ref, watch, nextTick } = frontend('vue');
const { createPinia, defineStore, storeToRefs } = frontend('pinia');

// Use the real per-document install store. Each fixture gets a fresh Pinia.
module.exports = function pluginFixture() {
  const file = path.resolve(__dirname, '../frontend/src/stores/pluginInstall.ts');
  const source = fs.readFileSync(file, 'utf8').replace(/^import .*;$/gm, '').replace('export const ', 'const ');
  const useInstall = vm.runInNewContext(stripTypeScriptTypes(source) + '\nusePluginInstallStore', {
    defineStore, ref, useUpdateGuard() {},
  });
  const installer = useInstall(createPinia());
  return {
    storeToRefs, nextTick, useTasksStore: () => ({ running: [] }),
    usePluginInstallStore: () => installer, onActivated() {}, onDeactivated() {},
    watch, document: { activeElement: null },
  };
};
