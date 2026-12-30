'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const {createHash}=require('node:crypto');
const {createReadStream}=require('node:fs');
const {modelFile,readConfig,resolveVocoder,compatible}=require('./singing-resources');
const {writeReceipt}=require('./diffsinger-library');
const {inside,localPath,check,entry}=require('./diffsinger-studio-paths');
const {runStudio}=require('./diffsinger-studio-run');

const receiptName='studio-manifest.json';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const hashPattern=/^[a-f0-9]{64}$/;
const isSafeSegment=s=>typeof s==='string' && s.length>0 && s.length<=180 && s.trim()===s &&
  !/[\\/\x00-\x1f:*?"<>|]/.test(s) && !/^[.]|[.]$|^(?:aux|prn|nul|com\d|lpt\d|con)(?:\.|$)/i.test(s);
async function regular(root,part) {
  const segments=part.split('/');
  check(segments.length<=5 && segments.every(isSafeSegment),'UNSAFE_BANK_PATH',part);
  const file=path.join(root,...segments);
  const st=await fs.lstat(file);
  check(st.isFile() && path.relative(file,await fs.realpath(file))==='','UNSAFE_BANK_PATH',part);
  return {file,size:st.size};
}
async function hashFile(file,signal) {
  const sha=createHash('sha256');
  for await(const block of createReadStream(file,{highWaterMark:1024**2,signal})) sha.update(block);
  return sha.digest('hex');
}
async function manifest(root) {
  const {file,size}=await regular(root,receiptName);
  check(size>0 && size<=2*1024**2,'BAD_MANIFEST');
  const bytes=await fs.readFile(file);
  const data=JSON.parse(bytes.toString('utf8'));
  check(data?.diagnostic!==true,'DIAGNOSTIC_ONLY');
  check(data?.schema===1 && data.kind==='acoustic' && data.diagnostic===false &&
    typeof data.origin==='string' && data.origin.trim() && hashPattern.test(data.sourceVersion) &&
    hashPattern.test(data.dataset) && data.files && typeof data.files==='object' &&
    data.models?.acoustic && hashPattern.test(data.models.acoustic.sha256) &&
    hashPattern.test(data.models.acoustic.fingerprint) && hashPattern.test(data.vocoder?.sha256),'BAD_MANIFEST');
  return {data,fingerprint:digest(bytes),bytes};
}
async function reviewStudioBank({request},result) {
  check(['train','export','validate'].includes(request.action),'UNVERIFIED');
  check(!request.smoke && !result.summary?.warnings?.includes('diagnostics_only'),'DIAGNOSTIC_ONLY');
  check(result.ok && result.summary?.verified===true && result.output,'UNVERIFIED');
  const source=localPath(result.output);
  check(path.relative(source,await fs.realpath(source))==='','UNSAFE_BANK_PATH');
  if(request.action==='validate') check(request.bank===source,'BANK_MISMATCH');
  else check(path.dirname(source)===path.join(request.workspace,'exports'),'UNSAFE_BANK_PATH');
  const {data,fingerprint}=await manifest(source);
  check(data.language===request.language && data.files['dsconfig.yaml'] && data.files['dsdur/dsconfig.yaml'],'BANK_MISMATCH');
  return {source,fingerprint};
}

// Copy only files from the training manifest. A directory chosen by the
// renderer must never bring a receipt, arbitrary programs or symlinks along.
async function assets(source,data) {
  const list=Object.entries(data.files),seen=new Set();
  check(list.length>0 && list.length<=2048,'BAD_MANIFEST');
  const result=[];
  for(const [part,hash] of list) {
    check(/\.(?:onnx|yaml|yml|json|txt|emb|bin)$/i.test(part) && part!==receiptName &&
      !seen.has(part.toLowerCase()) && hashPattern.test(hash),'BAD_MANIFEST',part);
    seen.add(part.toLowerCase());
    const {file,size}=await regular(source,part);
    result.push({part,hash,file,size});
  }
  return result;
}

function checkConfig(stage,data) {
  const lang=data.language;
  const configs=[['',['acoustic','phonemes']],['dsdur/',['linguistic','dur','phonemes']]];
  for(const [prefix,role] of [['dspitch/','pitch'],['dsvariance/','variance']]) {
    if (Object.keys(data.files).some(name=>name.startsWith(prefix))) {
      check(Object.hasOwn(data.files,prefix+'dsconfig.yaml'),'MISSING_ASSET',prefix);
      configs.push([prefix,['linguistic',role,'phonemes']]);
    }
  }
  for(const [prefix,required] of configs) {
    const cfg=readConfig(path.join(stage,prefix,'dsconfig.yaml'));
    check(cfg && required.every(k=>cfg[k]),'INVALID_CONFIG',prefix+'dsconfig.yaml');
    for(const key of [...required,'languages']) {
      const file=cfg[key];
      if(file) check(typeof file==='string' && Object.hasOwn(data.files,prefix+file),'MISSING_ASSET',key);
    }
    if(cfg.speakers) check(Array.isArray(cfg.speakers) &&
      cfg.speakers.every(name=>isSafeSegment(name)),'INVALID_CONFIG','speakers');
  }
  check(Object.hasOwn(data.files,'dictionary-'+lang+'.txt') ||
    Object.hasOwn(data.files,'dsdict-'+lang+'.yaml'),'MISSING_DICTIONARY');
}

async function runtimeVocoder(Paths,stage,data,signal) {
  const resolved=resolveVocoder(Paths.diffsingerRoot(),stage);
  const target=resolved || path.join(stage,'dsvocoder');
  const folder=(await fs.stat(target).catch(()=>null))?.isFile() ? path.dirname(target) : target;
  const model=modelFile(folder,'vocoder.yaml');
  const profile=readConfig(path.join(folder,'vocoder.yaml'));
  const acoustic=readConfig(path.join(stage,'dsconfig.yaml'));
  // Never silently substitute a different vocoder, even one with identical
  // mel parameters. The runtime must see the actual model used during export.
  check(model && profile && acoustic && compatible(acoustic,profile) &&
    await hashFile(model,signal)===data.vocoder.sha256,'VOCODER_NOT_INSTALLED');
  return folder;
}

async function vacant(file) {
  try { await fs.lstat(file); }
  catch(e) { if(e.code==='ENOENT') return; throw e; }
  check(false,'BANK_EXISTS');
}

// No in-place upgrade. A failed validation leaves all installed singers
// untouched. If post-publish checks fail, retire only this exact inode.
async function publish(stage,target,verify) {
  const before=await fs.lstat(stage);
  await vacant(target);
  await fs.rename(stage,target);
  try { await verify(target); }
  catch(error) {
    const current=await fs.lstat(target);
    check(before.ino===current.ino && before.dev===current.dev && current.isDirectory(),'ROLLBACK_CONFLICT');
    await fs.rename(target,stage);
    throw error;
  }
}

async function installStudioBank(services,prior,name,task,notify) {
  check(isSafeSegment(name),'BAD_BANK_NAME');
  const {signal}=task.control;
  const {source,fingerprint}=prior.receipt;
  const {data,bytes,fingerprint:now}=await manifest(source);
  check(now===fingerprint,'BANK_CHANGED');
  const root=localPath(await fs.realpath(services.Paths.diffsingerVoicebanksDir()));
  const target=path.join(root,name);
  check(path.dirname(target)===root && !inside(source,target),'BAD_BANK_NAME');
  await vacant(target);
  const list=await assets(source,data);
  const total=list.reduce((sum,item)=>sum+item.size,bytes.length);
  const space=await fs.statfs(root);
  check(Number.isSafeInteger(total) && total+64*1024**2<space.bsize*space.bavail,'NO_SPACE');
  const stage=await fs.mkdtemp(path.join(root,'.studio-'));
  let done=0,published=false;
  const created=await fs.lstat(stage);
  try {
    for(const item of list) {
      signal.throwIfAborted();
      notify({stage:'install',done,total,message:item.part});
      const dest=path.join(stage,item.part);
      await fs.mkdir(path.dirname(dest),{recursive:true});
      await fs.copyFile(item.file,dest,fs.constants.COPYFILE_EXCL);
      check(await hashFile(dest,signal)===item.hash,'HASH_MISMATCH',item.part);
      done+=item.size;
    }
    await fs.writeFile(path.join(stage,receiptName),bytes,{flag:'wx'});
    checkConfig(stage,data);
    const vocoder=await runtimeVocoder(services.Paths,stage,data,signal);
    writeReceipt(stage,'import');
    // Verify the staged copy with the application interpreter and engine,
    // independently of the user's training venv. No model is published yet.
    const runtime=services.runtime();
    await entry('python',runtime.python);
    const result=await runStudio(services,{...runtime,request:{
      action:'validate',bank:stage,language:data.language,workspace:prior.config.request.workspace,
      vocoder,device:'cpu',
    }},signal,notify);
    if (!result.ok) return result;
    check(result.summary?.verified && result.summary.samples>0 && result.summary.peak>0,'UNVERIFIED');
    signal.throwIfAborted();
    await publish(stage,target,async dir=>{
      check((await manifest(dir)).fingerprint===fingerprint,'BANK_CHANGED');
      checkConfig(dir,data);
      signal.throwIfAborted();
    });
    published=true;
    task.committing=true;
    return {...result,stage:'install',output:target,summary:{...result.summary,installed:true,bytes:total}};
  } finally {
    if(!published && path.dirname(stage)===root && /^\.studio-[\w-]{6}$/.test(path.basename(stage))) {
      const current=await fs.lstat(stage).catch(()=>null);
      if(current?.isDirectory() && current.ino===created.ino && current.dev===created.dev)
        await fs.rm(stage,{recursive:true,force:true,maxRetries:3});
    }
  }
}

module.exports={reviewStudioBank,installStudioBank,publish};
