// Material QA in a disposable Electron data directory. Never launch an installed copy.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {launchApp,ARTIFACTS,sleep} from '../e2e/lib.mjs';
delete process.env.FUFUMIDI_E2E_EXECUTABLE;
delete process.env.FUFUMIDI_E2E_ASAR;
delete process.env.FUFUMIDI_UPDATE_TOKEN;
process.env.FUFUMIDI_E2E_HIDDEN='1';
const profile=fs.mkdtempSync(path.join(ARTIFACTS,'appearance-'));
const out=path.join(ARTIFACTS,'layout772');
fs.mkdirSync(out,{recursive:true});
const file=path.join(profile,'image # 100%.jpg');
fs.copyFileSync('frontend/src/assets/recital/Paper001.jpg',file);
fs.mkdirSync(path.join(profile,'fufumidi'));
fs.writeFileSync(path.join(profile,'fufumidi/settings.json'),JSON.stringify({lang:'zh',first_run_done:true,guide_done:true,wallpaper_enabled:true,custom_wallpaper:file,wallpaper_kind:'image',auto_update:false}));
const opts={userDataDir:profile,args:['--force-device-scale-factor=1','--disable-background-timer-throttling','--disable-renderer-backgrounding']};
let app;
async function boot(){
  app=await launchApp(opts);
  await app.waitFor("!!window.__fufumidiE2E");
  await app.waitFor('document.querySelector("img.app-wallpaper")?.naturalWidth>0');
  await app.send('Emulation.setDeviceMetricsOverride',{width:1366,height:768,deviceScaleFactor:1,mobile:false});
  await sleep(500);
}
const probe=()=>app.eval('(()=>{const css=s=>getComputedStyle(document.querySelector(s));return {material:document.documentElement.dataset.material,photo:css(".app-wallpaper").filter,main:css(".app-main").backdropFilter,chrome:[".primary-rail",".topbar",".playerbar",".sidebar"].filter(s=>document.querySelector(s)).map(s=>css(s).backdropFilter),fill:css(".primary-rail").backgroundColor}})()');
const click=async sel=>{
  await app.waitFor('document.querySelector('+JSON.stringify(sel)+')');
  await app.eval('document.querySelector('+JSON.stringify(sel)+').click()');await sleep(200);
};
const slider=async(id,value)=>{
  await app.eval('(()=>{const el=document.getElementById("ap-'+id+'");el.value='+value+';el.dispatchEvent(new Event("input",{bubbles:true}));})()');
  await sleep(210);
};
const shot=async name=>fs.writeFileSync(path.join(out,name+'.png'),Buffer.from((await app.send('Page.captureScreenshot',{format:'png'},24000)).data,'base64'));
try{
  await boot();
  const first=await probe();console.log('first',first);assert.match(first.photo,/blur\(22px\)/);
  assert.equal(first.main,'none');assert.ok(first.chrome.length>=3&&first.chrome.every(x=>x.includes('blur(24px)')));
  await shot('wall-frost');
  await click('[data-guide="topbar-wallpaper"]');
  for(const [id,px] of Object.entries({glass:18,velvet:0,mica:8,acrylic:24,frosted:14,default:24})){
    await click('.ap-material.mat-'+id);
    const r=await probe();console.log(id,r.chrome[0]);
    assert.equal(r.material,id);
    assert.ok(r.chrome.every(x=>px?x.includes('blur('+px+'px)'):x==='none'));
  }
  await slider('material-blur',40);
  assert.ok((await probe()).chrome.every(x=>x.includes('blur(40px)')));
  await slider('material-opacity',35);
  await slider('material-blur',0);
  await click('.ap-tabs button:nth-child(2)');
  await slider('wallpaper-blur',14);await slider('wallpaper-dim',75);
  const edited=await probe();
  console.log('edited',edited);assert.match(edited.photo,/blur\(14px\).*brightness\(0\.25\)/);
  assert.ok(edited.chrome.every(x=>x==='none'));
  await slider('wallpaper-dim',0);await slider('wallpaper-blur',0);
  await app.eval('document.querySelector(".ap-mask").click()');await sleep(1200);
  const clear=await probe();
  assert.equal(clear.photo,'none');assert.notEqual(first.fill,clear.fill);
  await shot('wall-clear');console.log('saved',clear);
  await app.close();app=null;
  await boot();
  assert.deepEqual(await probe(),clear);
  await sleep(1200);await shot('wall-restarted');
  console.log('PASS chrome, six presets, blur, alpha, dim and relaunch');
}finally{if(app)await app.close();}
