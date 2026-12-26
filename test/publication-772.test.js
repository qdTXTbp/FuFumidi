'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const os=require('node:os');
const fs=require('node:fs/promises');
const path=require('node:path');
const {cleanSpec,Publication,validateWav,safeName}=require('../main/creation-publish');
const hash=b=>createHash('sha256').update(b).digest('hex');
const midi=Buffer.from('4d546864000000060000000101e04d54726b0000000400ff2f00','hex');
const base={allow:true,project:'test',version:'frozen',sourceHash:hash('source'),midiHash:hash(midi),
  name:'作品',region:{first:9,last:12,start:15360,end:23040,from:16,to:24},muted:[],inputs:[],
  stems:0,formats:['midi'],mode:'auto',scene:'midnight',rate:44100,channels:2,bits:16,kbps:192,lufs:0,
  tail:0,gain:1,fps:24,height:360,crf:20,level:6,lanes:6,credit:''};
function setup(t,changes={},deps={}){
  return fs.mkdtemp(path.join(os.tmpdir(),'fufu-release-')).then(async root=>{
    const job=new Publication(root,{...base,...changes},{version:'7.7.2',...deps});
    await job.begin();
    t.after(async()=>{await job.cleanup();await fs.rm(root,{recursive:true,force:true});});
    return job;
  });
}
function packet(kind,data){
  return {op:'put',kind,data,total:data.length,sha256:hash(data),at:0};
}
test('frozen inputs, range, permissions and audio format are validated before starting',()=>{
  for(const bad of [{allow:false},{formats:['../song']},{formats:['level']},{formats:['mp3','mp3']},
    {region:{...base.region,first:20}},{sourceHash:'none'},{formats:['flac'],bits:32},{stems:99999},
    {mode:'../tmp'},{rate:12000},{kbps:'-i'},{formats:['webm'],region:{...base.region,to:90000}}]){
    assert.throws(()=>cleanSpec({...base,...bad}));
  }
  assert.equal(safeName('..'),'FuFumidi');
  assert.equal(safeName('CON'),'FuFumidi');
  assert.throws(()=>validateWav(Buffer.alloc(44),base,44));
});
test('contents are committed once, to a new directory with verified hashes and no absolute paths',async t=>{
  const j=await setup(t,{name:'../../工作区',formats:['midi','daw','mxl']});
  await j.handle(packet('midi',midi));
  await j.handle({op:'archive',kind:'mxl',documents:[Buffer.from('<score-partwise/>')]});
  await j.handle({op:'archive',kind:'daw',documents:[Buffer.from('<Project/>'),Buffer.from('<MetaData/>')]});
  const r=await j.handle({op:'finish'});
  assert.equal(path.dirname(r.path),j.root);
  assert.equal(r.manifest.files.length,3);
  const data=await fs.readFile(path.join(r.path,'manifest.json'));
  assert.equal(hash(data),r.receipt.sha256);
  assert.equal(data.toString().includes(j.root),false);
  for(const f of r.manifest.files)assert.equal(f.sha256,hash(await fs.readFile(path.join(r.path,f.name))));
  const encore=new Publication(j.root,{...base,name:j.spec.name},{version:'7.7.2'});
  await encore.begin();await encore.handle(packet('midi',midi));
  const next=await encore.handle({op:'finish'});
  assert.notEqual(next.path,r.path);
  assert.deepEqual(await fs.readFile(path.join(r.path,'manifest.json')),data);
});
test('missing files, out-of-order writes, forged hashes and modified files never commit',async t=>{
  const j=await setup(t);
  await assert.rejects(j.handle({op:'finish'}),/missing/);
  const start=packet('midi',midi);
  await assert.rejects(j.handle({...start,kind:'../file'}));
  await assert.rejects(j.handle({...start,sha256:hash('arbitrary')}),/checksum/);
  await j.handle({...start,data:midi.subarray(0,12)});
  await assert.rejects(j.handle({...start,at:10,data:midi.subarray(12)}),/alignment/);
  await j.handle({...start,at:12,data:midi.subarray(12)});
  await fs.appendFile(j.jobs.midi,'x');
  await assert.rejects(j.handle({op:'finish'}),/checksum/);
  j.cancel();await j.cleanup();
  assert.deepEqual(await fs.readdir(j.root),[]);
});
test('cancel discards stream without losing adjacent data',async t=>{
  const j=await setup(t);
  await fs.writeFile(path.join(j.root,'keep'),'input');
  await j.handle({...packet('midi',midi),data:midi.subarray(0,12)});
  j.cancel();await assert.rejects(j.handle({op:'finish'}),/canceled/);
  await j.cleanup();
  assert.deepEqual(await fs.readdir(j.root),['keep']);
});
