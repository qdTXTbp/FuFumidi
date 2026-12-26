import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import scenery from '../../main/rhythm-scenery.js';
import photos from '../../main/rhythm-scenery-catalog.js';
async function setup(t,download) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'fu-scenery-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const bytes=Buffer.from([255,216,9,10,12,255,217]);
  const entries=[{...photos[0],id:'fjord',size:bytes.length,hash:createHash('sha256').update(bytes).digest('hex')}];
  const state={downloads:0,links:[],failed:0,canceled:0};
  const api=scenery.createScenery({entries,cache:()=>root,external:url=>state.links.push(url),
    fast:{downloadBuffer:async options=>{state.downloads++;assert.equal(options.maxBytes,bytes.length);
      return download?download(options):{ok:true,bytes};}},
    task:()=>({ctrl:new AbortController(),isUserAbort:{},done(){},progress(){},
      canceled(){state.canceled++;},fail(){state.failed++;}})});
  return {api,state,bytes,root,target:path.join(root,'rhythm-scenes','fjord.jpg')};
}
test('Offline scene directory lists only real external references with unique content',()=>{
  assert.equal(photos.length,14);assert.equal(new Set(photos.map(p=>p.region)).size,7);
  assert.equal(new Set(photos.map(p=>p.hash)).size,14);
  for(const r of photos){
    assert.equal(new URL(r.url).hostname,'www.goodfreephotos.com');
    assert.ok(r.by && r.width>r.height && r.width*r.height<30e6 && r.size>1024);
  }
});
test('No implicit downloads, no arbitrary URLs, offline re-use and cache deletion',async t=>{
  const {api,state,bytes,root}=await setup(t);
  assert.ok(!(await api.list()).items[0].installed);
  assert.equal((await api.act('open','fjord')).error,'missing');
  for(const id of ['../escape','https://example.invalid','__proto__',{}])assert.equal((await api.act('install',id)).ok,false);
  assert.equal(state.downloads,0);assert.deepEqual(await fs.readdir(root),[]);
  assert.ok((await api.act('install','fjord')).ok);
  assert.ok((await api.list()).items[0].installed);
  assert.ok((await api.act('install','fjord')).cached);
  assert.deepEqual(Buffer.from((await api.act('open','fjord')).data),bytes);
  assert.ok((await api.act('source','fjord')).ok);
  assert.deepEqual(state.links,[photos[0].page]);assert.equal(state.downloads,1);
  assert.ok((await api.act('remove','fjord')).ok);
  assert.ok(!(await api.list()).items[0].installed);
});
test('Corrupt bytes are never rendered and partial responses leave no cache',async t=>{
  const {api,root,state}=await setup(t,async()=>({ok:true,bytes:Buffer.alloc(7)}));
  assert.equal((await api.act('install','fjord')).error,'badHash');
  assert.equal(state.failed,1);
  assert.deepEqual(await fs.readdir(path.join(root,'rhythm-scenes')),[]);
  const good=await setup(t);await good.api.act('install','fjord');
  await fs.writeFile(good.target,Buffer.alloc(7));
  assert.equal((await good.api.act('open','fjord')).error,'badHash');
  await good.api.act('install','fjord');
  assert.equal(good.state.downloads,2);
});
test('Abort one scene, block overlapping work and reject linked storage',async t=>{
  let start;
  const launched=new Promise(resolve=>{start=resolve;});
  const {api,state,root}=await setup(t,({ctrl})=>new Promise((_,reject)=>{
    ctrl.signal.addEventListener('abort',()=>reject(Error('stop')),{once:true});start();
  }));
  const pending=api.act('install','fjord');await launched;
  assert.equal((await api.act('remove','fjord')).error,'busy');
  assert.ok((await api.act('cancel','fjord')).ok);
  assert.equal((await pending).error,'canceled');assert.equal(state.canceled,1);
  const dest=path.join(root,'rhythm-scenes'),other=path.join(root,'elsewhere');
  await fs.rmdir(dest);await fs.mkdir(other);await fs.symlink(other,dest,'junction');
  assert.equal((await api.list()).error,'unsafe');
  assert.equal((await api.act('remove','fjord')).error,'unsafe');
});
