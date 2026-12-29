import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createIndex,importAudio} from '../../main/audio-library.js';
import {createAudioProbe} from '../../main/audio-probe.js';
import {mergeManifests} from '../../frontend/src/core/media-library/manifests.js';

function wave(impulse){
  const buf=Buffer.alloc(44+48000);
  buf.write('RIFF');buf.writeUInt32LE(buf.length-8,4);buf.write('WAVEfmt ',8);
  buf.writeUInt32LE(16,16);buf.writeUInt16LE(1,20);buf.writeUInt16LE(1,22);
  buf.writeUInt32LE(8000,24);buf.writeUInt32LE(16000,28);buf.writeUInt16LE(2,32);buf.writeUInt16LE(16,34);
  buf.write('data',36);buf.writeUInt32LE(48000,40);buf.writeInt16LE(impulse,44);
  return buf;
}

async function fixture(t){
  const root=path.resolve(os.tmpdir()),dir=await fs.mkdtemp(path.join(root,'fu-manifest-'));
  const file=name=>path.join(dir,name);
  let probes=0;
  const probe=createAudioProbe({ffmpeg:'unused'});
  const db=createIndex({directory:dir,probe:{probe(...args){probes++;return probe.probe(...args);}}});
  t.after(async()=>{
    db.close();
    if(path.dirname(dir)===root&&path.basename(dir).startsWith('fu-manifest-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  const save=(name,data)=>fs.writeFile(file(name),data);
  await save('a.wav',wave(100));await save('b.wav',wave(200));
  const load=(...names)=>importAudio(db,names.map(file),{signal:new AbortController().signal,emit:()=>{}});
  return {db,load,file,save,probes:()=>probes};
}

test('manifest revisions retain manual edits, repeated members, ordered versions and separate sources',async t=>{
  const {load,file,save}=await fixture(t);
  let n=0;
  const merge=(prev,res)=>mergeManifests(prev,res.lists,()=>String(++n));
  const source='#EXTM3U\n#PLAYLIST:重名\na.wav\nb.wav\na.wav\n';
  await save('1.m3u8',source);await save('2.m3u8',source);
  await save('3.pls','[playlist]\nFile1=a.wav\nFile2=b.wav\nNumberOfEntries=2\nVersion=2\n');
  const res=await load('1.m3u8','1.m3u8','2.m3u8','3.pls');
  assert.equal(res.failures,0);assert.equal(res.count,2);
  const lists=merge([],res);assert.equal(lists.length,3);
  assert.equal(lists[0].name,lists[1].name);
  assert.notEqual(lists[0].manifestKey,lists[1].manifestKey);
  assert.ok(!JSON.stringify(lists).includes('1.m3u8'));
  const [a,b]=lists[0].songIds;assert.notEqual(a,b);
  assert.deepEqual(lists[0].songIds,[a,b,a]);
  lists[0].songIds=[b,a];lists[0].name='重排';
  const restored=JSON.parse(JSON.stringify(lists));
  assert.equal(merge(restored,await load('1.m3u8','2.m3u8','3.pls')),restored);
  await fs.rename(file('b.wav'),file('offline.wav'));
  const partial=await load('1.m3u8');
  assert.equal(partial.failures,1);assert.equal(partial.lists[0].incomplete,true);
  assert.equal(merge(restored,partial),restored);
  await fs.rename(file('offline.wav'),file('b.wav'));
  await save('1.m3u8','#EXTM3U\nb.wav\na.wav\na.wav\n');
  const updated=merge(restored,await load('1.m3u8'));
  assert.equal(updated.length,4);assert.deepEqual(updated[3].songIds,[b,a,a]);
  assert.deepEqual(updated.slice(0,3),lists);
  assert.equal(merge(updated,await load('1.m3u8')),updated);
});

test('a verified CUE relocation keeps all slices of the same source usable and preserves labels',async t=>{
  const {load,db,save,file,probes}=await fixture(t);
  await save('parts.cue','TITLE "段落"\nFILE "a.wav" WAVE\n'+
    [0,1,2].map(i=>'TRACK 0'+(i+1)+' AUDIO\n  INDEX 01 00:0'+i+':00\n').join(''));
  const res=await load('parts.cue');
  assert.equal(res.failures,0);
  assert.equal(probes(),1);
  const [first,second,third]=res.lists[0].songIds;
  assert.ok(first&&second&&third);
  db.updateLabels(third,{title:'手动标题'});
  await fs.rename(file('a.wav'),file('new.wav'));
  const options={replaceId:second,startSec:1,endSec:2};
  await assert.rejects(db.add(file('b.wav'),options),/AUDIO_CHANGED/);
  await assert.rejects(db.usable(first),/AUDIO_RELOCATE/);
  const {relocatedIds}=await db.add(file('new.wav'),options);
  assert.deepEqual(new Set(relocatedIds),new Set([first,third]));
  for(const id of [first,second,third]){
    const row=await db.usable(id);
    assert.equal(row.path,file('new.wav'));
  }
  assert.equal(db.get(third).override.title,'手动标题');
  assert.deepEqual(db.page().rows.map(r=>r.id),[first,second,third]);
});

test('relocation leaves other versions, aliases, hidden slices and full recordings intact',async t=>{
  const {db,save,file}=await fixture(t);
  const data=wave(100);
  await save('copy.wav',data);
  const part=async(p,s,e)=>(await db.add(file(p),{startSec:s,endSec:e})).row;
  const old=await part('a.wav',0,1);
  const hidden=await part('a.wav',1,1.25);
  db.hide(hidden.id);
  const alias=await part('copy.wav',1.25,1.5);
  await part('a.wav',1.25,1.5);
  await save('a.wav',wave(200));
  const full=(await db.add(file('a.wav'))).row;
  const current=await part('a.wav',1.5,2);
  const sibling=await part('a.wav',2,3);
  await fs.rename(file('a.wav'),file('changed.wav'));
  const moved=await db.add(file('changed.wav'),{replaceId:current.id,startSec:1.5,endSec:2});
  assert.deepEqual(moved.relocatedIds,[sibling.id]);
  assert.equal(db.get(old.id).path,file('a.wav'));assert.equal(db.get(full.id).path,file('a.wav'));
  assert.equal(db.get(alias.id).path,file('copy.wav'));
  assert.throws(()=>db.get(hidden.id),/AUDIO_MISSING/);
});

test('CUE reuse is scoped to one import and never applies custom labels to another slice',async t=>{
  const {load,db,save,file,probes}=await fixture(t);
  const first=(await db.add(file('a.wav'),{startSec:0,endSec:1,title:'编辑前'})).row;
  db.updateLabels(first.id,{title:'编辑后'});
  await save('parts.cue','FILE "a.wav" WAVE\n'+
    [0,1,2].map(i=>'TRACK 0'+(i+1)+' AUDIO\n  INDEX 01 00:0'+i+':00\n').join(''));
  const res=await load('parts.cue');
  assert.equal(res.failures,0);assert.equal(res.duplicates,1);assert.equal(res.count,2);
  assert.equal(probes(),2);
  const rows=db.page().rows;
  assert.equal(rows[0].title,'编辑后');
  for(const r of rows.slice(1))assert.ok(!r.title.includes('编辑'));
  assert.equal((await load('parts.cue')).duplicates,3);
  assert.equal(probes(),2);
});

test('replacing a CUE source mid-import cannot attach subsequent slices to the old hash',async t=>{
  const {db,save,file,probes}=await fixture(t);
  await save('parts.cue','FILE "a.wav" WAVE\n'+
    [0,1,2].map(i=>'TRACK 0'+(i+1)+' AUDIO\n  INDEX 01 00:0'+i+':00\n').join(''));
  let first=true;
  const index={async add(...args){
    const result=await db.add(...args);
    if(first){first=false;await fs.rename(file('a.wav'),file('old.wav'));await fs.rename(file('b.wav'),file('a.wav'));}
    return result;
  }};
  const res=await importAudio(index,[file('parts.cue')],{signal:new AbortController().signal,emit:()=>{}});
  assert.equal(probes(),1);
  assert.equal(res.count,1);assert.equal(res.failures,2);assert.equal(res.lists[0].incomplete,true);
  assert.deepEqual(res.errors.map(e=>e.error),['AUDIO_CHANGED','AUDIO_CHANGED']);
});

test('a copied CUE imports one verified copy and rejects a replacement while slicing',async t=>{
  const {db,save,file}=await fixture(t);
  const folder=file('imported');
  await fs.mkdir(folder);
  await save('parts.cue','FILE "a.wav" WAVE\n'+
    [0,1,2].map(i=>'TRACK 0'+(i+1)+' AUDIO\n  INDEX 01 00:0'+i+':00\n').join(''));
  let slice=0;
  const index={async add(...args){
    const result=await db.add(...args);
    if(++slice===2){
      assert.equal(result.row.copied,true);
      await fs.rename(result.row.path,file('copy-previous.wav'));
      await fs.rename(file('b.wav'),result.row.path);
    }
    return result;
  }};
  const res=await importAudio(index,[file('parts.cue')],{folder,signal:new AbortController().signal,emit:()=>{}});
  assert.equal(res.count,2);assert.equal(res.failures,1);
  assert.equal(res.errors[0].error,'AUDIO_CHANGED');
  assert.equal((await fs.readdir(folder)).length,1);
  assert.deepEqual(await fs.readFile(file('a.wav')),wave(100));
});
