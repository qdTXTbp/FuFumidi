'use strict';
const fs = require('node:fs');
const path = require('node:path');
const lock = require('./ace-flash-lock.json');
const { cnbReleaseUrl } = require('./model-sources');
const { pinnedPlan } = require('./fast-download').pure;

function plan(precision, source) {
  const lm = {bf16:'lm', int8:'lm-int8', int4:'lm-int4', fp8:'lm-fp8', mxfp8:'lm-mxfp8'}[precision];
  if (!lm || typeof lm !== 'string') throw Error('无法确定 ACE Music 模型精度');
  const roots = new Set(['dit','decoder',lm,'NOTICE','LICENSE','LICENSE-APACHE-2.0.txt']);
  return Object.entries(lock.files).filter(([key]) => roots.has(key.split('/')[0])).map(([key,file]) => {
    const urls = [cnbReleaseUrl('ace-flash-'+lock.revision.slice(0,8),key.replaceAll('/','__'))];
    if (source !== 'cnb' && key !== 'NOTICE') {
      urls.push('https://modelscope.cn/models/acemusic/ACE-Music-V1-Flash/resolve/master/'+key,
        'https://huggingface.co/ACE-Music/ACE-Music-V1-Flash/resolve/'+lock.revision+'/'+key);
    }
    return { key, urls, ...file };
  });
}

// Use the CLI's local hardware decision. Never need a remote manifest to start CNB.
async function install({precision, source, modelsDir, FastDL, sha256File, ctrl, guard, check, report}) {
  const files = plan(precision,source);
  const jobs = [];
  const total = files.reduce((n,f)=>n+f.size,0);
  let ready = 0;
  for (const {key, urls, size, sha256} of files) {
    check();
    const dest = path.join(modelsDir,key);
    const st = await fs.promises.lstat(dest).catch(e=>{if (e.code!=='ENOENT') throw e});
    if (st && !st.isFile()) throw Error('模型目标不是普通文件 '+key);
    if (st?.size===size && (await sha256File(dest)).toLowerCase()===sha256) {
      ready += size;
      continue;
    }
    const pending=dest+'.pending';
    const cached=await fs.promises.lstat(pending).catch(e=>{if(e.code!=='ENOENT')throw e});
    if (cached && (!cached.isFile() || cached.nlink!==1)) throw Error('模型缓存冲突 '+key);
    if (cached?.size===size && (await sha256File(pending)).toLowerCase()===sha256) {
      check();
      await fs.promises.rename(pending,dest);
      ready+=size;
      continue;
    }
    jobs.push({urls, label:key, dest:pending, minSize:size, expectSize:size, maxSize:size,
      ...pinnedPlan(size,undefined,sha256), measureRoutes:size>=1048576, noProbe:size<1048576});
  }
  if (!jobs.length) return;
  check();
  FastDL.checkDiskSpace(modelsDir,total-ready);
  await FastDL.downloadMany(jobs,{ctrl,isUserAbort:guard,concurrency:3,
    onProgress(p) {
      report((ready+(p.bytesDone||0))/total, [p.host,p.label,p.speed>0?(p.speed/1048576).toFixed(1)+' MiB/s':''].filter(Boolean).join(' · '));
    }});
  // FastDL checks each pinned SHA-256 before promoting the payload.
  for (const job of jobs) {
    check();
    await fs.promises.rename(job.dest,path.join(modelsDir,job.label));
  }
}
const precisions = ['int4','int8','fp8','mxfp8','bf16'];
function inventory(dir) {
  const sizes = new Map();
  function remaining(f) {
    if (!sizes.has(f.key)) {
      const dest = path.join(dir,f.key);
      let bytes = f.size;
      try {
        const st=fs.lstatSync(dest);
        if(st.isFile() && st.size===f.size) bytes=0;
      } catch { /* missing model */ }
      sizes.set(f.key,bytes);
    }
    return sizes.get(f.key);
  }
  return precisions.map(id=>{
    const files=plan(id,'cnb').filter(f=>f.key.includes('/'));
    const unique=files.filter(f=>f.key.startsWith('lm'));
    const sum=(list,fn)=>list.reduce((n,f)=>n+fn(f),0);
    return {id, bytes:sum(files,f=>f.size), unique:sum(unique,f=>f.size), remaining:sum(files,remaining)};
  });
}
module.exports={plan,install,inventory,precisions};
