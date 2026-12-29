// node --test frontend/tests/score-video-783.test.mjs
// No network, song library, user settings or installed desktop app required.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { resolveObjectURL } from 'node:buffer';
import { runInThisContext } from 'node:vm';
import { Worker as NodeWorker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildSong, encodeMidi, parseMidi } from '../src/core/midi.js';
import { videoPcmWindow } from '../src/core/viz/video-pcm.js';
import { videoClockFor } from '../src/core/viz/video-clock.js';
import { prepareScoreVideo } from '../src/core/viz/score-video/index.js';
import { scoreSource } from '../src/core/viz/score-video/layout.js';
import { sheetCache } from '../src/core/viz/score-video/raster.js';
import { openEngraver } from '../src/core/viz/score-video/engraver.js';
import { palettes, paint, projection } from '../src/core/viz/score-video/paint.js';

const globals = ['window','document','Image','Worker','FontFace'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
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

async function withRaster(t, check) {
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
  try { await check(napi); }
  finally { globalThis.Image = BlankImage; document.createElement = blankCanvas; }
}

test('Real offscreen SVG raster, same frame after reverse seek, landscape, portrait and subtitle viewport', t =>
  withRaster(t, async napi => {
    const song = scoreExample(14);
    for (const [mode,w,h] of [['horizontal',1920,1080], ['vertical',1080,1920], ['page',1728,972]]) {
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
  }));

// Real local file inputs. The exercises contain no production recordings or
// copied repertoire. Only the transient SMF is written, in a new temp folder.
function binaryScore(tracks) {
  const dir = mkdtempSync(join(tmpdir(), 'fufu-score-783-'));
  const file = join(dir, '复调 测试.mid');
  try {
    writeFileSync(file, encodeMidi(tracks, { division:480 }), { flag:'wx' });
    const data = new Uint8Array(readFileSync(file));
    return buildSong(parseMidi(data));
  } finally {
    rmSync(file, { force:true });
    rmdirSync(dir);
  }
}

const eventNote = (midi,start,end) => ({ midi,start,end,velocity:74 });
const readExercise = () => readFileSync(new URL('./fixtures/score-783.musicxml', import.meta.url), 'utf8');

test('File SMF · early quantized attacks must not silence the other staff before or after a barline', async () => {
  const n = eventNote;
  const song = binaryScore([{
    name:'Lead', ch:0,
    events:[
      { type:'sig', tick:0, num:7, den:8 }, { type:'sig', tick:1680, num:11, den:16 },
      { type:'sig', tick:3000, num:5, den:4 }, { type:'tempo', tick:0, us:500000 },
      { type:'tempo', tick:831, us:666667 }, { type:'tempo', tick:2213, us:375000 },
    ],
    notes:[n(70,0,160), n(73,160,320), n(65,320,480), n(67,491,1107), n(69,1401,1665),
      n(62,1669,2151), n(66,2155,3006), n(74,3016,5400)],
  },{
    name:'Bass', ch:1, events:[], notes:[n(36,0,1439), n(40,1443,1933), n(41,2155,3010), n(38,3015,5277)],
  }]);
  const original = JSON.stringify(song), notes = song.tracks.flatMap(track => track.notes);
  assert.deepEqual(song.sigMap.map(m => [m.tick,m.num,m.den]), [[0,7,8],[1680,11,16],[3000,5,4]]);
  const source = scoreSource(song);
  const nextHead = [...source.noteMap.values()].find(h => h.sourceTick === 1669);
  assert.equal(nextHead.tick, 1680);
  for (const mode of ['horizontal','vertical','page']) {
    const scene = await prepareScoreVideo({ song, mode });
    try {
      for (let tick = 0; tick <= 5400; ++tick) {
        const expected = notes.filter(n => n.start <= tick && n.end > tick).map(n => n.midi).sort();
        const sounding = scene.at(song.baseSec(tick)).active.map(n => n.midi).sort();
        assert.deepEqual(sounding, expected, mode + ' at tick ' + tick);
      }
      const at = t => scene.at(song.baseSec(t));
      assert.equal(at(1669).active.find(n => n.midi === 62).start, song.baseSec(1669));
      assert.equal(at(1669).active.find(n => n.midi === 40).start, at(1668).active[0].start);
      assert.equal(at(3000).measure, 3);
      assert.equal(at(3005).active.length, 2);
      assert.equal(at(3010).active.length, 0);
    } finally { scene.dispose(); }
  }
  const printed = await prepareScoreVideo({ xml:source.xml });
  try {
    // Engraved MusicXML plays the written grid. It must never replace an
    // existing MIDI timeline with the snapped performance on export.
    const score = printed.performance;
    const attack = score.tracks.flatMap(tr => tr.notes).find(n => n.midi === 62);
    assert.equal(attack.start / score.tpb, 1680 / song.tpb);
    assert.equal(JSON.stringify(song), original);
  } finally { printed.dispose(); }
});

test('A quantized release keeps its own sheet coordinates and cannot flash onto an unrelated page', () => {
  const pages = [1,2].map(number => ({ number, width:1000, height:1000, bars:[] }));
  const pos = { page:2, panX:120, x:120, y:160, bar:{ left:10, right:860, top:50, bottom:260 },
    active:[{ x:120,y:160,start:1 }, { page:1,x:960,y:920,start:.8 }] };
  for (const mode of ['page','horizontal','vertical']) {
    const plan = projection(mode,pages,1280,720,1);
    const rings = [];
    const ctx = new Proxy({}, { get:(_,k) => k==='ellipse' ? (x,y) => rings.push([x,y]) : () => {} });
    assert.ok(paint(ctx,1280,720,plan,{get:() => ({})},palettes.paper,pos,1,2));
    const first = plan.sheets(pos).find(s => s.page.number===1);
    if (mode==='page') assert.equal(rings.length,1);
    else assert.deepEqual(rings[1],[first.x+960*plan.scale, first.y+920*plan.scale]);
  }
});

test('File MusicXML · repeated polyphony, B-flat transposition, triplets, ties, odd meters and a final rest', async () => {
  const xml = readExercise();
  for (const mode of ['horizontal','vertical','page']) {
    const scene = await prepareScoreVideo({ xml, mode });
    try {
      assert.equal(scene.info.measures,4);
      assert.equal(scene.info.visits,6);
      const song = buildSong(parseMidi(await scene.toMidi()));
      const tick = beat => Math.round(beat * song.tpb);
      const at = beat => scene.at(song.baseSec(tick(beat)));
      const heads = beat => at(beat).active.map(n => n.id).sort();
      const notes = song.tracks.flatMap(t => t.notes);
      const attacks = beat => notes.filter(n => n.start === tick(beat)).map(n => n.midi).sort();
      assert.equal(notes.length,26);
      assert.deepEqual([0,3.5,7,10.5,14,16.75].map(b => at(b).measure), [1,2,1,2,3,4]);
      assert.deepEqual(song.tempoMap.map(e => e.tick / song.tpb), [0,3.5,7,10.5,14]);
      assert.deepEqual(song.tempoMap.map(e => Math.round(60e6/e.us)), [96,142,96,142,84]);
      for (const start of [0,7]) {
        assert.deepEqual(attacks(start), [50,58]);
        assert.deepEqual(heads(start), ['a1','b1']);
        assert.deepEqual(heads(start+1/3), ['a2','b1']);
        assert.deepEqual(heads(start+2/3), ['a3','b1']);
        assert.deepEqual(heads(start+3), ['a5','b2']);
        assert.deepEqual(heads(start+3.5), ['a6','b3']);
        assert.deepEqual(attacks(start+3.5), [48]); // E4 crosses the bar without attacking again.
        assert.deepEqual(attacks(start+4), [64]);
      }
      assert.deepEqual(heads(15.75), ['a11']);
      assert.deepEqual(heads(16.75), ['a12']);
      assert.deepEqual(heads(21), []);
      assert.ok(Math.abs(scene.info.duration - song.baseSec(tick(21.75))) < 1e-8);
    } finally {scene.dispose();}
  }
});


test('Long file SMF · real raster cache at page seams, random seeks, missing fonts and release', t =>
  withRaster(t, async napi => {
    // Keep CI quick. Run the 34-minute fixture with FUFUMIDI_SCORE_STRESS=1.
    const stress = process.env.FUFUMIDI_SCORE_STRESS === '1';
    const bars = stress ? 1024 : 64;
    const lead = [], bass = [];
    for (let i = 0; i < bars; ++i) {
      const q = 1920 * i;
      lead.push(eventNote(60, Math.max(0,q-11), q+440), eventNote(72,q+486,q+941), eventNote(60,q+970,q+1234));
      bass.push(eventNote(40, q+24, q+1920+(i===bars-1 ? 0 : 9)));
    }
    const song = binaryScore([{ name:'1',ch:0,notes:lead,events:[{type:'tempo',tick:0,us:500000}] },
      { name:'2',ch:1,notes:bass,events:[] }]);
    const width = 1280, height = 720, cacheBytes = 4 * 1024 * 1024;
    const output = napi.createCanvas(width,height), ctx = output.getContext('2d');
    const visited = new Set(), started = performance.now();
    const residentBefore = process.memoryUsage.rss();
    let peakCache = 0, residentPeak = residentBefore;
    const sample = () => { residentPeak = Math.max(residentPeak,process.memoryUsage.rss()); };
    const scene = await prepareScoreVideo({song,width,height,cacheBytes,mode:'horizontal',
      onProgress:ev => {if(ev.done % 10===0)sample();}});
    try {
      assert.equal(scene.info.measures,bars);
      assert.equal(scene.info.duration,song.totalSec);
      assert.equal(song.baseSec(1920*bars),bars*2);
      assert.ok(scene.info.pages > 10);
      assert.ok(scene.info.warnings.includes('SCORE_FONT_FALLBACK'));
      assert.ok(scene.info.warnings.includes('SCORE_RESOLUTION_LIMIT'));
      const pageCuts = [];
      for(let i = 1; i < bars; ++i) {
        const sec = song.baseSec(1920*i);
        const pos = scene.at(sec), last = scene.at(sec-.02);
        if (pos.page!==last.page) {
          pageCuts.push(sec);
          const outgoing = pos.active.find(n => n.midi===40);
          assert.equal(outgoing?.page,last.page);
          assert.equal(pos.active.filter(n => n.midi===60).length,1);
          assert.ok(!scene.at(sec+.01).active.some(n => n.midi===40));
        }
      }
      assert.equal(pageCuts.length,scene.info.pages-1);
      const seeks = stress ? 40 : 12;
      const show = async sec => {
        const pos = scene.at(sec);
        assert.ok(await scene.preload(sec));
        assert.ok(scene.draw(ctx,sec));
        visited.add(pos.page);
        peakCache = Math.max(peakCache,scene.info.cacheBytes);
        assert.ok(scene.info.cacheBytes<=cacheBytes);
        sample();
      };
      await show(0);
      const first = output.toBuffer('image/png');
      await show(song.totalSec-.1);
      for (let i=0; i<seeks; ++i) await show(pageCuts[(i*17+3)%pageCuts.length]);
      await show(0);
      assert.ok(first.equals(output.toBuffer('image/png')));
      assert.ok(visited.size>=6);
      if (stress) t.diagnostic(JSON.stringify({bars,pages:scene.info.pages,seconds:scene.info.duration,
        visited:visited.size,peakCache,cacheBytes,residentBefore,residentPeak,elapsedMs:Math.round(performance.now()-started),
        warnings:scene.info.warnings}));
    } finally {
      scene.dispose();
      output.width = output.height = 0;
    }
    assert.equal(scene.info.cacheBytes,0);
    assert.equal(scene.info.cachedPages,0);
  }));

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

function tieExample() {
  const note=(id,step,tie='')=>'<note id="'+id+'"><pitch><step>'+step+'</step><octave>4</octave></pitch>'+
    '<duration>2</duration>'+(tie?'<tie type="'+tie+'"/>':'')+'<voice>1</voice><type>half</type>'+
    (tie?'<notations><tied type="'+tie+'"/></notations>':'')+'</note>';
  return '<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Test</part-name></score-part></part-list><part id="P1">'+
    '<measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>'+
    '<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>120</per-minute></metronome></direction-type><sound tempo="120"/></direction>'+
    note('a','C')+note('b','E','start')+'</measure><measure number="2">'+note('c','E','stop')+note('d','C')+'</measure></part></score-partwise>';
}

test('a tempo change inside one note moves the cursor in ticks and survives repeated seeks', async () => {
  const song = buildSong({ format:1, ticksPerBeat:480, tracks:[{
    name:'Hold', ch:0, notes:[{ midi:60, start:0, end:1920, velocity:80 }],
    events:[{ type:'tempo', tick:0, us:500000 }, { type:'tempo', tick:960, us:1500000 }],
  }] });
  const scene = await prepareScoreVideo({ song, mode:'horizontal' });
  try {
    const from = scene.at(0), to = scene.at(4);
    assert.equal(song.baseSec(960), 1);
    const xAt = tick => from.x + (to.x - from.x) * tick / 1920;
    for (const tick of [480,960,1150,1919,960,384,1440,0,960]) {
      const pos = scene.at(song.baseSec(tick));
      assert.ok(Math.abs(pos.x - xAt(tick)) < 1e-6);
      assert.equal(pos.active[0].midi, 60);
    }
    assert.equal(to.active.length, 0);
  } finally { scene.dispose(); }
});

test('partial bar, 11/16 and 12/8 stay on written bar boundaries', async () => {
  const ticks = [0,600,1920,4800];
  const song = buildSong({ format:1, ticksPerBeat:480, tracks:[{
    name:'Meter', ch:0, notes:ticks.map((start,i) => ({ midi:60+i, start, end:start+120, velocity:90 })),
    events:[{ type:'sig', tick:600, num:11, den:16 }, { type:'sig', tick:1920, num:12, den:8 }],
  }] });
  const scene = await prepareScoreVideo({ song });
  try {
    assert.equal(scene.info.measures, 4);
    for (const i of [3,1,0,2]) {
      const pos = scene.at(song.baseSec(ticks[i]));
      assert.equal(pos.measure, i+1);
      assert.equal(pos.active[0].midi, 60+i);
      if (i) assert.equal(scene.at(song.baseSec(ticks[i])-1e-6).measure, i);
    }
  } finally { scene.dispose(); }
});

test('tied MusicXML note changes written head, not audio attack, with an unrelated MIDI still selected', async () => {
  const song = { secToTick() { throw new Error('used unrelated library clock'); } };
  const scene = await prepareScoreVideo({ xml:tieExample(), song, mode:'page', width:1280, height:720 });
  try {
    const notes = scene.performance.tracks.flatMap(t => t.notes);
    assert.equal(notes.length, 3);
    const images = [];
    const ctx = new Proxy({}, {
      get:(_, name) => name === 'drawImage' ? (...args) => images.push(args) : () => {},
    });
    assert.ok(scene.draw(ctx, 2.1));
    const [, x, , w, h] = images[0];
    assert.ok(Math.abs(x+w/2-640) < 1e-6);
    assert.ok(h > 320 && h < 720, 'short score must fill useful vertical area');
    assert.ok(scene.performance.baseSec(notes[1].end) > 2.9);
    for (const [sec,id,bar] of [[2.5,'c',2], [1,'b',1], [3,'d',2], [2,'c',2], [0,'a',1]]) {
      assert.equal(scene.at(sec).measure, bar);
      assert.equal(scene.at(sec).active[0].id, id);
    }
  } finally { scene.dispose(); }
});

test('vertical scroll keeps each adjacent sheet centred across a narrow final page', () => {
  const pages = [1600,1000,1200].map((width,i) => ({
    width, height:700, number:i+1, bars:[{ top:200, bottom:440 }],
  }));
  const view = projection('vertical',pages,1280,960,1);
  const slots = view.sheets({ page:2, y:320 });
  assert.equal(slots.length,3);
  for (const {page,x} of slots) assert.ok(Math.abs(x + page.width * view.scale/2 - 640) < 1e-6);
});

test('sparse corrupt edits and excessive tied durations are bounded before MusicXML allocation', () => {
  const song = scoreExample(0);
  const tr = song.tracks[0];
  const note = { ...tr.notes[0] };
  tr.notes = [note, { ...note, midi:58, start:240, end:240 }];
  assert.ok(scoreSource(song).noteMap.size > 0);
  tr.notes = [{ ...note, end:480 * 6 * 100001 }];
  assert.throws(() => scoreSource(song, null, 0), /SCORE_LIMIT/);
  tr.notes = Array.from({ length:12 }, (_,i) => ({ ...note, midi:46+i, end:480 * 5 * 89000 }));
  assert.throws(() => scoreSource(song, null, 0), /SCORE_LIMIT/);
  tr.notes = [{ ...note, end:Infinity }];
  assert.throws(() => scoreSource(song), /SCORE_TIMING/);
  assert.throws(() => scoreSource(null, '<score-partwise>'+'<measure/>'.repeat(100001)+'</score-partwise>'), /SCORE_LIMIT/);
  assert.throws(() => scoreSource(null, '<score-partwise><broken></score-partwise>'), /SCORE_XML/);
});

test('an unavailable font service can be cancelled mid-probe and retried with generic serif', async () => {
  const old = { fonts:document.fonts, face:globalThis.FontFace };
  let started;
  const wait = new Promise(resolve => { started = resolve; });
  document.fonts = { check:() => true };
  globalThis.FontFace = class { load() { started(); return new Promise(() => {}); } };
  const one = cacheFixture();
  try {
    const pending = one.cache.preload([1]);
    await wait;
    one.job.abort();
    await assert.rejects(pending, { name:'AbortError' });
    assert.equal(one.cache.bytes,0);
    document.fonts = { check() { throw new Error('font access disabled'); } };
    const two = cacheFixture();
    try {
      assert.ok(await two.cache.preload([1]));
      assert.deepEqual(two.warnings, ['SCORE_FONT_FALLBACK']);
    } finally { two.job.abort(); }
  } finally {
    one.job.abort();
    globalThis.FontFace = old.face;
    document.fonts = old.fonts;
  }
});

const smallSvg = '<svg xmlns="http://www.w3.org/2000/svg"><text font-family="Times, serif">x</text></svg>';
function cacheFixture(run = async () => smallSvg) {
  const job = new AbortController(), warnings = [];
  const pages = Array.from({ length:8 }, () => ({ width:12, height:12 }));
  const cache = sheetCache(run, pages, { mode:'page', pixels:1 }, {
    signal:job.signal, ink:'#102030', budget:12*12*4, warn:w => warnings.push(w),
  });
  return { job, cache, warnings };
}

test('missing local and failed bundled fonts keep readable metronome units without network loads', async () => {
  const old = { fonts:document.fonts, image:globalThis.Image, face:globalThis.FontFace };
  const families = [];
  let decoded;
  try {
    document.fonts = { check:() => true };
    globalThis.FontFace = class {
      constructor(_label, source) { families.push(source); }
      load() { return Promise.reject(new Error('font unavailable')); }
    };
    globalThis.Image = class {
      set src(url) { if (url) resolveObjectURL(url).text().then(text => { decoded = text; this.onload(); }); }
    };
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><style>@font-face{src:url(data:application/font-woff2;charset=utf-8;base64,AA==)}</style>' +
      '<text font-family="Times, serif"><tspan font-family="Leipzig" font-size="720px">\ueca5\uecb7</tspan></text></svg>';
    const { job, cache, warnings } = cacheFixture(async () => svg);
    try {
      assert.ok(await cache.preload([1]));
      assert.ok(await cache.preload([2]));
      assert.equal(families.length, 3);
      assert.ok(families.every(src => src.startsWith('local(') || src.startsWith('url(data:')));
      assert.match(decoded, /font-family="serif"/);
      assert.match(decoded, />1\/4\.<\/tspan>/);
      assert.doesNotMatch(decoded, /\ueca5/);
      assert.ok(warnings.includes('SCORE_FONT_FALLBACK'));
    } finally { job.abort(); }
    const external = cacheFixture(async () => '<svg xmlns="http://www.w3.org/2000/svg"><style>text {fill:url(https://example.invalid)}</style></svg>');
    await assert.rejects(external.cache.preload([1]), /SCORE_RASTER/);
    external.job.abort();
  } finally {
    globalThis.FontFace = old.face;
    globalThis.Image = old.image;
    document.fonts = old.fonts;
  }
});

test('lost or released 2D sheets are evicted and rerendered, repeated device failure terminates', async () => {
  const { job, cache } = cacheFixture();
  try {
    assert.ok(await cache.preload([2]));
    const first = cache.get(2);
    first.getContext = () => ({ isContextLost:() => true });
    assert.equal(cache.get(2), undefined);
    assert.equal(cache.bytes, 0);
    assert.equal(first.width, 0);
    assert.ok(await cache.preload([2]));
    const second = cache.get(2);
    assert.notEqual(second, first);
    second.width = 0;
    assert.equal(cache.get(2), undefined);
    assert.equal(cache.bytes, 0);
    document.createElement = () => {
      let calls = 0;
      return { width:0, height:0, getContext:() => ++calls === 1 ? { drawImage() {} } : null };
    };
    await assert.rejects(cache.preload([3]), /SCORE_RASTER/);
    assert.equal(cache.bytes, 0);
    document.createElement = blankCanvas;
    assert.ok(await cache.preload([2]));
  } finally {
    job.abort();
    document.createElement = blankCanvas;
  }
});

test('rapid scrub keeps the latest page and discards a superseded decode, abort revokes pending URL', async () => {
  let notify, loading;
  const next = () => { loading = new Promise(resolve => { notify = resolve; }); };
  next();
  globalThis.Image = class { set src(url) { if (url) notify({ url, done:() => this.onload?.() }); } };
  const { job, cache } = cacheFixture();
  try {
    const first = cache.preload([1]);
    const one = await loading;
    next();
    const superseded = cache.preload([3]);
    const latest = cache.preload([5]);
    one.done();
    const five = await loading;
    assert.equal(resolveObjectURL(one.url), undefined);
    five.done();
    assert.deepEqual(await Promise.all([first, superseded, latest]), [false,false,true]);
    assert.equal(cache.size, 1);
    assert.ok(cache.get(5));
    next();
    const waiting = cache.preload([7]);
    const seventh = await loading;
    job.abort();
    await assert.rejects(waiting, { name:'AbortError' });
    assert.equal(cache.bytes, 0);
    assert.equal(resolveObjectURL(seventh.url), undefined);
  } finally { job.abort(); globalThis.Image = BlankImage; }
});

test('abort during worker boot and while awaiting a page terminates exactly one worker per job', async () => {
  const old = document.baseURI;
  document.baseURI = 'file:///test/';
  let terminated = 0, boots = 0;
  globalThis.Worker = class {
    postMessage({ id, op }) {
      if (op === 'open' && ++boots > 1) queueMicrotask(() => this.onmessage({ data:{ id, result:true } }));
    }
    terminate() { terminated++; }
  };
  try {
    const boot = new AbortController();
    const pending = openEngraver(boot.signal);
    boot.abort();
    await assert.rejects(pending, { name:'AbortError' });
    assert.equal(terminated, 1);
    const job = new AbortController();
    const run = await openEngraver(job.signal);
    const page = run('page', 1);
    job.abort(); job.abort();
    await assert.rejects(page, { name:'AbortError' });
    await assert.rejects(run('page', 2), { name:'AbortError' });
    assert.equal(terminated, 2);
  } finally {
    document.baseURI = old;
    globalThis.Worker = undefined;
  }
});

test('oversized page counts do not retain thousands of tiny canvas contexts for thumbnails', async () => {
  const pages = Array.from({ length:1200 }, () => ({ width:10,height:8 }));
  for (const mode of ['page','vertical','horizontal']) {
    const job = new AbortController();
    const cache = sheetCache(async () => smallSvg, pages, { mode,pixels:1 },
      { signal:job.signal, ink:'#102030', budget:2**26, warn:() => {} });
    try {
      const viewport = mode==='page' ? 1 : 3;
      const ids = k => Array.from({length:viewport}, (_,i) => k+i);
      await cache.preload(ids(1));
      const initial = cache.get(1);
      for (let i=2;i<=pages.length-viewport+1;i+=viewport) {
        assert.ok(await cache.preload(ids(i)));
        assert.ok(cache.size<=viewport*3,'cache exceeds 3 adjacent viewports');
        assert.ok(ids(i).every(n => cache.get(n)?.width===10));
      }
      assert.equal(initial.width,0);
      assert.ok(await cache.preload(ids(1)));
      assert.notEqual(cache.get(1),initial);
    } finally { job.abort(); }
    assert.equal(cache.bytes,0);
    assert.equal(cache.size,0);
  }
});

test('a newer seek frees a stalled decode without waiting for the old decoder callback', async () => {
  const old = globalThis.Image;
  let notify,first;
  const began = new Promise(resolve => { notify = resolve; });
  let count=0;
  globalThis.Image = class {
    set src(url) {
      if (!url) return;
      if (!count++) { first=url; notify(); }
      else queueMicrotask(() => this.onload?.());
    }
  };
  const { job,cache }=cacheFixture();
  try {
    const stale = cache.preload([1]);
    await began;
    const fresh = cache.preload([2]);
    const result=Promise.all([stale,fresh]);
    const timer = setTimeout(()=>job.abort(),600);
    try { assert.deepEqual(await result,[false,true]); }
    finally { clearTimeout(timer); }
    assert.equal(resolveObjectURL(first),undefined);
    assert.equal(cache.size,1);
    assert.equal(cache.get(1),undefined);
  } finally {
    job.abort();
    globalThis.Image=old;
  }
});

test('silent raster timeout frees the URL, and the same page can then be retried', async t => {
  const old = globalThis.Image;
  let reached;
  const first = new Promise(resolve => { reached=resolve; });
  globalThis.Image = class { set src(url) { if(url) reached(url); } };
  const { job,cache }=cacheFixture();
  t.mock.timers.enable({apis:['setTimeout']});
  try {
    const pending=cache.preload([1]);
    const url=await first;
    t.mock.timers.tick(60000);
    const error=await Promise.race([pending.then(()=>null,e=>e),new Promise(r=>setImmediate(()=>r(null)))]);
    assert.equal(error?.message,'SCORE_RASTER');
    assert.equal(resolveObjectURL(url),undefined);
    assert.equal(cache.size,0);
    globalThis.Image=old;
    assert.ok(await cache.preload([1]));
    const damaged=cache.get(1);
    damaged.getContext=()=>{throw Error('lost');};
    assert.equal(cache.get(1),undefined);
    assert.equal(damaged.width,0);
    assert.ok(await cache.preload([1]));
  } finally {
    job.abort();
    globalThis.Image=old;
  }
});

test('worker channel errors release all outstanding calls and cannot reuse stale responses', async () => {
  const url = document.baseURI;
  document.baseURI = new URL('../public/', import.meta.url).href;
  let worker,stopped=0;
  globalThis.Worker = class {
    constructor() { worker=this; }
    postMessage({ id,op }) {
      if (op==='open') queueMicrotask(()=>this.onmessage({data:{id,result:true}}));
    }
    terminate() { ++stopped; }
  };
  const job = new AbortController();
  try {
    const run = await openEngraver(job.signal);
    const pending = Promise.allSettled([run('page',1),run('page',2)]);
    worker.onmessage({data:null});
    worker.onmessage({data:{id:2,result:'late'}});
    assert.deepEqual((await pending).map(x=>x.reason.message),['SCORE_ENGINE','SCORE_ENGINE']);
    await assert.rejects(run('page',2),/SCORE_ENGINE/);
    job.abort();
    assert.equal(stopped,1);
  } finally {
    job.abort();
    document.baseURI=url;
    globalThis.Worker=undefined;
  }
});

test('a blocked fallback script does not hold a cancelled job open or block the next local session', async () => {
  const priorWindow=globalThis.window,priorDocument=globalThis.document;
  let announce;
  const injected=new Promise(resolve=>{announce=resolve;});
  const job=new AbortController();
  try {
    globalThis.window={};
    globalThis.document={createElement:()=>({}),head:{appendChild:script=>announce(script)}};
    const pending=openEngraver(job.signal).catch(e=>e);
    const script=await Promise.race([injected,pending]);
    assert.equal(script.src,'./vendor/verovio-toolkit-wasm.js');
    job.abort();
    const status=await Promise.race([pending,new Promise(resolve=>setImmediate(()=>resolve(null)))]);
    script.onerror();
    assert.equal(status?.name,'AbortError');
  } finally {
    job.abort();
    globalThis.window=priorWindow;
    globalThis.document=priorDocument;
  }
  const retry=new AbortController();
  try { assert.equal(typeof await openEngraver(retry.signal),'function'); }
  finally { retry.abort(); }
});

test('real bundled WASM worker cancels mid-score, then recovers, seeks and releases every session', t =>
  withRaster(t,async napi=>{
    const url=document.baseURI;
    document.baseURI=new URL('../public/', import.meta.url).href;
    const releases=[],calls=[];
    let starts=0;
    globalThis.Worker=class {
      constructor(entry) {
        assert.equal(entry.href,new URL('../src/core/viz/score-video/engraver-worker.js',import.meta.url).href);
        const worker=this.thread=new NodeWorker(new URL('./fixtures/engraver-thread-783.mjs',import.meta.url));
        worker.on('message',data=>this.onmessage({data}));
        worker.on('error',error=>this.onerror(error));
        ++starts;
      }
      postMessage(data) { calls.push(data.op); this.thread.postMessage(data); }
      terminate() { releases.push(this.thread.terminate()); }
    };
    const stop=new AbortController();
    let next,xml;
    try {
      const width=640,height=360;
      const song=scoreExample(52);
      await assert.rejects(prepareScoreVideo({ width,height,song,signal:stop.signal,
        onProgress:({phase,done})=>{ if(phase==='index' && done===4)stop.abort(); } }),{name:'AbortError'});
      assert.equal(releases.length,1);
      await releases[0];
      next=await prepareScoreVideo({width,height,song,cacheBytes:1024*1024});
      assert.ok(next.info.pages>12);
      const canvas=napi.createCanvas(width,height),ctx=canvas.getContext('2d');
      assert.ok(next.draw(ctx,0));
      const first=canvas.toBuffer('image/png');
      const target=next.info.duration-.1;
      const end=next.preload(target);
      assert.equal(end,next.preload(target-.01),'same viewport shares one job');
      assert.ok(await end);
      assert.ok(next.draw(ctx,target));
      assert.ok(!first.equals(canvas.toBuffer('image/png')));
      const scrub=await Promise.all([.14,.61,.31,.94,0].map(n=>next.preload(target*n)));
      assert.ok(scrub.at(-1));
      assert.ok(next.draw(ctx,0));
      assert.ok(first.equals(canvas.toBuffer('image/png')));
      assert.ok(next.info.warnings.includes('SCORE_FONT_FALLBACK'));
      assert.ok(next.info.cacheBytes<=1024*1024);
      next.dispose();
      assert.equal(next.info.cachedPages,0);
      await releases[1];
      xml=await prepareScoreVideo({ width,height,xml:endings(),mode:'vertical' });
      assert.equal(xml.info.visits,6);
      assert.equal(xml.at(xml.info.duration-.1).measure,4);
      assert.equal(Buffer.from(await xml.toMidi()).subarray(0,4).toString(),'MThd');
      assert.ok(xml.draw(ctx,0));
      canvas.width=canvas.height=0;
      t.diagnostic(JSON.stringify({starts,pages:next.info.pages,scrub,visits:xml.info.visits}));
    } finally {
      next?.dispose();
      xml?.dispose();
      document.baseURI=url;
      globalThis.Worker=undefined;
      await Promise.all(releases);
    }
    assert.equal(starts,3);
    assert.equal(releases.length,starts);
    assert.deepEqual([...new Set(calls)].sort(),['load','midi','open','page','time']);
  }));
