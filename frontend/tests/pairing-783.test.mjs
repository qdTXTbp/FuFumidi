import test from 'node:test';
import assert from 'node:assert/strict';
import {saveAssociation,resolveAssociation,linkedClock,candidatesFor,editionNames,saveBatch,versionedChoices} from '../src/core/media-library/pairing.js';
const audio={id:'audio:1',fp:'a',path:'D:/音频/lead.wav',duration:18};
const song={baseSec:n=>n/500,secToTick:n=>n*500,totalSec:16};
const one={id:'m1',meta:{fp:'1'},song},two={id:'m2',meta:{fp:'2'},song};
test('audio paths produce proposals only and are never stored as MIDI metadata',()=>{
  const results=candidatesFor([audio],[one,two],{m1:['D:/音频/lead.mid','d:/音频/Lead.mid'],m2:['E:/lead.mid']});
  assert.deepEqual(results,[{audioId:audio.id,midiId:one.id,status:'candidate',ambiguous:false}]);
  assert.equal(resolveAssociation(results,audio,[one],'viz').status,'absent');
});
test('assigning a distinct practice track preserves the visual version and has no silent replacement',()=>{
  const first=saveAssociation([],audio,one,{offsetSec:.2});
  const second=saveAssociation(first,audio,two,{usage:['practice','rhythm'],anchors:[{audioSec:0,midiSec:1}]});
  assert.deepEqual(first[0].purposes,['viz','practice','rhythm']);
  assert.deepEqual(second[0].purposes,['viz']);
  assert.equal(resolveAssociation(second,audio,[one,two],'practice').midi.id,'m2');
  assert.equal(resolveAssociation(second,audio,[one],'practice').status,'missing');
  assert.equal(resolveAssociation(second,audio,[{...one,meta:{fp:'3'}}],'viz').status,'changed');
  assert.equal(resolveAssociation(second,{...audio,fp:'b'},[one],'viz').status,'changed');
  assert.equal(saveAssociation(second,audio,one,{usage:['viz']}).at(-1).version,2);
  assert.equal(JSON.stringify(second).includes('lead.wav'),false);
});
test('mapped playback has no false notes in blank lead-in or tail and clips releases',()=>{
  const {position,note}=linkedClock({offsetSec:.25},song,18);
  assert.equal(position(.2),null);
  assert.equal(position(16.4),null);
  assert.equal(position(1.25).tick,500);
  assert.deepEqual(note(500,10000),{start:1.25,end:16.25});
  assert.throws(()=>saveAssociation([],audio,one,{offsetSec:20}));
});

test('duplicate display names expose distinct local MIDI editions and replacement changes the candidate key',()=>{
  const songs=[{...one,name:'take'},{...two,name:'take'}],midis=new Map(songs.map(m=>[m.id,m]));
  const labels=editionNames(songs,{m1:['D:/local/take.mid'],m2:['D:/local/take.midi']});
  assert.notEqual(labels.get('m1'),labels.get('m2'));
  assert.ok(labels.get('m1').startsWith('take.mid'));
  assert.ok(labels.get('m2').startsWith('take.midi'));
  for(const value of labels.values())assert.ok(!value.includes('local'));
  const choices=()=>versionedChoices([{audioId:audio.id,midiId:one.id}],new Map([[audio.id,audio]]),midis);
  const selected=choices()[0];
  midis.set(one.id,{...one,meta:{fp:'updated'}});
  assert.notEqual(selected.id,choices()[0].id);
});
test('batch pairing is all-or-nothing with the same purpose and version semantics as individual edits',()=>{
  const other={...audio,id:'audio:second'},audios=new Map([[audio.id,audio],[other.id,other]]),midis=new Map([[one.id,one],[two.id,two]]);
  const initial=saveAssociation(saveAssociation([],audio,one),other,two);
  const pairs=[{audioId:audio.id,midiId:two.id,usage:['practice']},{audioId:other.id,midiId:two.id,offsetSec:.2}];
  const actual=saveBatch(initial,pairs,audios,midis);
  const expected=saveAssociation(saveAssociation(initial,audio,two,pairs[0]),other,two,pairs[1]);
  assert.deepEqual(actual,expected);
  assert.throws(()=>saveBatch(initial,[pairs[0],pairs[0]],audios,midis),/duplicate/);
  assert.throws(()=>saveBatch(initial,[pairs[0],{...pairs[1],midiId:'missing'}],audios,midis),/source/);
  assert.equal(initial[1].version,1);
  assert.equal(initial[0].purposes.length,3);
});
test('ten thousand local associations retain every candidate, including the one after 500',()=>{
  const rows=Array.from({length:10000},(_,n)=>({audioId:'audio:'+n,midiId:'m:'+n}));
  const sources=new Map(rows.map(r=>[r.audioId,{...audio,id:r.audioId}]));
  const midis=new Map(rows.map(r=>[r.midiId,{...one,id:r.midiId}]));
  const choices=versionedChoices(rows,sources,midis);
  const result=saveBatch([],choices,sources,midis);
  assert.equal(result.length,10000);
  assert.equal(result[500].midiId,'m:500');
  assert.equal(result[9999].audioId,'audio:9999');
});
