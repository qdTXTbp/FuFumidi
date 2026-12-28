'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { firstMetadata, fetchManifest, FORMAT } = require('../main/update_sign');
const { slowSegment } = require('../main/fast-download').pure;

test('a slow primary does not block a valid backup, losers are canceled', async () => {
  const calls=[];
  const net={fetch:async (url,{signal})=>{
    calls.push({url,signal});
    if (url==='slow') return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('abort'))));
    const version=url==='stale'?'7.8.1':'7.8.2';
    return new Response(JSON.stringify({format:FORMAT,version}));
  }};
  const hit=await fetchManifest(['slow','stale','current','unused'],net,m=>m.version==='7.8.2',true);
  assert.deepEqual(calls.map(c=>c.url),['slow','stale','current']);
  assert.ok(calls[0].signal.aborted);
  assert.equal(hit.url,'current');
  assert.equal(hit.manifest.version,'7.8.2');
});

test('healthy preferred route wins alone, failed endpoints are deduplicated',async ()=>{
  const log=[];
  const result=await firstMetadata(['a','a','b','c'],async url=>{
    log.push(url);
    if (url==='a') throw Error('unavailable');
    return url;
  });
  assert.equal(result,'b');
  assert.deepEqual(log,['a','b']);
  assert.equal(await fetchManifest(['bad','wrong'],{fetch:async u=>new Response(u==='bad'?'{':'{}')}),null);
});

test('request cap and cancellation stop queued and active metadata work',async ()=>{
  let started=0, canceled=0;
  const ctrl=new AbortController();
  const task=firstMetadata([1,2,3,4,5],async (_,signal)=>{
    return new Promise(resolve=>{
      signal.addEventListener('abort',()=>{canceled++; resolve(null);});
      if (++started===3) setTimeout(()=>ctrl.abort(),10);
    });
  },ctrl.signal,1);
  assert.equal(await task,null);
  assert.equal(started,3);
  assert.equal(canceled,3);
});

test('avoid swapping a near-complete segment or mistaking warmup for persistent throttling',()=>{
  const mb=1024**2;
  assert.equal(slowSegment(11000,1024,5*mb),false);
  assert.equal(slowSegment(12000,12*96*1024,4*mb),false);
  assert.equal(slowSegment(12001,1024,mb),false);
  assert.equal(slowSegment(12001,mb,3*mb),true);
});
