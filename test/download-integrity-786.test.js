'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createHash} = require('node:crypto');
const create = require('../main/fast-download');
const {batchJobs,createWindow}=require('../main/download-window');
const {request}=require('../main/download-policy');
const hash=b=>createHash('sha256').update(b).digest('hex');
const input=Buffer.from('0123456789'.repeat(5000));
const origin='https://huggingface.co/model/resolve/1234/data.bin';
function fixture(t, body=input) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fufu 下载 786-'));
  t.after(()=>{
    assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('fufu 下载 786-'));
    for(const file of fs.readdirSync(root))fs.unlinkSync(path.join(root,file));
    fs.rmdirSync(root);
  });
  const dest=path.join(root,'weight.bin');
  const opts={urls:[origin],dest,minSize:1,expectSize:body.length,
    maxSize:body.length,noProbe:true,...create.pure.pinnedPlan(body.length,origin,hash(body))};
  return {root,dest,opts,read:()=>fs.readFileSync(dest),run:(nodeFetch,o)=>create({fs,path,nodeFetch}).downloadFast({...opts,...o})};
}
function response(body,range,etag='"current"') {
  const m=range && /^bytes=(\d+)-(\d*)$/.exec(range);
  const start=m?Number(m[1]):0,end=m?.[2]?Number(m[2]):body.length-1;
  const headers={etag,'content-length':end-start+1};
  if(m)headers['content-range']='bytes '+start+'-'+end+'/'+body.length;
  return new Response(body.subarray(start,end+1),{status:m?206:200,headers});
}

test('an invalid split layout cannot masquerade as a complete manifest',()=>{
  for(const [n,parts] of [[create.PART_CHUNK+1,1],[create.PART_CHUNK+1,3],[99,1.1],[-1,1],[0,1]])
    assert.equal(create.pure.partsLayoutOk(n,parts),false);
  assert.equal(create.pure.partsLayoutOk(create.PART_CHUNK+1,2),true);
});

test('compressed HTTP body is validated against decoded bytes and cannot define file offsets',async t=>{
  const q=fixture(t);
  const headers={'content-encoding':'br','content-length':'1623'};
  assert.equal(create.pure.totalOfHeaders(headers),0);
  assert.equal(create.pure.totalOfHeaders({'content-encoding':'identity','content-length':'1623'}),1623);
  const partial=new Response(input,{status:206,headers:{...headers,'content-range':'bytes 0-1622/1623'}});
  assert.equal(require('../main/download-policy').rangeInfo(partial,0,1622,1623),null);
  await q.run(async()=>new Response(input,{headers}));
  assert.deepEqual(q.read(),input);
});

test('a pinned small file skips duplicate mirror probes and still validates the digest',async t=>{
  const q=fixture(t),calls=[],bad=Buffer.alloc(input.length,0), backup='https://cdn.invalid/file';
  await q.run(async(url,o)=>{
    calls.push([url,o.headers.Range]);
    return response(url===origin?bad:input);
  },{urls:[origin,backup]});
  assert.deepEqual(calls,[[origin,undefined],[backup,undefined]]);
  assert.deepEqual(q.read(),input);
  assert.deepEqual(fs.readdirSync(q.root),['weight.bin']);
});

test('unknown old .part data is not trusted even when 206 and length match',async t=>{
  const q=fixture(t),calls=[];
  fs.writeFileSync(q.dest+'.part',Buffer.alloc(512,0xff));
  await q.run(async(_url,o)=>{calls.push(o.headers.Range);return response(input,o.headers.Range);},
    {resumeKey:'',expectedSha256:''});
  assert.deepEqual(calls,['bytes=512-',undefined]);
  assert.deepEqual(q.read(),input);
});

for(const percent of [10,50,90])test('cancel at '+percent+'%, restart in a new downloader from another source and validate',async t=>{
  const q=fixture(t),ctrl=new AbortController(),n=input.length*percent/100;
  await assert.rejects(q.run(async()=>new Response(input.subarray(0,n),{
    headers:{'content-length':input.length,etag:'"original"'}}),{
    ctrl,onProgress:p=>{if(p.received===n)ctrl.abort();},
    urls:[origin+'?signature=MUST_NOT_PERSIST'],
  }),e=>e.cancelled===true);
  assert.equal(fs.statSync(q.dest+'.part').size,n);
  assert.doesNotMatch(fs.readFileSync(q.dest+'.part.meta','utf8'),/signature|MUST_NOT_PERSIST|huggingface/);
  const calls=[];
  await q.run(async(_url,o)=>{
    calls.push([o.headers.Range,o.headers['If-Range']]);
    return response(input,o.headers.Range,'"mirror"');
  },{urls:['https://cdn.invalid/data']});
  assert.deepEqual(calls,[['bytes='+n+'-',undefined]]);
  assert.deepEqual(q.read(),input);
  assert.deepEqual(fs.readdirSync(q.root),['weight.bin']);
});

test('truncated response retains its prefix and resumes with a strong validator',async t=>{
  const q=fixture(t),calls=[];
  await q.run(async(_url,o)=>{
    calls.push([o.headers.Range,o.headers['If-Range']]);
    if(calls.length===1)return new Response(input.subarray(0,777),{headers:{etag:'"current"','content-length':input.length}});
    return response(input,o.headers.Range);
  });
  assert.deepEqual(calls,[[undefined,undefined],['bytes=777-','"current"']]);
  assert.deepEqual(q.read(),input);
});

test('changed ETag never joins old and new response bytes',async t=>{
  const q=fixture(t),calls=[];
  await q.run(async(_url,o)=>{
    calls.push(o.headers.Range);
    if(calls.length===1)return new Response(Buffer.alloc(100,0xff),{headers:{etag:'"past"','content-length':input.length}});
    return response(input,o.headers.Range);
  });
  assert.deepEqual(calls,[undefined,'bytes=100-',undefined]);
  assert.deepEqual(q.read(),input);
});

test('old full segments and a short digest-prefix collision cannot be reused',async t=>{
  const body=Buffer.alloc(4*1024*1024,0xb1);
  const q=fixture(t,body),span=body.length/2,calls=[],key=hash(body);
  fs.writeFileSync(q.dest+'.fs0',Buffer.alloc(span,0xcc));
  fs.writeFileSync(q.dest+'.fs1.'+key.slice(0,16)+'.'+span+'.part',Buffer.alloc(750,0xdd));
  fs.writeFileSync(q.dest+'.segments.meta',JSON.stringify({
    v:1,key:key.slice(0,16)+'0'.repeat(48),total:body.length,span,expect:key,
  }));
  await q.run(async(_url,o)=>{calls.push(o.headers.Range);return response(body,o.headers.Range);},
    {segMax:2,concurrency:1,singleStream:false});
  assert.deepEqual(calls,['bytes=0-0','bytes=0-'+(span-1),'bytes='+span+'-'+(body.length-1)]);
  assert.deepEqual(q.read(),body);
  assert.deepEqual(fs.readdirSync(q.root),['weight.bin']);
});

test('a damaged retained segment fails merged SHA and is replaced by a verified full stream',async t=>{
  const body=Buffer.alloc(4*1024*1024,0xaa);
  const q=fixture(t,body),span=body.length/2,calls=[],key=hash(body);
  fs.writeFileSync(q.dest+'.segments.meta',JSON.stringify({v:1,key,total:body.length,span,expect:key}));
  fs.writeFileSync(q.dest+'.fs0',Buffer.alloc(span,0xdd));
  await q.run(async(_url,o)=>{calls.push(o.headers.Range);return response(body,o.headers.Range);},
    {segMax:2,concurrency:1,singleStream:false});
  assert.deepEqual(calls,['bytes='+span+'-'+(body.length-1),undefined]);
  assert.deepEqual(q.read(),body);
  assert.deepEqual(fs.readdirSync(q.root),['weight.bin']);
});

test('a 429 on one source does not stall a healthy alternate', {timeout:2000},async t=>{
  const q=fixture(t),calls=[];
  await q.run(async(url)=>{
    calls.push(url);
    if(url===origin)return new Response('',{status:429,headers:{'Retry-After':'20'}});
    return response(input);
  },{urls:[origin,'https://cdn.invalid/data']});
  assert.equal(calls.length,2);
  assert.deepEqual(q.read(),input);
});

test('official credentials cannot reappear after a redirect round trip',async()=>{
  const seen=[];
  await request(async(url,o)=>{
    seen.push([new URL(url).hostname,o.headers.Authorization,o.headers.Cookie,o.credentials]);
    return seen.length<3 ? new Response('',{status:307,headers:{
      location:seen.length===1?'https://cdn.invalid/object':origin
    }}):response(input);
  },origin,{Authorization:'Bearer test',Cookie:'secret'});
  assert.deepEqual(seen,[['huggingface.co','Bearer test',undefined,'omit'],
    ['cdn.invalid',undefined,undefined,'omit'],['huggingface.co',undefined,undefined,'omit']]);
});

test('readable refusal, proxy, DNS, and TLS errors survive batching without sensitive detail',async t=>{
  const q=fixture(t);
  for(const [cause,re] of [['ECONNREFUSED',/连接被拒绝/],['ERR_PROXY_CONNECTION_FAILED',/代理不可达/],['ENOTFOUND',/域名解析/],['CERT_HAS_EXPIRED',/证书验证/]]){
    const fast=create({fs,path,nodeFetch:async()=>{throw Object.assign(Error('fetch failed'),{
      cause:Object.assign(Error('https://server.invalid/?token=SECRET'),{code:cause})});}});
    await assert.rejects(fast.downloadMany([q.opts]),e=>re.test(e.message)&&!/SECRET|server\.invalid/.test(e.message));
  }
});
test('disk check finds the existing volume before nested install directories exist',t=>{
  const q=fixture(t),seen=[];
  const probed=create({path,fs:{...fs,statfsSync:dir=>{
    seen.push(dir);
    if(dir!==q.root)throw Object.assign(Error(),{code:'ENOENT'});
    return {bavail:90,bsize:1};
  }}});
  assert.throws(()=>probed.checkDiskSpace(path.join(q.root,'a','b','file'),100),e=>e.code==='ENOSPC'&&e.required===105);
  assert.equal(seen.at(-1),q.root);
});

test('up to six adaptive slots per host, lossless cancellation and independent origins',async()=>{
  const w=createWindow(),releases=[];
  for(let i=0;i<6;i++)releases.push(await w.acquire('a'));
  const ctrl=new AbortController();
  const blocked=w.acquire('a',ctrl.signal);
  (await w.acquire('b'))();
  ctrl.abort();
  await assert.rejects(blocked,e=>e.cancelled);
  releases.forEach(done=>{done();done();});
  assert.equal(w.lanes('a',2,53,4),4);
  w.observe('a',{error:Error('HTTP 429')});
  assert.equal(w.lanes('a',2,53,4),1);
  assert.equal(w.lanes('b',2,4,4),2);
});

test('mixed batches start a weight alongside priority configs without changing user order',()=>{
  const jobs=batchJobs(['weight.bin','a.json','b.txt','c.yml','other.bin'].map(dest=>({dest})),3);
  assert.deepEqual(jobs.map(job=>job.index),[1,2,0,3,4]);
});
