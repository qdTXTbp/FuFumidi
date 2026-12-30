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

test('late media duration bounds an existing link and stale or studio clocks stay blank',async()=>{
  const current={...audio,duration:0};
  const song={totalSec:6,baseSec:n=>n/4,secToTick:s=>s*4};
  const ref={...one,song};
  let reads=0;
  const ctx=fixture({current,songs:[ref],links:saveAssociation([],current,ref),cache:async()=>{reads++;return null;}});
  const scope=effectScope();
  try{
    const view=scope.run(()=>ctx.useLinked());
    await new Promise(setImmediate);
    ctx.media.currentTime=5;
    assert.equal(view.position().sec,5);
    ctx.library.current.duration=4.25;
    await nextTick();
    assert.equal(view.position(),null);
    assert.equal(view.clock.value.map.audioEnd,4.25);
    assert.equal(reads,1);
    Object.assign(ctx.media,{currentTime:3,src:'new',currentSrc:'old'});
    assert.equal(view.position(),null);
    ctx.media.currentSrc='new';ctx.app.studioPlaying=true;
    assert.equal(view.position(),null);
    ctx.app.studioPlaying=false;
    assert.equal(view.position().tick,12);
  }finally{scope.stop();}
});

test('three-hour linked transport follows media seconds across tempo changes, holds and backward seeks',async t=>{
  // Only a silent end marker sets the extent. The expected times below
  // are calculated directly from known tick rates, independently of the map.
  const events=[0,3456000,5184000].map((tick,i)=>({type:'tempo',tick,us:[500000,1000000,250000][i]}));
  const song=buildSong({ticksPerBeat:480,format:1,tracks:[{events,notes:[{start:12096000,end:12096000,vel:0}]}]});
  const current={...audio,duration:10810},ref={...one,song};
  const marks=[.5,3603,7201,10806],rates=[960,480,1920];
  const anchors=marks.map((audioSec,i)=>({audioSec,midiSec:i*3600}));
  const links=saveAssociation([],current,ref,{anchors,offsetSec:.125});
  const ctx=fixture({current,songs:[ref],links});
  const scope=effectScope();
  try{
    const view=scope.run(()=>ctx.useLinked('practice'));
    await new Promise(setImmediate);
    let maxSec=0,count=0;
    function sample(sec,rate,paused){
      const i=Math.min(2,Math.floor(sec/3600)), local=sec-3600*i;
      const mediaSec=.125+marks[i]+local*(marks[i+1]-marks[i])/3600;
      const tick=events[i].tick+local*rates[i];
      Object.assign(ctx.media,{currentTime:mediaSec,playbackRate:rate,paused});
      ctx.app.curSec=1;ctx.app.tempo=rate;
      const pos=view.position(),back=view.clock.value.map.midiToAudio(sec);
      assert.ok(pos && back!=null);
      maxSec=Math.max(maxSec,Math.abs(pos.sec-sec),Math.abs(pos.tick-tick)/rates[i],Math.abs(back-mediaSec));
      count++;
    }
    for(let n=0;n<=21600;n++)sample(n/2,[.5,1,1.5,2][n%4],false);
    for(const sec of [10799.75,3600,3600,0,7200.25,7199.75,0,10800])sample(sec,1.75,true);
    t.diagnostic('Linked clock samples='+count+', maximum projection error (ms)='+maxSec*1000);
    assert.ok(maxSec<1e-8);
    ctx.media.currentTime=.624;assert.equal(view.position(),null);
    ctx.media.currentTime=10807;assert.equal(view.position(),null);
  }finally{scope.stop();}
});
