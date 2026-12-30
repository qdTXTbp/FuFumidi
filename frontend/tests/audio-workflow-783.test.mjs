import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import {createPinia,setActivePinia} from 'pinia';
import {useFormatStore} from '../src/stores/format.js';
import {resolveAssociation,saveAssociation} from '../src/core/media-library/pairing.js';
import {currentResult,importedMidi,isClip,recordingForTool,transcriptionCandidates,
  transcriptionRecord} from '../src/core/media-library/workflow.js';

const require=createRequire(import.meta.url);
const {registerFormatIpc}=require('../../main/format.js');
const {createIndex}=require('../../main/audio-library.js');
const {createAudioProbe}=require('../../main/audio-probe.js');

function silence(){
  const wav=Buffer.alloc(16044);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);
  wav.writeUInt32LE(16000,40);return wav;
}

test('temporary media paths accept native short names and reject a junction named like one', async t=>{
  const {directMediaPath}=require('../../main/direct-media-path.js');
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'fu-local-media-'));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const root=await fs.realpath(tmp);
  const dir=path.join(root,'Actual audio directory');
  const pretend=path.join(root,'ALIAS~1');
  const unrelated=path.join(root,'OTHER~1');
  await fs.mkdir(dir);
  await fs.mkdir(unrelated);
  await fs.writeFile(path.join(dir,'audio.wav'),'fixture');
  await fs.symlink(dir,pretend,process.platform==='win32'?'junction':'dir');
  const first=path.join(tmp,'Actual audio directory','audio.wav');
  const diverted=path.join(pretend,'audio.wav');
  assert.equal(directMediaPath(first,await fs.realpath(first)),true);
  assert.equal(directMediaPath(diverted,await fs.realpath(diverted)),false);
  assert.equal(directMediaPath(unrelated,dir),false);
  if(process.platform==='win32'){
    // Test the 8.3 expansion even when TEMP already contains a long name.
    // NTFS volumes that disable alias creation retain the checks above.
    const {execFileSync}=require('node:child_process');
    const short=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      '[Console]::OutputEncoding=[Text.Encoding]::UTF8; (New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:FU_ALIAS_ROOT).ShortPath'],
      {windowsHide:true,encoding:'utf8',env:{...process.env,FU_ALIAS_ROOT:dir}}).trim();
    assert.ok(short);
    assert.equal(directMediaPath(short,await fs.realpath(short)),true);
  }
});

test('a conversion grant accepts only a live, full recording from the local SQLite index',
  {skip:!process.getBuiltinModule?.('node:sqlite')},async t=>{
    const directory=await fs.mkdtemp(path.join(os.tmpdir(),'fu-audio-input-'));
    const file=path.join(directory,'本地原音.wav');
    const db=createIndex({directory,probe:createAudioProbe({})});
    const handlers=new Map(),sender=Object.assign(new EventEmitter(),{mainFrame:{}});
    const service=registerFormatIpc({
      ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},win:{webContents:sender},
      getAudioLibrary:()=>({source:id=>db.usable(id)}),
    });
    t.after(async()=>{
      await service.close();db.close();
      await fs.rm(directory,{recursive:true,force:true});
    });
    const send=(channel,arg,frame=sender.mainFrame)=>handlers.get('format:'+channel)({sender,senderFrame:frame},arg);
    await fs.writeFile(file,silence());
    const {row}=await db.add(file);
    const cue=(await db.add(file,{startSec:0,endSec:.7})).row;
    assert.equal(isClip(row),false);assert.equal(isClip(cue),true);
    assert.equal((await send('library',row.id,{})).error,'forbidden');
    assert.equal((await send('library',file)).error,'invalid');
    assert.equal((await send('library','audio:'+randomUUID())).error,'missing');
    assert.equal((await send('library',cue.id)).error,'invalid');
    const result=await send('library',row.id);
    assert.equal(result.ok,true);
    assert.equal(result.sourceVersion,row.fp);
    assert.equal(result.files[0].path,await fs.realpath(file));
    const id=result.files[0].id;
    assert.notEqual(id,row.id);
    const checked=await recordingForTool({library:v=>send('library',v),release:ids=>send('release',ids)},row);
    assert.equal(checked.path,result.files[0].path);
    assert.equal(checked.duration,1);
    assert.equal(checked.bytes,undefined);
    assert.deepEqual(await fs.readFile(file),silence());
    await fs.appendFile(file,'changed');
    assert.equal((await send('library',row.id)).error,'missing');
    assert.equal((await send('inspect',{id})).error,'changed');
    await send('release',[id]);
    assert.equal((await send('inspect',{id})).error,'expired');
  });

const row={id:'audio:1',fp:'original',duration:22,path:'D:/private.wav'};
const grant={ok:true,sourceVersion:row.fp,files:[{id:'token',name:'original.wav',path:'E:/relinked.wav'}]};
test('source validation releases intermediate grants, rejects mismatched versions and CUE tracks',async()=>{
  let calls=0;
  const releases=[];
  const api={library:async id=>{calls++;assert.equal(id,row.id);return grant;},release:async ids=>releases.push(ids)};
  const checked=await recordingForTool(api,row);
  assert.equal(checked.path,'E:/relinked.wav');
  await assert.rejects(recordingForTool(api,{...row,fp:'unexpected'}),/AUDIO_CHANGED/);
  await assert.rejects(recordingForTool(api,{...row,startSec:0}),/AUDIO_INVALID/);
  await assert.rejects(recordingForTool(api,{...row,legacy:true}),/AUDIO_INVALID/);
  assert.equal(calls,2);
  assert.deepEqual(releases,[['token'],['token']]);
});

test('format handoff keeps the one job grant, deduplicates, and never opens a picker or sends bytes',async t=>{
  setActivePinia(createPinia());
  const previous=globalThis.window;
  t.after(()=>{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;});
  let seq=0;
  const releases=[];
  globalThis.window={fuBridge:{formats:{
    async library(id){
      assert.equal(id,row.id);
      return {...grant,files:[{...grant.files[0],id:'g'+(++seq)}]};
    },
    async inspect(id){return {ok:true,info:{kind:'audio',formats:['wav','flac']}};},
    async release(ids){releases.push(...ids);},
  }}};
  const q=useFormatStore();
  await q.add(null,row);await q.add(null,row);
  assert.equal(q.rows.length,1);assert.equal(q.current.status,'ready');
  assert.equal(q.current.path,grant.files[0].path);
  assert.deepEqual(q.current.formats,['wav']);
  q.remove(q.rows);
  assert.deepEqual(releases.sort(),['g1','g2']);
});

test('completed jobs retain versioned provenance without transferring paths, tracks, or authorizing a link',()=>{
  const source={audioId:row.id,audioVersion:row.fp,path:row.path};
  const one={id:'midi1',meta:{fp:'fp1',dur:22}},two={id:'midi2',meta:{fp:'fp2',dur:21}};
  const a=transcriptionRecord([],source,one,{id:'one',engine:'piano',created:100});
  const b=transcriptionRecord([a],source,two,{id:'two',engine:'universal',created:150});
  assert.equal(a.version,1);assert.equal(b.version,2);
  assert.equal(transcriptionRecord([a],source,one,{id:'one'}),a);
  assert.equal(JSON.stringify([a,b]).includes('private'),false);
  assert.equal(currentResult(a,row,one),true);
  assert.equal(currentResult(a,{...row,fp:'other'},one),false);
  const items=new Map([[row.id,row]]);
  const proposals=transcriptionCandidates([b,a],items,[one,two],[{audioId:row.id,midiId:one.id}]);
  assert.equal(proposals.length,2);
  assert.ok(proposals.every(r=>r.ambiguous&&r.status==='candidate'));
  assert.equal(resolveAssociation(proposals,row,[one,two],'viz').status,'absent');
  assert.deepEqual(transcriptionCandidates([a],items,[{...one,meta:{fp:'changed'}}],[{audioId:row.id,midiId:one.id}]),[]);
  const old=saveAssociation([],row,one,{anchors:[{audioSec:1,midiSec:1}]});
  const next=saveAssociation(old,row,two,{...b,usage:['viz']});
  assert.equal(next[1].taskId,'two');assert.equal(next[1].source,'transcription');
  assert.deepEqual(next[0].purposes,['practice','rhythm']);
  assert.deepEqual(next[0].anchors,old[0].anchors);
});

test('duplicate resolution requires the entire MIDI fingerprint, never just the title',()=>{
  const bytes=Uint8Array.of(0x4d,0x54,0x68,0x64,0,0,0,6,0,0,0,1,1,224,0x4d,0x54,0x72,0x6b,0,0,0,4,0,255,47,0);
  const hash=bytes.reduce((h,b)=>Math.imul(h^b,16777619)>>>0,2166136261);
  const song={id:'midi',name:'测试',meta:{fp:'测试|26|'+hash.toString(16)}};
  const other={...song,id:'other',meta:{fp:'测试|26|1234'}};
  const file={name:'测试.mid',bytes};
  assert.equal(importedMidi([other,song],[],file),song);
  assert.equal(importedMidi([other],[],file),undefined);
  assert.equal(importedMidi([{...song,kind:'audio'}],[song.id],file),undefined);
});
