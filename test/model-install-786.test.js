'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'), fs=require('node:fs'), os=require('node:os');
const {transaction,installTree}=require('../main/model-install');
const {createHash}=require('node:crypto');

function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fufumidi-tx-786-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const target=path.join(dir,'model');
  const extracted=path.join(dir,'test-extracted');
  for(const d of [target,extracted])fs.mkdirSync(d);
  for(const f of ['a','b']){
    fs.writeFileSync(path.join(target,f),'old-'+f);
    fs.writeFileSync(path.join(extracted,f),'new-'+f);
  }
  const expect=(version)=>{for(const f of ['a','b'])assert.equal(fs.readFileSync(path.join(target,f),'utf8'),version+'-'+f);};
  return {dir,target,extracted,expect};
}
test('transaction rolls back on cancellation between individual model replacements',async t=>{
  const {target,extracted,expect}=fixture(t);
  fs.writeFileSync(path.join(target,'user.txt'),'keep');
  let i=0;
  await assert.rejects(installTree(extracted,target,{check:()=>{if(++i===5)throw Error('cancel');}}),/cancel/);
  expect('old');
  assert.deepEqual(fs.readdirSync(target).sort(),['a','b','user.txt']);
});
test('after a process exit, roll back an incomplete installation and keep reusable downloads',t=>{
  const {target,expect}=fixture(t);
  fs.renameSync(path.join(target,'a'),path.join(target,'a.fufu-backup'));
  fs.writeFileSync(path.join(target,'a'),'unconfirmed');
  const key=createHash('sha256').update('["a","b"]').digest('hex').slice(0,20);
  fs.writeFileSync(path.join(target,'.install-'+key+'.json'),JSON.stringify({committed:false,rows:[{index:0,had:true},{index:1,had:true}]}));
  transaction(target,['a','b']).recover();
  expect('old');
  assert.equal(fs.readFileSync(path.join(target,'a.pending'),'utf8'),'unconfirmed');
});
test('archive manifest rejects incomplete sets and modified configs without touching the installed copy',async t=>{
  const {target,extracted,expect}=fixture(t);
  await assert.rejects(installTree(extracted,target,{parts:[{name:'a'}]}),/清单/);
  await assert.rejects(installTree(extracted,target,{parts:[{name:'a'},{name:'b'}],validate:async(_,f)=>f.name!=='b'}),/校验/);
  expect('old');
});
test('reject ambiguous names, nested links and writes into multiply-linked staging files',async t=>{
  const {dir,target,extracted,expect}=fixture(t);
  for(const paths of [['a','a.pending'],['a','A'],['../escape'],['a','a.fufu-backup']])assert.throws(()=>transaction(target,paths));
  const keep=path.join(dir,'personal');
  fs.writeFileSync(keep,'keep');fs.linkSync(keep,path.join(target,'a.pending'));
  await assert.rejects(installTree(extracted,target),/冲突/);expect('old');
  assert.equal(fs.readFileSync(keep,'utf8'),'keep');
  fs.symlinkSync(dir,path.join(target,'nested'),'junction');
  assert.throws(()=>transaction(target,['nested/personal']).checkPaths(),/链接/);
});
test('completed import changes only manifest files',async t=>{
  const {target,extracted,expect}=fixture(t);
  fs.writeFileSync(path.join(target,'user.txt'),'keep');
  assert.equal(await installTree(extracted,target),10);expect('new');
  assert.equal(fs.readFileSync(path.join(target,'user.txt'),'utf8'),'keep');
  assert.deepEqual(fs.readdirSync(target).sort(),['a','b','user.txt']);
});

test('a lock after the first replacement restores both files and permits retry',async t=>{
  const {target,extracted,expect}=fixture(t);
  const move=fs.renameSync;
  let injected=false;
  const mock=t.mock.method(fs,'renameSync',(source,dest)=>{
    if (!injected && dest===path.join(target,'b') && source!==dest+'.fufu-backup'){
      injected=true;
      throw Object.assign(Error('file in use'),{code:'EPERM'});
    }
    return move(source,dest);
  });
  await assert.rejects(installTree(extracted,target),e=>e.code==='EPERM');
  assert.ok(injected);
  expect('old');
  assert.deepEqual(fs.readdirSync(target).sort(),['a','b']);
  mock.mock.restore();
  for(const name of ['a','b'])fs.writeFileSync(path.join(extracted,name),'new-'+name);
  await installTree(extracted,target);
  expect('new');
});

test('cross-volume staging rejects ENOSPC and removes a partially copied task file',async t=>{
  const {target,extracted,expect}=fixture(t);
  const pending=path.join(target,'a.pending');
  fs.writeFileSync(pending,'unrelated');
  t.mock.method(fs.promises,'rename',async()=>{throw Object.assign(Error('cross-volume'),{code:'EXDEV'});});
  const stats=t.mock.method(fs,'statfsSync',()=>({bsize:1,bavail:2}));
  await assert.rejects(installTree(extracted,target),e=>e.code==='ENOSPC');
  expect('old');
  stats.mock.restore();
  const copy=t.mock.method(fs.promises,'copyFile',async(_from,to)=>{
    fs.writeFileSync(to,'partial');
    throw Object.assign(Error('no space'),{code:'ENOSPC'});
  });
  await assert.rejects(installTree(extracted,target),e=>e.code==='ENOSPC');
  expect('old');
  assert.deepEqual(fs.readdirSync(target).sort(),['a','a.pending','b']);
  copy.mock.restore();
  await installTree(extracted,target);
  expect('new');
  assert.equal(fs.readFileSync(pending,'utf8'),'unrelated');
});

test('restart during staging cleans only the interrupted task, then a retry commits',async t=>{
  const {target,extracted,expect}=fixture(t);
  const stage=transaction(target,['a','b']).prepareTree();
  fs.writeFileSync(stage.pathAt(0),'partial');
  fs.writeFileSync(path.join(target,'a.pending'),'user');
  transaction(target,['a','b']).recover();
  expect('old');
  assert.equal(fs.existsSync(path.dirname(stage.pathAt(0))),false);
  assert.equal(fs.readFileSync(path.join(target,'a.pending'),'utf8'),'user');
  await installTree(extracted,target);
  expect('new');
});

test('a staging journal cannot reference another folder, and duplicate commits are rejected',t=>{
  const {target,expect}=fixture(t);
  const tx=transaction(target,['a','b']);
  fs.writeFileSync(path.join(target,'a.pending'),'candidate');
  assert.throws(()=>tx.commit(['a','a']),/重复/);
  const key=createHash('sha256').update('["a","b"]').digest('hex').slice(0,20);
  fs.writeFileSync(path.join(target,'.install-'+key+'.json'),JSON.stringify({
    stage:'../personal',preparing:true,committed:false,rows:[{index:0,had:true}],
  }));
  assert.throws(()=>tx.recover(),/暂存记录异常/);
  expect('old');
});
