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
  const d=await app.eval('(()=>[innerWidth,innerHeight,document.documentElement.scrollWidth,[...document.querySelectorAll(".rh-page, .rh-body, .rt-grid, .rh-launch, .rh-settings, .rh-stage, .rs-veil, .rh-flow, .cr-work")].map(x=>[x.className,x.clientWidth,x.clientHeight,x.scrollWidth,x.scrollHeight])])()');
  console.log(name,JSON.stringify(d));
  fs.writeFileSync(path.join(out,name+'.png'),Buffer.from((await app.capturePng()).data,'base64'));
}
try{
  await app.waitFor('window.__fufumidiE2E');
  await app.completeFirstRun();
  await size(1440,900);
  const mode=process.argv[2]||'rhythm';
  if(mode==='rhythm'){
    await click('.rail-item[aria-label="音游"]');
    await wait('.rh-launch button.play:enabled');
    await snap('songs');
    await click('#rh-tab-themes');
    await wait('.rt-grid canvas');
    await snap('theme');
    await click('.rt-desk .rh-row button:nth-of-type(2)');
    const byName=async name=>{
      const sel='[...document.querySelectorAll(".rt-desk button")].find(x=>x.innerText.trim()==='+JSON.stringify(name)+')';
      await app.waitFor(sel+'&&!('+sel+').disabled');
      await app.eval('('+sel+').click()');
    };
    const saveTheme=async()=>{
      await byName('保存预设');
      await app.waitFor('document.querySelector(".rt-actions [role=status],.rt-actions [role=alert]")');
      const error=await app.eval('document.querySelector(".rt-actions [role=alert]")?.innerText');
      if(error)throw Error(error);
    };
    await saveTheme(); await byName('镜像'); await saveTheme();await byName('应用外观');
    await app.waitFor('document.querySelector(".rt-actions [role=status]")?.innerText.includes("已应用")');
    app.assert(await app.eval('document.querySelectorAll(".rt-desk .rh-row:first-child select option").length')>=3,'saved theme revision history');
    await size(1024,690);
    await snap('theme-small');
    await click('#rh-tab-library');
    await wait('.rh-launch button.play:enabled');
    await snap('songs-small');
    await size(1440,900);
    await click('.rh-launch button.play:enabled');
    await wait('.rh-stage');
    await sleep(4500);
    await snap('stage');
    await click('.rs-hold');
    await snap('stage-pause');
  }else{
    await click('.rail-item[aria-label="创作"]');
    await sleep(600);await snap('create');
  }
}catch(e){
  console.log('view', await app.eval('document.body.innerText.slice(0,450)').catch(()=>'-'));
  throw e;
}finally{
  console.log('errors',JSON.stringify(app.consoleErrors).slice(-1000));
  await app.close();
}
