'use strict';
// Offline, read-only. Store the receipt OUTSIDE the application or repository.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const asar=require('@electron/asar');
const {verify}=require('./builtin-dettato.cjs');
const policy=require('./runtime-policy786.cjs');
const {violation}=policy;
function group(name){
  if(name.startsWith('resources/python/')) return 'python';
  if(name.startsWith('resources/models/'))return 'models';
  if(name.startsWith('resources/app.asar.unpacked/engine/diffsinger/studio/'))return 'training';
  if(/\/(soundfonts|g2p|fonts)\//i.test(name))return 'soundfonts-fonts';
  if(name==='resources/app.asar')return 'asar';
  if(name.startsWith('resources/app.asar.unpacked/'))return 'unpacked-app';
  if(name.startsWith('resources/'))return 'extra-resources';
  return 'electron';
}
function hashBuffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function inspectAsar(archive, ledger, violations) {
  const actual = new Map(ledger.map(r=>[r.name,r]));
  const packed = [], source = new Map(), totals = {};
  const required = new Set(['main/update-transaction.js','main/update-offline.js','main/update-offline-lock.json',
    'main/update-transaction.ps1','engine/dettato-lock.json','engine/dettato_native.py',
    'engine/dettato-native-lock.json','engine/engine_dettato.py','engine/engine_piano_onnx.py',
    'engine/transcribe_migration.py','engine/gpu_wheels.py','engine/engine_transkun.py','main.js','preload.js',
    'renderer/dist/index.html','runtime-requirements.json']);
  const names=asar.listPackage(archive).map(n=>n.replace(/\\/g,'/').replace(/^\/+/,''));
  const version=JSON.parse(asar.extractFile(archive,'package.json')).version;
  for (const name of names) {
    const key=path.normalize(name);
    const entry=asar.statFile(archive,key,false);
    if (entry.files) continue;
    if (entry.link || !policy.appName(name) || name.split('/').includes('..') || typeof entry.size!=='number') {
      violations.push(['asar/'+name,'unapproved application entry']);
      continue;
    }
    let sha256;
    if (entry.unpacked) {
      const rel='resources/app.asar.unpacked/'+name;
      const row=actual.get(rel);
      if(!row || row.bytes!==entry.size) {
        violations.push([name,'unpacked entry missing or size changed']);
        continue;
      }
      sha256=row.sha256;
      source.set(rel,true);
    } else {
      const reason=violation(name);
      if(reason)violations.push(['asar/'+name,reason]);
      sha256=hashBuffer(asar.extractFile(archive,key));
      const category=name.startsWith('plugins/')?'plugins':name.startsWith('renderer/dist/')?'ui':
        name.startsWith('node_modules/')?'node-dependencies':name.startsWith('engine/')?'engine':'application';
      totals[category]=(totals[category]||0)+entry.size;
      packed.push({name:'asar/'+name,bytes:entry.size,sha256,category});
    }
    if (entry.integrity && (entry.integrity.algorithm!=='SHA256' || entry.integrity.hash!==sha256))
      violations.push([name,'ASAR integrity mismatch']);
    if (required.delete(name) && (!entry.size ||
      (!name.startsWith('renderer/dist/') && name !== 'main.js' && name !== 'preload.js' &&
      sha256!==hashBuffer(fs.readFileSync(path.resolve(__dirname,'..',name)))))) {
      violations.push([name,'empty file or source mismatch']);
    }
  }
  for(const name of required)violations.push([name,'missing ASAR application file']);
  for(const row of ledger)if(row.name.startsWith('resources/app.asar.unpacked/')&&!source.has(row.name))
    violations.push([row.name,'orphaned unpacked file']);
  return {version,asarEntries:names.length,packed,asarTotals:totals};
}

function duplicateReport(rows,violations) {
  const seen=new Map(),duplicates=[];
  for(const row of rows.filter(r=>r.bytes>=1024**2||policy.pinned.has(r.name)&&/\.(?:onnx|pt|pth|sf2|safetensors|zip|whl)$/i.test(r.name))) {
    const prev=seen.get(row.sha256);
    if (prev) {
      duplicates.push([row.name,prev.name,row.bytes]);
      violations.push([row.name,'duplicate of '+prev.name]);
    } else seen.set(row.sha256,row);
  }
  return duplicates;
}
function diffReport(ledger,base,bytes,total) {
  const old=new Map(base.ledger.map(f=>[f.name,f]));
  const removed=new Set(old.keys()), previous=Object.keys(base.total);
  let changed=0,detAdded=0;
  for(const f of ledger) {
    removed.delete(f.name);
    if(old.get(f.name)?.sha256!==f.sha256) {
      changed+=f.bytes;
      if(f.name.startsWith('resources/models/dettato/'))detAdded+=f.bytes;
    }
  }
  const removedFiles=[...removed].map(k=>old.get(k));
  const digests=new Set(ledger.map(r=>r.sha256));
  // Evidence for human review only. A path disappearing from a new package
  // proves neither that the installed file is ours nor that rollback is over.
  const retiredReviewOnly=removedFiles.filter(r=>
    /^resources\/(?:app\.asar\.unpacked\/engine\/(?:basic_stream|engine_basic)\.py|models\/basic_pitch_quant\.onnx|python\/Lib\/site-packages\/(?:basic_pitch|basic_pitch-0\.4\.0\.dist-info)\/.+)$/.test(r.name) &&
    !r.name.includes('__pycache__/') && !r.name.includes('..') &&
    !digests.has(r.sha256)).map(({name,sha256,bytes})=>({name,sha256,bytes}));
  return {base:base.version,netBytes:bytes-base.bytes,changedUncompressedBytes:changed,
    retiredReviewOnly,retiredReviewBytes:retiredReviewOnly.reduce((n,r)=>n+r.bytes,0),
    dettatoAddedBytes:detAdded,removedBytes:removedFiles.reduce((n,r)=>n+r.bytes,0),
    retainedSingleCopyBytes:removedFiles.filter(r=>r.bytes>=1024**2&&digests.has(r.sha256)).reduce((n,r)=>n+r.bytes,0),
    byCategory:Object.fromEntries([...new Set([...previous,...Object.keys(total)])].map(k=>[k,(total[k]||0)-(base.total[k]||0)]))};
}

async function hashFile(file){
  const hash=crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function audit(root,{baseline=false,installer,compare,portable,kachina,full,deltaZip}={}){
  if(!fs.lstatSync(root).isDirectory()||path.relative(fs.realpathSync(root),path.resolve(root)))throw Error('Linked or invalid package root');
  const ledger=[],violations=[],total={},refs=new Map();
  let bytes=0;
  const file=rel=>path.join(root,rel);
  function walk(rel=''){
    for(const ent of fs.readdirSync(file(rel),{withFileTypes:true})){
      const name=rel?rel+'/'+ent.name:ent.name;
      if(ent.isDirectory()&&!ent.isSymbolicLink())walk(name);
      else if(ent.isFile())ledger.push({name});
      else throw Error('Unexpected link: '+name);
    }
  }
  walk();
  ledger.sort((a,b)=>a.name.localeCompare(b.name,'en'));
  let cursor=0;
  await Promise.all(Array.from({length:4},async()=>{
    while(cursor<ledger.length){
      const row=ledger[cursor++], f=file(row.name),st=fs.lstatSync(f);
      const id=[st.dev,st.ino,st.size].join(':');
      if(!refs.has(id))refs.set(id,hashFile(f));
      row.sha256=await refs.get(id);
      const end=fs.lstatSync(f);
      if(end.mtimeMs!==st.mtimeMs || st.size!==end.size)throw Error('Resource changed during audit: '+row.name);
      row.bytes=st.size;row.category=group(row.name);
      bytes+=row.bytes;total[row.category]=(total[row.category]||0)+row.bytes;
      const reason=policy.physicalViolation(row.name);
      if (reason)violations.push([row.name,reason]);
    }
  }));
  const archive=file('resources/app.asar');
  const {version,asarEntries,packed,asarTotals}=inspectAsar(archive,ledger,violations);
  const duplicates=duplicateReport([...ledger,...packed],violations);
  if (!baseline) {
    violations.push(...policy.verifyPhysical(ledger));
    try { await verify(file('resources/models/dettato')); } catch(e) { violations.push(['dettato',e.message]); }
    for (const rel of ['python312.dll','python.exe','Lib/site-packages/torch/__init__.py',
      'Lib/site-packages/torch/lib/torch_cpu.dll','Lib/site-packages/safetensors/torch.py',
      'Lib/site-packages/onnxruntime/capi/onnxruntime.dll','Lib/site-packages/soxr/__init__.py',
      'Lib/site-packages/transkun/transcribe.py','Lib/site-packages/py7zr/__init__.py','Lib/site-packages/pypdfium2_raw/pdfium.dll']) {
      if (!ledger.some(r=>r.name==='resources/python/'+rel && r.bytes)) violations.push([rel,'missing CPU dependency']);
    }
    if (version!==require('../package.json').version) violations.push(['version',version]);
  }
  const result={version,bytes,total,duplicates,violations,asarEntries,asarTotals,fileCount:ledger.length,ledger,packed};
  for (const [key,item] of Object.entries({installer,portable,kachina,full,deltaZip})) {
    if(!item)continue;
    const stat=fs.lstatSync(item);
    if(!stat.isFile()||!stat.size)throw Error('Unexpected artifact: '+item);
    result[key]={name:path.basename(item),bytes:stat.size,sha256:await hashFile(item)};
    if(key==='portable') {
      const start=Date.now();
      await require('./release-updates.cjs').checkPortable(root,item);
      result[key].verifyMs=Date.now()-start;
    }
    if(key==='portable'||key==='installer') result[key].compressedToInstalled=stat.size/bytes;
  }
  if (compare) {
    const prior=JSON.parse(fs.readFileSync(compare,'utf8'));
    result.delta=diffReport(ledger,prior,bytes,total);
    if(prior.installer&&result.installer)result.delta.installerBytes=result.installer.bytes-prior.installer.bytes;
  }
  return result;
}
module.exports={audit,violation,group,duplicateReport,diffReport,inspectAsar};
if(require.main===module) {
  const [root,out,...flags]=process.argv.slice(2);
  const arg=k=>flags.includes(k)?flags[flags.indexOf(k)+1]:undefined;
  if(!root||!out||path.resolve(out).toLowerCase().startsWith(path.resolve(root).toLowerCase()+path.sep))throw Error('Provide an unpacked directory and a separate JSON path');
  const baseline=flags.includes('--baseline');
  audit(root,{baseline,installer:arg('--installer'),compare:arg('--compare'),portable:arg('--portable'),
    full:arg('--full'),deltaZip:arg('--delta'),kachina:arg('--kachina')}).then(r=>{
    if(out!=='-') fs.writeFileSync(out,JSON.stringify(r),{flag:'wx'});
    const {violations,ledger,duplicates,packed,...summary}=r;
    if(summary.delta)summary.delta={...summary.delta,retiredReviewOnly:summary.delta.retiredReviewOnly.length};
    console.log(JSON.stringify({...summary,duplicates:duplicates.length,violations:violations.length,first:violations.slice(0,4)}));
    if(violations.length&&!baseline)process.exitCode=1;
  }).catch(e=>{console.error(e);process.exitCode=1});
}
