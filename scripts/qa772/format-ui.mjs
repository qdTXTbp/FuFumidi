import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {launchApp,ARTIFACTS,sleep} from '../e2e/lib.mjs';
for (const key of ['FUFUMIDI_UPDATE_TOKEN','FUFUMIDI_E2E_EXECUTABLE','FUFUMIDI_E2E_ASAR'])delete process.env[key];
process.env.FUFUMIDI_E2E_HIDDEN='1';
const fixtures=path.resolve(process.argv[2]), python=path.resolve(process.argv[3]);
const out=path.join(ARTIFACTS,'format-772');
fs.mkdirSync(out,{recursive:true});
const app=await launchApp({port:9956,formatFixture:true,env:{FUFUMIDI_PYTHON:python},
  args:['--force-device-scale-factor=1','--mute-audio','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows','--disable-features=CalculateNativeWinOcclusion']});
const elem=s=>'document.querySelector('+JSON.stringify(s)+')';
const waitExp=(exp,ms=25000)=>app.waitFor(exp,{timeout:ms,message:exp});
const wait=s=>waitExp(elem(s));
const click=async s=>{await wait(s);await app.eval(elem(s)+'.click()');await sleep(80);};
const size=async(w,h)=>{
  await app.send('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:false});
  await sleep(380);
};
const snap=async key=>{
  await sleep(400);
  const dims=await app.eval('[...document.querySelectorAll(".fc-root,.fc-area,.fc-grid,.fc-card,.fc-bar,.fc-options,.fc-fields,.fc-bottom")].map(x=>[x.className,x.clientWidth,x.clientHeight,x.scrollWidth,x.scrollHeight])');
  console.log(key,JSON.stringify(dims));
  fs.writeFileSync(path.join(out,key+'.png'),Buffer.from((await app.capturePng()).data,'base64'));
};
async function inject(names) {
  await app.eval('(()=>{let input=document.createElement("input");input.id="qa-input";input.multiple=true;input.type="file";input.hidden=true;document.body.append(input)})()');
  const {root}=await app.send('DOM.getDocument',{depth:0});
  const {nodeId}=await app.send('DOM.querySelector',{nodeId:root.nodeId,selector:'#qa-input'});
  await app.send('DOM.setFileInputFiles',{nodeId,files:names.map(f=>path.join(fixtures,f))});
  const count=await app.eval('(()=>{const node=document.getElementById("qa-input"); const d=new DataTransfer();for(const f of node.files)d.items.add(f);document.querySelector("[data-format-view]").dispatchEvent(new DragEvent("drop",{dataTransfer:d,bubbles:true,cancelable:true}));node.remove();return d.files.length;})()');
  assert.equal(count,names.length);
  await wait('[data-fc-row]');
  await waitExp('!'+elem('[data-fc-choose]')+'.disabled',65000);
}
async function open(){
  await app.eval('location.hash="#/transcode?tab=format"');
  await wait('[data-format-view]');
}
try{
  await app.waitFor('window.__fufumidiE2E');
  await app.completeFirstRun();
  await size(1440,900);
  await open();
  await snap('empty');
  await inject(['示例 视频.mp4','测试声道.wav','透明 印花.png','透明页面 4张.pdf','乐谱 中文排版.docx','完整性 测试.7z','时间.srt']);
  await snap('video');
  console.log('rows',await app.eval('[...document.querySelectorAll(".fc-row")].map(x=>x.textContent).join(" / ")'));
  await click('[data-fc-folder]');
  await click('[data-format=wav]');
  await click('[data-fc-run]');
  await wait('[data-send=transcribe]');
  await snap('finished');
  await click('[data-send=transcribe]');
  await waitExp('location.hash.includes("tab=transcribe") && document.body.textContent.includes("示例 视频.wav")');
  await open();await click('[data-fc-row]:nth-child(4) .fc-entry');
  await wait('.fc-pages');
  await app.eval('(()=>{const e=document.querySelector("[data-fc-pages]");e.value="3,1-2";e.dispatchEvent(new Event("input",{bubbles:true}))})()');
  await click('[data-fc-run]');
  await waitExp('document.querySelectorAll("[data-send=score]").length===3');
  await size(1152,720);await snap('pdf');
  await size(940,620);await snap('small');
  await click('[data-fc-zone=settings]');await snap('small-settings');
  await click('[data-fc-zone=queue]');await snap('small-queue');
  await size(1440,900);
  await click('[data-fc-row]:nth-child(5) .fc-entry');
  await click('[data-fc-run]');
  await wait('[data-send=score]');await snap('office');
  await click('[data-fc-row]:nth-child(1) .fc-entry');
  await click('[data-send=rhythm]');
  await waitExp('location.hash.includes("rhythm") && document.querySelector(".rt-grid")');
  await sleep(600);
  console.log('scene',await app.eval('document.querySelector(".rt-grid")?.innerText?.slice(-240)'));
  assert(await app.eval('[...document.querySelectorAll(".rt-scene select")].some(x=>x.value==="video")'));
  await snap('scene');
  await open();
  await click('[data-format-history]');await snap('history');
  await click('[data-format-history]');
  await click('[data-fc-row]:nth-child(3) .fc-entry');
  await click('[data-fc-run-all]');
  await waitExp('!document.querySelector("[data-fc-stop]")',60000);
  const tasks=await app.eval('[...document.querySelectorAll(".fc-row .fc-entry")].map(n=>n.textContent)');
  console.log('batch',JSON.stringify(tasks));
  assert.equal(tasks.filter(x=>x.includes('已完成')).length,7);
  await snap('batch');
  await click('[data-fc-row]:nth-child(2) .fc-entry');
  await click('[data-fc-run]');
  await click('[data-fc-stop]');
  await waitExp('!document.querySelector("[data-fc-stop]")');
  assert.equal(await app.eval('document.querySelector(".fc-entry[aria-pressed=true]").textContent.includes("已取消")'),true);
  await click('[data-fc-run]');
  await waitExp('document.querySelector(".fc-entry[aria-pressed=true]").textContent.includes("已完成")');
  console.log('PASS',fs.readdirSync(path.join(app.dataRoot,'qa-outputs')));
} catch(e) {
  console.error('Failed',e.message,await app.eval('[location.hash,document.body.innerText.slice(0,450)]').catch(()=>null));
  await snap('error').catch(()=>{});
  throw e;
} finally {
  console.log('console errors',JSON.stringify(app.consoleErrors).slice(-620));
  await app.close();
}