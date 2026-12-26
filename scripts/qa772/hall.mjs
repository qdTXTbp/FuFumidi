// End-to-end check of the music room in a fresh test profile; no player data.
import fs from 'node:fs';
import path from 'node:path';
import {launchApp, ARTIFACTS, sleep} from '../e2e/lib.mjs';
import { LIBRARY, readSelection, registerSelection } from '../../frontend/src/core/rhythm/repertoire.js';
import selection from '../../frontend/src/core/rhythm/albums.js';
import { decodeScore } from '../../frontend/src/core/rhythm/score.js';
import { adapt, autoChart, settings, chartHash } from '../../frontend/src/core/rhythm/chart.js';
import { Session,replayFrom } from '../../frontend/src/core/rhythm/session.js';
registerSelection(selection,n=>import('../../frontend/src/core/rhythm/album-parts/batch-'+n+'.js').then(m=>m.default));
delete process.env.FUFUMIDI_UPDATE_TOKEN;
process.env.FUFUMIDI_E2E_HIDDEN='1';
const out=path.join(ARTIFACTS,'hall-772');
fs.mkdirSync(out,{recursive:true});
const app=await launchApp({port:9848,args:['--mute-audio','--force-device-scale-factor=1','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows','--disable-features=CalculateNativeWinOcclusion']});
const wait=sel=>app.waitFor('document.querySelector('+JSON.stringify(sel)+')',{timeout:13000,message:sel});
const click=async sel=>{await wait(sel);await app.click(sel);};
const tab=name=>click('#rh-tab-'+name);
const size=async(width,height)=>{await app.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});await sleep(300);};
async function snap(name,assert=true){
  await sleep(560);
  const issues=await app.eval('('+function(){
    return [...document.querySelectorAll('.rh-page,.rh-body,.rh-hall-intro,.rh-hall-controls,.rws-studio,.rws-score,.rr-grid,.rr-list,.rr-detail,.rr-row,.rr-select,.rr-data,.rh-dialog-content,.rh-feedback[role=alert]')].filter(el=>el.clientWidth&&(el.scrollWidth>el.clientWidth+3||el.role==='alert')).map(el=>[el.className,el.clientWidth,el.scrollWidth,el.innerText.slice(-100)]);
  }+')()');
  const {width,height}=await app.eval('({width:innerWidth,height:innerHeight})');
  const data=await app.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,
    clip:{x:0,y:0,width,height,scale:1}},1800).catch(()=>app.capturePng());
  fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(data.data,'base64'));
  console.log(name,JSON.stringify(issues));
  if(assert)app.assert(!issues.length,name+' layout/errors');
}
async function seed(){
  for(let i=0;i<11;i++){
    const row=LIBRARY[i===0||i>7?3:i+5];
    const m=await decodeScore(await readSelection(row.id),{title:row.title});
    const o=settings({entry:'ranked',lanes:6,noteMode:'hard',level:'3'});
    const c=adapt(await autoChart(m,o),o),sim=new Session(m,c,o);
    const events=[];
    for(const [j,t] of c.targets.entries()){
      const token='k:'+t.lane;
      const at=t.at+(j%(i+3)===0?76:0);
      events.push({kind:'down',at,token,lane:t.lane,pitch:t.pitch},{kind:'up',token,at:t.kind==='hold'?t.end:at+20});
    }
    events.sort((a,b)=>a.at-b.at);
    for(const event of events)sim.input(event);
    sim.advance(sim.timeLimit);
    const replay=replayFrom(sim,await chartHash(c)),s=sim.summary(),id='qa-'+i;
    const record={id,at:Date.now()-i*100000,mode:o.mode,device:o.device,level:o.level,lanes:6,entry:o.entry,rule:o.rule,category:s.category,board:replay.board,musicKey:m.key,version:1,title:row.title,score:s.score,best:s.best,accuracy:s.accuracy,official:row.id,tails:s.tails};
    await app.eval('('+function(v){
      return new Promise((resolve,reject)=>{
        const request=indexedDB.open('FuFumidi-Rhythm',1);
        request.onupgradeneeded=()=>{for(const id of ['songs','drafts','replays','records','profile','assets','packs','metadata'])request.result.createObjectStore(id);};
        request.onsuccess=()=>{
          const db=request.result,tx=db.transaction(['replays','records'],'readwrite');
          tx.objectStore('replays').put(v.replay,v.record.id);tx.objectStore('records').put(v.record,v.record.id);
          tx.oncomplete=()=>{db.close();resolve(1);};tx.onabort=()=>reject('failed');
        };
      });
    }+')('+JSON.stringify({record,replay})+')');
  }
}
try{
  await app.waitFor('window.__fufumidiE2E');
  await app.eval('window.__dismissForTest=setInterval(()=>document.querySelector(".cl-mask .btn.primary,.cl-mask button")?.click(),300)');
  await app.completeFirstRun();
  await size(1440,900);
  if(!process.argv.includes('--empty'))await seed();
  await click('.rail-item[aria-label="音游"]');
  await wait('.rh-library');
  await snap('home');
  await click('.rh-expand');
  await snap('wide');
  await click('.rh-expand');
  await tab('studio');
  await wait('.rws-density');
  await snap('studio');
  await app.eval('document.querySelector(".rws-density").dispatchEvent(new MouseEvent("click",{bubbles:true,clientX:445,detail:1}))');
  await app.waitFor('!document.querySelector(".rws-info .rh-mono").textContent.startsWith("0:00")',{timeout:3500,message:'sample from density'});
  await tab('history');
  if(!process.argv.includes('--empty')){
    await wait('.rr-row');
    await snap('history');
    await click('.rh-seg button:nth-child(2)');
    await wait('.rh-board-select');
    await snap('ranks');
    await click('.rh-seg button:first-child');
    await size(995,680);
    await snap('history-small');
    await click('.rr-row .rh-btn');
    await wait('.rh-stage');
    await snap('replay');
    await app.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await app.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await sleep(300);
    const close=await app.eval('(()=>{const els=[...document.querySelectorAll(".rh-stage button,dialog button,.rh-pause button")];const el=els.find(b=>/退出演奏|返回选曲|放弃演奏|结束回放|退出回放|离开演奏|退出$/.test(b.innerText.trim()));if(el){el.click();return true}return els.map(x=>x.innerText)})()');
    if(close!==true)console.log('Exit selector',JSON.stringify(close).slice(-400));
  }else{
    await wait('.rr-nothing');
    await snap('history-empty');
  }
  await size(1440,900);
  await tab('community');
  await wait('.rh-body .rh-flow');
  await snap('community');
  await size(995,680);await snap('community-small');
  await tab('studio');await wait('.rws-density');await snap('studio-small');
  await click('.rws-create:nth-child(2)');await wait('.rh-editor');await snap('editor-small');
  await size(1440,900);await snap('editor');
  await click('.rws-studio .rh-hall-intro button:first-child');
  await wait('.rws-studio .rh-record');await snap('studio-drafts');
  app.assert(!app.consoleErrors.length,'Unexpected console errors');
  console.log('OK');
}catch(e){
  await snap('failed',false).catch(()=>undefined);
  console.log('screen',await app.eval('document.body.innerText.slice(-530)'));
  throw e;
}finally{
  console.log('errors',JSON.stringify(app.consoleErrors).slice(-900));await app.close();
}
