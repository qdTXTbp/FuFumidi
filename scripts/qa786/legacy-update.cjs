'use strict';
// node scripts/qa786/legacy-update.cjs extracted-7.8.5-root target-root fresh-QA-directory
// Offline fixture only. The signed test payload contains no launchable binary.
// Node substitutes for both GUI processes, leaving the old JS and PS worker unchanged.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const asar = require('@electron/asar');
const Zip = require('adm-zip');
const tx = require('../../main/update-transaction');
const offline = require('../../main/update-offline');
const {signManifest, verifyManifest} = require('../../main/update_sign');
const {entries} = require('../update-offline.cjs');
const prior = '7.8.5', target = '7.8.6';
const receipts = {
  'update-transaction.js':'1f7feaf6f9be64268a97ee4a2f67e85dd4d3322460170db26221683fa89c6602',
  'update-transaction.ps1':'6a4c0019fd9d959ddb6fc022111f0ec7879188872d8f04cfa388f8134cbcef62',
  'zip-safe.js':'ccd9b74b0202d02e3296d0f7979bd302bcda6fc3935f0c2b9b8fd617adfb26b0',
};
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const put = (file, data) => {
  fs.mkdirSync(path.dirname(file), {recursive:true});
  fs.writeFileSync(file, data, {flag:'wx'});
};
const copy = (from, to) => {
  assert.ok(fs.lstatSync(from).isFile(), from);
  fs.mkdirSync(path.dirname(to), {recursive:true});
  fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
};

async function startup() {
  const root = path.dirname(process.execPath);
  const dataRoot = path.join(root,'FuFumidiData');
  const work = process.env.FUFUMIDI_UPDATE_WORK;
  const script = process.env.QA_REPORT;
  if (!work) {
    put(script + '.old', 'reopened');
    return;
  }
  const application = path.join(root, 'resources/app.asar');
  const appDir = path.join(work, 'manifest');
  put(path.join(appDir,'runtime-requirements.json'), asar.extractFile(application,'runtime-requirements.json'));
  const app = { getVersion:()=>JSON.parse(asar.extractFile(application, 'package.json')).version,
    getAppPath:()=>appDir };
  const db = { status: async()=>({ok:true,mode:'sqlite'}),
    verifyUpdateDatabase:async(file,hash)=>assert.equal(tx.hashFile(file),hash), commitUpdate:()=>{} };
  try {
    const state = await tx.verifyStartup({ app, dataRoot, db });
    await tx.acknowledge({ ...state, db });
    put(script, 'ready');
  } catch (error) {
    put(script, error.stack);
    throw error;
  }
}

async function main() {
  const [base, next, qa] = process.argv.slice(2).map(p=>path.resolve(p));
  assert.equal(process.platform,'win32');
  assert.ok(base && next && qa && !fs.existsSync(qa), 'Use a fresh QA directory');
  assert.ok(!qa.startsWith(base+path.sep) && !qa.startsWith(next+path.sep));
  const oldAsar = path.join(base, 'resources/app.asar');
  assert.equal(JSON.parse(asar.extractFile(oldAsar, 'package.json')).version, prior);
  const root = path.join(qa,'test-app');
  const dataRoot = path.join(root,'FuFumidiData');
  const exe = path.join(root,'FuFumidi.exe');
  const app = path.join(root,'resources/app.asar');
  const database = path.join(dataRoot,'library.sqlite');
  const old = path.join(qa,'legacy');
  for (const [file,sha] of Object.entries(receipts)) {
    const data = asar.extractFile(oldAsar,path.normalize('main/'+file));
    assert.equal(crypto.createHash('sha256').update(data).digest('hex'), sha, file);
    put(path.join(old,file),data);
  }
  // Resolve only the checked-in dependencies of the fixture's Node build.
  process.env.NODE_PATH = path.resolve(__dirname,'../../node_modules');
  require('node:module').Module._initPaths();
  const legacy = require(path.join(old,'update-transaction.js'));
  assert.equal(legacy.allowedFile('resources/models/dettato/model.safetensors'),false);
  assert.equal(tx.allowedFile('resources/python/Lib/site-packages/x.py'),false);
  assert.equal(tx.allowedFile(offline.PREFIX + '/foo.py'),false);
  copy(process.execPath, exe);
  copy(oldAsar, app);
  fs.cpSync(path.join(base,'resources/python'),path.join(root,'resources/python'), {
    recursive:true, force:false, errorOnExist:true,
    filter: n=>{if(fs.lstatSync(n).isSymbolicLink()) throw Error(n); return true;}
  });
  fs.mkdirSync(path.join(root, 'resources/models'));
  const controls = [
    'library.sqlite','models/dettato/dettato/model.safetensors','models/basic_pitch_quant.onnx',
    'projects/song.fufu','presets/user.json','settings.json','gpu/current.json','media/audio.flac'
  ].map(name=>path.join(dataRoot, name));
  for (const item of controls) put(item, crypto.randomBytes(41));
  const before = controls.map(tx.hashFile);
  const supplement = entries(next,target,prior);
  assert.equal(supplement.size,19);
  for (const name of supplement.keys()) assert.ok(legacy.allowedFile(name) && tx.allowedFile(name));
  const zip = new Zip();
  for (const [entry,source] of supplement) zip.addLocalFile(source.file,path.posix.dirname(entry));
  const dist = path.join(next,'resources/app.asar');
  const appFixture = path.join(qa,'fixture.asar');
  if (fs.existsSync(dist)) copy(dist,appFixture);
  else {
    const stage = path.join(qa,'fixture');
    put(path.join(stage,'package.json'),JSON.stringify({ name:'fufumidi',version:target }));
    copy(path.resolve(__dirname,'../../runtime-requirements.json'), path.join(stage,'runtime-requirements.json'));
    await asar.createPackage(stage,appFixture);
  }
  assert.equal(JSON.parse(asar.extractFile(appFixture,'package.json')).version,target);
  zip.addLocalFile(appFixture,'resources','app.asar');
  const engine = path.join(next,'resources/app.asar.unpacked/engine');
  for (const dirent of fs.readdirSync(engine,{recursive:true, withFileTypes:true})) {
    if (!dirent.isFile()) continue;
    const file = path.join(dirent.parentPath,dirent.name);
    const name = 'resources/app.asar.unpacked/engine/' + path.relative(engine,file).replace(/\\/g,'/');
    assert.ok(legacy.allowedFile(name),name);
    zip.addLocalFile(file,path.posix.dirname(name));
  }
  zip.addFile(legacy.DELTA_INDEX,Buffer.from(JSON.stringify({
    version:target, baseVersion:prior, unchanged:{'FuFumidi.exe':tx.hashFile(exe)}
  })));
  const archive = path.join(qa,'FuFumidi.Update.from-7.8.5.zip');
  zip.writeZip(archive);
  const {privateKey, publicKey} = crypto.generateKeyPairSync('ed25519');
  const manifest = await signManifest({filePath:archive,version:target,privateKeyPem:privateKey});
  const signature = {filePath:archive,manifest,publicKeyB64:publicKey.export({format:'der',type:'spki'}).toString('base64')};
  assert.equal((await verifyManifest(signature)).ok,true);
  assert.equal((await verifyManifest({filePath:archive,manifest})).ok,false,'Never accept test signatures for release');
  put(path.join(root,'startup.cjs'), 'require('+JSON.stringify(__filename)+').startup().then(()=>process.exit(0),()=>process.exit(1))');
  const result = {prior,target, worker:receipts, gui:'Node substitute',signature:'test key accepted, rejected by production verifier',
    packagedAsar:fs.existsSync(dist), archiveBytes:fs.statSync(archive).size,
    bridgeBytes:[...supplement.values()].reduce((a,v)=>a+v.size,0), controls:controls.length, cases:[] };
  const ps = path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
  for (const simulateConflict of [true,false]) {
    const label = simulateConflict ? 'rollback' : 'upgrade';
    const marker = path.join(root,'resources/models/dettato/local.txt');
    if (simulateConflict) put(marker,'not managed by the updater');
    const state = legacy.prepare({root, archive, dataRoot, database, previousDbMode:'sqlite', version:target, baseVersion:prior});
    const work = state.work;
    state.pid = 2147483647; // no running Electron instance
    fs.writeFileSync(path.join(work,'transaction.json'),JSON.stringify(state));
    put(path.join(work,'database.sha256'),tx.hashFile(database));
    copy(path.join(old,'update-transaction.ps1'), path.join(work,'apply.ps1'));
    const report = path.join(qa,label+'.txt');
    const env = {...process.env, TEMP:qa, TMP:qa, USERPROFILE:qa, APPDATA:qa, LOCALAPPDATA:qa, HOME:qa,
      NODE_OPTIONS:'--require=./startup.cjs', QA_REPORT:report};
    for (const k of Object.keys(env)) if(k.startsWith('FUFUMIDI_')||k==='ELECTRON_RUN_AS_NODE') delete env[k];
    const run = spawnSync(ps,
      ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(work,'apply.ps1')],
      {cwd:work,env,windowsHide:true,encoding:'utf8',timeout:150000});
    if (run.error) throw run.error;
    const record = read(path.join(root,'.fufumidi-update-result.json'));
    console.log(label,run.status,record.phase,record.detail,run.stderr.slice(-400));
    const end = Date.now()+8000;
    while (!fs.existsSync(report) && Date.now() < end) await new Promise(r=>setTimeout(r,100));
    const reason = fs.readFileSync(report,'utf8');
    assert.deepEqual(controls.map(tx.hashFile),before);
    if (simulateConflict) {
      assert.equal(record.phase,'rolledBack');
      assert.match(reason,/完整安装包/);
      assert.equal(tx.hashFile(app),tx.hashFile(oldAsar));
      assert.equal(fs.readFileSync(marker,'utf8'),'not managed by the updater');
      assert.ok(!fs.existsSync(path.join(root,'resources/python/Lib/site-packages/moduleconf')));
      fs.unlinkSync(marker);
      fs.rmdirSync(path.dirname(marker));
    } else {
      assert.equal(record.phase,'complete',reason);
      assert.equal(reason,'ready');
      assert.equal(tx.hashFile(app),tx.hashFile(appFixture));
      assert.ok(!fs.existsSync(path.join(root,offline.PREFIX)));
      assert.ok(offline.preflight(root,dataRoot).every(g=>g.installed));
      assert.equal(entries(root,'7.8.7',target).size,0);
    }
    result.cases.push({phase:record.phase,stagingBytes:state.stagingBytes,protectedUnchanged:true});
  }
  put(path.join(qa,'evidence.json'),JSON.stringify(result,null,2));
  console.log('Old worker simulation passed; no real install, profile, or signing key used.');
}

module.exports = {startup};
if (require.main===module) main().catch(e=>{console.error(e);process.exitCode=1;});
