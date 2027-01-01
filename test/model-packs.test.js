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
