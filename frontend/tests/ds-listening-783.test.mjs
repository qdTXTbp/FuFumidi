import test from 'node:test';
import assert from 'node:assert/strict';
import { freshScores, trialExcerpt, makeTrial, trialScore, listeningReport } from '../src/core/dsListening.js';
const notes=[{id:'aaa',startBeat:12,durBeat:1,pitch:65,lyric:'la'},
  {id:'bbb',startBeat:15,durBeat:1,pitch:62,lyric:'la',vibrato:true}];
const voice={kind:'voice',notes};
const tempoMap=[{beat:10,bpm:60},{beat:14,bpm:120}];
const banks=[{name:'first',dir:'D:/private/first'},{name:'second',dir:'D:/private/second'}];
const request={notes,bpm:120,tempoMap,pitchCurve:[{beat:12,cents:0},{beat:16,cents:40}],
  params:{language:'zh',steps:32,speaker:'prev-bank'},outPath:'private.wav'};

test('exact vocal excerpt respects selected IDs, rests, tempo changes, and time and note limits',()=>{
  const part=trialExcerpt(voice,[],120,tempoMap);
  assert.equal(part.seconds,3);
  assert.equal(part.start,12);
  assert.equal(trialExcerpt(voice,['bbb'],120,tempoMap).seconds,.5);
  assert.ok(trialExcerpt(voice,['missing'],120,tempoMap).error);
  assert.ok(trialExcerpt({...voice,kind:'audio'},[],120,tempoMap).error);
  assert.ok(trialExcerpt({...voice,notes:notes.map(n=>({...n,lyric:'SP'}))},[],120,tempoMap).error);
  assert.ok(trialExcerpt({...voice,notes:[{...notes[0],durBeat:50}]},[],120,tempoMap).error);
  assert.ok(trialExcerpt({...voice,notes:Array(301).fill(notes[0])},[],120,tempoMap).error);
});
test('blind order swaps the bank alone, full steps and shifted controls agree, no mutation or outPath',()=>{
  const before=JSON.stringify(request);
  const part=trialExcerpt(voice,[],120,tempoMap);
  for(const choice of [0,1]){
    const [a,b]=makeTrial(request,part,banks,true,choice);
    assert.equal(a.name,choice?'second':'first');
    assert.notEqual(a.request.voicebank,b.request.voicebank);
    assert.deepEqual({...a.request,voicebank:b.request.voicebank},b.request);
    assert.equal(a.request.params.steps,32);
    assert.equal(a.request.params.speaker,'');
    assert.ok(!('outPath' in a.request));
    assert.ok(a.request.notes[0].startBeat>0);
    assert.equal(a.request.tempoMap[0].beat,a.request.notes[0].startBeat+2);
    assert.equal(a.request.pitchCurve[0].beat,a.request.notes[0].startBeat);
  }
  assert.equal(before,JSON.stringify(request));
});
test('explicit permission and different installed banks required',()=>{
  const part=trialExcerpt(voice,[],120,tempoMap);
  assert.throws(()=>makeTrial(request,part,banks,false,0));
  assert.throws(()=>makeTrial(request,part,[banks[0],{dir:'d:/PRIVATE/first/'}],true,1));
  assert.throws(()=>makeTrial(request,part,[banks[0],null],true,1));
});
test('blank scores stay unmeasured, partial listening and invalid numbers never produce a report',()=>{
  assert.equal(trialScore(freshScores()),null);
  for (const row of [{missing:1.25},{misread:-1},{cents:Infinity},{cracks:NaN},{stability:6}]) assert.equal(trialScore(row),null);
  const takes=banks.map((b,i)=>({...b,heard:false,values:{...freshScores(),missing:'0'},elapsed:600+i,bytes:[1,2],candidate:i+1}));
  const meta={authorized:true,coverage:['sustain','path'],seconds:3,notes};
  assert.equal(listeningReport(meta,takes),null);
  takes.forEach(v=>{v.heard=true;});
  assert.equal(listeningReport({...meta,authorized:false},takes),null);
  assert.equal(listeningReport({...meta,coverage:[]},takes),null);
  const report=listeningReport(meta,takes);
  assert.deepEqual(report.coverage,['sustain']);
  assert.equal(report.takes[0].manual.missing,0);
  assert.equal(report.takes[0].manual.stability,null);
  assert.equal(report.takes[1].renderElapsedMs,601);
  assert.doesNotMatch(JSON.stringify(report),/private|bytes|lyric|aaa|bbb|path/);
});
