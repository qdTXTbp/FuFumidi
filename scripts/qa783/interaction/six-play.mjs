import {start} from './rec.mjs'
import {run} from './ui.mjs'
import path from 'node:path'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const production=process.env.FU_PRODUCTION||'theme';
const mode=['theme','classic','theatre','prism'].indexOf(production);
assert.ok(mode>=0);
const manual=process.env.FU_MANUAL==='1';
const profile=process.env.FU_PROFILE || '';
const quality=['fast','balanced','fine'].indexOf(profile);
if(profile)assert.ok(quality>=0&&mode>0&&!manual);
const narrow=process.env.FU_NARROW==='1';
const shownSeconds=at=>{
 const match=/^(\d+):(\d+)/.exec(at||'');
 return match?Number(match[1])*60+Number(match[2]):-1;
};
const name='six-play-'+production+(manual?'-input':'')+(process.env.FU_NARROW==='1'?'n':'');
await run(async({dir,a,$,txt,log,shot,rect,click,btn,choose,key,wait,move,down,up})=>{
 fs.writeFileSync(path.join(a.dataRoot,'files.json'),JSON.stringify(['arcade.mid','piano-scenes.mid','audio-fixtures/pair/pulse.mid','audio-fixtures/pair/drift.mid'].map(n=>path.join(dir,n))));
 await btn('导入 MIDI');await wait(940);await click('.ed-modal-mask button','确定');await wait(2100);
 await click('.rail-item','音游');await wait(2050);
 const state=()=>$('document.querySelector(".lv-now")?.innerText');
 const test=expr=>a.waitFor(expr,{timeout:5500,message:expr})
 log(await $('[...document.querySelectorAll(".lv-sleeve")].slice(0,8).map(e=>[e.dataset.playlist,e.title])'))
 await click('.lv-sleeve[data-playlist]');await wait(1350);await test('!!document.querySelector(".lv-now")');

 await wait(640);
 log('pre',await state());if(!(await state()).includes('arcade'))throw Error('wrong song')
 if(mode)await choose('select[data-production]',mode);
 assert.equal(await $('document.querySelector("select[data-production]").value'),production);
 if(profile){
   await click('[data-rhythm-options]');
   await test('!!document.querySelector("[data-setting=diagnostics]")');
   await choose('[data-setting=quality] select',quality);
   const layout=['flat','depth','arc'][quality];
   await choose('[data-setting=projection] select',quality+1);
   assert.equal(await $('document.querySelector("[data-setting=quality] select").value'),profile);
   assert.equal(await $('document.querySelector("[data-setting=projection] select").value'),layout);
   const field='[data-setting=diagnostics]';
   await click(field);
   assert.equal(await $('document.querySelector("[data-setting=diagnostics]").getAttribute("aria-checked")'),'true');
   await click('[data-settings-close]');
   await wait(400);
   await click('[data-rhythm-options]');
   await test('!!document.querySelector("[data-setting=diagnostics]")');
   assert.equal(await $('document.querySelector("[data-setting=diagnostics]").getAttribute("aria-checked")'),'true','Diagnostic HUD did not persist');
   await click('[data-settings-close]');
   await wait(400);
 }else await shot(name+'-picker')
 assert.equal(await $('document.querySelectorAll("[data-lanes]").length'),0)
 await click('.lv-band-choice button[data-level="8"]');await wait(970)
 if(manual){
   await click('.lv-cream.play');await test('!!document.querySelector(\'button.play[title*="开始演奏"]\')');
   await wait(480);await click('button.play[title*="开始演奏"]');
 }else await click('.lv-demo');
 await test('!!document.querySelector(".rs-hold")')
 await wait(310)
 const geo=await $('Array.from(document.querySelectorAll(".rh-stage canvas"),v=>[v.width,v.height])');log('surfaces',geo)
 for(const [w,h] of geo)assert.ok(Math.max(w,h)<=1920&&Math.min(w,h)<=1080);
 assert.equal(await $('document.querySelectorAll(".rs-pads .rs-pad").length'),6)
 assert.equal(await $('document.querySelector(".rh-stage").dataset.show'),production);
 assert.deepEqual(await $('Array.from(document.querySelectorAll(".rs-pad kbd"),k=>k.innerText.trim())'),['A','S','D','J','K','L']);
 if(profile){
   const samples=[], started=Date.now();
   const data=()=> $('(()=>{const d=document.querySelector(".rs-diag");if(!d)return null;const pads=Array.from(document.querySelectorAll(".rs-pad kbd"),pad=>pad.innerText.trim());return {keys:pads,at:document.querySelector(".rs-time")?.innerText,value:d.innerText,stage:document.querySelector(".rh-stage")?.dataset.show,sequence:Number(d.dataset.window),frames:Number(d.dataset.frames),elapsed:Number(d.dataset.elapsed),worst:Number(d.dataset.maxFrame)}})()');
   while(Date.now()-started<18500){
     const point=await data();
     if(point){
       assert.deepEqual(point.keys,['A','S','D','J','K','L']);
       assert.equal(point.stage,production);
       assert.match(point.value,/^(?:<0\.1|\d+(?:\.\d+)?) FPS · P95 \d+\.\d ms$/);
       assert.ok(point.frames>0&&point.elapsed>=1000&&point.worst>0,'Invalid diagnostic interval');
       if(point.sequence!==samples.at(-1)?.sequence){
         assert.ok(point.sequence>(samples.at(-1)?.sequence||0));
         samples.push(point);
       }
       if(shownSeconds(point.at)>=13)break;
     }
     await wait(370);
   }
   const finalAt=await $('document.querySelector(".rs-time")?.innerText');
   log('profile',production,profile,JSON.stringify(samples.map(p=>[p.at,p.value])));
   fs.writeFileSync(path.join(a.evidence,'six-profile.json'),JSON.stringify({production,profile,geo,finalAt,samples,offscreenHz:Number(process.env.FU_OFFSCREEN_HZ)||null,started,ended:Date.now()},null,2),{flag:'wx'});
   assert.ok(samples.length,'No HUD samples. Check hidden window throttling and display availability.');
   assert.ok(samples.length>=7,'Fewer than seven complete measurement windows');
   assert.ok(samples.some(p=>p.frames*1000/p.elapsed>2),'Background throttling: not a valid performance run');
   assert.ok(shownSeconds(finalAt)>=13);
   await click('.rs-hold');
   await test('!!document.querySelector("[data-resume]")');await wait(370);
   await click('.rs-panel button','退出演奏');await wait(550);
   return;
 }
 if(manual){
   await test('document.querySelector(".rs-time")?.innerText.startsWith("0:01")');
   for(const k of ['A','S','D','J','K','L']){await key(k);await wait(120)}
   await shot(name+'-playing');await click('.rs-hold');
   await test('!!document.querySelector("[data-resume]")');
   const time=()=> $('document.querySelector(".rs-time")?.innerText');
   await wait(390);const held=await time();await wait(640);assert.equal(await time(),held);
   log('pause',held);await click('[data-resume]');
   await test('!document.querySelector("[data-resume]")');
   await wait(1550);await shot(name+'-resume');
   for(const k of ['L','K','J','D','S','A']){await key(k);await wait(100)}
   await a.waitFor('!!document.querySelector("[data-stage-summary] [data-retry]:enabled")',{timeout:23000,message:'missing summary'});
   log('final',await $('document.querySelector("[data-stage-summary]").innerText'));
   await shot(name+'-summary');await click('[data-retry]');
   await test('!!document.querySelector(".rs-hold")');await wait(520);
   assert.equal(await $('document.querySelector(".rh-stage").dataset.show'),production);
   await shot(name+'-retry');await click('.rs-hold');await wait(550);
   await click('.rs-panel button','退出演奏');await wait(880);
   assert.equal(a.exceptions.length,0);return;
 }
 const finish=start(a,16100,30);
 await wait(5300);log(await txt());await shot(name+'-p');await wait(4210);await shot(name+'-h');await finish(name);
 assert.equal(a.exceptions.length,0);
},{w:narrow?1030:1440,h:narrow?710:900})
