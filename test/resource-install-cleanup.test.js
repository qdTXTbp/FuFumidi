'use strict';
// Tiny, offline installation fixtures. Exercise the real IPC registration,
// ordered stream merge, SHA verification and FastDL's exact sidecar cleanup.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const crypto = require('node:crypto');
const createFastDownload = require('../main/fast-download');
const packs = require('../main/model-packs');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

let sandbox;
const readSettings = () => ({ download_source: sandbox.source });
for (const [name, exports] of Object.entries({
  settings: { readSettings }, log: { write() {} }, rvc: {list: () => []},
  paths: { bundledModelsDir:()=>path.join(sandbox.root,'bundled'),soundfontsDir: () => sandbox.root, tempDir: () => sandbox.root },
  gpu: {},
  'fast-download': Object.assign(args => Object.assign(createFastDownload(args), {
    async rankMirrors(urls, ctrl, options) {
      sandbox.probes.push({urls,options});
      return [{url:urls[0],mbps:5}];
    },
    async downloadFast(args) { return sandbox.single(args); },
    async downloadMany(jobs,options) { return sandbox.batch(jobs,options); },
  }),{pure:createFastDownload.pure}),
  'zip-safe': {
    inspectEntries(file) {return {ok:true,bytes:sandbox.expandedBytes||fs.statSync(file).size};},
    async safeExtractFile(file,dir) {
      sandbox.extracts++;
      if (sandbox.failExtract) return {ok:false,stage:'extract',error:'disk busy'};
      fs.copyFileSync(file,path.join(dir,'installed.bin'));
      return {ok:true};
    }
  },
})) {
  const filename = require.resolve('../main/' + name);
  require.cache[filename] = { id:filename, filename, loaded:true, exports };
}
const { registerModelsIpc } = require('../main/models');
const { registerGpuIpc } = require('../main/gpu-ipc');
const { registerSoundfontWorkshopIpc } = require('../main/soundfonts');

function fixture(t, source='auto') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'fufu-install-'));
  const handlers = new Map(), messages = [];
  const payloads = [Buffer.alloc(1024,1),Buffer.alloc(1024,2),Buffer.alloc(1024,3)];
  const bytes = Buffer.concat(payloads);
  sandbox = { root, source, extracts:0, probes:[], payloads, bytes, messages };
  const fixture = {
    id:'qa_volumes',dest:'release',downloadable:true,unpack:true,unpackMarker:'installed.bin',
    size:bytes.length,minSize:bytes.length,sha256:hash(bytes),partSizes:payloads.map(b=>b.length),
    parts:payloads.map((_,i)=>'https://example.invalid/part'+i),
  };
  const oldMu={id:'muscriptor_qa',dest:'legacy-muscriptor',downloadable:true,type:'ghsplit',sizeKey:'small',
    minSize:bytes.length,size:bytes.length,sha256:hash(bytes)};
  const split = { id:'qa_split',dest:'split',downloadable:true,type:'ghsplit',
    minSize:bytes.length,sizeKey:'qa',splitCat:'test' };
  const single = { id:'qa_single',dest:'model.bin',downloadable:true,size:bytes.length,
    minSize:bytes.length,sha256:hash(bytes),url:'https://github.com/test/release.bin',
    mirrors:['https://cnb.cool/test/release.bin'] };
  const hf = {id:'qa_hf',type:'hf',repo:'fixture/offline',dest:'hf',minSize:bytes.length,downloadable:true};
  for (const spec of [fixture,split,single,hf,oldMu]) packs.registry[spec.id] = spec;
  const config = {
    ipcMain:{handle:(k,fn)=>handlers.set(k,fn)},path,fs,readSettings,app:{getVersion:()=>'test'},
    BrowserWindow:{fromWebContents:()=>({isDestroyed:()=>false,webContents:{
      send:(name,p)=>messages.push({name,...p})
    }})},
    net:{fetch:async url=>{
      sandbox.manifests=(sandbox.manifests||0)+1;
      assert.ok(url.endsWith('manifest.json'));
      return Response.json({test:{qa:{model:'weights.bin',parts:3,size:bytes.length,sha256:hash(bytes)}}});
    }},
    modelsDir:()=>root,engineDir:()=>root,sha256File:async p=>hash(fs.readFileSync(p)),
  };
  const service=registerModelsIpc(config);
  registerSoundfontWorkshopIpc(config);
  registerGpuIpc({
    ...config, fs: {...fs,statfsSync:()=>({bavail:32,bsize:1024 ** 3})},
    isGpuKind: k => k==='cuda', resolvePython:()=>'', requiredPython:()=>'3.12',
    stopEngineWorker:async()=>{},
    spawn(_exe,args) {
      const child = new (require('node:events').EventEmitter)();
      const extract = args.at(-1);
      fs.mkdirSync(path.join(extract,'site-packages'));
      setImmediate(()=>child.emit('close',0));
      return child;
    },
    async combineSplitParts(files,dest) {
      fs.writeFileSync(dest,Buffer.concat(files.map(file=>fs.readFileSync(file))));
    },
    async installGpuSite(kind,site) {
      assert.ok(fs.lstatSync(site).isDirectory());
      return {ok:true,kind};
    },
  });
  t.after(()=>{
    service.closeAll();
    for (const spec of [fixture,split,single,hf,oldMu]) delete packs.registry[spec.id];
    fs.rmSync(root,{recursive:true,force:true});
  });
  sandbox.run=(id='qa_volumes',channel='model:download')=>handlers.get(channel)({sender:{}},id);
  sandbox.parts=path.join(root,'release.parts');
  sandbox.archive=path.join(root,'release.oudep');
  return sandbox;
}

test('listing excludes segments and missing markers, and uses a fresh source-specific manifest',async t=>{
  const q=fixture(t);
  const hf=path.join(q.root,'hf');
  fs.mkdirSync(hf);
  for (const suffix of ['fs0','fs3.1234567890abcdef.2000.part','tmp','part'])
    fs.writeFileSync(path.join(hf,'file.'+suffix),q.bytes);
  fs.mkdirSync(path.join(q.root,'release'));
  fs.writeFileSync(path.join(q.root,'release','incomplete'),q.bytes);
  const list=()=>q.run(null,'model:list');
  const rows=await list();
  assert.equal(rows.find(it=>it.id==='qa_hf').exists,false);
  assert.equal(rows.find(it=>it.id==='qa_volumes').exists,false);
  fs.writeFileSync(path.join(hf,'file'),q.bytes);
  assert.equal((await list()).find(it=>it.id==='qa_hf').size,q.bytes.length);
  assert.equal(q.manifests,1);
  q.source='github';
  await list();
  assert.equal(q.manifests,2);
});

test('interrupted volumes survive, then merge in order and remove only completed files', async t=>{
  const q=fixture(t);
  const done=path.join(q.parts,'000.part'), other=path.join(q.parts,'my-recording.part');
  const partial=path.join(q.parts,'001.part.part');
  q.batch=async (jobs,options)=>{
    assert.equal(options.concurrency,2);
    assert.equal(jobs.length,3);
    fs.writeFileSync(done,q.payloads[0]);
    fs.writeFileSync(done+'.fs1','stale range');
    fs.writeFileSync(other,'user');
    fs.writeFileSync(partial,'resumable');
    throw new Error('offline');
  };
  const first=await q.run();
  assert.match(first.error,/offline/);
  assert.ok(fs.existsSync(done) && fs.existsSync(partial));
  q.batch=async (jobs,options)=>{
    assert.equal(jobs.length,2);
    assert.equal(jobs[0].dest+'.part',partial);
    assert.equal(fs.readFileSync(partial,'utf8'),'resumable');
    for (const index of [1,0]) {
      const j=jobs[index];
      assert.equal(j.expectSize,q.payloads[index+1].length);
      assert.equal(j.maxSize,j.expectSize);
      fs.writeFileSync(j.dest,q.payloads[index+1]);
      options.onProgress({index,bytesDone:(2-index)*1024,speed:12});
    }
  };
  const result=await q.run();
  assert.ok(result.ok,result.error);
  assert.ok(q.messages.some(m=>m.bytesDone===3072 && m.speed===24));
  assert.deepEqual(fs.readFileSync(path.join(result.path,'installed.bin')),q.bytes);
  assert.deepEqual(fs.readdirSync(q.parts),[path.basename(other)]);
  assert.ok(!fs.existsSync(q.archive));
});

test('failed extraction retains the verified archive and retry does not redownload',async t=>{
  const q=fixture(t);
  q.batch=async jobs=>jobs.forEach((j,i)=>fs.writeFileSync(j.dest,q.payloads[i]));
  q.failExtract=true;
  assert.match((await q.run()).error,/disk busy/);
  assert.ok(!fs.existsSync(q.parts));
  assert.deepEqual(fs.readFileSync(q.archive),q.bytes);
  q.failExtract=false;
  q.batch=async ()=>assert.fail('unexpected redownload');
  assert.ok((await q.run()).ok);
  assert.equal(q.extracts,2);
  assert.ok(!fs.existsSync(q.archive));
  // A previous run interrupted between installation and cleanup.
  fs.writeFileSync(q.archive,q.bytes);
  fs.writeFileSync(q.archive+'.part','old segment');
  assert.ok((await q.run()).existed);
  assert.ok(!fs.existsSync(q.archive) && !fs.existsSync(q.archive+'.part'));
});

test('bad combined SHA rejects volumes without erasing unrelated files',async t=>{
  const q=fixture(t);
  q.batch=async jobs=>{
    jobs.forEach(j=>fs.writeFileSync(j.dest,Buffer.alloc(j.expectSize)));
    fs.writeFileSync(path.join(q.parts,'keep.me'),'user');
  };
  assert.match((await q.run()).error,/SHA256/);
  assert.equal(q.extracts,0);
  assert.ok(!fs.existsSync(q.archive));
  assert.deepEqual(fs.readdirSync(q.parts),['keep.me']);
});

for (const source of ['auto','cnb','github']) {
  test('split download uses first missing volume once or honours '+source,async t=>{
    const q=fixture(t,source);
    const dir=path.join(q.root,'split','.parts');
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'weights.bin.part01'),q.payloads[0]);
    fs.writeFileSync(path.join(dir,'another.part'),'keep');
    q.batch=async (jobs,options)=>{
      assert.equal(jobs.length,2);
      assert.equal(q.probes.length,source==='auto'?1:0);
      if (source==='auto') {
        assert.ok(q.probes[0].urls[0].endsWith('weights.bin.part02'));
        assert.ok(q.probes[0].options.fastStart);
        assert.equal(q.probes[0].options.expectSize,jobs[0].expectSize);
      } else assert.equal(options.hostRank[0],source==='cnb'?'cnb.cool':'raw.githubusercontent.com');
      jobs.forEach((j,i)=>fs.writeFileSync(j.dest,q.payloads[i+1]));
    };
    const result=await q.run('qa_split');
    assert.ok(result.ok,result.error);
    assert.deepEqual(fs.readFileSync(path.join(result.path,'weights.bin')),q.bytes);
    assert.deepEqual(fs.readdirSync(dir),['another.part']);
  });
  test('single model respects '+source+' and only cleans sidecars on success',async t=>{
    const q=fixture(t,source);
    q.single=async args=>{
      assert.equal(args.preferredUrl,source==='auto'?'':'https://'+(source==='cnb'?'cnb.cool':'github.com')+'/test/release.bin');
      assert.equal(args.resumeKey,hash(q.bytes));
      fs.writeFileSync(args.dest,q.bytes);
      fs.writeFileSync(args.dest+'.fs2','stale');
      return {size:q.bytes.length};
    };
    const result=await q.run('qa_single');
    assert.ok(result.ok,result.error);
    assert.deepEqual(fs.readFileSync(result.path),q.bytes);
    assert.ok(!fs.existsSync(result.path+'.fs2'));
  });
}

test('GPU downloads honour the pinned source and resume a validated set after interrupted installation',async t=>{
  const q=fixture(t,'github');
  const folder=path.join(q.root,'fufumidi-gpu-dl');
  const files=q.payloads.map((buf,i)=>{
    const name='fufumidi-gpu-cuda-710.zip.00'+(i+1);
    return {name,url:'https://github.com/test/test/releases/download/gpu-v2/'+name,
      size:buf.length,digest:'sha256:'+hash(buf)};
  });
  fs.mkdirSync(folder);
  const foreign=path.join(folder,files[0].name), unfinished=path.join(folder,'other.zip.part');
  fs.writeFileSync(foreign,'not our download');
  fs.writeFileSync(unfinished,'keep this');
  let failed=false;
  const downloaded=[];
  q.single=async args=>{
    const i=files.findIndex(f=>f.url===args.preferredUrl);
    assert.notEqual(i,-1);
    assert.equal(args.expectSize,files[i].size);
    assert.equal(args.maxSize,files[i].size);
    downloaded.push(i);
    args.onProgress({received:100,speed:12});
    fs.writeFileSync(args.dest+'.part','resumable');
    if (i===2 && !failed) { failed=true; throw new Error('offline'); }
    fs.writeFileSync(args.dest,q.payloads[i]);
    return {size:q.payloads[i].length};
  };
  const run=()=>q.run({kind:'cuda',files},'gpu:downloadPackage');
  assert.match((await run()).error,/offline/);
  assert.ok(fs.existsSync(path.join(folder,files[2].name+'.part')));
  assert.ok(q.messages.some(m=>m.bytesDone>=200 && m.speed>=24));
  const result=await run();
  assert.ok(result.ok,result.error);
  assert.deepEqual(downloaded.sort(),[0,1,2,2]);
  assert.equal(fs.readFileSync(foreign,'utf8'),'not our download');
  assert.deepEqual(fs.readdirSync(folder).sort(),[files[0].name,path.basename(unfinished)].sort());
  assert.ok(fs.readdirSync(q.root).every(f=>!f.startsWith('gpu-unpack-')));
});

test('GPU detection rejects corrupt completions and never installs those files',async t=>{
  const q=fixture(t,'cnb');
  q.single=async args=>{
    assert.equal(new URL(args.preferredUrl).hostname,'cnb.cool');
    fs.writeFileSync(args.dest,Buffer.alloc(q.bytes.length));
    return {size:q.bytes.length};
  };
  const result=await q.run({kind:'cuda',name:'fufumidi-gpu-cuda-710.zip',size:q.bytes.length,
    url:'https://github.com/test/test/releases/download/gpu-v2/one.zip',
    digest:'sha256:'+hash(q.bytes)},'gpu:downloadPackage');
  assert.match(result.error,/SHA-256/);
  assert.ok(!fs.existsSync(path.join(q.root,'fufumidi-gpu-dl','fufumidi-gpu-cuda-710.zip')));
});

test('a failed soundfont refresh leaves an old file and pending data untouched',async t=>{
  const q=fixture(t,'github');
  const old=path.join(q.root,'SGM-V2.01 Part 1.sf2');
  fs.writeFileSync(old,'old version');
  q.single=async args=>{
    assert.equal(args.dest,old);
    assert.ok(args.preferredUrl.includes('github.com'));
    fs.writeFileSync(args.dest+'.part','progress');
    throw new Error('offline');
  };
  const result=await q.run('sgm_v2_part1','sf-workshop:download');
  assert.match(result.error,/offline/);
  assert.equal(fs.readFileSync(old,'utf8'),'old version');
  assert.equal(fs.readFileSync(old+'.part','utf8'),'progress');
});

test('soundfont download keeps curated bounds, selected source, speed and manual import',async t=>{
  const q=fixture(t,'cnb');
  const local=path.join(q.root,'my import.sf2.part');
  fs.writeFileSync(local,'custom');
  // Mock the final size without writing a 100 MB soundfont.
  const real=fs.promises.stat;
  let file;
  t.mock.method(fs.promises,'stat',async (p,...args)=>{
    const st=await real(p,...args);
    if (p===file) st.size=101600000;
    return st;
  });
  q.single=async args=>{
    assert.equal(new URL(args.preferredUrl).hostname,'cnb.cool');
    assert.equal(args.minSize,90000000);
    assert.ok(!args.expectSize);
    file=args.dest;
    args.onProgress({received:1000,speed:200});
    fs.writeFileSync(file,'fixture');
    fs.writeFileSync(file+'.part','stale');
    return {size:101600000};
  };
  const result=await q.run('sgm_v2_part1','sf-workshop:download');
  assert.ok(result.ok,result.error);
  assert.ok(q.messages.some(m=>m.bytesDone===1000 && m.speed===200));
  assert.ok(fs.existsSync(file) && !fs.existsSync(file+'.part'));
  assert.ok((await q.run('timbres','sf-workshop:download')).manual);
  assert.equal(fs.readFileSync(local,'utf8'),'custom');
});

test('before merging, revalidate pinned volumes even if the file size is unchanged',async t=>{
  const q=fixture(t);
  packs.registry.qa_volumes.partDigests=q.payloads.map(hash);
  fs.mkdirSync(q.parts);
  const names=q.payloads.map((_,i)=>path.join(q.parts,String(i).padStart(3,'0')+'.part'));
  for(const [i,file] of names.entries())fs.writeFileSync(file,i===1?Buffer.alloc(q.payloads[1].length,0xff):q.payloads[i]);
  fs.writeFileSync(path.join(q.parts,'my-notes.txt'),'user');
  fs.writeFileSync(q.archive,Buffer.alloc(q.bytes.length,0xaa));
  let calls=0;
  q.batch=async jobs=>{
    calls++;
    assert.deepEqual(jobs.map(j=>j.dest),[names[1]]);
    assert.equal(jobs[0].expectedSha256,hash(q.payloads[1]));
    fs.writeFileSync(jobs[0].dest,q.payloads[1]);
  };
  const result=await q.run();
  assert.ok(result.ok,result.error);
  assert.equal(calls,1);
  assert.deepEqual(fs.readFileSync(path.join(result.path,'installed.bin')),q.bytes);
  assert.deepEqual(fs.readdirSync(q.parts),['my-notes.txt']);
});

test('recovery after the expanded-size check fails preserves the verified archive',async t=>{
  const q=fixture(t);
  q.expandedBytes=Number.MAX_SAFE_INTEGER;
  q.batch=async jobs=>jobs.forEach((j,i)=>fs.writeFileSync(j.dest,q.payloads[i]));
  const failed=await q.run();
  assert.match(failed.error,/磁盘空间不足/);
  assert.equal(q.extracts,0);
  assert.deepEqual(fs.readFileSync(q.archive),q.bytes);
  q.expandedBytes=0;
  q.batch=async()=>assert.fail('an already verified archive must not be downloaded again');
  const result=await q.run();
  assert.ok(result.ok,result.error);
  assert.equal(q.extracts,1);
  assert.equal(fs.existsSync(q.archive),false);
  assert.deepEqual(fs.readFileSync(path.join(result.path,'installed.bin')),q.bytes);
});

test('compatible legacy MuScriptor weights and config are kept without requesting another file',async t=>{
  const q=fixture(t);
  const manifest=require('../main/muscriptor-parts.json'), original=manifest.small;
  manifest.small={model:'model.safetensors',size:q.bytes.length,parts:1,
    sha256:hash(q.bytes),digests:[hash(q.bytes)]};
  t.after(()=>{manifest.small=original;});
  const dir=path.join(q.root,'legacy-muscriptor');
  fs.mkdirSync(dir);
  const file=path.join(dir,'model.safetensors');
  fs.writeFileSync(file,q.bytes);
  const config=path.join(dir,'config.json');
  const compatible=JSON.stringify({dim:'768',num_heads:12,num_layers:14,card:1393,custom:'keep'});
  fs.writeFileSync(config,compatible);
  q.batch=async()=>assert.fail('already verified weights must stay in place');
  const first=await q.run('muscriptor_qa');
  assert.ok(first.ok,first.error);
  assert.equal(fs.readFileSync(config,'utf8'),compatible);
  fs.writeFileSync(config,JSON.stringify({custom:'keep'}));
  const second=await q.run('muscriptor_qa');
  assert.ok(second.ok,second.error);
  assert.deepEqual(JSON.parse(fs.readFileSync(config,'utf8')),
    {dim:768,num_heads:12,num_layers:14,card:1393,custom:'keep'});
  assert.equal(q.probes.length,0);
  assert.deepEqual(fs.readFileSync(file),q.bytes);
});
