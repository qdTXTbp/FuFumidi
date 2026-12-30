'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {createCommunity,validateIndex}=require('../main/rhythm');
const {checkEntry,sourceList,releaseTag,hash,mirrorBudget,readDirectory}=require('../main/rhythm-directory');
const {publish,receiptState,publicFiles}=require('../main/rhythm-publish');
const {compile}=require('../scripts/rhythm-directory.cjs');
const bytes=Buffer.from('4d546864000000060000000101e04d54726b0000000c00903c508160803c0000ff2f00','hex');
const digest=hash(bytes);
const metadata={schema:2,id:'qa-local',kind:'midi',mime:'audio/midi',size:bytes.length,hash:digest,musicKey:digest+'.0',sequence:0,
  version:1,author:'雪',title:'节拍校验',license:'CC0',credit:'QA',minimum:'7.7.2',duration:240,allowMirror:true,hosts:[{platform:'github',repo:'fixture/works'}]};
const quota={available:20*1024**3,used:0,reserve:11*1024**3,pending:0,history:0};
const item={entry:metadata,status:'listed'};
const apiTask=()=>({ctrl:new AbortController(),isUserAbort:{aborted:false},progress(){},done(){},fail(){},canceled(){}});
function folder(t){
  const p=fs.mkdtempSync(path.join(os.tmpdir(),'fu-772-dir-'));
  t.after(()=>fs.rmSync(p,{force:true,recursive:true}));return p;
}
test('six-key workshop verifies body and metadata and ignores retired rows before resolving downloads',async()=>{
  const {openPack,makePack}=await import('../frontend/src/core/rhythm/package.js');
  const {submission,inspect}=await import('../frontend/src/core/rhythm/submission.js');
  const {installLevel}=await import('../frontend/src/core/rhythm/community.js');
  const {matchReplay}=await import('../frontend/src/core/rhythm/match.js');
  const {leaderboard}=await import('../frontend/src/core/rhythm/archive.js');
  const level=require('../community/rhythm/index.json').levels[0];
  const body=fs.readFileSync(path.join(__dirname,'../community/rhythm/objects',level.hash));
  const {record,music,bytes}=await openPack(body);
  const form={...level,platform:'github',repo:'fixture/works',credit:'FuFumidi',license:'CC0',rights:true};
  const {entry,files}=await submission(form,{chart:record.chart,music,bytes});
  assert.equal(checkEntry(entry,validateIndex,{submission:true}).lanes,6);
  assert.equal(publicFiles(entry,[files[0].data]).length,1);
  assert.equal((await inspect(entry,files[0].data)).record.chart.lanes,6);
  const rows=[entry];
  for(const lanes of [4,undefined,'6',null]){
    const chart={...record.chart,lanes};
    const badRow={...entry,lanes,id:'retired',hash:'2'.repeat(64)};
    assert.throws(()=>checkEntry(badRow,validateIndex,{submission:true}),/badCatalog/);
    assert.throws(()=>compile([{entry:badRow,status:'listed'}],quota),/badCatalog/);
    await assert.rejects(submission(form,{chart,music,bytes}),/invalidChart/);
    await assert.rejects(makePack({...record,chart,music,bytes,rights:true}),/invalidChart/);
    await assert.rejects(installLevel(body,badRow),/invalidChart/);
    await assert.rejects(matchReplay({options:{lanes}}),/badReplay/);
    if(lanes===4||lanes==null)rows.push(badRow);
    const raw=JSON.parse(body);
    raw.chart.lanes=lanes;
    const spoof=Buffer.from(JSON.stringify(raw));
    const fake={...entry,hash:hash(spoof),size:spoof.length};
    assert.throws(()=>publicFiles(fake,[spoof]),/badCatalog/);
    await assert.rejects(inspect(fake,spoof),/invalidChart/);
    await assert.rejects(openPack(spoof),/invalidChart/);
    await assert.rejects(installLevel(spoof),/invalidChart/);
  }
  const malformed=JSON.parse(body);
  malformed.chart.variants=[{level:'5',id:'low',lanes:4,targets:[],events:[]}];
  await assert.rejects(openPack(Buffer.from(JSON.stringify(malformed))),/invalidChart/);
  const objects=new Map(),paths=new Map(),payload=Buffer.from(JSON.stringify(rows));
  const shards=[{kind:entry.kind,hash:hash(payload),size:payload.length}];
  const get=async(url,part)=>part?rows:{schema:2,shards};
  assert.deepEqual(await readDirectory(entry.hosts[0],get,validateIndex,'auto',objects,paths),[entry]);
  assert.deepEqual([...objects.keys()],[entry.hash]);
  assert.deepEqual([...paths.keys()],[entry.hash]);
  const ranked=[6,4,undefined].map((lanes,i)=>({lanes,category:'ranked',score:i+1,board:'board'}));
  assert.deepEqual(leaderboard(ranked,'board'),[ranked[0]]);
});
test('author manifests limit public fields, permissions, paths, sequence and content type',()=>{
  assert.equal(checkEntry(metadata,validateIndex),metadata);
  for(const bad of [{token:'abc'},{description:'C:/Voices/file'},{title:'file:///d/song'},{author:'\u202efilename'},
    {musicKey:digest+'.1'},{musicKey:'a'.repeat(64)+'.0'},{hosts:[{platform:'github',repo:'qdTXTbp/FuFumidi'}]},
    {hosts:[{platform:'github',repo:'me/../you'}]},{hosts:[{platform:'github',repo:'a/b',url:'https://example.invalid'}]},
    {level:{}},{size:9999999999},{colors:['null']},{duration:0},{mirror:{state:'active'}},{mirror:null}]){
    assert.throws(()=>checkEntry({...metadata,...bad},validateIndex,{submission:true}),/badCatalog/);
  }
  assert.throws(()=>publicFiles(metadata,[Buffer.alloc(bytes.length)]),/badHash/);
  assert.throws(()=>publicFiles({...metadata,kind:'background',mime:'image/jpeg'},[bytes]),/badCatalog/);
  assert.throws(()=>publicFiles(metadata,[bytes,bytes]),/badCatalog/);
});
test('10,000 listings round-trip as deterministic bounded metadata shards, only one common object',async t=>{
  const records=Array.from({length:10000},(_,i)=>({entry:{...metadata,id:'qa-'+i},status:'listed'}));
  records.push({...item,status:'withdrawn',privateNote:'must stay private'}, {...item,status:'changes'});
  const {files,objects}=compile(records);
  assert.equal(objects,1);
  assert.deepEqual(files,compile(records.reverse()).files);
  for(const [name,data] of files){
    assert.match(name,/^(?:index|midi\/[0-9a-f]{64})\.json$/);
    assert.ok(data.length<=1024**2&&!data.includes('must stay private'));
  }
  const file=folder(t);let requests=0,bad=false,calls=0;
  const api=createCommunity({fast:{
    async downloadBuffer({url,maxBytes}){
      assert.ok(url.startsWith('https://raw.githubusercontent.com/fixture/directory/master/'));
      const data=files.get(url.split('/master/')[1]);assert.ok(data.length<=maxBytes);
      return {ok:true,bytes:bad&&url.includes('/midi/')?Buffer.alloc(data.length):data};
    },
    async downloadFast({dest,urls,resumeKey,singleStream}){
      calls++;assert.equal(urls.length,1);
      assert.equal(resumeKey,digest);assert.equal(singleStream,true);
      assert.ok(urls[0].startsWith('https://github.com/fixture/works/releases/download/'));
      assert.ok(urls[0].endsWith('/'+digest));requests++;fs.writeFileSync(dest,bytes);
    }
  },getCache:()=>file,source:()=>'github',task:apiTask});
  const ref={platform:'github',repo:'fixture/directory'};
  const result=await api.catalog(ref);
  assert.equal(result.items.length,10000);assert.equal(requests,0);
  bad=true;assert.equal((await api.catalog(ref)).error,'badHash');
  assert.equal((await api.read('0'.repeat(64))).error,'unknownObject');
  assert.deepEqual(Buffer.from((await api.read(digest)).data),bytes);
  assert.equal(calls,1);assert.deepEqual(fs.readdirSync(file),[]);
});
test('same version permits rehosting, never replacement. A withdrawn mirror keeps the author source',()=>{
  const entry={...metadata,hosts:[{platform:'cnb',repo:'fixture/works'}]};
  assert.equal(compile([{entry,previous:metadata,status:'listed'}]).works,1);
  assert.throws(()=>compile([item,item]),/duplicate/);
  assert.throws(()=>compile([{entry:{...entry,hash:'b'.repeat(64),musicKey:'b'.repeat(64)+'.0'},previous:metadata,status:'listed'}]),/versionConflict/);
  assert.equal(sourceList({...entry,mirror:{state:'withdrawn'}},digest,'github').length,1);
  assert.equal(sourceList({...entry,mirror:{state:'active'}},digest,'github').length,3);
  const mirror={...item,mirror:'active',verified:true};
  assert.throws(()=>compile([mirror]),/mirrorPaused/);
  assert.throws(()=>compile([{...mirror,verified:false}],quota),/unverifiedMirror/);
  assert.equal(compile([mirror],quota).cost.added,bytes.length);
  assert.equal(compile([{...mirror,previous:{...metadata,mirror:{state:'active'}}}]).works,1);
});
test('unverified capacity is metadata only. Pending, history, reservations and duplicate content affect allocation',()=>{
  assert.equal(mirrorBudget({},[metadata]).allowed,false);
  const c=mirrorBudget(quota,[metadata,metadata]);
  assert.equal(c.cap,9*1024**3);assert.equal(c.added,bytes.length);
  assert.equal(mirrorBudget({...quota,hashes:[digest]},[metadata]).added,0);
  assert.equal(mirrorBudget({...quota,used:6*1024**3,history:1024**3},[metadata]).state,'warning');
  assert.equal(mirrorBudget({...quota,used:6*1024**3,history:1024**3,pending:2*1024**3},[metadata]).allowed,false);
});
test('offline mock of author approval, cancel, upload, review, rejection, correction and retry without overwrite',async t=>{
  const temp=folder(t),tag=releaseTag(metadata),request={confirmed:true,entry:metadata,files:[bytes]};
  let uploads=0,posts=0,access=0,remote=null,review=null,approved=false;
  const args={cache:()=>temp,approve:async()=>approved,gh:async(argv,{cwd})=>{
    access++;
    if(argv[0]==='api'){
      const key=argv.at(-1);
      if(key==='user')return {login:'fixture'};
      if(key==='repos/fixture/works')return {permissions:{push:true},private:false,full_name:'fixture/works'};
      if(key.endsWith('/tags/'+tag))return remote;
      if(key.startsWith('search/issues?'))return {items:review?[review]:[]};
    }
    if(argv[0]==='release'){
      uploads++;assert.ok(argv.includes('--latest=false'));
      assert.equal(argv.at(-1),digest);assert.deepEqual(fs.readFileSync(path.join(cwd,digest)),bytes);
      remote={tag_name:tag,assets:[{name:digest,size:bytes.length,digest:'sha256:'+digest}]};return '';
    }
    if(argv[0]==='issue'){
      posts++;assert.ok(!argv.at(-1).includes(temp));assert.ok(argv.at(-1).includes(digest));
      review={title:argv[argv.indexOf('--title')+1],user:{login:'fixture'},number:24,state:'open'};
      return 'https://github.com/qdTXTbp/FuFumidi/issues/24';
    }
    throw Error('unexpected mock');
  }};
  assert.equal((await publish({...request,confirmed:false},args)).error,'canceled');
  assert.equal((await publish(request,args)).error,'canceled');assert.equal(access,0);
  approved=true;
  assert.deepEqual(await publish(request,args),{ok:true,published:true,state:'review',issue:24});
  assert.deepEqual(fs.readdirSync(temp),[]);
  review.labels=[{name:'rhythm:changes-requested'}];
  assert.equal((await publish(request,args)).state,'changes');
  review.labels=[{name:'rhythm:listed'}];assert.equal((await publish(request,args)).state,'listed');
  remote.assets[0].size++;assert.equal((await publish(request,args)).error,'versionConflict');
  assert.equal(uploads,1);assert.equal(posts,1);assert.equal(receiptState({state:'closed'}),'changes');
});
