'use strict';
const path = require('node:path');

// In-memory observations only. Never retain request paths, credentials or signed URLs.
function createWindow(now = Date.now) {
  const recent = new Map();
  function observe(host, { elapsed, firstByte, writeMs, bytes, error }) {
    if (!host || error?.cancelled) return;
    const time = now();
    if (error && !/429|503|timeout|timed out|超时|速度过低|限流|ECONNRESET/i.test(String(error.message || error.status))) return;
    if (!error && bytes < 128 * 1024) return;
    const last = recent.get(host);
    const prev = last && time - last.time < 120000 ? last : {};
    const rate = bytes / Math.max(1, elapsed);
    const slow = error || (writeMs >= 100 && writeMs / elapsed > 0.6) ||
      (firstByte > 3000 && rate < 512) ||
      (prev.rate && elapsed > 2000 && rate < 0.35 * prev.rate);
    const pressure = error ? 3 : slow ? Math.min(3, (prev.pressure || 0) + 1)
      : Math.max(0, (prev.pressure || 0) - 1);
    if (!last && recent.size >= 64) recent.delete(recent.keys().next().value);
    recent.set(host, { time, pressure, rate: error ? prev.rate : prev.rate ? prev.rate * 0.75 + rate * 0.25 : rate,
      until: error ? Math.max(prev.until || 0, time + Math.max(1000, error.retryMs || 0)) : prev.until });
  }
  function limit(host, max) {
    const s = recent.get(host);
    if (!s || now() - s.time > 120000) return max;
    if (s.until > now()) return 1;
    return Math.max(1, Math.ceil(max / (1 + s.pressure)));
  }
  function lanes(host, requested, firstByteMs, segments) {
    // Only jobs that explicitly opt in may widen. Never change the on-disk
    // range layout or push a throttled origin past its current window.
    const s = recent.get(host);
    const slow = firstByteMs >= 45 || (s?.rate && now()-s.time < 120000 && s.rate < 6*1024);
    const target = slow && requested > 1 ? Math.max(requested, Math.min(4,segments)) : requested;
    return limit(host,target);
  }
  // Bound aggregate parallelism across simultaneous weight downloads. A
  // cancelled slot must not issue a request when it reaches the front.
  const live = new Map();
  function acquire(host, signal) {
    const pool = live.get(host) || { active:0, wait:[] };
    live.set(host,pool);
    return new Promise((resolve,reject)=>{
      const pump = () => {
        while (pool.wait.length && pool.active < limit(host,6)) {
          pool.active++;
          pool.wait.shift()();
        }
        if (!pool.active && !pool.wait.length) live.delete(host);
      };
      const grant = () => {
        signal?.removeEventListener('abort',abort);
        let done=false;
        resolve(()=>{ if(!done){ done=true; pool.active--; pump(); } });
      };
      const abort = () => {
        const i = pool.wait.indexOf(grant);
        if (i>=0) pool.wait.splice(i,1);
        reject(Object.assign(Error('已取消下载'),{cancelled:true}));
        pump();
      };
      if(signal?.aborted)return abort();
      signal?.addEventListener('abort',abort,{once:true});
      pool.wait.push(grant);
      pump();
    });
  }
  function measure(host) {
    const start = now();
    let firstByte, bytes = 0, writeMs = 0;
    return {
      written(n, since) {
        if (firstByte === undefined) firstByte = since - start;
        bytes += n;
        writeMs += now() - since;
      },
      finish(error) { observe(host, { elapsed: now() - start, firstByte, bytes, writeMs, error }); },
    };
  }
  return { measure, observe, limit, lanes, acquire };
}

// Keep original indices for callbacks and return values. Sharing never crosses a caller's batch.
function batchJobs(list, concurrency=1) {
  const destinations = new Map();
  for (const [i, item] of list.entries()) {
    const dest = path.resolve(item.dest);
    const key = process.platform === 'win32' ? dest.toLowerCase() : dest;
    const other = destinations.get(key);
    if (other) {
      const a = list[other.index];
      const comparable = x => JSON.stringify([x.urls, x.preferredUrl, x.headers, x.expectSize, x.minSize, x.maxSize, x.singleStream, x.segMax, x.concurrency, x.adaptiveStreams, x.noProbe, x.expectedSha256, x.hostRank]);
      if (!a.resumeKey || a.resumeKey !== item.resumeKey || a.ctrl !== item.ctrl ||
          a.isUserAbort !== item.isUserAbort || comparable(a) !== comparable(item)) {
        throw new Error('同一目标文件存在不同下载请求');
      }
      other.indices.push(i);
    } else {
      const small = item.expectSize > 0 && item.expectSize <= 256 * 1024 || /\.(json|ya?ml|ini|txt|cfg)$/i.test(dest);
      destinations.set(key, { index: i, indices: [i], priority: small ? 0 : 1 });
    }
  }
  const jobs=[...destinations.values()].sort((a,b)=>a.priority-b.priority);
  // Let configuration files lead, but do not serialize the first weight
  // behind a long queue of manifests. Keep one lane on the critical path.
  if(concurrency>1){
    const firstWeight=jobs.findIndex(j=>j.priority===1);
    if(firstWeight>=concurrency)jobs.splice(concurrency-1,0,jobs.splice(firstWeight,1)[0]);
  }
  return jobs;
}
module.exports = { createWindow, batchJobs };
