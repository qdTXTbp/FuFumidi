'use strict';
// node scripts/qa783/candidate.cjs --dir E:/path/to/new-run
// node scripts/qa783/candidate.cjs --verify E:/path/to/new-run
// JS-runtime QA only. Never install, launch, sign, upload, or deploy.
const fs=require('node:fs');
const path=require('node:path');
const asar=require('@electron/asar');
const pe=require('resedit');
const yaml=require('js-yaml');
const {execFileSync}=require('node:child_process');
const {checkRuntime}=require('../check-electron-runtime.cjs');
const {verifyVersionInfo}=require('../check-windows-artwork.cjs');
const {root,hash,sourceManifest,checkRhythm,verifyCandidate}=require('./candidate-gate.cjs');

function qaConfig(base,output) {
  if(base.extends || base.npmRebuild!==false || base.electronDist!=='node_modules/electron/dist' ||
      !Array.isArray(base.files)||base.files.some(p=>typeof p!=='string')||
      JSON.stringify(base.files.filter(p=>!p.startsWith('!')))!==JSON.stringify(
        ["LICENSE","package.json","main.js","main/**","preload.js","preload-splash.js","plugin-contract.js","plugin-host.js","plugin-worker.js","plugin-sandbox-context.js","plugins/**","shared/mcp-*.json","integrity.js","runtime-requirements.json","renderer/dist/**","renderer/vendor/soundfonts/**","renderer/edit-guide.html","engine/**"]))
    throw Error('Review changes to the release packaging policy');
  return {...base,directories:{...base.directories,output},
    // extends merges arrays and would copy Python, models and update payloads.
    extraResources:base.extraResources.filter(r=>r.from==='build/icon.png'),extraFiles:[],
    win:{...base.win,signAndEditExecutable:false}};
}

function freshFolder(location) {
  if(!path.isAbsolute(location))throw Error('Use a new absolute directory outside the worktree');
  const absolute=path.resolve(location);
  const parent=fs.realpathSync.native(path.dirname(absolute));
  const run=path.join(parent,path.basename(absolute));
  const relative=path.relative(root,run);
  if((!path.isAbsolute(relative)&&!relative.startsWith('..'+path.sep)) || fs.existsSync(run))
    throw Error('Use a new directory outside the worktree');
  fs.mkdirSync(run); // no recursive mkdir, replacement or deletion
  return run;
}

function inspectExecutable(file,version) {
  const binary=pe.NtExecutable.from(fs.readFileSync(file),{ignoreCert:true});
  const resources=pe.NtExecutableResource.from(binary).entries;
  const info=pe.Resource.VersionInfo.fromEntries(resources);
  if(info.length!==1)throw Error('Missing executable version');
  verifyVersionInfo(info[0].fixedInfo,version);
  const code=binary.getAllSections().find(section=>section.info.name==='.text');
  const stamp=resources.find(e=>e.type==='INTEGRITY'&&e.id==='ELECTRONASAR');
  return {codeHash:hash(Buffer.from(code.data)),records:stamp&&JSON.parse(Buffer.from(stamp.bin).toString('utf8'))};
}

function verifyShell(folder,cfg) {
  const runtime=path.join(root,cfg.electronDist);
  const exact=(from,to)=>{
    if(hash(fs.readFileSync(from))!==hash(fs.readFileSync(path.join(folder,to))))throw Error('Runtime differs: '+to);
  };
  for(const name of fs.readdirSync(folder)) {
    if(['locales','resources','FuFumidi.exe'].includes(name))continue;
    exact(path.join(runtime,name==='LICENSE.electron.txt'?'LICENSE':name),name);
  }
  const locales=fs.readdirSync(path.join(folder,'locales')).sort();
  if(locales.join()!==cfg.electronLanguages.map(lang=>lang+'.pak').sort().join())throw Error('Unexpected locales');
  for(const name of locales)exact(path.join(runtime,'locales',name),'locales/'+name);
  exact(path.join(root,'build/icon.png'),'resources/icon.png');
  const files=fs.readdirSync(path.join(folder,'resources'));
  if(files.some(n=>!['app.asar','app.asar.unpacked','icon.png','default_app.asar'].includes(n)))
    throw Error('Unexpected additional runtime resource');
  // The local Electron distribution ships its own stock archive. Only that
  // exact file is allowed, never a second copy of a past FuFumidi build.
  if(files.includes('default_app.asar'))
    exact(path.join(runtime,'resources/default_app.asar'),'resources/default_app.asar');
  // Even without signing, builder embeds archive header hashes into the PE
  // resources. Check the executable code and these records independently.
  const original=inspectExecutable(path.join(runtime,'electron.exe'),cfg.electronVersion);
  const packed=inspectExecutable(path.join(folder,'FuFumidi.exe'),cfg.electronVersion);
  if(original.codeHash!==packed.codeHash)throw Error('Electron executable code differs');
  const archives=files.filter(name=>name.endsWith('.asar'));
  if(packed.records?.length!==archives.length)throw Error('Unexpected archive integrity table');
  for(const name of archives) {
    const file=path.join(folder,'resources',name);
    const record=packed.records.find(r=>r.file===path.win32.join('resources',name));
    if(record?.alg!=='SHA256' || record.value!==hash(asar.getRawHeader(file).headerString))
      throw Error('Stale executable archive fingerprint: '+name);
  }
  return {codeSha256:packed.codeHash,verifiedHeaders:archives.sort(),locales:locales.length};
}

function runCandidate(mode,location) {
  const base=yaml.load(fs.readFileSync(path.join(root,'electron-builder.yml'),'utf8'));
  const electron=checkRuntime(root);
  const manifest=sourceManifest(base);
  const rhythm=checkRhythm(name=>fs.readFileSync(path.join(root,name),'utf8'),manifest.keys());
  console.log('Runtime preflight',electron,manifest.size,'source files',rhythm.entry);
  const run=mode==='--dir'?freshFolder(location):fs.realpathSync.native(location);
  const out=path.join(run,'output');
  const cfg=qaConfig(base,out);
  if(mode==='--dir') {
    const file=path.join(run,'runtime-only.json');
    fs.writeFileSync(file,JSON.stringify(cfg,null,2),{flag:'wx'});
    const env={...process.env,CSC_IDENTITY_AUTO_DISCOVERY:'false',npm_config_offline:'true',TMP:run,TEMP:run};
    for(const key of Object.keys(env))if(/^(?:CSC_|WIN_CSC_|APPLE_|GH_TOKEN|GITHUB_TOKEN|ELECTRON_RUN_AS_NODE|NODE_OPTIONS)/i.test(key)
      &&key!=='CSC_IDENTITY_AUTO_DISCOVERY')delete env[key];
    execFileSync(process.execPath,[require.resolve('electron-builder/cli.js'),'--config',file,
      '--win','--x64','--dir','--publish','never'],{cwd:root,windowsHide:true,stdio:'inherit',env});
  }
  const folder=path.join(out,'win-unpacked');
  const shell=verifyShell(folder,cfg);
  const result=verifyCandidate(folder,manifest);
  let bytes=0;
  for(const file of fs.readdirSync(folder,{recursive:true,withFileTypes:true})) {
    if(file.isDirectory())continue;
    if(!file.isFile())throw Error('Unexpected link in candidate');
    bytes+=fs.statSync(path.join(file.parentPath,file.name)).size;
  }
  const proof={profile:'windows-x64-js-only',signed:false,packagedPython:false,electron,shell,bytes,...result};
  if(mode==='--dir')fs.writeFileSync(path.join(run,'proof.json'),JSON.stringify(proof,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify(proof,null,2));
  return proof;
}

if(require.main===module) {
  const [mode,location,...extra]=process.argv.slice(2);
  if(extra.length || !['--dir','--verify'].includes(mode)||!location)
    throw Error('Use --dir NEW_ABSOLUTE_FOLDER or --verify QA_FOLDER');
  runCandidate(mode,location);
}
module.exports={qaConfig,freshFolder,verifyShell};
