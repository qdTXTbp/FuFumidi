import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {launchApp,ARTIFACTS,sleep} from '../e2e/lib.mjs';
for (const key of ['FUFUMIDI_UPDATE_TOKEN','FUFUMIDI_E2E_EXECUTABLE','FUFUMIDI_E2E_ASAR'])delete process.env[key];
process.env.FUFUMIDI_E2E_HIDDEN='1';
const fixtures=path.resolve(process.argv[2]), python=path.resolve(process.argv[3]);
const out=path.join(ARTIFACTS,'production-772');
fs.mkdirSync(out,{recursive:true});
const app=await launchApp({port:9958,formatFixture:true,env:{FUFUMIDI_PYTHON:python},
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
  const dims=await app.eval('[...document.querySelectorAll(".conv-info-bar,.pub-grid,.publication,.pub-screen,.pub-action")].map(x=>[x.className,x.clientWidth,x.clientHeight,x.scrollWidth,x.scrollHeight])');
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
  await app.eval('location.hash="#/transcode?tab=transcribe"');
  await wait('[data-creation-file]');
  const {encodeMidi,parseMidi,buildSong}=await import('../../frontend/src/core/midi.js');
  const {createHash}=await import('node:crypto');
  const track=(ch,name)=>({name,ch,program:ch===1?10:0,events:[],ccs:[],notes:[]});
  const tracks=[track(0,'Fixture'),track(1,'Carry'),track(2,'Muted')];
  for(let i=0;i<64;i++){
    tracks[0].notes.push({ch:0,midi:60+i%2,vel:73,start:i*480,end:i*480+240});
    tracks[2].notes.push({ch:2,midi:101,vel:90,start:i*480,end:i*480+160});
  }
  tracks[1].notes.push({ch:1,midi:53,vel:84,start:15000,end:15500},{ch:1,midi:57,vel:72,start:22000,end:23600});
  tracks[1].ccs.push({tick:15100,ch:1,cc:64,cv:127},{tick:16200,ch:1,cc:64,cv:0});
  const bytes=encodeMidi(tracks,{division:480,format:1,tempoMap:[{tick:0,us:500000},{tick:19200,us:400000}]});
  const fixture=path.join(app.dataRoot,'Timing.mid');fs.writeFileSync(fixture,bytes);
  await inject('[data-creation-file]',fixture);
  await wait('[data-creation-roll]');
  await click('.cd-tracks .cd-row:last-child button:nth-child(2)');
  await tool('publish');
  await wait('.pub-grid');
  await change('.conv-measures label:first-child input',9);
  await change('.conv-measures label:nth-child(2) input',12);
  if(process.argv.includes('--recipe')){
    await click('[data-render-tab=recipes]');
    await wait('[data-recipe]');
    await change('[data-step-setting=arrange]','chamber');
    await click('[data-purpose=listen]');
    await click('[data-product=midi]');
    await click('[data-rights]');
    await snap('recipe');
    await app.eval('document.querySelector("[data-publish-work]").click()');
    await app.eval('document.querySelector("[data-recipe-pause]")?.click()');
    await waitExp('document.querySelector(".pub-msg")?.innerText.includes("已暂停")||!!document.querySelector(".pub-warn")',25000);
    assert.equal(await app.eval('document.querySelector(".pub-warn")?.innerText||""'),'');
    assert.ok(!fs.existsSync(outputs)||!fs.readdirSync(outputs).length);
    await snap('paused');
    const deliver=async()=>{
      await click('[data-publish-work]');
      await waitExp('!!document.querySelector(".pub-warn,.pub-result")',60000);
      assert.equal(await app.eval('document.querySelector(".pub-warn")?.innerText||""'),'');
      return app.eval('Object.fromEntries(Array.from(document.querySelectorAll("[data-step]"),x=>[x.dataset.step,x.dataset.state]))');
    };
    const first=await deliver();
    assert.equal(first.correct,'cached');assert.equal(first.deliver,'done');
    await snap('recipe-complete');
    await click('[data-step=render]');
    const second=await deliver();
    assert.equal(second.arrange,'cached');assert.equal(second.render,'done');
    assert.equal(fs.readdirSync(outputs,{withFileTypes:true}).filter(d=>d.isDirectory()).length,2);
    console.log('RECIPE PASS',first,second);
  }else{
  await snap('edit');
  await click('[data-purpose=complete]');
  await change('[data-movie-size]',360);
  await change('[data-credit]','QA · timing');
  for(const k of await app.eval('Array.from(document.querySelectorAll("[data-product]:not(:checked)"),e=>e.dataset.product)'))await click('[data-product="'+k+'"]');
  await sleep(250);
  await snap('all');
  await size(1170,760);
  await snap('small');
  await size(1440,900);
  await click('[data-audition]');
  await waitExp('document.querySelector("audio[hidden]") && !!document.querySelector(".pub-player audio").src',30000);
  await sleep(185);
  assert.ok(await app.eval('document.querySelector(".pub-player audio").currentTime>0'));
  await click('[data-audition]');
  await click('[data-rights]');
  await app.eval('document.querySelector("[data-publish-work]").scrollIntoView({block:"end"})');
  await snap('checks');
  const start=Date.now();
  await click('[data-publish-work]');
  for(let i=0;i<100;i++){
    if(await app.eval('!!document.querySelector(".pub-warn,.pub-result")'))break;
    if(!(i%5))console.log('progress',await qs('.pub-msg'));
    await sleep(1450);
  }
  await wait('.pub-warn,.pub-result');
  const err=await app.eval('document.querySelector(".pub-warn")?.innerText');
  if(err)throw Error(err);
  await app.eval('document.querySelector(".pub-result").scrollIntoView({block:"end"})');
  await snap('complete');
  const entries=fs.readdirSync(outputs);
  assert.equal(entries.length,1);
  const folder=path.join(outputs,entries[0]), read=name=>fs.readFileSync(path.join(folder,name));
  const m=JSON.parse(read('manifest.json'));
  assert.equal(m.files.length,18);
  assert.deepEqual(m.muted,['t2']);
  assert.deepEqual(m.region,{first:9,last:12,start:15360,end:23040,from:16,to:23.2});
  for(const f of m.files)assert.equal(f.sha256,createHash('sha256').update(read(f.name)).digest('hex'));
  const midi=buildSong(parseMidi(read('performance.mid')));
  assert.equal(midi.tracks.flatMap(t=>t.notes).length,18);
  assert.equal(midi.tracks[1].notes[0].start,0);
  assert.equal(midi.tracks[1].ccs[0].tick,0);
  assert.equal(midi.tracks[1].notes.at(-1).end,7680);
  assert.equal(midi.tempoMap[1].tick,3840);
  assert.equal(m.stemFiles.length,2);
  assert.equal(m.frames,Math.ceil(m.samples*m.fps/m.rate));
  assert.equal(read('mix.wav').length,44+m.samples*m.channels*m.bits/8);
  assert.equal(JSON.parse(read('performance.fulevel')).chart.level,'6');
  console.log('PASS',Date.now()-start,folder,m.region,m.frames,m.samples,m.files.map(f=>[f.kind,f.size]));
  }
}catch(e){
  console.error('Failed',e.message,await app.eval('[location.hash,document.body.innerText.slice(-900)]').catch(()=>null));
  await snap('error').catch(()=>{});
  throw e;
}finally{
  console.log('console errors',JSON.stringify(app.consoleErrors).slice(-620));
  await app.close();
}
