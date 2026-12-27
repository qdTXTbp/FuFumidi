'use strict';

// Fixed publisher revisions. Only the two weights are requested, never
// repository code, datasets, bundled installers or reference recordings.
const path=require('node:path');
const fs=require('node:fs');
const characters=require('./gpt-characters.json');
const { inside }=require('./dialogue-runtime');
const registry={};
for (const c of characters) {
  const repo='https://huggingface.co/'+c.repo;
  const components=c.files.map((part,i)=>({
    path:i?'sovits.pth':'gpt.ckpt', size:part.size, sha256:part.sha256,
    url:repo+'/resolve/'+c.revision+'/'+part.file.split('/').map(encodeURIComponent).join('/'),
  }));
  const size=components.reduce((sum,c)=>sum+c.size,0);
  registry[c.id]={ id:c.id, name:c.name, kind:'gpt', arch:'GPT-SoVITS '+c.version, repo,
    type:'pack',dest:'gpt-sovits-packs/'+c.id, components,size,minSize:size,
    downloadable:true, termsRequired:true, use:c.language+' · '+c.repo.split('/')[0],
    note:c.license+' · '+repo };
}

function installed(root) {
  const result=[];
  for (const c of characters) {
    const spec=registry[c.id];
    const dir=path.join(root,spec.dest);
    const checks=spec.components.map(f=>({
      file:inside(root,spec.dest+'/'+f.path),size:f.size,sha256:f.sha256,
    }));
    try {
      if (checks.some(f=>!f.file || fs.statSync(f.file).size!==f.size)) continue;
      result.push({ dir, name:c.name,author:c.repo.split('/')[0],language:c.language,source:'FuFumidi',
        version:c.version, lora:c.lora, license:c.license, bytes:spec.size, missing:[], checks, pack:c.id });
    } catch { /* A concurrent removal is not an installed model. */ }
  }
  return result;
}

module.exports={registry,installed};
