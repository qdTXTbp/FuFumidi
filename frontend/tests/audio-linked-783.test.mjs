import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import {computed,shallowRef,watch,reactive,nextTick,effectScope} from 'vue';
import {buildSong,parseMidi} from '../src/core/midi.js';
import * as pairing from '../src/core/media-library/pairing.js';
const {saveAssociation,saveBatch,resolveAssociation,versionedChoices}=pairing;
const engine=readFileSync(new URL('../src/core/media-library/linked.js',import.meta.url),'utf8')
  .replace(/^import .*;$/gm,'').replace(/^export /gm,'');
const appFile=readFileSync(new URL('../src/stores/app.ts',import.meta.url),'utf8');
const fp=appFile.slice(appFile.indexOf('function fingerprintMatches('),appFile.indexOf('function fpOf('));
const fingerprints=stripTypeScriptTypes(fp);
const {contentFp}=vm.runInNewContext(fingerprints+'\n({contentFp})');
// One silent MIDI controller event with a non-zero duration. No song required.
const smf=value=>Uint8Array.from([77,84,104,100,0,0,0,6,0,0,0,1,1,224,
  77,84,114,107,0,0,0,9,0,176,7,value,131,96,255,47,0]);
const initial=smf(10);
const audio={id:'audio:a',duration:7,fp:'a'};
const one={kind:'midi',name:'test',id:'m1',meta:{dur:4,fp:contentFp('test',initial),path:'disk.mid'}};
const two={kind:'midi',name:'test',id:'m2',meta:{dur:5,fp:contentFp('test',smf(11))}};
const three={kind:'midi',name:'test',id:'m3',meta:{dur:6,fp:contentFp('test',smf(12))}};

function fixture({cache=async()=>null,disk=async()=>null,links=[],songs=[one],current=audio}={}){
  const calls=[];
  const app=reactive({currentId:current.id,isAudio:true,midiSongs:songs});
  const library=reactive({current,links});
  const media={currentTime:0};
  const api=vm.runInNewContext(fingerprints+'\n'+engine+
    '\n({readMidiReference,useLinked,bytes:typeof readLinkedBytes==="function"?readLinkedBytes:null})',{
      ...pairing,buildSong,parseMidi,computed,shallowRef,watch,Uint8Array,ArrayBuffer,
      useListening:()=>library,useAppStore:()=>app,libraryAudioElement:()=>media,
      cachedSongBytes:cache,window:{fuBridge:{readBinary(...args){calls.push(args);return disk(...args);}}},
    });
  return {...api,app,library,calls,media};
}
test('all linked modes reject a replaced MIDI, even an equally long valid file at the same path',async()=>{
  for(const where of ['cache','disk']){
    const ctx=fixture({[where]:async()=>smf(11)});
    await assert.rejects(ctx.readMidiReference(one),/linkChanged/);
    if(where==='cache')assert.equal(ctx.calls.length,0);
  }
});
test('an original re-import may be renamed; disk and cache byte views keep the exact selected slice',async()=>{
  const block=Uint8Array.from([12,34,...initial,11]);
  for(const where of ['cache','disk']){
    const ctx=fixture({[where]:async()=>block.subarray(2,-1)});
    assert.deepEqual(await ctx.bytes({...one,name:'renamed'}),initial);
    assert.ok(await ctx.readMidiReference(one));
    if(where==='disk')assert.ok(ctx.calls.every(([,max])=>max===64*1024*1024));
  }
});
test('MIDI bytes that finish after a changed version must not create a clock',async()=>{
  const row=structuredClone(one);
  const ctx=fixture({cache:async()=>{row.meta.fp=two.meta.fp;return initial;}});
  await assert.rejects(ctx.readMidiReference(row),/linkChanged/);
});
test('a stale candidate cannot reassign links when a file changed just before batch confirmation',()=>{
  const audios=new Map([[audio.id,audio]]),midis=new Map([[one.id,one],[two.id,two]]);
  const old=saveAssociation([],audio,one);
  const candidates=versionedChoices([{audioId:audio.id,midiId:two.id}],audios,midis);
  midis.set(two.id,{...two,meta:three.meta});
  assert.throws(()=>saveBatch(old,candidates,audios,midis),/linkChanged/);
  assert.equal(old.length,1);assert.equal(old[0].purposes.length,3);
});
test('invalid or incomplete maps are recoverable failures before launching rhythm or video',()=>{
  const saved=saveAssociation([],audio,one)[0];
  for(const patch of [{offsetSec:22},{anchors:[{audioSec:2,midiSec:1},{audioSec:1,midiSec:3}]},
     {anchors:null},{audioDuration:4},{midiDuration:undefined}]){
    const result=resolveAssociation([{...saved,...patch}],audio,[one],'rhythm');
    assert.notEqual(result.status,'confirmed',JSON.stringify(patch));
  }
});
test('each purpose uses only its assigned timeline and current audio time, including after unlink',async()=>{
  let links=saveAssociation([],audio,one,{offsetSec:.1});
  links=saveAssociation(links,audio,two,{offsetSec:.4,usage:['practice']});
  links=saveAssociation(links,audio,three,{offsetSec:.6,usage:['rhythm']});
  const model={totalSec:6,baseSec:q=>q/4,secToTick:s=>s*4};
  const ctx=fixture({links,songs:structuredClone([one,two,three]).map(m=>({...m,song:model}))});
  const scope=effectScope();
  try{
    const views=scope.run(()=>['viz','practice','rhythm'].map(name=>ctx.useLinked(name)));
    await new Promise(resolve=>setImmediate(resolve));
    ctx.media.currentTime=1;
    assert.deepEqual(views.map(v=>v.position().sec),[.9,.6,.4]);
    ctx.media.currentTime=.5;
    assert.equal(views[2].position(),null);
    ctx.app.currentId='switched';assert(views.every(v=>v.position()===null));
    ctx.app.currentId=audio.id;
    ctx.library.links=links.filter(p=>p.midiId!==two.id);
    await nextTick();
    assert.equal(views[1].position(),null);assert.equal(views[1].clock.value,null);
    assert.equal(views[0].position().sec,.4);
    ctx.app.midiSongs[0].meta.fp='changed';await nextTick();
    assert.equal(views[0].position(),null);assert.equal(views[0].problem.value,'changed');
    ctx.media.currentTime=2.5;assert.equal(views[2].position().sec,1.9);
  }finally{scope.stop();}
});

test('re-importing the same MIDI can explicitly restore its orphaned anchors without stealing other uses',()=>{
  const original=saveAssociation([],audio,one,{offsetSec:.15,anchors:[{audioSec:1.5,midiSec:1}],source:'transcription',taskId:'T'});
  const links=saveAssociation(original,audio,two,{usage:['practice']});
  const replacement={...one,id:'renamed',meta:{...one.meta,fp:contentFp('renamed',initial)}};
  const catalogue=new Map([[two.id,two],[replacement.id,replacement]]);
  const old=pairing.recoverablePair(links,audio,replacement,catalogue);
  assert.equal(old,links[0]);
  assert.equal(resolveAssociation(links,audio,[replacement,two],'viz').status,'missing');
  const next=pairing.restoreAssociation(links,old,audio,replacement,catalogue);
  assert.equal(old.midiId,one.id);
  assert.deepEqual(next[0],{...old,midiId:'renamed',version:old.version+1,midiVersion:replacement.meta.fp});
  assert.equal(next[1],links[1]);
  assert.equal(resolveAssociation(next,audio,[replacement,two],'viz').midi,replacement);
  assert.equal(resolveAssociation(next,audio,[replacement,two],'rhythm').midi,replacement);
  assert.equal(resolveAssociation(next,audio,[replacement,two],'practice').midi,two);
  assert.equal(pairing.recoverablePair(next,audio,replacement,catalogue),null);
});
test('recovery refuses ambiguous, stale, unknown, changed or still-present originals',()=>{
  const links=saveAssociation([],audio,one);
  const replacement={...one,id:'copy'};
  const catalogue=new Map([[replacement.id,replacement]]);
  const cases=[
    [links,{...audio,fp:'replacement'},replacement,catalogue],
    [links,audio,three,new Map([[three.id,three]])],
    [[...links,{...links[0],midiId:'m4'}],audio,replacement,catalogue],
    [links,audio,replacement,new Map([...catalogue,[one.id,one]])],
    [links,{...audio,duration:100},replacement,catalogue],
    [links,audio,replacement,new Map()],
    [[{...links[0],midiVersion:'legacy-id'}],audio,{...replacement,meta:{fp:'legacy-id'}},catalogue],
  ];
  for(const args of cases){
    const [list,row,song,map]=args;
    assert.equal(pairing.recoverablePair(list,row,song,map),null);
    assert.throws(()=>pairing.restoreAssociation(list,links[0],row,song,map),/linkChanged/);
  }
  assert.throws(()=>pairing.restoreAssociation(links,{...links[0]},audio,replacement,catalogue),/linkChanged/);
  const known=saveAssociation([],{...audio,duration:0},one,{audioDuration:7});
  assert.equal(known[0].audioDuration,7);
});
