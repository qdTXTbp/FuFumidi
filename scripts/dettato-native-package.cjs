'use strict';
// Offline QA packaging only. Does not install, execute or download a model.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const AdmZip = require('adm-zip');
const lock = require('../engine/dettato-native-lock.json');

const digest = b => crypto.createHash('sha256').update(b).digest('hex');
const prefix = 'dettato-native/';
const programs = {
  'dettato_cli.exe': 'vk/tools/Release/dettato_cli.exe',
  'dettato_cpu.exe': 'cpu/tools/Release/dettato_cli.exe',
};

function expected(variant = 'cli') {
  if (!['cli','f16','f32'].includes(variant)) throw Error('Expected cli, f16 or f32');
  const files = new Map();
  const inventory = {};
  function add(name, source, entry) {
    const {size,sha256} = entry;
    files.set(prefix+name,{source,size,sha256});
    inventory[name] = {size,sha256};
  }
  for (const [name,source] of Object.entries(programs)) add(name,source,lock.files[name]);
  for (const [name,item] of Object.entries(lock.notices)) add(name,item.source,item);
  if (variant !== 'cli') {
    const model = 'dettato-'+variant+'.gguf';
    add(model,model,lock.files[model]);
  }
  const payload = Buffer.from(JSON.stringify({
    schema:1, id:'dettato-native', experimental:true, variant, platform:'win32-x64',
    source:lock.source, commit:lock.commit, ggml:lock.ggml, license:lock.license,
    runtime:['AVX2','VC++ x64','Vulkan driver for dettato_cli.exe only'],
    files:inventory,
  },null,2)+'\n');
  files.set(prefix+'manifest.json',{payload,size:payload.length,sha256:digest(payload)});
  return files;
}

function check(file,variant='cli') {
  const required=expected(variant);
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 200*1024*1024) throw Error('Package size out of bounds');
  const zip = new AdmZip(file);
  let installedBytes = 0;
  for (const entry of zip.getEntries()) {
    const item=required.get(entry.entryName);
    if (!item || entry.isDirectory || entry.header.size!==item.size ||
        ((entry.attr>>>16)&0xf000)===0xa000 || (entry.header.flags&1) ||
        digest(entry.getData())!==item.sha256) throw Error('Unexpected entry or digest: '+entry.entryName);
    required.delete(entry.entryName);
    installedBytes+=item.size;
  }
  if (required.size) throw Error('Missing files: '+[...required.keys()].join(', '));
  return {variant, installedBytes, zipBytes:stat.size, sha256:digest(fs.readFileSync(file))};
}

function pack(build,out,variant='cli') {
  const zip = new AdmZip();
  for (const [name,entry] of expected(variant)) {
    const source=entry.source && path.join(build,entry.source);
    if (source && !fs.lstatSync(source).isFile()) throw Error('Expected local file: '+name);
    const data=entry.payload || fs.readFileSync(source);
    if (data.length!==entry.size || digest(data)!==entry.sha256)
      throw Error('Revalidate before repinning: '+name);
    zip.addFile(name,data);
    zip.getEntry(name).header.time = new Date(2000,0,1,0,0,0);
  }
  fs.writeFileSync(out,zip.toBuffer(),{flag:'wx'});
  return check(out,variant);
}

module.exports={pack,check,expected};
if (require.main===module) {
  const [cmd,a,b,c]=process.argv.slice(2);
  if (cmd==='pack' && a && b) console.log(JSON.stringify(pack(a,b,c)));
  else if (cmd==='check' && a) console.log(JSON.stringify(check(a,b)));
  else throw Error('Use pack BUILD_ROOT NEW_ZIP [cli|f16|f32] or check ZIP [cli|f16|f32]');
}
