import {run} from './ui.mjs'
import path from 'node:path'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const name='wheel'+(process.env.FU_NARROW==='1'?'n':'');
await run(async({dir,a,$,txt,log,shot,rect,click,btn,key,wait,move,down,up})=>{
 fs.writeFileSync(path.join(a.dataRoot,'files.json'),JSON.stringify(['arcade.mid','piano-scenes.mid','audio-fixtures/pair/pulse.mid','audio-fixtures/pair/drift.mid'].map(n=>path.join(dir,n))));
 await btn('导入 MIDI');await wait(940);await click('.ed-modal-mask button','确定');await wait(2100);
 await click('.rail-item','音游');await wait(2050);
 const state=()=>$('document.querySelector(".lv-now")?.innerText');
 const test=expr=>a.waitFor(expr,{timeout:5500,message:expr})
 log(await $('[...document.querySelectorAll(".lv-sleeve")].slice(0,8).map(e=>[e.dataset.playlist,e.title])'))
 await click('.lv-sleeve[data-playlist]');await wait(1350);await test('!!document.querySelector(".lv-now")');
 const at=async n=>{await test('document.querySelector(".lv-now em")?.innerText.trim()==="'+n+' / 4" && !document.querySelector(".lv-now[aria-busy=true]")');await wait(370);log(n,await state())}
 const drag=async (selector,d,esc=false)=>{
   const r=await rect(selector,'',0,false), h=await rect('.lv-host','',0,false),x=r.left+.48*r.width,y=r.top+.5*r.height,dy=d*h.height*.12;
   await move(x,y);await down(x,y);
   for(let i=1;i<=9;i++){await move(x+i*.9,y+dy*i/9,1);await wait(17)}
   log('preview',await state());if(!esc&&d===-2)await shot(name+'-drag');
   if(esc)await key('Escape');await up(x+8,y+dy);await wait(700)
 }
 const idx=Number((await state()).split(' / ')[0]);
 const level=await $('document.querySelector(".lv-band-choice button.chosen")?.innerText')
 log('start',idx,level);await shot(name+'-enter')
 const expect=n=>at((idx-1+n+40)%4+1)
 await drag('.lv-now',-2);await expect(2);
 await drag('.lv-orbit',1);await expect(1);
 await drag('.lv-now',-1,true);await expect(1);
 await drag('.lv-now',2);await expect(-1);
 await key('ArrowDown');await expect(0);
 const p=await rect('.lv-now');
 await a.send('Input.dispatchMouseEvent',{type:'mouseWheel',deltaX:0,deltaY:100,x:p.left+55,y:p.top+20});await wait(800);await expect(1);
 await click('.lv-keys button','上一首');await expect(0);await key("S");await expect(1);await key("W");await expect(0)
 assert.equal(await $('document.querySelector(".lv-band-choice button.chosen")?.innerText'),level)
 await shot(name+'-after');await click('.lv-now');await wait(450);await test('!!document.querySelector(".lv-grid")')
 assert.equal(a.exceptions.length,0);log('drag/keyboard/wheel/no accidental selection/list PASS')
},{w:name.endsWith('n')?960:1440,h:name.endsWith('n')?660:900})
