import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createIndex} from '../../main/audio-library.js';
import {createMediaService} from '../../main/audio-media.js';
import {createAudioProbe,inspect,fingerprint} from '../../main/audio-probe.js';

const hash=data=>createHash('sha256').update(data).digest('hex');
const ffmpeg=process.env.FU_AUDIO_FFMPEG;
function run(args){
  const result=spawnSync(ffmpeg,['-hide_banner','-loglevel','error','-nostdin','-threads','1',...args],
    {windowsHide:true,maxBuffer:12*1024**2});
  assert.equal(result.status,0,result.stderr?.toString()||String(result.error));
  return result.stdout;
}
async function sandbox(t,probe){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fu-flac-tags-'));
  const file=path.join(dir,'乐库试验.flac');
  let db=createIndex({directory:dir,probe});
  function restart(){db.close();db=createIndex({directory:dir,probe});return db;}
  t.after(async()=>{
    db.close();
    if(path.dirname(dir)===path.resolve(os.tmpdir())&&path.basename(dir).startsWith('fu-flac-tags-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  });
  return {file,db,restart,dir};
}
function parts(buf){
  const blocks=new Map();
  let i=4;
  for(;;){
    const type=buf[i]&127,final=buf[i]&128,n=buf.readUIntBE(i+1,3);
    blocks.set(type,[...blocks.get(type)||[],buf.subarray(i+4,i+4+n)]);
    i+=4+n;
    if(final)return {blocks,packets:buf.subarray(i)};
  }
}

// Structural fixtures exercise failure paths without invoking FFmpeg. These
// do not stand in for the real multichannel encoder/decoder check below.
const mockInfo={container:'flac',codec:'flac',dur:1,title:'source',artist:'writer'};
function structural(extra=[]){
  const body=Buffer.alloc(34);
  const tags=['TITLE=source','ARTIST=writer',...extra];
  const count=Buffer.alloc(8);count.writeUInt32LE(tags.length,4);
  const comments=Buffer.concat([count,...tags.flatMap(s=>{
    const n=Buffer.alloc(4);n.writeUInt32LE(Buffer.byteLength(s));return [n,Buffer.from(s)];
  })]);
  const head=Buffer.alloc(4);head[0]=132;head.writeUIntBE(comments.length,1,3);
  return Buffer.concat([Buffer.from('fLaC'),Buffer.from([0,0,0,34]),body,head,comments,
    Buffer.from([255,248]),Buffer.alloc(160)]);
}
const synthetic={async probe(file){
  return {...mockInfo,title:path.basename(file).startsWith('.fufumidi-')?'edited':'source'};
}};
async function pending(db,file){
  const {row}=await db.add(file);
  return db.updateLabels(row.id,{title:'edited',tags:'local only'});
}

test('Review is scoped to current record: no paths, local-only tags, stale stamps or in-use tickets',async t=>{
  const {db,file}=await sandbox(t,synthetic);
  await fs.writeFile(file,structural());
  const r=await pending(db,file);
  assert.deepEqual(r.tagChanges,['title']);
  const media=createMediaService();
  const ticket=media.issue(45,await inspect(file));
  await assert.rejects(db.writeTags(r.id,r.tagRevision,['title'],{holds:media.holds}),/AUDIO_BUSY/);
  media.release(45,ticket);
  assert.equal(media.holds(file),false);
  for(const targets of [['path'],['tags'],[],['undo','title'],['title','title'],['cover'],[file]]){
    await assert.rejects(db.writeTags(r.id,r.tagRevision,targets),/AUDIO_TAGS/);
  }
  const changed=db.updateLabels(r.id,{genre:'recent'});
  await assert.rejects(db.writeTags(r.id,r.tagRevision,['title']),/AUDIO_CHANGED/);
  await fs.appendFile(file,'changed');
  const before=await fingerprint(file);
  await assert.rejects(db.writeTags(r.id,changed.tagRevision,['title']),/AUDIO_CHANGED/);
  assert.equal(await fingerprint(file),before);
});

test('Malformed FLAC headers, reserved blocks and ambiguous target fields stay untouched',async t=>{
  const {db,dir}=await sandbox(t,synthetic);
  const initial=structural();
  const reserved=Buffer.from(initial);reserved[42]=255;
  const short=Buffer.from(initial);short.writeUIntBE(9000000,43,3);
  const invalid=Buffer.from(initial);invalid[4]=1;
  const bad=[reserved,short,invalid,structural(['TITLE=other']),Buffer.alloc(60)];
  for(const [i,bytes] of bad.entries()){
    const p=path.join(dir,'refusal-'+i+'.flac');
    await fs.writeFile(p,bytes);
    const r=await pending(db,p);
    await assert.rejects(db.writeTags(r.id,r.tagRevision,['title']),/AUDIO_(TAGS|LIMIT)/);
    assert.deepEqual(await fs.readFile(p),bytes);
  }
});

test('Immutable CUE and copied or aliased references reject writeback',async t=>{
  const {db,file,dir}=await sandbox(t,synthetic);
  await fs.writeFile(file,structural());
  const r=await pending(db,file);
  const link=path.join(dir,'link.flac');
  await fs.link(file,link);
  await assert.rejects(db.writeTags(r.id,r.tagRevision,['title']),/AUDIO_CHANGED/);
  await fs.unlink(link);
  const split=await db.add(file,{startSec:0,endSec:.5});
  assert.equal(db.updateLabels(split.row.id,{title:'edited'}).tagRevision,undefined);
  await assert.rejects(db.writeTags(r.id,r.tagRevision,['title']),/AUDIO_TAGS/);
  const copied=path.join(dir,'copy');
  await fs.mkdir(copied);
  const copy=await db.add(file,{folder:copied});
  assert.equal(copy.row.tagRevision,undefined);
  assert.deepEqual(await fs.readFile(file),structural());
});

test('Corrupting the staged file or refusal after replacement rolls back, never leaves stray files',async t=>{
  let disturb=true;
  const probe={async probe(file){
    if(disturb&&path.basename(file).startsWith('.fufumidi-'))await fs.appendFile(file,'tampered');
    return synthetic.probe(file);
  }};
  const {db,dir,file}=await sandbox(t,probe);
  await fs.writeFile(file,structural());
  const r=await pending(db,file);
  await assert.rejects(db.writeTags(r.id,r.tagRevision,['title']),/AUDIO_CHANGED/);
  assert.deepEqual(await fs.readFile(file),structural());
  disturb=false;
  let checks=0;
  await assert.rejects(db.writeTags(r.id,r.tagRevision,['title'],{holds:()=>++checks===2}),/AUDIO_BUSY/);
  assert.deepEqual(await fs.readFile(file),structural());
  assert.deepEqual((await fs.readdir(dir)).filter(name=>name.startsWith('.fufumidi-')),[]);
  assert.equal(db.page().rows[0].tagRevision,r.tagRevision);
});

test('Cancellation during the final probe and collisions with an existing recording both leave the source intact',async t=>{
  const controller=new AbortController();
  let cancel=true;
  const {db,dir,file}=await sandbox(t,{async probe(p){
    if(cancel&&path.basename(p).startsWith('.fufumidi-'))controller.abort();
    return synthetic.probe(p);
  }});
  const bytes=structural();
  await fs.writeFile(file,bytes);
  const r=await pending(db,file);
  await assert.rejects(db.writeTags(r.id,r.tagRevision,['title'],{signal:controller.signal}),{name:'AbortError'});
  assert.deepEqual(await fs.readFile(file),bytes);
  cancel=false;
  const identicalAfter=path.join(dir,'collision.flac');
  const other=Buffer.from(bytes);
  Buffer.from('edited').copy(other,bytes.indexOf('source'));
  await fs.writeFile(identicalAfter,other);
  const {row}=await db.add(identicalAfter);
  assert.notEqual(row.id,r.id);
  await assert.rejects(db.writeTags(r.id,r.tagRevision,['title']),/AUDIO_DUPLICATE/);
  assert.deepEqual(await fs.readFile(file),bytes);
  assert.deepEqual(await fs.readFile(identicalAfter),other);
  assert.deepEqual((await fs.readdir(dir)).filter(n=>n.startsWith('.fufumidi-')),[]);
});
test('Undo refuses a post-write change to the library source, including an alternate copy',async t=>{
  const {db,file,dir}=await sandbox(t,synthetic);
  await fs.writeFile(file,structural());
  const r=await pending(db,file),written=await db.writeTags(r.id,r.tagRevision,['title']);
  const after=await fs.readFile(file),alias=path.join(dir,'elsewhere.flac');
  await fs.copyFile(file,alias);
  const duplicate=await db.add(alias);
  assert.equal(duplicate.row.id,written.id);
  await assert.rejects(db.writeTags(r.id,written.tagRevision,['undo']),/AUDIO_TAGS/);
  assert.deepEqual(await fs.readFile(file),after);
  assert.deepEqual(await fs.readFile(alias),after);
});
test('Undo refuses external file edits even with a valid review token',async t=>{
  const {db,file}=await sandbox(t,synthetic);
  await fs.writeFile(file,structural());
  const r=await pending(db,file),written=await db.writeTags(r.id,r.tagRevision,['title']);
  await fs.appendFile(file,'changed');
  const after=await fs.readFile(file);
  await assert.rejects(db.writeTags(r.id,written.tagRevision,['undo']),/AUDIO_CHANGED/);
  assert.deepEqual(await fs.readFile(file),after);
});

test('Real six-channel FLAC keeps packets, PCM, ReplayGain, lyrics, custom tags and cover history',
  {skip:ffmpeg?false:'Set FU_AUDIO_FFMPEG to the local FFmpeg executable'},async t=>{
    const {file,db,restart}=await sandbox(t,createAudioProbe({ffmpeg}));
    const art=colour=>['-f','lavfi','-i','color=c='+colour+':s=48x48:r=1:d=1'];
    const click='if(eq(n\\,1024)\\,0.4\\,0)';
    run(['-f','lavfi','-i','aevalsrc='+Array(6).fill(click).join('|')+':s=48000:c=5.1:d=1',
      ...art('black'),'-map','0:a','-map','1:v','-c:a','flac','-sample_fmt','s32','-c:v','png',
      '-disposition:v:0','attached_pic','-metadata:s:v:0','comment=Cover (front)','-metadata:s:v:0','title=Front QA',
      '-metadata','title=source','-metadata','artist=writer','-metadata','track=1/12',
      '-metadata','artistlabel=QA 共存','-metadata','date=2026','-metadata','lyrics=[00:00.20]脉冲',
      '-metadata','REPLAYGAIN_TRACK_GAIN=-4.52 dB','-metadata','REPLAYGAIN_TRACK_PEAK=0.981250',file]);
    const pcm=()=>run(['-i',file,'-map','0:a','-f','s32le','-']);
    const initial=await fs.readFile(file),before=parts(initial),samples=hash(pcm());
    const {row}=await db.add(file);
    assert.equal(row.channels,6);
    assert.equal(row.hasLyrics,true);
    assert.equal(row.embedded,true);
    assert.equal(row.gain,-4.52);
    assert.equal(row.peak,.98125);
    assert.equal(before.blocks.get(6)[0].readUInt32BE(0),3);
    const {id}=row;
    const labels=db.updateLabels(id,{title:'试验',year:'2025',trackNumber:4,genre:'Test',tags:'local only'});
    assert.deepEqual(await fs.readFile(file),initial);
    const written=await db.writeTags(id,labels.tagRevision,labels.tagChanges);
    const afterLabels=await fs.readFile(file),a=parts(afterLabels);
    assert.deepEqual(a.packets,before.packets);
    assert.deepEqual(a.blocks.get(6),before.blocks.get(6));
    assert.ok(a.blocks.get(4)[0].includes(Buffer.from('artistlabel=QA 共存')));
    assert.ok(!a.blocks.get(4)[0].includes(Buffer.from('local only')));
    assert.ok(a.blocks.get(4)[0].includes(Buffer.from('4/12')));
    assert.equal(written.fp,row.fp);
    assert.equal(written.tagUndo,true);
    const replacement=run([...art('blue'),'-frames:v','1','-c:v','mjpeg','-f','image2pipe','-']);
    const cover=db.setCover(id,'data:image/jpeg;base64,'+replacement.toString('base64'));
    assert.deepEqual(cover.tagChanges,['cover']);
    const withArt=await db.writeTags(id,cover.tagRevision,['cover'],{imageSize:()=>({width:48,height:48})});
    assert.deepEqual(withArt.tagChanges,[]);
    const after=parts(await fs.readFile(file));
    assert.deepEqual(after.packets,before.packets);
    assert.deepEqual(after.blocks.get(4),a.blocks.get(4));
    assert.ok(after.blocks.get(6)[0].includes(replacement));
    assert.ok(after.blocks.get(6)[0].includes(Buffer.from('Front QA')));
    assert.equal(hash(pcm()),samples);
    assert.equal(db.get(id).fp,await fingerprint(file));
    assert.equal((await db.add(file)).row.id,id);
    const restored=restart();
    const reloaded=restored.page().rows[0];
    assert.equal(reloaded.tagRevision,withArt.tagRevision);
    assert.equal(reloaded.fp,row.fp);
    const reversed=await restored.writeTags(id,reloaded.tagRevision,['undo']);
    assert.equal(reversed.tagUndo,false);
    assert.deepEqual(await fs.readFile(file),afterLabels);
    assert.equal(await fingerprint(file),restored.get(id).fp);
    assert.deepEqual(reversed.tagChanges,['cover']);
    assert.equal(reversed.tags,'local only');
  });
