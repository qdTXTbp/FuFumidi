// Optional: FU_DS_STUDIO_REQUEST=<authorized smoke JSON>, FU_DS_STUDIO_PYTHON=<venv python>.
// The smoke project is built under a private sibling directory, never in the supplied workspace.
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createHash} from 'node:crypto';
import AdmZip from 'adm-zip';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {registerDiffsingerStudio} from '../../main/diffsinger-studio.js';
import {reviewStudioBank,installStudioBank,publish} from '../../main/diffsinger-studio-install.js';
import {runStudio} from '../../main/diffsinger-studio-run.js';
import {createTaskCenter} from '../../main/taskcenter.js';
import {allowReport,reviewPage} from '../../main/diffsinger-studio-review.js';
import {resolveVocoder} from '../../main/singing-resources.js';
import {bankDirectories} from '../../main/diffsinger-library.js';
import {installedPaths,metadata,createVenv,installLocal} from '../../main/diffsinger-studio-setup.js';
import {receive,wheelName,sourceMatches,downloadEnvironment} from '../../main/diffsinger-studio-download.js';

const {FU_DS_STUDIO_REQUEST:fixture,FU_DS_STUDIO_PYTHON:python}=process.env;
const {FU_DS_STUDIO_RUNTIME:appPython,FU_DS_STUDIO_BANK:diagnostic}=process.env;
const {FU_DS_STUDIO_RELEASE:candidate,FU_DS_STUDIO_ROOT:runtimeRoot,FU_DS_STUDIO_SANDBOX:sandbox}=process.env;
const engineDir=()=>fileURLToPath(new URL('../../engine/',import.meta.url));

function studio(t,root=os.tmpdir(),options={}) {
  const base=fs.mkdtempSync(path.join(root,'ipc-qa-'));
  const dir=name=>{const p=path.join(base,name);fs.mkdirSync(p,{recursive:true});return p;};
  const workspace=dir('project'),temp=dir('temp'),banks=dir('banks'),deps=dir('deps');
  t.after(()=>{
    assert.equal(path.dirname(base),path.resolve(root));
    assert.match(path.basename(base),/^ipc-qa-[a-zA-Z0-9_-]{6}$/);
    fs.rmSync(base,{recursive:true,force:true,maxRetries:4});
  });
  const Paths={tempDir:()=>temp,diffsingerRoot:()=>deps,diffsingerVoicebanksDir:()=>banks};
  let selection='';
  const handlers=new Map();
  const services={
    taskCenter:createTaskCenter(),
    setupPython:()=>appPython,
    net:{fetch:async()=>{throw Error('a test attempted an unexpected network request');}},
    ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},Paths,engineDir,
    BrowserWindow:{fromWebContents:()=>null},dialog:{showOpenDialog:async()=>({filePaths:[selection]})},
    resolvePython:()=>python || '', ...options,
  };
  registerDiffsingerStudio(services);
  const owner=new EventEmitter(),events=[];
  owner.send=(channel,event)=>{assert.equal(channel,'ds-studio:progress');events.push(event);};
  const call=(key,data,sender=owner)=>handlers.get('ds-studio:'+key)({sender},data);
  const choose=async(kind,location)=>{
    selection=location;
    const result=await call('pick',kind);
    assert.ok(result.ok,JSON.stringify(result));
    return result.path;
  };
  async function wait(id) {
    for(let i=0;i<3600;i++) {
      const state=await call('result',id);
      assert.ok(state.ok,JSON.stringify(state));
      if(state.status!=='running') {
        assert.equal(events.at(-1).status,state.status);
        assert.equal(events.at(-1).id,id);
        assert.deepEqual(fs.readdirSync(temp),[]);
        return state.result;
      }
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    await call('cancel',id);
    assert.fail('studio timeout');
  }
  return {base,workspace,temp,banks,services,call,choose,wait,events,owner,dir};
}

test('studio rejects unknown actions, arbitrary switches, unpicked paths and missing permissions',async t=>{
  const {call,choose,dir}=studio(t);
  for(const [request,code] of [
    [{action:'shell'},'BAD_VALUE'],[{action:'probe',args:['-c']},'BAD_REQUEST'],
    [{action:'probe',cancelFile:'foreign'},'BAD_REQUEST'],[{action:'probe',python:process.execPath},'PICK_REQUIRED'],
    [{action:'probe',repo:dir('unchecked')},'PICK_REQUIRED'],[{action:'probe',source:'//host/music'},'BAD_PATH'],
    [{action:'train',language:'zh',origin:'unit test',authorized:false},'UNAUTHORIZED'],
    [{action:'train',language:'zh',origin:'  ',authorized:true},'UNAUTHORIZED'],
    [{action:'train',steps:1.5},'BAD_VALUE'],[{action:'inspect',language:'../../x'},'BAD_LANGUAGE'],
  ]) {
    const result=await call('start',request);
    assert.equal(result.code,code,JSON.stringify(result));
  }
  assert.equal((await call('pick','shell')).ok,false);
  assert.equal((await call('install',{id:'other'})).code,'JOB_MISSING');
  await assert.rejects(choose('python',process.execPath),/BAD_PYTHON/);
  const selected=await choose('source',dir('recordings'));
  assert.equal((await call('start',{action:'probe',source:selected},new EventEmitter())).code,'PICK_REQUIRED');
});

test('setup locks binary wheels and the OpenVPI tree, excluding arbitrary sources and corrupt responses',async t=>{
  const {base}=studio(t);
  const lock=JSON.parse(fs.readFileSync(new URL('../../main/diffsinger-studio-cpu.json',import.meta.url)));
  assert.equal(metadata().length,84);
  assert.equal(new Set(lock.wheels.map(wheelName)).size,83);
  assert.ok(lock.wheels.every(w=>['files.pythonhosted.org','download-r2.pytorch.org'].includes(new URL(w.url).hostname)));
  assert.equal(lock.wheels.find(w=>w.name==='torch').version,'2.5.1+cpu');
  assert.equal(lock.wheels.find(w=>w.name==='onnxsim').version,'0.6.5');
  assert.equal(lock.wheels.reduce((n,w)=>n+w.bytes,0),402931079);
  assert.ok(lock.files.LICENSE && lock.files['scripts/train.py']);
  await assert.rejects(async()=>wheelName({...lock.wheels[0],url:'https://files.pythonhosted.org/%2E%2E%2Fevil.whl'}),
    {code:'INVALID_SETUP_LOCK'});
  const signal=new AbortController().signal,dest=path.join(base,'payload');
  const url=lock.wheels[0].url;
  const hash=createHash('sha256').update('okay').digest('hex');
  let fetched=0;
  const fetcher=async()=>{fetched++;return new Response('okay');};
  for(const bad of ['file:///test','http://files.pythonhosted.org/foo','https://bad.example/foo',
    'https://files.pythonhosted.org.bad.example/foo','https://user@files.pythonhosted.org/foo']) {
    await assert.rejects(receive({dest,url:bad,hash,limit:4},signal,fetcher),{code:'UNSAFE_DOWNLOAD'});
  }
  assert.equal(fetched,0);
  await assert.rejects(receive({dest,url,hash,limit:3},signal,fetcher),{code:'SETUP_OVERSIZE'});
  await assert.rejects(receive({dest,url,hash:'0'.repeat(64),limit:4},signal,fetcher),{code:'SETUP_HASH_MISMATCH'});
  for(const [reason,code] of [[new TypeError('offline'),'SETUP_DOWNLOAD_FAILED'],
    [new DOMException('slow','TimeoutError'),'SETUP_TIMEOUT']]) {
    await assert.rejects(receive({dest,url,hash,limit:4},signal,async()=>{throw reason;}),{code});
  }
  assert.equal(fs.existsSync(dest),false);
  assert.equal(await receive({dest,url,hash,limit:4},signal,fetcher),4);
  await assert.rejects(receive({dest,url,hash,limit:4},signal,fetcher),{code:'EEXIST'});
  assert.equal(await sourceMatches(base,{files:{payload:[4,hash]}}),true);
  fs.writeFileSync(dest,'oops');
  assert.equal(await sourceMatches(base,{files:{payload:[4,hash]}}),false);
});

test('a stalled wheel retries after 45 seconds without progress and never reuses partial bytes',async t=>{
  const {base}=studio(t);
  const dest=path.join(base,'wheel'),url='https://files.pythonhosted.org/example.whl';
  const hash=createHash('sha256').update('final').digest('hex');
  t.mock.timers.enable({apis:['setTimeout']});
  let attempts=0;
  const started=Promise.withResolvers();
  const fetcher=async(_url,{signal})=>{
    if(++attempts===2)return new Response('final');
    return new Response(new ReadableStream({
      start(controller) {
        signal.addEventListener('abort',()=>controller.error(signal.reason),{once:true});
        controller.enqueue(Buffer.from('part'));
      },
    }));
  };
  const request=receive({url,dest,limit:5,hash},new AbortController().signal,fetcher,()=>started.resolve());
  await Promise.race([started.promise,request]);
  assert.equal(fs.readFileSync(dest,'utf8'),'part');
  t.mock.timers.tick(45001);
  assert.equal(await request,5);
  assert.equal(attempts,2);
  assert.equal(fs.readFileSync(dest,'utf8'),'final');
});

test('archive staging installs only pinned source files, rejecting any digest mismatch before wheel requests',async t=>{
  const {base,dir}=studio(t);
  const digest=x=>createHash('sha256').update(x).digest('hex');
  const text='test',revision='a'.repeat(40),repo='openvpi/DiffSinger';
  const url='https://files.pythonhosted.org/packages/test-1-py3-none-any.whl';
  const lock={repo,revision,files:{LICENSE:[text.length,digest(text)]},wheels:[
    {name:'test',version:'1',url,bytes:text.length,sha256:digest(text)},
  ]};
  const fixture=new AdmZip();
  fixture.addFile('DiffSinger-'+revision+'/LICENSE',Buffer.from(text));
  fixture.addFile('DiffSinger-'+revision+'/extras.txt',Buffer.from('skip unlisted'));
  const bytes=fixture.toBuffer();
  let wheels=0;
  const fetcher=async uri=>{
    if(uri===url) {
      wheels++;
      return new Response(new ReadableStream({start(ctrl){
        ctrl.enqueue(Buffer.from('te'));ctrl.enqueue(Buffer.from('st'));ctrl.close();
      }}));
    }
    assert.equal(uri,'https://codeload.github.com/openvpi/DiffSinger/zip/'+revision);
    return new Response(bytes);
  };
  const target=path.join(base,'repo'),signal=new AbortController().signal;
  const staged=await downloadEnvironment(lock,target,dir('scratch'),signal,fetcher,()=>{});
  assert.deepEqual(fs.readdirSync(target).sort(),['.revision','LICENSE']);
  assert.equal(fs.readFileSync(path.join(staged.dir,wheelName(lock.wheels[0])),'utf8'),text);
  assert.ok(fs.readFileSync(staged.requirements,'utf8').includes(digest(text)));
  lock.files.LICENSE[1]='0'.repeat(64);
  await assert.rejects(downloadEnvironment(lock,target+'-bad',dir('scratch2'),signal,fetcher,()=>{}),
    {code:'SETUP_SOURCE_MISMATCH'});
  assert.equal(wheels,1);
});

test('setup plan is read-only, session-bound, single-use and refuses occupied directories',
  {skip:process.platform!=='win32'||process.arch!=='x64'},async t=>{
  const {call,choose,dir,services,wait}=studio(t);
  const fake=dir('base'),exe=path.join(fake,'python.exe');
  dir('base/Lib/venv');dir('base/Lib/site-packages/pip');
  fs.writeFileSync(path.join(fake,'python312.dll'),'never executed');
  fs.writeFileSync(exe,'never executed');
  services.setupPython=()=>exe;
  const location=dir('训练 准备');
  assert.equal((await call('setup-plan',{environment:location})).code,'PICK_REQUIRED');
  const environment=await choose('environment',location);
  assert.equal((await call('setup-plan',{environment,url:'https://example.org'})).code,'BAD_REQUEST');
  const plan=await call('setup-plan',{environment});
  assert.ok(plan.ok,JSON.stringify(plan));
  assert.ok(!plan.reusable && plan.downloadBytes>400e6 && plan.peakBytes>plan.downloadBytes);
  assert.equal(plan.packages.length,84);
  assert.deepEqual(fs.readdirSync(environment),[]);
  assert.equal((await call('setup',{id:plan.id})).code,'SETUP_CONFIRM');
  const accept={id:plan.id,confirmed:true};
  assert.equal((await call('setup',accept,new EventEmitter())).code,'SETUP_PLAN_REQUIRED');
  assert.equal((await call('setup',{...accept,cmd:'whoami'})).code,'SETUP_CONFIRM');
  const {root}=installedPaths(environment);
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root,'original'),'untouched');
  const started=await call('setup',accept);
  assert.ok(started.ok);
  assert.equal((await wait(started.id)).code,'SETUP_OCCUPIED');
  assert.equal((await call('setup',accept)).code,'SETUP_PLAN_REQUIRED');
  assert.equal((await call('setup-plan',{environment})).code,'SETUP_OCCUPIED');
  assert.equal(fs.readFileSync(path.join(root,'original'),'utf8'),'untouched');
});

test('real matching CPU checkout and venv can be reused offline and passed on to the next IPC operation',
  {skip:!(fixture && python)},async t=>{
  const options=JSON.parse(fs.readFileSync(fixture,'utf8').replace(/^\uFEFF/,''));
  const {call,choose,wait,services}=studio(t,path.dirname(fixture));
  let network=0;
  services.net.fetch=async()=>{network++;throw Error('unexpected network');};
  const selected={python:await choose('python',python),repo:await choose('repo',options.repo)};
  const plan=await call('setup-plan',selected);
  assert.ok(plan.ok && plan.reusable,JSON.stringify(plan.error || plan.code));
  assert.equal(plan.downloadBytes,0);
  assert.ok(!fs.existsSync(plan.environment));
  const started=await call('setup',{id:plan.id,confirmed:true});
  assert.ok(started.ok,JSON.stringify(started));
  const result=await wait(started.id);
  assert.ok(result.ok && result.summary.ready && result.summary.reused,JSON.stringify(result));
  assert.equal(result.summary.pythonPath,selected.python);
  assert.equal(result.summary.repo,selected.repo);
  assert.equal(services.taskCenter.get(started.id).status,'done');
  assert.equal(network,0);
  assert.ok(!fs.existsSync(plan.environment));
  const next=await call('start',{action:'probe',python:result.summary.pythonPath,repo:result.summary.repo});
  assert.ok((await wait(next.id)).summary.ready);
});

test('the bundled interpreter creates an isolated venv and installs a generated tiny local wheel offline',
  {skip:!(fixture && appPython)},async t=>{
  const {dir}=studio(t,path.dirname(fixture));
  const target=dir('训练 CPU'),scratch=dir('work');
  const signal=new AbortController().signal;
  const base=path.resolve(appPython);
  const child=await createVenv(base,target,scratch,signal);
  // The reduced desktop runtime ships pip but not ensurepip's backup wheels.
  // Use the actual installer against a known payload, never an external index.
  const wheels=dir('测试轮'),archive=new AdmZip();
  const prefix='fu_wheel_probe-1.0.dist-info/';
  const entries=[
    ['fu_wheel_probe.py','CHECK = 783\n'],
    [prefix+'METADATA','Metadata-Version: 2.1\nName: fu-wheel-probe\nVersion: 1.0\n\n'],
    [prefix+'WHEEL','Wheel-Version: 1.0\nGenerator: Fu-QA\nRoot-Is-Purelib: true\nTag: py3-none-any\n'],
  ];
  const records=[];
  for(const [file,content] of entries) {
    archive.addFile(file,Buffer.from(content));
    records.push([file,'sha256='+createHash('sha256').update(content).digest('base64url'),Buffer.byteLength(content)].join(','));
  }
  archive.addFile(prefix+'RECORD',Buffer.from([...records,prefix+'RECORD,,',''].join('\n')));
  const bytes=archive.toBuffer();
  fs.writeFileSync(path.join(wheels,'fu_wheel_probe-1.0-py3-none-any.whl'),bytes);
  const hash=createHash('sha256').update(bytes).digest('hex');
  const requirements=path.join(scratch,'local.lock');
  fs.writeFileSync(requirements,'fu-wheel-probe==1.0 --hash=sha256:'+hash+'\n');
  await installLocal(base,child,scratch,{dir:wheels,requirements},signal,()=>{});
  assert.equal(fs.readFileSync(path.join(target,'venv','Lib','site-packages','fu_wheel_probe.py'),'utf8'),entries[0][1]);
});

test('cancel while receiving the approved source archive only removes setup-owned paths',
  {skip:!(fixture && appPython)},async t=>{
  const {call,choose,wait,dir,services}=studio(t,path.dirname(fixture));
  const environment=await choose('environment',dir('user'));
  fs.writeFileSync(path.join(environment,'keep-me'),'unchanged');
  const plan=await call('setup-plan',{environment});
  assert.ok(plan.ok && !plan.reusable,JSON.stringify(plan.code || plan.error));
  let attempt=0;
  services.net.fetch=async(url,{signal})=>{
    attempt++;
    assert.match(url,/^https:\/\/codeload\.github\.com\/openvpi\/DiffSinger\/zip\/[0-9a-f]{40}$/);
    const active=services.taskCenter.list().find(x=>x.status==='running');
    services.taskCenter.cancel(active.id);
    signal.throwIfAborted();
  };
  const job=await call('setup',{id:plan.id,confirmed:true});
  const result=await wait(job.id);
  assert.ok(result.cancelled,JSON.stringify(result));
  assert.equal(attempt,1);
  assert.deepEqual(fs.readdirSync(environment),['keep-me']);
});

test('holdout filter returns only reserved files without exposing source labels',async t=>{
  const {workspace,dir}=studio(t);
  const report=path.join(dir('project/reports'),'20261230-122400-abcd123456.json');
  assert.equal(path.dirname(report),path.join(workspace,'reports'));
  fs.writeFileSync(report,JSON.stringify({action:'inspect',items:[
    {name:'a',status:'accepted',split:'valid'},
    {name:'b',status:'reserved',reason:'held_out_recording',origin:'private',signalId:'secret'},
  ]}));
  const task={action:'inspect',report:await allowReport(workspace,report)};
  const page=await reviewPage(task,{filter:'reserved'});
  assert.equal(page.total,1);
  assert.deepEqual(page.items[0].reasons,['held_out_recording']);
  assert.doesNotMatch(JSON.stringify(page),/private|secret/);
});

test('review capability is bounded, private and bound to the original file',async t=>{
  const {workspace,dir}=studio(t);
  const report=path.join(dir('project/reports'),'20261229-100000-1234abcd56.json');
  const items=Array.from({length:120},(_,i)=>({name:'sample-'+i,source:'音源'+i+'.wav',
    reason:i%2?'clipping':'',status:i%2?'rejected':'accepted',origin:'sensitive',labels:{lyrics:'private'}}));
  fs.writeFileSync(report,JSON.stringify({action:'inspect',items}));
  const task={action:'inspect',report:await allowReport(workspace,report)};
  const page=await reviewPage(task,{});
  assert.equal(page.items.length,50);
  assert.equal(page.total,120);
  assert.ok(!JSON.stringify(page).includes('sensitive')&&!JSON.stringify(page).includes('private'));
  const rejected=await reviewPage(task,{filter:'rejected',offset:50});
  assert.equal(rejected.total,60);
  assert.equal(rejected.items.length,10);
  assert.equal(rejected.items[0].name,'sample-101');
  assert.deepEqual(rejected.items[0].reasons,['clipping']);
  for(const params of [{filter:'foo'},{offset:-1},{offset:1e12},{offset:0.5}])
    await assert.rejects(reviewPage(task,params),{code:'BAD_REVIEW'});
  await assert.rejects(allowReport(dir('other'),report),{code:'UNSAFE_REPORT'});
  fs.writeFileSync(report,'{}');
  await assert.rejects(reviewPage(task,{}),{code:'REPORT_CHANGED'});
});

test('workspace redirection and stale files fail before any launch',async t=>{
  const {workspace,dir,choose,call,banks}=studio(t);
  const folder=dir('source'),model=path.join(folder,'sofa.onnx');
  fs.writeFileSync(model,'invalid test bytes');
  await choose('sofaModel',model);
  fs.appendFileSync(model,'!');
  assert.equal((await call('start',{action:'probe',autoAlign:true,sofaModel:model})).code,'PATH_CHANGED');
  await choose('workspace',workspace);
  const executable=path.join(dir('runtime'),process.platform==='win32'?'python.exe':'python');
  fs.writeFileSync(executable,'never executed');
  const interpreter=await choose('python',executable);
  fs.symlinkSync(banks,path.join(workspace,'reports'),process.platform==='win32'?'junction':'dir');
  assert.equal((await call('start',{action:'probe',workspace,python:interpreter})).code,'UNSAFE_PATH');
  assert.deepEqual(fs.readdirSync(banks),[]);
});

test('shutdown releases a waiting GPU slot with no child or scratch files',async t=>{
  const app=new EventEmitter();
  let quits=0,prevented=false;
  app.quit=()=>{quits++;};
  const {workspace,dir,choose,call,wait,services,events}=studio(t,os.tmpdir(),{app});
  const center=services.taskCenter;
  const slot=center.requestInference('cover');
  await slot.ready;
  const executable=path.join(dir('runtime'),process.platform==='win32'?'python.exe':'python');
  fs.writeFileSync(executable,'never executed');
  const request={action:'train',language:'en',origin:'unit test',authorized:true,device:'cuda',
    source:await choose('source',dir('source')),workspace:await choose('workspace',workspace),
    python:await choose('python',executable)};
  const started=await call('start',request);
  assert.ok(started.ok,JSON.stringify(started));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(events.at(-1).stage,'queued');
  assert.equal(center.get(started.id).progress,0);
  app.emit('before-quit',{preventDefault:()=>{prevented=true;}});
  const result=await wait(started.id);
  assert.equal(result.cancelled,true);
  assert.ok(prevented && quits===1);
  assert.equal(center.get(started.id).status,'canceled');
  assert.equal((await call('start',request)).code,'STUDIO_CLOSING');
  slot.release();
  const next=center.requestInference('cover');
  assert.equal(next.queued,false);
  next.release();
});

test('publication refuses replacement and rolls back a failed final check',async t=>{
  const {banks,dir}=studio(t),target=path.join(banks,'演唱者');
  const stage=dir('banks/.studio-QA0001');
  fs.writeFileSync(path.join(stage,'marker'),'original');
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target,'untouched'),'existing');
  await assert.rejects(publish(stage,target,()=>{}),{code:'BANK_EXISTS'});
  assert.equal(fs.readFileSync(path.join(target,'untouched'),'utf8'),'existing');
  const destination=path.join(banks,'新建');
  await assert.rejects(publish(stage,destination,async bank=>{
    assert.equal(bank,destination);
    throw new Error('verification failed');
  }),/verification failed/);
  assert.equal(fs.existsSync(destination),false);
  assert.equal(fs.readFileSync(path.join(stage,'marker'),'utf8'),'original');
  await publish(stage,destination,async bank=>assert.equal(fs.readFileSync(path.join(bank,'marker'),'utf8'),'original'));
  assert.equal(fs.existsSync(stage),false);
  assert.equal(fs.existsSync(path.join(target,'untouched')),true);
});

// Intentionally invalid byte strings. These tests exercise rejection before
// inference and must never accept a dummy model into the installed library.
test('installer rejects stale, incomplete and redirected manifests and cleans up its own stage',async t=>{
  const {dir,workspace,banks,services}=studio(t),src=dir('fixture');
  dir('fixture/dsdur');
  const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
  const marker=hash('invalid-test-model');
  const config={request:{action:'validate',bank:src,language:'en',workspace}};
  const result={ok:true,output:src,summary:{verified:true}};
  const files={
    'dsconfig.yaml':'acoustic: a.onnx\nphonemes: p.json\nvocoder: test\n',
    'dsdur/dsconfig.yaml':'dur: d.onnx\nlinguistic: l.onnx\nphonemes: p.json\n',
    'dictionary-en.txt':'a\ta\n','p.json':'{}','dsdur/p.json':'{}',
    'a.onnx':'not-onnx','dsdur/d.onnx':'not-onnx','dsdur/l.onnx':'not-onnx',
  };
  for(const [part,bytes] of Object.entries(files)) fs.writeFileSync(path.join(src,part),bytes);
  const base={schema:1,kind:'acoustic',language:'en',diagnostic:false,origin:'invalid test fixture',
    sourceVersion:marker,dataset:marker,models:{acoustic:{sha256:marker,fingerprint:marker}},
    vocoder:{sha256:marker},files:Object.fromEntries(Object.entries(files).map(([part,bytes])=>[part,hash(bytes)]))};
  const write=data=>fs.writeFileSync(path.join(src,'studio-manifest.json'),JSON.stringify(data));
  const review=async()=>({receipt:await reviewStudioBank(config,result),config});
  const install=(prior,name='Test',control=new AbortController())=>installStudioBank(services,prior,name,{control},()=>{});
  write({...base,diagnostic:true});
  await assert.rejects(review(),{code:'DIAGNOSTIC_ONLY'});
  write(base);
  await assert.rejects(reviewStudioBank(config,{...result,summary:{verified:false}}),{code:'UNVERIFIED'});
  const prior=await review();
  for(const name of ['CON','../bank','E:tmp','hidden.','.hidden','C\\a']) await assert.rejects(install(prior,name),{code:'BAD_BANK_NAME'});
  write({...base,files:{...base.files,'../bad.onnx':marker}});
  await assert.rejects(install(prior),{code:'BANK_CHANGED'});
  await assert.rejects(install(await review()),{code:'UNSAFE_BANK_PATH'});
  write({...base,files:{...base.files,'bad.exe':marker}});
  await assert.rejects(install(await review()),{code:'BAD_MANIFEST'});
  write(base);
  const canceled=new AbortController();
  canceled.abort();
  await assert.rejects(install(prior,'Test',canceled),{name:'AbortError'});
  await assert.rejects(install(prior),{code:'VOCODER_NOT_INSTALLED'});
  fs.writeFileSync(path.join(src,'a.onnx'),'changed');
  await assert.rejects(install(prior),{code:'HASH_MISMATCH'});
  assert.deepEqual(fs.readdirSync(banks),[]);
  assert.equal(fs.readFileSync(path.join(src,'a.onnx'),'utf8'),'changed');
});

test('bundled app runtime verifies a selected diagnostic without publishing', {skip:!(fixture && appPython && diagnostic)},async t=>{
  const options=JSON.parse(fs.readFileSync(fixture,'utf8').replace(/^\uFEFF/,''));
  const {services,workspace,temp,banks}=studio(t,path.dirname(fixture));
  const request={action:'validate',bank:diagnostic,language:options.language,vocoder:options.vocoder,device:'cpu',workspace};
  const result=await runStudio(services,{python:appPython,runtimeEnv:{...process.env,PYTHONPATH:''},request},
    new AbortController().signal,()=>{});
  assert.ok(result.ok,JSON.stringify(result));
  assert.ok(result.summary.verified && result.summary.samples>0 && result.summary.peak>0,JSON.stringify(result.summary));
  t.diagnostic([result.summary.samples,result.summary.peak,result.summary.inferenceMs].join(' / '));
  await assert.rejects(reviewStudioBank({request},result));
  assert.deepEqual(fs.readdirSync(temp),[]);
  assert.deepEqual(fs.readdirSync(banks),[]);
});

// Opt in with a separately authorized production candidate, its runtime
// (edition-2) dependency root, an absolute scratch directory and interpreter.
// Never relabel diagnostic weights or write into the actual singer library.
test('verified production candidate installs only into an isolated library', {
  skip:!(candidate && runtimeRoot && appPython && sandbox),
},async t=>{
  for(const p of [candidate,runtimeRoot,appPython,sandbox])assert.ok(path.isAbsolute(p));
  const manifest=JSON.parse(fs.readFileSync(path.join(candidate,'studio-manifest.json'),'utf8'));
  assert.equal(manifest.diagnostic,false);
  assert.equal(manifest.kind,'acoustic');
  assert.ok(manifest.origin?.trim());
  const model=resolveVocoder(runtimeRoot,candidate) || path.join(candidate,'dsvocoder');
  const folder=fs.statSync(model).isFile()?path.dirname(model):model;
  const {call,choose,wait,services,banks,workspace}=studio(t,sandbox,{
    runtime:()=>({python:appPython,runtimeEnv:{...process.env,PYTHONPATH:''}}),
  });
  services.Paths.diffsingerRoot=()=>runtimeRoot;
  const request={action:'validate',device:'cpu',language:manifest.language,
    python:await choose('python',appPython),bank:await choose('bank',candidate),
    vocoder:await choose('vocoder',folder),workspace:await choose('workspace',workspace)};
  const checked=await call('start',request);
  assert.ok(checked.ok,JSON.stringify(checked));
  const result=await wait(checked.id);
  assert.ok(result.summary?.installable,JSON.stringify(result));
  const options={id:checked.id,name:'本机安装验证'};
  const job=await call('install',options);
  assert.ok(job.ok,JSON.stringify(job));
  const installed=await wait(job.id);
  assert.ok(installed.ok && installed.summary.installed && installed.summary.samples>0,JSON.stringify(installed));
  assert.equal(installed.output,path.join(banks,options.name));
  assert.deepEqual(bankDirectories(banks),[installed.output]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(installed.output,'studio-manifest.json'),'utf8')),manifest);
  const again=await call('install',options);
  assert.equal((await wait(again.id)).code,'BANK_EXISTS');
  assert.deepEqual(fs.readdirSync(banks),[options.name]);
});

test('real studio IPC cancels an active Python operation from TaskCenter', {skip:!(fixture && python)},async t=>{
  const options=JSON.parse(fs.readFileSync(fixture,'utf8').replace(/^\uFEFF/,''));
  assert.ok(options.smoke && options.authorized && options.device==='cpu');
  const {call,choose,wait,services,owner,workspace}=studio(t,path.dirname(fixture));
  const send=owner.send;
  let canceled=false;
  owner.send=(key,event)=>{
    send(key,event);
    if(event.stage==='inspect' && event.status==='running' && !canceled) {
      canceled=services.taskCenter.cancel(event.id).ok;
    }
  };
  const started=await call('start',{action:'prepare',language:options.language,smoke:true,
    workspace:await choose('workspace',workspace),python:await choose('python',python),
    repo:await choose('repo',options.repo),source:await choose('source',options.source),
    authorized:true,origin:options.origin,material:'singing',device:'cpu'});
  assert.ok(started.ok,JSON.stringify(started));
  const result=await wait(started.id);
  assert.equal(canceled,true);
  assert.equal(result.cancelled,true);
  assert.equal(services.taskCenter.get(started.id).status,'canceled');
  assert.ok(result.report && fs.existsSync(result.report));
  assert.equal(JSON.parse(fs.readFileSync(result.report,'utf8')).code,'CANCELLED');
});

test('real studio IPC on an authorized diagnostic data set', {skip:!(fixture && python),timeout:420000},async t=>{
  const options=JSON.parse(fs.readFileSync(fixture,'utf8').replace(/^\uFEFF/,''));
  assert.equal(options.smoke,true);
  assert.equal(options.authorized,true);
  assert.ok(options.origin);
  assert.equal(options.device,'cpu');
  assert.ok(options.steps<=2);
  const {call,choose,wait,events,workspace,banks,services}=studio(t,path.dirname(fixture));
  const chosen={};
  for(const [key,file] of Object.entries({python,workspace,source:options.source,repo:options.repo,vocoder:options.vocoder})) {
    chosen[key]=await choose(key,file);
  }
  const input={...options,...chosen};
  const defaults=await call('defaults');
  assert.equal(defaults.python,chosen.python);
  const clash=await choose('workspace',chosen.source);
  assert.equal((await call('start',{...input,workspace:clash})).code,'OVERLAP');
  const cancel=await call('start',input);
  assert.ok(cancel.ok,JSON.stringify(cancel));
  assert.equal((await call('start',input)).code,'STUDIO_BUSY');
  assert.equal((await call('result',cancel.id,new EventEmitter())).code,'JOB_MISSING');
  assert.equal((await call('cancel',cancel.id)).ok,true);
  assert.equal((await wait(cancel.id)).cancelled,true);
  for(const action of ['probe','inspect','prepare','train']) {
    const started=await call('start',{...input,action});
    assert.ok(started.ok,JSON.stringify(started));
    const center=services.taskCenter;
    assert.equal(center.get(started.id).kind,'dsStudio');
    assert.equal(center.get(started.id).status,'running');
    const result=await wait(started.id);
    assert.ok(result.ok,JSON.stringify(result));
    const record=center.get(started.id);
    assert.equal(record.status,'done');
    assert.equal(record.progress,1);
    for(const secret of [options.origin,workspace,chosen.source,'.wav'])assert.equal(JSON.stringify(record).includes(secret),false);
    const summary=result.summary;
    assert.ok(result.report?.startsWith(workspace));
    if(action==='probe') assert.ok(summary.ready,JSON.stringify(summary.missing));
    else {
      assert.ok(summary.accepted>0 && summary.trainCount>0 && summary.validationCount>0);
      const list=await call('review',{id:started.id,filter:'accepted'});
      assert.ok(list.ok,JSON.stringify(list));
      assert.equal(list.total,summary.accepted);
      assert.equal(list.items[0].status,'accepted');
      assert.equal(Object.hasOwn(list.items[0],'origin'),false);
      assert.equal((await call('review',{id:started.id},new EventEmitter())).code,'JOB_MISSING');
      assert.equal((await call('review',{id:started.id,report:result.report})).code,'BAD_REVIEW');
    }
    t.diagnostic([action,summary.python,summary.accepted,summary.trainCount,summary.validationCount,summary.steps,
      summary.inferenceMs,summary.samples].join(' / '));
    if(action==='train') {
      assert.ok(summary.verified);
      assert.equal(summary.installable,false);
      assert.equal((await call('install',{id:started.id,name:'diagnostic'})).code,'NOT_INSTALLABLE');
      assert.deepEqual(fs.readdirSync(banks),[]);
      assert.ok(events.some(x=>x.id===started.id && x.status==='running' && x.stage==='validate'));
      const bank=await choose('bank',result.output);
      const validating=await call('start',{...input,smoke:false,action:'validate',bank});
      assert.ok(validating.ok,JSON.stringify(validating));
      const validation=await wait(validating.id);
      assert.ok(validation.summary.verified);
      assert.equal(validation.summary.installable,false);
    }
  }
});
