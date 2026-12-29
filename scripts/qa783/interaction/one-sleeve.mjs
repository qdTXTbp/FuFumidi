import {run} from './ui.mjs';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
await run(async({dir,a,$,log,rect,click,btn,wait,move,down,up})=>{
 fs.writeFileSync(path.join(a.dataRoot,'files.json'),JSON.stringify([path.join(dir,'arcade.mid')]));
 await btn('导入 MIDI');await wait(940);await click('.ed-modal-mask button','确定');await wait(1850);
 const rail=await rect('.rail-item','音游'), x=rail.left+rail.width/2, y=rail.top+rail.height/2;
 await move(x,y);await down(x,y);await up(x,y);
 const q='.lv-sleeve[data-playlist="default"]';
 const test=expr=>a.waitFor(expr,{timeout:7200,message:expr});
 await test("!!document.querySelector('"+q+"')");
 const read=()=>$("(()=>{let b=document.querySelector('"+q+"');return ['.sidebar','.lv-home','.lv-shelf','"+q+"'].map(sel=>{let v=document.querySelector(sel),r=v?.getBoundingClientRect();return [r?.left|0,r?.width|0,r?.top|0,v?.scrollLeft||0]})})()");
 const start=Date.now(),record=async()=>log(Date.now()-start,JSON.stringify(await read()));
 await record();await wait(180);await record();
 if(process.env.FU_SLOW)await wait(2000);
 const b=await rect(q,'',0,false),cx=b.x+b.width/2,cy=b.y+b.height/2;
 await move(cx,cy);
 for(const ms of [10,40,115,105,300]){await wait(ms);await record()}
 const hit=await $('document.elementFromPoint('+cx+','+cy+')?.closest("button")?.title');
 log('first hit',hit);assert.equal(hit,'默认歌单 · 1');
 await down(cx,cy);await up(cx,cy);
 await test('document.querySelector(".lv-now")?.innerText.includes("arcade")');log('single selected');
},{w:1440,h:900});
