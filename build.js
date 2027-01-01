#!/usr/bin/env node
'use strict';
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const root = __dirname;

function sourceFiles(withoutVoice=false) {
  // A Git checkout defines the source archive, never an open-ended recursive
  // scan of the machine. Include new source files in a development checkout.
  const files=execFileSync('git',['ls-files','--cached','--others','--exclude-standard','-z'],
    {cwd:root,encoding:'utf8',maxBuffer:16*1024*1024}).split('\0').filter(Boolean);
  return files.filter(name=>{
    if (withoutVoice && /^frontend\/public\/guide-voice\//i.test(name)) return false;
    const workflow = /^\.github\/workflows\/[\w-]+\.ya?ml$/.test(name);
    if (/^(?:_artifacts|release(?:-[^/]*)?|gpu-package[^/]*|resources|models|FuFumidiData|src-tauri|soundfonts-dist|dist|renderer\/dist|rust-core\/target)(?:\/|$)/i.test(name)) return false;
    if (!workflow && name.split('/').some(part=>part.startsWith('.') && !['.editorconfig','.gitattributes','.gitignore','.nojekyll'].includes(part))) return false;
    if (/(?:^|\/)(?:node_modules|__pycache__|\.env[^/]*|\.dev\.vars[^/]*|\.git|\.wrangler|\.npmrc|\.tmp)(?:\/|$)|\.(?:log|bak|pem|key|pfx|p12|pyc|asar)$/i.test(name)) return false;
    const file=path.resolve(root,name);
    if (!file.startsWith(root+path.sep) || !fs.existsSync(file)) return false;
    if (!fs.lstatSync(file).isFile() || !fs.realpathSync(file).startsWith(root+path.sep)) throw Error('Unexpected source link: '+name);
    return true;
  });
}

function sourceArchive(temp,out,{withoutVoice,confirmed,publishing}) {
  withoutVoice ||= !fs.existsSync(path.join(root,'frontend/public/guide-voice')) || fs.existsSync(path.join(root,'frontend/guide-text-only'));
  if (withoutVoice && confirmed) throw Error('Conflicting guide voice options');
  if (publishing && !withoutVoice) {
    if (!confirmed) throw Error('Confirm guide voice distribution rights or use --without-guide-voice');
    const dir=path.join(root,'frontend/public/guide-voice');
    require('./scripts/release-updates.cjs').checkClips(fs.readdirSync(dir), file=>fs.readFileSync(path.join(dir,file)));
  }
  const files=sourceFiles(withoutVoice);
  if (!files.includes('main.js') || !files.includes('package-lock.json')) throw Error('Incomplete source checkout');
  const list=path.join(temp,'source-files.txt');
  if (files.some(name=>/[\r\n]/.test(name))) throw Error('Unsupported filename in source archive');
  fs.writeFileSync(list,files.join('\n')+'\n');
  execFileSync(process.env.SEVENZIP || '7z',['a','-t7z','-mx9','-mmt=2','-scsUTF-8','-spd',out,'@'+list],
    {cwd:root,stdio:'inherit'});
  if (withoutVoice) {
    const marker='frontend/guide-text-only';
    fs.mkdirSync(path.join(temp,'frontend'));
    fs.writeFileSync(path.join(temp,marker),'Text-only lessons. Guide recordings not included.\n');
    execFileSync(process.env.SEVENZIP || '7z',['a','-t7z',out,marker],{cwd:temp,stdio:'inherit'});
  }
}

// Publish only our named artifacts after validation. Keep unrelated dist files
// and restore the previous asar/unpacked pair if any rename fails.
function publish(temp,dest,names) {
  const saved=[],installed=[];
  const backup=path.join(temp,'backup');
  fs.mkdirSync(backup);
  try {
    for (const name of names) {
      const file=path.join(dest,name);
      if (!fs.existsSync(file)) continue;
      if (fs.lstatSync(file).isSymbolicLink()) throw Error('Refusing to replace a link: '+name);
      fs.renameSync(file,path.join(backup,name));
      saved.push(name);
    }
    for (const name of names) {
      fs.renameSync(path.join(temp,name),path.join(dest,name));
      installed.push(name);
    }
  } catch (err) {
    for (const name of installed.reverse()) fs.renameSync(path.join(dest,name),path.join(temp,name));
    for (const name of saved.reverse()) fs.renameSync(path.join(backup,name),path.join(dest,name));
    throw err;
  }
}

async function build(mode,args) {
  if (!['full','base','source'].includes(mode)) throw Error('Unknown mode: '+mode);
  const options=['--use-built-ui','--isolated','--without-guide-voice','--confirm-guide-voice-rights','--for-release'];
  if (args.some(a=>!options.includes(a))) throw Error('Unknown build option');
  const voice={withoutVoice:args.includes('--without-guide-voice'),confirmed:args.includes('--confirm-guide-voice-rights'),publishing:args.includes('--for-release')};
  if (voice.withoutVoice && voice.confirmed) throw Error('Conflicting guide voice options');
  const dest=path.join(root,args.includes('--isolated') ? '_artifacts/test-710/pack' : 'dist');
  let cursor=root;
  for (const part of path.relative(root,dest).split(path.sep)) {
    cursor=path.join(cursor,part);
    if (!fs.existsSync(cursor)) fs.mkdirSync(cursor);
    if (!fs.lstatSync(cursor).isDirectory()) throw Error('Unsafe output directory: '+cursor);
  }
  const temp=fs.mkdtempSync(path.join(dest,'stage-'));
  const name=mode==='source' ? 'FuFumidi-source.7z' : 'fufumidi-'+mode+'.asar';
  const out=path.join(temp,name), names=[name];
  let published=false;
  try {
    if (mode==='source') sourceArchive(temp,out,voice);
    else {
      const {packApp}=require('./scripts/package-asar.cjs');
      if (voice.withoutVoice) process.env.FUFUMIDI_WITHOUT_GUIDE_VOICE='1';
      await packApp(path.join(temp,'app'),out,args.includes('--use-built-ui'));
      require('./scripts/release-updates.cjs').checkGuideVoice(out,voice);
      names.push(name+'.unpacked');
      if (mode==='base') {
        names.push('fufumidi-base.marker');
        fs.writeFileSync(path.join(temp,'fufumidi-base.marker'),'Application code only. Requires matching Dettato 2.0.1 and offline CPU runtime resources from the full installer.');
      }
    }
    publish(temp,dest,names);
    published=true;
    console.log('[ok]',path.join(dest,name));
  } finally {
    const backup=path.join(temp,'backup');
    if (!published && fs.existsSync(backup) && fs.readdirSync(backup).length) {
      console.error('Previous package retained for recovery:',backup);
    } else fs.rmSync(temp,{recursive:true,force:true,maxRetries:3});
  }
}

if (require.main===module) build((process.argv[2] || 'full').toLowerCase(),process.argv.slice(3))
  .catch(err=>{console.error(err.message);process.exitCode=1;});
module.exports={publish,sourceFiles};
