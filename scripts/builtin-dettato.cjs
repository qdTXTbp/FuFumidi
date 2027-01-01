'use strict';
// Copies only verified, pinned files. A normal build never enables network access.
const path=require('node:path');
const fs=require('node:fs');
const crypto=require('node:crypto');
const assert=require('node:assert/strict');
const {registry,installTools}=require('../main/model-packs');
const {dettato:spec}=registry;
const FastDL=require('../main/fast-download')({fs,path});
const root=path.resolve(__dirname,'..');
const sources=path.resolve(root,'build/notices/dettato');
const target=path.resolve(root,'resources/models/dettato');
const hash=async file=>{
  const state=crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) state.update(chunk);
  return state.digest('hex');
};
const tools=installTools({fs,FastDL,sha256File:hash});
const notices=['LICENSE','NOTICE','cards.json'];
function checkLock(){
  const {cards}=require('../build/notices/dettato/cards.json');
  assert.deepEqual(spec.components.map(({path,size,sha256})=>({path,size,sha256})),require('../engine/dettato-lock.json'));
  assert.equal(spec.components.length,9);
  assert.equal(spec.size,112835037);
  for(const part of spec.components.slice(1)){
    const key=part.path.split('/')[0];
    assert.equal(cards[key].source,part.url.replace('/resolve/','/blob/').replace(/[^/]+$/,'README.md'));
  }
}
async function verify(dir=target){
  checkLock();
  const installed=await tools.inspect(spec,dir);
  if(!installed.exists) throw Error('Dettato 缺件或摘要不符 · '+installed.missing.map(x=>x.path).join(', ')+' · node scripts/builtin-dettato.cjs --download');
  for (const file of notices) assert.equal(await hash(path.join(dir,file)),await hash(path.join(sources,file)),file);
  return installed;
}
async function stage(src,download=false,dir=target) {
  checkLock();
  const tx=require('../main/model-install').transaction(dir,[...spec.components.map(c=>c.path),...notices]);
  tx.checkPaths(); tx.recover();
  const jobs=[];
  for (const part of spec.components) {
    if (await tools.valid(path.join(dir,part.path),part)) continue;
    if(src && await tools.valid(path.join(src,part.path),part))jobs.push(part.path);
  }
  const files=[...jobs,...notices.filter(f=>!fs.existsSync(path.join(dir,f)) ||
    !fs.readFileSync(path.join(dir,f)).equals(fs.readFileSync(path.join(sources,f))))];
  for (const f of files) {
    const dest=path.join(dir,f)+'.pending';
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    const from=path.join(notices.includes(f)?sources:src,f);
    if(fs.lstatSync(dest,{throwIfNoEntry:false})){
      if(await hash(dest)===await hash(from)) continue;
      throw Error('Unexpected pending build file '+f);
    }
    fs.copyFileSync(from,dest,fs.constants.COPYFILE_EXCL);
    assert.equal(await hash(from),await hash(dest));
  }
  if (files.length) tx.commit(files,()=>{});
  if (download) await tools.download(spec,dir,new AbortController(),{},()=>{},'auto');
  return verify(dir);
}
if (require.main===module) {
  const args=process.argv.slice(2);
  const src=args.includes('--source') ? args[args.indexOf('--source')+1] : undefined;
  (args.includes('--check')?verify():stage(src,args.includes('--download'))).then(r=>{
    console.log('Dettato 2.0.1',r.files.length,r.size,'bytes verified');
  }).catch(e=>{console.error(e);process.exitCode=1;});
}
module.exports={verify,stage,checkLock};
