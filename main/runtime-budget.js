'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {execFile} = require('node:child_process');
const MiB = 1024 ** 2;

// These are admission heuristics, not hard allocator limits. The engine still
// measures available memory in each worker. Never evict a running task.
function gpuBudget(sample, maxShared, at) {
  const total = sample?.total, free = sample?.free;
  if (!Number.isSafeInteger(total) || total <= 0 || !Number.isSafeInteger(free) || free < 0 || free > total) return null;
  const reserve = Math.min(2048,Math.max(384,Math.ceil(total/8)));
  const usable = Math.max(0,free-reserve);
  return {
    gpuTotalMiB:total, gpuFreeMiB:free, gpuReserveMiB:reserve, sampledAt:at,
    gpuSharedLimit:Math.max(1,Math.min(maxShared,Math.floor(usable / 2560))),
    pressure:usable===0?'critical':usable<2560?'low':'normal',
  };
}

function nvidiaSample() {
  // Never run a helper from the current song, project or working directory.
  const candidates=process.platform==='win32' ? [
    process.env.SystemRoot && path.join(process.env.SystemRoot,'System32','nvidia-smi.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles,'NVIDIA Corporation','NVSMI','nvidia-smi.exe'),
  ] : ['/usr/bin/nvidia-smi'];
  const file=candidates.find(p=>p && path.isAbsolute(p) && fs.existsSync(p));
  if (!file) return null;
  const adapter=String(process.env.CUDA_VISIBLE_DEVICES ?? '0').split(',')[0].trim();
  if (!/^\d{1,2}$/.test(adapter)) return null;
  const args=['--id='+adapter,'--query-gpu=memory.total,memory.free','--format=csv,noheader,nounits'];
  return new Promise(resolve=>{
    execFile(file,args,{windowsHide:true,timeout:2200,maxBuffer:4096,encoding:'utf8'},(error,output)=>{
      const row=!error && /^\s*(\d+)\s*,\s*(\d+)\s*$/.exec(output);
      resolve(row ? {total:Number(row[1]),free:Number(row[2])} : null);
    });
  });
}

// One non-overlapping sampler for all eligible tasks. No background polling
// while idle. A missing driver or a failed sample restores the old policy.
function createGpuMonitor({sample,now,changed,maxShared}) {
  let active=false, inFlight=false, timer=null, first=false, budget=null;
  async function poll() {
    if(inFlight || !active)return;
    inFlight=true;
    let value=null;
    try { value=gpuBudget(await sample(),maxShared,now()); } catch {}
    inFlight=false;
    if(!active)return;
    first=false;
    budget=value;
    changed();
    if(active) {
      timer=setTimeout(poll,budget?5000:30000);
      timer.unref?.();
    }
  }
  return {
    watch(on) {
      if(!sample || active===on)return;
      active=on;
      if(active) {
        first=true;
        poll();
      } else {
        clearTimeout(timer);
        budget=null;
        first=false;
      }
    },
    get limit(){return first?1:budget?.gpuSharedLimit ?? maxShared;},
    get reading(){return budget;},
  };
}

function diskFree(folder,io=fs) {
  try {
    const st=io.statfsSync(folder);
    const value=Number(st.bavail)*Number(st.bsize);
    if(Number.isSafeInteger(value) && value>=0)return value;
  } catch {}
  return null;
}

function checkVideoSpace(folder,bytes,io) {
  const free=diskFree(folder,io);
  if(free==null)return null;
  const remaining=free-Math.max(0,bytes)-128*MiB;
  if(remaining<0) {
    throw Object.assign(new Error('磁盘可用空间不足'),{code:'NO_SPACE'});
  }
  return remaining;
}

module.exports={gpuBudget,nvidiaSample,createGpuMonitor,diskFree,checkVideoSpace};
