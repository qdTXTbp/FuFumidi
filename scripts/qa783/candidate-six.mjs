// Text-only smoke test for a private candidate.cjs --dir output. Never run on
// an installed app. Uses real drag, click and key input. No renderer APIs,
// screenshots, audio capture, tray registration or forced process shutdown.
// node scripts/qa783/candidate-six.mjs E:/path/to/js-candidate --check
// Replace --check with --mouse only during the dedicated GUI test window.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import asar from '@electron/asar';
import gate from './candidate-gate.cjs';
import pack from './candidate.cjs';
import {stageMusic} from './stage-music.mjs';

if(process.argv.length!==4 || !['--check','--mouse'].includes(process.argv[3]))throw Error('Use QA_FOLDER --check or QA_FOLDER --mouse');
const candidate=fs.realpathSync.native(process.argv[2]);
const proof=JSON.parse(fs.readFileSync(path.join(candidate,'proof.json')));
assert.equal(proof.profile,'windows-x64-js-only');
assert.equal(proof.rhythm.lanes,6);
const folder=path.join(candidate,'output','win-unpacked');
assert.equal(fs.realpathSync.native(folder),folder);
const config=JSON.parse(fs.readFileSync(path.join(candidate,'runtime-only.json')));
assert.equal(config.electronDist,'node_modules/electron/dist');
assert.equal(config.directories.output,path.join(candidate,'output'));
assert.deepEqual(pack.verifyShell(folder,config),proof.shell);
const archive=path.join(folder,'resources','app.asar');
assert.equal(gate.hash(fs.readFileSync(archive)),proof.asarSha256);
const main=asar.extractFile(archive,'main.js').toString('utf8');
assert.match(main,/if\s*\(!E2E_MODE\)\s*setupTray\(/);
assert.match(main,/show:\s*noSplash && !hiddenTest/);
assert.match(main,/setSkipTaskbar\(true\)/);
assert.match(main,/setAudioMuted\(true\)/);
assert.match(asar.extractFile(archive,path.join('main','windows-brand.js')).toString('utf8'),/process\.env\.FUFUMIDI_E2E \|\|/);
asar.uncache(archive);

const fixture=Buffer.from(stageMusic());
assert.equal(fixture.subarray(0,4).toString(),'MThd');
if(process.argv[3]==='--check') {
  console.log('Candidate preflight passed, no process started',fixture.length);
  process.exit(0);
}
const run=fs.mkdtempSync(path.join(candidate,'six-smoke-'));
const fresh=name=>{const location=path.join(run,name);fs.mkdirSync(location);return location;};
const profile=fresh('profile'),data=fresh('data'),temp=fresh('temp'),home=fresh('home');
const source=path.join(run,'arcade.mid');
fs.writeFileSync(source,fixture,{flag:'wx'});
const env={...process.env};
for(const name of Object.keys(env))if(/^(FUFUMIDI_|ELECTRON_|NODE_OPTIONS|NODE_PATH|PYTHON|VIRTUAL_ENV|CONDA_)/i.test(name))delete env[name];
Object.assign(env,{FUFUMIDI_E2E:'1',FUFUMIDI_E2E_HIDDEN:'1',FUFUMIDI_NO_HOTPATCH:'1',
  FUFUMIDI_E2E_DATA_ROOT:data,APPDATA:fresh('roaming'),LOCALAPPDATA:fresh('local'),
  HOME:home,USERPROFILE:home,TEMP:temp,TMP:temp});
console.log('New isolated run',path.basename(run));
const listener=net.createServer();
listener.listen(0,'127.0.0.1');
await once(listener,'listening');
const port=listener.address().port;
await new Promise(resolve=>listener.close(resolve));
const child=spawn(path.join(folder,'FuFumidi.exe'),[
  '--remote-debugging-port='+port,'--user-data-dir='+profile,'--mute-audio','--disable-background-networking',
  '--disable-renderer-backgrounding','--disable-background-timer-throttling','--disable-backgrounding-occluded-windows',
  '--force-device-scale-factor=1','--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE localhost,EXCLUDE 127.0.0.1'
],{cwd:folder,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
const exited=once(child,'exit');
let ws,id=0;
const failures=[],pending=new Map();
const output=fs.createWriteStream(path.join(run,'runtime.log'),{flags:'wx'});
for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{
  output.write(chunk);
});
async function until(read,label,limit=12000) {
  const deadline=Date.now()+limit;
  while(Date.now()<deadline && child.exitCode==null) {
    const result=await read();
    if(result)return result;
    await sleep(120);
  }
  throw Error('Timeout: '+label);
}
async function connect(){
  const target=await until(async()=>{
    const response=await fetch('http://127.0.0.1:'+port+'/json/list').catch(()=>null);
    if(!response?.ok)return;
    return (await response.json()).find(t=>t.type==='page' && /^file:/.test(t.url) &&
      path.normalize(fileURLToPath(t.url)).toLowerCase()===path.join(archive,'renderer','dist','index.html').toLowerCase());
  },'isolated renderer',30000);
  ws=new WebSocket(target.webSocketDebuggerUrl);
  await once(ws,'open');
  ws.onmessage=event=>{
    const message=JSON.parse(event.data);
    if(message.method==='Runtime.exceptionThrown')failures.push(message.params.exceptionDetails.text);
    const call=pending.get(message.id);
    if(!call)return;
    pending.delete(message.id);
    clearTimeout(call.timer);
    if(message.error)call.reject(Error(message.error.message));else call.resolve(message.result);
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await send('Emulation.setFocusEmulationEnabled',{enabled:true});
}
function send(method,params={}) {
  return new Promise((resolve,reject)=>{
    const n=++id;
    const timer=setTimeout(()=>{pending.delete(n);reject(Error('No answer: '+method));},6000);
    pending.set(n,{resolve,reject,timer});
    ws.send(JSON.stringify({method,id:n,params}));
  });
}
async function read(expression) {
  const r=await send('Runtime.evaluate',{expression,returnByValue:true});
  if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
  return r.result.value;
}
async function point(selector,label='') {
  const query=JSON.stringify(selector),wanted=JSON.stringify(label);
  return until(()=>read('Array.from(document.querySelectorAll('+query+')).filter(el=>!el.disabled&&el.getBoundingClientRect().width>0 && (!'+wanted+' || el.innerText.trim()==='+wanted+' || el.title==='+wanted+')).map(el=>{const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})[0]'),selector);
}
async function click(selector,text) {
  const xy=await until(async()=>{
    const p=await point(selector,text);
    await send('Input.dispatchMouseEvent',{...p,type:'mouseMoved',button:'none',buttons:0});
    await sleep(180);
    const target=await read('document.elementFromPoint('+p.x+','+p.y+')?.closest('+JSON.stringify(selector)+')?.outerHTML.slice(0,152)');
    if(target)return p;
    console.log('Moving target',selector,p,await read('document.elementFromPoint('+p.x+','+p.y+')?.closest("button")?.title'));
  },'stable '+selector,3500);
  console.log('Click',selector,text||'');
  await send('Input.dispatchMouseEvent',{...xy,type:'mousePressed',button:'left',buttons:1,clickCount:1});
  if(selector.includes('.lv-sleeve'))console.log('Pressed',await read('document.activeElement?.title'),await read('document.elementFromPoint('+xy.x+','+xy.y+')?.closest("button")?.title'));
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
  console.log('Shelf',await read('Array.from(document.querySelectorAll(".lv-sleeve"),b=>[b.dataset.group,b.title]).slice(0,4)'));
  await click(sleeve);
  console.log('Chosen group',await read('document.querySelector(".lv-path strong")?.title'));
  await sleep(1470);
  console.log('Now',await read('document.querySelector(".lv-now")?.innerText'));
  await until(()=>read('document.querySelector(".lv-now")?.innerText.toLowerCase().includes("arcade")'),'selected arcade',4200);
  assert.equal(await read('document.querySelectorAll("[data-lanes]").length'),0);
  await click('select[data-production]');
  await key('Home',36);
  await key('ArrowDown',40);
  await key('ArrowDown',40);
  await key('Enter',13);
  await sleep(300);
  assert.equal(await read('document.querySelector("select[data-production]").value'),'theatre');
  await click('.lv-band-choice button[data-level="8"]');
  await sleep(740);
  await click('.lv-demo');
  await until(()=>read('!!document.querySelector(".rs-hold")'),'demo started',20000);
  const observations=[];
  for(const delay of [550,3500,2800]) {
    await sleep(delay);
    const row=await read('({keys:Array.from(document.querySelectorAll(".rs-pads.six .rs-pad kbd"),k=>k.innerText.trim()),time:document.querySelector(".rs-time")?.innerText,production:document.querySelector(".rh-stage")?.dataset.show,surfaces:Array.from(document.querySelectorAll(".rh-stage canvas"),c=>[c.width,c.height])})');
    assert.deepEqual(row.keys,['A','S','D','J','K','L']);
    assert.equal(row.production,'theatre');
    assert.ok(row.surfaces.length&&row.surfaces.every(([w,h])=>w>0&&h>0&&Math.max(w,h)<=1920&&Math.min(w,h)<=1080));
    observations.push(row);
  }
  assert.ok(observations[0].time && observations[0].time!==observations.at(-1).time);
  await click('.rs-hold');
  assert.ok(fs.readFileSync(source).equals(fixture));
  assert.deepEqual(failures,[]);
  return {version:proof.version,entry:proof.rhythm.entry,fixture:'arcade.mid',trayGuard:true,observations};
}
let result;
try {
  await connect();
  result=await exercise();
} catch(e) {
  console.error('Runtime exceptions',failures);
  if(ws?.readyState===1)console.error(await read('document.body.innerText.slice(-420)').catch(()=>null));
  throw e;
} finally {
  if(ws?.readyState===1)await send('Page.close').catch(()=>{});
  ws?.close();
  const status=await exited;
  output.end();
  console.log('Normal process exit',status);
  assert.deepEqual(status,[0,null]);
}
result.exitCode=0;
fs.writeFileSync(path.join(run,'result.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(result));
