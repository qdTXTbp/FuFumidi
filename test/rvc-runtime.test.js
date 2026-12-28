'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { hasRvcEncoder, rvcSupported, rvcPipArgs, wheelSources, matchesWheel,
  prepareRvcWheels, cleanupRvcWheels } = require('../main/rvc-runtime');
const crypto = require('node:crypto');
const wheels = require('../main/rvc-wheels.json');
const { chooseGpuInstall } = require('../main/gpu-track');

test('RVC works without a GPU and only targets supported Windows wheels', () => {
  assert.deepEqual(chooseGpuInstall('rvc', {}), { kind: 'rvc', requirements: 'rvc' });
  assert.equal(rvcSupported('3.12', 'win32', 'x64'), true);
  for (const args of [['3.11', 'win32', 'x64'], ['3.12', 'win32', 'arm64'], ['3.12', 'linux', 'x64']]) {
    assert.equal(rvcSupported(...args), false);
  }
});

test('RVC resolves only pinned, hash-verified wheels in an isolated target', () => {
  const req = path.join('temporary folder', 'rvc-wheels.txt');
  const args = rvcPipArgs(req, 'site with spaces');
  for (const flag of ['--isolated', '--only-binary=:all:', '--no-deps', '--require-hashes', '--no-input', '--no-index']) {
    assert.ok(args.includes(flag), flag);
  }
  assert.equal(args[args.indexOf('--target') + 1], 'site with spaces');
  assert.equal(args[args.indexOf('-r') + 1], req);
  assert.deepEqual(args.filter(arg => /^https?:/.test(arg)), []);
  assert.deepEqual(wheels.map(w => w.pkg).sort(),
    ['faiss-cpu', 'huggingface-hub', 'praat-parselmouth', 'regex', 'tokenizers', 'transformers']);
  for (const wheel of wheels) {
    assert.match(wheel.sha256, /^[0-9a-f]{64}$/);
    assert.ok(wheel.size > 0 && wheel.size < 14e6);
    assert.match(wheel.url, /^https:\/\/files\.pythonhosted\.org\/packages\/[0-9a-f/]+\/[a-z0-9_.-]+\.whl$/);
    assert.ok(path.basename(wheel.url).startsWith(wheel.pkg.replaceAll('-', '_') + '-'));
    const auto = wheelSources(wheel.url, 'auto');
    assert.deepEqual(auto, wheelSources(wheel.url, 'cnb'));
    assert.equal(wheelSources(wheel.url, 'github')[0], wheel.url);
    assert.equal(auto[2], wheel.url);
    assert.deepEqual(auto.map(src => new URL(src).hostname),
      ['pypi.tuna.tsinghua.edu.cn', 'mirrors.aliyun.com', 'files.pythonhosted.org']);
    assert.ok(auto.every(src => src.endsWith(new URL(wheel.url).pathname)));
  }
});

test('a corrupted cache file or mirror response fails the same size and digest checks', () => {
  const sample = { size: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' };
  assert.equal(matchesWheel(Buffer.from('abc'), sample), true);
  assert.equal(matchesWheel(Buffer.from('abd'), sample), false);
  assert.equal(matchesWheel(Buffer.from('ab'), sample), false);
});

function wheelFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'rvc-wheels-'));
  const cache = path.join(root,'pip'), folder = path.join(cache,'rvc-cp312');
  fs.mkdirSync(folder,{recursive:true});
  const original = wheels.slice();
  const contents = new Map();
  t.after(()=>{
    wheels.splice(0,wheels.length,...original);
    fs.rmSync(root,{recursive:true,force:true});
  });
  for (const [i,w] of original.entries()) {
    const bytes = Buffer.from('offline-wheel-' + i);
    const name = path.basename(w.url);
    wheels[i] = {...w,size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};
    contents.set(name,bytes);
  }
  const wheelPath = i => path.join(folder,path.basename(wheels[i].url));
  const stage = () => fs.mkdtempSync(path.join(root,'stage-'));
  return {root,cache,folder,wheelPath,contents,stage};
}

test('RVC wheels use three parallel downloads, one ranking, cached hashes and exact post-install cleanup', async t => {
  const {cache,folder,wheelPath,contents,stage} = wheelFixture(t);
  let active=0,peak=0,fetches=0,ranks=0;
  // Hold the first wave until all three cache checks have completed, even
  // when parallel test processes saturate the disk worker pool.
  let release;
  const firstWave=new Promise(resolve=>{ release=resolve; });
  const progress=[];
  const options = {cache,preference:'auto',send:p=>progress.push(p),ctrl:new AbortController(),downloader:{
    async rankMirrors(urls) { ranks++; return [{url:urls.at(-1),mbps:20}]; },
    async downloadBuffer({url,maxBytes,onProgress}) {
      assert.equal(new URL(url).hostname,'files.pythonhosted.org');
      fetches++;
      peak = Math.max(peak,++active);
      if (fetches===3) release();
      await firstWave;
      await new Promise(resolve=>setImmediate(resolve));
      active--;
      const bytes=contents.get(path.basename(url));
      assert.equal(maxBytes,bytes.length);
      onProgress(bytes.length);
      return {ok:true,bytes};
    },
  }};
  const first = await prepareRvcWheels({...options,stage:stage()});
  assert.deepEqual([fetches,peak,ranks],[6,3,1]);
  assert.equal(progress.at(-1).received,progress.at(-1).total);
  assert.equal(progress.at(-1).percent,80);
  assert.equal(fs.readFileSync(first,'utf8').trim().split('\n').length,6);
  assert.equal(fs.readdirSync(folder).length,6);
  const second = await prepareRvcWheels({...options,stage:stage()});
  assert.deepEqual([fetches,ranks],[6,1]);
  const unrelated = ['mine.whl','download.part','notes.txt'].map(name=>path.join(folder,name));
  unrelated.forEach(file=>fs.writeFileSync(file,'keep'));
  const result=await cleanupRvcWheels(cache);
  assert.deepEqual(result,{removed:6,bytes:wheels.reduce((s,w)=>s+w.size,0)});
  assert.deepEqual(await cleanupRvcWheels(cache),{removed:0,bytes:0});
  for (let i=0;i<wheels.length;i++) {
    assert.equal(fs.existsSync(wheelPath(i)),false);
    const name=path.basename(wheels[i].url);
    assert.deepEqual(fs.readFileSync(path.join(path.dirname(second),name)), contents.get(name));
  }
  for (const file of unrelated) assert.equal(fs.readFileSync(file,'utf8'),'keep');
});

test('RVC rejects corrupt wheels, retains resumable cache, and never cleans linked folders or user files', async t => {
  const {root,cache,folder,wheelPath,contents,stage} = wheelFixture(t);
  const corrupt=Buffer.alloc(wheels[0].size,1);
  fs.writeFileSync(wheelPath(0),corrupt);
  for(let i=1;i<wheels.length;i++) fs.writeFileSync(wheelPath(i),contents.get(path.basename(wheels[i].url)));
  const ctrl=new AbortController();
  const options={cache,stage:stage(),preference:'github',send:()=>{},ctrl,
    downloader:{downloadBuffer:async()=>{ctrl.abort();return {ok:true,bytes:corrupt};}}};
  await assert.rejects(prepareRvcWheels(options),/取消/);
  assert.equal(fs.existsSync(path.join(options.stage,'rvc-wheels.txt')),false);
  assert.equal(fs.existsSync(path.join(options.stage,path.basename(wheels[0].url))),false);
  assert.equal(fs.readdirSync(folder).length,6);
  const user=path.join(root,'user');
  fs.renameSync(folder,user);
  fs.symlinkSync(user,folder,process.platform==='win32'?'junction':'dir');
  assert.equal((await cleanupRvcWheels(cache)).removed,0);
  assert.equal(fs.readdirSync(user).length,6);
  fs.unlinkSync(folder);
  fs.renameSync(user,folder);
  const hardLink=path.join(root,'imported.whl');
  fs.linkSync(wheelPath(1),hardLink);
  assert.equal((await cleanupRvcWheels(cache)).removed,4);
  assert.deepEqual(fs.readFileSync(wheelPath(0)),corrupt);
  assert.ok(fs.existsSync(wheelPath(1)) && fs.existsSync(hardLink));
});

test('RVC progress has a cancelable task without a second read-only GPU task', async () => {
  const registry = require('../main/download-registry');
  const center = require('../main/taskcenter').getTaskCenter();
  let stopped = 0;
  const spec = { domain: 'runtime', key: 'rvc', title: 'RVC 推理包', onCancel: () => { stopped++; } };
  registry.observe('gpu:progress', { percent: 10 });
  await registry.run(spec, async task => {
    task.progress({ percent: 34 });
    registry.observe('gpu:progress', { kind: 'rvc', percent: 34 });
    const item = center.get(task.id);
    assert.equal(item.title, '运行时 · RVC 推理包');
    assert.equal(item.progress, .34);
    assert.equal(item.cancelable, true);
    assert.equal(center.cancel(item.id).ok, true);
    assert.equal(task.ctrl.signal.aborted, true);
    assert.equal(stopped, 1);
    assert.equal(center.get(item.id).status, 'canceled');
    return { ok: false, canceled: true };
  });
  for (const [expected, result] of [['error', { ok: false, error: 'import failed' }],
    ['canceled', { ok: false, canceled: true }], ['done', { ok: true }]]) {
    let id;
    await registry.run(spec, async task => {
      id = task.id;
      task.progress({ percent: 90 });
      return result;
    });
    assert.equal(center.get(id).status, expected);
  }
  assert.equal(registry.activeCount(), 1);
  registry.observe('gpu:progress', { done: true });
  assert.equal(registry.activeCount(), 0);
});

test('offline checks inspect required files without importing optional code or needing torch', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvc-pack-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(hasRvcEncoder(dir), false);
  for (const name of ['transformers/__init__.py', 'transformers/models/hubert/modeling_hubert.py',
    'tokenizers/__init__.py', 'tokenizers/tokenizers.pyd', 'huggingface_hub/__init__.py',
    'regex/__init__.py', 'regex/_regex.cp312-win_amd64.pyd']) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'not executable');
  }
  assert.equal(hasRvcEncoder(dir), true);
  fs.truncateSync(path.join(dir, 'tokenizers', 'tokenizers.pyd'));
  assert.equal(hasRvcEncoder(dir), false);
});
