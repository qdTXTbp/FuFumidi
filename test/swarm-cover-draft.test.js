'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { registerCoverDraftIpc } = require('../main/cover-draft');

function fixture(t, io = fs.promises) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cover-draft-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const file = path.join(root, '练习.fufucover');
  const audio = path.join(root, '音频.wav');
  fs.writeFileSync(audio, 'reference-only');
  const draft = {
    audio, preVocals: '', preInst: '', name: '我的翻唱', singerId: 's1', selectedSepId: '',
    transpose: -3, indexRate: 0, rmsMixRate: 0, protect: 0, chunkSec: 5, f0Method: 'pm',
    clarityDb: 0, previewStart: 1.25, reverbWet: 0, backingDb: -24, vocalPan: -1, ceilingDb: -0.5,
    compression: 0, doubling: true, autoLevel: false,
    segments: [{ start: 1, end: 3.25, model: '主唱', harmony: '和声', harmonyDb: -6.5, transpose: 7 }],
  };
  const handlers = {};
  const dialog = {
    async showOpenDialog() { return { filePaths: [file] }; },
    async showSaveDialog() { return { filePath: file }; },
  };
  registerCoverDraftIpc({
    fs: { promises: io }, dialog, BrowserWindow: { fromWebContents: () => ({}) },
    ipcMain: { handle(channel, handler) { handlers[channel] = handler; } },
  });
  let bridge;
  const calls = [];
  const stub = {
    contextBridge: { exposeInMainWorld(name, api) { if (name === 'fuBridge') bridge = api; } },
    ipcRenderer: { invoke(channel, ...args) {
      calls.push([channel, ...args]);
      return handlers[channel]?.({}, ...args);
    } },
  };
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname, '../preload.js'), 'utf8'), {
    require: name => { assert.equal(name, 'electron'); return stub; }, process: { env: {} },
  });
  return {
    file, root, draft, dialog, bridge, calls,
    save: (body = draft, currentPath) => bridge.coverDraftSave({ draft: body, currentPath }),
    open: () => bridge.coverDraftOpen(),
  };
}

test('preload exposes cover environment and never forwards an arbitrary draft file to open', async t => {
  const h = fixture(t);
  await h.bridge.coverEnv();
  await h.bridge.coverDraftOpen('/path/from/renderer');
  assert.deepEqual(h.calls, [['cover:env'], ['cover:draftOpen']]);
});

test('draft round trip retains zero values, model IDs and timing but excludes machine and result state', async t => {
  const h = fixture(t);
  const raw = { ...h.draft, device: 'cuda', outdir: 'private', rvcAssets: 'private', takes: ['private'],
    segments: [{ ...h.draft.segments[0], dir: 'private' }] };
  h.dialog.showSaveDialog = async () => ({ filePath: h.file.slice(0, -'.fufucover'.length) });
  assert.deepEqual(await h.save(raw), { ok: true, filePath: h.file });
  assert.doesNotMatch(fs.readFileSync(h.file, 'utf8'), /private|reference-only/);
  assert.deepEqual(await h.open(), { ok: true, filePath: h.file, draft: h.draft, missing: [] });
  const doc = JSON.parse(fs.readFileSync(h.file, 'utf8'));
  doc.draft = raw;
  fs.writeFileSync(h.file, '\uFEFF' + JSON.stringify(doc));
  assert.deepEqual((await h.open()).draft, h.draft);
});

test('moved media remain relinkable, saving a copy never overwrites the original', async t => {
  const h = fixture(t);
  const draft = { ...h.draft, singerId: '', selectedSepId: null, preVocals: h.draft.audio,
    preInst: path.join(h.root, 'missing.flac') };
  assert.equal((await h.save(draft)).ok, true);
  const before = fs.readFileSync(h.file);
  fs.renameSync(draft.audio, draft.audio + '.moved');
  const reopened = await h.open();
  assert.deepEqual(reopened.missing, ['audio', 'preVocals', 'preInst']);
  assert.deepEqual(reopened.draft, draft);
  assert.equal((await h.save(h.draft, h.file)).ok, false);
  assert.equal((await h.save(h.draft)).ok, false);
  const copy = path.join(h.root, 'copy.fufucover');
  h.dialog.showSaveDialog = async () => ({ filePath: copy });
  assert.equal((await h.save({ ...draft, name: '副本' }, h.file)).ok, true);
  assert.equal(JSON.parse(fs.readFileSync(copy, 'utf8')).draft.name, '副本');
  assert.deepEqual(fs.readFileSync(h.file), before);
});

test('draft rejects malformed references, broken pairs, conflicting regions and unsafe mix values in both directions', async t => {
  const h = fixture(t);
  const [segment] = h.draft.segments;
  for (const change of [
    { audio: '../voice.wav' }, { audio: '//server/share/a.wav' }, { audio: h.draft.audio + '.exe' },
    { preVocals: h.draft.audio }, { preInst: h.draft.audio, preVocals: h.draft.audio },
    { name: '../file' }, { name: 'NUL' }, { singerId: 'a/b' }, { selectedSepId: '..' },
    { segments: [{ ...segment, harmonyDb: -25 }] }, { segments: [{ ...segment, harmonyDb: 2 }] },
    { segments: [segment, segment] }, { segments: [{ ...segment, harmony: segment.model }] },
    { segments: Array(49).fill(segment) }, { f0Method: 'other' }, { transpose: 1.5 },
    { compression: null }, { autoLevel: 1 }, { previewStart: -1 }, { chunkSec: 601 }, { backingDb: 13 },
  ]) {
    const draft = { ...h.draft, ...change };
    assert.equal((await h.save(draft)).ok, false);
    fs.writeFileSync(h.file, JSON.stringify({ format: 'FuFumidi.Cover', version: 1, draft }));
    assert.equal((await h.open()).ok, false);
    fs.unlinkSync(h.file);
  }
  for (const content of ['{', '', Buffer.alloc(262145), JSON.stringify({ format: 'FuFumidi.Cover', version: 2, draft: h.draft })]) {
    fs.writeFileSync(h.file, content);
    assert.equal((await h.open()).ok, false);
  }
});

test('cancel and wrong extensions leave existing files untouched', async t => {
  const h = fixture(t);
  h.dialog.showOpenDialog = h.dialog.showSaveDialog = async () => ({ canceled: true });
  assert.deepEqual(await h.save(), { ok: false, canceled: true });
  assert.deepEqual(await h.open(), { ok: false, canceled: true });
  h.dialog.showSaveDialog = async () => ({ filePath: h.draft.audio });
  assert.equal((await h.save()).ok, false);
  assert.equal(fs.readFileSync(h.draft.audio, 'utf8'), 'reference-only');
  assert.equal(fs.existsSync(h.file), false);
});

test('an interrupted write removes only the incomplete draft and permits retry', async t => {
  const h = fixture(t, { ...fs.promises, async open(...args) {
    const handle = await fs.promises.open(...args);
    handle.sync = async () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); };
    return handle;
  } });
  assert.equal((await h.save()).ok, false);
  assert.equal(fs.existsSync(h.file), false);
  fs.writeFileSync(h.file, 'existing', { flag: 'wx' });
  assert.equal((await h.save()).ok, false);
  assert.equal(fs.readFileSync(h.file, 'utf8'), 'existing');
});
