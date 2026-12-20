import test from 'node:test';
import { compileFunction } from 'node:vm';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import * as batch from '../src/core/ai_batch.js';
import { queueProjectImport, takeProjectImport } from '../src/core/project_import_queue.js';
import { prepareAiMidi } from '../src/core/ai_midi.js';
import { registerAiIpc } from '../../main/ai-generate.js';

delete process.env.FUFUMIDI_AI_API_KEY;
delete process.env.FUFUMIDI_AI_CMD;
process.env.FUFUMIDI_AI_ENDPOINT = 'https://fixture.invalid/synthetic';
process.env.FUFUMIDI_AI_MODEL = 'fixture';
const score = { bpm: 120, tracks: [{ program: 0, notes: [[0, 480, 64, 85], [480, 480, 67, 80]] }] };
const source = readFileSync(new URL('../src/components/AiStudio.vue', import.meta.url), 'utf8')
  .split('<script setup>')[1].split('</script>')[0].replace(/^import .*;$/gm, '')
  .replace('import.meta.url', JSON.stringify(import.meta.url));

// Real assistant handlers, IPC, response parsing, queue and MIDI validator.
// Emulate only Vue bindings and the platform, worker, timers and library boundary.
async function assistant(t, audio = false) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ai-offline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = ['one', 'two', 'three'].map(id => {
    const file = path.join(dir, 'fixture-' + id + '.wav');
    writeFileSync(file, id);
    return file;
  });
  const tasks = { assistant: [] }, calls = [], imports = [], handlers = {}, sender = new EventEmitter();
  const flags = { stall: false, rejectImport: false, rateLimit: false };
  const timers = new Map();
  const scheduled = () => { for (const fn of [...timers.keys()]) fn(); };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.hostname, 'fixture.invalid');
    assert.equal(options.headers.Authorization, undefined);
    if (audio) {
      const file = options.body.get('audio');
      assert.equal(file.name, 'input.wav');
      const id = await file.text();
      calls.push(id);
      if (flags.rateLimit && id === 'two') return new Response('hidden', { status: 429 });
      return new Response(prepareAiMidi({ ok: true, score, meta: { aiGenerated: true } }).bytes);
    }
    calls.push('generate');
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(score) } }] });
  });
  registerAiIpc({
    ipcMain: { handle: (k, fn) => { handlers[k] = fn; } }, app: { getPath: () => dir },
    readSettings: () => ({ 'ai.enabled': true, 'ai.provider_cmd': audio ? '@midi-api' : '@platform' }),
    dialog: { showOpenDialog: async () => ({ filePaths: files }) },
  });
  const call = (name, value) => handlers['ai:' + name]({ sender }, value);
  const ai = {
    generate: job => call('generate', job), pickAudio: () => call('pick-audio'),
    cancel: async () => call('cancel'),
  };
  const views = [], preferences = new Map();
  const app = { songs: [], setView: name => views.push(name), toast() {}, async importFiles(items, _, opts) {
    if (flags.rejectImport) return [];
    assert.equal(opts.checkedMidi.bytes, items[0].bytes);
    assert.equal(opts.background, true);
    assert.equal(Buffer.from(items[0].bytes.slice(0, 4)).toString(), 'MThd');
    imports.push(items[0].name);
    return ['id' + imports.length];
  } };
  class Worker {
    postMessage(input, transfer) {
      const cloned = structuredClone(input, { transfer });
      if (!flags.stall) queueMicrotask(() => this.onmessage({ data: prepareAiMidi(cloned) }));
      flags.onValidation?.();
    }
    terminate() {}
  }
  const noop = () => {};
  let blocker;
  const env = {
    ...batch, Worker, queueProjectImport, window: { fuBridge: { ai } }, defineProps: () => ({}),
    localStorage: { setItem: (k, v) => preferences.set(k, v), getItem: k => preferences.get(k) },
    ref: value => ({ value }), computed: read => ({ get value() { return read(); } }),
    useAppStore: () => app, useTasksStore: () => tasks, useUpdateGuard: fn => { blocker = fn; },
    onActivated: noop, onDeactivated: noop, onBeforeUnmount: noop, watch: noop, t: key => key,
    setTimeout: (fn, ms) => { timers.set(fn, ms); return fn; }, clearTimeout: fn => timers.delete(fn),
  };
  const setup = compileFunction(source + '\nreturn {run,stop,choose,importResult,panel,prompt,status,confirmed,transcribe,queue,running,pauseAfter,visit,sendToSinger,save,title,templateName,templates,readTemplates,saveTemplate,applyTemplate,message,open,songAvailable};', Object.keys(env));
  const ui = setup(...Object.values(env));
  ui.panel.value = { open: true, close() { this.open = false; }, showModal() { this.open = true; } };
  ui.status.value = call('status');
  ui.transcribe.value = audio;
  if (audio) await ui.choose();
  else ui.prompt.value = 'Synthetic composition';
  const run = (retry = false, only) => { ui.confirmed.value = true; return ui.run(retry, only); };
  return { ...ui, app, preferences, views, bridge: env.window.fuBridge, run, checkLocal: row => ui.run(true, row), calls, imports, flags, tasks, scheduled, timers, blocker };
}

test('offline composition: a silent validator times out, releases busy state and retries the existing answer', { timeout: 5000 }, async t => {
  const ui = await assistant(t);
  ui.flags.stall = true;
  let delays;
  ui.flags.onValidation = () => { delays = [...ui.timers.values()]; queueMicrotask(ui.scheduled); };
  await ui.run();
  assert.deepEqual(delays, [60000]);
  const row = ui.queue.value[0];
  assert.equal(ui.running.value, false);
  assert.equal(row.phase, 'failed');
  assert.equal(ui.blocker(), 'UNSAVED');
  ui.flags.stall = false;
  ui.status.value = { ready: false, code: 'disabled' };
  assert.equal(ui.confirmed.value, false);
  await ui.checkLocal(row);
  assert.deepEqual(ui.calls, ['generate']);
  assert.equal(ui.imports.length, 1);
  assert.equal(ui.tasks.assistant.length, 1);
  assert.equal(ui.tasks.assistant[0].status, 'done');
  assert.equal(ui.blocker(), null);
  assert.equal(ui.timers.size, 0);
});

test('offline transcription: cancel a stalled validator then resume, pause, retry 429 and import retained output once', { timeout: 5000 }, async t => {
  const ui = await assistant(t, true);
  ui.flags.stall = true;
  let delays;
  ui.flags.onValidation = () => { ui.stop(); delays = [...ui.timers.values()]; queueMicrotask(ui.scheduled); };
  await ui.run();
  assert.deepEqual(delays, [1000]);
  assert.deepEqual(ui.calls, ['one']);
  assert.equal(ui.imports.length, 0);
  assert.equal(ui.tasks.assistant[0].status, 'canceled');
  assert.equal(ui.blocker(), 'UNSAVED');
  ui.flags.stall = false;
  ui.flags.onValidation = () => { ui.pauseAfter.value = true; };
  await ui.run(true);
  assert.deepEqual(ui.calls, ['one']);
  assert.equal(ui.imports.length, 1);
  await ui.checkLocal(ui.queue.value[1]);
  assert.deepEqual(ui.calls, ['one']);
  ui.flags.onValidation = null;
  ui.flags.rateLimit = true;
  await ui.run(true);
  const second = ui.queue.value[1];
  assert.equal(second.phase, 'failed');
  ui.flags.rateLimit = false;
  ui.flags.rejectImport = true;
  await ui.run(true, second);
  assert.equal(second.phase, 'done');
  assert.ok(second.bytes);
  ui.flags.rejectImport = false;
  await Promise.all([ui.run(true), ui.run(true)]);
  await Promise.all([ui.importResult(second), ui.importResult(second)]);
  assert.deepEqual(ui.calls, ['one', 'two', 'two', 'three']);
  assert.equal(ui.imports.length, 3);
  assert.equal(new Set(ui.imports).size, 3);
  assert.equal(ui.tasks.assistant.filter(task => task.status === 'done' && !task.error).length, 3);
  assert.equal(ui.timers.size, 0);
  assert.equal(ui.blocker(), null);
});

test('assistant templates reject a trimmed duplicate, separate workflow modes and restore only allowed fields', async t => {
  const ui = await assistant(t);
  ui.templateName.value = '  Study  ';
  ui.saveTemplate();
  ui.prompt.value = 'second';
  ui.templateName.value = 'Study';
  ui.saveTemplate();
  assert.equal(ui.readTemplates().length, 1);
  assert.equal(ui.readTemplates()[0].prompt, 'Synthetic composition');
  ui.transcribe.value = true;
  ui.saveTemplate();
  assert.equal(ui.readTemplates().length, 2);
  ui.confirmed.value = true;
  ui.applyTemplate(ui.readTemplates()[1]);
  assert.equal(ui.confirmed.value, false);
  assert.deepEqual(Object.keys(ui.readTemplates()[1]).sort(), ['autoImport', 'name', 'prompt', 'seed', 'transcribe']);
  assert.equal(ui.calls.length, 0);
});

test('assistant result navigation targets the selected ID, never another song with the same name', async t => {
  const ui = await assistant(t);
  const [row] = ui.queue.value = [{ songId: 'second', name: 'Study' }];
  ui.app.songs = ['first', 'second'].map(id => ({ id, name: row.name, song: {} }));
  for (const view of ['edit', 'analyze', 'convert']) {
    ui.panel.value.open = true;
    ui.app.currentId = 'first';
    ui.app.selectSong = async id => { ui.app.currentId = id; return true; };
    await ui.visit(row, view);
    assert.equal(ui.app.currentId, 'second');
    assert.equal(ui.panel.value.open, false);
  }
  assert.deepEqual(ui.views, ['edit', 'analyze', 'convert']);
  ui.panel.value.open = true;
  ui.app.currentId = 'first';
  ui.app.selectSong = async () => true; // a newer selection won before the await resumed
  await ui.visit(row, 'edit');
  assert.equal(ui.views.length, 3);
  assert.equal(ui.panel.value.open, true);
  ui.app.songs.pop();
  await ui.visit(row, 'analyze');
  assert.ok(row.problem);
  assert.equal(ui.views.length, 3);
});

test('assistant reopening cannot inherit an older destination or a pending handoff from the previous session', async t => {
  const ui = await assistant(t);
  let finishStatus, finishSelect;
  ui.panel.value.close();
  ui.bridge.ai.status = () => new Promise(resolve => { finishStatus = resolve; });
  const old = ui.open();
  ui.panel.value.close();
  ui.bridge.ai.status = async () => ({ ready: true, destination: 'second' });
  await ui.open();
  finishStatus({ ready: true, destination: 'first' });
  await old;
  assert.equal(ui.status.value.destination, 'second');
  const [row] = ui.queue.value = [{ songId: 'target', name: 'Study' }];
  ui.app.songs = [{ id: 'target' }];
  ui.app.selectSong = () => new Promise(resolve => { finishSelect = resolve; });
  const pending = ui.visit(row, 'analyze');
  ui.panel.value.close();
  await ui.open();
  ui.app.currentId = row.songId;
  finishSelect(true);
  await pending;
  assert.equal(ui.panel.value.open, true);
  assert.deepEqual(ui.views, []);
  assert.equal(ui.calls.length, 0);
});

test('assistant availability follows the original library ID through removal and restore, never a same-name copy', async t => {
  const ui = await assistant(t);
  const rows = ['one', 'two'].map(songId => ({ songId, name: 'Study.wav', phase: 'done' }));
  ui.queue.value = rows;
  const imported = rows.map(row => ({ id: row.songId, name: 'AI - Study' }));
  ui.app.songs = [...imported];
  assert.deepEqual(rows.map(ui.songAvailable), [true, true]);
  ui.app.songs.splice(1, 1, { id: 'three', name: 'AI - Study' });
  assert.deepEqual(rows.map(ui.songAvailable), [true, false]);
  ui.app.songs.push(imported[1]);
  assert.deepEqual(rows.map(ui.songAvailable), [true, true]);
  assert.deepEqual(ui.calls, []);
});

test('assistant pending navigation is single-flight and cannot reopen a view after panel dismissal', async t => {
  const ui = await assistant(t);
  const [row] = ui.queue.value = [{ songId: 'target', name: 'Study' }];
  ui.app.songs = [{ id: 'target', name: 'Study' }];
  const selections = [];
  let finish;
  const selected = new Promise(resolve => { finish = resolve; });
  ui.app.selectSong = async id => { selections.push(id); await selected; ui.app.currentId = id; return true; };
  const first = ui.visit(row, 'convert'), second = ui.visit(row, 'edit');
  ui.panel.value.close();
  finish();
  await Promise.all([first, second]);
  assert.deepEqual(selections, ['target']);
  assert.deepEqual(ui.views, []);
  assert.equal(ui.blocker(), null);
});

test('assistant drops stale singer transfers and delivers the exact MIDI once on retry', async t => {
  const ui = await assistant(t);
  const [row] = ui.queue.value = [{ songId: 'target', name: 'Study' }];
  const { bytes } = prepareAiMidi({ ok: true, score, meta: { aiGenerated: true } });
  ui.app.songs = [{ id: row.songId, meta: { path: 'synthetic' } }];
  let finish;
  ui.bridge.readBinary = () => new Promise(resolve => { finish = resolve; });
  const late = ui.sendToSinger(row);
  ui.app.songs = [];
  finish(bytes);
  await late;
  assert.equal(takeProjectImport(), null);
  assert.deepEqual(ui.views, []);
  ui.panel.value.open = true;
  ui.app.songs = [{ id: row.songId, __dbBytes: true }];
  ui.bridge.dbSongGet = async id => id === row.songId ? { bytes } : null;
  await Promise.all([ui.sendToSinger(row), ui.sendToSinger(row)]);
  assert.deepEqual(ui.views, ['singer']);
  assert.deepEqual(takeProjectImport()?.bytes, bytes);
  assert.equal(takeProjectImport(), null);
  assert.equal(ui.calls.length, 0);
});

test('assistant keeps dotted titles and prevents duplicate saves after an import failure', async t => {
  const ui = await assistant(t);
  ui.title.value = 'Étude.2';
  ui.flags.rejectImport = true;
  await ui.run();
  const row = ui.queue.value[0];
  const saves = [];
  ui.bridge.saveBinary = async ({ name }) => { saves.push(name); return { ok: true }; };
  await Promise.all([ui.save(row), ui.save(row)]);
  assert.deepEqual(saves, ['AI - Étude.2.mid']);
  assert.equal(row.saved, true);
  assert.equal(ui.tasks.assistant[0].error, undefined);
  assert.equal(ui.blocker(), null);
  assert.deepEqual(ui.calls, ['generate']);
});
