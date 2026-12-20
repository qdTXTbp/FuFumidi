import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { createPinia, defineStore } from 'pinia';

function harness() {
  const source = readFileSync(new URL('../src/stores/tasks.ts', import.meta.url), 'utf8')
    .replace(/^(?:import |export type ).*;$/gm, '').replace('export const', 'const');
  const replies = [], listeners = [];
  const tasks = {
    onUpdate(listener) { listeners.push(listener); },
    list() { return new Promise(resolve => replies.push(resolve)); },
  };
  const useTasks = runInNewContext(stripTypeScriptTypes(source) + '\nuseTasksStore', { defineStore, fuApi: { tasks } });
  return { store: useTasks(createPinia()), listeners, replies };
}

test('cancellation events take precedence over outstanding drawer snapshots', async () => {
  const { store, listeners, replies } = harness();
  const first = store.refresh();
  assert.equal(listeners.length, 1);
  listeners[0]({ tasks: [{ id: 'download', status: 'canceled' }] });
  replies[0]([{ id: 'download', status: 'running' }]);
  await first;
  assert.equal(store.runningCount, 0);
  assert.equal(store.tasks[0].status, 'canceled');
  const old = store.refresh(), latest = store.refresh();
  replies[2]([{ id: 'retry', status: 'done' }]);
  await latest;
  replies[1]([]);
  await old;
  assert.equal(store.tasks[0].id, 'retry');
  assert.equal(listeners.length, 1);
});

test('a clear event cannot resurrect completed tasks or clear assistant work', async () => {
  const { store, listeners, replies } = harness();
  store.assistant.push({ id: 'assistant', status: 'running' });
  const pending = store.refresh();
  listeners[0]({ tasks: [] });
  replies[0]([{ id: 'install', status: 'done' }]);
  await pending;
  assert.equal(store.tasks.length, 1);
  assert.equal(store.tasks[0].id, 'assistant');
});
