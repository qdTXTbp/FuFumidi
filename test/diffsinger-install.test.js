'use strict';

// These fixtures exercise the real hash, ZIP, resolver and publication code.
// No downloaded models, external connections or inference are needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const AdmZip = require('adm-zip');
const packs = require('../main/diffsinger-packages');
const library = require('../main/diffsinger-library');
const { createInstaller } = require('../main/diffsinger-install');

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const depName = 'fixture-vocoder';
const depId = 'fixture-2025';
const vocoder = { 'vocoder.yaml': 'name: ' + depName + '\nmodel: nested/wave.onnx',
  'nested/wave.onnx': 'wave' };

function bank(bundled = true) {
  const files = {
    'dsconfig.yaml': 'acoustic: files/acoustic.onnx\nphonemes: files/tokens.txt\nvocoder: ' + depName,
    'dsdur/dsconfig.yaml': 'linguistic: ../files/ling.onnx\ndur: ../files/dur.onnx\nphonemes: ../files/tokens.txt',
    'dsdur/dsdict.yaml': 'symbols: [{symbol: a, type: vowel}]\nentries: [{grapheme: a, phonemes: [a]}]',
    'files/tokens.txt': 'a\nSP\nAP\n',
    'files/acoustic.onnx': 'acoustic', 'files/dur.onnx': 'duration', 'files/ling.onnx': 'linguistic',
    'LICENSE.txt': 'Keep this notice',
  };
  if (bundled) for (const [name, data] of Object.entries(vocoder)) files['dsvocoder/' + name] = data;
  return files;
}

function zip(files) {
  const archive = new AdmZip();
  for (const [name, data] of Object.entries(files)) archive.addFile('pack/' + name, Buffer.from(data));
  return archive.toBuffer();
}

function put(root, files) {
  for (const [name, data] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive:true });
    fs.writeFileSync(file, data);
  }
}

function setup(t, realFolders = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-ds-install-'));
  const banks = path.join(root,'banks'), runtime = path.join(root,'runtime');
  fs.mkdirSync(banks);
  fs.mkdirSync(runtime);
  const archives = new Map(), calls = [], events = [], items = [];
  const dep = { id:depId, name:depName, url:'fixture:dependency' };
  const bytes = zip(vocoder);
  Object.assign(dep, { size:bytes.length, sha:digest(bytes) });
  archives.set(dep.url, bytes);
  assert.ok(!Object.hasOwn(packs.deps,dep.id));
  packs.deps[dep.id] = dep;
  t.after(() => {
    delete packs.deps[dep.id];
    for (const item of items) {
      const index = packs.registry.indexOf(item);
      if (index >= 0) packs.registry.splice(index, 1);
    }
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('fufu-ds-install-'));
    fs.rmSync(root, { recursive:true, force:true });
  });
  const add = (files = bank(), shared = false) => {
    const id = 'fixture_' + items.length, ghUrl = 'fixture:' + id;
    const body = zip(files);
    const item = { id, ghUrl, dirName:'voice-' + id, name:id, sha256:digest(body), size:body.length,
      ...(shared ? { vocoder:dep.id } : { builtIn:true }) };
    archives.set(ghUrl, body);
    packs.registry.push(item);
    items.push(item);
    return item;
  };
  const hooks = {};
  const installer = createInstaller({
    vbRoot:()=>banks, dsRoot:()=>runtime, tempDir:()=>root,
    catalogFolders:realFolders ? () => library.catalogFolders(banks,runtime,packs) :
      () => new Map(fs.readdirSync(banks).map(name => [name,path.join(banks,name)])),
    detectVoicebankRoot:stage => ({ root:path.join(stage,'pack') }),
    installVocoder(stage, id) {
      assert.equal(id,dep.id);
      const primary = path.join(runtime,'vocoder');
      const dest = fs.existsSync(primary) ? path.join(runtime,'Dependency',id) : primary;
      fs.mkdirSync(path.dirname(dest), { recursive:true });
      fs.renameSync(path.join(stage,'pack'),dest);
    },
    dirBytes:dir => fs.statSync(path.join(dir,'files','acoustic.onnx')).size,
    async downloadWithMirrors(options) {
      const { urls, out, minSize, expectSize, onProgress } = options;
      assert.equal(urls.length,1);
      const data = archives.get(urls[0]);
      assert.ok(data);
      assert.equal(minSize,expectSize);
      calls.push(urls[0]);
      fs.writeFileSync(out,data);
      onProgress({ received:data.length, total:data.length });
      await hooks.downloaded?.(options);
    },
  });
  const get = item => installer.download(item.id, e => {
    events.push(e);
    hooks.progress?.(e);
  });
  const clean = () => {
    for (const dir of [runtime,banks]) assert.ok(!fs.readdirSync(dir).some(n=>n.startsWith('.install-')));
    const temp = path.join(root,'diffsinger-dl');
    if (fs.existsSync(temp)) assert.deepEqual(fs.readdirSync(temp), []);
  };
  return { banks, runtime, add, dep, calls, events, archives, hooks, get, clean, cancel:installer.cancel };
}

test('a verified renamed import resolves its real folder, skips download and never masks the next release', async t => {
  const h = setup(t,true), item = h.add();
  const folder = path.join(h.banks,'my local copy_2');
  const archive = await library.archiveRelease(h.archives.get(item.ghUrl),packs.registry);
  assert.equal(archive,item.sha256);
  put(folder,bank());
  library.writeReceipt(folder,'import',archive);
  const find = async () => {
    const result = packs.catalogue(await library.catalogFolders(h.banks,h.runtime,packs),h.runtime);
    const voice = result.works.flatMap(w=>w.categories.flatMap(c=>c.models)).find(m=>m.registryId===item.id);
    return {voice,count:result.stats.installed};
  };
  const {voice,count} = await find();
  assert.equal(count,1);
  assert.equal(voice.installSource,'import');
  assert.equal(voice.dir,folder);
  assert.equal(voice.installed,true);
  assert.equal((await h.get(item)).existed,true);
  assert.deepEqual(h.calls,[]);
  item.sha256 = 'f'.repeat(64);
  assert.equal((await find()).count,0);
  item.sha256 = archive;
  put(folder,{'files/dur.onnx':''});
  assert.equal((await find()).count,0);
  const repaired = await h.get(item);
  assert.equal(repaired.ok,true,repaired.error);
  assert.notEqual(repaired.dir,folder);
  assert.equal((await find()).voice.installSource,'download');
  put(folder,{'files/dur.onnx':'duration'});
  assert.equal((await find()).voice.dir,repaired.dir);
  assert.equal((await find()).count,1);
  assert.equal(library.bankDirectories(h.banks).length,2);
  fs.renameSync(repaired.dir,path.join(h.banks,'.removed'));
  assert.equal((await find()).voice.dir,folder);
});

test('an unrelated same-name import or an invalid receipt cannot claim a release', async t => {
  const h = setup(t,true), item = h.add();
  const bytes = Buffer.from(h.archives.get(item.ghUrl));
  bytes[0] ^= 1;
  const wrong = await library.archiveRelease(bytes,packs.registry);
  assert.equal(wrong,'');
  for (const suffix of ['','_2']) {
    const dir = path.join(h.banks,item.dirName+suffix);
    put(dir,bank());
    if (suffix) put(dir,{[library.receiptName]:'{'});
    else library.writeReceipt(dir,'import',wrong);
  }
  assert.equal((await library.catalogFolders(h.banks,h.runtime,packs)).has(item.dirName),false);
  const downloaded = await h.get(item);
  assert.equal(downloaded.dir,path.join(h.banks,item.dirName+'_3'));
  assert.equal((await h.get(item)).existed,true);
  assert.deepEqual(h.calls,[item.ghUrl]);
});

test('a manually imported singer only fetches the missing matching vocoder', async t => {
  const h = setup(t,true), item = h.add(bank(false),true);
  const dir = path.join(h.banks,'local singer');
  put(dir,bank(false));
  library.writeReceipt(dir,'import',item.sha256);
  const pending = packs.status(item,dir,h.runtime);
  assert.equal(pending.installed,false);
  assert.equal(pending.dependencyOnly,true);
  assert.equal(pending.transferSize,h.dep.size);
  assert.equal((await h.get(item)).dir,dir);
  assert.deepEqual(h.calls,[h.dep.url]);
  assert.equal(packs.status(item,dir,h.runtime).installed,true);
  assert.equal(library.bankDirectories(h.banks).length,1);
});

test('pre-receipt bank identification requires every path, size and ZIP CRC, invalidating cached matches', async t => {
  const h = setup(t), files = bank(), item = h.add(files);
  const dir = path.join(h.banks,'old manual import');
  put(dir,files);
  const entries = new AdmZip(h.archives.get(item.ghUrl)).getEntries()
    .map(e=>[e.entryName.slice('pack/'.length),e.header.size,e.header.crc >>> 0])
    .sort((a,b)=>a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  const profiles = [{archive:item.sha256,contents:digest(JSON.stringify(entries)),
    layout:digest(JSON.stringify(entries.map(([name,size])=>[name,size]))) }];
  assert.equal(await library.legacyArchive(dir,profiles),item.sha256);
  put(dir,{'files/acoustic.onnx':'acoustiX'});
  fs.utimesSync(path.join(dir,'files/acoustic.onnx'),new Date(0),new Date(0));
  assert.equal(await library.legacyArchive(dir,profiles),'');
  put(dir,{'files/acoustic.onnx':'acoustic', 'files/dur.onnx':''});
  assert.equal(await library.legacyArchive(dir,profiles),'');
});

function gate() {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  return { wait, release };
}

test('verified bank keeps permissions and relative dsdur references, then skips a second download', async t => {
  const h = setup(t), item = h.add();
  const result = await h.get(item);
  assert.equal(result.ok,true,result.error);
  assert.equal(fs.readFileSync(path.join(result.dir,'LICENSE.txt'),'utf8'),'Keep this notice');
  assert.ok(packs.status(item,result.dir,h.runtime).installed);
  assert.deepEqual(h.events.map(e=>e.phase), ['download','extract','done']);
  assert.equal(h.events.at(-1).received,item.size);
  assert.equal((await h.get(item)).existed,true);
  assert.deepEqual(h.calls,[item.ghUrl]);
  h.clean();
});

test('wrong SHA, wrong size and a damaged ZIP are rejected before publication', async t => {
  const h = setup(t);
  const sha = h.add(), size = h.add(), zipFile = h.add();
  sha.sha256 = '0'.repeat(64);
  size.size++;
  const bad = Buffer.from('incomplete archive');
  h.archives.set(zipFile.ghUrl,bad);
  Object.assign(zipFile,{ size:bad.length, sha256:digest(bad) });
  for (const item of [sha,size,zipFile]) {
    const r = await h.get(item);
    assert.equal(r.ok,false);
    assert.match(r.error,item === zipFile ? /解压/ : /校验/);
    assert.equal(h.events.at(-1).phase,'error');
    assert.deepEqual(fs.readdirSync(h.banks),[]);
    h.clean();
  }
});

test('incomplete ONNX, tokens, dictionary and required language or speaker references are not installed', async t => {
  const h = setup(t);
  for (const name of ['files/dur.onnx','files/ling.onnx','files/acoustic.onnx','files/tokens.txt',
    'dsdur/dsdict.yaml','dsvocoder/nested/wave.onnx']) {
    const files = bank();
    files[name] = '';
    const r = await h.get(h.add(files));
    assert.equal(r.ok,false,name);
    h.clean();
  }
  for (const [file, patch] of [['dsconfig.yaml','use_lang_id: true\nlanguages: lang.json'],
    ['dsdur/dsconfig.yaml','speakers: [missing]']]) {
    const files = bank();
    files[file] += '\n' + patch;
    assert.equal((await h.get(h.add(files))).ok,false,patch);
  }
  assert.deepEqual(fs.readdirSync(h.banks),[]);
});

test('bank install rejects external YAML references and never writes outside the banks directory', async t => {
  const h = setup(t);
  const sibling = path.join(h.banks,'sibling');
  put(sibling,{ 'model.onnx':'untouched' });
  for (const relative of ['../../sibling/model.onnx',path.join(sibling,'model.onnx')]) {
    const files = bank();
    files['dsdur/dsconfig.yaml'] = files['dsdur/dsconfig.yaml'].replace('../files/dur.onnx',JSON.stringify(relative));
    const item = h.add(files);
    const dir = path.join(h.banks,item.dirName);
    put(dir,files);
    assert.equal(packs.voiceReady(dir),false);
    assert.equal((await h.get(item)).ok,false);
    h.clean();
  }
  const item = h.add();
  item.dirName = '../invalid';
  assert.equal((await h.get(item)).ok,false);
  assert.equal(fs.readFileSync(path.join(sibling,'model.onnx'),'utf8'),'untouched');
  assert.equal(fs.existsSync(path.join(h.runtime,'..','invalid')),false);
});

test('after download, cancellation and failures clean up the completed ZIP and allow retry', async t => {
  const h = setup(t), item = h.add();
  h.hooks.downloaded = options => {
    h.cancel(item.id);
    assert.equal(options.isUserAbort.ctrl.signal.aborted,true);
  };
  assert.equal((await h.get(item)).canceled,true);
  assert.equal(h.events.at(-1).phase,'canceled');
  h.clean();
  h.hooks.downloaded = () => { throw Error('test transfer interrupted'); };
  assert.equal((await h.get(item)).ok,false);
  h.clean();
  delete h.hooks.downloaded;
  h.hooks.progress = e => { if (e.phase === 'extract') h.cancel(item.id); };
  assert.equal((await h.get(item)).canceled,true);
  h.clean();
  assert.deepEqual(fs.readdirSync(h.banks),[]);
  delete h.hooks.progress;
  assert.equal((await h.get(item)).ok,true);
  h.clean();
});

test('an intact bank missing its shared vocoder downloads just that dependency', async t => {
  const h = setup(t), files = bank(false), item = h.add(files,true);
  const dir = path.join(h.banks,item.dirName);
  put(dir,files);
  const initial = packs.status(item,dir,h.runtime);
  assert.equal(initial.transferSize,h.dep.size);
  assert.equal(initial.needsRepair,true);
  const sha = h.dep.sha;
  h.dep.sha = '0'.repeat(64);
  assert.equal((await h.get(item)).ok,false);
  assert.deepEqual(fs.readdirSync(h.runtime),[]);
  h.clean();
  h.dep.sha = sha;
  assert.equal((await h.get(item)).dir,dir);
  assert.deepEqual(h.calls,[h.dep.url,h.dep.url]);
  assert.equal(packs.status(item,dir,h.runtime).installed,true);
  assert.equal(packs.status(item,dir,h.runtime).transferSize,0);
  h.clean();
});

test('a matching digest cannot publish an incomplete, incorrect or incompatible dependency', async t => {
  const h = setup(t), item = h.add(bank(false),true);
  for (const config of [
    'name: wrong-release\nmodel: nested/wave.onnx',
    'name: ' + depName + '\nmodel: absent.onnx',
    'name: ' + depName + '\nmodel: nested/wave.onnx\nsample_rate: 48000',
  ]) {
    const data = zip({ ...vocoder, 'vocoder.yaml':config });
    h.archives.set(h.dep.url,data);
    Object.assign(h.dep,{ sha:digest(data),size:data.length });
    assert.equal((await h.get(item)).ok,false);
    assert.deepEqual(fs.readdirSync(h.runtime),[]);
    assert.deepEqual(fs.readdirSync(h.banks),[]);
    h.clean();
  }
});

test('a declared but broken bundled vocoder wins over a valid shared one and needs a fresh bank', async t => {
  const h = setup(t), item = h.add(bank(false),true);
  put(path.join(h.runtime,'vocoder'),vocoder);
  const dir = path.join(h.banks,item.dirName);
  const files = bank();
  delete files['dsvocoder/nested/wave.onnx'];
  put(dir,files);
  const status = packs.status(item,dir,h.runtime);
  assert.equal(status.installed,false);
  assert.equal(status.needsRepair,true);
  assert.equal(status.transferSize,item.size);
  const result = await h.get(item);
  assert.equal(result.ok,true,result.error);
  assert.equal(result.dir,dir+'_2');
  assert.ok(fs.existsSync(path.join(dir,'dsvocoder','vocoder.yaml')));
  assert.deepEqual(h.calls,[item.ghUrl]);
  h.clean();
});

test('simultaneous jobs share one vocoder, and a duplicate singer cannot start twice', async t => {
  const h = setup(t), a = h.add(bank(false),true), b = h.add(bank(false),true);
  const started = gate(), resume = gate();
  h.hooks.downloaded = () => {
    if (h.calls.length === 1) { started.release(); return resume.wait; }
  };
  const first = h.get(a);
  await started.wait;
  assert.equal((await h.get(a)).ok,false);
  const second = h.get(b);
  resume.release();
  const results = await Promise.all([first,second]);
  for (const r of results) assert.equal(r.ok,true,r.error);
  assert.equal(h.calls.filter(url => url === h.dep.url).length,1);
  assert.equal(h.calls.length,3);
  h.clean();
});

test('canceling the dependency owner does not strand or cancel the next singer', async t => {
  const h = setup(t), a = h.add(bank(false),true), b = h.add(bank(false),true);
  const started = gate(), resume = gate();
  h.hooks.downloaded = () => {
    if (h.calls.length === 1) { started.release(); return resume.wait; }
  };
  const first = h.get(a);
  await started.wait;
  const second = h.get(b);
  h.cancel(a.id);
  resume.release();
  assert.equal((await first).canceled,true);
  assert.equal((await second).ok,true);
  assert.deepEqual(h.calls,[h.dep.url,h.dep.url,b.ghUrl]);
  h.clean();
});

test('canceling a waiting singer leaves the dependency owner intact', async t => {
  const h = setup(t), a = h.add(bank(false),true), b = h.add(bank(false),true);
  const started = gate(), resume = gate();
  h.hooks.downloaded = () => {
    if (h.calls.length === 1) { started.release(); return resume.wait; }
  };
  const first = h.get(a);
  await started.wait;
  const second = h.get(b);
  h.cancel(b.id);
  resume.release();
  assert.equal((await first).ok,true);
  assert.equal((await second).canceled,true);
  assert.deepEqual(h.calls,[h.dep.url,a.ghUrl]);
  h.clean();
});
