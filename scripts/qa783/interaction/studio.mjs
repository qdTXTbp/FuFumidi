import {run} from './ui.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

await run(async({a,$,dir,btn,click,move,up,down,rect,choose,shot,wait,log,key})=>{
  fs.writeFileSync(path.join(a.dataRoot,'files.json'),JSON.stringify([path.join(dir,'arcade.mid')]));
  await btn('导入 MIDI');await wait(940);await click('.ed-modal-mask button','确定');await wait(2100);
  await click('.rail-item','音游');await wait(1800);
  await click('.lv-sleeve[data-playlist]');await wait(1560);
  assert.match(await $('document.querySelector(".lv-now")?.innerText||""'),/arcade/i);
  await click('.lv-band-choice button[data-level="8"]');await wait(700);
  await click('#rh-tab-studio');await wait(720);
  await click('.rws-create','',2);
  const editor='.rh-editor';
  await rect(editor);
  await wait(510);
  const menu='.rh-editor .rh-row select:has(option[value=caption])';
  await choose(menu,4);
  assert.equal(await $(`document.querySelector('${menu}').value`),'caption');
  const lane='.re-surface .row-stage',text='QA-783',labels=()=>$(`[...document.querySelectorAll('${lane} .re-mark')].map(v=>v.title)`);
  const markers=await labels();
  const r=await rect(lane,'',0,false),scroll=await rect('.re-scroll','',0,false);
  const y=r.y+r.height/2;
  assert.equal(await $('document.querySelectorAll(".re-surface .row-key").length'),6);
  const points=Array.from({length:9},(_,i)=>Math.round(r.x+scroll.width*(.12+i*.05)));
  let x;
  for(const px of points){
    if(await $(`document.elementFromPoint(${px},${y})?.matches('.row-stage')`)){x=px;break;}
  }
  assert.ok(x,'No visible stage cue slot');
  await move(x,y);await down(x,y);await up(x,y);await wait(440);
  const field='.rh-editor .rh-row input[type=text][maxlength="240"]:not(.rh-field input)';
  await click(field);
  await a.send('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',modifiers:2,windowsVirtualKeyCode:65});
  await a.send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',modifiers:2,windowsVirtualKeyCode:65});
  await a.send('Input.insertText',{text});await key('Tab');await wait(540);
  const saved=await labels();
  log('PASS stage input',saved.slice(-5));
  assert.equal(saved.length,markers.length+1);
  assert.ok(saved.some(v=>v.endsWith(text)));
  const undo='.rh-editor button[title="撤销"]',redo='.rh-editor button[title="重做"]';
  await click(undo);await wait(300);
  assert.equal((await labels()).some(x=>x.includes(text)),false);
  await click(undo);await wait(300);
  assert.deepEqual(await labels(),markers);
  await click(redo);await click(redo);await wait(460);
  assert.deepEqual(await labels(),saved);
  // Drag a cue by one eighth of this two-bar strip and compare against its snapped timestamp.
  const cue='.row-stage button[title*="QA-783"]';
  const shift=async cancel=>{
    // A previously cancelled cue can still be moving back to its lane.
    // Require the same hit target before and after moving the pointer.
    await rect(cue);
    const center='(()=>{const e=document.querySelector('+JSON.stringify(cue)+'),b=e.getBoundingClientRect();'+
      'const x=b.left+b.width/2,y=b.top+b.height/2;return document.elementFromPoint(x,y)===e?{x,y}:null})()';
    let point;
    for(let n=0;n<8;n++){
      const p=await $(center);
      if(p){
        await move(p.x,p.y);
        const next=await $(center);
        if(next&&Math.abs(next.x-p.x)<1&&Math.abs(next.y-p.y)<1){point=next;break;}
      }
      await wait(120);
    }
    assert.ok(point,'The cue must remain under the pointer');
    const {x:cx,y:cy}=point,dx=Math.round(scroll.width*.125);
    await down(cx,cy);
    for(let i=1;i<=6;i++){await move(cx+dx*i/6,cy,1);await wait(65);}
    await a.waitFor('!!document.querySelector(".re-proposal")',{timeout:2000,message:'Cue drag shows snapped time'});
    const read=await $('document.querySelector(".re-proposal")?.innerText');
    assert.match(read,/^\d+ ms$/);
    if(cancel)await key('Escape');
    await up(cx+dx,cy);await wait(425);
    return read;
  };
  await shift(true);
  assert.deepEqual(await labels(),saved);
  const snap=await shift(false);
  const delta=await labels();
  assert.notDeepEqual(delta,saved);
  assert.ok(delta.some(label=>label.includes(snap)&&label.endsWith(text)));
  log('PASS cancel and drag',snap);
  await click(undo);await wait(360);assert.deepEqual(await labels(),saved);
  await click(cue);await wait(185);
  assert.ok(await $(`document.activeElement?.matches('${cue}')`),'Cue must be keyboard accessible');
  await key('ArrowRight');await wait(290);
  assert.notDeepEqual(await labels(),saved);
  await click(undo);await wait(340);assert.deepEqual(await labels(),saved);
  log('PASS keyboard cue nudge');
  await click('.rh-editor button','保存');await wait(550);await shot('cue');
  await click('.re-transport button','演示');
  await rect('.rs-hold');
  await a.waitFor('document.querySelector(".rs-message")?.innerText.includes("QA-783")',{timeout:12500,message:'Caption not displayed'});
  const keys=await $('Array.from(document.querySelectorAll(".rs-pad kbd"),k=>k.innerText.trim())');
  assert.deepEqual(keys,['A','S','D','J','K','L']);
  log('PASS stage preview',keys.join(' '));
  await shot('stage');await click('.rs-hold');await wait(390);await click('.rs-panel button','退出演奏');
  await wait(670);await rect(editor);
  assert.deepEqual(await labels(),saved);
  await click('.re-transport button','全曲试玩');await rect('.rs-hold');
  await wait(3600);
  for(const k of keys)await key(k);
  await click('.rs-hold');await wait(430);await click('.rs-panel button','退出演奏');await wait(610);
  await rect(editor);
  assert.deepEqual(await labels(),saved);
  assert.deepEqual(a.consoleErrors,[]);
  fs.writeFileSync(path.join(a.evidence,'studio.json'),JSON.stringify({markers,saved,keys},null,2));
  log('PASS six-key draft, undo redo, demo, rehearsal and exit');
},{w:1440,h:900});
