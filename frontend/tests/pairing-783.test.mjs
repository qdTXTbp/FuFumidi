import test from 'node:test';
import assert from 'node:assert/strict';
import {saveAssociation,resolveAssociation,linkedClock,candidatesFor} from '../src/core/media-library/pairing.js';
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
