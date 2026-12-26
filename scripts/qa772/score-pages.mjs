import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {launchApp,ARTIFACTS,sleep} from '../e2e/lib.mjs';
for (const key of ['FUFUMIDI_UPDATE_TOKEN','FUFUMIDI_E2E_EXECUTABLE','FUFUMIDI_E2E_ASAR'])delete process.env[key];
process.env.FUFUMIDI_E2E_HIDDEN='1';
const fixtures=path.resolve(process.argv[2]), python=path.resolve(process.argv[3]);
const out=path.join(ARTIFACTS,'sheets-772');
fs.mkdirSync(out,{recursive:true});
const app=await launchApp({port:9948,formatFixture:true,env:{FUFUMIDI_PYTHON:python,FUFUMIDI_QA_PDF:fixtures},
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
  const dims=await app.eval('[...document.querySelectorAll(".sh-view,.sheets,.sh-side,.sh-tools")].map(x=>[x.className,x.clientWidth,x.clientHeight,x.scrollWidth,x.scrollHeight])');
  console.log(key,JSON.stringify(dims));
  fs.writeFileSync(path.join(out,key+'.png'),Buffer.from((await app.capturePng()).data,'base64'));
};
const qs=s=>app.eval(elem(s)+'.innerText');
async function inject(selector,file){
  const {root}=await app.send('DOM.getDocument',{depth:0});
  const {nodeId}=await app.send('DOM.querySelector',{nodeId:root.nodeId,selector});
  await app.send('DOM.setFileInputFiles',{nodeId,files:[file]});
  await sleep(340);
}
const change=async(s,v)=>{
  await wait(s);
  await app.eval('(()=>{const el='+elem(s)+';el.value='+JSON.stringify(v)+';el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));})()');
  await sleep(100);
};
const tool=key=>click('[data-tool="'+key+'"]');
const version=()=>app.eval(elem('.cd-status')+'.textContent.split(" ")[0]');
const guard=async()=>{const alert=await app.eval('document.querySelector(".cd-alert")?.innerText||""');assert.equal(alert,'');};
const outputs=path.join(app.dataRoot,'qa-outputs');
try{
  await app.waitFor('window.__fufumidiE2E');
  await app.completeFirstRun();
  await size(1440,900);
  await app.eval('location.hash="#/transcode?tab=score"');
  await click('.sc-dropzone');
  await wait('[data-pages]');
  await change('[data-pages]','39-41,61');
  const numbers=await app.eval('Array.from(document.querySelectorAll("[data-source-page]"),el=>Number(el.dataset.sourcePage))');
  assert.deepEqual(numbers,[39,40,41,61]);
  await wait('.sh-paper img');
  await app.eval('document.querySelector("[data-sheets]").scrollIntoView({block:"center"})');
  await snap('range');
  await click('[data-read-pages]');
  const finish=()=>waitExp('!!document.querySelector("[data-read-pages]")',420000);
  await finish();
  await snap('read');
  console.log('First pass',await qs('.sheets').then(s=>s.slice(0,285)));
  const state=()=>app.eval('Array.from(document.querySelectorAll("[data-source-page]"),el=>el.className)');
  assert.equal((await state()).filter(x=>x==='ready').length,4);
  await click('[data-read-pages]');await finish();
  assert.equal((await state()).filter(x=>x==='cached').length,4);
  await click('[data-source-page="61"]');await click('[data-retry-sheet]');await finish();
  const after=await state();
  assert.deepEqual(after,['cached','cached','cached','ready']);
  await snap('retry');
  console.log('PASS',numbers,after);
}catch(e){
  console.error('Failed',e.message,await app.eval('[location.hash,document.body.innerText.slice(0,900)]').catch(()=>null));
  await snap('error').catch(()=>{});
  throw e;
}finally{
  console.log('console errors',JSON.stringify(app.consoleErrors).slice(-620));
  await app.close();
}
