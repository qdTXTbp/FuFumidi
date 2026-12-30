import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unlinkSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createPinia, setActivePinia } from 'pinia';
import { audioBounds, audioEdge, audioFades, audioFadePatch, audioHandles, audioLength, audioMoves, audioPlan } from '../src/core/studio_clip_gesture.js';
import { createStudio } from '../src/core/studio_project.js';
import { parseProject } from '../src/core/song_project.js';

const clock={
  seconds: beat=>beat<=4 ? beat*.5 : 2+(beat-4),
  atBeat: sec=>sec<=2 ? sec*2 : 4+sec-2,
};
const sample=(startBeat=1)=>({startBeat,path:'local.wav',fileName:'local.wav',durationMs:6000,skip:500,trim:1000,fadeIn:0,fadeOut:0,gainDb:0,muted:false});
const lanes=()=>[
  {id:'a',kind:'audio',audio:sample()},
  {id:'b',kind:'audio',audio:sample(3.5)},
  {id:'c',kind:'audio',emptyAudio:true},
  {id:'d',kind:'voice'},
];

test('audio handles track real milliseconds through tempo changes, keep the far edge fixed',()=>{
  const a=Object.freeze(sample());
  assert.deepEqual(audioBounds(a,clock),[1,7]);
  const next={...a,...audioEdge(a,'skip',5,clock)};
  assert.equal(next.skip,3000);
  assert.equal(next.startBeat,5);
  assert.deepEqual(audioBounds(next,clock),[5,7]);
  assert.deepEqual({...next,...audioEdge(next,'skip',1,clock)},a);
  const tail={...a,...audioEdge(a,'trim',3,clock)};
  assert.equal(tail.trim,4500);
  assert.equal(tail.startBeat,1);
  assert.equal(audioLength(tail),1000);
  assert.deepEqual(audioHandles({...a,fadeIn:2500,fadeOut:500},clock),
    {start:1,end:7,fadeIn:5,fadeOut:6.5});
});

test('source and time bounds cannot be crossed, audible fades match transport',()=>{
  const a={...sample(),skip:1500};
  const left=audioEdge(a,'skip',-12,clock);
  assert.equal(left.startBeat,0);
  assert.equal(left.skip,1000);
  for(const [edge,target] of [['skip',25],['trim',0]]) {
    const short={...a,...audioEdge(a,edge,target,clock)};
    assert.equal(audioLength(short),1);
    assert.equal(short.path,a.path);
  }
  const both={...a,fadeIn:2400,fadeOut:3200};
  assert.deepEqual(audioFades(both),{fadeIn:1500,fadeOut:2000});
  const overrun=audioFades({...a,fadeIn:3000,fadeOut:4000});
  assert.ok(Math.abs(overrun.fadeIn-3500*3000/6500)<1e-6);
  assert.ok(Math.abs(overrun.fadeOut-3500*3500/6500)<1e-6);
  assert.deepEqual(audioEdge({...a,fadeIn:1700},'fadeOut',0,clock),{fadeOut:1800});
  assert.deepEqual(audioEdge({...a,fadeOut:500},'fadeIn',56,clock),{fadeIn:3000});
  assert.equal(audioEdge(a,'skip',Infinity,clock),null);
});

test('overlong fades match playback and either handle remains editable without moving its opposite',()=>{
  const tracks=lanes();
  const audio=tracks[0].audio=Object.freeze({...sample(),fadeIn:9000,fadeOut:7500});
  // The transport caps each fade at the 4500 ms clip length before fitting the pair.
  assert.deepEqual(audioFades(audio),{fadeIn:2250,fadeOut:2250});
  assert.deepEqual(audioFades({...audio,fadeIn:2250}),{fadeIn:1500,fadeOut:3000});
  for(const [edge,beat,expected] of [
    ['fadeIn',2,{fadeIn:500,fadeOut:2250}],
    ['fadeOut',6,{fadeIn:2250,fadeOut:1000}],
  ]){
    const patch=audioEdge(audio,edge,beat,clock);
    assert.deepEqual(patch,expected);
    assert.deepEqual(audioFadePatch(audio,edge,expected[edge]),expected);
    const [edit]=audioPlan(tracks,[{id:'a',to:'a',patch}]);
    assert.equal(edit.changed,true);
    assert.deepEqual(audioFades(edit.audio),expected);
  }
});

test('group edits clamp once, preserve spacing and support overlapping source/target rows',()=>{
  const tracks=lanes();
  const original=JSON.stringify(tracks);
  const next=audioMoves(tracks,['a','b'],-10,1);
  assert.deepEqual(next,[{id:'a',to:'b',patch:{startBeat:0}},{id:'b',to:'c',patch:{startBeat:2.5}}]);
  const plan=audioPlan(tracks,next);
  assert.ok(plan.every(p=>p.changed));
  assert.equal(audioPlan(tracks,next,true),null);
  assert.equal(audioMoves(tracks,['a','b'],0,-1),null);
  assert.equal(audioMoves(tracks,['a'],0,null),null);
  assert.equal(audioPlan(tracks,audioMoves(tracks,['a','b'],0,2)),null);
  assert.equal(audioPlan(tracks,audioMoves(tracks,['a'],2,1)),null);
  assert.equal(JSON.stringify(tracks),original);
});

test('reject stale, duplicate, locked, frozen and invalid targets without touching originals',()=>{
  const tracks=lanes();
  const edit={id:'a',to:'c',patch:{startBeat:2}};
  for(const duplicate of [[edit,edit],[edit,{...edit,id:'b'}]])assert.equal(audioPlan(tracks,duplicate),null);
  for(const patch of [{path:'elsewhere.wav'},{skip:-1},{fadeOut:8000},{startBeat:Infinity},{trim:5600}])
    assert.equal(audioPlan(tracks,[{...edit,patch}]),null);
  tracks[2].locked=true;
  assert.equal(audioPlan(tracks,[edit]),null);
  tracks[2].locked=false;
  tracks[0].freezeOf='d';
  assert.equal(audioPlan(tracks,[edit]),null);
  delete tracks[0].freezeOf;
  tracks[0].locked=true;
  assert.equal(audioPlan(tracks,[edit]),null);
  tracks[0].locked=false;
  assert.equal(audioPlan(tracks,[{...edit,id:'deleted'}]),null);
  assert.equal(audioPlan(tracks,[{...edit,to:'a',patch:{startBeat:1}}])[0].changed,false);
  assert.equal(audioPlan(tracks,[{...edit,to:'a'}],true)[0].target,null);
});

test('one singer undo covers an entire cross-lane move, independent duplicate, portable save and redo',async()=>{
  const out=new URL('../.tmp/studio-gesture-'+process.pid+'.mjs',import.meta.url);
  mkdirSync(new URL('./',out),{recursive:true});
  await build({entryPoints:[fileURLToPath(new URL('../src/stores/singer.ts',import.meta.url))],
    outfile:fileURLToPath(out),bundle:true,format:'esm',platform:'node',external:['pinia','vue'],logLevel:'silent'});
  const storage={getItem:()=>null,setItem(){},removeItem(){}};
  globalThis.localStorage=storage;
  globalThis.window={localStorage:storage,fuBridge:{}};
  try {
    const {useSingerStore}=await import(out.href);
    setActivePinia(createPinia());
    const s=useSingerStore();
    s.studio=createStudio('fixture','reference');
    const vacancy=s.addEmptyAudioTrack('audio');
    const b=s.addAudioTrack('test-b.wav','test-b.wav',5300);
    const a=s.addAudioTrack('test-a.wav','test-a.wav',5200);
    const lane=id=>s.tracks.find(tr=>tr.id===id);
    const revision=s.histRev;
    assert.deepEqual(s.editAudioParts([{id:a,to:b,patch:{startBeat:3}}]),[]);
    assert.equal(s.histRev,revision);
    const moves=[{id:a,to:b,patch:{startBeat:3,skip:125,fadeIn:100}},{id:b,to:vacancy,patch:{startBeat:4.5}}];
    assert.deepEqual(s.editAudioParts(moves),[b,vacancy]);
    assert.equal(s.histRev,revision+1);
    assert.equal(lane(a).emptyAudio,true);
    assert.equal(lane(a).audio,undefined);
    assert.equal(lane(b).audio.path,'test-a.wav');
    assert.equal(lane(vacancy).audio.path,'test-b.wav');
    s.undo();
    assert.equal(lane(a).audio.path,'test-a.wav');
    assert.equal(lane(b).audio.path,'test-b.wav');
    assert.equal(lane(vacancy).emptyAudio,true);
    s.redo();
    assert.equal(lane(a).emptyAudio,true);
    const [copy]=s.editAudioParts([{id:b,to:b,patch:{startBeat:6}}],true);
    assert.notEqual(copy,b);
    assert.notEqual(lane(b).audio,lane(copy).audio);
    assert.equal(lane(copy).audio.path,'test-a.wav');
    assert.equal(lane(copy).audio.skip,125);
    s.editAudioParts([{id:copy,to:copy,patch:{skip:200,trim:500,fadeOut:800}}]);
    assert.equal(lane(b).audio.skip,125);
    const {json}=s.projectSnapshot();
    assert.equal(json.version,2);
    const portable=JSON.stringify(json);
    assert.ok(!portable.includes('"path":'));
    const restored=parseProject(JSON.parse(portable));
    assert.equal(restored.ok,true);
    const audio=restored.project.tracks.find(tr=>tr.id===copy).audio;
    assert.deepEqual([audio.startBeat,audio.skip,audio.trim,audio.fadeIn,audio.fadeOut],[6,200,500,100,800]);
    assert.equal(restored.project.tracks.find(tr=>tr.id===a).emptyAudio,true);
    s.undo();s.undo();
    assert.equal(lane(copy),undefined);
    assert.equal(lane(b).audio.skip,125);
  } finally {
    unlinkSync(out);
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});
