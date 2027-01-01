import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {Synth,indexSf2Presets,resolveSf2Bank} from '../src/core/synth.js';
import {initialSource,resolvePreset} from '../src/core/soundfont-source.js';
import {pianoMonitor} from '../src/core/viz/piano-audio.js';
import {pianoInput,keyCentre,pianoLayout} from '../src/core/viz/piano.js';

const gen=fs.readFileSync(new URL('../../renderer/vendor/soundfonts/GeneralUser.sf2',import.meta.url));
test('read RIFF preset headers from the shipped bank and select a real nonzero bank',()=>{
  const presets=indexSf2Presets(gen);
  assert.ok(presets.size>=128);
  const key=[...presets].find(k=>k>128 && k<128*128 && k%128);
  assert.ok(key && presets.names.get(key));
  const picked=resolvePreset(presets,key);
  assert.equal(picked.bank,Math.floor(key/128));
  assert.equal(picked.program,key%128);
  assert.equal(picked.alternative,false);
  assert.deepEqual(resolveSf2Bank(new Set([3*128+42]),0,0),{bank:3,prog:42});
  assert.equal(indexSf2Presets(gen.subarray(0,128)).size,0);
});

function instance(){
  const s=Object.create(Synth.prototype);
  const trace=[];
  const sf=new Proxy({}, {get:(_,op)=>(...args)=>{trace.push([op,...args]);}});
  Object.assign(s,{_manual:new Map(),sf2:sf,_sf2Id:5,ctx:{currentTime:0,state:'running'},
    soundfont:{...initialSource(),status:'ready',requested:'A',source:'A',ready:true,backend:'worklet',
      preset:resolvePreset(new Set([384+11]))},sf2Ready:true,_knownCh:new Set(),_sf2Presets:new Set([395])});
  return {s,trace};
}

test('100 reattacks never stop a newer voice or touch a playback channel',()=>{
  const {s,trace}=instance();
  const monitor=pianoMonitor(()=>({synth:s}),()=>({manualVelocity:87,manualVolume:63}));
  let old;
  for(let i=0;i<100;i++){
    const {handle}=monitor.attack(61);
    old?.stop();
    assert.equal(s._manual.size,1);
    old=handle;
  }
  monitor.close();monitor.close();
  assert.equal(s._manual.size,0);
  assert.equal(trace.filter(t=>t[0]==='midiNoteOn').length,100);
  assert.equal(trace.filter(t=>t[0]==='midiNoteOff').length,100);
  assert.ok(trace.every(t=>t[1]===16));
  assert.deepEqual(trace.find(t=>t[0]==='midiProgramSelect'),['midiProgramSelect',16,5,3,11]);
});

test('failure preserves applied source and stale promises cannot change it or add late notes',async()=>{
  const {s,trace}=instance();
  let release;
  const delayed=new Promise(r=>{release=r;});
  s._readSf2Buffer=async source=>source==='B'?delayed:null;
  const monitor=pianoMonitor(()=>({synth:s}),()=>({}));
  const old=s.setSoundfont('B');
  await Promise.resolve();
  await Promise.resolve();
  const handle=monitor.attack(72).handle;
  handle.stop();
  const latest=s.setSoundfont('missing');
  release(gen);
  assert.ok((await old).superseded);
  assert.equal((await latest).ok,false);
  assert.equal(s.soundfont.source,'A');
  assert.equal(s.soundfont.status,'error');
  assert.ok(s.sf2Ready);
  assert.equal(trace.filter(t=>t[0]==='midiNoteOn').length,0);
  assert.ok(s.audition(60,90));
  s.releaseManual();
  assert.equal(s._manual.size,0);
});

test('decoding a newer bank discards an obsolete id and releases the old bank',async()=>{
  const {s}=instance();
  const releases=[];
  let id=4, start, complete;
  const started=new Promise(r=>start=r);
  const gate=new Promise(r=>complete=r);
  s._readSf2Buffer=async()=>gen;
  s.sf2={async loadSFont(){if(id===4){start();await gate;}return ++id+1;},
    async unloadSFontAsync(value){releases.push(value);}};
  const b=s.setSoundfont('B');
  await started;
  const c=s.setSoundfont('C');
  complete();
  assert.ok((await b).superseded);
  assert.ok((await c).ok);
  assert.equal(s._sf2Id,7);
  assert.equal(s.soundfont.source,'C');
  assert.deepEqual(releases,[6,5]);
});

test('two captured fingers are released independently even on cancellation',()=>{
  const board=pianoLayout(1920,1080,875,0,52,{persp:.4});
  const events=[];
  const keyboard=pianoInput(()=>board,m=>{events.push(m);return {handle:m,velocity:90};},h=>events.push(-h));
  const target={getBoundingClientRect:()=>({width:1920,height:1080,left:0,top:0})};
  function press(id,pitch){
    keyboard.down({currentTarget:target,pointerId:id,button:0,buttons:1,clientX:keyCentre(pitch,board),
      clientY:1060,isPrimary:id===1,preventDefault(){}});
  }
  press(1,60);press(2,64);
  keyboard.stop({pointerId:1});keyboard.stop({pointerId:1});
  keyboard.reset();
  assert.deepEqual(events,[60,64,-60,-64]);
});
