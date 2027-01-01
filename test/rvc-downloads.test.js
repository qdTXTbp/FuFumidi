'use strict';

// Exercise the real IPC, installer, hash validation and FastDL without
// downloading or redistributing model files. Only the HTTP bodies are tiny.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { packs, COMMUNITY } = require('../main/rvc-packs');
const digest = data => crypto.createHash('sha256').update(data).digest('hex');

let data;
const filename = require.resolve('../main/paths');
require.cache[filename] = { id: filename, filename, loaded: true, exports: {
  dataRoot: () => data,
  modelsDir: () => path.join(data, 'models'),
} };
const { registerRvcIpc } = require('../main/rvc');

function fixture(t, options = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-rvc-'));
  data = folder;
  const root = path.join(folder, 'models', 'rvc');
  const originals = packs.slice();
  t.after(() => {
    packs.splice(0, packs.length, ...originals);
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const payloads = new Map(), transfers = [], events = [], pages = [], routes = new Map();
  for (const [i, spec] of originals.entries()) {
    const components = spec.components.map(part => {
      const bytes = Buffer.alloc(8192, i + part.path.length);
      payloads.set(part.url, bytes);
      return { ...part, sha256: digest(bytes), size: bytes.length };
    });
    packs[i] = { ...spec, components, size: components.reduce((s, c) => s + c.size, 0) };
  }
  const hashReads = [];
  const fetch = async (url,init) => {
    if (options.catalog && url.includes('/repo/files?')) return Response.json(options.catalog(new URL(url)));
    const bytes = payloads.get(url.replace('https://hf-mirror.com/', 'https://huggingface.co/'));
    assert.ok(bytes, 'unexpected request ' + url);
    transfers.push(url);
    if (options.stream) return options.stream(bytes,init.signal);
    return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
  };
  t.mock.method(globalThis, 'fetch', fetch);
  const webContents = { isDestroyed: () => false, send(channel, e) {
    if (channel === 'rvc:downloadProgress') events.push(e);
  } };
  registerRvcIpc({
    ipcMain: { handle: (key, fn) => routes.set(key, fn) }, net: { fetch },
    shell: { openExternal: url => pages.push(url) },
    BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents }] },
    sha256File: async file => { hashReads.push(file); return digest(fs.readFileSync(file)); },
  });
  const run = (key, ...args) => routes.get('rvc:' + key)({}, ...args);
  const item = async id => (await run('downloadStatus')).items.find(row => row.id === id);
  return { root, run, item, transfers, payloads, events, pages, webContents, folder, hashReads };
}

test('RVC downloads only accept pinned releases, restrict links and check upstream terms', async t => {
  assert.ok(packs.some(p => p.kind === 'voice' && p.f0));
  assert.ok(packs.some(p => p.kind === 'voice' && p.f0 === false));
  assert.equal(new Set(packs.map(p => p.id)).size, packs.length);
  for (const spec of packs) {
    assert.ok(spec.source && spec.license && spec.credit && spec.terms);
    assert.equal(spec.size, spec.components.reduce((n, p) => n + p.size, 0));
    for (const part of spec.components) {
      assert.match(part.sha256, /^[a-f0-9]{64}$/);
      if (spec.source === COMMUNITY) {
        assert.match(part.url, /^https:\/\/www\.modelscope\.cn\/models\/aihobbyist\/RVC_Model_Collection\/resolve\/[a-f0-9]{40}\//);
      } else {
        assert.match(part.url, /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[a-f0-9]{40}\//);
      }
    }
  }
  const { run, folder, pages, transfers } = fixture(t);
  const unknown = 'https://invalid.example/test.pth';
  fs.writeFileSync(path.join(folder, 'rvc-catalog.json'), JSON.stringify({
    generated: '2999', models: [
      { id: 'rvc:community', engine: 'rvc', url: unknown },
      { id: 'disabled', engine: 'rvc', supported: false }, { id: 'other', engine: 'ddsp' },
    ],
  }));
  assert.deepEqual((await run('catalog')).catalog.models.map(m => m.id), ['rvc:community']);
  for (const id of ['rvc:community', unknown, '../rvc', { url: unknown }]) {
    assert.equal((await run('download', id, true)).ok, false);
  }
  for (const consent of [false, 'true', 1, undefined]) {
    assert.equal((await run('download', 'rvc-hubert', consent)).ok, false);
  }
  assert.equal((await run('openCatalogPage', unknown)).ok, false);
  assert.ok((await run('openCatalogPage', COMMUNITY)).ok);
  assert.deepEqual(pages, [COMMUNITY]);
  assert.deepEqual(transfers, []);
});

test('RVC status skips absent voices and never rehashes unchanged downloads for display', async t => {
  const { run, item, root, hashReads } = fixture(t);
  const original = fs.lstatSync;
  let probes = 0;
  t.mock.method(fs,'lstatSync',(...args) => {
    if (String(args[0]).startsWith(root)) probes++;
    return original(...args);
  });
  const status = await run('downloadStatus');
  assert.equal(status.items.length,packs.length);
  assert.ok(status.items.length > 1300 && probes < 16, 'empty status: ' + probes + ' probes');
  t.diagnostic(status.items.length + ' entries, ' + probes + ' lstat probes under an empty registry');
  const id = 'aih-a659883a5c53c87e5e8a';
  assert.ok((await run('download',id,true)).ok);
  assert.ok(hashReads.length >= 2);
  hashReads.length = 0;
  assert.equal((await item(id)).state,'ready');
  assert.deepEqual(hashReads,[]);
  const index = path.join(root,id,'voice.index');
  fs.writeFileSync(index,Buffer.alloc(fs.statSync(index).size));
  fs.utimesSync(index,new Date(0),new Date(0));
  assert.equal((await item(id)).state,'occupied');
  assert.ok(hashReads.includes(index));
  assert.match((await run('probe',id)).error,/重新下载/);
});

test('RVC range plans keep pinned URLs and bounds, and cancelling a pair removes both partial files', async t => {
  const {transferJobs} = require('../main/rvc-packs');
  const id = 'aih-a659883a5c53c87e5e8a';
  const spec = packs.find(p=>p.id===id);
  const plan = transferJobs(spec.components.map(p => ({ urls:[p.url], expectSize:p.size, minSize:p.size, maxSize:p.size })));
  for (const [n,part] of plan.entries()) {
    assert.deepEqual(part.urls,[spec.components[n].url]);
    assert.equal(part.preferredUrl,part.urls[0]);
    assert.equal(part.minSize,part.maxSize);
    assert.ok(!part.singleStream && part.concurrency === 2);
  }
  let aborted = 0;
  const {run,root,transfers,events} = fixture(t,{stream(bytes,signal) {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0,2048));
        signal.addEventListener('abort',() => { aborted++; controller.error(new Error('aborted')); },{once:true});
      },
    });
    return new Response(stream,{headers:{'content-length':String(bytes.length)}});
  }});
  const outcome = run('download',id,true);
  let partial = 0;
  try {
    for (let i=0; i<100 && partial<2; i++) {
      await new Promise(resolve=>setTimeout(resolve,10));
      const stage = fs.readdirSync(root).find(x=>x.startsWith('.rvc-stage-'));
      if (stage) partial = fs.readdirSync(path.join(root,stage)).filter(x=>x.endsWith('.part')).length;
    }
  } finally {
    assert.ok((await run('cancelDownload',id)).ok);
  }
  const result = await outcome;
  assert.equal(partial,2);
  assert.equal(aborted,2);
  assert.equal(transfers.length,2);
  assert.ok(result.canceled && !result.ok);
  assert.ok(events.every(p=>Number.isFinite(p.speed) && p.bytesDone === p.received));
  assert.ok(events.some(p=>p.total===16384 && p.bytesDone===4096 && p.percent===25));
  assert.ok(events.at(-1).done && events.at(-1).canceled);
  assert.deepEqual(fs.readdirSync(root),[]);
});

test('RVC task and UI receive the combined byte count and the two active file rates', async t => {
  const { createDownloads } = require('../main/rvc-packs');
  const id = 'aih-a659883a5c53c87e5e8a';
  const spec = packs.find(p=>p.id===id);
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'rvc-rates-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const events = [], task = [];
  const agent = createDownloads({
    manager:{ start:()=>({ ctrl:new AbortController(), isUserAbort:{}, progress:p=>task.push(p), finish:()=>{} }) },
    registryRoot:()=>root, find:()=>null, broadcast:p=>events.push(p),
    discardOwned:stage=>fs.rmSync(stage,{recursive:true,force:true}),
    FastDL:{ checkDiskSpace() {}, async downloadMany(jobs,{concurrency,onProgress}) {
      assert.equal(jobs.length,2);
      assert.equal(concurrency,2);
      onProgress({index:0,speed:1200000,bytesDone:1000000});
      onProgress({index:1,speed:2000000,bytesDone:3000000});
      onProgress({index:1,done:true,speed:0,bytesDone:spec.components[1].size+1000000});
      throw new Error('rate test complete');
    } },
  });
  const result = await agent.install(id,true);
  assert.match(result.error,/rate test complete/);
  // Preflight verification and disk checks must not count as transferred bytes.
  const lastBytes = spec.components[1].size + 1000000;
  assert.deepEqual(task.map(p=>[p.phase,p.bytesDone,p.speed]),[
    [undefined,0,0], ['verify',0,0], ['download',0,0],
    [undefined,1000000,1200000], [undefined,3000000,3200000], [undefined,lastBytes,1200000],
  ]);
  assert.deepEqual(events.slice(0,-1),task);
  for (const p of task) {
    assert.equal(p.total,spec.size);
    assert.equal(p.received,p.bytesDone);
    assert.equal(p.percent,Math.floor(p.bytesDone/spec.size*100));
  }
  assert.equal(events.at(-1).bytesDone,lastBytes);
  assert.equal(events.at(-1).speed,0);
});

test('RVC read-only catalog deduplicates pinned paths but keeps different versions and languages', async t => {
  const snapshot = require('../main/rvc-modelscope.json');
  const built = require('../main/rvc-catalog.json');
  const paths = new Set(snapshot.groups.flatMap(g=>g.voices.map(v=>g.root+'/'+v.character+'/'+v.model.file)));
  const rows = built.models.filter(m=>m.engine==='rvc');
  assert.equal(rows.length,159);
  assert.ok(rows.every(row=>!paths.has(row.pth) && row.sr===40000));
  assert.equal(new Set([...paths,...rows.map(m=>m.pth)]).size,1424);

  const type = '48k（新版）', work = type+'/原神', lang = work+'/中文';
  const folder = Path => ({Path,Type:'tree',Name:Path.split('/').at(-1)});
  const blob = (who,Name,Sha256) => ({Name,Path:lang+'/'+who+'/'+Name,Type:'blob',Sha256,Size:57630112});
  const furina = snapshot.groups[0].voices.find(v=>v.character==='芙宁娜');
  let broken = false;
  const requests = [];
  const {run,folder:temp} = fixture(t,{catalog(url) {
    assert.equal(url.hostname,'www.modelscope.cn');
    const root = url.searchParams.get('Root') || '';
    const deep = url.searchParams.get('Recursive') === 'True';
    requests.push([root,deep]);
    if (broken) return {Data:{Files:[]}};
    const Files = !root ? [folder(type)] : root===type ? [folder(work)] :
      root===work ? (deep ? Array(3000).fill(folder(lang)) : [folder(lang)]) : [
        blob('芙宁娜','芙宁娜.pth',furina.model.sha256),blob('缺权重','no.index'),
        blob('不同版本','different.pth'),blob('流萤','流萤.pth'),blob('胡桃','胡桃.pth','1'.repeat(64)),
      ];
    return {Data:{Files}};
  }});
  const refresh = await run('refreshCatalog');
  assert.ok(refresh.ok && refresh.count===3);
  assert.deepEqual(requests,[['',false],[type,false],[work,true],[work,false],[lang,true]]);
  const result = (await run('catalog')).catalog;
  assert.deepEqual(result.models.map(m=>m.name),['不同版本','流萤','胡桃']);
  assert.ok(result.models.every(m=>!m.url && !m.components && !m.downloadable));
  const cache = path.join(temp,'rvc-catalog.json');
  const before = fs.readFileSync(cache,'utf8');
  broken = true;
  assert.equal((await run('refreshCatalog')).ok,false);
  assert.equal(fs.readFileSync(cache,'utf8'),before);
  const legacy = {id:'old-cache',engine:'rvc',pth:lang+'/芙宁娜/芙宁娜.pth',pthSize:furina.model.size};
  fs.writeFileSync(cache,JSON.stringify({generated:'2999',models:[legacy,...result.models]}));
  assert.deepEqual((await run('catalog')).catalog.models,result.models);
});

test('RVC dependencies go to the engine paths, voices activate atomically and can be removed', async t => {
  const { run, item, root, transfers, events } = fixture(t);
  const status = await run('downloadStatus');
  assert.equal(status.items.length, packs.length);
  assert.ok(status.items.every(s => s.state === 'missing' && !s.components));
  await Promise.all(['rvc-hubert', 'rvc-rmvpe'].map(async id => {
    assert.ok((await run('download', id, true)).ok);
    assert.equal((await item(id)).state, 'ready');
  }));
  assert.equal(transfers.length, 4);
  assert.ok(transfers.every(url => new URL(url).hostname === 'hf-mirror.com'));
  for (const file of ['hubert_base/pytorch_model.bin', 'hubert_base/config.json', 'hubert_base/preprocessor_config.json', 'rmvpe.pt']) {
    assert.ok(fs.statSync(path.join(root, 'assets', file)).isFile());
  }
  assert.deepEqual((await run('list')).models, []);
  for (const id of ['vctk-all-f-rmvpe', 'aiso-howatto']) {
    const spec = packs.find(s => s.id === id);
    const first = run('download', id);
    assert.ok((await run('download', id)).active);
    assert.ok((await first).ok);
    assert.ok(events.at(-1).done && events.at(-1).percent === 100);
    const model = (await run('list')).models[0];
    assert.ok(model.ready && !model.external);
    assert.equal(model.f0, spec.f0);
    assert.equal(model.catalogId, id);
    assert.equal(model.defaults.indexRate, 0);
    assert.equal(model.license, spec.license);
    assert.equal(digest(fs.readFileSync(path.join(model.dir, model.files.model))), spec.components[0].sha256);
    transfers.length = 0;
    assert.equal((await run('download', id)).existed, true);
    assert.deepEqual(transfers, []);
    assert.equal((await run('remove', id)).removedPhysical, true);
    assert.equal((await item(id)).state, 'missing');
  }
  assert.equal((await item('rvc-hubert')).state, 'ready');
});

test('community voices only reference the reviewed, matching model/index pair', () => {
  const {repos} = require('../scripts/build-rvc-voices.cjs');
  const roles = packs.filter(p => p.termsRequired && p.source !== COMMUNITY);
  assert.equal(roles.length,111);
  assert.deepEqual(roles.reduce((n,p) => {n[p.author] = (n[p.author] || 0)+1;return n;},{}),
    { Moear:50, Cinnamomo:9, Richopera:4, mrmocciai:48 });
  const urls = new Set();
  for (const spec of roles) {
    const repo = new URL(spec.source).pathname.slice(1);
    assert.equal(repos[repo],spec.revision);
    assert.ok(spec.character && spec.family && spec.lang && spec.credit && spec.terms);
    assert.ok(spec.hasIndex && spec.f0 && spec.version === 'v2');
    assert.match(spec.id,/^[a-z0-9-]{1,100}$/);
    assert.deepEqual(spec.components.map(p=>p.path),['voice.pth','voice.index']);
    const [model,index] = spec.components.map(part => {
      const url = new URL(part.url);
      assert.equal(url.origin,'https://huggingface.co');
      assert.ok(part.url.startsWith(spec.source+'/resolve/'+spec.revision+'/'));
      assert.ok(Number.isSafeInteger(part.size) && part.size > 0);
      assert.ok(!urls.has(part.url));
      urls.add(part.url);
      return decodeURIComponent(url.pathname.split('/').pop());
    });
    if (spec.author === 'Moear') {
      assert.equal(model,spec.character+'.pth');
      assert.equal(index,spec.character+'.index');
      assert.match(spec.license,/未声明许可/);
    } else if (spec.author === 'Cinnamomo') {
      assert.match(model,/_e\d+_s\d+\.pth$/);
      assert.equal(index,model.split('_')[0]+'_pitch.index');
      assert.equal(spec.license,'CC BY-NC-SA 4.0');
    } else if (spec.author === 'mrmocciai') {
      const stem = model.replace(/\.pth$/,'');
      assert.match(index,/^added_IVF\d+_Flat_nprobe_1_.+_v2\.index$/);
      assert.equal(new URL(spec.components[1].url).pathname.split('/').at(-2),
        stem==='candez' ? 'candez-v2' : stem);
      assert.equal(spec.license,'MIT');
      assert.ok(!['kaveh_v2','raiden-v2','mualani-jp','xianyun-jp'].includes(stem));
    } else {
      assert.match(model,/_200e_\d+s\.pth$/);
      assert.equal(index,model.split('_')[0]+'.index');
      assert.match(spec.terms,/\/LICENSE\.md$/);
      assert.match(spec.credit,/Character voice actor:.+Voice model trained by: Richopera/);
    }
  }
});

test('ModelScope voices have immutable, unique sibling pairs with language and upstream terms', () => {
  const {revision,roots} = require('../scripts/build-rvc-modelscope.cjs');
  const roles = packs.filter(p => p.source === COMMUNITY);
  const totals = new Map(), files = new Set(), voices = new Set();
  for (const spec of roles) {
    assert.equal(spec.author,'aihobbyist');
    assert.equal(spec.terms,COMMUNITY);
    assert.equal(spec.revision,revision);
    assert.match(spec.id,/^aih-[a-f0-9]{20}$/);
    assert.match(spec.license,/CC BY-NC 4\.0.*非商业二创.*署名.*禁止二次配布/);
    assert.match(spec.credit,/红血球AE3803、白菜工厂1145号员工/);
    if (spec.family === '崩坏3') assert.match(spec.credit,/YSJS有所建树/);
    if (spec.family === '绝区零') assert.match(spec.credit,/小虫哥_/);
    assert.ok(spec.termsRequired && spec.hasIndex && spec.f0 && spec.version === 'v2');
    const root = roots.find(g => g.family === spec.family && g.lang === spec.lang);
    assert.ok(root && spec.sr === root.sr);
    totals.set(root.root, (totals.get(root.root) || 0) + 1);
    assert.ok(spec.name.includes(spec.lang) && !voices.has(spec.name));
    voices.add(spec.name);
    assert.deepEqual(spec.components.map(p=>p.path), ['voice.pth','voice.index']);
    const [model,index] = spec.components.map(part => {
      const url = new URL(part.url);
      assert.equal(url.search + url.hash, '');
      const prefix = COMMUNITY + '/resolve/' + revision + '/';
      assert.ok(part.url.startsWith(prefix));
      const chunks = part.url.slice(prefix.length).split('/').map(decodeURIComponent);
      const name = chunks.pop();
      assert.deepEqual(chunks, [...root.root.split('/'),spec.character]);
      assert.ok(Number.isSafeInteger(part.size) && part.size > 0 && !files.has(part.sha256));
      files.add(part.sha256);
      return name;
    });
    assert.match(index,/^added_IVF\d+_Flat_nprobe_1_.+_v2\.index$/);
    if (spec.sr === 48000) assert.equal(model,spec.character+'.pth');
    else assert.ok(index.endsWith('_1_' + model.slice(0,-4) + '_v2.index'));
  }
  assert.deepEqual(roots.map(g => totals.get(g.root)), [222,202,211,224,112,103,108,58,25]);
  assert.equal(voices.size,1265);
  const furina = roles.filter(p => p.family === '原神' && p.character === '芙宁娜');
  assert.deepEqual(furina.map(p => p.lang),['中文','日语','英语','韩语']);
  assert.equal(furina[0].id,'aih-a659883a5c53c87e5e8a');
  assert.equal(furina[0].size,89218731);
  assert.equal(furina[0].components[0].sha256,'d10565cf25e70d15531ff22bfc90b452ee53f6524476f2eeb329f8e16d0e37b1');
});

test('ModelScope build rejects ambiguous folders, unsafe paths, truncated lists and incompatible headers', () => {
  const {pairs,checkHeader,roots} = require('../scripts/build-rvc-modelscope.cjs');
  const group = roots[0];
  const blob = (who,Name,extra) => ({Type:'blob',Name,Path:group.root+'/'+who+'/'+Name,Size:60000000,
    Sha256:digest(Name),Mode:33188,...extra});
  const index = 'added_IVF100_Flat_nprobe_1_default_exp_name_v2.index';
  const files = [
    blob('正常','正常.pth'),blob('正常',index),blob('缺索引','缺索引.pth'),blob('缺权重',index),
    blob('重复','重复.pth'),blob('重复',index),blob('重复','added_IVF1_Flat_nprobe_1_dup_v2.index'),
    blob('错名','其他.pth'),blob('错名',index),blob('核查','核查.pth',{InCheck:true}),blob('核查',index),
    blob('未校验','未校验.pth',{Sha256:''}),blob('未校验',index),blob('..','...pth'),blob('..',index),
  ];
  assert.deepEqual(pairs(group,files).voices.map(v=>v.character), ['正常']);
  assert.throws(()=>pairs(group,Array(3000).fill(files[0])));
  assert.throws(()=>checkHeader(Buffer.alloc(128),48000,true));
  const header = Buffer.alloc(128);
  header.write('IwFl'); header.writeUInt32LE(768,4); header.writeUInt32LE(16,8);
  checkHeader(header,48000,false);
  header.writeUInt32LE(256,4);
  assert.throws(()=>checkHeader(header,48000,false));
});

test('role installs require explicit consent, go straight to the publisher and do not run models', async t => {
  const {run,root,item,transfers,pages} = fixture(t);
  for (const role of ['大凤','Lisa','弗洛洛','芙宁娜','流萤','丽塔','Fairy']) {
    const spec = packs.find(s => s.character === role);
    const {id} = spec;
    for (const answer of [false,undefined,1,'true',{}]) assert.equal((await run('download',id,answer)).ok,false);
    assert.deepEqual(transfers,[]);
    assert.ok((await run('openCatalogPage',spec.terms)).ok);
    assert.equal(pages.at(-1),spec.terms);
    assert.equal((await run('openCatalogPage',spec.components[0].url)).ok,false);
    const row = await item(id);
    assert.ok(row.termsRequired && row.hasIndex && !row.components);
    assert.ok((await run('download',id,true)).ok);
    assert.deepEqual(transfers.sort(),spec.components.map(p=>p.url).sort());
    transfers.length = 0;
    const model = (await run('list')).models.find(m=>m.id===id);
    assert.ok(model.ready && !model.external && model.defaults.indexRate > 0);
    assert.equal(model.license,spec.license);
    assert.equal(model.termsUrl,spec.terms);
    assert.equal(model.credit,spec.credit);
    assert.equal(model.revision,spec.revision);
    assert.ok(Date.parse(model.termsAcceptedAt));
    assert.deepEqual(fs.readdirSync(path.join(root,id)).sort(),['model.json','voice.index','voice.pth']);
    assert.equal(digest(fs.readFileSync(path.join(model.dir, model.files.model))), model.sha256);
    assert.equal(digest(fs.readFileSync(path.join(model.dir, model.files.index))), model.indexSha256);
    assert.equal((await item(id)).state,'ready');
    assert.equal((await run('remove',id)).removedPhysical,true);
  }
});

test('a bad paired index never activates a partial role; retry keeps only validated files', async t => {
  const {run,root,item,payloads,transfers} = fixture(t);
  const spec = packs.find(s=>s.id==='richopera-denia');
  const index = spec.components[1];
  const expected = payloads.get(index.url);
  payloads.set(index.url,Buffer.alloc(index.size));
  const failed = await run('download',spec.id,true);
  assert.equal(failed.ok,false);
  assert.equal(failed.canceled,false);
  assert.match(failed.error,/voice\.index/);
  assert.match(failed.error,/SHA256 校验失败/);
  assert.deepEqual(fs.readdirSync(root),[]);
  assert.deepEqual((await run('list')).models,[]);
  payloads.set(index.url,expected);
  assert.ok((await run('download',spec.id,true)).ok);
  assert.equal((await item(spec.id)).state,'ready');
  assert.deepEqual(fs.readFileSync(path.join(root,spec.id,index.path)),expected);
  assert.ok(transfers.every(url=>url.startsWith(spec.source+'/resolve/')));
});

test('only selected application downloads pass pinned pairs to cover; probe refuses damaged files', async t => {
  const { downloadPins, noteLabel } = require('../main/rvc');
  const {run,root,item,folder,payloads} = fixture(t);
  const spec = packs.find(s => s.character === '芙宁娜');
  const {id} = spec;
  assert.ok((await run('download', id, true)).ok);
  const dir = path.join(root, id);
  const file = path.join(dir, 'model.json');
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  const [weights, index] = spec.components;
  const local = path.join(dir, index.path);
  assert.deepEqual(downloadPins(['other']), {});
  assert.deepEqual(downloadPins([id,id]), { [id]:{ 'voice.pth':weights.sha256, 'voice.index':index.sha256 } });
  async function blocked() {
    const row = (await run('list')).models.find(s => s.id === id);
    assert.ok(row.invalidDownload && !row.ready);
    assert.match(noteLabel(row), /重新下载/);
    assert.throws(() => downloadPins([id]), /索引.*重新下载/);
    assert.equal((await item(id)).state, 'occupied');
    assert.match((await run('probe', id)).error, /重新下载/);
  }
  for (const patch of [{indexSha256:m.sha256}, {sha256:m.indexSha256}, {revision:'other'},
      {files:{model:'voice.pth',index:'../voice.index'}}, {termsAcceptedAt:''}]) {
    fs.writeFileSync(file, JSON.stringify({...m,...patch}));
    await blocked();
  }
  fs.writeFileSync(file, JSON.stringify(m));
  const shadow = path.join(dir, '0000.index');
  fs.renameSync(local, shadow);
  await blocked();
  fs.copyFileSync(shadow, local);
  await blocked();
  fs.rmSync(shadow);
  fs.writeFileSync(local, Buffer.alloc(index.size));
  assert.match((await run('probe', id)).error, /重新下载/);
  assert.equal((await item(id)).state, 'occupied');
  fs.writeFileSync(local,payloads.get(index.url));
  assert.equal((await item(id)).state, 'ready');
  assert.ok((await run('remove', id)).ok);
  assert.deepEqual(downloadPins([id]), {});
  assert.match((await run('probe', id)).error, /不存在/);
  const mine = path.join(folder,'local');
  fs.mkdirSync(mine);
  fs.writeFileSync(path.join(mine,'own.pth'),'own');
  fs.writeFileSync(path.join(mine,'own.index'),'local');
  const imported = await run('importFolder', mine, { id });
  assert.ok(imported.ok && imported.model.id === id);
  assert.deepEqual(downloadPins([id]), {});
  assert.ok((await run('list')).models[0].ready);
});

test('cover IPC pins only in-range leads and harmonies; damaged downloads never start a worker', async t => {
  const { registerCoverIpc } = require('../main/cover');
  const {run,root,folder} = fixture(t);
  const roles = packs.filter(p=>p.termsRequired).slice(0,3);
  for (const {id} of roles) assert.ok((await run('download', id, true)).ok);
  const [a,b,c] = roles.map(p=>p.id);
  const routes = new Map();
  const spawned = [];
  registerCoverIpc({
    ipcMain:{handle:(route,fn)=>routes.set(route,fn)}, path, fs,
    BrowserWindow:{fromWebContents:()=>null}, engineEnv:()=>({}),
    spawnEngine(args,opts) { spawned.push(opts); return {}; },
  });
  const audio = path.join(folder,'fixture.wav');
  fs.writeFileSync(audio, 'fixture');
  const start = extra => routes.get('cover:run')({}, {
    audio, outdir:folder, singer:{id:c}, previewStart:0, previewSeconds:5, ...extra,
  });
  fs.rmSync(path.join(root,c,'voice.index'));
  const segments = [{start:0,end:5,model:a,harmony:b,transpose:0},
    {start:5,end:10,model:c,transpose:0}];
  assert.ok((await start({segments})).ok);
  const expected = Object.fromEntries(roles.slice(0,2).map(p => [
    p.id,Object.fromEntries(p.components.map(part=>[part.path,part.sha256])),
  ]));
  assert.deepEqual(JSON.parse(spawned[0].env.FUFUMIDI_RVC_PINS),expected);
  spawned[0].onDone(1,{err:'end of stub'});
  assert.match((await start({segments,previewStart:5})).error,/重新下载/);
  assert.match((await start({})).error,/重新下载/);
  assert.equal(spawned.length,1);
});

test('RVC cancellation and invalid hashes leave no active or partial model, retry succeeds', async t => {
  const { run, item, root, webContents, payloads, events } = fixture(t);
  const id = 'vctk-all-f-harvest';
  const send = webContents.send;
  webContents.send = (channel, e) => {
    send(channel, e);
    if (e.received > 0 && !e.done) {
      webContents.send = send;
      void run('cancelDownload', id);
    }
  };
  assert.ok((await run('download', id)).canceled);
  assert.ok(events.at(-1).canceled && events.at(-1).done);
  assert.equal((await item(id)).state, 'missing');
  assert.deepEqual(fs.readdirSync(root), []);
  const part = packs.find(p => p.id === id).components[0];
  const expected = payloads.get(part.url);
  payloads.set(part.url, Buffer.alloc(part.size));
  assert.match((await run('download', id)).error, /校验失败/);
  assert.deepEqual((await run('list')).models, []);
  assert.deepEqual(fs.readdirSync(root), []);
  payloads.set(part.url, expected);
  assert.ok((await run('download', id)).ok);
  assert.equal((await item(id)).state, 'ready');
});

test('RVC installation never overwrites an occupied directory or a referenced local model', async t => {
  const { run, item, root, transfers, folder } = fixture(t);
  const id = 'aiso-kakkoii';
  const userDir = path.join(folder, 'my-voice');
  fs.mkdirSync(userDir);
  const original = path.join(userDir, 'model.pth');
  fs.writeFileSync(original, 'owned by user');
  assert.ok((await run('importFolder', userDir, { id })).ok);
  assert.equal((await item(id)).state, 'occupied');
  assert.equal((await run('download', id)).ok, false);
  assert.equal((await run('remove', id)).removedPhysical, false);
  assert.equal(fs.readFileSync(original, 'utf8'), 'owned by user');
  fs.mkdirSync(path.join(root, 'assets'));
  const local = path.join(root, 'assets', 'rmvpe.pt');
  fs.writeFileSync(local, 'local file');
  assert.equal((await item('rvc-rmvpe')).state, 'occupied');
  assert.equal((await run('download', 'rvc-rmvpe', true)).ok, false);
  assert.equal(fs.readFileSync(local, 'utf8'), 'local file');
  assert.deepEqual(transfers, []);
});

test('RVC ignores TTS and DDSP imports, keeps dependencies out of voice folders and survives window closure', async t => {
  const { run, root, folder, webContents } = fixture(t);
  const voice = path.join(folder, 'assets');
  fs.mkdirSync(voice);
  fs.writeFileSync(path.join(voice, 'sovits.pth'), 'sovits');
  fs.writeFileSync(path.join(voice, 'gpt.ckpt'), 'gpt');
  assert.match((await run('importFolder', voice)).error, /GPT-SoVITS/);
  const ddsp = path.join(folder, 'ddsp');
  fs.mkdirSync(ddsp);
  fs.writeFileSync(path.join(ddsp, 'config.yaml'), 'config');
  fs.writeFileSync(path.join(ddsp, 'model.pt'), 'ddsp');
  assert.equal((await run('importFolder', ddsp)).ok, false);
  const model = path.join(folder, 'assets.pth');
  fs.writeFileSync(model, 'fixture');
  const imported = await run('importFiles', { model });
  assert.ok(imported.ok);
  assert.notEqual(imported.model.id, 'assets');
  webContents.send = () => { throw new Error('renderer gone'); };
  assert.ok((await run('download', 'rvc-rmvpe', true)).ok);
  assert.ok((await run('remove', imported.model.id)).removedPhysical);
  assert.ok(fs.statSync(path.join(root, 'assets', 'rmvpe.pt')).isFile());
});
