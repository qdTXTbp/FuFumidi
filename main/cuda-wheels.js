'use strict';
// Verified runtime dependencies only. Keep the regular model folders and the
// working site untouched until installGpuSite's live-device probe passes.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pinnedPlan } = require('./fast-download').pure;
const { wheelSources } = require('./rvc-runtime');
const manifest = require('./cuda-wheels.json');

function select(pins) {
  if (!pins.length || new Set(pins).size !== pins.length) throw Error('增强包版本清单异常');
  return pins.map(pin => {
    const [pkg, version] = pin.split('==');
    const name = pkg.replace(/[-.]/g, '_') + '-' + version + '-cp312-cp312-win_amd64.whl';
    const wheel = manifest.find(w => w.name === name);
    if (!wheel) throw Error('未锁定增强包组件 ' + pkg);
    return wheel;
  });
}
function sources(wheel, mirrors, preference) {
  if (wheel.url) return wheelSources(wheel.url, preference);
  // The official index pins the directory as well as the local build tag.
  const track = wheel.name.match(/\+(cu\d+)-/)[1];
  const urls = mirrors.map(x => x.torch).filter(x => x.endsWith('/' + track));
  urls.push('https://download.pytorch.org/whl/' + track);
  return [...new Set(urls.map(x => x + '/' + encodeURIComponent(wheel.name)))];
}
async function safeFolder(folder) {
  await fs.promises.mkdir(folder, { recursive: true });
  const st = await fs.promises.lstat(folder);
  if (!st.isDirectory() || st.isSymbolicLink()) throw Error('增强包缓存目录不可用');
}
async function prepareComponents({ py, helper, env, pins, cache, stage, active, ctrl,
  downloader, send, preference, mirrors }) {
  const signal = ctrl.signal;
  const check = () => signal.throwIfAborted();
  const run = (action, arg) => new Promise((resolve, reject) => {
    check();
    const child = spawn(py, ['-I','-B','-X','utf8',helper,action,stage,arg],
      { windowsHide: true, env, stdio: ['ignore','pipe','pipe'] });
    // Wait for close after an abort so the owner can safely remove staging.
    const abort = () => child.kill();
    signal.addEventListener('abort', abort, { once:true });
    let out = '', err = '', failure;
    child.stdout.setEncoding('utf8').on('data', data => { out = (out + data).slice(-4096); });
    child.stderr.setEncoding('utf8').on('data', data => { err = (err + data).slice(-1024); });
    child.once('error', e => { failure = e; });
    child.once('close', code => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) reject(Error('已取消安装'));
      else if (failure || code !== 0) reject(failure || Error(err.trim() || '组件校验失败'));
      else resolve(out.trim());
    });
  });

  check();
  const all = select(pins);
  const total = all.reduce((sum,w) => sum + w.expanded, 0);
  const site = path.join(stage,'site-packages');
  downloader.checkDiskSpace(site,total);
  const root = path.join(cache,'gpu-verified');
  await safeFolder(cache);
  await safeFolder(root);
  await fs.promises.writeFile(path.join(stage,'components.json'),JSON.stringify(all),{flag:'wx'});
  send({phase:'verify',percent:1,installing:true,text:'正在核对可复用的增强包组件'});
  const names = JSON.parse(await run('prepare',active));
  const pending = all.filter(w => names.includes(w.name));
  const bytes = pending.reduce((sum,w) => sum + w.size,0);
  const reused = all.length - pending.length;
  const cleanup = [];
  let completed = 0, remaining = pending.reduce((n,w)=>n+w.expanded,0);
  for (const wheel of pending) {
    check();
    const dest = path.join(root,wheel.name);
    const label = wheel.name.split('-cp')[0];
    const urls = sources(wheel,mirrors,preference);
    const progress = data => send({...data,phase:'download',installing:true,
      text:'复用 ' + reused + ' 项 · 下载 ' + label, received:completed + (data.received||0),
      total:bytes,percent:Math.round(4 + 76 * (completed + (data.received||0))/bytes)});
    const st = await fs.promises.lstat(dest).catch(e => { if(e.code!=='ENOENT') throw e; });
    if (st && (!st.isFile() || st.isSymbolicLink())) throw Error('增强包组件缓存路径异常');
    let available = st?.size === wheel.size;
    if (st && !available) await fs.promises.unlink(dest);
    for (let attempt = 0; ; attempt++) {
      check();
      if (!available) {
        const same = fs.statSync(root).dev === fs.statSync(stage).dev;
        downloader.checkDiskSpace(dest,2*wheel.size + (same ? remaining : 0));
        const order = attempt ? urls.slice().reverse() : urls;
        progress({received:0});
        await downloader.downloadFast({urls:order,dest,ctrl,label,expectSize:wheel.size,
          minSize:wheel.size,maxSize:wheel.size,...pinnedPlan(wheel.size,order[0],wheel.sha256),
          onProgress:progress});
      }
      check();
      send({phase:'unpack',percent:Math.round(4+76*(completed+wheel.size)/bytes),
        installing:true,text:'正在校验并展开 ' + label});
      try { await run('unpack',dest); break; }
      catch (error) {
        // SHA is checked before any extraction. Other failures must never
        // be retried on a partially populated stage.
        if (!/SHA-256/.test(error.message) || signal.aborted) throw error;
        await fs.promises.unlink(dest);
        available = false;
        if (attempt) throw error;
      }
    }
    cleanup.push(dest);
    completed += wheel.size;
    remaining -= wheel.expanded;
  }
  check();
  const targetRoot = path.dirname(path.dirname(active));
  await fs.promises.mkdir(targetRoot,{recursive:true});
  if (fs.statSync(targetRoot).dev !== fs.statSync(stage).dev)
    downloader.checkDiskSpace(path.dirname(active), total);
  return {site,reused,required:pending.map(w=>w.name),
    release:async () => {
      // Remove only known files from this transaction, never the pip cache.
      for(const file of cleanup) await fs.promises.unlink(file).catch(()=>{});
    }};
}
module.exports = { select, sources, prepareComponents };
