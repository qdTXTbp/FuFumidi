'use strict';
const fs = require('node:fs');
const {isBuiltin} = require('node:module');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const asar = require('@electron/asar');
const {checkRvcBundle} = require('./check-rvc-bundle.cjs');
const {verifyVersion} = require('./check-asar-version.js');
const root = path.resolve(__dirname,'..');
const rootFiles = [
  'package.json','LICENSE','main.js','integrity.js','preload.js','preload-splash.js',
  'plugin-contract.js','plugin-host.js','plugin-worker.js','plugin-sandbox-context.js',
  'runtime-requirements.json','build/icon.ico','build/icon.png','renderer/edit-guide.html',
  'shared/mcp-app.json','shared/mcp-editor.json',
];

function excluded(name) {
  return name.split('/').some(part =>
    /^(?:\.|__pycache__$|FuFumidiData$|.*\.(?:log|py[co]|bak|key|pfx|p12|pem)$)/i.test(part));
}

// Only visit the roots needed by Electron. Never move the checkout's dependencies,
// walk the repository root or follow a linked asset into a personal directory.
function copyTree(src,dest,relative='',skip=()=>false) {
  const stat=fs.lstatSync(src);
  if (stat.isSymbolicLink()) throw Error('Unexpected package link: '+relative);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest,{recursive:true});
    for (const file of fs.readdirSync(src).sort()) {
      const name=relative ? relative+'/'+file : file;
      if (!excluded(name) && !skip(name)) copyTree(path.join(src,file),path.join(dest,file),name,skip);
    }
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.copyFileSync(src,dest,fs.constants.COPYFILE_EXCL);
  } else throw Error('Unsupported package entry: '+relative);
}

function assemble(stage,useBuiltUi) {
  const copy=(name,skip)=>copyTree(path.join(root,name),path.join(stage,name),name,skip);
  for (const name of rootFiles) copy(name);
  for (const name of ['main','renderer/vendor/soundfonts','plugins']) copy(name);
  const rid = process.platform==='win32' ? 'win-'+process.arch : process.platform==='darwin' ? 'osx' : 'linux-'+process.arch;
  copy('engine',name=>{
    const arch=/^engine\/singing\/openutau\/native\/(win-[^/]+|linux-[^/]+|osx)$/.exec(name);
    if (arch) return arch[1]!==rid;
    return /^engine\/(?:vendor_format|(?:[^/]+\/)*tests|requirements-(?:dev|ci)\.txt|bench_presets\.py)$/.test(name) || /^engine\/_(?!_)[^/]+\.(?:txt|py)$/.test(name);
  });
  const lock=require('../package-lock.json');
  for (const [dir,pkg] of Object.entries(lock.packages)) {
    if (!dir || pkg.dev) continue;
    if (!/^node_modules\/(?:@[\w.-]+\/)?[\w.-]+$/.test(dir)) throw Error('Review production dependency: '+dir);
    const installed=JSON.parse(fs.readFileSync(path.join(root,dir,'package.json'),'utf8'));
    if (installed.version!==pkg.version) throw Error('Run npm ci before packaging: '+dir);
    copy(dir,name=>name.endsWith('/node_modules'));
  }
  if (useBuiltUi) copy('renderer/dist');
  else {
    execFileSync(process.execPath, [path.join(root,'frontend/node_modules/vite/bin/vite.js'),
      'build','--configLoader','runner','--outDir',path.join(stage,'renderer/dist')],
      {cwd:path.join(root,'frontend'),stdio:'inherit'});
  }
}


// Inspect the CJS graph inside the ASAR. Never use require.resolve() here:
// an unrelated checkout node_modules could hide a missing packaged runtime.
// Like assemble(), this supports the flat production layout in our lockfile.
function verifyRuntimeDependencies(file) {
  const entries=new Set(asar.listPackage(file).map(n=>n.replace(/\\/g,'/').replace(/^\/+/,'')));
  const read=name=>asar.extractFile(file,path.normalize(name)).toString('utf8');
  const present=name=>entries.has(name) && asar.statFile(file,path.normalize(name)).size>0;
  if (!present('package.json')) throw Error('Missing ASAR entry: package.json');
  const manifest=JSON.parse(read('package.json'));
  const lock=require('../package-lock.json').packages;
  const seen=new Set();
  const queue=Array.from(entries).filter(n=>/^main\/.*\.[cm]?js$/.test(n));
  queue.push(...rootFiles.filter(n=>n.endsWith('.js')));
  const check=(name,from)=>{
    if (!present(name)) throw Error('Missing ASAR runtime file: '+name+' (from '+from+')');
    if (/\.[cm]?js$/.test(name) && !seen.has(name)) queue.push(name);
  };
  for (const [dir,info] of Object.entries(lock)) {
    if (!dir || info.dev || dir.startsWith('node_modules/@types/')) continue;
    const name=dir+'/package.json';
    check(name,'package-lock.json');
    const pkg=JSON.parse(read(name));
    if (pkg.version!==info.version) throw Error('ASAR dependency version mismatch: '+dir);
    // package exports may select a Node-specific CommonJS entry.
    let entry=pkg.exports?.['.'] ?? pkg.main ?? 'index.js';
    while (entry && typeof entry==='object') entry=entry.node ?? entry.require ?? entry.default;
    if (typeof entry!=='string') throw Error('Review ASAR runtime entry: '+dir);
    check(path.posix.join(dir,entry),name);
  }
  while (queue.length) {
    const from=queue.pop();
    if (seen.has(from)) continue;
    seen.add(from);
    if (!present(from)) throw Error('Missing ASAR runtime file: '+from);
    for (const [,id] of read(from).matchAll(/\brequire(?:\.resolve)?\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      if (isBuiltin(id) || id==='electron' || id==='original-fs') continue;
      if (id.startsWith('.')) {
        const base=path.posix.join(path.posix.dirname(from),id);
        const relative=[base,base+'.js',base+'.json',base+'.node',base+'/index.js'].find(present);
        if (!relative) throw Error('Unresolved ASAR require: '+id+' from '+from);
        check(relative,from);
        continue;
      }
      const dep=id.split('/').slice(0,id.startsWith('@')?2:1).join('/');
      if (!from.startsWith('node_modules/') && !Object.hasOwn(manifest.dependencies||{},dep)) {
        throw Error('Undeclared ASAR runtime dependency: '+dep+' from '+from);
      }
      if (lock['node_modules/'+dep]?.dev) throw Error('Dev-only ASAR dependency: '+dep+' from '+from);
      check('node_modules/'+dep+'/package.json',from);
      if (id!==dep) check('node_modules/'+id,from);
    }
  }
}

function verifyArchive(file) {
  verifyRuntimeDependencies(file);
  const names=asar.listPackage(file).map(n=>n.replace(/\\/g,'/').replace(/^\/+/,''));
  const entries=new Set(names);
  const invalid=names.find(n=>excluded(n) || /^(?:_artifacts|dist|release(?:-[^/]*)?|gpu-package[^/]*|resources|models|frontend\/node_modules|node_modules\/electron|engine\/tests)(?:\/|$)/i.test(n));
  if (invalid) throw Error('Unexpected ASAR entry: '+invalid);
  const required=[...rootFiles,'main/ai-platform.js','main/ai-generate.js','main/ai-credentials.js','main/rhythm.js','main/windows-brand.js',
    'main/mcp.js','main/mcp-host.js','main/mcp-protocol.js','main/mcp-tools.js','main/mcp-stdio.cjs',
    'main/update-transaction.ps1','main/model-packs.js','main/model-pack-files.json','main/gpt-packs.js','main/gpt-voices.js',
    'main/gpt-character-packs.js','main/gpt-characters.json','main/rvc-voices.json',
    'main/rvc-modelscope.json','main/rvc-community.js','main/rvc-catalog.json',
    'main/storage-maintenance.js','main/update-cache-cleanup.js',
    'main/dialogue.js','main/dialogue-runtime.js','main/dialogue-audio.js','engine/engine_dialogue.py',
    'main/diffsinger-packages.js','main/diffsinger-singers.json','main/diffsinger-deps.json','main/diffsinger-install.js',
    'main/rvc-packs.js','main/separation-packs.js','main/separation-packs.json','main/voicebank-links.js','main/wav-save.js',
    'renderer/dist/index.html','renderer/dist/splash.html',
    'main/update-portable.js','renderer/dist/score-engraver.js','renderer/dist/vendor/verovio-toolkit-wasm.js',
    'renderer/dist/splash-logo.png','renderer/dist/app-icon.ico','renderer/dist/app-icon.png',
    'renderer/vendor/soundfonts/GeneralUser.sf2','node_modules/sql.js/dist/sql-wasm.wasm',
    ...Object.keys(require('../package.json').dependencies).map(n=>'node_modules/'+n+'/package.json')];
  for (const name of required) {
    if (!entries.has(name) || !asar.statFile(file,path.normalize(name)).size) throw Error('Missing ASAR entry: '+name);
  }
  const read=name=>asar.extractFile(file,path.normalize(name));
  for (const name of required.filter(n=>n.endsWith('.js') || n.endsWith('.ps1') || n.endsWith('.cjs') || n.startsWith('shared/mcp-'))) {
    if (!read(name).equals(fs.readFileSync(path.join(root,name)))) throw Error('ASAR differs from source: '+name);
  }
  require('./release-updates.cjs').checkGuideVoice(file);
  verifyVersion(file);
  for (const ext of ['png','ico']) {
    if (!read('renderer/dist/app-icon.'+ext).equals(fs.readFileSync(path.join(root,'build/icon.'+ext)))) throw Error('Stale app icon: '+ext);
  }
  if (!names.some(n=>/^renderer\/dist\/assets\/ai_midi\.worker-.*\.js$/.test(n))) throw Error('Missing MIDI validator worker');
  for (const [,url] of read('renderer/dist/index.html').toString().matchAll(/(?:src|href)="\.\/([^"]+)"/g)) {
    if (!entries.has('renderer/dist/'+url)) throw Error('Missing renderer asset: '+url);
  }
  const unpacked=file+'.unpacked';
  for (const name of ['engine/music2midi.py','engine/engine_vbcheck.py','engine/presets.json',
    'engine/studio_capture.py','engine/diffsinger/phrase_preview.py',
    'engine/engine_omr.py','engine/engine_omr_backends.py','engine/engine_notelia.py','engine/msst_scnet.py',
    'engine/engine_dettato.py','engine/engine_piano_onnx.py','engine/audio_probe.py','engine/audio_fidelity.py',
    'engine/engine_openutau.py','engine/engine_diffsinger.py','engine/transcribe_migration.py','engine/dettato-lock.json','engine/dettato_native.py','engine/dettato-native-lock.json','engine/gpu_wheels.py','engine/engine_gpu.py',
    'engine/diffsinger/pipeline.py','engine/diffsinger/session.py','engine/diffsinger/voicebank.py',
    'engine/diffsinger/renderer.py','engine/diffsinger/phonemizer.py','engine/diffsinger/speaker_embed.py',
    'engine/singing/openutau/diffsinger/diffsinger_renderer.py','engine/singing/openutau/diffsinger/session.py',
    'engine/singing/openutau/diffsinger/preview.py','engine/singing/openutau/diffsinger/cache_name.py',
    'renderer/vendor/soundfonts/GeneralUser.sf2','renderer/dist/vendor/js-synth/js-synthesizer.min.js']) {
    if (!entries.has(name) || !asar.statFile(file,path.normalize(name)).unpacked ||
        !fs.statSync(path.join(unpacked,name)).size) throw Error('Missing unpacked file: '+name);
    if (name.startsWith('engine/') && !fs.readFileSync(path.join(unpacked,name)).equals(fs.readFileSync(path.join(root,name)))) {
      throw Error('Unpacked engine differs from source: '+name);
    }
  }
  const count=checkRvcBundle(path.join(unpacked,'engine'));
  console.log('[verified]',entries.size,'entries,',count,'RVC sources, version',require('../package.json').version);
}

async function packApp(stage,out,useBuiltUi=false) {
  assemble(stage,useBuiltUi);
  await asar.createPackageWithOptions(stage,out,{
    dot:false, unpack:'*.node', unpackDir:'{engine,renderer/vendor/soundfonts,renderer/dist/vendor/js-synth,renderer/dist/wallpapers}',
  });
  try {
    verifyArchive(out);
    execFileSync(process.execPath,[path.join(__dirname,'check-asar-integrity.cjs'),out],{cwd:root,stdio:'inherit'});
  }
  finally { asar.uncache(out); }
}

if (require.main===module) verifyArchive(path.resolve(process.argv[2] || 'dist/fufumidi-full.asar'));
module.exports={packApp,verifyArchive,verifyRuntimeDependencies,excluded,copyTree};
