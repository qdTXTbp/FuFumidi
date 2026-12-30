// One hidden disposable profile. Exercise only the MIDI sidebar and the
// shared playback control through visible elements and native CDP input.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {run} from './ui.mjs';

process.env.FU_NO_CAPTURE='1';
await run(async({a,$,dir,wait,click,rect,move,down,up,key,log})=>{
  const trace=[];
  const ready=expr=>a.waitFor(expr,{timeout:16000,message:expr});
  const q=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const list=(selector,read)=>$('[...document.querySelectorAll('+JSON.stringify(selector)+')].map(e=>'+read+')');
  function record(action,observed){
    assert.deepEqual(a.exceptions,[],action);
    assert.deepEqual(a.consoleErrors,[],action);
    trace.push({action,observed});
    fs.writeFileSync(path.join(a.evidence,'library-gestures.json'),JSON.stringify(trace,null,2));
    log('PASS',action,observed);
  }
  async function point(selector,index=0,rx=.5,ry=.5){
    const b=await rect(selector,'',index);
    const x=b.left+b.width*rx,y=b.top+b.height*ry;
    assert.ok(await $('!!document.elementFromPoint('+x+','+y+')?.closest('+JSON.stringify(selector)+')'),selector+' must be reachable');
    return {x,y};
  }
  async function drag(from,to,preview,cancel=''){
    await move(from.x,from.y);await down(from.x,from.y);
    try{
      for(let i=1;i<=8;i++){
        await move(from.x+(to.x-from.x)*i/8,from.y+(to.y-from.y)*i/8,1);
        await wait(26);
      }
      await preview();
      if(cancel){await key(cancel);await move(to.x+2,to.y,1);}
    }finally{await up(to.x,to.y);}
    await wait(400);
  }
  const resize=async w=>{
    const before=await $(q(handle)+'.getAttribute("aria-valuemax")');
    await a.send('Emulation.setDeviceMetricsOverride',{width:w,height:900,deviceScaleFactor:1,mobile:false});
    // The sidebar recomputes its limits on the native resize notification.
    // Reading a still-consistent pair of OLD values can hide a pending resize.
    await a.waitFor('innerWidth==='+w+'&&'+q(handle)+'.getAttribute("aria-valuemax")!=='+JSON.stringify(before),
      {timeout:4800,message:'Sidebar fitted to window '+w});
  };
  await click('.rail-item','音乐');await wait(900);
  const handle='.sidebar-resizer';
  const width=async()=>{
    await a.waitFor('Math.abs(document.querySelector(".sidebar").getBoundingClientRect().width-Number('+
      q(handle)+'.getAttribute("aria-valuenow")))<2',{timeout:3200,message:'Wait for sidebar resize transition'});
    const info=await $('['+q(handle)+'.getAttribute("aria-valuenow"),'+q(handle)+'.getAttribute("aria-valuemax"),'+q('.sidebar')+'.getBoundingClientRect().width].map(Number)');
    assert.ok(info[0]<=info[1] && Math.abs(info[0]-info[2])<2,JSON.stringify(info));
    return info[0];
  };
  await click(handle);await key('Home');await wait(400);
  const originalWidth=await width();
  const changeWidth=async cancel=>{
    const start=await point(handle);
    await drag(start,{...start,x:start.x+52},async()=>{
      assert.equal(await width(),originalWidth+52);
      assert.ok(await $('document.body.classList.contains("resize-col")'));
    },cancel);
    assert.equal(await $('document.body.classList.contains("resize-col")'),false);
  };
  await changeWidth('Escape');
  assert.equal(await width(),originalWidth);
  await changeWidth();assert.equal(await width(),originalWidth+52);
  await click(handle);await key('ArrowLeft');await wait(420);assert.equal(await width(),originalWidth+32);
  await key('End');await wait(480);
  const wide=await width();
  await resize(780);await wait(600);
  const narrow=await width();
  assert.ok(narrow<wide);
  await resize(1440);await wait(620);assert.equal(await width(),wide);
  await resize(780);await wait(550);await click(handle);await key('ArrowRight');await wait(390);
  assert.equal(await width(),narrow);
  await key('Home');await wait(420);await resize(1440);await wait(600);
  assert.equal(await width(),originalWidth);
  record('sidebar mouse preview, Escape, keyboard bounds and window size restoration',{originalWidth,wide,narrow});

  const files=['arcade.mid','piano-scenes.mid','audio-fixtures/pair/pulse.mid','audio-fixtures/pair/drift.mid'].map(name=>path.join(dir,name));
  const originals=files.map(file=>fs.readFileSync(file));
  const def='.pl-playlist[data-midi-list=default]',target=await point(def);
  for(const type of ['dragEnter','dragOver','drop']){
    await a.send('Input.dispatchDragEvent',{type,...target,data:{items:[],files,dragOperationsMask:1}});
  }
  const songs='.song-list .si-name b';
  await ready('document.querySelectorAll('+JSON.stringify(songs)+').length===4');
  await ready('[...document.querySelectorAll('+JSON.stringify(songs)+')].every(e=>e.title && e.textContent.trim()===e.title)');
  const order=await list(songs,'e.title');
  assert.deepEqual(order.map(s=>s.toLowerCase()).sort(),['arcade','drift','piano-scenes','pulse']);
  record('MIDI sidebar drop into default playlist',order);
  await click(songs);await ready(q('#pb-progress:enabled'));await wait(480);
  if(await $('!!'+q('.tp-play.playing')))await click('.playerbar .tp-play');
  assert.equal(await $('!!'+q('.playerbar.audio-player')),false);
  const pos=()=>$('Number('+q('#pb-progress')+'.value)');
  const seek=async(cancel,ratio=.74)=>{
    const start=await point('#pb-progress',0,.18),to=await point('#pb-progress',0,ratio);
    await drag(start,to,async()=>assert.ok(Math.abs(await pos()-ratio)<.06),cancel);
  };
  const prior=await pos();
  await seek('Escape');assert.ok(Math.abs(await pos()-prior)<.005);
  await seek();const landed=await pos();assert.ok(Math.abs(landed-.74)<.06);
  await seek('Tab',.32);assert.ok(Math.abs(await pos()-landed)<.005);
  await click('#pb-progress');await key('Home');assert.ok(await pos()<.005);
  await key('End');assert.ok(await pos()>.98);
  await key('Home');assert.ok(await pos()<.005);
  record('paused MIDI seek, Escape, focus departure and native Home/End',{prior,landed});

  await click('.sidebar button[title="新建歌单"]');await click('.pl-new input');
  await a.send('Input.insertText',{text:'QA-783'});await key('Enter');await wait(550);
  const pl='.pl-playlist',ids=()=>list(pl,'e.dataset.midiList');
  const original=await ids();assert.equal(original.length,2);
  const other=original[1];assert.equal(original[0],'default');
  await click(def);await wait(490);
  async function sortRow(grip,row,cancel){
    const start=await point(grip,1),end=await point(row,0,.37,.15);
    await drag(start,end,async()=>ready(q('.midi-floating:not(.invalid)')),cancel);
    assert.equal(await $('!!'+q('.midi-floating')),false);
  }
  await sortRow('.pl-playlist .pl-drag',pl,'Escape');assert.deepEqual(await ids(),original);
  await sortRow('.pl-playlist .pl-drag',pl);assert.deepEqual(await ids(),[other,'default']);
  await click('.toast-act','撤销');await wait(390);assert.deepEqual(await ids(),original);
  await click(def);await key('ArrowDown');
  const focusedList=()=>$('document.activeElement?.dataset.midiList');
  assert.equal(await focusedList(),other);
  await key('Alt+ArrowUp');assert.deepEqual(await ids(),[other,'default']);assert.equal(await focusedList(),other);
  await key('Alt+ArrowDown');assert.deepEqual(await ids(),original);assert.equal(await focusedList(),other);
  assert.ok(await $('!!'+q(def+'[aria-current=true]')));
  record('playlist drag, cancel, undo and Alt+arrows preserve active list and focus',await list(pl+' .pl-name','e.title'));

  const p=await point(def);await move(p.x,p.y);
  for(const [type,buttons] of [['mousePressed',2],['mouseReleased',0]]){
    await a.send('Input.dispatchMouseEvent',{type,...p,buttons,button:'right',clickCount:1});
  }
  await click('.pl-ctx-menu button','批量管理歌单');await wait(530);
  const bm='.bm-list .bm-item',checks=bm+' input[type=checkbox]',names=()=>list(bm+' .bm-name','e.title');
  assert.deepEqual(await names(),order);
  await click(checks,'',1);await click(checks,'',2);
  const selected=()=>list(bm+':has(input:checked) .bm-name','e.title');
  const group=order.slice(1,3);
  assert.deepEqual(await selected(),group);
  await sortRow(bm+' .bm-drag',bm,'Escape');
  assert.deepEqual(await names(),order);assert.deepEqual(await selected(),group);
  await sortRow(bm+' .bm-drag',bm);
  assert.deepEqual(await names(),[...group,order[0],order[3]]);
  const buttons=direction=>bm+':has(input:checked) button[aria-label="'+direction+'"]';
  assert.deepEqual(await list(buttons('上移'),'e.disabled'),[true,true]);
  await click(buttons('下移'));assert.deepEqual(await names(),order);
  await click(buttons('下移'));assert.deepEqual(await names(),[order[0],order[3],...group]);
  assert.deepEqual(await list(buttons('下移'),'e.disabled'),[true,true]);
  const focusedSong=()=>$('document.activeElement?.closest(".bm-item")?.querySelector(".bm-name")?.title');
  assert.equal(await focusedSong(),group[0]);
  await key('Alt+ArrowUp');assert.deepEqual(await names(),order);assert.equal(await focusedSong(),group[0]);
  assert.deepEqual(await selected(),group);
  await key('Escape');await ready('!'+q('.bm-list'));
  assert.deepEqual(await list(songs,'e.title'),order);
  files.forEach((file,i)=>assert.ok(fs.readFileSync(file).equals(originals[i]),path.basename(file)));
  record('batch group move, cancel, boundaries, focus and keyboard restoration with unchanged MIDI files',order);
},{w:1440,h:900});
