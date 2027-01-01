'use strict';
// Treat native helpers as code. Only binaries, weights and licence notices
// listed in the shipped lock may enter the model directory.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const inflate=require('node:util').promisify(require('node:zlib').inflateRaw);
const AdmZip=require('adm-zip');
const lock=require('../engine/dettato-native-lock.json');
const {installTree,transaction}=require('./model-install');
const dir='dettato-native';
const cli='dettato_native';
const ids=[cli,'dettato_f16','dettato_f32'];
const members=Object.fromEntries([...Object.entries(lock.files).filter(([k])=>k.endsWith('.exe')),...Object.entries(lock.notices)]);
const parts=Object.entries(members).map(([name,item])=>({...item,path:name}));
const total=parts.reduce((n,f)=>n+f.size,0);
const common={kind:'transcribe',arch:'Dettato.cpp',runtime:'dettato-native'};
const registry={
  [cli]:{...common,id:cli,name:'Dettato.cpp · CPU / Vulkan',type:'native-cli',dest:dir,
    components:parts,downloadable:true,size:total,minSize:total,homepage:lock.source,
    note:'Windows x64 · AVX2 · VC++ x64 · Apache 2.0',
    use:'下载或导入引擎，再选择 F16 或 F32。实验性支持，乐器分轨结果可能不同。'},
};
for(const precision of ['f16','f32']){
  const id='dettato_'+precision;
  const name='dettato-'+precision+'.gguf',entry=lock.files[name];
  registry[id]={...common,id,name:'Dettato.cpp · '+precision.toUpperCase(),dest:path.join(dir,name),
    minSize:entry.size,...entry,downloadable:true,mirrors:[require('./model-sources').cnbReleaseUrl('model-packs-v1',name)],repo:'kobimusic/dettato-gguf',
    note:'kobimusic · GGUF · Apache 2.0',use:'仅供 Dettato.cpp 实验引擎使用，需安装原生引擎包。'};
}
function digest(bytes){return crypto.createHash('sha256').update(bytes).digest('hex');}
function assertFree(active){
  if(ids.some(id=>active.has(id)))throw Error('原生组件正在安装，请稍后重试');
}
function required(variant='cli'){
  const expected={...members};
  if(variant!=='cli'){
    const name='dettato-'+variant+'.gguf';
    if(!['f16','f32'].includes(variant))throw Error('权重无效');
    expected[name]=lock.files[name];
  }
  return Object.entries(expected).map(([name,f])=>({name,...f})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
}
function recover(root){
  for(const v of ['cli','f16','f32'])transaction(root,required(v).map(p=>p.name)).recover();
}
async function install(file,root,{valid,checkDiskSpace,active,signal}){
  assertFree(active);
  signal?.throwIfAborted();
  const st=await fs.promises.lstat(file);
  if(!st.isFile()||st.size>200*1024*1024||path.extname(file).toLowerCase()!=='.zip')
    throw Error('请使用 Dettato.cpp 离线 ZIP 安装包');
  assertFree(active);
  active.add(cli);
  let stage;
  try{
    recover(root);
    const zip=new AdmZip(await fs.promises.readFile(file));
    const entries=zip.getEntries();
    const precision=['f16','f32'].find(p=>zip.getEntry(dir+'/dettato-'+p+'.gguf'))||'cli';
    const files=required(precision),allow=new Map(files.map(f=>[dir+'/'+f.name,f]));
    const need=files.reduce((n,f)=>n+f.size,0);
    const manifest=zip.getEntry(dir+'/manifest.json');
    if(!manifest||manifest.header.size>32*1024||entries.length!==files.length+1)
      throw Error('引擎包缺少许可或清单，未更改现有模型');
    // Never extract paths or trust size/hashes from the external manifest.
    checkDiskSpace(path.join(root,'model'),need);
    fs.mkdirSync(root,{recursive:true});
    stage=await fs.promises.mkdtemp(path.join(root,'.native-stage-'));
    for(const entry of entries){
      if(entry===manifest)continue;
      const spec=allow.get(entry.entryName);
      if(!spec||entry.isDirectory||entry.header.size!==spec.size||entry.header.flags&1||
         ((entry.attr>>>16)&0xf000)===0xa000||![0,8].includes(entry.header.method))
        throw Error('引擎包文件清单不符');
      const packed=entry.getCompressedData();
      const data=entry.header.method===0?packed:await inflate(packed,{maxOutputLength:spec.size});
      if(data.length!==spec.size||digest(data)!==spec.sha256)throw Error('引擎包 SHA-256 不匹配');
      const dest=path.join(stage,spec.name);
      await fs.promises.mkdir(path.dirname(dest),{recursive:true});
      await fs.promises.writeFile(dest,data,{flag:'wx'});
      allow.delete(entry.entryName);
    }
    if(allow.size)throw Error('引擎包不完整');
    signal?.throwIfAborted();
    const size=await installTree(stage,root,{parts:files,validate:valid});
    return {ok:true,model:cli,size,precision};
  }finally{
    active.delete(cli);
    if(stage)await fs.promises.rm(stage,{recursive:true,force:true}).catch(()=>{});
  }
}
async function uninstall(root,{valid,active}){
  assertFree(active);
  active.add(cli);
  try{
    recover(root);
    // A native weight may be shared by subsequent installs. Never remove a
    // sibling directory, a user-modified binary, or the third-party notices.
    for(const spec of parts.filter(f=>f.path.endsWith('.exe'))){
      const file=path.join(root,spec.path);
      if(fs.existsSync(file)&&!await valid(file,spec))throw Error('引擎文件已更改，请手动处理');
    }
    for(const spec of parts.filter(f=>f.path.endsWith('.exe')))await fs.promises.rm(path.join(root,spec.path),{force:true});
    return {ok:true};
  }finally{active.delete(cli);}
}
const asset = {
  name:'dettato-native-win-x64-705b4f2.zip', bytes:14718180,
  hash:'039564c191db8ed6b6264f6b38a9cf7d23320ff3ea4bd4f9a56249908ad8e933',
};
async function download(root,{FastDL,valid,ctrl,guard,report}){
  // The IPC handler holds the native installation lock until commit.
  const sources=require('./download-source');
  const urls=sources.orderUrls(
    sources.cnbRepoReleaseUrl(sources.CNB_MIRROR_REPOS.models,'model-packs-v1',asset.name),
    sources.GH_WEB+'releases/download/dettato-native-705b4f2/'+asset.name);
  const dest=path.join(path.dirname(root),asset.name);
  const notify=p=>report({id:cli,total:asset.bytes,...p});
  FastDL.checkDiskSpace(dest,asset.bytes*2+total);
  await FastDL.downloadFast({urls,dest,ctrl,measureRoutes:true,isUserAbort:guard,expectSize:asset.bytes,
    minSize:asset.bytes,maxSize:asset.bytes,resumeKey:asset.hash,expectedSha256:asset.hash,
    onProgress:p=>notify({host:p.host,transport:p.transport,phase:p.phase,received:p.received,speed:p.phase==='ranked'?0:p.speed,
      percent:Math.min(98,Math.floor((p.received||0)*100/asset.bytes))})});
  ctrl.signal.throwIfAborted();
  notify({phase:'verify',percent:99,received:asset.bytes});
  if(digest(await fs.promises.readFile(dest))!==asset.hash)throw Error('引擎包 SHA-256 不匹配');
  const result=await install(dest,root,{valid,checkDiskSpace:FastDL.checkDiskSpace,active:new Set(),signal:ctrl.signal});
  await fs.promises.unlink(dest).catch(()=>{});
  notify({done:true,received:asset.bytes,percent:100});
  return {...result,path:root};
}
module.exports={registry,dir,cli,ids,install,uninstall,recover,download,asset};
