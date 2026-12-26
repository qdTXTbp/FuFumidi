// Isolated userData. Test a real 6-key replay and manual take on a tiny
// locally generated diagnostic file, independent of personal MIDI.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {launchApp,ARTIFACTS,sleep} from '../e2e/lib.mjs';
import {decodeScore} from '../../frontend/src/core/rhythm/score.js';
import {autoChart,adapt,settings,chartHash} from '../../frontend/src/core/rhythm/chart.js';
import {Session,replayFrom} from '../../frontend/src/core/rhythm/session.js';
import {recordEvaluation} from '../../frontend/src/core/rhythm/evaluation.js';
delete process.env.FUFUMIDI_UPDATE_TOKEN;
process.env.FUFUMIDI_E2E_HIDDEN='1';
const out=path.join(ARTIFACTS,'finale-772');
fs.mkdirSync(out,{recursive:true});
const body=[];
const event=(dt,...bytes)=>body.push(...(dt>127?[128+(dt>>7),dt&127]:[dt]),...bytes);
for(let i=0;i<5;i++){event(!i?720:192,144,60+i*2,90);event(i===2?864:168,128,60+i*2,0);}
event(96,255,47,0);
const bytes=Uint8Array.from([77,84,104,100,0,0,0,6,0,0,0,1,1,224,77,84,114,107,0,0,0,body.length,...body]);
const music=await decodeScore(bytes,{title:'落日与风'});
const options=settings({entry:'free',mode:'fall',level:'13',lanes:6,noteMode:'hard',device:'keyboard'});
const chart=adapt(await autoChart(music,options),options),hash=await chartHash(chart);
const sim=new Session(music,chart,options);
const stream=chart.targets.flatMap((note,i)=>{
  const token='k:'+note.lane;
  return [{kind:'down',at:note.at,lane:note.lane,token,pitch:note.pitch},
    {kind:'up',token,at:note.kind==='hold'?note.end:note.at+45}];
}).sort((a,b)=>a.at-b.at);
for(const event of stream)sim.input(event);
sim.advance(sim.timeLimit);
const replay=replayFrom(sim,hash),s=sim.summary();
assert.equal(s.rating,'大师天籁');
const record={id:'diagnostic',at:Date.now(),mode:options.mode,device:options.device,level:options.level,lanes:6,
  entry:options.entry,rule:options.rule,category:s.category,board:replay.board,musicKey:music.key,version:1,title:music.title,
  score:s.score,best:s.best,accuracy:s.accuracy,...recordEvaluation(s)};
const app=await launchApp({port:9849,args:['--mute-audio','--force-device-scale-factor=1','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows','--disable-features=CalculateNativeWinOcclusion']});
const wait=sel=>app.waitFor('document.querySelector('+JSON.stringify(sel)+')',{timeout:14000,message:sel});
const click=async sel=>{await wait(sel);await app.click(sel);};
const size=async(width,height)=>{await app.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});await sleep(240);};
async function snap(name){
  const {width,height}=await app.eval('({width:innerWidth,height:innerHeight})');
  const data=await app.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width,height,scale:1}},3600).catch(()=>app.capturePng());
  fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(data.data,'base64'));
}
const check=async name=>{
  await sleep(300);
  await snap(name);
  const layout=await app.eval('('+function(){
    const summary=document.querySelector('.fn-panel'),button=document.querySelector('.fn-buttons');
    return {fit:summary.getBoundingClientRect().bottom+2<button.getBoundingClientRect().top,
      rows:Array.from(summary.querySelectorAll('dd'),el=>el.textContent),
      overflow:[...document.querySelectorAll('.fn-panel,.fn-mark,.fn-buttons button,.fn-level,.fn-rows>div')].filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>el.className),
      result:summary.querySelector('.fn-mark').textContent.trim()};
  }+')()');
  console.log(name,JSON.stringify(layout));assert.ok(layout.fit);assert.deepEqual(layout.overflow,[]);
  return layout;
};
async function setUp(v){
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('FuFumidi-Rhythm',1);
    request.onupgradeneeded=()=>{for(const id of ['songs','drafts','replays','records','profile','assets','packs','metadata'])request.result.createObjectStore(id);};
    request.onsuccess=()=>{
      const db=request.result,tx=db.transaction(['replays','records','songs','metadata','profile'],'readwrite');
      tx.objectStore('replays').put(v.replay,v.record.id);tx.objectStore('records').put(v.record,v.record.id);
      tx.objectStore('songs').put(new Uint8Array(v.bytes),v.record.musicKey);
      tx.objectStore('metadata').put({title:v.record.title,key:v.record.musicKey,count:5,length:v.length,sequence:0,at:Date.now()},v.record.musicKey);
      tx.objectStore('profile').put({selected:v.record.musicKey,preferences:v.options},'preferences');
      tx.oncomplete=()=>{db.close();resolve(true);};tx.onabort=()=>reject('failed');
    };
  });
}
async function wallet(){
  return await app.eval('('+function(){
    return new Promise((resolve,reject)=>{
      const request=indexedDB.open('FuFumidi-Rhythm',1);
      request.onsuccess=()=>{
        const db=request.result;
        const data=db.transaction('profile').objectStore('profile').get('recitalWallet');
        data.onsuccess=()=>{db.close();resolve(data.result);};
        data.onerror=()=>reject(data.error);
      };
    });
  }+')()');
}
function manualKeys({stream}){
  // An invisible Electron window can throttle frame callbacks to 1 Hz. Time
  // DOM inputs from the first tick of the visible two-beat count-in instead.
  const keys=['KeyA','KeyS','KeyD','KeyJ','KeyK','KeyL'],pending=new Map();
  const seen=window.diag=[];
  const observer=new MutationObserver(()=>{
    if(!document.querySelector('.rh-stage .rs-count b'))return;
    observer.disconnect();
    const zero=performance.now()+1000;
    for(const e of stream){
      const code=keys[e.lane]||pending.get(e.token);
      if(e.kind==='down')pending.set(e.token,code);
      setTimeout(()=>{
        const at=performance.now()-zero;
        const ok=document.body.dispatchEvent(new KeyboardEvent('key'+e.kind,{code,key:code.slice(3).toLowerCase(),bubbles:true,cancelable:true}));
        seen.push([Math.round(at),e.at,code,ok]);
      },e.at+1000);
    }
  });
  observer.observe(document.body,{childList:true,subtree:true,characterData:true});
}
try{
  await app.waitFor('window.__fufumidiE2E');await app.completeFirstRun();
  await app.eval('('+setUp+')('+JSON.stringify({replay,record,options,length:music.length,bytes:[...bytes]})+')');
  await size(1440,900);
  await click('.rail-item[aria-label="音游"]');await wait('.rh-library');
  await click('#rh-tab-history');await click('.rr-row .rh-btn');await wait('.rh-stage');
  if(await app.eval('!!document.querySelector("[data-resume]")'))await click('[data-resume]');
  await app.waitFor('document.querySelector(".rs-streak b")?.textContent==="2"',{timeout:9000,message:'live two'});
  await snap('live');
  await wait('[data-stage-summary]');await sleep(840);
  if(!process.argv.includes('--fast')){
  const a=await check('full');assert.equal(a.rows[5],'100.0%');assert.equal(a.result,'大师天籁');
  await size(1024,640);await check('small');
  await size(890,558);await check('compact');
  await size(1920,1080);await check('wide');
  await size(1280,800);await click('[data-review]');await wait('.rh-result .rh-tallies');
  await app.eval('document.querySelector(".rh-review").open=true');await sleep(360);await snap('review');
  assert.ok(await app.eval('document.querySelector(".rh-result").innerText.includes("长按尾判")'));
  await click('.rh-result .icon');}
  await click('[data-select]');await app.waitFor('!document.querySelector(".rh-finish")');await wait('.lv-cream.play:enabled');
  await click('.lv-cream.play:enabled');await wait('[data-band="3"]');await click('[data-level="13"]');
  await click('[data-screen=difficulty] .play:enabled');await wait('.rh-stage');
  if(await app.eval('!!document.querySelector("[data-resume]")'))await click('[data-resume]');
  await app.waitFor('!document.querySelector(".rh-stage")&&document.querySelector(".fn-mark")?.textContent.trim()==="暂无评级"',{timeout:23000,message:'all missed results'});await sleep(680);
  const b=await check('miss');assert.equal(b.rows[5],'0.0%');assert.equal(b.result,'暂无评级');
  assert.equal(+b.rows[2],chart.targets.length);
  assert.equal((await wallet()).balance,0);
  if(process.argv.includes('--wallet')){
    for(const take of ['earn','repeat']){
      await app.eval('('+manualKeys+')('+JSON.stringify({stream})+')');
      await click('[data-retry]:enabled');await wait('.rh-stage');
      if(await app.eval('!!document.querySelector("[data-resume]")'))await click('[data-resume]');
      await app.waitFor('!document.querySelector(".rh-stage")&&document.querySelector("[data-retry]:enabled")',{timeout:23000,message:'manual '+take});
      await sleep(470);
      const data=await check(take),w=await wallet();
      console.log(take,w?.balance,w?.earned,JSON.stringify(await app.eval('window.diag')));
      assert.equal(w.balance,120);
      assert.equal(w.earned[music.key],120);
      assert.equal(Object.keys(w.earned).length,1);
      assert.equal(await app.eval('document.querySelector(".fn-panel").innerText.includes("+120")'),take==='earn');
      assert.ok(parseFloat(data.rows[5])>=50);
    }
  }
  await click('[data-stop]');await app.waitFor('!document.querySelector(".rh-finish")');
  assert.deepEqual(app.consoleErrors,[]);
  console.log('OK',chart.targets.length,'actions');
}catch(e){
  await snap('failed').catch(()=>{});console.log('body',await app.eval('document.body.innerText.slice(-380)'));throw e;
}finally{ console.log('errors',JSON.stringify(app.consoleErrors).slice(-620));await app.close(); }
