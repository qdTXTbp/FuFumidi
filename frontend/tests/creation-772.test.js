import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeMidi,parseMidi} from '../src/core/midi.js';
import {asSong,automaticBeats,checkDoc,clock,fromMidi,lastTick,measures,moveBeat,quantize,rangeOf,setTempo,toMidi} from '../src/core/creation/document.js';
import {groupStems,selectRegion} from '../src/core/creation/selection.js';
import {addNote,diffDocs,editNote,metrics,noteIssues,reconcile,restorePhrase} from '../src/core/creation/review.js';

const tpb=480,bar=tpb*4,s=bar*8;
const note=(start,midi=60,d=230,ch=2)=>({midi,start,end:start+d,ch,vel:85});
function fixture(){
  return encodeMidi([
    {name:'Meta',events:[{tick:0,type:'key',sf:-2,mi:0}],notes:[],ccs:[]},
    {name:'Solo',ch:2,program:8,notes:[note(0),note(480),note(960),note(1440),
      note(s-320,62,150),note(s-190,66,475),note(s+35),note(s+480),note(s+2*bar),note(s+4*bar-120),note(s+5*bar)],
      events:[{type:'program',tick:0,program:8,ch:2},{type:'program',tick:3000,program:33,ch:2},
        {type:'bend',tick:5000,val:7150,ch:2},{type:'chaintouch',tick:5100,val:45,ch:2},
        {type:'polytouch',tick:s-32,note:66,val:10,ch:2}],
      ccs:[{tick:1500,cc:11,cv:87,ch:2},{tick:s-250,cc:64,cv:127,ch:2},{tick:s+800,cc:64,cv:0,ch:2}]},
    {name:'Click?',ch:9,notes:[note(s+bar,35,50,9),note(21*bar,38,50,9)],events:[],ccs:[]}
  ],{division:tpb,sigMap:[{tick:0,num:4,den:4},{tick:s+5*bar,num:3,den:4}],
    tempoMap:[{tick:0,us:500000},{tick:s-960,us:600000},{tick:s+2*bar,us:750000}]});
}
const make=()=>fromMidi(fixture(),{name:'Test'});
test('bars 9–12 restore pedals, instrument, bend, channel and poly pressure even in a stem',()=>{
  const doc=make(),r=rangeOf(doc,9,12);
  assert.deepEqual([r.start,r.end],[s,s+4*bar]);
  const cut=selectRegion(doc,r,{solo:['t1'],keepLength:true});
  assert.equal(cut.originSeconds,16.2);
  assert.equal(lastTick(cut),bar*4);
  assert.deepEqual(cut.tempos,[{tick:0,us:600000},{tick:2*bar,us:750000}]);
  const song=asSong(cut);
  assert.equal(song.chanStateAt(2,0).program,33);
  assert.deepEqual(cut.tracks[1].notes.slice(0,2).map(n=>[n.midi,n.start,n.end]),[[62,0,1],[66,0,285]]);
  assert.equal(cut.tracks[2].notes.length,0);
  const reread=fromMidi(toMidi(cut));
  assert.equal(reread.tracks[1].program,33);
  assert.deepEqual(reread.tracks[1].ccs.map(c=>[c.tick,c.cc,c.cv]),[[0,11,87],[0,64,127],[800,64,0]]);
  for(const type of ['chaintouch','polytouch','bend'])assert.ok(reread.tracks[1].events.some(e=>e.type===type&&e.tick===0));
  assert.equal(groupStems(doc)[1].name,'02-Click_');
  assert.equal(asSong(selectRegion(doc,r,{solo:['t2']})).playbackTailStart,4*bar);
  assert.equal(measures(doc).at(13).num,3);
  const one=parseMidi(toMidi(cut,{format:0}));
  assert.equal(one.format,0);
  assert.equal(one.tracks.length,1);
  assert.deepEqual(one.tracks[0].notes.map(n=>n.ch),cut.tracks[1].notes.map(n=>n.ch));
});
test('performance time survives a beat drag and a new tempo map, pickup and PPQ are independent',()=>{
  const doc={...make(),pickup:240};
  assert.equal(rangeOf(doc,1,1).end,240);
  assert.equal(rangeOf(doc,2,2).start,240);
  assert.equal(automaticBeats(doc,rangeOf(doc,1,4)).bpm,120);
  for(const revised of [moveBeat(doc,480,.51),setTempo(doc,0,98)]){
    const after=clock(revised);
    for(const tr of revised.tracks)for(const n of tr.notes){
      assert.ok(Math.abs(after.sec(n.start)-n.at)<.001);
      assert.ok(Math.abs(after.sec(n.end)-n.off)<.001);
      assert.equal(after.tick(after.sec(n.start)),n.start);
    }
  }
  assert.equal(clock(moveBeat(doc,480,.51)).sec(480),.51);
  assert.equal(setTempo(doc,0,60,false).tracks[1].notes[1].start,480);
  assert.throws(()=>moveBeat(doc,480,200),/tempoRange/);
  assert.throws(()=>setTempo({...doc,smpte:{fps:25,ticksPerFrame:40}},0,80),/smpte/);
  assert.equal(clock({...doc,smpte:{fps:25,ticksPerFrame:40}}).tick(.5),500);
});
test('missing evidence stays unknown and manual edits lock notes across quantization, regional restore and reruns',()=>{
  const doc=fromMidi(fixture(),{name:'Example',engine:'local',model:'2',evidence:'model output',
    observations:[{track:1,tick:s+35,midi:60,ch:2,score:.31}]});
  const issues=noteIssues(doc),low=issues.filter(i=>i.reasons.includes('low'));
  assert.equal(low.length,1);
  assert.equal(low[0].bar,9);
  assert.equal(issues[0].confidence,null);
  const id=low[0].id,region=rangeOf(doc,9,12);
  const manual=editNote(doc,id,{midi:71,vel:89,start:s+98});
  const grid=quantize(manual,{region});
  assert.equal(grid.tracks[1].notes.find(n=>n.id===id).start,s+98);
  const retry=reconcile(grid,doc,{region,policy:'replace'});
  const saved=restorePhrase(retry.doc,doc,region);
  assert.equal(saved.tracks[1].notes.length,doc.tracks[1].notes.length);
  assert.equal(saved.tracks[1].notes.find(n=>n.id===id).midi,71);
  assert.deepEqual(diffDocs(doc,saved).map(c=>c.fields),[['midi','start','vel','locked']]);
  const restored=restorePhrase(editNote(saved,id,{locked:false}),doc,region);
  assert.deepEqual(diffDocs(doc,restored),[]);
  assert.equal(doc.tracks[1].notes.find(n=>n.id===id).start,s+35);
  assert.equal(quantize(doc,{region}).tracks[1].notes.find(n=>n.id===id).start,s);
  assert.throws(()=>editNote(manual,id,{remove:true}),/locked/);
  assert.throws(()=>checkDoc({...doc,tracks:[doc.tracks[0],doc.tracks[0]]}));
});
test('local reruns match real time across PPQs, isolate changes and count duplicates once',()=>{
  const doc=make(),region=rangeOf(doc,9,12),cut=selectRegion(doc,region);
  const changed=addNote(cut,'t1',{start:tpb,midi:75,vel:97,end:800});
  const twice={...changed,tpb:960,tempos:changed.tempos.map(e=>({...e,tick:2*e.tick})),tracks:changed.tracks.map(t=>({
    ...t,notes:t.notes.map(n=>({...n,start:n.start*2,end:n.end*2}))}))};
  const merged=reconcile(doc,twice,{region,policy:'add',offset:region.from,trackId:'t1'}).doc;
  checkDoc(merged);
  assert.equal(diffDocs(doc,merged).length,1);
  assert.equal(diffDocs(doc,merged)[0].tick,s+tpb);
  assert.equal(metrics(doc,merged).extra,1);
  assert.equal(metrics(doc,doc).f1,1);
  assert.equal(metrics(doc,merged).missed,0);
  assert.equal(metrics(doc,merged).releaseMs,0);
  assert.deepEqual(reconcile(doc,twice,{region,offset:region.from,policy:'review'}).doc,doc);
  assert.deepEqual(diffDocs(doc,restorePhrase(merged,doc,region)),[]);
  const duplicate=addNote(doc,'t1',{start:0,midi:60,vel:95,end:400});
  assert.equal(metrics(doc,duplicate).extra,1);
  assert.equal(metrics(doc,duplicate).matched,noteIssues(doc).length);
});

import {backup,emptyProject,freeze,makeAsset,moveHistory,readAsset,readVersion,restorePack,sha256,validateProject} from '../src/core/creation/repository.js';
test('portable recipes keep settings and in-project media, never local paths or jobs',async()=>{
  const input=await makeAsset({name:'clip.wav',kind:'audio',path:'D:/private/audio.wav',size:16,embedded:false});
  const {project,blocks}=await freeze(emptyProject('Clip'),make(),'take',{entries:[input]});
  const legacy={name:'workbench',correct:'strict',arrange:'electric',model:'basic_pitch',asset:input.asset.id,budget:64};
  for(const r of [legacy,{...legacy,budget:999,asset:'D:/private/audio.wav',steps:[null,{type:'model',preset:'miros'}]}]){
    const packed=await backup({...project,recipes:[null,r],jobs:[{phase:'running'}]},k=>blocks.get(k));
    assert.ok(!new TextDecoder().decode(await packed.arrayBuffer()).includes('D:/private'));
    const {project:copy}=await restorePack(packed);
    const model=r===legacy?'dettato':'miros';
    assert.deepEqual(copy.jobs,[]);
    assert.deepEqual(copy.recipes,[{...legacy,model,asset:r===legacy?input.asset.id:'',budget:r===legacy?64:128,
      steps:[{type:'model',preset:model},{type:'correct',preset:'strict'},{type:'arrange',preset:'electric'}]}]);
  }
});
test('portable backups verify every block, share identical snapshots, and cannot request local paths',async()=>{
  const original=fixture(),source=await makeAsset({name:'测试.mid',bytes:original,path:'D:\\private\\测试.mid'});
  const linked=await makeAsset({kind:'score',name:'Score.pdf',path:'D:\\private\\Score.pdf',parents:[source.asset.id],embedded:false,size:4});
  const d=make();
  const {project,blocks}=await freeze(emptyProject('Study'),d,'take 1',{entries:[source,linked]});
  const take=await freeze(project,d,'take 2');
  for(const [key,value] of take.blocks)blocks.set(key,value);
  assert.equal(blocks.size,2);
  const get=k=>blocks.get(k);
  const packed=await backup(take.project,get);
  const copy=await restorePack(packed);
  assert.notEqual(copy.project.id,project.id);
  assert.equal(copy.project.assets[0].path,'');
  assert.equal(copy.project.assets[1].path,'');
  assert.equal(copy.project.head,take.project.head);
  const restored=await readVersion(copy.project,undefined,k=>copy.blocks.get(k));
  assert.deepEqual(diffDocs(d,restored),[]);
  assert.equal(await sha256(await readAsset(source.asset,get)),source.asset.sha256);
  await assert.rejects(readAsset(linked.asset,get,()=>null),/missing/);
  const raw=new Uint8Array(await packed.arrayBuffer());
  assert.equal(new TextDecoder().decode(raw).includes('private'),false);
  raw[raw.length-1]^=1;
  await assert.rejects(restorePack(raw),/checksum/);
  raw[80]^=1;
  await assert.rejects(restorePack(raw),/checksum/);
  await assert.rejects(restorePack(packed.slice(0,-1)));
  assert.throws(()=>validateProject({...project,assets:[linked.asset]}));
});
test('project-local undo and redo keep all named branches and preserve locks',async()=>{
  const take=await freeze(emptyProject('A'),make(),'0');
  const other=await freeze(emptyProject('B'),make(),'0');
  const a=await freeze(take.project,editNote(make(),'n1-1',{vel:100}),'1');
  const undo=moveHistory(a.project,'undo');
  assert.equal(undo.head,take.project.head);
  assert.equal(moveHistory(undo,'redo').head,a.project.head);
  const branch=await freeze(undo,setTempo(make(),0,101),'2');
  assert.throws(()=>moveHistory(branch.project,'redo'),/noHistory/);
  assert.equal(branch.project.versions.length,3);
  assert.equal(other.project.versions.length,1);
  assert.equal((await readVersion(branch.project,a.project.head,k=>a.blocks.get(k))).tracks[1].notes[1].locked,true);
});

import {arrange,editMarker,lockTrack,proposeForm} from '../src/core/creation/arrangement.js';
import {expressive,CURVES} from '../src/core/creation/expression.js';
test('chord/phrase edits persist, repeated phrases are tagged and exported as markers',()=>{
  const n=[0,1,2,3].flatMap(k=>[60,64,67].map((p,i)=>note(k*bar+i*480,p)));
  const base=fromMidi(encodeMidi([{name:'example',notes:n,ch:2,ccs:[],events:[]}]));
  const form=proposeForm(base,{phraseLength:1});
  assert.equal(form.markers.filter(m=>m.repeatOf!=null).length,3);
  assert.ok(form.markers.some(m=>m.kind==='section'));
  const edited=editMarker(form,'chord-0',{name:'Am7'});
  const again=proposeForm(edited);
  assert.equal(again.markers.find(m=>m.id==='chord-0').name,'Am7');
  assert.throws(()=>editMarker(again,'chord-0',{name:'Fm'}),/locked/);
  assert.throws(()=>editMarker(form,'chord-0',{name:'Cfoo'}),/chord/);
  assert.ok(parseMidi(toMidi(again)).tracks[0].events.some(e=>e.type==='marker'&&e.text.endsWith('Am7')));
});
test('local arrangements are deterministic, isolate locked tracks, and keep non-selected notes across takes',()=>{
  const doc=make(),a=arrange(doc),b=arrange(doc);
  checkDoc(a);
  assert.deepEqual(a,b);
  assert.equal(a.tracks.length,doc.tracks.length+4);
  assert.deepEqual(a.tracks[1],doc.tracks[1]);
  const region=rangeOf(doc,9,12),locked=lockTrack(a,'arr-bass',true);
  const alt=arrange(locked,{variant:2,region,difficulty:3,style:'electric'});
  const outside=n=>n.start<region.start||n.start>=region.end;
  assert.deepEqual(alt.tracks[3],locked.tracks[3]);
  assert.deepEqual(alt.tracks[4].notes.filter(outside),locked.tracks[4].notes.filter(outside));
  assert.notDeepEqual(alt.tracks[4].notes,locked.tracks[4].notes);
  checkDoc(alt);
});
test('velocity and deterministic humanization leave locked notes and controller mappings intact',()=>{
  const doc=editNote(make(),'n1-7',{locked:true}),region=rangeOf(doc,9,12);
  const before=doc.tracks[1];
  for(const kind of CURVES){
    const options={trackId:'t1',region,kind};
    const after=expressive(doc,options);
    assert.deepEqual(after,expressive(doc,options));
    const tr=checkDoc(after).tracks[1];
    assert.deepEqual(tr.notes.find(n=>n.id==='n1-7'),before.notes.find(n=>n.id==='n1-7'));
    assert.deepEqual(tr.events.filter(e=>e.type==='program'),before.events.filter(e=>e.type==='program'));
    assert.deepEqual(tr.notes.filter(n=>n.start<s),before.notes.filter(n=>n.start<s));
    assert.deepEqual(after.tracks[2],doc.tracks[2]);
    if(kind==='bend')assert.equal(tr.events.find(e=>e.type==='bend'&&e.tick===region.end).val,7150);
    if(kind==='modulation')assert.equal(tr.ccs.find(e=>e.cc===1&&e.tick===region.end).cv,0);
  }
});

import {pcmRange,reviewAudio,gapIssues,wavePeaks} from '../src/core/creation/listening.js';
import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const {reviewClip,validWav}=createRequire(import.meta.url)('../../main/review-clip.js');
const signal={sampleRate:16000,numberOfChannels:1,length:16000*24,duration:24,
  getChannelData(){const data=new Float32Array(this.length);data[16000*5]=1;return data;}};
test('legacy MIDI keeps its original model and per-note evidence separate from velocity',async()=>{
  const doc=fromMidi(fixture(),{model:'basic',evidenceData:{source:'basic-frame-mean',values:[[0,60,.22],[500,60,.95],[1500,60,7]]}});
  assert.deepEqual(doc.tracks[1].notes.slice(0,4).map(n=>n.confidence),[.22,.95,undefined,undefined]);
  assert.ok(doc.tracks[1].notes.every(n=>n.vel===85));
  const {project,blocks}=await freeze(emptyProject('Legacy'),doc,'original');
  const restored=await readVersion(project,project.head,k=>blocks.get(k));
  assert.equal(restored.source.model,'basic');
  assert.equal(restored.tracks[1].notes[0].evidence,'basic-frame-mean');
  assert.deepEqual(restored.tracks[1].notes,doc.tracks[1].notes);
  const peaks=wavePeaks(signal);
  assert.equal(gapIssues(peaks,24,[]).length,1);
  assert.equal(gapIssues(peaks,24,[{sec:5,endSec:5.2}]).length,0);
});
test('review IPC gets only selected PCM samples, never accepts an output path, and always cleans private clips',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fu-review-test-'));
  t.after(()=>fs.rmdir(dir));
  const wav=pcmRange(signal,3,6);
  assert.ok(validWav(wav));assert.equal(wav.length,3*16000*3+44);
  const cfg={id:'review-test',wav,model:'dettato',out:path.join(dir,'mine.mid')};
  let calls=0;
  for(const bad of [{wav:wav.slice(0,-1)},{model:'basic'},{model:'basic_pitch'},{model:'unknown'},
    {sampleRate:48000},{modelSize:'invalid'},{instruments:'../piano'},{id:'../test'}]){
    const invalid=await reviewClip({...cfg,...bad},dir,()=>{calls++;});
    assert.deepEqual(invalid,{ok:false,issue:'INVALID_INPUT',error:'invalidClip'});
  }
  assert.equal(calls,0);
  assert.deepEqual(await fs.readdir(dir),[]);
  const ok=await reviewClip(cfg,dir,async spec=>{
    assert.equal(spec.model,'dettato');
    assert.equal(spec.mode,'universal');
    assert.equal(path.dirname(path.dirname(spec.audio)),dir);
    assert.equal(path.dirname(spec.out),path.dirname(spec.audio));
    assert.notEqual(spec.out,cfg.out);
    assert.deepEqual(new Uint8Array(await fs.readFile(spec.audio)),wav);
    await fs.writeFile(spec.out,fixture());
    return {ok:true,out:spec.out};
  });
  assert.ok(ok.ok,ok.error);assert.deepEqual(new Uint8Array(ok.bytes),fixture());assert.ok(!ok.out);
  assert.deepEqual(await fs.readdir(dir),[]);
  assert.equal((await reviewClip(cfg,dir,async()=>({ok:true,out:cfg.out}))).error,'invalidClip');
  assert.equal((await reviewClip(cfg,dir,async()=>{throw Error('interrupted');})).error,'interrupted');
  assert.ok((await reviewClip(cfg,dir,async()=>({canceled:true}))).canceled);
  assert.deepEqual(await fs.readdir(dir),[]);
  const doc=make(),region=rangeOf(doc,1,1);
  const pending=await reviewAudio(signal,doc,{region,trackId:'t1',bridge:{reviewClip:async c=>{
    assert.equal(c.model,'dettato');
    assert.equal(c.sampleRate,signal.sampleRate);
    assert.equal(c.wav.length,2*16000*3+44);
    return ok;
  }}});
  assert.equal(pending.report.agreement.f1,1);
  assert.equal(pending.report.conflicts,0);
});
