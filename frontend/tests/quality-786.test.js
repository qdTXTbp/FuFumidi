import {test} from 'node:test';
import assert from 'node:assert/strict';
import {metrics,reconcile,reviewScores} from '../src/core/creation/review.js';
const part=(id,ch,program,midi)=>({id,ch,program,ccs:[],events:[],notes:[
  {id:id+'a',start:10,end:230,midi,vel:88},{id:id+'b',start:105,end:390,midi,vel:82},
]});
const doc={tpb:500,tempos:[{tick:0,us:500000}],tracks:[part('p',0,0,60),part('g',1,24,66)]};
const region={start:0,end:500,from:0,to:.5};
test('swapped programs and independent pedals detected despite perfect onset agreement',()=>{
  const a=structuredClone(doc),b=structuredClone(doc);
  for(const [i,t] of a.tracks.entries()){
    t.ccs=[{tick:10+i*180,cc:64,cv:64},{tick:290+i*180,cc:64,cv:0}];
    b.tracks[1-i].ccs=t.ccs;
    b.tracks[i].program=24-t.program;
  }
  const r=metrics(a,b);
  assert.equal(r.f1,1);assert.equal(r.channel.f1,1);assert.equal(r.instrument.f1,0);
  assert.equal(r.pedal.f1,0);assert.equal(r.instrument.groups[24].expected,2);
});
test('candidate matching follows notes through track renumbering and recomputes merge agreement',()=>{
  const b=structuredClone(doc);
  b.tracks.reverse();
  b.tracks.forEach((t,i)=>{t.id=doc.tracks[i].id;t.ch=i;});
  b.tracks[1].notes.pop();
  const align={region,trackId:'p'};
  const merge=reconcile(doc,b,{...align,policy:'replace'});
  assert.equal(merge.candidateId,'g');assert.equal(merge.removed,1);
  const a=reviewScores(doc,b,merge.doc,align,'g'),v=reviewScores(doc,b,doc,align,'p');
  assert.equal(a.agreement.f1,2/3);assert.equal(a.mergedAgreement.f1,2/3);
  assert.equal(v.agreement.f1,0);assert.equal(v.mergedAgreement.f1,1);
});
