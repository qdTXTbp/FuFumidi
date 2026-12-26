'use strict';
// Protected updates leave the recipient's resources/python intact. Copy only
// the format worker's new dependencies from the release interpreter into the
// unpacked engine, including their wheel licences. Never read global Python.
const path=require('node:path');
const fs=require('node:fs');
const root=path.resolve(__dirname,'..');
const source=path.join(root,'resources','python','Lib','site-packages');
const target=path.join(root,'engine','vendor_format');
const modules=['pypdf','pypdfium2','pypdfium2_raw','pypdfium2_cfg','py7zr','backports','bcj','brotli.py',
  'inflate64','multivolumefile','psutil','Crypto','defusedxml','pyppmd','texttable.py'];
const wheels=['pypdf','pypdfium2','py7zr','backports_zstd','pybcj','brotli','inflate64','multivolumefile',
  'psutil','pycryptodome','defusedxml','pyppmd','texttable'];
const files=fs.readdirSync(source);
for(const name of wheels){
  const info=files.filter(f=>f.toLowerCase().startsWith(name+'-')&&f.endsWith('.dist-info'));
  if(info.length!==1)throw Error('Missing or ambiguous wheel: '+name);
  modules.push(info[0]);
}
modules.push(...files.filter(f=>/^_brotli\..+\.pyd$/.test(f)));
if(!modules.some(f=>f.endsWith('.pyd')))throw Error('Missing Brotli for Windows');
const expected=new Set(modules);
for(const file of modules)if(!fs.existsSync(path.join(source,file)))throw Error('Missing runtime file: '+file);
if(fs.existsSync(target)){
  if(fs.realpathSync.native(target).toLowerCase()!==target.toLowerCase()||
      !fs.existsSync(path.join(target,'.staged-by-fufumidi')))throw Error('Not an owned format runtime directory');
  const unexpected=fs.readdirSync(target).filter(f=>f!=='.staged-by-fufumidi'&&!expected.has(f));
  if(unexpected.length)throw Error('Stale format runtime. Move the old vendor_format aside and retry.');
}
fs.mkdirSync(target,{recursive:true});
fs.writeFileSync(path.join(target,'.staged-by-fufumidi'),'format runtime\n');
for(const item of modules){
  fs.cpSync(path.join(source,item),path.join(target,item),{recursive:true,
    filter:file=>!['__pycache__','tests','SelfTest'].includes(path.basename(file))&&!file.endsWith('.pyc')});
}
console.log('Staged',wheels.length,'format dependencies');
