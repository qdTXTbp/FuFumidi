import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {encodeMidi} from '../src/core/midi.js';
import {reviewAudio} from '../src/core/creation/listening.js';
import {auxiliary,inspectionWindows} from '../src/core/creation/inspection.js';
import {reconcile,voiceDifference,adoptVoice,reviewScores} from '../src/core/creation/review.js';
import {fromMidi,rangeOf,toMidi} from '../src/core/creation/document.js';
const {reviewClip}=createRequire(import.meta.url)('../../main/review-clip.js');
const bytes=encodeMidi([{ch:0,program:0,notes:[{midi:62,start:2000,end:2100,vel:90}]},
  {ch:1,program:24,notes:[{midi:61,start:2100,end:3400,vel:83}]}],{division:500});
const audio={duration:7,sampleRate:44100,length:7*44100,numberOfChannels:1,getChannelData:()=>new Float32Array(7*44100)};
test('only installed and distinct auxiliary is selected, smart vs full vs manual',()=>{
  const doc=fromMidi(bytes);
  assert.equal(auxiliary({model:'muscriptor'},{muscriptor_small:true}),null);
  assert.equal(auxiliary({model:'basic',review_model:'muscriptor_medium'},{muscriptor_medium:true}).size,'medium');
  assert.equal(inspectionWindows(doc,audio,'manual').length,0);
  assert.ok(inspectionWindows(doc,audio,'smart').length);
  const w=inspectionWindows(doc,{duration:110},'full');
  assert.deepEqual(w.map(x=>[x.region.from,x.region.to]),[[0,45],[45,90],[90,110]]);
});
test('review clip keeps original rate, context, model size and requested instruments',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'review786-'));
  t.after(()=>fs.rmdir(root));
  const doc=fromMidi(bytes);
  const r=await reviewAudio(audio,doc,{region:{from:1,to:3,start:1000,end:3000},trackId:'t0',
    model:'muscriptor',modelSize:'large',instruments:'acoustic_piano',context:1,
    bridge:{reviewClip:async payload=>{
      assert.equal(payload.wav.length,44100*4*3+44);
      assert.equal(payload.sampleRate,44100);
      return reviewClip(payload,root,async cfg=>{
        assert.equal(cfg.model_size,'large');assert.equal(cfg.muscriptor_instruments,'acoustic_piano');
        await fs.writeFile(cfg.out,bytes);
        return {ok:true,out:cfg.out};
      });
    }}});
  assert.equal(r.align.offset,0);assert.equal(r.report.agreement.f1,1);
  assert.deepEqual(await fs.readdir(root),[]);
});
test('locked notes, crossing notes and unselected guitar remain unchanged',()=>{
  const doc=fromMidi(bytes);
  doc.tracks[0].notes[0].locked=true;
  const take=fromMidi(bytes);
  for(const tr of take.tracks)tr.notes[0].vel=5;
  const change=reconcile(doc,take,{region:rangeOf(doc),instruments:'acoustic_piano',policy:'replace'});
  assert.deepEqual(change.doc,doc);
  const partial={start:2200,end:3000,from:2.2,to:3};
  take.tracks[1].notes[0].start=2250;
  take.tracks[1].notes[0].end=3900;
  assert.deepEqual(reconcile(doc,take,{region:partial,trackId:'t1',policy:'replace'}).doc,doc);
});

test('agreement on pitches cannot conceal guitar vs piano, or force an automatic timbre edit',()=>{
  const fixture=(program,model)=>fromMidi(encodeMidi([{ch:0,program,notes:
    [48,60,72,72].map((midi,i)=>({midi,start:i*500,end:i*500+305,vel:88}))}],{division:500}),{model});
  const a=fixture(24,'muscriptor'),b=fixture(0,'dettato');
  const t=a.tracks.find(t=>t.notes.length),c=b.tracks.find(t=>t.notes.length);
  const align={trackId:t.id,region:rangeOf(a),offset:0};
  const {agreement}=reviewScores(a,b,a,align,c.id);
  assert.equal(agreement.f1,1);
  assert.equal(agreement.instrument.f1,0);
  const check=()=>voiceDifference(a,b,align,c.id,agreement);
  assert.equal(check().editable,true);
  const corrected=adoptVoice(a,b,align,c.id);
  const out=fromMidi(toMidi(corrected)).tracks.find(t=>t.notes.length);
  assert.equal(t.program,24);
  assert.equal(out.program,0);
  assert.deepEqual(out.notes.map(n=>[n.start,n.end,n.midi,n.vel]),t.notes.map(n=>[n.start,n.end,n.midi,n.vel]));
  assert.ok(inspectionWindows(a,audio).some(x=>x.reason==='timbre'));
  b.source.model='piano_pt';assert.equal(check(),null);
  b.source.model='miros';t.notes[0].locked=true;
  assert.equal(check().editable,false);
  assert.throws(()=>adoptVoice(a,b,align,c.id));
  t.notes[0].locked=false;
  a.tracks.push({...t,id:'unison'});assert.equal(check().editable,false);
  a.tracks.pop();
  t.events.push({type:'program',tick:200,program:41,ch:t.ch});
  assert.equal(check(),null);
});
