// swarm-exportbatch: checklist L79 — batch MIDI/MusicXML planning, round-trip metadata,
// conflict protection, auto-numbering and retry determinism (frontend pure helpers +
// the real file:writeBinary IPC handler from main/dialogs.js).
'use strict';
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { registerDialogsIpc } = require('../main/dialogs.js');

const ROOT = path.resolve(__dirname, '..');
let X, Midi;
before(async () => {
  X = await import(pathToFileURL(path.join(ROOT, 'frontend/src/core/xml_batch.js')).href);
  Midi = await import(pathToFileURL(path.join(ROOT, 'frontend/src/core/midi.js')).href);
});

const dirs = [];
function tmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-batch-'));
  dirs.push(d);
  return d;
}
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

function sha256(buf) {
  return require('node:crypto').createHash('sha256').update(buf).digest('hex');
}

// One song exercising lyrics, controllers, tempo/time-signature changes and a drum track.
function richSong() {
  return {
    name: '夜曲.mid', tpb: 480, totalTicks: 3840, bars: 2,
    tempoMap: [{ tick: 0, us: 500000 }, { tick: 1920, us: 400000 }],
    sigMap: [{ tick: 0, num: 4, den: 4 }, { tick: 1920, num: 3, den: 4 }],
    keySig: { sf: -2, mi: 0 },
    tracks: [
      { name: 'Piano', program: 0, ch: 0,
        events: [{ tick: 0, type: 'lyric', text: '月光' }, { tick: 480, type: 'lyric', text: '下' }],
        ccs: [{ tick: 0, cc: 64, cv: 127, ch: 0 }, { tick: 960, cc: 1, cv: 64, ch: 0 }],
        notes: [{ start: 0, end: 480, midi: 60, vel: 80 }, { start: 480, end: 960, midi: 64, vel: 90 }] },
      { name: 'Strings', program: 48, ch: 1, events: [], ccs: [],
        notes: [{ start: 0, end: 1920, midi: 48, vel: 70 }] },
      { name: 'Drums', isDrum: true, ch: 9, events: [], ccs: [],
        notes: [{ start: 0, end: 240, midi: 36, vel: 100 }] },
    ],
  };
}

test('batch MIDI: round-trips notes/lyrics/controllers/tempo+signature changes and is byte-deterministic', () => {
  const song = richSong();
  const before = JSON.stringify(song);
  const a = X.jobsForSong({ name: '夜曲.mid' }, song, 'midi', new Set());
  assert.equal(a.length, 1);
  assert.equal(a[0].file, '夜曲.mid');
  assert.equal(JSON.stringify(song), before, 'jobsForSong must not mutate the source song');
  const d = Midi.buildSong(Midi.parseMidi(a[0].bytes));
  assert.equal(d.tpb, 480);
  assert.deepEqual(d.tempoMap.map((e) => [e.tick, e.us]), [[0, 500000], [1920, 400000]]);
  assert.deepEqual(d.sigMap.map((e) => [e.tick, e.num, e.den]), [[0, 4, 4], [1920, 3, 4]]);
  assert.deepEqual(d.keySig, { sf: -2, mi: 0 });
  assert.equal(d.tracks.length, 3);
  assert.deepEqual(d.tracks[0].notes.map((n) => [n.start, n.end, n.midi, n.vel]), [[0, 480, 60, 80], [480, 960, 64, 90]]);
  assert.deepEqual(d.tracks[0].ccs.map((c) => [c.tick, c.cc, c.cv, c.ch]), [[0, 64, 127, 0], [960, 1, 64, 0]]);
  assert.deepEqual((d.tracks[0].events || []).filter((e) => e.type === 'lyric').map((e) => [e.tick, e.text]), [[0, '月光'], [480, '下']]);
  assert.equal(d.tracks[2].isDrum, true);
  assert.equal(d.tracks[2].ch, 9);
  const b = X.jobsForSong({ name: '夜曲.mid' }, richSong(), 'midi', new Set());
  assert.equal(b[0].file, a[0].file);
  assert.equal(sha256(b[0].bytes), sha256(a[0].bytes), 'retrying must produce identical MIDI bytes');
  assert.equal(Buffer.compare(Buffer.from(a[0].bytes), Buffer.from(b[0].bytes)), 0);
});

test('batch MusicXML: full score and parts match documented fields and omissions', () => {
  const full = X.jobsForSong({ name: '夜曲.mid' }, richSong(), 'score', new Set())[0];
  assert.equal(full.file, '夜曲.musicxml');
  assert.match(full.xml, /<score-partwise version="3\.1">/);
  assert.equal((full.xml.match(/<part id=/g) || []).length, 3);
  assert.ok(full.xml.includes('<part-name>Piano</part-name>'));
  assert.ok(full.xml.includes('<part-name>Strings</part-name>'));
  assert.ok(full.xml.includes('<part-name>Drums</part-name>'));
  assert.ok(full.xml.includes('<midi-channel>10</midi-channel><midi-unpitched>37</midi-unpitched>'));
  assert.ok(full.xml.includes('<sound tempo="120"/>'));
  assert.ok(full.xml.includes('<beats>4</beats><beat-type>4</beat-type>'));
  assert.equal(full.xml.split('<sound tempo="150"/>').length - 1, 1, 'write one playback tempo for the entire score');
  assert.equal(full.xml.split('<beats>3</beats><beat-type>4</beat-type>').length - 1, 3, 'pitched and percussion parts change meter');
  const scoreParts = [...full.xml.matchAll(/<part id="P\d+">([\s\S]*?)<\/part>/g)].map(m => m[1]);
  assert.equal(scoreParts.length, 3);
  const lyrics = part => [...part.matchAll(/<lyric\b[^>]*>[\s\S]*?<text>(.*?)<\/text>/g)].map(m => m[1]);
  assert.deepEqual(lyrics(scoreParts[0]), ['月光', '下']);
  assert.deepEqual(lyrics(scoreParts[1]), [], 'vocal text does not leak to other parts');
  assert.deepEqual([...full.xml.matchAll(/<midi-program>(\d+)<\/midi-program>/g)].map(m => Number(m[1])), [1, 49]);
  assert.deepEqual(lyrics(scoreParts[2]), []);
  assert.doesNotMatch(scoreParts[2], /<key>|<pitch>/);
  assert.match(scoreParts[2], /<unpitched>/);
  for (const part of scoreParts.slice(0,2)) assert.match(part, /<fifths>-2<\/fifths><mode>major<\/mode>/);
  assert.ok(!/controlChange|midi-controller/i.test(full.xml), 'MusicXML does not write controllers');
  const parts = X.jobsForSong({ name: '夜曲.mid' }, richSong(), 'parts', new Set());
  assert.deepEqual(parts.map((j) => j.file), ['夜曲 - Piano.musicxml', '夜曲 - Strings.musicxml', '夜曲 - Drums.musicxml']);
  assert.ok(parts[0].xml.includes('<text>月光</text>'));
  assert.ok(parts[0].xml.includes('<text>下</text>'));
  for (const p of parts) {
    assert.ok(p.xml.includes('<sound tempo="120"/>'));
    assert.ok(p.xml.includes('<sound tempo="150"/>'));
    assert.ok(p.xml.includes('<beats>3</beats>'));
  }
  assert.ok(parts[2].xml.includes('<instrument id="P1-I37"/>'));
});

test('batch naming: same-name songs, duplicate track names and {n} templates never collide', () => {
  const used = new Set();
  assert.equal(X.jobsForSong({ name: 'Same.MID' }, richSong(), 'score', used)[0].file, 'Same.musicxml');
  assert.equal(X.jobsForSong({ name: 'same.mid' }, richSong(), 'score', used)[0].file, 'same (2).musicxml');
  assert.equal(X.jobsForSong({ name: 'SAME.mid' }, richSong(), 'score', used)[0].file, 'SAME (3).musicxml');
  const tpl = new Set();
  assert.equal(X.jobsForSong({ name: '夜曲.mid' }, richSong(), 'score', tpl, '{n} - {song}', 1)[0].file, '01 - 夜曲.musicxml');
  assert.equal(X.jobsForSong({ name: '夜曲.mid' }, richSong(), 'score', tpl, '{n} - {song}', 2)[0].file, '02 - 夜曲.musicxml');
  assert.equal(X.jobsForSong({ name: '夜曲.mid' }, richSong(), 'score', tpl, '{n} - {song}', 3)[0].file, '03 - 夜曲.musicxml');
  const dup = richSong();
  dup.tracks[1].name = 'Piano';
  const parts = X.jobsForSong({ name: '重名轨' }, dup, 'parts', new Set());
  assert.deepEqual(parts.map((j) => j.file), ['重名轨 - Piano.musicxml', '重名轨 - Piano (2).musicxml', '重名轨 - Drums.musicxml']);
});

function saveHandler(filePath, io = fs.promises) {
  const handlers = new Map();
  registerDialogsIpc({
    ipcMain: { handle: (key, fn) => handlers.set(key, fn) },
    dialog: { showSaveDialog: async () => ({ filePath, canceled: !filePath }) },
    path, fs: { promises: io }, app: {}, readSettings: () => ({}),
  });
  return opts => handlers.get('file:saveBinary')({}, { name: '曲目.mid', saveCopy: true, ...opts });
}

test('MIDI save as protects the original, library copy and concurrent exports', async () => {
  const dir = tmpDir();
  const sourcePath = path.join(dir, '库.mid');
  const target = path.join(dir, '作品.mid');
  const data = new Uint8Array([0x4d, 0x54, 0x68, 0x64]);
  assert.equal((await saveHandler('')({ sourcePath, data })).canceled, true);
  assert.equal((await saveHandler(sourcePath)({ sourcePath, data })).code, 'FILE_EXISTS');
  assert.equal(fs.existsSync(sourcePath), false);
  fs.writeFileSync(sourcePath, 'keep');
  fs.writeFileSync(target, 'existing export');
  assert.equal((await saveHandler(target)({ sourcePath, data })).code, 'FILE_EXISTS');
  assert.equal(fs.readFileSync(target, 'utf8'), 'existing export');
  const copy = path.join(dir, '另存.mid');
  const save = saveHandler(copy);
  const replies = await Promise.all([save({ sourcePath, data }), save({ sourcePath, data })]);
  assert.equal(replies.filter(r => r.ok).length, 1);
  assert.equal(replies.filter(r => r.code === 'FILE_EXISTS').length, 1);
  assert.deepEqual(fs.readFileSync(copy), Buffer.from(data));
  assert.equal(fs.readFileSync(sourcePath, 'utf8'), 'keep');
});

test('MIDI save as rejects empty exports and cleans up its own partial write', async () => {
  const copy = path.join(tmpDir(), '另存.mid');
  assert.equal((await saveHandler(copy)({ data: [] })).ok, false);
  const io = { ...fs.promises, async open(...args) {
    const handle = await fs.promises.open(...args);
    handle.sync = async () => { throw new Error('disk full'); };
    return handle;
  } };
  const result = await saveHandler(copy, io)({ data: [12, 23] });
  assert.equal(result.ok, false);
  assert.match(result.error, /disk full/);
  assert.equal(fs.existsSync(copy), false);
  assert.equal((await saveHandler(copy)({ data: [12, 23] })).ok, true);
});

let writeBinary;
function getWriteBinary() {
  if (writeBinary) return writeBinary;
  const handlers = new Map();
  registerDialogsIpc({
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    dialog: {}, path, fs, app: {}, spawnEngine: null,
  });
  writeBinary = handlers.get('file:writeBinary');
  assert.equal(typeof writeBinary, 'function');
  return writeBinary;
}

test('file:writeBinary rename/skip protects existing files, auto-numbers and rejects bad args', async () => {
  const wb = getWriteBinary();
  const dir = tmpDir();
  const target = path.join(dir, '曲目.mid');
  fs.writeFileSync(target, 'old');
  let r = await wb(null, target, Buffer.from('new-1'), 'rename');
  assert.equal(r.ok, true, r.error);
  assert.equal(r.path, path.join(dir, '曲目 (2).mid'));
  assert.equal(fs.readFileSync(target, 'utf8'), 'old', 'existing target must not be overwritten');
  assert.equal(fs.readFileSync(path.join(dir, '曲目 (2).mid'), 'utf8'), 'new-1');
  r = await wb(null, target, Buffer.from('new-2'), 'rename');
  assert.equal(r.ok, true, r.error);
  assert.equal(r.path, path.join(dir, '曲目 (3).mid'));
  assert.equal(fs.readFileSync(path.join(dir, '曲目 (3).mid'), 'utf8'), 'new-2');
  r = await wb(null, target, Buffer.from('should-not-write'), 'skip');
  assert.deepEqual({ ok: r.ok, skipped: r.skipped, path: r.path }, { ok: true, skipped: true, path: target });
  assert.equal(fs.readFileSync(target, 'utf8'), 'old');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['曲目 (2).mid', '曲目 (3).mid', '曲目.mid']);
  r = await wb(null, target, Buffer.from('bad'), 'overwrite');
  assert.equal(r.ok, false);
  assert.match(r.error, /导出参数无效/);
  r = await wb(null, target, Buffer.alloc(0), 'rename');
  assert.equal(r.ok, false);
  assert.match(r.error, /导出参数无效/);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['曲目 (2).mid', '曲目 (3).mid', '曲目.mid']);
});

test('batch export + retry produces the same successful file set and digests as a clean run', async () => {
  const wb = getWriteBinary();
  const items = [{ id: 'a', name: '同名.mid' }, { id: 'b', name: '同名.mid' }, { id: 'c', name: '另一首.mid' }];
  const songs = items.map((it, i) => {
    const s = richSong();
    s.name = it.name;
    s.tracks[0].notes[0].midi = 60 + i;
    return s;
  });
  const used = new Set();
  const jobs = [];
  items.forEach((it, i) => {
    for (const j of X.jobsForSong(it, songs[i], 'parts', used, '{song}', i + 1)) jobs.push(j);
  });
  assert.equal(jobs.length, 9);
  assert.equal(new Set(jobs.map((j) => j.file.toLowerCase())).size, 9);
  const encode = (xml) => new TextEncoder().encode(xml);
  const cleanDir = tmpDir();
  for (const j of jobs) {
    const r = await wb(null, path.join(cleanDir, j.file), encode(j.xml), 'rename');
    assert.equal(r.ok, true, r.error);
    assert.ok(!r.skipped);
  }
  const cleanSet = {};
  for (const n of fs.readdirSync(cleanDir).sort()) cleanSet[n] = sha256(fs.readFileSync(path.join(cleanDir, n)));
  assert.equal(Object.keys(cleanSet).length, 9);
  // First run: simulate a write failure on the 3rd job only, then retry just the failed job.
  const runDir = tmpDir();
  const failed = [];
  for (let i = 0; i < jobs.length; i++) {
    if (i === 2) { failed.push(jobs[i]); continue; }
    const r = await wb(null, path.join(runDir, jobs[i].file), encode(jobs[i].xml), 'rename');
    assert.equal(r.ok, true, r.error);
  }
  assert.equal(failed.length, 1);
  for (const j of failed) {
    const r = await wb(null, path.join(runDir, j.file), encode(j.xml), 'rename');
    assert.equal(r.ok, true, r.error);
    assert.ok(!r.skipped);
  }
  const runSet = {};
  for (const n of fs.readdirSync(runDir).sort()) runSet[n] = sha256(fs.readFileSync(path.join(runDir, n)));
  assert.deepEqual(runSet, cleanSet, 'retry must converge to the same names and digests as a clean batch');
});
