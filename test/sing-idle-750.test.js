const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

test('real Vue idle preview respects playback, A/B, visibility and local render guards', async t => {
  const front = path.resolve(__dirname, '../frontend');
  const esbuild = require(path.join(front, 'node_modules/esbuild'));
  const bundle = esbuild.buildSync({
    stdin: {
      resolveDir: front,
      contents: [
        "export { createPinia } from 'pinia';",
        "export { createRenderer, nextTick, ref } from 'vue';",
        "export { useSingerStore } from './src/stores/singer.ts';",
        "export { useIdleRender } from './src/core/useIdleRender.ts';",
        "export { useTasksStore } from './src/stores/tasks.ts';",
        "export { composeSegments } from './src/core/phrase_render.js';",
      ].join('\n'),
    },
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent',
  });
  const previous = new Map(['window', 'document', 'localStorage', 'setTimeout', 'clearTimeout']
    .map(k => [k, global[k]]));
  let app;
  t.after(() => {
    app?.unmount();
    for (const [k, v] of previous) {
      if (v === undefined) delete global[k];
      else global[k] = v;
    }
  });
  const timers = new Set();
  let resolve, calls = 0;
  global.window = { fuBridge: {
    convert() {},
    diffsingerRender: () => {
      calls++;
      return new Promise(done => { resolve = done; });
    },
  } };
  global.localStorage = { getItem() { return null; }, setItem() {} };
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, require);
  const { createPinia, createRenderer, nextTick, ref, useSingerStore, useTasksStore, useIdleRender } = mod.exports;
  global.document = new EventTarget();
  global.setTimeout = fn => { timers.add(fn); return fn; };
  global.clearTimeout = fn => timers.delete(fn);
  function run() {
    assert.equal(timers.size, 1);
    const [fn] = timers;
    timers.delete(fn);
    return fn();
  }

  const pinia = createPinia();
  const s = useSingerStore(pinia);
  const tasks = useTasksStore(pinia);
  const paused = ref(false);
  const tr = s.tracks[0];
  tr.engine = 'diffsinger';
  tr.singer = 'voice';
  tr.notes = [{ id: 'a', startBeat: 0, durBeat: 1, pitch: 60, lyric: 'a' }];
  let control;
  const { createApp } = createRenderer({ insert() {}, remove() {}, createComment: () => ({}) });
  app = createApp({ setup() { control = useIdleRender(() => paused.value); return () => null; } });
  app.use(pinia);
  app.mount({});
  await nextTick();
  assert.equal(timers.size, 0, 'manual first render only');
  const take = new Uint8Array([1, 2]);
  s._acceptResult({ ok: true, bytes: take }, 'DiffSinger', tr.id);
  tr.notes[0].pitch++;
  await nextTick();
  assert.equal(timers.size, 1);
  tr.muted = true;
  await nextTick();
  assert.equal(timers.size, 0);
  tr.muted = false;
  s.abWhich = 'A';
  await nextTick();
  assert.equal(timers.size, 0);
  s.abWhich = 'B';
  paused.value = true;
  await nextTick();
  assert.equal(timers.size, 0);
  paused.value = false;
  tasks.mainTasks = [{ status: 'running' }];
  await nextTick();
  assert.equal(timers.size, 0);
  tasks.mainTasks = [];
  await nextTick();

  const old = run();
  assert.equal(calls, 1);
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  resolve({ ok: true, bytes: new Uint8Array([3]) });
  await old;
  await nextTick();
  assert.equal(s.renderByTrack[tr.id], take);
  assert.equal(s.renderPrevByTrack[tr.id], undefined);
  const retry = run();
  const updated = mod.exports.composeSegments([], 20, 8000);
  resolve({ ok: true, bytes: updated });
  await retry;
  await nextTick();
  assert.equal(calls, 2);
  assert.equal(s.renderPrevByTrack[tr.id], take);
  assert.equal(s.renderByTrack[tr.id], updated);
  assert.equal(control.phase.value, 'idle');
  assert.equal(timers.size, 0);

  tr.notes[0].pitch++;
  await nextTick();
  const pending = run();
  control.enabled.value = false;
  resolve({ ok: true, bytes: new Uint8Array([5]) });
  await pending;
  assert.equal(s.renderByTrack[tr.id], updated);
  assert.equal(timers.size, 0);
});
