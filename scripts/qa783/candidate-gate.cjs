'use strict';
// Read the actual Electron payload, never execute code or Electron from it.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const os=require('node:os');
const {execFileSync}=require('node:child_process');
const asar=require('@electron/asar');
const {verifyRuntimeDependencies}=require('../package-asar.cjs');
const {verifyVersion}=require('../check-asar-version.js');
const {checkRvcBundle}=require('../check-rvc-bundle.cjs');
const {checkGuideVoice}=require('../release-updates.cjs');

const root=path.resolve(__dirname,'../..');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const slash=name=>name.replace(/\\/g,'/');
const entryNames=new Set(['LICENSE','package.json','main.js','preload.js','preload-splash.js',
  'integrity.js','plugin-contract.js','plugin-host.js','plugin-worker.js','plugin-sandbox-context.js',
  'runtime-requirements.json','renderer/edit-guide.html']);
const domains=new Set(['main','renderer','shared','engine','plugins','build','node_modules']);
const privatePaths=[root,os.homedir()].map(s=>slash(s).toLowerCase());

function acceptable(name) {
  if(name.includes('\\') || name.includes(':') || name.split('/').some(p=>!p || p[0]==='.'))return false;
  if(entryNames.has(name))return true;
  if(!/^(?:main|engine|plugins|shared|renderer\/(?:vendor|dist)|node_modules)\//.test(name))return false;
  if(/(?:^|\/)(?:__pycache__|tests?|qa\d*|test-results|experiments|FuFumidiData|node_modules\/electron|coverage)(?:\/|$)/i.test(name))return false;
  if(/\.(?:bak|pem|key|pfx|p12|log|py[co]|mid|midi|kar|flac|wav|m4a|mp3|fufu|als|sqlite3?|db|asar|zip|7z|ckpt|pth|pt)$/i.test(name))return false;
  if(/(?:^|\/)(?:test_|bench_presets\.py|run-dev\.cmd)|\.(?:test|spec)\.[cm]?[jt]s$/i.test(name))return false;
  return true;
}
function assertPublicText(name,bytes) {
  if(!/\.(?:[cm]?js|py|json|html|css|txt|yml|yaml|ps1|md)$/i.test(name) || name.startsWith('node_modules/'))return;
  const text=bytes.toString('utf8').replace(/\\+/g,'/').toLowerCase();
  if(privatePaths.some(prefix=>text.includes(prefix+'/')))throw Error('Local development path inside '+name);
}

// Check broad files globs before builder copies anything. Unknown top-level
// folders are rejected by name, without descending into user data.
function sourceManifest(config) {
  const tracked=new Set(execFileSync('git',['ls-files','-z','--','main','engine','plugins','shared','renderer','build'],
    {cwd:root,windowsHide:true,encoding:'utf8'}).split('\0'));
  const exclude=config.files.filter(x=>x.startsWith('!')).map(x=>x.slice(1));
  const ignored=name=>exclude.some(rule=>path.posix.matchesGlob(name,rule));
  const entries=new Map();
  function visit(rel) {
    for(const item of fs.readdirSync(path.join(root,rel),{withFileTypes:true})) {
      const name=rel?rel+'/'+item.name:item.name;
      // electron-builder excludes the build-resources directory implicitly.
      // The runtime PNG is an extraResource, not an ASAR entry.
      if(name==='node_modules'||name==='build'||ignored(name))continue;
      if(item.isDirectory()&&ignored(name+'/probe'))continue;
      if(!rel && !domains.has(name) && !entryNames.has(name))throw Error('Unexpected packaging input at root: '+name);
      if(item.isSymbolicLink())throw Error('Runtime input is a link: '+name);
      if(item.isDirectory()){visit(name);continue;}
      if(!item.isFile() || !acceptable(name))throw Error('Unexpected packaging input: '+name);
      if(!entryNames.has(name) && !tracked.has(name) && !/^renderer\/dist\/|^engine\/vendor_(?:format|capture)\//.test(name))
        throw Error('Untracked packaging input: '+name);
      const bytes=fs.readFileSync(path.join(root,name));
      assertPublicText(name,bytes);
      entries.set(name,hash(bytes));
    }
  }
  visit('');
  for(const name of entryNames)if(!entries.has(name))throw Error('Missing runtime source: '+name);
  return entries;
}

// Follow the entry named by index.html. A string in an orphaned chunk, an
// old changelog or a source-only test is not proof of a reachable six-key UI.
function checkRhythm(read,names) {
  const html=read('renderer/dist/index.html');
  const entry=html.match(/<script\b[^>]*\bsrc=["']\.\/(assets\/index-[\w-]+\.js)["']/i)?.[1];
  if(!entry)throw Error('Missing application entry');
  const prefix='renderer/dist/assets/';
  const files=new Set([...names].filter(n=>n.startsWith(prefix)&&n.endsWith('.js')).map(n=>n.slice(prefix.length)));
  const queue=[path.posix.basename(entry)],seen=new Set(),chunks={};
  while(queue.length) {
    const name=queue.pop();
    if(seen.has(name))continue;
    if(!files.has(name))throw Error('Missing reachable JS: '+name);
    seen.add(name);
    const code=read(prefix+name);
    for(const [,asset] of code.matchAll(/["'](?:\.\/)?(?:assets\/)?([\w.-]+-[\w-]{8}\.js)["']/g)) {
      if(files.has(asset)&&!seen.has(asset))queue.push(asset);
    }
    if(/^(ViewRhythm|RhythmSettings|RhythmStudio|chart)-/.test(name)) {
      const key=name.split('-')[0];
      if(chunks[key])throw Error('Duplicate active rhythm module '+key);
      chunks[key]=code;
    }
  }
  for(const key of ['ViewRhythm','RhythmSettings','RhythmStudio','chart']) {
    if(!chunks[key])throw Error('Missing active six-key chunk '+key);
    if([...files].filter(n=>n.startsWith(key+'-')).length!==1)throw Error('Stale rhythm chunk '+key);
  }
  const game=chunks.ViewRhythm.replace(/'/g,'"');
  if(!game.includes('["KeyA","KeyS","KeyD","KeyJ","KeyK","KeyL"]') || !game.includes('FuFumidi-Rhythm",2') ||
      !game.includes('lanes:6') || !game.includes('badReplay') || !game.includes('invalidChart'))
    throw Error('Missing six-key controls or save migration');
  if(!/\.lanes===6/.test(chunks.chart)||!chunks.chart.includes('lanes:6')||!chunks.chart.includes('algorithm:2'))
    throw Error('Missing six-key chart validation');
  for(const code of Object.values(chunks)) {
    // The legacy migration is allowed to read and delete a stored value of 4.
    const active=code.replace(/\.lanes===4&&\(delete [\w$]+\.preferences\.lanes,/g,'')
      .replace(/\.has\(([\w$]+)\.id\)\|\|\1\.lanes===4\);[\w$]+\(["']submissions["'],/g,'');
    if(/\blanes\s*[:=]\s*4\b|\.lanes===4\b|\.lanes(?:\|\||\?\?)4\b|["']KeyD["'],["']KeyF["'],["']KeyJ["'],["']KeyK["']\]|(?:四|4)[键鍵]/.test(active))
      throw Error('Retired four-key control in active rhythm code');
  }
  if(!/\.lanes!==6\b/.test(read('main/rhythm.js')))throw Error('Community catalogue missing six-key check');
  return {entry,reachableScripts:seen.size,modules:Object.keys(chunks).sort(),lanes:6};
}

function verifyCandidate(folder,manifest) {
  const archive=path.join(folder,'resources','app.asar');
  const companion=archive+'.unpacked';
  function read(name) {return asar.extractFile(archive,path.normalize(name)).toString('utf8');}
  try {
    const names=new Set(),unpacked=new Set();
    let checkedBytes=0;
    function walk(node,prefix) {
      for(const [part,child] of Object.entries(node.files)) {
        const name=prefix+part;
        if(!part || /[\\/:]/.test(part) || part==='.' || part==='..' || child.link!=null)throw Error('Invalid ASAR path');
        if(child.files){walk(child,name+'/'); continue;}
        if(!acceptable(name))throw Error('Disallowed candidate file: '+name);
        if(!manifest.has(name) && !name.startsWith('node_modules/'))throw Error('Unexpected ASAR file: '+name);
        const bytes=asar.extractFile(archive,path.normalize(name));
        const digest=hash(bytes);
        if(bytes.length!==child.size || (child.integrity && child.integrity.hash!==digest))throw Error('Damaged candidate byte range: '+name);
        if(name!=='package.json' && manifest.has(name) && digest!==manifest.get(name))throw Error('Stale candidate: '+name);
        if(child.unpacked)unpacked.add(name);
        checkedBytes+=bytes.length;
        names.add(name);
      }
    }
    walk(asar.getRawHeader(archive).header,'');
    for(const name of manifest.keys())if(!names.has(name))throw Error('Missing packaged runtime: '+name);
    for(const name of names)if(/^(engine\/|renderer\/vendor\/soundfonts\/|renderer\/dist\/vendor\/js-synth\/)/.test(name)&&!unpacked.has(name))
      throw Error('Required unpacked resource was packed: '+name);
    for(const file of fs.readdirSync(companion,{recursive:true,withFileTypes:true})) {
      if(file.isDirectory())continue;
      const name=slash(path.relative(companion,path.join(file.parentPath,file.name)));
      if(!file.isFile()||!unpacked.has(name))throw Error('Stray unpacked file: '+name);
    }
    verifyRuntimeDependencies(archive);
    const version=verifyVersion(archive);
    checkGuideVoice(archive,{withoutVoice:true});
    const rvc=checkRvcBundle(path.join(companion,'engine'));
    const rhythm=checkRhythm(read,names);
    return {version,rhythm,rvc,entries:names.size,unpacked:unpacked.size,checkedBytes,
      sourceEntries:manifest.size,asarSha256:hash(fs.readFileSync(archive))};
  } finally {asar.uncache(archive);}
}

module.exports={acceptable,sourceManifest,checkRhythm,verifyCandidate,root,hash};
