// Validate a complete isolated renderer build without disturbing renderer/dist.
// node frontend/node_modules/vite/bin/vite.js build frontend --config frontend/vite.config.js --outDir ../scripts/e2e/artifacts/recital-cards/renderer
// node scripts/qa772/recital-cards.mjs [--exchange]
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {launchApp, ARTIFACTS, sleep} from '../e2e/lib.mjs';
delete process.env.FUFUMIDI_E2E_EXECUTABLE;
delete process.env.FUFUMIDI_E2E_ASAR;
delete process.env.FUFUMIDI_UPDATE_TOKEN;
process.env.FUFUMIDI_E2E_HIDDEN='1';
const built=process.argv.includes('--compiled-main');
const exchange=process.argv.includes('--exchange');
if(exchange&&built)throw Error('Exchange fixtures are restricted to the isolated QA renderer');
const out=path.join(ARTIFACTS,built?'recital-bundle':'recital-cards');
fs.mkdirSync(out,{recursive:true});
const html=path.join(out,'renderer','index.html');
if(!built&&!fs.existsSync(html))throw Error('Missing isolated renderer');
const app=await launchApp({args:['--mute-audio','--force-device-scale-factor=1','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows','--disable-features=CalculateNativeWinOcclusion']});
const wait=(sel)=>app.waitFor('document.querySelector('+JSON.stringify(sel)+')',{timeout:13500,message:sel});
const click=async sel=>{await wait(sel);await app.click(sel);};
const count=sel=>app.eval('document.querySelectorAll('+JSON.stringify(sel)+').length');
async function choose(sel,value){
  await wait(sel);
  await app.eval('(()=>{const e=document.querySelector('+JSON.stringify(sel)+');e.value='+JSON.stringify(value)+';e.dispatchEvent(new Event("change",{bubbles:true}))})()');
}
async function size(width,height){
  await app.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  await sleep(320);
}
const sizes=[];
async function snap(name){
  await sleep(360);
  const rows=await app.eval('('+function(){
    const selectors=['.rt-desk','.rh-body','.rt-grid','.rt-stage','.rt-confirm','.rt-panel','.rt-timing','.rt-content','.rx-screen','.rx-box','.rc-index','.rc-gallery','.rc-rail.rt-palettes'];
    return selectors.map(sel=>{
      const x=document.querySelector(sel);if(!x?.clientWidth)return null;
      return [sel,x.clientWidth,x.clientHeight,x.scrollWidth,x.scrollHeight];
    }).filter(Boolean);
  }+')()');
  sizes.push({name,rows});
  const {width,height}=await app.eval('({width:innerWidth,height:innerHeight})');
  const result=await app.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width,height,scale:1}},1700)
    .catch(e=>{if(!e.message.startsWith('CDP Page.captureScreenshot'))throw e;return app.capturePng();});
  fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(result.data,'base64'));
  const overflow=rows.filter(([,w,,sw])=>sw>w+3);
  console.log(name,JSON.stringify(overflow));
  app.assert(!overflow.length,name+' horizontal clipping '+JSON.stringify(overflow));
}
// Synthetic completion credits in an empty disposable E2E profile.
// Refuse to change *any* existing wallet or to run in a production renderer.
async function seedWallet(){
  await app.eval('('+async function(){
    if(!window.__fufumidiE2E||location.protocol!=='file:'||!location.pathname.endsWith('/scripts/e2e/artifacts/recital-cards/renderer/index.html'))throw Error('Isolated QA profile required');
    await new Promise((resolve,reject)=>{
      const q=indexedDB.open('FuFumidi-Rhythm',1);
      q.onupgradeneeded=()=>{
        for(const key of ['songs','drafts','replays','records','profile','assets','packs','metadata'])q.result.createObjectStore(key);
      };
      q.onblocked=q.onerror=()=>reject(new Error('Fixture blocked'));
      q.onsuccess=()=>{
        const db=q.result,tx=db.transaction('profile','readwrite'),profile=tx.objectStore('profile');
        const earned=Object.fromEntries(Array.from({length:25},(_,i)=>[(i+1).toString(16).padStart(64,'0')+'.0',120]));
        profile.add({earned,owned:[26,27,28,29],retained:[30]},'recitalWallet');
        tx.oncomplete=()=>{db.close();resolve();};
        tx.onabort=()=>{db.close();reject(new Error('Fixture must be fresh'));};
      };
    });
  }+')()');
}
async function redemption(){
  const balance=()=>app.eval('Number(document.querySelector(".rt-balance b").innerText)');
  app.assert(await balance()===600,'one offer available');
  await click('[data-filter=owned]');
  app.assert(await count('.rc-choose')===31,'free, paid and grandfathered themes available');
  app.assert(await count('[data-preset="30"][data-owned=true]')===1,'retained theme is not charged');
  await click('[data-filter=concert]');
  await click('[data-preset="50"][data-owned=false]');
  await click('[data-theme-apply]');
  await wait('.rx-screen[open] [data-confirm-offer]:enabled');
  await snap('exchange-confirm');
  await click('[data-cancel-offer]');
  await click('[data-theme-return]');
  app.assert(await balance()===600,'cancel leaves balance intact');
  await click('[data-filter=concert]');
  await click('[data-preset="50"][data-owned=false]');
  await click('[data-theme-apply]');
  await wait('.rx-screen[open] [data-confirm-offer]:enabled');
  await app.eval('(()=>{const el=document.querySelector("[data-confirm-offer]");el.click();el.click();})()');
  await wait('.rt-confirm [role=status]');
  await app.waitFor('document.querySelector(".rt-confirm [role=status]").textContent.includes("已兑换满 5 套主题")',{message:'milestone'});
  await snap('exchange-success');
  await click('[data-theme-return]');
  await wait('.rt-achievement.reached');
  app.assert(await balance()===0,'exactly one new purchase');
  await click('[data-filter=owned]');
  app.assert(await count('.rc-choose')===32,'new theme appears in owned filter');
  await snap('exchange-achieved');
  await click('[data-preset="50"][data-owned=true]');
  await click('[data-theme-apply]');
  await wait('.rt-confirm [role=status]');
  app.assert(await count('.rx-screen')===0,'re-use is free');
  await click('[data-theme-modify]');
  await click('.rt-actions>.rh-btn:first-of-type:enabled');
  await wait('.rt-actions [role=status]');
  app.assert((await app.eval('document.querySelector(".rt-bar select").value')).endsWith('/1'),'redeemed preset saved as private revision');
  const wallet=await app.eval('('+function(){
    return new Promise((resolve,reject)=>{
      const q=indexedDB.open('FuFumidi-Rhythm',1);
      q.onerror=()=>reject(new Error('Reading back test profile'));
      q.onsuccess=()=>{
        const db=q.result,get=db.transaction('profile').objectStore('profile').get('recitalWallet');
        get.onsuccess=()=>{db.close();resolve(get.result);};
        get.onerror=()=>reject(new Error('Reading back test wallet'));
      };
    });
  }+')()');
  app.assert(wallet.owned.join(',')==='26,27,28,29,50'&&wallet.retained.join(',')==='30'&&wallet.balance===0,'wallet durability');
}
async function visit(){
  await app.waitFor('window.__fufumidiE2E');
  if(!built){
    const url=pathToFileURL(html).href;
    await app.send('Page.navigate',{url});
    await app.waitFor('window.__fufumidiE2E && location.href.startsWith('+JSON.stringify(url)+')',{message:'isolated renderer'});
  }
  await app.eval('window.__dismissForTest=setInterval(()=>document.querySelector(".cl-mask .btn.primary,.cl-mask button")?.click(),300)');
  await app.completeFirstRun();
  await size(1440,900);
  if(exchange)await seedWallet();
  await click('.rail-item[aria-label="音游"]');
  await wait('.rh-library');
  await wait('#rh-tab-themes:enabled');
  await click('#rh-tab-themes');
  await wait('.rt-cabinet .rc-choose');
  app.assert(await count('.rc-choose')===51,'all presets including original 25');
  if(exchange)return redemption();
  await snap('cabinet');
  await click('[data-wallet]');
  await wait('.rx-screen[open]');
  await snap('wallet');
  await click('[data-cancel-offer]');
  await click('[data-filter=owned]');
  app.assert(await count('.rc-choose')===26,'25 classic and one free concert theme');
  await click('.rc-filters [data-filter=concert]');
  app.assert(await count('.rc-choose')===26,'concert filter');
  await app.eval('document.querySelector(".rc-cabinet .rt-palettes").scrollTo(0,99999)');
  await snap('cabinet-next');
  await click('[data-preset="50"]');
  await wait('.rt-rail .rt-stage canvas');
  await snap('live-frost');
  await app.eval('document.querySelector(\'[data-preset="50"]\').dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowUp",bubbles:true}))');
  await wait('[data-preset="45"][aria-pressed=true]');
  await click('[data-theme-return]');
  await click('[data-filter=concert]');
  await click('.rc-star:enabled');
  await wait('.rc-star[aria-pressed=true]:enabled');
  await click('[data-filter=saved]');
  app.assert(await count('.rc-choose')===1,'one favorite');
  await click('[data-filter=concert]');
  await click('[data-preset="34"]');
  await wait('.rt-rail .rt-stage canvas');
  await snap('live-vertical');
  await click('[data-theme-layout]');
  await click('[data-layout=fan]');
  await click('[data-theme-details]');
  await wait('.stage-details [data-option=guides]');
  await click('[data-details-close]');
  await snap('live-fan');
  await click('[data-preset="49"]');
  app.assert((await app.eval('document.querySelector("[data-theme-layout]").innerText')).includes('扩散模式'),'layout preserved');
  await snap('live-lotus');
  await click('[data-theme-motion]');
  await snap('live-paused');
  await click('[data-preset="34"]');
  await click('[data-theme-apply]');
  await wait('.rt-confirm [role=status]');
  await click('[data-theme-return]');
  await size(1024,690);
  await snap('cabinet-small');
  const fullRows=await app.eval('('+function(){
    const container=document.querySelector('.rc-cabinet .rt-palettes');
    const {top,bottom}=container.getBoundingClientRect();
    const shown=[...container.querySelectorAll('article')].filter(tile=>{
      const rect=tile.getBoundingClientRect();
      return rect.top>=top-1&&rect.bottom<=bottom+1;
    });
    return new Set(shown.map(tile=>tile.offsetTop)).size;
  }+')()');
  app.assert(fullRows>=2,'at least two complete rows after resizing the focused cabinet');
  await click('[data-preset="25"]');
  await snap('live-small');
  await click('[data-theme-apply]');
  await wait('.rx-screen[open] [data-confirm-offer]:disabled');
  await snap('wallet-insufficient');
  await click('[data-cancel-offer]');
  await click('[data-theme-modify]');
  await wait('.rt-edit .rt-content');
  app.assert(await count('.rt-sliders select[aria-label="音符形状"] option')===10,'all cuts');
  await snap('editor-small');
  await click('.rt-actions>.rh-btn:first-of-type:enabled');
  await wait('.rx-screen[open] [data-confirm-offer]:disabled');
  await click('[data-cancel-offer]');
  app.assert(await count('.rt-bar>select option')===1,'no automatic copy before redemption');
  await size(1440,900);
  await snap('editor');
  await click('.rt-tabs [data-editor-pane=scene]');
  await choose('.rt-scene>.rh-row select','gradient');
  await app.eval('('+function(){
    const cv=document.createElement('canvas');cv.width=32;cv.height=16;
    const c=cv.getContext('2d');c.fillStyle='#23516f';c.fillRect(0,0,32,16);
    const bytes=Uint8Array.from(atob(cv.toDataURL().split(',')[1]),v=>v.charCodeAt(0));
    const items=new DataTransfer();items.items.add(new File([bytes],'test.png',{type:'image/png'}));
    const el=document.querySelector('.rt-scene input[type=file]');
    el.files=items.files;el.dispatchEvent(new Event('change',{bubbles:true}));
  }+')()');
  await wait('.rt-stage img');
  const src=await app.eval('document.querySelector(".rt-stage img").src');
  await click('[data-theme-back]');
  await click('[data-preset="31"]');
  app.assert(await app.eval('document.querySelector(".rt-stage img").src')===src,'personal image remains selected');
  await snap('media-pinned');
  await click('[data-theme-return]');
  await click('[data-filter=stage]');
  app.assert(await count('.rc-choose')===7,'original stages');
  await click('[data-preset="2"]');
  await snap('legacy-amber');
  await click('[data-theme-return]');
  await click('[data-filter=solo]');
  app.assert(await count('.rc-choose')===18,'original solo themes');
  await click('[data-theme-bg]');
  await wait('.rt-edit .rh-scenery');
  await snap('editor-scenery');
  // Save a freely available source independently, then try a locked theme.
  await choose('.rt-scene>.rh-row select','author');
  await click('[data-theme-back]');
  await click('[data-theme-return]');
  await click('[data-filter=concert]');
  await click('[data-preset="34"]');
  await click('[data-theme-modify]');
  await click('.rt-actions>.rh-btn:first-of-type');
  await wait('.rt-actions [role=status]');
  app.assert((await app.eval('document.querySelector(".rt-bar select").value')).endsWith('/1'),'persisted independent revision');
  if(process.argv.includes('--proof'))return;
  await choose('.rt-sliders select[aria-label="音符形状"]','diamond');
  await click('.rt-actions>.rh-btn:first-of-type:enabled');
  await app.waitFor('document.querySelector(".rt-bar select").value.endsWith("/2")',{message:'revised preset'});
  await click('[data-theme-back]');
  await click('[data-theme-return]');
  await click('[data-filter=mine]');
  app.assert(await count('.rc-choose')===1,'only the latest personal revision appears');
  await snap('personal');
  await click('.rc-choose');
  await click('[data-theme-modify]');
  app.assert(await count('.rt-bar>select option')===3,'first and second revision remain available');
  await app.eval('(()=>{const x=document.querySelector(".rt-bar>select");x.selectedIndex=2;x.dispatchEvent(new Event("change",{bubbles:true}));})()');
  app.assert((await app.eval('document.querySelector(".rt-bar>select").value')).endsWith('/1'),'select original revision');
  await click('[data-theme-back]');
  await click('[data-theme-return]');
  await click('[data-filter=concert]');
  await click('[data-preset="50"]');
  await click('[data-theme-try]:enabled');
  await wait('.rs-display');
  await sleep(1800);
  await snap('trial-frost');
  await click('.rs-hold');
  await wait('[data-resume]');
  app.assert(await count('.rs-performance[inert]')===1,'paused stage rejects input');
  await snap('trial-paused');
  await size(1024,690);
  await snap('trial-paused-small');
  await click('[data-resume]');
  await sleep(600);
  await snap('trial-frost-small');
  app.assert(await count('.rx-screen')===0,'trial does not charge');
  app.assert(await count('[data-preset="50"][data-owned=false]')===1,'trial does not unlock');
}
try {
  await visit();
  app.assert(!app.consoleErrors.length,'renderer errors');
}catch(e){
  console.log('view',await app.eval('[location.href,document.body.innerText.slice(-420)]').catch(()=>'-'));
  throw e;
}finally{
  fs.writeFileSync(path.join(out,exchange?'exchange-report.json':'cards-report.json'),JSON.stringify({sizes,errors:app.consoleErrors},null,2));
  console.log('errors',JSON.stringify(app.consoleErrors).slice(-700));
  await app.close();
}
