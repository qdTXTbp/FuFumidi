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
  const d=await app.eval('(()=>[innerWidth,innerHeight,document.documentElement.scrollWidth,[...document.querySelectorAll(".dot-dialog, .dot-thread, .dot-interior, .dot-controls, .rail-dot, .rh-page, .rh-body, .rt-grid, .rh-launch, .rh-settings, .rh-stage, .rs-veil, .rh-flow, .cr-work")].map(x=>[x.className,x.clientWidth,x.clientHeight,x.scrollWidth,x.scrollHeight])])()');
  console.log(name,JSON.stringify(d));
  fs.writeFileSync(path.join(out,name+'.png'),Buffer.from((await app.capturePng()).data,'base64'));
}
try{
  await app.waitFor('window.__fufumidiE2E');
  await app.completeFirstRun();
  await size(1440,900);

  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const ask=async text=>{
    await app.eval('(()=>{const el=document.querySelector(".dot-input textarea");el.value='+JSON.stringify(text)+';el.dispatchEvent(new Event("input",{bubbles:true}))})()');
    await click('.dot-input [type=submit]');
    await sleep(180);
  };
  await click('[data-guide=dot]');
  await wait('.dot-dialog[open]');
  await snap('dot');
  await ask('如何把音频转成 MIDI？');
  await wait('[data-action=transcribe]');
  await snap('dotAnswer');
  await click('[data-action=transcribe]');
  await wait('.gp-tab.on[data-view=transcribe]');
  await click('[data-guide=dot]');
  await click('.dot-mode button:nth-child(2)');
  await snap('dotProvider');
  check(await app.eval("document.querySelector('.dot-input button[type=submit]').disabled"),'No unconfigured help request');
  await click('.dot-provider button');
  await wait('[data-guide=ai-launch]');
  await snap('dotSettings');
  await app.eval('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await size(1024,690);
  await click('[data-guide=dot]');
  await ask('清理缓存');
  await click('[data-action=storage]');
  await wait('[data-guide=storage-panel]');
  await snap('dotStorage');
  await click('[data-guide=dot]');
  await ask('如何识谱');
  await click('[data-action=omr]');
  await wait('.gp-tab.on[data-view=score]');
  await click('[data-guide=dot]');
  await ask('怎么写歌');
  await click('[data-action=generate]');
  await wait('.ai-studio[open]');
  await snap('dotStudio');
  if(app.consoleErrors.length)throw Error('Unexpected console errors');
  console.log('OK');
} catch(e) {
  await snap('dotFail').catch(()=>undefined);
  throw e;
}finally{
  console.log('errors',JSON.stringify(app.consoleErrors).slice(-640));
  await app.close();
}
