'use strict';
// Explicit QA run only. Download into a throwaway profile, then use offline
// and remove each file. No live paths or real app settings.
const {createScenery}=require('../../main/rhythm-scenery');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const assert=require('node:assert/strict');
const fast=require('../../main/fast-download')({fs,path});
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fu-photo-test-'));
let requests=0;
const api=createScenery({cache:()=>dir,fast,task:()=>{
  requests++;
  return {ctrl:new AbortController(),isUserAbort:{aborted:false},done(){},canceled(){},fail(){},progress(){}};
}});
(async()=>{
 const items=(await api.list()).items;
 assert.equal(requests,0);assert.equal(items.length,14);
 let issued=0,failed=0;
 async function run(){
   while(issued<items.length){
     const r=items[issued++];
     try{
       const result=await api.act('install',r.id);
       assert.ok(result.ok,result.error);
       const bytes=await api.act('open',r.id);
       assert.equal(bytes.data.byteLength,r.size);
       assert.ok((await api.act('install',r.id)).cached);
       assert.ok((await api.act('remove',r.id)).ok);
       assert.equal((await api.act('open',r.id)).error,'missing');
       console.log('ok',r.id,r.size);
     } catch(e){failed++;console.error('fail',r.id,e.message);}
   }
 }
 await Promise.all([run(),run()]);
 console.log({requests,failed});
 assert.equal(requests,items.length);assert.equal(failed,0);
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{
 if(path.dirname(dir)===os.tmpdir() && path.basename(dir).startsWith('fu-photo-test-'))fs.rmSync(dir,{recursive:true,force:true});
});
