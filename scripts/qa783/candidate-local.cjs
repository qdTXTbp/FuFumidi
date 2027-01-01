'use strict';
// Build the text-only UI, then run the existing candidate.cjs --dir JS_RUN.
//   node scripts/qa783/candidate-local.cjs --dir    JS_RUN NEW_FULL_RUN
//   node scripts/qa783/candidate-local.cjs --verify JS_RUN FULL_RUN
// Both runs are absolute sibling directories outside the checkout. No installer,
// updater, signing, application launch or cleanup. A failed run stays for review.
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const asar=require('@electron/asar');
const yaml=require('js-yaml');
const {checkRuntime}=require('../check-electron-runtime.cjs');
const {hashFile}=require('../../main/update-transaction.js');
const {qaConfig,freshFolder,verifyShell}=require('./candidate.cjs');
const {root,hash,sourceManifest,verifyCandidate,checkRhythm}=require('./candidate-gate.cjs');
const {readPython,portableSha256}=require('./candidate-python.cjs');

const profile='windows-x64-local-runtime';
const version='7.8.3';
const win='output/win-unpacked';
const runtimeFiles=['python.exe','python312.dll','Lib/venv/__init__.py','Lib/venv/scripts/nt/python.exe',
  'Lib/site-packages/pip/__main__.py','Lib/site-packages/pip/__init__.py',
  ...['numpy','torch','torchaudio','onnxruntime','yaml','mido','safetensors','moduleconf','py7zr','pypdf','pypdfium2_raw'].map(n=>'Lib/site-packages/'+n+'/__init__.py')];
const modules=['main.js','preload.js','main/window-close.js','main/audio-ranges.js','main/rhythm.js','main/runtime-budget.js',
  'main/project.js','main/project-archive.js','main/diffsinger-studio.js','main/diffsinger-studio-cpu.json',
  ...['download','install','paths','review','run','setup'].map(n=>'main/diffsinger-studio-'+n+'.js'),
  ...['__init__','alignment','cli','companion','dataset','jobs','package','prep_cache','profiles','project','training','vocoder','weights']
    .map(n=>'engine/diffsinger/studio/'+n+'.py'),
  'engine/vendor_capture/sounddevice.py','engine/vendor_capture/_sounddevice_data/portaudio-binaries/libportaudio64bit.dll',
  'renderer/dist/app-icon.png'];

// Deliberately list distributable assets. Never recursively copy a writable
// resources/ directory, including local model downloads, credentials or caches.
function projectResources(base) {
  const extras=['python','models','vcredist','rust-core','g2p','elevate.exe']
    .map(name=>'resources/'+name+'='+name).concat('build/icon.png=icon.png');
  assert.deepEqual(base.extraResources.map(item=>item.from+'='+item.to).sort(),extras.sort(),
    'Review changed release resources before building a local candidate');
  return [
    'elevate.exe','rust-core/fufumidi-core.exe',...require('../../engine/dettato-lock.json').map(m=>'models/dettato/'+m.path),'models/dettato/LICENSE','models/dettato/NOTICE','models/dettato/cards.json','models/msst-manifest.json',
    'models/piano_transcription/note_F1=0.9677_pedal_F1=0.9186.pth',
    ...['audio-tagger','audio-tagger-ced'].flatMap(name=>['README.md','model.int8.onnx','class_labels_indices.csv']
      .map(file=>'models/'+name+'/'+file)),
    ...['arpabet-plus','arpabet','de-marzipan','de','es','fil','fr-millefeuille','fr','it','ja-mono','ko','pt','ru']
      .map(name=>'g2p/g2p-'+name+'.zip'),
    ...['concrt140','msvcp140_1','msvcp140_2','msvcp140_atomic_wait','msvcp140_codecvt_ids','msvcp140',
      'vccorlib140','vcomp140','vcruntime140_1','vcruntime140_threads','vcruntime140'].map(name=>'vcredist/'+name+'.dll'),
  ].map(name=>'resources/'+name);
}

function plain(item,directory=false) {
  const entry=fs.lstatSync(item);
  if(!(directory?entry.isDirectory():entry.isFile())||path.relative(item,fs.realpathSync.native(item)))
    throw Error('Expected a local path without links: '+item);
  return entry;
}
function locations(js,full,build) {
  if(!path.isAbsolute(js)||!path.isAbsolute(full))throw Error('Use absolute QA directories');
  js=path.resolve(js);full=path.resolve(full);
  if(!path.relative(js,full)||path.relative(path.dirname(js),path.dirname(full)))
    throw Error('Use separate sibling QA directories');
  const rel=path.relative(root,js);
  if(!path.isAbsolute(rel)&&!rel.startsWith('..'+path.sep))throw Error('Use a QA directory outside the checkout');
  if([js,full].some(p=>p.split(path.sep).some(s=>/^FuFumidiData$/i.test(s))))
    throw Error('Do not use an application data directory');
  plain(js,true);
  js=fs.realpathSync.native(js);
  full=path.join(path.dirname(js),path.basename(full));
  for(let p=path.dirname(js);;p=path.dirname(p)) {
    if(fs.existsSync(path.join(p,'FuFumidi.exe')))throw Error('Do not use an installation directory');
    if(path.dirname(p)===p)break;
  }
  if(build) {
    if(fs.existsSync(full))throw Error('Full candidate must be a new directory');
  } else plain(full,true);
  return {js,full};
}
function visit(dir,each,prefix='') {
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})) {
    const name=prefix+entry.name, file=path.join(dir,entry.name);
    if(/^FuFumidiData$/i.test(entry.name)||entry.isSymbolicLink())throw Error('Unexpected candidate path: '+name);
    if(entry.isDirectory())visit(file,each,name+'/');
    else if(entry.isFile())each(name,file);
    else throw Error('Unexpected special file: '+name);
  }
}
function checkUiFreshness() {
  const built=plain(path.join(root,'renderer/dist/index.html')).mtimeMs;
  const check=(_,file)=>{
    if(fs.statSync(file).mtimeMs>built)throw Error('Rebuild the frontend before packaging: '+file);
  };
  for(const name of ['package.json','package-lock.json','vite.config.js','index.html'])check('',path.join(root,'frontend',name));
  visit(path.join(root,'frontend/src'),check);
}
function requireModules(manifest,reachable) {
  for(const name of modules)if(!manifest.has(name))throw Error('Missing application module: '+name);
  const names=[...manifest.keys()];
  for(const part of ['GuideOverlay','RhythmGuide','dsStudioRequest','singer_training']) {
    const found=names.filter(n=>n.startsWith('renderer/dist/assets/'+part+'-')&&n.endsWith('.js'));
    if(found.length!==1)throw Error('Missing or duplicate UI module: '+part);
    if(reachable&&!reachable.has(found[0]))throw Error('Unreachable UI module: '+part);
  }
}
function checkEntryGraph(manifest,read) {
  // Reuse the existing Vite import traversal. A leftover chunk with a current
  // filename alone is not evidence that the actual application's entry uses it.
  const reachable=new Set();
  const graph=checkRhythm(name=>{reachable.add(name);return read(name);},manifest.keys());
  requireModules(manifest,reachable);
  return graph;
}
function readJson(file) {
  plain(file);
  return JSON.parse(fs.readFileSync(file,'utf8'));
}
function inspectJs(js,base) {
  const proof=readJson(path.join(js,'proof.json'));
  if(proof.profile!=='windows-x64-js-only'||proof.version!==version||proof.signed!==false||proof.packagedPython!==false)
    throw Error('Use a fresh 7.8.3 candidate.cjs --dir output');
  const app=path.join(js,win);
  plain(app,true);
  const cfg=qaConfig(base,path.join(js,'output'));
  assert.deepEqual(readJson(path.join(js,'runtime-only.json')),cfg);
  const electron=checkRuntime(root);
  assert.equal(proof.electron,electron);
  const expected=fs.readdirSync(path.join(root,cfg.electronDist)).map(n=>
    n==='electron.exe'?'FuFumidi.exe':n==='LICENSE'?'LICENSE.electron.txt':n);
  assert.deepEqual(fs.readdirSync(app).sort(),expected.sort(),'Incomplete or unexpected Electron shell');
  assert.deepEqual(verifyShell(app,cfg),proof.shell);
  checkUiFreshness();
  const manifest=sourceManifest(base);
  const result=verifyCandidate(app,manifest);
  for(const [key,value] of Object.entries(result))assert.deepEqual(value,proof[key],'Stale JS candidate: '+key);
  const archive=path.join(app,'resources/app.asar');
  try {
    checkEntryGraph(manifest,name=>asar.extractFile(archive,path.normalize(name)).toString('utf8'));
    const read=name=>JSON.parse(asar.extractFile(archive,name).toString('utf8'));
    const pkg=read('package.json'), req=read('runtime-requirements.json');
    if(pkg.name!=='fufumidi'||pkg.version!==version||pkg.main!=='main.js'||req.runtimeApi!==1||
      req.python?.abi!=='cp312'||req.python.dll!=='python312.dll')throw Error('Wrong packaged application or runtime ABI');
  } finally {asar.uncache(archive);}
  return {app,electron,result};
}
function inventoryOfFiles() {
  const files=new Map(),seen=new Set();
  function reserve(name) {
    const key=name.toLowerCase();
    if(seen.has(key))throw Error('Duplicate candidate path: '+name);
    seen.add(key);
  }
  return {files,reserve};
}
function record(file) {
  const size=fs.statSync(file).size;
  return [size,size<1024*1024?hash(fs.readFileSync(file)):hashFile(file)];
}
function newOutput(full) {
  const known=new Set([freshFolder(full)]);
  function create(dir) {
    if(known.has(dir))return;
    if(dir===path.dirname(dir))throw Error('Invalid output root');
    create(path.dirname(dir));
    fs.mkdirSync(dir);
    known.add(dir);
  }
  return name=>{
    const target=path.join(full,win,name);
    create(path.dirname(target));
    return target;
  };
}
function verifyFiles(app,files) {
  const missing=new Map(files);
  visit(app,(name,file)=>{
    const expected=missing.get(name);
    if(!expected)throw Error('Unexpected local file: '+name);
    assert.deepEqual(record(file),expected,'Local file differs: '+name);
    missing.delete(name);
  });
  if(missing.size)throw Error('Missing local file: '+missing.keys().next().value);
}
function describe(files,electron,result) {
  assert.equal(files.get('resources/app.asar')?.[1],result.asarSha256,'Changed application archive');
  for(const item of runtimeFiles)if(!files.get('resources/python/'+item)?.[0])throw Error('Missing CPython component: '+item);
  const entries=[...files.keys()].sort().map(name=>[name,...files.get(name)]);
  const manifest=JSON.stringify(entries)+'\n';
  const proof={profile,version,electron,signed:false,packagedPython:true,updater:false,
    portableSha256,asarSha256:result.asarSha256,rhythm:result.rhythm,
    entries:entries.length,bytes:entries.reduce((n,row)=>n+row[1],0),manifestSha256:hash(manifest)};
  return {proof,manifest};
}
async function run(mode,seed,destination) {
  if(!['--dir','--verify'].includes(mode))throw Error('Expected --dir or --verify');
  const build=mode==='--dir';
  const {js,full}=locations(seed,destination,build);
  const base=yaml.load(fs.readFileSync(path.join(root,'electron-builder.yml'),'utf8'));
  const resources=projectResources(base);
  const {app,electron,result}=inspectJs(js,base);
  const folder=path.join(full,win);
  if(!build) {
    if(readJson(path.join(full,'proof.json')).profile!==profile)throw Error('Expected a local runtime candidate');
    plain(folder,true);
  }
  const inventory=inventoryOfFiles(),sources=new Map();
  function plan(name,file) {
    inventory.reserve(name);
    inventory.files.set(name,record(file));
    sources.set(name,file);
  }
  visit(app,plan);
  for(const name of resources) {
    const file=path.join(root,name);
    if(!plain(file).size)throw Error('Empty project resource: '+name);
    plan(name,file);
  }
  const output=build?newOutput(full):null;
  await readPython(root,inventory,output);
  const {proof,manifest}=describe(inventory.files,electron,result);
  if(build)for(const [name,src] of sources)fs.copyFileSync(src,output(name),fs.constants.COPYFILE_EXCL);
  verifyFiles(folder,inventory.files);
  const index=path.join(full,'manifest.json'), report=path.join(full,'proof.json');
  if(build) {
    fs.writeFileSync(index,manifest,{flag:'wx'});
    fs.writeFileSync(report,JSON.stringify(proof,null,2)+'\n',{flag:'wx'});
  } else {
    plain(index);
    assert.equal(hashFile(index),proof.manifestSha256,'Changed local candidate inventory');
    assert.deepEqual(readJson(report),proof);
  }
  console.log(JSON.stringify(proof,null,2));
}

if(require.main===module) {
  if(process.argv.length!==5)throw Error('Use --dir JS_RUN NEW_FULL_RUN or --verify JS_RUN FULL_RUN');
  run(...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
}
module.exports={projectResources,locations,requireModules,inventoryOfFiles,describe,verifyFiles,modules,runtimeFiles,checkEntryGraph};
