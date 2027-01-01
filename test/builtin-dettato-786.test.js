'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { registry, installTools } = require('../main/model-packs');
const { select, sources } = require('../main/cuda-wheels');
const { requirements } = require('../main/gpu-track');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

test('release index covers every stage and the wheel', () => {
  const spec=registry.dettato;
  assert.equal(spec.builtin,true);
  assert.equal(spec.components.length,9);
  assert.equal(spec.components.reduce((n,w)=>n+w.size,0),112835037);
  assert.equal(spec.components.filter(w=>w.path.endsWith('.safetensors')).length,4);
  assert.equal(spec.components.filter(w=>w.path.endsWith('.whl')).length,1);
  for (const part of spec.components) assert.match(part.sha256,/^[a-f\d]{64}$/);
});

test('GPU pins are complete and match the legacy and current source routes', () => {
  for (const name of ['cuda','cuda-legacy']) {
    const text = fs.readFileSync(path.resolve(__dirname,'../engine/requirements-gpu-'+name+'.txt'),'utf8');
    const files=select(requirements(text).pins);
    assert.equal(files.length,4);
    for(const w of files) {
      assert.ok(w.expanded>0 && w.size>0);
      assert.match(w.sha256,/^[a-f\d]{64}$/);
      assert.match(w.recordSha256,/^[a-f\d]{64}$/);
      const urls = sources(w,[{torch:'https://red.invalid/cu129'}],'github');
      assert.ok(urls.every(url=>!url.includes('red.invalid')));
      assert.ok(decodeURIComponent(urls[0]).endsWith('/'+w.name));
    }
  }
  assert.throws(()=>select(['torch==2.11.0+unknown']));
});

test('offline read-only installation, same-size corruption and two missing stages repair only the overlay',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'内置 786-'));
  const bundle=path.join(root,'只读 模型');
  const dir=path.join(root,'用户 模型');
  fs.mkdirSync(bundle);
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const files=new Map();
  const components=registry.dettato.components.map((w,i)=>{
    const file=path.join(bundle,w.path);
    const bytes=Buffer.alloc(128+i,i);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,bytes);
    files.set(w.path,bytes);
    return {...w,sha256:hash(file),size:bytes.length};
  });
  const spec={...registry.dettato,components,size:components.reduce((n,w)=>n+w.size,0)};
  const fetched=[];
  const FastDL={checkDiskSpace(){},async downloadMany(jobs) {
    for(const job of jobs) {
      fetched.push(job.label);
      fs.writeFileSync(job.dest,files.get(job.label));
    }
  }};
  const tools=installTools({fs,FastDL,sha256File:hash});
  assert.equal((await tools.inspect(spec,dir,bundle)).bundleBytes,spec.size);
  const [weight,config,wheel]=['.safetensors','.json','.whl'].map(ext=>components.find(w=>w.path.endsWith(ext)));
  fs.writeFileSync(path.join(bundle,weight.path),Buffer.alloc(weight.size,250));
  for (const part of [config,wheel]) fs.unlinkSync(path.join(bundle,part.path));
  for (const part of components.filter(w=>w!==config && w!==wheel))
    fs.chmodSync(path.join(bundle,part.path),0o444);
  assert.equal((await tools.inspect(spec,dir,bundle)).missing.length,3);
  await tools.download(spec,dir,new AbortController(),{},()=>{},'auto',bundle);
  assert.deepEqual(fetched.sort(),[weight,config,wheel].map(w=>w.path).sort());
  assert.notEqual(hash(path.join(bundle,weight.path)),weight.sha256);
  assert.equal(fs.existsSync(path.join(bundle,wheel.path)),false);
  const state=await tools.inspect(spec,dir,bundle);
  assert.ok(state.exists);
  assert.equal(state.files.filter(f=>f.startsWith(dir)).length,3);
});
