import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, readdir, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { PageWriter } from '../../main/score-stream.js';

const base={width:100,height:150,bytes:deflateSync(Buffer.alloc(45000,8))};
for(const condition of ['cancel','gap','short','damaged','changed','blank','size','count']){
  test('P04 / P05 · preserve target: '+condition,async t=>{
    const dir=await mkdtemp(join(tmpdir(),'乐谱 测试-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const file=join(dir,'旧 文档.pdf');
    await writeFile(file,'existing');
    const j=new PageWriter(file,'pdf',2,'immutable');
    await j.start();
    try{
      await j.append({...base,index:1});
      await assert.rejects(async()=>{
        if(condition==='cancel') j.cancel=true;
        if(condition==='short')return j.seal();
        if(condition==='gap')return j.append({...base,index:3});
        if(condition==='blank')return j.append({...base,index:2,bytes:deflateSync(Buffer.alloc(45000,255))});
        if(condition==='size')return j.append({...base,index:2,height:149});
        await j.append({...base,index:2});
        await j.seal();
        if(condition==='damaged')await truncate(j.temp,12);
        if(condition==='changed')await writeFile(file,'more recent output');
        await j.publish(condition==='count'?1:2);
      });
    } finally {await j.discard();}
    assert.equal(await readFile(file,'utf8'),condition==='changed'?'more recent output':'existing');
    assert.deepEqual(await readdir(dir),['旧 文档.pdf']);
  });
}
