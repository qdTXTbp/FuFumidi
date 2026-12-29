// node --test frontend/tests/score-video-783.test.mjs
// No network, song library, user settings or installed desktop app required.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { resolveObjectURL } from 'node:buffer';
import { runInThisContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { buildSong, parseMidi } from '../src/core/midi.js';
import { videoPcmWindow } from '../src/core/viz/video-pcm.js';
import { videoClockFor } from '../src/core/viz/video-clock.js';
import { prepareScoreVideo } from '../src/core/viz/score-video/index.js';
import { scoreSource } from '../src/core/viz/score-video/layout.js';

const globals = ['window','document','Image','Worker'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
const blankCanvas = () => ({ width:0, height:0, getContext:() => ({ drawImage() {} }) });
class BlankImage {
  set src(url) { if (url) queueMicrotask(() => this.onload?.()); }
}
before(async () => {
  // The vendor file is a UMD bundle in an ESM package. Use the same bundled
  // toolkit as the shipped app, without touching its browser globals.
  const file = fileURLToPath(new URL('../public/vendor/verovio-toolkit-wasm.js', import.meta.url));
  const mod = { exports:{} };
  runInThisContext(Module.wrap(readFileSync(file, 'utf8')), { filename:file })(
    mod.exports, createRequire(import.meta.url), mod, file, dirname(file));
  if (!mod.exports.module.calledRun) await new Promise(r => { mod.exports.module.onRuntimeInitialized = r; });
  globalThis.Worker = undefined;
  globalThis.window = { verovio:mod.exports };
  globalThis.document = { createElement:blankCanvas, fonts:{ check:() => false } };
  globalThis.Image = BlankImage;
});
after(() => {
  for (const [name, property] of globals) {
    if (property) Object.defineProperty(globalThis, name, property);
    else delete globalThis[name];
  }
});

function scoreExample(count = 24) {
  const events = [
    { type:'sig', tick:0, num:7, den:8 },
    { type:'tempo', tick:0, us:500000 },
    { type:'tempo', tick:800, us:750000 },
    { type:'sig', tick:3360, num:5, den:4 },
    { type:'tempo', tick:5760, us:420000 },
  ];
  const note = (midi,start,end) => ({ midi,start,end,velocity:85 });
  const lead = [note(62,0,160),note(62,160,320),note(62,320,480),note(67,492,960),note(69,960,2016),
    note(62,2400,2800),note(65,2400,2800),note(62,2880,3360),note(62,3360,3600),note(62,5280,5760)];
  const bass = [note(40,0,1200),note(40,900,1440),note(35,1680,2160),note(45,2880,3360)];
  for (let i = 0; i < count; ++i) {
    const m = i * 2400 + 5760;
    for (let n = 0; n < 8; ++n) lead.push(note(61 + (n % 2), m + n * 240, m + (n + 1) * 240));
    bass.push(note(40, m, m + 2400));
  }
  return buildSong({ format:1, ticksPerBeat:480, tracks:[
    { name:'Lead', ch:0, notes:lead, events },
    { name:'Bass', ch:1, notes:bass, events:[] },
  ] });
}

function endings() {
  const tempo = bpm => '<direction><direction-type><words>Tempo</words></direction-type><sound tempo="' + bpm + '"/></direction>';
  const bar = (n, left, right) => '<measure number="' + n + '">' +
    (n === 1 ? '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>' +
      '<clef><sign>G</sign><line>2</line></clef><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>' : '') +
    (left ? '<barline location="left">' + left + '</barline>' : '') +
    (n === 1 ? tempo(72) : n === 2 ? tempo(130) : '') +
    '<note id="n' + n + '"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>' +
    (right ? '<barline location="right">' + right + '</barline>' : '') + '</measure>';
  return '<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Test</part-name></score-part></part-list><part id="P1">' +
    bar(1, '<repeat direction="forward"/>') + bar(2) +
    bar(3, '<ending number="1" type="start"/>', '<ending number="1" type="stop"/><repeat direction="backward"/>') +
    bar(4, '<ending number="2" type="start"/>', '<ending number="2" type="stop"/>') + '</part></score-partwise>';
}

test('MIDI keeps actual attack ticks, triplets, ties, overlap, tempo and meter boundaries', async () => {
  const song = scoreExample(0);
  const saved = JSON.stringify(song);
  assert.match(scoreSource(song).xml, /<actual-notes>3<\/actual-notes>/);
  const scene = await prepareScoreVideo({ song, mode:'page' });
  const at = tick => scene.at(song.baseSec(tick));
  try {
    assert.equal(scene.info.measures, 3);
    assert.equal(scene.info.duration, song.totalSec);
    assert.notEqual(at(159).active.find(n => n.track === 0).id, at(160).active.find(n => n.track === 0).id);
    assert.ok(at(160).x > at(0).x && at(320).x > at(160).x);
    assert.ok(!at(491).active.some(n => n.midi === 67));
    const head = at(492).active.find(n => n.midi === 67);
    assert.equal(head.start, song.baseSec(492));
    assert.equal(at(492).x, head.x);
    assert.equal(at(1100).active.filter(n => n.track === 1).length, 2);
    assert.equal(at(1679).measure, 1);
    assert.equal(at(1680).measure, 2);
    assert.ok(at(1679).active.some(n => n.midi === 69) && at(1680).active.some(n => n.midi === 69));
    assert.deepEqual(at(2500).active.map(n => n.midi).sort(), [62,65]);
    assert.equal(at(3359).measure, 2);
    assert.equal(at(3360).measure, 3);
    assert.equal(JSON.stringify(song), saved);
  } finally { scene.dispose(); }
  const solo = await prepareScoreVideo({ song, track:1 });
  try {
    assert.deepEqual(solo.at(0).active.map(n => n.track), [1]);
    assert.equal(solo.at(song.baseSec(2600)).active.length, 0);
  } finally { solo.dispose(); }
});

test('MusicXML ending visits and transposing instrument align to the actual exported MIDI tempo track', async () => {
  const scene = await prepareScoreVideo({ xml:endings(), mode:'vertical' });
  try {
    assert.equal(scene.info.visits, 6);
    assert.equal(scene.info.measures, 4);
    const bytes = await scene.toMidi();
    const perf = buildSong(parseMidi(bytes));
    const notes = perf.tracks.flatMap(tr => tr.notes);
    const attacks = notes.map(n => scene.at(perf.baseSec(n.start)));
    assert.deepEqual(notes.map(n => n.midi), Array(6).fill(58));
    assert.deepEqual(attacks.map(p => p.measure), [1,2,3,1,2,4]);
    assert.deepEqual(attacks.map(p => p.active[0].id), ['n1','n2','n3','n1','n2','n4']);
    assert.equal(attacks[0].x, attacks[3].x);
    assert.ok(Math.abs(scene.info.duration - (8 * 60 / 72 + 16 * 60 / 130)) < 0.001);
    bytes[0] = 0;
    assert.equal((await scene.toMidi())[0], 77);
  } finally { scene.dispose(); }
});

test('Long score has bounded raster use, font fallback, random access, exact seams and idempotent release', async () => {
  const song = scoreExample(70);
  const progress = [];
  const scene = await prepareScoreVideo({ song, mode:'horizontal', cacheBytes:1024 * 1024,
    onProgress:ev => progress.push(ev.phase) });
  try {
    assert.ok(scene.info.pages > 20);
    assert.equal(progress[0], 'engrave');
    assert.equal(progress.at(-1), 'ready');
    assert.ok(scene.info.warnings.includes('SCORE_FONT_FALLBACK'));
    assert.ok(scene.info.warnings.includes('SCORE_RESOLUTION_LIMIT'));
    const first = scene.at(0);
    assert.equal(scene.draw({}, scene.info.duration - 1), false);
    for (const t of [0.8,0.2,0.49,0.1,0.95,0]) {
      assert.equal(await scene.preload(t * song.totalSec), true);
      assert.ok(scene.info.cacheBytes > 0 && scene.info.cacheBytes <= scene.info.cacheLimit);
    }
    const t = song.baseSec(3360);
    const preceding = scene.at(t - 1e-8), following = scene.at(t);
    assert.equal(following.page, preceding.page + 1);
    assert.ok(Math.abs(preceding.panX - 17200 - following.panX) < 0.1);
    assert.deepEqual(scene.at(0), first);
  } finally { scene.dispose(); scene.dispose(); }
  assert.equal(scene.info.cacheBytes, 0);
  assert.equal(scene.draw({}, 0), false);
  await assert.rejects(scene.preload(0), { name:'AbortError' });
});

test('Rejects invalid or external score input, cancels before work, while indexing and while rendering', async () => {
  await assert.rejects(prepareScoreVideo({ song:scoreExample(0), track:8 }), /SCORE_EMPTY/);
  await assert.rejects(prepareScoreVideo({ xml:'<score-partwise><image source="file:///invalid"/></score-partwise>' }), /SCORE_XML/);
  await assert.rejects(prepareScoreVideo({ xml:'<!DOCTYPE score [<!ENTITY x SYSTEM "file:///test">]><score/>' }), /SCORE_XML/);
  await assert.rejects(prepareScoreVideo({ xml:endings(), signal:AbortSignal.abort() }), { name:'AbortError' });
  const indexing = new AbortController();
  await assert.rejects(prepareScoreVideo({ song:scoreExample(4), signal:indexing.signal,
    onProgress:({ phase }) => { if (phase === 'index') indexing.abort(); } }), { name:'AbortError' });
  const playback = new AbortController();
  const scene = await prepareScoreVideo({ song:scoreExample(12), signal:playback.signal });
  const pending = scene.preload(scene.info.duration - 1);
  playback.abort();
  await assert.rejects(pending, { name:'AbortError' });
  assert.equal(scene.info.cacheBytes, 0);
});

test('Real offscreen SVG raster, same frame after reverse seek, landscape, portrait and 4K', async t => {
  let napi;
  try { napi = await import('@napi-rs/canvas'); }
  catch { return t.skip('Optional offscreen canvas not installed'); }
  globalThis.Image = class extends napi.Image {
    set src(url) {
      if (!url) return;
      resolveObjectURL(url).arrayBuffer().then(data => { super.src = Buffer.from(data); }).catch(e => this.onerror?.(e));
    }
  };
  document.createElement = () => napi.createCanvas(1, 1);
  try {
    const song = scoreExample(14);
    for (const [mode,w,h] of [['horizontal',1920,1080], ['vertical',1080,1920], ['page',3840,2160]]) {
      const scene = await prepareScoreVideo({ song, mode, width:w, height:h, theme:'paper', cacheBytes:36 * 1024 * 1024 });
      const out = napi.createCanvas(w,h);
      const ctx = out.getContext('2d');
      const frame = async sec => {
        assert.ok(await scene.preload(sec));
        assert.ok(scene.draw(ctx, sec, w, h));
        const pixels = ctx.getImageData(0, 0, w, h).data;
        let ink = 0;
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 80 && pixels[i+1] < 90) ++ink;
        assert.ok(ink > w * h / 350, mode + ' is missing score ink');
        return out.toBuffer('image/png');
      };
      try {
        const origin = await frame(0.35);
        assert.ok(!origin.equals(await frame(scene.info.duration - 1)));
        assert.ok(origin.equals(await frame(0.35)), mode + ' frame changed after seek');
        assert.ok(scene.info.cacheBytes <= scene.info.cacheLimit);
      } finally { scene.dispose(); out.width = out.height = 0; }
    }
  } finally { globalThis.Image = BlankImage; document.createElement = blankCanvas; }
});


test('Nonzero excerpt ending 5.4s produces 120 frames at 60 fps without copying PCM', () => {
  const sampleRate = 44100;
  const samples = new Float32Array(Math.ceil((5.4 - 3.4) * sampleRate));
  const buffer = { sampleRate, length:samples.length, numberOfChannels:1, getChannelData:() => samples };
  const view = videoPcmWindow(buffer, 3.4, 5.4);
  assert.equal(buffer.length, 88201);
  assert.equal(view.getChannelData(0).buffer, samples.buffer);
  assert.equal(view.getChannelData(0).length, 88200);
  assert.equal(videoClockFor(view, 60).frames, 120);
  assert.equal(videoClockFor(view, 60).seconds, 2);
  assert.equal(videoPcmWindow(buffer, 0, 2 + 1 / sampleRate), buffer);
  assert.equal(videoClockFor(buffer, 60).frames, 121);
});


test('Shared PCM window preserves full tracks, valid partial tails and rejects invalid boundaries', () => {
  const source = new Float32Array(48001);
  const buffer = { sampleRate:48000, length:source.length, numberOfChannels:1, getChannelData:() => source };
  assert.equal(videoPcmWindow(buffer, 0, source.length / 48000), buffer);
  assert.equal(videoPcmWindow(buffer, 0, 1 + 0.2 / 48000), buffer);
  assert.equal(videoPcmWindow(buffer, 0, 1).getChannelData(0).length, 48000);
  for (const [a,b] of [[0,0], [1,0], [-1,1], [NaN,1], [0,Infinity], [0,Number.MAX_SAFE_INTEGER]]) {
    assert.throws(() => videoPcmWindow(buffer,a,b), /video-pcm-range/);
  }
  assert.throws(() => videoPcmWindow(null,0,1), /video-pcm-range/);
});
