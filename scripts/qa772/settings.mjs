// Exercise the compiled UI with an isolated Electron profile. Use the standard
// renderer build, or point FUFUMIDI_E2E_ASAR at a separately compiled package.
import fs from 'node:fs';
import path from 'node:path';
import {launchApp, ARTIFACTS, sleep} from '../e2e/lib.mjs';
delete process.env.FUFUMIDI_E2E_EXECUTABLE;
delete process.env.FUFUMIDI_UPDATE_TOKEN;
process.env.FUFUMIDI_E2E_HIDDEN='1';
const out=path.join(ARTIFACTS,'rhythm-settings');
fs.mkdirSync(out,{recursive:true});
const app=await launchApp({args:['--mute-audio','--force-device-scale-factor=1','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows','--disable-features=CalculateNativeWinOcclusion']});
const q=sel=>'document.querySelector('+JSON.stringify(sel)+')';
const wait=sel=>app.waitFor('!!'+q(sel),{timeout:15000,message:sel});
const gone=sel=>app.waitFor('!'+q(sel),{timeout:5000,message:sel+' still open'});
const click=async sel=>{await wait(sel);await app.click(sel);};
const page=async key=>{await click('#co-tab-'+key);await wait('#co-page[data-page='+key+']');};
const value=async (sel,attr,expected)=>{
  const got=await app.eval(q(sel)+'.'+attr);
  app.assert(got===expected,sel+' '+attr+' expected '+expected+', got '+got);
};
const update=async (sel,v)=>{
  await wait(sel);
  await app.eval('(()=>{const x='+q(sel)+';x.value='+JSON.stringify(v)+';for(const e of ["input","change"])x.dispatchEvent(new Event(e,{bubbles:true}));})()');
};
async function size(width,height){
  await app.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  await sleep(220);
}
async function snap(name){
  await sleep(260);
  const d=await app.eval('([...document.querySelectorAll(".co-sheet,.co-page,.co-scroll,.co-row,.co-card,.co-monitor,.co-label,.co-end,.co-presets,.co-switch")].filter(x=>x.clientWidth&&x.scrollWidth>x.clientWidth+2).map(x=>[x.className,x.clientWidth,x.scrollWidth]))');
  const bounds=await app.eval('({width:innerWidth,height:innerHeight})');
  const capture=await app.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,...bounds,scale:1}},6000).catch(e=>{
    if(!e.message.startsWith('CDP Page.captureScreenshot'))throw e;
    return app.capturePng();
  });
  fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(capture.data,'base64'));
  console.log(name,bounds,'overflow',d);
  if(d.length&&!process.argv.includes('--inspect'))throw Error('overflow in '+name);
}
async function open(){
  await click('.rail-item[aria-label="音游"]');
  await click('[data-rhythm-options]:enabled');
  await wait('.co-sheet[open] #co-page[data-page=basic]');
}
async function keys(expected){
  const got=await app.eval('[...document.querySelectorAll(".co-monitor kbd")].map(x=>x.textContent).join("")');
  app.assert(got===expected,'expected '+expected+', got '+got);
}
async function controls(){
  await page('basic');
  await app.eval('document.querySelector(".co-scroll").scrollTop=9999');
  await app.waitFor('document.querySelector("[data-setting=devices]").getBoundingClientRect().bottom<=innerHeight');
  await app.eval('document.querySelector(".co-scroll").scrollTop=0');
  await click('[data-setting=backing] .co-speaker');
  await value('[data-setting=backing] output','textContent','0');
  await click('[data-setting=backing] .co-speaker');
  await value('[data-setting=backing] output','textContent','100');
  await update('[data-setting=instrument] select','flute');
  await update('[data-setting=key] input',24);
  await update('[data-setting=offset] input',42);
  await click('[data-setting=offset] button:last-child');
  await value('[data-setting=offset] input','valueAsNumber',43);
  await click('[data-setting=lowLatency]');
  await value('[data-setting=offset] input','valueAsNumber',0);
  await click('[data-setting=lowLatency]');
  await value('[data-setting=offset] input','valueAsNumber',43);
  await click('[data-setting=calibration]');
  await wait('.rh-dialog[open] .rh-flow');
  await app.key('Escape');
  await gone('.rh-dialog[open]');
  await wait('.co-sheet[open]');
  await click('[data-setting=speed] button:last-child');
  await value('[data-setting=speed] input','valueAsNumber',1.55);
  await page('mods');
  await click('[data-mod=easy]');
  await wait('[data-mod=hard][aria-pressed=false]');
  await click('[data-mod=noMiss]');
  await click('[data-mod=veil]');
  await click('[data-settings-close]');
  await click('.rh-dialog[open] .rh-btn.rh-push:not(.icon)');
  await gone('.rh-dialog[open]');
  await click('[data-mod-reset]');
  await wait('[data-mod-save]:enabled');
  await wait('[data-mod=veil][aria-pressed=false]');
  await click('[data-mod=easy]');
  await click('[data-mod=noMiss]');
  await click('[data-mod-save]');
  await click('.co-help');
  await wait('.co-table');
  await app.key('Escape');
  await gone('.rh-dialog[open]');
  await page('keys');
  await click('[data-key-count="4"]');
  await keys('DFJK');
  await click('[data-key-count="6"]');
  await click('[data-key-preset="1"]');
  await keys('SDFJKL');
  await click('[data-bind="0"]');
  await app.key('D');
  await keys('DSFJKL');
  await click('[data-bind="1"]');
  await app.key('Escape');
  await keys('DSFJKL');
  await click('[data-bind="0"]');
  await app.key('G');
  await keys('GSFJKL');
  const event={key:'g',code:'KeyG',windowsVirtualKeyCode:71,nativeVirtualKeyCode:71};
  await app.send('Input.dispatchKeyEvent',{type:'rawKeyDown',...event});
  await wait('.co-tone.lit');
  await app.send('Input.dispatchKeyEvent',{type:'keyUp',...event});
  await gone('.co-tone.lit');
  await page('editor');
  await click('[data-setting=autoSave]');
  await click('[data-setting=editorSound]');
  await wait('[data-setting=editorSound][aria-checked=false]');
  await click('[data-settings-close]');
  await gone('.co-sheet');
  await sleep(400);
  await app.send('Page.reload');
  await sleep(700);
  await app.waitFor('window.__fufumidiE2E');
  await open();
  await value('[data-setting=key] output','textContent','24');
  await value('[data-setting=instrument] select','value','flute');
  await value('[data-setting=offset] input','valueAsNumber',43);
  await value('[data-setting=speed] input','valueAsNumber',1.55);
  await page('keys');
  await keys('GSFJKL');
  await page('editor');
  await wait('[data-setting=autoSave][aria-checked=false]');
  await wait('[data-setting=editorSound][aria-checked=false]');
  await page('mods');
  await wait('[data-mod=easy][aria-pressed=true]');
  await wait('[data-mod=noMiss][aria-pressed=true]');
  await wait('[data-mod=veil][aria-pressed=false]');
  await click('[data-mod-reset]');
  await click('[data-settings-close]');
  await click('.rh-dialog[open] .rh-btn.primary');
  await gone('.co-sheet');
  console.log('Interaction and reload verified');
}
async function authoring(){
  // This variant of the smoke test needs a loaded score in the local build.
  await click('#rh-tab-studio');
  await click('.rws-create:first-child:enabled');
  await wait('.rh-editor .re-title');
  const trial='.rh-editor [aria-label="试玩难度"]';
  const levels=await app.eval('[...'+q(trial)+'.options].map(x=>x.value)');
  app.assert(levels.join(',')===Array.from({length:15},(_,i)=>String(i+1)).join(','),'levels 1 – 15');
  await update(trial,'15');
  await value(trial,'value','15');
  await update('.rh-editor .re-title','QA draft');
  await app.waitFor('document.querySelector(".rh-editor small.rh-hint").textContent.includes("尚未保存")');
  await app.eval('document.querySelector(".rh-editor .re-title").select()');
  await app.type('QA saved');
  await app.key('Ctrl+S');
  await app.waitFor('document.querySelector(".rh-editor small.rh-hint").textContent.includes("已保存")');
  await value('.rh-editor .re-title','value','QA saved');
  await click('.rh-editor [aria-label="作谱设置"]');
  await wait('[data-setting=autoSave][aria-checked=false]');
  await click('[data-setting=autoSave]');
  await click('[data-settings-close]');
  await update('.rh-editor .re-title','QA autosave');
  await app.waitFor('document.querySelector(".rh-editor small.rh-hint").textContent.includes("已保存")');
  console.log('Editor difficulty levels, manual save from text field, auto-save verified');
}
async function proof(){
  await app.waitFor('window.__fufumidiE2E');
  await app.completeFirstRun();
  await size(1440,900);
  await open();
  if(!process.argv.includes('--quick'))await snap('basic');
  await value('[data-setting=backing] output','textContent','100');
  await value('[data-setting=key] output','textContent','15');
  await value('[data-setting=speed] input','valueAsNumber',1.5);
  await page('mods');
  await click('[data-mod=hard]');
  await click('[data-mod-save]:enabled');
  await click('[data-settings-close]');
  await gone('.co-sheet');
  await click('[data-rhythm-options]:enabled');
  await page('mods');
  if(!process.argv.includes('--quick'))await snap('mods');
  await page('keys');
  if(!process.argv.includes('--quick'))await snap('keys');
  await keys('ASDJKL');
  await page('editor');
  if(!process.argv.includes('--quick'))await snap('editor');
  await click('[data-settings-close]');
  await gone('.co-sheet');
  await click('[data-rhythm-options]:enabled');
  if(process.argv.includes('--quick'))return controls();
  for(const [w,h] of [[1024,690],[720,600]]){
    await size(w,h);
    for(const name of ['basic','mods','keys','editor']){
      await page(name);
      await snap(name+'-'+w);
    }
  }
  await size(1440,900);
  await controls();
}
try{
  await proof();
  if(process.argv.includes('--editor'))await authoring();
  app.assert(!app.exceptions.length,JSON.stringify(app.exceptions));
  console.log('Settings OK');
}catch(err){
  console.log('Exceptions',app.exceptions);
  await snap('error').catch(()=>{});
  throw err;
}finally{await app.close();}
