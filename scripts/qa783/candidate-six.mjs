// Text-only input exercise on a disposable, verified 7.8.3 package.
// node scripts/qa783/candidate-six.mjs JS_RUN --check
// node scripts/qa783/candidate-six.mjs FULL_RUN --check --js JS_RUN
// Replace --check with --no-capture during the UI test window. --mouse is
// retained for old JS-only calls. No installed application or source launcher.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import asar from '@electron/asar';
import gate from './candidate-gate.cjs';
import pack from './candidate.cjs';
import local from './candidate-local.cjs';
import {stageMusic} from './stage-music.mjs';

const [target,mode,option,seed,...extra]=process.argv.slice(2);
if(!target||!['--check','--mouse','--no-capture'].includes(mode)||extra.length||
   (option!==undefined&&(option!=='--js'||!seed||mode==='--mouse')))
  throw Error('Use JS_RUN --check|--mouse|--no-capture or FULL_RUN --check|--no-capture --js JS_RUN');
if(process.versions.electron)throw Error('Run this script with Node');
const full=!!seed;
const {js}=full?local.locations(seed,target,false):{js:fs.realpathSync.native(target)};
const candidate=fs.realpathSync.native(target);
const relative=path.relative(gate.root,candidate);
assert.ok(path.isAbsolute(relative)||relative.startsWith('..'+path.sep),'Use a QA directory outside the worktree');
assert.ok(!candidate.split(path.sep).some(s=>/^FuFumidiData$/i.test(s)),'Do not access user data');
for(let dir=candidate;;dir=path.dirname(dir)){
  if(fs.existsSync(path.join(dir,'FuFumidi.exe')))throw Error('Do not use an installation directory');
  if(path.dirname(dir)===dir)break;
}
const proof=JSON.parse(fs.readFileSync(path.join(candidate,'proof.json'),'utf8'));
assert.equal(proof.profile,full?'windows-x64-local-runtime':'windows-x64-js-only');
assert.equal(proof.signed,false);
assert.equal(proof.version,'7.8.3');
assert.equal(proof.packagedPython,full);
assert.equal(proof.rhythm.lanes,6);
const folder=path.join(candidate,'output','win-unpacked');
assert.equal(fs.realpathSync.native(folder),folder);
const archive=path.join(folder,'resources','app.asar');
const executable=path.join(folder,'FuFumidi.exe');
for(const f of [archive,executable]){
  assert.equal(fs.realpathSync.native(f),f);
  assert.ok(fs.lstatSync(f).isFile());
}
// Recheck the current source, shell, archive and, for a full run, every
// runtime file against the pinned previous Python archive and fresh JS seed.
// The full verifier applies verifyShell to the JS seed before comparing
// every seed byte with the full tree. Never broaden the JS resource list.
const baseEnv={};
for(const name of Object.keys(process.env)){
  if(/^(?:PATH|PATHEXT|SystemRoot|SystemDrive|windir|COMSPEC|OS|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|ProgramFiles(?:\(x86\))?|ProgramData)$/i.test(name))
    baseEnv[name]=process.env[name];
}
const verifier=fileURLToPath(new URL(full?'./candidate-local.cjs':'./candidate.cjs',import.meta.url));
const verifyArgs=full?['--verify',js,candidate]:['--verify',js];
execFileSync(process.execPath,[verifier,...verifyArgs],{cwd:gate.root,windowsHide:true,stdio:'inherit',
  env:{...baseEnv,USERPROFILE:process.env.USERPROFILE,HOME:process.env.HOME,TEMP:process.env.TEMP,TMP:process.env.TMP}});
if(!full){
  const config=JSON.parse(fs.readFileSync(path.join(candidate,'runtime-only.json'),'utf8'));
  assert.equal(config.electronDist,'node_modules/electron/dist');
  assert.equal(config.directories.output,path.join(candidate,'output'));
  assert.deepEqual(pack.verifyShell(folder,config),proof.shell);
}
assert.equal(gate.hash(fs.readFileSync(archive)),proof.asarSha256);
const entry=name=>asar.extractFile(archive,path.normalize(name)).toString('utf8');
try{
  const main=entry('main.js'),windowSource=entry('main/window.js');
  assert.match(main,/const E2E_MODE = !!process\.env\.FUFUMIDI_E2E;/);
  assert.match(main,/gotLock = E2E_MODE \? true : app\.requestSingleInstanceLock\(\)/);
  assert.match(main,/if\s*\(!E2E_MODE\)\s*setupTray\(/);
  assert.match(main,/const noSplash = process\.env\.FUFUMIDI_E2E === '1'/);
  assert.match(main,/const splash = noSplash \? null : Splash\.create\(/);
  assert.match(main,/hiddenTest = noSplash && process\.env\.FUFUMIDI_E2E_HIDDEN === '1'/);
  assert.match(main,/show:\s*noSplash && !hiddenTest/);
  assert.match(main,/if \(hiddenTest\) \{\s*mainWin\.setSkipTaskbar\(true\);\s*mainWin\.webContents\.setAudioMuted\(true\);/);
  assert.match(main,/app\.on\('window-all-closed',.*app\.quit\(\)/);
  assert.match(windowSource,/show:\s*false/);
  assert.match(windowSource,/if \(show\) win\.show\(\)/);
  assert.match(entry('main/windows-brand.js'),/process\.env\.FUFUMIDI_E2E \|\|/);
  assert.match(entry('main/paths.js'),/process\.env\.FUFUMIDI_E2E_DATA_ROOT/);
}finally{asar.uncache(archive);}

const fixture=Buffer.from(stageMusic());
assert.equal(fixture.subarray(0,4).toString(),'MThd');
if(mode==='--check'){
  console.log('Candidate preflight passed. Electron was not started.',proof.profile,fixture.length);
  process.exit(0);
}
assert.equal(process.platform,'win32');
assert.equal(typeof WebSocket,'function','Use Node with built-in WebSocket');
const run=fs.mkdtempSync(path.join(candidate,'six-smoke-'));
const fresh=name=>{const location=path.join(run,name);fs.mkdirSync(location);return location;};
const profile=fresh('profile'),data=fresh('data'),temp=fresh('temp'),home=fresh('home');
const source=path.join(run,'arcade.mid');
fs.writeFileSync(source,fixture,{flag:'wx'});
fs.accessSync(data,fs.constants.W_OK);
const env={...baseEnv,FUFUMIDI_E2E:'1',FUFUMIDI_E2E_HIDDEN:'1',FUFUMIDI_NO_HOTPATCH:'1',
  FU_NO_CAPTURE:'1',PYTHONDONTWRITEBYTECODE:'1',FUFUMIDI_INSTALL_ROOT:fresh('install'),
  FUFUMIDI_E2E_DATA_ROOT:data,APPDATA:fresh('roaming'),LOCALAPPDATA:fresh('local'),
  HOME:home,USERPROFILE:home,TEMP:temp,TMP:temp};
console.log('New isolated run',path.basename(run));
const listener=net.createServer();
listener.listen(0,'127.0.0.1');
await once(listener,'listening');
const port=listener.address().port;
await new Promise(resolve=>listener.close(resolve));
const child=spawn(executable,[
  '--remote-debugging-address=127.0.0.1','--remote-debugging-port='+port,'--user-data-dir='+profile,
  '--mute-audio','--disable-background-networking','--disable-renderer-backgrounding',
  '--disable-background-timer-throttling','--disable-backgrounding-occluded-windows',
  '--force-device-scale-factor=1','--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE localhost,EXCLUDE 127.0.0.1'
],{cwd:folder,env,windowsHide:true,stdio:['ignore','ignore','pipe']});
let status,spawnError,endpointText='',announced='';
const exited=new Promise(resolve=>{
  child.once('exit',(code,signal)=>resolve(status=[code,signal]));
  child.once('error',error=>{spawnError=error;resolve(status=[null,'spawn error']);});
});
// The debugger must belong to the single process we started. Keep just the
// endpoint announcement in memory, never persist application output.
child.stderr.on('data',chunk=>{
  if(announced)return;
  endpointText+=chunk.toString();
  announced=endpointText.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[a-f0-9-]+)\s/i)?.[1]||'';
  endpointText=announced?'':endpointText.slice(-1024);
});
let ws,id=0,owned=false,sessionId,targetId;
const failures=[],pending=new Map();
async function until(read,label,limit=12000){
  const deadline=Date.now()+limit;
  while(Date.now()<deadline&&!status){
    const result=await read();
    if(result)return result;
    await sleep(120);
  }
  if(spawnError)throw spawnError;
  throw Error((status?'Candidate exited before ':'Timeout: ')+label);
}
function send(method,params={},session=sessionId){
  if(!owned&&method!=='SystemInfo.getProcessInfo')throw Error('Unverified candidate browser');
  return new Promise((resolve,reject)=>{
    if(ws?.readyState!==1)return reject(Error('Disconnected: '+method));
    const n=++id;
    const timer=setTimeout(()=>{pending.delete(n);reject(Error('No answer: '+method));},6000);
    pending.set(n,{resolve,reject,timer});
    ws.send(JSON.stringify({method,id:n,params,...(session?{sessionId:session}:{})}));
  });
}
const browser=(method,params)=>send(method,params,null);
async function connect(){
  const address=await until(async()=>{
    const response=await fetch('http://127.0.0.1:'+port+'/json/version',
      {redirect:'error',signal:AbortSignal.timeout(1200)}).catch(()=>null);
    if(!response?.ok)return;
    return (await response.json()).webSocketDebuggerUrl;
  },'isolated browser',30000);
  const endpoint=new URL(address);
  assert.equal(endpoint.origin,'ws://127.0.0.1:'+port);
  assert.match(endpoint.pathname,/^\/devtools\/browser\/[a-f0-9-]+$/i);
  ws=new WebSocket(address);
  await once(ws,'open',{signal:AbortSignal.timeout(6000)});
  ws.onclose=()=>{
    for(const {timer,reject} of pending.values()){clearTimeout(timer);reject(Error('Disconnected'));}
    pending.clear();
  };
  ws.onmessage=event=>{
    const message=JSON.parse(event.data);
    if(message.method==='Runtime.exceptionThrown')failures.push(message.params.exceptionDetails.text);
    const call=pending.get(message.id);
    if(!call)return;
    pending.delete(message.id);
    clearTimeout(call.timer);
    if(message.error)call.reject(Error(message.error.message));else call.resolve(message.result);
  };
  // Refuse a different process even if it happens to bind our released port.
  if(announced!==address){
    const {processInfo}=await browser('SystemInfo.getProcessInfo');
    assert.ok(processInfo.some(process=>process.type==='browser'&&process.id===child.pid),
      'Debugger process does not match candidate');
  }
  assert.ok(child.pid&&!status);
  owned=true;
  const expected=path.join(archive,'renderer','dist','index.html').toLowerCase();
  const target=await until(async()=>{
    const {targetInfos}=await browser('Target.getTargets');
    return targetInfos.find(t=>t.type==='page'&&/^file:/.test(t.url)&&
      path.normalize(fileURLToPath(t.url)).toLowerCase()===expected);
  },'isolated renderer',30000);
  targetId=target.targetId;
  ({sessionId}=await browser('Target.attachToTarget',{targetId,flatten:true}));
  assert.ok(sessionId);
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await send('Emulation.setFocusEmulationEnabled',{enabled:true});
}
async function shutdown(){
  const wait=async ms=>{
    if(status)return;
    let timer;
    try{await Promise.race([exited,new Promise(resolve=>{timer=setTimeout(resolve,ms);})]);}
    finally{clearTimeout(timer);}
  };
  // Page.close takes the application's normal window-all-closed/before-quit
  // path. Any fallback is addressed only to the same confirmed child socket.
  try{
    if(owned&&sessionId&&ws.readyState===1&&!status){
      await send('Page.close').catch(()=>{});
      await wait(8000);
    }
    if(owned&&targetId&&ws.readyState===1&&!status){
      await browser('Target.closeTarget',{targetId}).catch(()=>{});
      await wait(5000);
    }
    if(owned&&ws.readyState===1&&!status)await browser('Browser.close').catch(()=>{});
    await wait(8000);
    if(!status)throw Error('No confirmed normal exit from isolated candidate PID '+child.pid);
    if(spawnError)throw spawnError;
    assert.deepEqual(status,[0,null]);
    console.log('Normal process exit',status);
  }finally{
    ws?.close();
    child.stderr.destroy();
    child.unref();
  }
}
async function read(expression) {
  const r=await send('Runtime.evaluate',{expression,returnByValue:true});
  if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
  return r.result.value;
}
function find(selector,label=''){
  const query=JSON.stringify(selector),wanted=JSON.stringify(label);
  return 'Array.from(document.querySelectorAll('+query+')).find(el=>!el.disabled&&el.getBoundingClientRect().width>0&&el.getBoundingClientRect().height>0&&(!'+wanted+'||el.innerText.trim()==='+wanted+'||el.title==='+wanted+'||el.getAttribute("aria-label")==='+wanted+'))';
}
async function point(selector,label=''){
  const wanted=find(selector,label);
  return until(()=>read('(()=>{const el='+wanted+';if(!el)return;el.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()'),selector);
}
async function click(selector,text){
  const xy=await until(async()=>{
    const p=await point(selector,text);
    await send('Input.dispatchMouseEvent',{...p,type:'mouseMoved',button:'none',buttons:0});
    await sleep(180);
    if(await read('('+find(selector,text)+')?.contains(document.elementFromPoint('+p.x+','+p.y+'))'))return p;
  },'stable '+selector,6000);
  console.log('Click',selector,text||'');
  await send('Input.dispatchMouseEvent',{...xy,type:'mousePressed',button:'left',buttons:1,clickCount:1});
  await send('Input.dispatchMouseEvent',{...xy,type:'mouseReleased',button:'left',buttons:0,clickCount:1});
  await sleep(270);
}
async function key(key,code) {
  for(const type of ['rawKeyDown','keyUp'])await send('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:code,nativeVirtualKeyCode:code});
  await sleep(80);
}
async function exercise(){
  await until(()=>read('!!document.querySelector(".rail-item,.lang-welcome-mask,.cl-mask,.guide-mask")'),'startup');
  for(let i=0;i<16;i++){
    const selector=await read('[".cl-mask .btn.primary",".guide-btn.ghost",".lang-welcome-mask .lw-item"].find(q=>{const el=document.querySelector(q);if(!el)return false;const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))})');
    if(selector)await click(selector);
    else if(i>=4)break;
    await sleep(420);
  }
  await key('Escape',27);
  await sleep(440);
  await until(()=>read('!document.querySelector(".lang-welcome-mask,.cl-mask,.guide-mask")'),'all startup prompts closed');
  await click('.rail-item','音乐');
  await sleep(700);
  const xy=await point('.sidebar [data-midi-list="default"]');
  assert.equal(await read('document.elementFromPoint('+xy.x+','+xy.y+')?.closest("[data-midi-list]")?.dataset.midiList'),'default');
  for(const type of ['dragEnter','dragOver','drop'])await send('Input.dispatchDragEvent',
    {...xy,type,data:{items:[],files:[source],dragOperationsMask:1}});
  await until(async()=>{
    if(await read('!!document.querySelector(".ed-modal-mask button")'))await click('.ed-modal-mask button','确定');
    return read('Array.from(document.querySelectorAll(".song-list .si-name b")).some(n=>n.innerText.includes("arcade"))');
  },'arcade.mid drag into default playlist');
  await sleep(700);
  await click('.rail-item','音游');
  await sleep(2450);
  const sleeve='.lv-sleeve[data-playlist="default"]';
  await click(sleeve);
  await sleep(1470);
  await until(()=>read('document.querySelector(".lv-now")?.innerText.toLowerCase().includes("arcade")'),'selected arcade',4200);
  assert.equal(await read('document.querySelectorAll("[data-lanes]").length'),0);
  const visible=selector=>until(()=>read('!!document.querySelector('+JSON.stringify(selector)+')?.getClientRects().length'),selector,20000);
  await click('[data-rhythm-options]');
  await visible('[data-setting=diagnostics]');
  const diagnostics='document.querySelector("[data-setting=diagnostics]").getAttribute("aria-checked")';
  if(await read(diagnostics)!=='true')await click('[data-setting=diagnostics]');
  assert.equal(await read(diagnostics),'true');
  await click('[data-settings-close]');
  await until(()=>read('!document.querySelector("[data-settings-close]")'),'settings closed');
  await click('.lv-band-choice button[data-level="8"]');
  await sleep(820);
  const observations=[],lanes=['A','S','D','J','K','L'];
  const progress='Number(document.querySelector(".rs-line")?.getAttribute("aria-valuenow"))';
  const live='document.querySelectorAll(".rs-pads.six .rs-pad.live").length';
  const press=(k,type)=>send('Input.dispatchKeyEvent',{type,key:k.toLowerCase(),code:'Key'+k,windowsVirtualKeyCode:k.charCodeAt(0)});
  const sample=async production=>{
    const row=await read('({keys:Array.from(document.querySelectorAll(".rs-pads.six .rs-pad kbd"),k=>k.innerText.trim()),time:document.querySelector(".rs-time")?.innerText,progress:'+progress+',production:document.querySelector(".rh-stage")?.dataset.show,surfaces:Array.from(document.querySelectorAll(".rh-stage canvas"),c=>[c.width,c.height])})');
    assert.deepEqual(row.keys,lanes);
    assert.equal(row.production,production);
    assert.ok(row.surfaces.length&&row.surfaces.every(([w,h])=>w>0&&h>0&&Math.max(w,h)<=1920&&Math.min(w,h)<=1080));
    return row;
  };
  for(const production of ['classic','theatre','prism']){
    const menu='select[data-production]';
    await visible(menu);
    const index=await read('Array.from(document.querySelector("select[data-production]").options).findIndex(o=>o.value==='+JSON.stringify(production)+')');
    assert.ok(index>=0);
    // Change a collapsed select with keyboard input. Clicking it could open a
    // native popup on top of the user's desktop even with a hidden window.
    const {root}=await send('DOM.getDocument');
    const {nodeId}=await send('DOM.querySelector',{nodeId:root.nodeId,selector:menu});
    assert.ok(nodeId);
    await send('DOM.focus',{nodeId});
    await key('Home',36);
    for(let n=0;n<index;n++)await key('ArrowDown',40);
    assert.equal(await read('document.querySelector("select[data-production]").value'),production);
    assert.equal(await read('document.querySelectorAll("[data-lanes]").length'),0);
    await click('.lv-cream.play:enabled');
    await click('button.play[title*="开始演奏"]:enabled');
    await visible('[data-rhythm-stage] .rs-hold');
    await until(()=>read('document.querySelector(".rs-diag")?.dataset.frames>0&&'+progress+'>0'),'running '+production,20000);
    const started=await sample(production);
    try{
      for(const k of lanes)await press(k,'keyDown');
      await until(()=>read(live+'===6'),'six simultaneously lit pads',3000);
      await key('Escape',27);await visible('[data-resume]');
    }finally{
      for(const k of lanes)await press(k,'keyUp');
    }
    assert.equal(await read('document.activeElement===document.querySelector("[data-resume]")'),true);
    const paused=await sample(production);
    await sleep(450);
    const held=await sample(production);
    assert.equal(held.progress,paused.progress);
    assert.equal(held.time,paused.time);
    await key('Escape',27);
    await until(()=>read('!document.querySelector("[data-resume]")&&'+live+'===0&&'+progress+'>'+paused.progress),'released and resumed');
    await sleep(1150);
    const resumed=await sample(production);
    assert.ok(started.time&&started.time!==resumed.time);
    await click('.rs-hold');await visible('[data-resume]');
    await click('.rs-panel button','退出演奏');
    await until(()=>read('!document.querySelector("[data-rhythm-stage]")'),'stage closed');
    if(await read('!!document.querySelector(".ld-back")?.getClientRects().length'))await click('.ld-back');
    await visible(menu);
    observations.push({production,started,paused,held,resumed,simultaneous:6});
  }
  await click('.rail-item','音乐');
  await until(()=>read('Array.from(document.querySelectorAll(".song-list .si-name b")).some(n=>n.innerText.includes("arcade"))'),'playlist retained');
  assert.ok(fs.readFileSync(source).equals(fixture));
  assert.deepEqual(failures,[]);
  return {version:proof.version,profile:proof.profile,asarSha256:proof.asarSha256,entry:proof.rhythm.entry,
    fixture:'arcade.mid',trayGuard:true,hiddenGuard:true,capture:false,observations};
}
let result;
try{
  await connect();
  result=await exercise();
}finally{
  await shutdown();
}
assert.deepEqual(failures,[]);
result.exitCode=0;
fs.writeFileSync(path.join(run,'result.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(result));
