'use strict';
// L68: cross-page result handoff (MIDI / separated audio / cover audio): FIFO, new track,
// single-step undo, dirty flag, and audioDuration() preference. Uses real Pinia store code
// bundled with the frontend esbuild; UI component wiring is checked statically.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { REPO, makeQueueHarness, waitFor } = require('./swarm-transcribe-harness.js');

const frontend = path.join(REPO, 'frontend');
const tmpDir = path.join(frontend, '.tmp');
const esbuild = require(path.join(frontend, 'node_modules', 'esbuild'));

test('L68 handoff store integration: new tracks, single undo, dirty indicator, FIFO three result kinds', async (t) => {
  fs.mkdirSync(tmpDir, { recursive: true });
  const stamp = process.pid + '-' + Date.now();
  const entry = path.join(tmpDir, 'swarm-transcribe-handoff-' + stamp + '.mjs');
  const outfile = path.join(tmpDir, 'swarm-transcribe-handoff-' + stamp + '.bundle.mjs');
  const entrySource = [
    'globalThis.window = globalThis.window || {};',
    'const { createPinia, setActivePinia } = await import("pinia");',
    'const { useSingerStore } = await import("../src/stores/singer.ts");',
    'const { queueProjectImport, takeProjectImport } = await import("../src/core/project_import_queue.js");',
    'function fresh() { setActivePinia(createPinia()); const s = useSingerStore(); s.activeTrackId = s.tracks[0].id; return s; }',
    'const out = {};',
    // MIDI handoff path: ViewSing.applyPicked with forceNew: addTrack pushes undo; applyMidiTrack must not push a second one.
    'let s = fresh();',
    'let before = s.tracks.map((x) => x.id);',
    'let baseLen = s.tracks.length;',
    'let rev0 = s.histRev;',
    'const midiTrack = { name: "voice", notes: [{ start: 0, end: 480, midi: 60 }, { start: 480, end: 960, midi: 62 }] };',
    'const midiId = s.addTrack("diffsinger");',
    's.applyMidiTrack(midiId, midiTrack, 480, 120, true, false);',
    's.patchTrack(midiId, { name: midiTrack.name });',
    'const midiTrackNow = s.tracks.find((x) => x.id === midiId);',
    'out.midi = { newTracks: s.tracks.length - baseLen, engine: midiTrackNow.engine, kind: midiTrackNow.kind, notes: midiTrackNow.notes.length, name: midiTrackNow.name, revDelta: s.histRev - rev0, dirty: s.histRev !== rev0, keptOriginal: before.every((id) => s.tracks.some((x) => x.id === id)) };',
    's.undo();',
    'out.midiUndo = { tracks: s.tracks.length, baseLen, hasNew: s.tracks.some((x) => x.id === midiId), originalStill: before.every((id) => s.tracks.some((x) => x.id === id)) };',
    // Audio handoff path (both separation result and cover result use this store method).
    's = fresh(); before = s.tracks.map((x) => x.id); baseLen = s.tracks.length; rev0 = s.histRev;',
    'const audioId = s.addAudioTrack("C:/out/result.wav", "result.wav", 12345);',
    'const audioTr = s.tracks.find((x) => x.id === audioId);',
    'out.audio = { newTracks: s.tracks.length - baseLen, kind: audioTr.kind, fileName: audioTr.audio.fileName, durationMs: audioTr.audio.durationMs, topIsAudio: s.tracks[0].id === audioId, activeIsNew: s.activeTrackId === audioId, revDelta: s.histRev - rev0, dirty: s.histRev !== rev0 };',
    's.undo();',
    'out.audioUndo = { tracks: s.tracks.length, baseLen, hasNew: s.tracks.some((x) => x.id === audioId), originalStill: before.every((id) => s.tracks.some((x) => x.id === id)) };',
    // ViewTranscribe and ViewCover queue the three documented shapes; consumption is FIFO.
    'const midiJob = { kind: "midi", bytes: new Uint8Array([1, 2, 3]), name: "转录结果" };',
    'queueProjectImport(midiJob);',
    'queueProjectImport({ kind: "audio", path: "C:/out/src_Vocals.wav", fileName: "src_Vocals.wav", durationMs: 1000 });',
    'queueProjectImport({ kind: "audio", path: "C:/out/cover.wav", fileName: "cover.wav", durationMs: 2000 });',
    'const popped = [takeProjectImport(), takeProjectImport(), takeProjectImport(), takeProjectImport()];',
    'out.fifo = { kinds: popped.slice(0, 3).map((x) => x && x.kind), names: popped.slice(0, 3).map((x) => x && (x.name || x.fileName)), bytes: Array.from(popped[0]?.bytes || []), emptyTail: popped[3] };',
    'export { out as results };',
  ].join('\n');
  fs.writeFileSync(entry, entrySource, 'utf8');
  t.after(() => { for (const p of [entry, outfile]) { try { fs.rmSync(p, { force: true }); } catch {} } });
  esbuild.buildSync({
    entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile,
    external: ['pinia', 'vue'], logLevel: 'silent',
  });
  const mod = await import(pathToFileURL(outfile).href + '?v=' + stamp);
  const out = mod.results;

  assert.deepEqual(out.midi, { newTracks: 1, engine: 'diffsinger', kind: 'voice', notes: 2, name: 'voice', revDelta: 1, dirty: true, keptOriginal: true });
  assert.deepEqual(out.midiUndo, { tracks: 1, baseLen: 1, hasNew: false, originalStill: true });
  assert.deepEqual(out.audio, { newTracks: 1, kind: 'audio', fileName: 'result.wav', durationMs: 12345, topIsAudio: true, activeIsNew: true, revDelta: 1, dirty: true });
  assert.deepEqual(out.audioUndo, { tracks: 1, baseLen: 1, hasNew: false, originalStill: true });
  assert.deepEqual(out.fifo, { kinds: ['midi', 'audio', 'audio'], names: ['转录结果', 'src_Vocals.wav', 'cover.wav'], bytes: [1, 2, 3], emptyTail: null });
});

test('L68 static wiring: three producers queue expected payloads; ViewSing consumes FIFO and uses audioDuration() before estimate', () => {
  const transcribe = fs.readFileSync(path.join(REPO, 'frontend/src/views/ViewTranscribe.vue'), 'utf8');
  const cover = fs.readFileSync(path.join(REPO, 'frontend/src/views/ViewCover.vue'), 'utf8');
  const sing = fs.readFileSync(path.join(REPO, 'frontend/src/views/ViewSing.vue'), 'utf8');

  assert.match(transcribe, /queueProjectImport\(\{ kind: 'midi', bytes, name: String\(it\.name \|\| ''\)\.replace\(\/\\\.\[\^\.\]\+\$\/, ''\) \}\);/);
  // Regression: file:readBinary resolves an ArrayBuffer (byteLength); a truthy `.length` check
  // silently treated every valid MIDI result as an empty file (E2E L59 failed before this fix).
  const addAt2 = transcribe.indexOf('async function addResultToProject');
  const addFn = transcribe.slice(addAt2, transcribe.indexOf('\n}\n', addAt2));
  assert.ok(addFn.includes('byteLength'), 'handoff must validate ArrayBuffer via byteLength');
  const addCode = addFn.replace(/\/\/[^\n]*/g, '');
  assert.ok(!/!bytes\.length/.test(addCode), 'must not use ArrayBuffer.length for the empty check');
  assert.match(transcribe, /queueProjectImport\(\{\s*kind: 'audio', path: String\(o\),\s*fileName: String\(o\)\.split\(\/\[\\\\\/\]\/\)\.pop\(\) \|\| 'stem\.wav',\s*durationMs: Math\.round\(\(Number\(sepDur\.value\) \|\| 0\) \* 1000\),\s*\}\);/);
  assert.match(cover, /queueProjectImport\(\{\s*kind: 'audio', path: String\(out\),\s*fileName: String\(out\)\.split\(\/\[\\\\\/\]\/\)\.pop\(\) \|\| 'cover\.wav',\s*durationMs: Math\.round\(\(Number\(result\.value\?\.info\?\.seconds\) \|\| 0\) \* 1000\),\s*\}\);/);
  assert.ok(transcribe.includes("setView('singer')"));
  assert.ok(cover.includes("app.setView('singer')"));

  const consume = sing.slice(sing.indexOf('async function consumeProjectImport()'), sing.indexOf('watch(busyImport', sing.indexOf('async function consumeProjectImport()')));
  assert.ok(consume.includes('const job = takeProjectImport();'));
  assert.ok(consume.includes('await openMidiBytes(bytes, { forceNew: true });'));
  assert.ok(consume.includes('const r = await b.audioDuration(String(job.path));'));
  assert.ok(consume.includes('Number.isFinite(r.seconds)'));
  const probeAt = consume.indexOf('b.audioDuration(String(job.path))');
  const addAt = consume.indexOf('store.addAudioTrack(String(job.path), String(job.fileName || \'audio.wav\'), ms)');
  assert.ok(probeAt >= 0 && addAt > probeAt, 'audioDuration is requested before the track is added');
  assert.ok(consume.includes('let ms = Number(job.durationMs) || 0;'), 'estimate is only the initial fallback value');
  assert.match(sing, /void consumeProjectImport\(\);/);
  const actAt = sing.indexOf('onActivated(');
  assert.ok(actAt >= 0, 'ViewSing must have an onActivated hook');
  const actBlock = sing.slice(actAt, sing.indexOf('\n});', actAt));
  assert.ok(actBlock.includes('void consumeProjectImport();'), 'onActivated must consume pending handoffs');
  assert.match(sing, /watch\(busyImport, .*queueMicrotask\(consumeProjectImport\)/);
  assert.match(sing, /watch\(midiPick, .*consumeProjectImport\(\)/);
  // Dirty indicator reads store.histRev, which addTrack / addAudioTrack increment via pushUndo.
  assert.match(sing, /const dirty = computed\(\(\) => store\.histRev !== savedHistoryAt\.value \|\| metadata\.value !== savedMeta\.value \|\|\s*store\.studio\?\.song\?\.studioRev !== store\.studio\?\.savedRev\);/);
  assert.match(sing, /const metadata = computed\([^\n]+store\.sampleRate/);
  assert.match(sing, /watch\(\(\) => store\.projectSaved,[^}]+savedHistoryAt\.value = saved\.rev;[^}]+savedMeta\.value = saved\.meta;/);
  assert.match(sing, /store\.addTrack\('diffsinger'\)/);
  assert.match(sing, /store\.addAudioTrack\(String\(job\.path\), String\(job\.fileName \|\| 'audio\.wav'\), ms\);/);
});

test('audio handoff waits for MIDI selection, drains FIFO and prefers finite probe durations', async () => {
  const source = fs.readFileSync(path.join(frontend, 'src/views/ViewSing.vue'), 'utf8');
  const start = source.indexOf('async function consumeProjectImport()');
  const block = source.slice(start, source.indexOf('/* ---', start));
  const code = esbuild.transformSync(block, { loader: 'ts', target: 'es2022' }).code;
  const { ref, watch, nextTick } = require(path.join(frontend, 'node_modules/vue'));
  const busyImport = ref(false);
  const midiPick = ref(null);
  const visible = ref(false), tab = ref('editor');
  const queue = ['stem', 'cover', 'fallback', 'invalid'].map(path => ({
    path, kind: 'audio', fileName: path + '.wav', durationMs: 800,
  }));
  const added = [], errors = [], vocalReturns = [];
  const context = {
    focusVocalTrack: () => vocalReturns.push(added.length),
    visibleRoute: () => visible.value, tab,
    busyImport, midiPick, watch, queueMicrotask, takeProjectImport: () => queue.shift(),
    store: { addAudioTrack: (...args) => added.push(args) },
    window: { fuBridge: { audioDuration: async p => {
      if (p === 'fallback') throw new Error('probe unavailable');
      return { ok: true, seconds: { stem: 1.234, cover: 5, invalid: Infinity }[p] };
    } } },
    say: () => {}, sayErr: e => errors.push(e), t: s => s,
  };
  const consume = require('node:vm').runInNewContext(code + '\nconsumeProjectImport', context);
  await consume();
  assert.equal(queue.length, 4, 'an inactive route must leave the pending results intact');
  visible.value = true;
  tab.value = 'training';
  await consume();
  assert.equal(queue.length, 4, 'the voice builder is not the editor');
  tab.value = 'editor';
  midiPick.value = { tracks: [] };
  await nextTick();
  await consume();
  assert.equal(queue.length, 4, 'do not steal focus from the MIDI track picker');
  midiPick.value = null;
  await nextTick();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors, []);
  assert.deepEqual(vocalReturns, [1, 2, 3, 4]);
  assert.deepEqual(added.map(([p, , ms]) => [p, ms]), [
    ['stem', 1234], ['cover', 5000], ['fallback', 800], ['invalid', 800],
  ]);
  assert.equal(busyImport.value, false);
});

test('L68 audio:duration IPC runs audio_probe.py; success returns seconds, missing file/probe failure return ok:false', async (t) => {
  const h = makeQueueHarness(t);
  const p = h.post('audio:duration', h.audio);
  await waitFor(() => h.spawned.length === 1, 1500, 'audio probe spawn');
  const child = h.spawned[0];
  assert.match(String(child.args[0]), /audio_probe\.py$/);
  assert.equal(child.args[1], h.audio);
  child.emitOut('###RESULT ' + JSON.stringify({ ok: true, seconds: 42.5 }) + '\n');
  child.closeWith(0);
  const ok = await p;
  assert.deepEqual(ok, { ok: true, seconds: 42.5 });

  const missing = await h.post('audio:duration', path.join(h.root, 'missing.wav'));
  assert.equal(missing.ok, false);
  assert.equal(h.spawned.length, 1, 'missing file must fail before spawning a probe');

  const p2 = h.post('audio:duration', h.audio);
  await waitFor(() => h.spawned.length === 2, 1500, 'second audio probe spawn');
  h.spawned[1].emitOut('###RESULT ' + JSON.stringify({ ok: false, error: 'not audio' }) + '\n');
  h.spawned[1].closeWith(0);
  const fail = await p2;
  assert.equal(fail.ok, false);
  assert.equal(fail.error, 'not audio');
});
