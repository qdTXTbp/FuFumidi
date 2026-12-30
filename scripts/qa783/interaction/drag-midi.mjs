import {run} from './ui.mjs'
import {start} from './rec.mjs'
import path from 'node:path'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const name='drag-midi'+(process.env.FU_NARROW==='1'?'n':'');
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
 const finish=start(a,20000,30)
 await click('#sidebar-search');await type('r');await expect(['arcade','drift'])
 await drag(1,'.song-list .song-item',0,.15,true);await expect(['arcade','drift'])
 await drag(1,'.song-list .song-item',0,.15);await expect(['drift','arcade'])
 await click('.pl-search button');await expect(reordered)
 await click('.toast-act','撤销');await expect(orig);
 await pick(0,2);await pick(2,2);
 log('selected',await $('document.querySelector(".batch-count")?.innerText'))
 assert.equal(await $('document.querySelectorAll(".song-item.batch-sel").length'),2)
 await drag(2,'.pl-playlist',1,.5)
 const count=()=> $('document.querySelectorAll(".pl-playlist em")[1]?.innerText')
 log('count',await count());assert.equal(await count(),'2')
 await click('.toast-act','撤销');await wait(280);assert.equal(await count(),'0');
 await drag(2,'[data-midi-list=favorites]',0,.5)
 assert.equal(await $('document.querySelector("[data-midi-list=favorites] em")?.innerText'),'2')
 await click('.song-batch-bar button','完成');await wait(450);await expect(orig)
 await drag(1,'.rail-item',1,.25);await expect(orig)
 await choose('.lib-sort',1);await wait(370);log('sorted',await $('document.querySelector(".lib-sort")?.value'))
 await drag(3,'.song-list .song-item',0,.25);await choose('.lib-sort',0);await expect(orig)
 await drag(3,'.song-list .song-item',0,.25);await expect(['drift',...orig.slice(0,3)])
 await shot(name+'-moved');await finish(name);
 assert.equal(a.exceptions.length,0);log('PASS filtered order + cancel + undo + multi + reference + favorite + invalid + sort')
},{w:1440,h:900})
