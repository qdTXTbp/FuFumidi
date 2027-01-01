'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { registry, installTools } = require('../main/model-packs');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

test('模型文件固定版本，限制到官方来源和包内相对路径', () => {
  assert.equal(registry.dettato.components.length, 9);
  assert.equal(registry.notelia.kind, 'omr');
  assert.equal(registry.piano_onnx.size, 154206740);
  assert.equal(registry.tsumugi_chords.size,2847976655);
  assert.equal(registry.tsumugi_chords.termsRequired,true);
  assert.equal(registry.tsumugi_chords.components.length,55);
  for (const m of Object.values(registry)) {
    assert.equal(new Set(m.components.map(f => f.path)).size, m.components.length);
    for (const f of m.components) {
      assert.match(f.sha256, /^[0-9a-f]{64}$/);
      assert.ok(Number.isSafeInteger(f.size) && f.size > 0);
      assert.ok(!path.isAbsolute(f.path) && !f.path.includes('..'));
      if(m.id==='tsumugi_chords'&&f.url.startsWith('https://raw.githubusercontent.com/')){
        assert.match(f.url,/^https:\/\/raw\.githubusercontent\.com\/anime-song\/(?:Tsumugi-Chords|SheetSage2-Refined)\/[0-9a-f]{40}\//);
        continue;
      }
      assert.match(f.url, /^https:\/\/(?:huggingface\.co\/[^/]+\/[^/]+\/resolve\/[a-f0-9]{40}\/|files\.pythonhosted\.org\/packages\/|github\.com\/ZFTurbo\/Music-Source-Separation-Training\/releases\/download\/v1\.0\.(?:14|16)\/)/);
    }
  }
});

function setup(t, transfer) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-pack-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const spec = { id:'test', size:6, components:['a','b'].map(k => ({
    url:'https://example.com/' + k, path:'dir/' + k, size:3, sha256:hash(k.repeat(3)),
  })) };
  const ctrl = new AbortController(), reports = [], sizes = [];
  const fast = {
    checkDiskSpace: () => {},
    downloadMany: async (jobs, opt) => {
      sizes.push(jobs.length);
      jobs.forEach((job, i) => {
        fs.writeFileSync(job.dest, job.label.slice(-1).repeat(3));
        opt.onProgress({ bytesDone: 3 * (i+1), label:job.label });
      });
      transfer?.(jobs, opt);
    },
  };
  const tools = installTools({ fs, FastDL:fast, sha256File: p => hash(fs.readFileSync(p)) });
  return { root, spec, ctrl, reports, sizes, check:() => tools.inspect(spec, root),
    run:(c=ctrl) => tools.download(spec, root, c, {}, p=>reports.push(p)) };
}

test('一项损坏时只下载该项，重复安装不重复占用网络', async t => {
  const { run, root, check, reports, sizes } = setup(t);
  assert.equal((await check()).exists, false);
  await run();
  assert.equal((await check()).exists, true);
  assert.equal((await run()).existed, true);
  fs.writeFileSync(path.join(root,'dir/b'), 'bad');
  const broken = await check();
  assert.equal(broken.exists, false);
  assert.equal(broken.size, 3);
  await run();
  assert.deepEqual(sizes,[2,1]);
  assert.equal(reports.at(-1).percent, 100);
  assert.equal((await check()).exists, true);
});

test('中止后已收完的文件可复用，校验完成前不显示已安装', async t => {
  let cancel = true;
  const { run, check, sizes, reports } = setup(t, (_, opt) => {
    if (cancel) opt.ctrl.abort();
  });
  await assert.rejects(run(), { cancelled: true });
  assert.equal((await check()).exists, false);
  assert.ok(reports.every(p => p.percent < 100 && !p.done));
  cancel = false;
  await run(new AbortController());
  assert.equal((await check()).exists, true);
  assert.deepEqual(sizes,[2]);
});

test('同大小坏包不会发布到模型目录', async t => {
  const { run, root, check } = setup(t, jobs => fs.writeFileSync(jobs[0].dest,'bad'));
  await assert.rejects(run(), /校验失败/);
  assert.equal(fs.existsSync(path.join(root,'dir/a')), false);
  assert.equal((await check()).exists, false);
});

test('complete pre-rename payloads survive restart and never open another connection',async t=>{
  const {root,run,sizes,check}=setup(t);
  fs.mkdirSync(path.join(root,'dir'));
  for(const key of ['a','b'])fs.writeFileSync(path.join(root,'dir',key+'.pending.part'),key.repeat(3));
  await run();
  assert.equal((await check()).exists,true);
  assert.deepEqual(sizes,[]);
  assert.deepEqual(fs.readdirSync(path.join(root,'dir')).sort(),['a','b']);
});

test('native CLI uses both mirrors, never extracts an unverified ZIP',async t=>{
  const native=require('../main/dettato-native');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'native-zip-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const root=path.join(tmp,'dettato-native');
  let job;
  const FastDL={checkDiskSpace(){},async downloadFast(o){job=o;fs.writeFileSync(o.dest,'invalid')}};
  assert.equal(native.registry.dettato_native.downloadable,true);
  await assert.rejects(native.download(root,{FastDL,ctrl:new AbortController(),guard:{},report(){}}),/SHA-256/);
  assert.equal(job.expectedSha256,native.asset.hash);
  assert.deepEqual(job.urls.map(u=>new URL(u).hostname).sort(),['cnb.cool','github.com']);
  assert.equal(fs.existsSync(root),false);
});

test('measureRoutes compares actual bytes, selects one transport per source and reuses it',async()=>{
  const seen=[];
  const fetcher=(id,ms)=>async()=>{seen.push(id);await new Promise(r=>setTimeout(r,ms));
    return new Response(Buffer.alloc(4096),{status:206,headers:{'content-range':'bytes 0-4095/4096','content-length':'4096'}})};
  const dl=require('../main/fast-download')({fs,path,nodeFetch:fetcher('direct',90),net:{fetch:fetcher('system',4)}});
  const urls=['https://a.example/test','https://b.example/test'];
  const ranked=await dl.rankMirrors(urls,new AbortController(),{measureRoutes:true,fastStart:true,expectSize:4096});
  assert.equal(ranked.length,2);
  assert.ok(ranked.every(x=>x.transport==='chromium' && x.mbps>0));
  seen.length=0;
  await dl.downloadBuffer({url:urls[0],maxBytes:4096});
  assert.deepEqual(seen,['system']);
});

test('Chromium manual redirects preserve range and strip cross-origin credentials',async()=>{
  const { EventEmitter }=require('node:events');
  const net={
    async fetch(url,options){
      if(url==='https://huggingface.co/a')throw Error('Redirect was cancelled');
      assert.equal(url,'https://cdn.example/test');
      assert.equal(options.headers.Authorization,undefined);
      assert.equal(options.headers.Range,'bytes=0-1');
      return new Response(Buffer.from('ok'));
    },
    request(options){
      assert.equal(options.redirect,'manual');
      const req=new EventEmitter();
      req.setHeader=()=>{};
      req.abort=()=>{};
      req.end=()=>{req.emit('close');req.emit('redirect',302,'GET','https://cdn.example/test')};
      return req;
    }
  };
  const dl=require('../main/fast-download')({fs,path,net});
  const result=await dl.downloadBuffer({url:'https://huggingface.co/a',headers:{Authorization:'Bearer test',Range:'bytes=0-1'},maxBytes:100,transport:'chromium'});
  assert.equal(result.bytes.toString(),'ok');
});
