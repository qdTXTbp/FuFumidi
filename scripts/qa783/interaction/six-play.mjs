import {start} from './rec.mjs'
import {run} from './ui.mjs'
import path from 'node:path'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const name='six-play'+(process.env.FU_NARROW==='1'?'n':'');
await run(async({dir,a,$,txt,log,shot,rect,click,btn,key,wait,move,down,up})=>{
 fs.writeFileSync(path.join(a.dataRoot,'files.json'),JSON.stringify(['arcade.mid','piano-scenes.mid','audio-fixtures/pair/pulse.mid','audio-fixtures/pair/drift.mid'].map(n=>path.join(dir,n))));
 await btn('导入 MIDI');await wait(940);await click('.ed-modal-mask button','确定');await wait(2100);
 await click('.rail-item','音游');await wait(2050);
 const state=()=>$('document.querySelector(".lv-now")?.innerText');
 const test=expr=>a.waitFor(expr,{timeout:5500,message:expr})
 log(await $('[...document.querySelectorAll(".lv-sleeve")].slice(0,8).map(e=>[e.dataset.playlist,e.title])'))
 await click('.lv-sleeve[data-playlist]');await wait(1350);await test('!!document.querySelector(".lv-now")');

 await wait(640);
 log('pre',await state());if(!(await state()).includes('arcade'))throw Error('wrong song')
 await shot(name+'-picker')
 assert.equal(await $('document.querySelectorAll("[data-lanes]").length'),0)
 await click('.lv-band-choice button[data-level="8"]');await wait(970)
 await click('.lv-demo');await test('!!document.querySelector(".rs-hold")')
 await wait(310)
 const geo=await $('Array.from(document.querySelectorAll(".rh-stage canvas"),v=>[v.width,v.height])');log('surfaces',geo)
 for(const [w,h] of geo)assert.ok(Math.max(w,h)<=1920&&Math.min(w,h)<=1080);
 assert.equal(await $('document.querySelectorAll(".rs-pads .rs-pad").length'),6)
 const finish=start(a,16100,30);
 await wait(5300);log(await txt());await shot(name+'-p');await wait(4210);await shot(name+'-h');await finish(name);
 assert.equal(a.exceptions.length,0);
},{w:1440,h:900})
