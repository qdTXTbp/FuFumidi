import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileManual} from '../src/core/score-manual.js';
import {tuningFor,planFrets,readFret} from '../src/core/score-fingering.js';
import {chordLabel,figure,rhythmicColumns} from '../src/core/score-rhythm.js';

const measure={index:0,start:0,end:1920,num:4,den:4,length:1920};
const note=(midi,start,end)=>({midi,start,end});
const options={pageWidth:1536,scale:60};
function render(manual,notes,reading={},print=false) {
  const song={tpb:480,totalTicks:3840,tempoMap:[{tick:0,us:500000},{tick:1920,us:750000}],keySig:{sf:0},
    tracks:[{notes,events:[{type:'lyric',tick:0,text:'<下> & 一'}]}]};
  const model=compileManual(song,{part:0,manual,reading});
  return model.render(0,model.paginate(options,print),options,print);
}

test('sustained strings remain exclusive across re-articulation, page breaks and release',()=>{
  const notes=[note(64,0,2080),note(64,100,400),note(64,2080,2450)];
  const t=tuningFor('guitar');
  const assigned=planFrets(notes,t,480);
  assert.notEqual(assigned[0],assigned[1]);
  assert.equal(assigned[0],assigned[2]);
  const low=tuningFor('bass',{tuning:'drop',capo:6,fold:false});
  assert.equal(low.strings.at(-1),26);
  assert.deepEqual([...planFrets([note(26,0,480),note(25,480,960)],low,480)],[3,-1]);
  const capo=tuningFor('guitar',{capo:2});
  assert.equal(readFret(capo,5,42).label,'0');
  assert.equal(readFret(capo,5,30).shift,12);
});

test('true gaps, dotted durations, complete triplets and concert chord names',()=>{
  const notes=[note(60,0,160),note(61,160,320),note(62,320,480),note(64,960,1680)];
  const cols=rhythmicColumns(notes.map(n=>({at:n.start,n})),measure,480);
  assert.deepEqual(cols.slice(0,3).map(c=>c.triplet),[0,0,0]);
  assert.equal(cols.filter(c=>!c.items.length).length,2);
  assert.equal(figure(1.5).dotted,true);
  const name=ns=>chordLabel(ns.map(midi=>({n:{midi}})),0);
  assert.equal(name([67,64,60]),'C');
  assert.equal(name([72,67,64]),'C/E');
  assert.equal(name([67,60]),'');
});

for(const mode of ['jianpu','guitar','bass'])test(mode+' ties, lyrics, tempo, stable selection and print',()=>{
  const notes=[note(67,0,2200),note(64,0,120),note(60,0,120),note(58,120,360)];
  const before=structuredClone(notes);
  const view=render(mode,notes), out=render(mode,notes,{},true);
  assert.deepEqual(notes,before);
  assert.deepEqual(out.map,view.map);
  assert.equal(view.map.size,5);
  for(const svg of [view.svg,out.svg]){
    assert.match(svg,/fu-tie/);assert.match(svg,/&lt;下&gt; &amp; 一/);
    assert.match(svg,/fu-harmony/);assert.match(svg,/= 120/);assert.match(svg,/= 80/);
    assert.doesNotMatch(svg,/NaN|undefined|Infinity/);
  }
  assert.doesNotMatch(render(mode,notes,{lyrics:false,chords:false}).svg,/fu-lyric|fu-harmony/);
});

test('the same tick is vertically aligned across tracks regardless of intervening silence',()=>{
  const notes=[note(60,0,120),note(65,960,1200)];
  const song={tracks:[{notes},{notes:[notes[1]]}],tpb:480,totalTicks:1920};
  const model=compileManual(song,{manual:'jianpu',multi:true});
  const {svg}=model.render(0,model.paginate(options),options);
  const xs=Array.from(svg.matchAll(/class="note jp-note" data-x="(\d+)"/g),m=>m[1]);
  assert.equal(xs.length,3);
  assert.equal(xs[1],xs[2]);
});
