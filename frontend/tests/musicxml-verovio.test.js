import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import { parseMidi } from '../src/core/midi.js';
import { sectionOptions } from '../src/core/notation-data.js';
import { compileFullScore, compileTrackScore, songToMusicXML, songToMusicXMLTrack } from '../src/core/musicxml_out.js';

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

import { pianoLayout, splitPitchLabel } from '../src/core/piano-staff.js';

test('单轨左右手共享时间轴，补齐独奏与空小节，保留长音、同拍和弦、变拍和播放定位', () => {
  const events = [[0,2400,40], [0,480,64], [0,480,67], [480,960,62], [960,1920,72],
    [1920,2160,65], [2160,2400,67], [2400,2880,69], [3360,4080,36], [6240,6720,72]];
  const track = { name:'Piano', notes:events.map(([start,end,midi]) => ({start,end,midi,vel:80})), events:[] };
  const song = { tpb:480, tracks:[track], sigMap:[{tick:0,num:4,den:4},{tick:1920,num:6,den:8}] };
  const original = structuredClone(song);
  for (const mode of ['auto', 'both', 'left', 'right']) {
    const layout = pianoLayout(track, mode);
    assert.equal(layout.left, 2);
    assert.equal(layout.right, 8);
    const map = new Map();
    const xml = songToMusicXMLTrack(song, 0, map, layout);
    assert.equal((xml.match(/<part id="P1">/g) || []).length, 1);
    assert.equal(xml.includes('<staves>2</staves>'), ['auto', 'both'].includes(mode));
    if (layout.mode === 'both') {
      assert.match(xml, /<clef number="1"><sign>G/);
      assert.match(xml, /<clef number="2"><sign>F/);
      assert.match(xml, /<backup><duration>1440<\/duration><\/backup>/);
      assert.match(xml, /<rest measure="yes"\/><duration>1440<\/duration><voice>2<\/voice><staff>2<\/staff>/);
    } else {
      assert.ok(xml.includes('<sign>' + (mode === 'left' ? 'F' : 'G') + '</sign>'));
    }
    for (const n of map.values()) {
      assert.equal(n.track, 0);
      assert.equal(n.hand, n.midi < 60 ? 'left' : 'right');
    }
    assert.ok(toolkit.loadData(xml));
    const svg = Array.from({length:toolkit.getPageCount()}, (_,i) => toolkit.renderToSVG(i+1)).join('');
    for (const id of map.keys()) assert.ok(svg.includes('id="' + id + '"'), id);
    const midi = parseMidi(Buffer.from(toolkit.renderToMIDI(), 'base64'));
    const actual = midi.tracks.flatMap(t => t.notes).sort((a,b) => a.start - b.start || a.midi - b.midi);
    const expected = events.filter(([, , p]) => mode === 'left' ? p < 60 : mode === 'right' ? p >= 60 : true);
    assert.equal(actual.length, expected.length);
    expected.forEach(([start,end,pitch],i) => {
      assert.equal(actual[i].midi,pitch);
      assert.equal(actual[i].start * 480, start * midi.ticksPerBeat);
      assert.ok(Math.abs(actual[i].end * 480 - end * midi.ticksPerBeat) <= 480);
    });
  }
  assert.deepEqual(song, original);
});

test('自动分手不拆独奏与鼓轨，保留紧密和弦，支持手动分界与交叉手', () => {
  const notes = [72,48,52,55,59,60,64].map((midi, i) => ({start:i < 4 ? 0 : 480, end:i < 4 ? 480 : 960, midi}));
  const track = {notes};
  assert.deepEqual([...pianoLayout(track).staff], [1,2,2,2,1,1,1]);
  assert.equal(pianoLayout({isDrum:true,notes}, 'both').mode, 'single');
  assert.equal(pianoLayout({notes:notes.map((n,i)=>({...n,start:i*480,end:i*480+480}))}).mode, 'single');
  assert.equal(pianoLayout(track, 'single').mode, 'single');
  assert.deepEqual([...pianoLayout(track, 'both', 60).staff], [1,2,2,2,2,1,1]);
  const crossed = {notes:[{...notes[0],staff:2},{...notes[1],staff:1}]};
  assert.deepEqual([...pianoLayout(crossed).staff], [2,1]);
  assert.equal(splitPitchLabel(60), 'C4');
  assert.equal(splitPitchLabel(61), 'C♯4');
});

test('左手伴奏越过中央 C 时按独立节奏保留五度和弦', () => {
  const notes = [[43,480], [50,480], [67,240], [55,480], [62,480], [67,240]].map(([midi,d],i) =>
    ({midi,start:i < 3 ? 0 : 480,end:(i < 3 ? 0 : 480) + d}));
  assert.deepEqual([...pianoLayout({notes}).staff],[2,2,1,2,2,1]);
});

test('Interior sections fill the line, keep original IDs and label each surviving part', () => {
  const song = { tpb:480, totalTicks:1920*16, tracks:[
    { name:'Silent here', notes:[{start:0,end:480,midi:66}] },
    { name:'Flute', notes:Array.from({length:48},(_,i)=>({start:1920+i*480,end:2400+i*480,midi:72})) },
    { name:'Viola', notes:[{start:1440,end:2400,midi:57}] },
  ] };
  const model = compileFullScore(song);
  const base = { pageWidth:1800, pageHeight:8000, pageMarginLeft:30, pageMarginRight:20,
    condense:'none', header:'none', footer:'none', adjustPageHeight:true };
  assert.deepEqual(sectionOptions(base,16,16),base);
  assert.equal(base.minLastJustification,undefined);
  const settings={hideEmpty:true};
  const {xml,noteMap}=model.render(2,13,true,settings);
  assert.deepEqual(noteMap,model.render(2,13).noteMap);
  assert.ok([...noteMap.values()].every(n=>n.track===1));
  assert.equal(model.render(1,3,true,settings).partCount,2); // includes a tied continuation
  assert.equal(model.render(13,15,true,settings).partCount,1); // all silent
  assert.equal(model.render(2,13,true,{hideEmpty:false}).partCount,3);
  assert.match([...model.chunks()].join(''),/<part-name>Silent here/);
  assert.doesNotMatch(xml,/Silent here|<metronome>/);
  assert.match(xml,/<time print-object="no">/);
  toolkit.setOptions(sectionOptions(base,13,16));
  assert.ok(toolkit.loadData(xml));
  const systems=toolkit.renderToSVG(1).split('class="system"').slice(1);
  assert.ok(systems.length>1);
  for(const system of systems)assert.match(system,/Flute/);
  for(const score of [model,compileTrackScore(song,1)]) {
    const short=score.render(2,3,true,settings);
    assert.ok(toolkit.loadData(short.xml));
    const line=toolkit.renderToSVG(1).match(/class="staff">\s*<path d="M\d+ \d+ L(\d+)/);
    assert.ok(Number(line?.[1]) >= 17490, 'intermediate one-bar system must reach right margin');
  }
  toolkit.resetOptions();
});

test('A real tempo and meter change stays visible even when the first instrument is hidden',()=>{
  const song={tpb:480,totalTicks:4800,tempoMap:[{tick:0,us:500000},{tick:1920,us:600000}],
    sigMap:[{tick:1920,num:3,den:4}],tracks:[
      {name:'A',notes:[{start:0,end:480,midi:60}]},
      {name:'B',notes:[{start:1920,end:2400,midi:64}]},
    ]};
  for(const score of [compileFullScore(song),compileTrackScore(song,1)]) {
    const {xml}=score.render(1,2,false,{hideEmpty:true});
    assert.match(xml,/<time><beats>3/);
    assert.equal(xml.match(/<metronome>/g)?.length,1);
    assert.match(xml,/<sound tempo="100"/);
  }
});
