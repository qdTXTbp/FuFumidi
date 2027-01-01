'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {createServer}=require('node:http');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {once}=require('node:events');
const {createCommunity,urlsFor,validateIndex}=require('../main/rhythm');
const sample=require('../community/rhythm/index.json');
const level=sample.levels[0];
const sha=buf=>createHash('sha256').update(buf).digest('hex');
const raw=fs.readFileSync(path.join(__dirname,'../community/rhythm/objects',level.hash));

function fakeTask(log) {
  return id=>({ctrl:new AbortController(),isUserAbort:{aborted:false},progress(){},
    done:()=>log.push([id,'done']),fail:()=>log.push([id,'failed']),canceled:()=>log.push([id,'canceled'])});
}

test('offline six-key study includes its own MIDI, round-trips exactly and both repository URLs obey preferences',async()=>{
  const {openPack,makePack}=await import('../frontend/src/core/rhythm/package.js');
  const {record,music,bytes}=await openPack(raw,undefined,level);
  assert.equal(record.chart.lanes,6);
  assert.equal(record.kind,'standard');
  assert.equal(new Set(record.chart.targets.map(v=>v.lane)).size,6);
  assert.equal(music.key,record.chart.musicKey);
  const {body,row}=await makePack({...record,music,bytes,rights:true});
  assert.equal(sha(raw),level.hash);
  assert.deepEqual(row,level);
  assert.deepEqual(Buffer.from(body),raw);
  const {files,levels}=validateIndex(sample);
  assert.deepEqual(levels,[row]);
  assert.equal(files.get(row.hash),raw.length);
  const a=urlsFor('index.json','cnb'),b=urlsFor('index.json','github');
  assert.match(a[0],/^https:\/\/cnb\.cool\/FuFuCloud-mirror\/FuFuMIDI\/-\/git\/raw\/master\/community\/rhythm\/index\.json$/);
  assert.match(b[0],/^https:\/\/raw\.githubusercontent\.com\/qdTXTbp\/FuFumidi\/master\/community\/rhythm\/index\.json$/);
  assert.deepEqual(a,[...b].reverse());
  assert.ok(urlsFor(row.hash,'auto')[0].endsWith('/objects/'+row.hash));
  for(const file of ['https://invalid.test','..','folder/a',[row.hash],null])assert.throws(()=>urlsFor(file,'auto'),/badCatalog/);
});

test('only catalogued objects are admitted. Reject conflicting duplicates, undeclared media and oversize parts',()=>{
  const part={hash:'d'.repeat(64),size:32};
  const media={...part,parts:[part.hash]};
  const deluxe={...level,kind:'deluxe',parts:[part],media:[media]};
  assert.equal(validateIndex({schema:1,levels:[deluxe]}).files.size,2);
  for(const rows of [[level,level],[{...level,id:undefined}],[{...level,hash:[level.hash]}],[{...level,lanes:4}],[{...level,lanes:undefined}],
    [{...level,size:65*1024**2}],[{...level,parts:[part]}],[{...deluxe,media:[]}],
    [{...deluxe,parts:[{...part,size:9*1024**2}]}],[{...deluxe,media:[{...media,size:30}]}],
    [level,{...level,id:'second',size:5}],[{...level,devices:['unknown']}]]){
    assert.throws(()=>validateIndex({schema:1,levels:rows}),/badCatalog/);
  }
});

test('obsolete catalogue rows never authorize downloads or suppress a valid six-key level',async()=>{
  const old={...level,id:'retired',hash:'9'.repeat(64),lanes:4};
  const implicit={...level,id:'absent',hash:'7'.repeat(64),lanes:undefined};
  const index=Buffer.from(JSON.stringify({schema:1,levels:[old,level,implicit]}));
  const api=createCommunity({source:()=>'auto',task:fakeTask([]),fast:{downloadBuffer:async()=>({ok:true,bytes:index})}});
  assert.deepEqual((await api.catalog()).levels,[level]);
  for(const row of [old,implicit])assert.equal((await api.read(row.hash)).error,'unknownObject');
});

test('two local mirrors exercise real shared download code, fallback, verification and cleanup',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fu-rhythm-dl-'));
  let objectFailure='',badIndex=false;
  const calls=[],stats=[];
  const server=createServer((req,res)=>{
    calls.push(req.url);
    const index=req.url.endsWith('index.json');
    const bad=req.url.startsWith('/first/');
    if(!index&&objectFailure==='missing')return res.writeHead(404,{Connection:'close'}).end();
    const content=index?Buffer.from(JSON.stringify(badIndex&&bad?{schema:0}:sample))
      :bad||objectFailure==='corrupt'?Buffer.alloc(raw.length,1):raw;
    res.writeHead(200,{'Content-Length':content.length,'Content-Type':'application/octet-stream',
      Connection:'close'});
    res.end(req.method==='HEAD'?undefined:content);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{
    server.closeAllConnections();server.close();
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const addr='http://127.0.0.1:'+server.address().port;
  const api=createCommunity({fast:require('../main/fast-download')({net:null,fs,path}),
    getCache:()=>dir,task:fakeTask(stats),source:()=>'cnb',
    startUrls:(key,source)=>{assert.equal(source,'cnb');return [addr+'/first/'+key,addr+'/second/'+key];}});
  assert.equal((await api.read(level.hash)).error,'unknownObject');
  assert.deepEqual(calls,[]);
  badIndex=true;
  assert.deepEqual((await api.catalog()).levels,[level]);
  assert.deepEqual(calls.slice(0,2),['/first/index.json','/second/index.json']);
  const got=await api.read(level.hash);
  assert.ok(got.ok,got.error);
  assert.deepEqual(Buffer.from(got.data),raw);
  const mirrors=['/first/'+level.hash,'/second/'+level.hash];
  assert.deepEqual(calls.slice(2),mirrors);
  assert.deepEqual(fs.readdirSync(dir),[]);
  for(const [failure,error] of [['corrupt','badHash'],['missing','downloadError']]){
    objectFailure=failure;
    const before=calls.length;
    assert.deepEqual(await api.read(level.hash),{ok:false,error});
    assert.deepEqual(calls.slice(before),mirrors);
    assert.deepEqual(fs.readdirSync(dir),[]);
  }
  assert.deepEqual(stats.map(v=>v[1]),['done','done','failed','failed']);
});

test('cancellation stops fallback, rejects duplicate jobs and permits a later refresh',async()=>{
  let attempts=0;
  const log=[];
  const api=createCommunity({getCache:()=>'',source:()=>'auto',task:fakeTask(log),
    fast:{downloadBuffer:({ctrl})=>{
      if(++attempts>1)return {ok:true,bytes:Buffer.from(JSON.stringify(sample))};
      return new Promise((_,reject)=>ctrl.signal.addEventListener('abort',()=>reject(Error('canceled'))));
    }}});
  const first=api.catalog();
  assert.equal((await api.catalog()).error,'busy');
  assert.equal(api.cancel('index'),true);
  assert.equal((await first).canceled,true);
  assert.equal(attempts,1);
  assert.equal(api.cancel('index'),false);
  assert.ok((await api.catalog()).ok);
  assert.deepEqual(log,[['index','canceled'],['index','done']]);
});
