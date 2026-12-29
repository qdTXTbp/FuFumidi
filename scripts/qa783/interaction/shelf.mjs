import {run} from './ui.mjs'
import {start} from './rec.mjs'
import path from 'node:path'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const name='shelf'+(process.env.FU_NARROW==='1'?'n':'');
await run(async({dir,a,$,txt,log,shot,rect,click,btn,key,wait,move,down,up,choose})=>{
 const paths=['arcade.mid','piano-scenes.mid','audio-fixtures/pair/pulse.mid','audio-fixtures/pair/drift.mid'].map(n=>path.join(dir,n));
 fs.writeFileSync(path.join(a.dataRoot,'files.json'),JSON.stringify(paths));
 await click('.rail-item','音乐');await wait(1200);await click('.sidebar [data-guide=sidebar-import]');await wait(1100);await click('.ed-modal-mask button','确定');await wait(1500)
 const order=()=>$('[...document.querySelectorAll(".song-list .si-name b")].map(el=>el.innerText)');
 const expect=async rows=>{await wait(330);const got=await order();log('order',got);assert.deepEqual(got,rows)};
 const orig=['arcade','piano-scenes','pulse','drift'];
 const reordered=['drift','piano-scenes','pulse','arcade'];
 const type=text=>a.send('Input.insertText',{text});
 const stage=async(i=0,tx='.song-list .si-drag')=>{const b=await rect(tx,'',i);return [b.left+.54*b.width,b.top+b.height*.5];}
 const drag=async(i,target,j=0,ratio=.18,esc=false,tx='.song-list .si-drag')=>{
  const [x,y]=await stage(i,tx);
  const b=await rect(target,'',j),X=b.left+b.width*.4,Y=b.top+b.height*ratio;
  await move(x,y);await down(x,y);
  for(let m=1;m<=15;m++){await move(x+(X-x)*m/15,y+(Y-y)*m/15,1);await wait(19)}
  log('ghost',await $('document.querySelector(".midi-floating")?.innerText'))
  if(esc)await key('Escape');await up(X,Y);await wait(390)
 }
 const pick=async(i,modifiers)=>{
  const [x,y]=await stage(i,'.song-list .si-name')
  for(const [type,buttons] of [['mousePressed',1],['mouseReleased',0]])await a.send('Input.dispatchMouseEvent',{type,x,y,buttons,button:'left',modifiers,clickCount:1})
  await wait(240);
 }
 await expect(orig);
 await click('.sidebar button[title="新建歌单"]');await wait(250);await click('.pl-new input');await type('试验');await key('Enter');await wait(420)
 await click('[data-midi-list=default]');await wait(250)

 await click('.rail-item','音游');await wait(2200);
 const src='.lv-sleeve[data-playlist=default]',dst='.lv-sleeve[data-playlist]:not([data-playlist=default])';
 const counts=()=>$('[...document.querySelectorAll(".lv-sleeve[data-playlist]")].map(b=>b.title)');
 const count=async q=>Number(await $('document.querySelector('+JSON.stringify(q)+').querySelector("b").innerText'));
 const d=async(q,b,esc=false)=>{
   const r=await rect(q,'',0,false),t=await rect(b,'',0,false);
   const x=r.left+r.width*.52,y=r.top+r.height*.51,X=t.left+t.width*.56,Y=t.top+t.height*.5;
   await move(x,y);await wait(110);await down(x,y);
   for(let i=1;i<=19;i++){await move(x+(X-x)*i/19,y+(Y-y)*i/19,1);await wait(17)}
   log('target',await $('document.querySelector(".lv-drop-tip")?.innerText'),await $('document.querySelector("[data-level].aimed")?.innerText'));
   if(esc){await key('Escape');await wait(810)}
   await up(X,Y);await wait(490)
 }
 log(await counts());await shot(name+'-start');
 assert.equal(await count(src),4);assert.equal(await count(dst),0);
 const finish=start(a,18000,30)
 await d(src+' [data-disc]',dst,true);assert.equal(await count(dst),0);
 await d(src+' [data-disc]',dst);log(await counts());assert.equal(await count(dst),1);assert.equal(await count(src),4);
 await click('.toast-act','撤销');assert.equal(await count(dst),0);
 const startOrder=await counts();await d(src+' [data-spine]',dst);assert.deepEqual(await counts(),[...startOrder].reverse());
 await click('.toast-act','撤销');assert.deepEqual(await counts(),startOrder)
 const fav='.lv-sleeve[data-group=favorites]';
 const prev=await count(fav);
 await d(src+' [data-disc]',fav);assert.equal(await count(fav),prev+1)
 await click('.toast-act','撤销');assert.equal(await count(fav),prev)
 await d(src+' [data-disc]','.lv-hero');await wait(1400);
 assert(await $('!!document.querySelector(".lv-hero.listening")'));
 await click(src);await wait(950);
 await click('.lv-levels [data-level="5"]');await wait(350);
 const lev=()=>$('document.querySelector(".lv-levels button.chosen")?.innerText');
 await d('.lv-levels [data-level="5"]','.lv-levels [data-level="7"]',true);assert.equal(await lev(),'5');
 await d('.lv-levels [data-level="5"]','.lv-levels [data-level="7"]');assert.equal(await lev(),'7');
 await click('.lv-levels [data-level="8"]');await wait(460);await key('ArrowRight');await wait(700);assert.equal(await lev(),'9')
 await finish(name);await shot(name+'-rank');
 assert.equal(a.exceptions.length,0);log('shelf copy/favorite/playlist order/preview + rank swipe and cancel/arrow PASS');
},{w:name.endsWith('n')?960:1440,h:name.endsWith('n')?660:900})
