'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const { register, fabricRoot, listLocal, exportProfile }=require('../main/gpt-voices');
const { registry, profiles }=require('../main/gpt-packs');

function temp(t){
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'fufu-gsv-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  return folder;
}
function put(file,data='data'){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,data);
}
test('Fabric discovery reads metadata only, separates missing files and rejects paths in place of handles',async t=>{
  const root=temp(t), roles=path.join(root,'User_Data','characters');
  put(path.join(roles,'sample','models','gpt.ckpt'));
  put(path.join(roles,'sample','config.json'),JSON.stringify({name:'Studio',language:'zh',version:'v4',
    weight_info:{sovits:{lora:true}},reference_prompt:'private',lists:[{file:'../../other.wav'}]}));
  put(path.join(roles,'old','models','sovits.pth'));
  put(path.join(roles,'old','config.json'),'{');
  put(path.join(root,'outside','models','sovits.pth'));
  fs.symlinkSync(path.join(root,'outside'),path.join(roles,'linked'),'junction');
  assert.equal(fabricRoot(root),roles);
  assert.equal(fabricRoot('relative'),null);
  assert.equal(listLocal(roles).length,2);
  const handlers={}, revealed=[];
  register({ipcMain:{handle(k,f){handlers[k]=f;}},app:{getPath(){return root;}},shell:{showItemInFolder(v){revealed.push(v);}},
    modelsDir:()=>root,dialog:{showOpenDialog:async()=>({filePaths:[root]})}});
  const result=await handlers['gpt:voices']({},true);
  const voice=result.voices.find(v=>v.name==='Studio');
  assert.equal(voice.lora,true);
  assert.deepEqual(voice.missing,['SoVITS']);
  assert.equal(JSON.stringify(result).includes('private'),false);
  assert.equal(JSON.stringify(result).includes('other.wav'),false);
  assert.equal('dir' in voice,false);
  assert.equal(await handlers['gpt:reveal']({},root),false);
  assert.equal(await handlers['gpt:reveal']({},voice.key),true);
  assert.deepEqual(revealed,[path.join(roles,'sample')]);
  assert.equal((await handlers['gpt:export']({},'constructor')).ok,false);
});
test('the six upstream profiles use shared assets and separate V4/V5 vocoders',()=>{
  const files=version=>profiles[version].flatMap(id=>registry[id].components.map(s=>s.path));
  assert.equal(Object.keys(profiles).length,6);
  assert.equal(Object.keys(registry).length,10);
  assert.ok(files('v2').some(s=>s.endsWith('s2G2333k.pth')));
  assert.ok(files('v2ProPlus').some(s=>s.includes('eres2net')));
  assert.ok(files('v5turbo').includes('gsv-v5-pretrained/vocoder.pth'));
  assert.ok(!files('v5turbo').includes('gsv-v4-pretrained/vocoder.pth'));
  assert.ok(files('v4').includes('s1v3.ckpt'));
  assert.ok(files('v5dev').includes('gsv-v5-pretrained/s2Gv5dev.pth'));
  assert.ok(!files('v5dev').includes('gsv-v5-pretrained/s2Gv5turbo.pth'));
  assert.deepEqual(profiles.v5dev.filter(p=>profiles.v5turbo.includes(p)),['gsv_text','gsv_base','gsv_vocoder5']);
  for(const p of Object.keys(profiles)){
    assert.equal(files(p).length,new Set(files(p)).size);
    assert.ok(files(p).some(s=>s.endsWith('.ckpt')));
    assert.ok(files(p).some(s=>s.includes('chinese-hubert')));
  }
});
test('export uses the upstream layout, validates every copy, never replaces existing directories',async t=>{
  const root=temp(t), out=temp(t);
  const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  await assert.rejects(exportProfile('v4',root,out,hash),/补齐/);
  for(const id of profiles.v4){
    const spec=registry[id];
    const saved=spec.components;
    t.after(()=>{spec.components=saved;});
    spec.components=saved.map(part=>{
      const src=path.join(root,spec.dest,part.path);
      put(src);
      return {...part,size:4,sha256:hash(src)};
    });
  }
  await assert.rejects(exportProfile('v4',root,out,async()=>'bad'),/校验/);
  assert.deepEqual(fs.readdirSync(out),[]);
  const folder=await exportProfile('v4',root,out,hash);
  assert.equal(fs.readFileSync(path.join(folder,'GPT_SoVITS/pretrained_models/gsv-v4-pretrained/s2Gv4.pth'),'utf8'),'data');
  await assert.rejects(exportProfile('v4',root,out,hash),/同名/);
});

test('GPT downloads preserve the pinned revision on both hosts and never accept a tampered mirror file', async t=>{
  const root=temp(t);
  const tools=require('../main/model-packs');
  const { packAssetName }=require('../main/model-sources');
  const part=registry.gsv_v2.components[0];
  const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const urls=[];
  // 自托管模型仓库双端（国内 CNB → 国外 GitHub + 镜像）排在前面，HF 双主机保持固定 revision 垫后
  const selfHosts=['cnb.cool','github.com','gh.jasonzeng.dev','ghfast.top','gh-proxy.com','ghproxy.net','hub.gitmirror.com','raw.gitmirror.com'];
  const asset=encodeURIComponent(packAssetName('gsv_v2',part.path));
  const FastDL={
    checkDiskSpace(){},
    async downloadMany(items, opts) {
      assert.equal(items.length,1);
      const job=items[0];
      assert.deepEqual(job.urls.map(u=>new URL(u).hostname),opts.hostRank);
      const hosted=job.urls.slice(0,selfHosts.length);
      assert.deepEqual(hosted.map(u=>new URL(u).hostname),selfHosts);
      assert.ok(hosted.every(u=>new URL(u).pathname.endsWith('/model-packs-v1/'+asset)));
      assert.ok(job.urls.slice(selfHosts.length).every(u=>new URL(u).pathname===new URL(part.url).pathname));
      urls.push(opts.hostRank);
      put(job.dest,urls.length===1?'fail':'data');
    },
  };
  const tmp=tools.installTools({fs, FastDL, sha256File:hash});
  const spec={...registry.gsv_v2, size:4, components:[{...part,size:4,
    sha256:crypto.createHash('sha256').update('data').digest('hex')}]};
  const options=[spec,root,new AbortController(),{},()=>{}];
  await assert.rejects(tmp.download(...options), /校验/);
  assert.equal(fs.existsSync(path.join(root,part.path)),false);
  await tmp.download(...options,'huggingface');
  assert.deepEqual(urls,[
    [...selfHosts,'hf-mirror.com','huggingface.co'],
    [...selfHosts,'huggingface.co','hf-mirror.com'],
  ]);
  assert.equal((await tmp.inspect(spec,root)).exists,true);
});
