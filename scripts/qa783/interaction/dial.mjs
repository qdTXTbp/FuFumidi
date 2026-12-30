import {start} from './rec.mjs'
import {run} from './ui.mjs'
import path from 'node:path'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const name='dial'+(process.env.FU_NARROW==='1'?'n':'');
await run(async({dir,a,$,txt,log,shot,rect,click,btn,key,wait,move,down,up})=>{
 fs.writeFileSync(path.join(a.dataRoot,'files.json'),JSON.stringify(['arcade.mid','piano-scenes.mid','audio-fixtures/pair/pulse.mid','audio-fixtures/pair/drift.mid'].map(n=>path.join(dir,n))));
 await btn('导入 MIDI');await wait(940);await click('.ed-modal-mask button','确定');await wait(2100);
 await click('.rail-item','音游');await wait(2050);
 const state=()=>$('document.querySelector(".lv-now")?.innerText');
 const test=expr=>a.waitFor(expr,{timeout:5500,message:expr})
 log(await $('[...document.querySelectorAll(".lv-sleeve")].slice(0,8).map(e=>[e.dataset.playlist,e.title])'))
 await click('.lv-sleeve[data-playlist]');await wait(1350);await test('!!document.querySelector(".lv-now")');
 const at=async n=>{await test('document.querySelector(".lv-now em")?.innerText.trim()==="'+n+' / 4" && !document.querySelector(".lv-now[aria-busy=true]")');await wait(370);log(n,await state())}

 const pos=async()=>Number(await $('document.querySelector(".lv-seek-ring")?.getAttribute("aria-valuenow")'));
 const length=Number(await $('document.querySelector(".lv-seek-ring")?.getAttribute("aria-valuemax")'));
 const selected=async()=>Number(await $('document.querySelector(".lv-rim")?.getAttribute("aria-valuenow")'));
 const initial=await selected();await at(initial);
 const turn=async (q,t,d,n=14,esc=false,action='drag',pointerType='mouse')=>{
   const box=await rect(q,'',0,false),R=q==='.lv-rim' ? .465 : .39;
   const pt=k=>[box.left+box.width*(.5+R*Math.sin(2*Math.PI*k)), box.top+box.height*(.5-R*Math.cos(2*Math.PI*k))];
   let [x,y]=pt(t);log('start drag',q,x,y,await $('document.elementFromPoint('+x+','+y+')?.parentElement?.parentElement?.getAttribute("class")'))
   const m=(type,buttons)=>a.send('Input.dispatchMouseEvent',{type,x,y,button:type==='mouseMoved'&&!buttons?'none':'left',buttons,clickCount:type==='mouseMoved'?0:1,pointerType})
   await m('mouseMoved',0);await m('mousePressed',1);
   if(action==='drag')for(let i=1;i<=n;i++){
     [x,y]=pt(t+d*i/n);await m('mouseMoved',1);await wait(19)
   }
   if(esc)await key('Escape');await m('mouseReleased',0);await wait(250);
 }
 const active=()=> $('document.querySelector(".lv-label")?.title')
 const verify=async (target,tolerance=100)=>{
    const read=await pos(); log('position',read,target,'track',await selected(),await active());
    assert.ok(Math.abs(read-target)<tolerance,read+' != '+target)
 }
 await shot(name+'-picker');log('length',length)
 const finish=start(a,21000,30)
 await turn('.lv-seek-ring',.3,0,0,false,'tap');await verify(length*.3)
 await turn('.lv-seek-ring',.95,.22,18);await verify(length*.52);
 await turn('.lv-seek-ring',.09,-.21,16,true);await verify(length*.52);
 await turn('.lv-seek-ring',.09,-.21,16);await verify(length*.31);
 await turn('.lv-seek-ring',.94,1.09,38);await verify(length)
 await turn('.lv-seek-ring',.01,-.8,30);await verify(length*.2)
 assert.equal(await selected(),initial);assert.notEqual(await active(),'暂停试听');
 await click('.lv-label');await wait(850);assert.equal(await active(),'暂停试听')
 await turn('.lv-seek-ring',.88,.18,12);await shot(name+'-playing');assert.ok((await pos())>length*.38)
 await click('.lv-label');await wait(300);let paused=await pos();await wait(500);await verify(paused,4);
 await click('.dial-readout input');await a.send('Input.insertText',{text:'0:03.750'});await key('Enter');await verify(3750,2)
 await click('.lv-label');await wait(470);assert.ok((await pos())>3800)
 await click('.lv-label');await wait(190);await turn('.lv-rim',.94,.172,20);await wait(900);await at((initial+1)%4+1);await verify(0)
 await turn('.lv-rim',.02,-.17,18,true);await wait(620);await at((initial+1)%4+1)
 await turn('.lv-rim',.02,-.17,18);await wait(900);await at(initial)
 await click('.lv-keys button','下一首');await wait(560);await at(initial%4+1)
 await finish(name);assert.equal(a.exceptions.length,0)
 log('PASS drag across zero/cancel/backwards/full turn/play/pause/seek/numeric/track switch')
},{w:name.endsWith('n')?960:1440,h:name.endsWith('n')?660:900})
