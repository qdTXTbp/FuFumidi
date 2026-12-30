// Exercise real focus, keyboard and pointer behavior in an isolated profile.
// Only the picker input and disposable QA files come from outside the UI.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {run} from './ui.mjs';

process.env.FU_NO_CAPTURE='1';

// The dialogue reference picker accepts 3–10 s. Retain the PCM format and
// channel layout of the generated pulse fixture and shorten only its copy.
function referenceWav(wav){
  let rate;
  for(let at=12;at+8<=wav.length;){
    const id=wav.toString('ascii',at,at+4),size=wav.readUInt32LE(at+4);
    if(id==='fmt ') rate=wav.readUInt32LE(at+16);
    if(id==='data'){
      const bytes=rate*6;
      assert.ok(bytes>0&&bytes<=size&&at+8+bytes<=wav.length);
      const out=Buffer.from(wav.subarray(0,at+8+bytes));
      out.writeUInt32LE(out.length-8,4);
      out.writeUInt32LE(bytes,at+4);
      return out;
    }
    at+=8+size+(size&1);
  }
  assert.fail('Missing PCM data in the local pulse fixture');
}

await run(async({a,$,dir,wait,click,rect,btn,log,key,move,down,up})=>{
  const midi=path.join(dir,'arcade.mid'),wav=path.join(dir,'audio-fixtures','pair','pulse.wav');
  const reference=path.join(dir,'reference-6s.wav'),original=fs.readFileSync(wav);
  fs.writeFileSync(reference,referenceWav(original),{flag:'wx'});
  const pick=file=>fs.writeFileSync(path.join(a.dataRoot,'files.json'),JSON.stringify([file]),{flag:'wx'});
  const ready=expr=>a.waitFor(expr,{timeout:14000,message:expr});
  const focus=q=>ready('document.activeElement?.matches('+JSON.stringify(q)+')');
  const tab=async id=>{await click('.gp-tab[data-view='+id+']');await wait(880);};
  const trace=[];
  function record(action,details){
    assert.deepEqual(a.consoleErrors,[],action);
    trace.push({action,details});
    fs.writeFileSync(path.join(a.evidence,'workbench-controls.json'),JSON.stringify(trace,null,2));
    log('PASS',action,details);
  }
  async function wave(host){
    const root=host+' .wave-region';
    const read=()=>$('Object.fromEntries([...document.querySelectorAll('+JSON.stringify(root+' [role=slider]')+
      ')].map(e=>[e.dataset.wave,Number(e.getAttribute("aria-valuenow"))]))');
    await rect(root+' .timebar[aria-disabled=false]');
    const box=await rect(root),startX=box.left+.22*box.width,endX=box.left+.64*box.width,y=box.top+.74*box.height;
    assert.ok(box.width>120&&box.height>30,host+' needs room for the waveform');
    async function drag(x,to,cy,cancel=false){
      assert.ok(await $('!!document.elementFromPoint('+x+','+cy+')?.closest('+JSON.stringify(root)+')'));
      await move(x,cy);await down(x,cy);
      try{
        for(let i=1;i<=6;i++){await move(x+(to-x)*i/6,cy,1);await wait(32);}
        if(cancel){
          assert.notEqual((await read()).start,undefined,'the range must preview before cancellation');
          await key('Escape');
        }
      }finally{await up(to,cy);await wait(200);}
    }
    const initial=await read();
    await drag(startX,endX,y,true);
    assert.deepEqual(await read(),initial,'Escape must discard the entire selection preview');
    await drag(startX,endX,y);
    const range=await read();
    assert.ok(range.start>0&&range.end>range.start&&range.move===range.start);
    const end=root+' [data-wave=end]';
    await click(end);await focus(end);await key('ArrowLeft');
    const shortened=await read();
    assert.ok(Math.abs(shortened.end-range.end+.01)<.0001,'ArrowLeft should shorten the region by one centisecond');
    const mid=box.left+.45*box.width;
    await drag(mid,mid+box.width*.11,y);
    const moved=await read();
    assert.ok(moved.start>shortened.start);
    assert.ok(Math.abs(moved.end-moved.start-(shortened.end-shortened.start))<.0001);
    const playhead=await rect(root+' .playhead','',0,false);
    const grab=playhead.right-1;
    await drag(grab,grab+box.width*.1,box.top+6);
    const sought=await read();
    const duration=await $('Number(document.querySelector('+JSON.stringify(root+' .timebar')+').getAttribute("aria-valuemax"))');
    assert.ok(Math.abs(sought.seek-moved.seek-duration*.1)<duration/box.width+.011,'playhead edge must not jump to the grab point');
    record(host+' wave selection, Escape, keyboard trim, move and seek',{initial,range,shortened,moved,sought,duration});
  }

  const part=process.env.FU_RECHECK;
  if(part==='model-focus'){
    await checkModel();
    assert.deepEqual(a.exceptions,[]);
    return;
  }
  if(part==='wave'){
    await click('.rail-item','工作台');await wait(850);
    await checkAudio();
    assert.deepEqual(a.exceptions,[]);
    assert.ok(fs.readFileSync(wav).equals(original));
    return;
  }

  pick(midi);await btn('导入 MIDI');await wait(900);await click('.ed-modal-mask button','确定');await wait(1900);
  await click('.rail-item','音乐');await wait(740);
  await click('.music-switch [role=tab]','乐谱');await wait(700);
  const preview='.score-actions button[aria-label="分页预览"]';
  const options='.score-actions button[aria-label="显示选项"]';
  await ready('document.querySelector('+JSON.stringify(preview+':enabled')+')');
  await click(options);await focus('.score-options select');
  await key('Escape');await focus(options+'[aria-expanded=false]');
  await click('.score-menu-button');await focus('.score-output button:first-child');
  await key('End');await focus('.score-output button:last-child');
  await key('Escape');await focus('.score-menu-button[aria-expanded=false]');
  await key('ArrowUp');await focus('.score-output button:last-child');
  await key('Escape');await focus('.score-menu-button[aria-expanded=false]');
  await click(preview);await focus('.pv-overlay [autofocus]');
  await ready('document.querySelector(".pv-paper img")?.naturalWidth>0');
  const pages=await $('document.querySelector(".pv-viewer-card .pv-title small").innerText');
  const count=await $('document.querySelectorAll(".pv-overlay .pv-thumb").length');
  assert.equal(count||1,Number(pages.split('/').at(-1)));
  if(count>1){
    await key('End');await ready('document.querySelector(".pv-thumb:last-child[aria-current=page]")');
    await key('Home');await ready('document.querySelector(".pv-thumb:first-child[aria-current=page]")');
  }
  await key('Escape');await focus(preview);
  record('score display, export menu and preview restore their triggers',{pages,thumbnails:count});
  if(part==='score-focus')return;
  await click('.rail-item','工作台');await wait(850);
  await click('[data-edit-project]');
  await focus('[data-edit-project][aria-expanded=true]');
  await key('Tab');await focus('[data-edit-save]');
  await key('Escape');await focus('[data-edit-project][aria-expanded=false]');
  await tab('singer');
  await click('[data-guide=sing-tools]');await focus('[data-guide=roll-project]');
  await key('ArrowDown');await focus('[data-guide=roll-voices]');
  await key('Home');await focus('[data-guide=roll-project]');
  await key('Escape');await focus('[data-guide=sing-tools][aria-expanded=false]');
  pick(midi);await click('[data-guide=roll-midi]:enabled');
  await focus('.pick-list li:first-child button');
  await key('End');await focus('.pick-list li:last-child button');
  await key('Escape');await focus('[data-guide=roll-midi]');
  await ready('!document.querySelector(".pick-list")');
  record('project, singer tools and MIDI track picker return focus on Escape');

  await checkAudio();
  async function checkAudio(){
    await tab('cover');
    await click('[data-cover-step="0"]');await key('ArrowRight');await focus('[data-cover-step="1"]');
    assert.equal(await $('document.querySelector(".cv-nav [aria-current=step]").dataset.coverStep'),'0');
    pick(wav);await click('[data-guide=cover-pick-audio]:enabled');
    await wave('.comparison');
    await tab('dialogue');
    pick(reference);await click('[data-dlg-pick]:enabled');
    await wave('.dialogue-wave');
    const speed=()=>$('document.querySelector("#dlg-speed").value');
    await click('#dlg-speed');const before=await speed();
    for(const [keyName,expected] of [['Escape',before],['Enter','1.45']]){
      await key('Enter');await focus('.ns-pop .numslider-num');
      await key('Ctrl+a');await a.type('1.45');await key(keyName);await focus('#dlg-speed');
      assert.equal(await speed(),expected);
    }
    record('precise slider input cancels or commits once',{before,after:await speed()});
  }

  await checkModel();
  assert.ok(fs.readFileSync(wav).equals(original));

  async function checkModel(){
    await click('.rail-item','创作');await wait(1000);
    await click('[data-guide=mode-universal]');await wait(650);
    await key('ArrowRight');await focus('[data-guide=mode-piano]');
    assert.equal(await $('document.querySelector("[data-guide=mode-universal]").getAttribute("aria-pressed")'),'true');
    const model='.tm-options .tm-model[aria-pressed=true]';
    const selected=()=>$('document.querySelector('+JSON.stringify(model)+').innerText');
    await click(model);const chosen=await selected();
    await key('End');await focus('.tm-options .tm-model:last-of-type');
    await key('Home');await focus('.tm-options .tm-model:first-of-type');
    assert.equal(await selected(),chosen);
    await click('[data-guide=mode-separate]');await wait(710);
    await a.send('Emulation.setDeviceMetricsOverride',{width:715,height:525,deviceScaleFactor:1,mobile:false});
    await wait(450);
    const trigger='.tr-pill.ghost-like[aria-haspopup=dialog]';
    await click(trigger);await focus('.sep-search input');
    await a.type('qa-783-search');
    await click('.sep-search button');await focus('.sep-search input');
    assert.equal(await $('document.activeElement.value'),'');
    await key('Tab');await focus('.sep-tools .tr-pills button:first-of-type');
    await key('End');await focus('.sep-tools .tr-pills button:last-of-type');
    const pane=await rect('.sep-pane','',0,false);
    assert.ok(pane.left>=0&&pane.top>=0&&pane.right<=716&&pane.bottom<=526);
    await key('Escape');await focus(trigger+'[aria-expanded=false]');
    await ready('!document.querySelector(".sep-scrim")');
    record('model navigation without activation, narrow search, Tab, End and Escape',{chosen,pane});
  }
},{w:1360,h:860});
