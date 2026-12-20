import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import { parseMidi } from '../src/core/midi.js';
import { songToMusicXML, songToMusicXMLTrack } from '../src/core/musicxml_out.js';

// npm 包标记为 ESM，项目自带的离线 Verovio 则需要 CommonJS 包装器。
const filename = fileURLToPath(new URL('../public/vendor/verovio-toolkit-wasm.js', import.meta.url));
const bundle = { exports: {} };
const load = compileFunction(readFileSync(filename, 'utf8'),
  ['require', 'module', 'exports', '__dirname', '__filename'], { filename });
load(createRequire(filename), bundle, bundle.exports, dirname(filename), filename);
const verovio = bundle.exports;
if (!verovio.module.calledRun) {
  await new Promise(resolve => { verovio.module.onRuntimeInitialized = resolve; });
}
const toolkit = new verovio.toolkit();
after(() => toolkit.destroy());

function verifyPlayback(events, changes = {}) {
  const notes = events.map(([start, end, midi]) => ({ start, end, midi, velocity: 80 }));
  const song = { tpb: 480, tracks: [{ name: 'Keys', notes, events: [] }], ...changes };
  const original = structuredClone(song);
  const scores = [songToMusicXMLTrack(song, 0), songToMusicXML(song)];
  assert.deepEqual(song, original);
  for (const xml of scores) {
    assert.ok(toolkit.loadData(xml));
    assert.match(toolkit.renderToSVG(1), /<svg\b/);
    const midi = parseMidi(Buffer.from(toolkit.renderToMIDI(), 'base64'));
    const played = midi.tracks.flatMap(track => track.notes)
      .sort((a, b) => a.start - b.start || a.midi - b.midi);
    assert.equal(played.length, events.length);
    events.forEach(([start, end, pitch], i) => {
      assert.equal(played[i].midi, pitch);
      assert.equal(played[i].start * song.tpb, start * midi.ticksPerBeat);
      // Verovio 的 note-off 会提前一个输出 MIDI tick，给同音再次起音留间隔。
      assert.ok(Math.abs(played[i].end * song.tpb - end * midi.ticksPerBeat) <= song.tpb);
    });
  }
  return scores;
}

test('Verovio 保留每次同音起奏，A 小调使用零升降号', () => {
  const scores = verifyPlayback([[0,480,69], [480,960,69], [960,1440,72], [1440,1920,76]]);
  for (const xml of scores) assert.ok(xml.includes('<fifths>0</fifths><mode>minor</mode>'));
});

test('Verovio 还原和弦的非单一时值、等长休止及变拍处跨小节的延音', () => {
  verifyPlayback([[0,600,60], [0,600,67], [1200,2400,64], [2400,2880,70]], {
    sigMap: [{ tick:0, num:4, den:4 }, { tick:1920, num:6, den:8 }],
  });
});

test('Verovio 按三连音播放整拍的八分音符和弦，下一拍准时进入', () => {
  verifyPlayback([[0,160,60], [0,160,64], [160,320,62], [160,320,66],
    [320,480,64], [320,480,67], [480,960,68]]);
});

test('Verovio 还原 6/4 的附点全音符', () => {
  verifyPlayback([[0,2880,69], [2880,3360,60]], { sigMap: [{tick:0, num:6, den:4}] });
});

test('不能整除 16 的 PPQ 按绝对刻度量化，整拍不漂移', () => {
  verifyPlayback([[0,500,66], [500,1000,61], [1000,1500,52], [1500,2000,60]], {tpb:500});
});

test('MusicXML 去掉非法控制字符，为力度、奏法和音色提供有效的标记', () => {
  const song = {tpb:480, tracks: [{name:'Violin\0 & <琴>', program:40,
    notes:[{start:0, end:480, midi:60, velocity:112}], events:[]}]};
  const single = songToMusicXMLTrack(song, 0);
  const full = songToMusicXML(song);
  for (const xml of [single, full]) {
    assert.ok(xml.includes('Violin &amp; &lt;琴&gt;'));
    assert.ok(toolkit.loadData(xml));
  }
  assert.match(single, /<sound dynamics="\d+"\/>/);
  assert.ok(single.includes('<articulations><accent/></articulations>'));
  assert.ok(full.includes('<score-instrument id="P1-I1">'));
  assert.ok(full.includes('<midi-instrument id="P1-I1">'));
});

test('临时升号与还原号在单轨和总谱的实际 SVG 中可见，回放音高不变', () => {
  const scores = verifyPlayback([60,61,60,62,64].map((midi,i) => [i*240,(i+1)*240,midi]));
  for (const xml of scores) {
    assert.match(xml, /<accidental>sharp<\/accidental>/);
    assert.match(xml, /<accidental>natural<\/accidental>/);
    assert.ok(toolkit.loadData(xml));
    const svg = toolkit.renderToSVG(1);
    assert.match(svg, /href="#E262/); // SMuFL accidentalSharp
    assert.match(svg, /href="#E261/); // accidentalNatural
  }
});

test('降调拼写按调号还原，独立八度和小节重置，延音续段不重复临时记号', () => {
  const track = {name:'Keys',events:[],notes:[
    [0,240,61], [240,480,62], [480,720,62], [720,960,74], [960,1200,61],
    [1440,2160,64], [2400,2640,64],
  ].map(([start,end,midi]) => ({start,end,midi,velocity:80}))};
  const xml = songToMusicXML({tpb:480,tracks:[track]}, {keyFifths:-4});
  assert.match(xml, /<step>D<\/step><alter>-1<\/alter>/);
  const marks = [...xml.matchAll(/<accidental>(.*?)<\/accidental>/g)].map(m=>m[1]);
  assert.deepEqual(marks,['natural','natural','flat','natural','natural']);
  assert.ok(toolkit.loadData(xml));
  assert.equal((toolkit.renderToSVG(1).match(/href="#E261/g) || []).length,4);
  const output = parseMidi(Buffer.from(toolkit.renderToMIDI(), 'base64'));
  assert.deepEqual(output.tracks.flatMap(t=>t.notes.map(n=>n.midi)), track.notes.map(n=>n.midi));
});

test('Verovio 总谱读取多声部的速度位置、空小节、歌词、乐器和通道', () => {
  const notes = (rows) => rows.map(([start,end,midi])=>({start,end,midi,vel:85}));
  const song = {tpb:480, keySig:{sf:-2,mi:1},
    tempoMap:[{tick:0,us:500000},{tick:480,us:400000},{tick:1920,us:600000},{tick:4800,us:500000}],
    sigMap:[{tick:0,num:4,den:4},{tick:1920,num:6,den:8},{tick:4800,num:3,den:4}],
    tracks:[
      {name:'Lead',program:53,ch:3,events:[{type:'lyric',tick:0,text:'晨'},{type:'lyric',tick:1440,text:'风'}],
       notes:notes([[0,480,60],[1440,2400,64],[4800,5760,69]])},
      {name:'Strings',program:40,ch:7,notes:notes([[0,1440,72],[0,1440,76],[4800,5280,74]])},
      {name:'Cello',program:42,ch:12,notes:notes([[1920,2640,44],[3360,4320,49],[4800,6240,40]])},
    ]};
  const xml = songToMusicXML(song);
  assert.ok(toolkit.loadData(xml));
  const svg = toolkit.renderToSVG(1);
  assert.equal((svg.match(/class="syl"/g)||[]).length,2);
  // Verovio 6.3 emits just one tempo per measure when re-exporting MIDI.
  // Its loaded MEI score exposes the actual beat of every tempo direction.
  const tempos = [...toolkit.getMEI({}).matchAll(/<tempo\s[^>]*tstamp="([\d.]+)"[^>]*midi.bpm="([\d.]+)"/g)];
  assert.deepEqual(tempos.map(m=>[+m[1],+m[2]]),[[1,120],[2,150],[1,100],[1,120]]);
  const midi = parseMidi(Buffer.from(toolkit.renderToMIDI(), 'base64'));
  const tracks = midi.tracks.filter(t => t.notes.length);
  assert.equal(tracks.length,3);
  for (const [i,tr] of tracks.entries()) {
    const expected = song.tracks[i];
    assert.deepEqual([tr.ch,tr.program],[expected.ch,expected.program]);
    const row = (t,ppq) => t.notes.map(n=>[n.midi,n.start*480/ppq,n.end*480/ppq])
      .sort((a,b)=>a[1]-b[1] || a[0]-b[0]);
    const actual = row(tr,midi.ticksPerBeat);
    const source = row(expected,480);
    assert.equal(actual.length,source.length);
    for (let j=0;j<actual.length;j++) {
      assert.deepEqual(actual[j].slice(0,2),source[j].slice(0,2));
      assert.ok(Math.abs(actual[j][2]-source[j][2]) <= 480/midi.ticksPerBeat);
    }
  }
});
