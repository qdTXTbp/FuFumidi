// Run against the compiled UI in a fresh isolated profile only.
import fs from 'node:fs';
import path from 'node:path';
import {launchApp, ARTIFACTS, sleep} from '../e2e/lib.mjs';
delete process.env.FUFUMIDI_E2E_EXECUTABLE;
delete process.env.FUFUMIDI_E2E_ASAR;
delete process.env.FUFUMIDI_UPDATE_TOKEN;
process.env.FUFUMIDI_E2E_HIDDEN='1';
const app=await launchApp({args:['--force-device-scale-factor=1','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows','--disable-features=CalculateNativeWinOcclusion']});
const out=path.join(ARTIFACTS,'layout772');
fs.mkdirSync(out,{recursive:true});
const wait=async sel=>app.waitFor('document.querySelector('+JSON.stringify(sel)+')',{timeout:12500,message:sel});
const click=async sel=>{await wait(sel);await app.click(sel);};
async function size(width,height){
  await app.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  await sleep(300);
}
async function snap(name){
  await sleep(720);
  const d=await app.eval('(()=>[innerWidth,innerHeight,document.documentElement.scrollWidth,[...document.querySelectorAll(".rh-scenery,.rt-grid,.rh-page, .rh-body, .rt-grid, .rh-launch, .rh-settings, .rh-stage, .rs-veil, .rh-flow, .cr-work")].map(x=>[x.className,x.clientWidth,x.clientHeight,x.scrollWidth,x.scrollHeight])])()');
  console.log(name,JSON.stringify(d));
  fs.writeFileSync(path.join(out,name+'.png'),Buffer.from((await app.capturePng()).data,'base64'));
}
try{
  await app.waitFor('window.__fufumidiE2E');
  await app.completeFirstRun();
  await size(1440,900);

  await click('.rail-item[aria-label="音游"]');
  await wait('.rh-launch button.play:enabled');
  await click('#rh-tab-themes');
  await wait('.rt-stage canvas');
  await click('[data-editor-pane=scene]');
  await click('.rh-scenery summary');
  await wait('[data-scene=wind]');
  app.assert(await app.eval('document.querySelectorAll(".rh-scenery select option").length===7'),'seven area motifs');
  await snap('scenes');
  await click('[data-scene=wind] [data-scene-op=install]');
  await app.waitFor('document.querySelector("[data-scene=wind] [data-scene-op=open]:enabled")',{timeout:60000,message:'online download'});
  await click('[data-scene=wind] [data-scene-op=open]');
  await app.waitFor('document.querySelector(".rt-scene>.rh-row select").value==="image"',{message:'loaded into app'});
  await snap('scenesApply');
  await click('[data-scene=wind] [data-scene-op=remove]');
  await wait('[data-scene=wind] [data-scene-op=install]:enabled');
  await size(1024,690);
  await snap('scenesSmall');
  app.assert(await app.eval('document.querySelector(".rt-scene>.rh-row select").value==="image"'),'preview survives cache deletion');
  app.assert(!app.consoleErrors.length,'No console errors');
  console.log('scenery OK');
} catch(e) {
  await snap('scenesFail').catch(()=>undefined);
  console.log(await app.eval('document.querySelector(".rh-scenery")?.innerText'));
  throw e;
}finally{
  console.log('errors',JSON.stringify(app.consoleErrors).slice(-640));
  await app.close();
}
