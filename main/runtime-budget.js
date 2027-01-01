'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {execFile} = require('node:child_process');
const MiB = 1024 ** 2;
const admissionCap=value=>Number.isFinite(value)?Math.max(1,Math.floor(value)):4;

// These are admission heuristics, not hard allocator limits. The engine still
// measures available memory in each worker. Never evict a running task.
function gpuBudget(sample, maxShared, at) {
  const total = sample?.total, free = sample?.free;
  if (!Number.isSafeInteger(total) || total <= 0 || !Number.isSafeInteger(free) || free < 0 || free > total) return null;
  // Engine default (MiB). Account for DWM, graphics and non-Torch pools.
  const reserve = Math.min(2560,Math.max(384,Math.floor(total/12),Math.floor((total-4096)/3)));
  const usable = Math.max(0,free-reserve);
  return {
    gpuTotalMiB:total, gpuFreeMiB:free, gpuReserveMiB:reserve, sampledAt:at,
    gpuSharedLimit:Math.max(1,Math.min(admissionCap(maxShared),Math.floor(usable / 2560))),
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
function createGpuMonitor({sample,now=Date.now,changed,maxShared}) {
  const cap=admissionCap(maxShared);
  let active=false, inFlight=false, timer=null, first=false, budget=null, generation=0;
  // Match the task drawer's freshness window. A sleeping OS can resume the
  // queue before the polling timer or deliver a result from before standby.
  const stale=(start,end)=>end-start>15000 || start-end>1000;
  async function poll(retry=false) {
    if(inFlight || !active)return;
    const cycle=generation, started=now();
    inFlight=true;
    let reading=null;
    try { reading=gpuBudget(await sample(),cap,now()); } catch {}
    inFlight=false;
    if(!active)return;
    // A quick cancel and restart may have happened while nvidia-smi was
    // running. Keep the new queue at one slot until its own reading arrives.
    if(cycle!==generation)return poll();
    first=stale(started,reading?.sampledAt ?? now());
    budget=first?null:reading;
    if(first && !retry)return poll(true);
    changed();
    if(active && cycle===generation) {
      timer=setTimeout(poll,(budget || first)?5000:30000);
      timer.unref?.();
    }
  }
  return {
    watch(on) {
      if(!sample)return;
      const refresh=on && budget && stale(budget.sampledAt,now());
      if(active===on && !refresh)return;
      generation++;
      clearTimeout(timer);
      active=on;
      budget=null;
      first=active;
      if(active)poll();
    },
    get limit(){return first?1:budget?.gpuSharedLimit ?? cap;},
    get reading(){return budget;},
  };
}

function diskFree(folder,io=fs) {
  try {
    const st=io.statfsSync(folder);
    const available=Number(st.bavail),blockSize=Number(st.bsize);
    if(!Number.isSafeInteger(available) || available<0 || !Number.isSafeInteger(blockSize) || blockSize<=0)return null;
    const value=available*blockSize;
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

// Each service tracks only unfinished allocations. statfs already counts data
// written by a stream, so reserving its entire estimate again would double bill
// it. Share the 16 MiB polling allowance between writers on the same device.
function createVideoSpaceBudget(io=fs) {
  const active=new Set();
  function device(folder) {
    try {
      const dev=io.statSync(folder).dev;
      if(Number.isSafeInteger(dev) && dev>0)return 'dev:'+dev;
    } catch {}
    return path.parse(path.resolve(folder)).root.toLowerCase();
  }
  function pending(entry) {
    const written=entry.written();
    return Math.max(0,entry.bytes-(Number.isSafeInteger(written) && written>0?written:0));
  }
  return function reserve(folder,bytes,written=()=>0,minimumFree=128*MiB) {
    const key=device(folder);
    const volume=[...active].find(other=>other.volume.key===key)?.volume ?? {key,allowance:0,checkedAt:0};
    const entry={volume,bytes,written,minimumFree};
    function check(chunk=0) {
      let needed=Math.max(chunk,pending(entry));
      let floor=minimumFree;
      for(const other of active)if(other!==entry && other.volume===volume){
        needed+=pending(other);
        floor=Math.max(floor,other.minimumFree);
      }
      // A mux watchdog may notice external disk use between two IPC writes.
      // Invalidate the shared allowance even when the check is about to fail.
      volume.allowance=0;
      return checkVideoSpace(folder,needed+Math.max(0,floor-128*MiB),io);
    }
    check();
    active.add(entry);
    return {
      check,
      beforeWrite(chunk) {
        // A paused encoder may resume after another process fills the drive.
        // Expire the shared polling allowance by elapsed time as well as bytes.
        const at=Date.now();
        if(chunk>=volume.allowance || at<volume.checkedAt || at-volume.checkedAt>=1000) {
          volume.allowance=Math.min(16*MiB,check(chunk)??Infinity);
          volume.checkedAt=at;
        } else volume.allowance-=chunk;
      },
      release(){active.delete(entry);},
    };
  };
}

// Main-process video, WAV encoding and local decoding can all target the
// same disk. Count their pending writes once, using the largest free-space
// floor on that volume. Separate filesystem adapters retain independent state.
const mediaBudgets=new WeakMap();
function mediaSpaceBudget(io=fs){
  if(!mediaBudgets.has(io))mediaBudgets.set(io,createVideoSpaceBudget(io));
  return mediaBudgets.get(io);
}

module.exports={gpuBudget,nvidiaSample,createGpuMonitor,diskFree,checkVideoSpace,createVideoSpaceBudget,mediaSpaceBudget};
