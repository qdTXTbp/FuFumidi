// P0 #16, 67d134a79b7bfa4a. One disposable app profile for the grid, all
// three six-key productions and the paired-audio handoff. Text evidence only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
process.env.FU_NO_CAPTURE='1';
const {run}=await import('./ui.mjs');

const narrow=process.env.FU_NARROW==='1';
const lanes=['A','S','D','J','K','L'];
await run(async({a,$,dir,wait,log,click,rect,move,key,choose,btn})=>{
  const pick=(...files)=>fs.writeFileSync(path.join(a.dataRoot,'files.json'),
    JSON.stringify(files.map(file=>path.join(dir,file))));
  const journal=path.join(a.evidence,'grid-six.jsonl');
  const record=(action,observed)=>{
    assert.deepEqual(a.exceptions,[],action);
    fs.appendFileSync(journal,JSON.stringify({fingerprint:'67d134a79b7bfa4a',action,observed})+'\n');
    log('PASS',action,observed);
  };
  const q=s=>'document.querySelector('+JSON.stringify(s)+')';
  const all=s=>'[...document.querySelectorAll('+JSON.stringify(s)+')]';
  const until=(expr,timeout=12000)=>a.waitFor(expr,{timeout,interval:60,message:expr});
  const visible=selector=>until(q(selector)+'?.getClientRects().length');
  const src='.lv-grid [data-group="pl:default"]';
  const dst='.lv-grid [data-group^="pl:"]:not([data-group="pl:default"])';
  const songs=group=>all(group+' .lv-medallion')+'.map(b=>b.title)';
  const song=name=>src+' .lv-medallion[title='+JSON.stringify(name)+']';
  const from=song('piano-scenes')+' .lv-seal';
  const target=dst+' .lv-group-head button:first-child';
  const expected=['arcade','piano-scenes','drift'];
  const grid=async(action,items=[])=>{
    await until(songs(dst)+'.length==='+items.length+'&&!'+q('.lv-carried,.lv-drop-tip'));
    await wait(200);
    const state=await $('({screen:'+q('.lv-host')+'.dataset.screen,source:'+songs(src)+',target:'+songs(dst)+
      ',selected:'+all(src+' [data-song][aria-pressed=true]')+'.map(b=>b.title),title:'+q('.lv-print')+'?.title})');
    assert.deepEqual(state,{screen:'grid',source:expected,target:items,selected:['arcade'],title:'arcade'});
    record(action,state);
  };
  const center=async selector=>{
    const box=await rect(selector,'',0,false);
    const x=Math.round(box.left+box.width/2),y=Math.round(box.top+box.height/2);
    assert.ok(await $('!!document.elementFromPoint('+x+','+y+')?.closest('+JSON.stringify(selector)+')'),
      'Unreachable control: '+selector);
    return {x,y};
  };
  async function drag(kind,end) {
    const p=await center(from),z=await center(target);
    const touch=kind==='touch';
    const send=(phase,x,y)=>touch?a.send('Input.dispatchTouchEvent',{
      type:'touch'+phase,touchPoints:phase==='Cancel'||phase==='End'?[]:[{x,y,id:1,radiusX:2,radiusY:2,force:.5}]
    }):a.send('Input.dispatchMouseEvent',{
      type:({Start:'mousePressed',Move:'mouseMoved',End:'mouseReleased'})[phase],x,y,
      pointerType:kind,buttons:phase==='End'?0:1,button:'left',clickCount:1,force:phase==='End'?0:.54
    });
    if(touch)await a.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
    else await move(p.x,p.y);
    let active=false;
    try {
      await send('Start',p.x,p.y);active=true;
      for(let step=1;step<=12;step++) {
        await send('Move',Math.round(p.x+(z.x-p.x)*step/12),Math.round(p.y+(z.y-p.y)*step/12));
        await wait(18);
      }
      await visible('.lv-drop-tip');
      const valid=end!=='duplicate';
      assert.equal(await $('!!'+q('.lv-drop-tip.valid')),valid);
      assert.equal(await $('!!'+q(dst+'.targeted')),valid);
      if(valid)assert.ok(await $(q('.lv-drop-tip')+'.innerText.includes("Grid Six")'));
      if(end==='escape')await key('Escape');
      if(end==='blur')await a.send('Emulation.setFocusEmulationEnabled',{enabled:false});
      if(end==='blur'||end==='escape')await until('!'+q('.lv-carried,.lv-drop-tip'),3500);
      if(end==='escape')await wait(820); // Release after the normal click guard timeout.
      await send(end==='cancel'?'Cancel':'End',z.x,z.y);active=false;
    } finally {
      if(active)await send(touch?'Cancel':'End',z.x,z.y);
      if(touch)await a.send('Emulation.setTouchEmulationEnabled',{enabled:false});
      if(end==='blur')await a.send('Emulation.setFocusEmulationEnabled',{enabled:true});
    }
  }

  await click('.rail-item','音乐');await wait(900);
  pick('arcade.mid','piano-scenes.mid','audio-fixtures/pair/drift.mid');
  await click('.sidebar [data-guide=sidebar-import]');
  await click('.ed-modal-mask button','确定');
  await until(all('.song-list .si-name b')+'.length===3');
  await click('.sidebar button[title="新建歌单"]');
  await click('.pl-new input');await a.send('Input.insertText',{text:'Grid Six'});await key('Enter');
  await until('!'+q('.pl-new input'));
  await click('.sidebar [data-midi-list=default]');await wait(390);
  await click('.rail-item','音游');await wait(2100);
  await click('.lv-sleeve[data-group=all]');await visible(from);await wait(480);
  assert.equal(await $(q(target)+'.title'),'Grid Six');
  await click(song('arcade'));
  await visible('.lv-audition:enabled');
  await grid('select by click');
  await drag('mouse','escape');await grid('Escape then delayed release');
  // A hidden WebContents may still own focus when its CDP override is removed.
  // Verify that focus really moves before attributing any event to a window switch.
  await a.send('Emulation.setFocusEmulationEnabled',{enabled:false});
  const canBlur=await $('!document.hasFocus()');
  await a.send('Emulation.setFocusEmulationEnabled',{enabled:true});
  if(canBlur){
    await drag('mouse','blur');await grid('window loses focus');
  }else{
    log('SKIP native window blur: hidden Electron surface retained focus');
    fs.appendFileSync(journal,JSON.stringify({action:'window loses focus',skipped:'no native blur'})+'\n');
  }
  await drag('touch','cancel');await grid('touch cancellation');
  await drag('mouse','drop');await grid('copy by mouse',['piano-scenes']);
  await click('.toast-act','撤销');await grid('undo copy');
  await drag('pen','drop');await grid('copy by pen',['piano-scenes']);
  await click('.toast-act','撤销');await grid('undo pen copy');

  await click(song('arcade'));await key('Tab');
  await until('document.activeElement==='+q(song('piano-scenes')));
  for(const type of ['keyDown','keyUp'])await a.send('Input.dispatchKeyEvent',
    {type,key:'F10',code:'F10',modifiers:8,windowsVirtualKeyCode:121});
  await visible('dialog.lv-eject-menu[open]');
  assert.equal(await $(q('.lv-eject-menu header strong')+'.innerText'),'piano-scenes');
  await click('.lv-eject-menu button','Grid Six');
  await until('document.activeElement==='+q(song('piano-scenes')));
  await grid('keyboard menu copy and focus return',['piano-scenes']);
  await click('.toast-act','撤销');await grid('undo menu copy');
  // Duplicate rejection posts its own toast. Check it separately, after
  // verifying that each successful input exposes undo while it is available.
  await drag('mouse','drop');await grid('second copy by mouse',['piano-scenes']);
  await drag('mouse','duplicate');await grid('reject duplicate',['piano-scenes']);

  const pads='.rs-pads.six .rs-pad';
  const progress='Number('+q('.rs-line')+'?.getAttribute("aria-valuenow"))';
  const live=all(pads+'.live')+'.length';
  const keyboard=(k,type)=>a.send('Input.dispatchKeyEvent',
    {type,key:k.toLowerCase(),code:'Key'+k,windowsVirtualKeyCode:k.charCodeAt(0)});
  async function play(production,linked=false) {
    const menu='select[data-production]';
    await visible(menu);
    const index=await $('Array.from('+q(menu)+'.options).findIndex(o=>o.value==='+JSON.stringify(production)+')');
    assert.ok(index>=0);
    await choose(menu,index);
    assert.equal(await $(q(menu)+'.value'),production);
    assert.equal(await $(all('[data-lanes]')+'.length'),0);
    await click('.lv-cream.play:enabled');
    await click('button.play[title*="开始演奏"]:enabled');
    await visible('[data-rhythm-stage] .rs-hold');
    await until(progress+'>0');
    const readKeys=()=>$(all(pads+' kbd')+'.map(k=>k.innerText.trim())');
    assert.deepEqual(await readKeys(),lanes);
    assert.equal(await $(q('[data-rhythm-stage]')+'.dataset.show'),production);
    try {
      for(const k of lanes)await keyboard(k,'keyDown');
      await until(live+'===6',3000);
      await key('Escape');await visible('[data-resume]');
    } finally {for(const k of lanes)await keyboard(k,'keyUp');}
    assert.equal(await $('document.activeElement==='+q('[data-resume]')),true);
    const panel=await $(q('.rs-bill')+'.innerText');
    assert.equal(panel.includes('音频联动'),linked);
    const paused=await $(progress);
    await wait(350);assert.equal(await $(progress),paused);
    await key('Escape');await until('!'+q('[data-resume]')+'&&'+live+'===0&&'+progress+'>'+paused);
    assert.deepEqual(await readKeys(),lanes);
    const resumed=await $(progress);
    await click('.rs-hold');await visible('[data-resume]');
    await click('.rs-panel button','退出演奏');
    await until('!'+q('[data-rhythm-stage]'));
    if(await $(q('.ld-back')+'?.getClientRects().length'))await click('.ld-back');
    await visible(menu);
    record('six simultaneous inputs, pause, release, resume and quit',{production,linked,paused,resumed,keys:lanes});
  }
  await click('.lv-band-choice button[data-level="8"]');await wait(930);
  for(const production of ['classic','theatre','prism'])await play(production);
  await grid('return to the same grid after three productions',['piano-scenes']);

  // Keep the audio and MIDI pairing path in this same disposable instance.
  await click('.rail-item','音乐');await wait(900);await btn('音频曲库');await wait(400);
  pick('audio-fixtures/pair/pulse.wav');await click('[data-audio-import]');
  await btn('MIDI 联动');await wait(730);
  pick('audio-fixtures/pair/pulse.mid');await click('[data-pair-open]');await wait(1100);
  await btn('起音对齐建议');await btn('应用建议');await click('[data-pair-confirm]');await wait(480);
  await click('footer.line button','音游');await wait(2450);
  await visible('.lv-demo:enabled');
  await play('theatre',true);
  await click('[data-library=advanced]');await click('.rh-own button','音频联动 · 对齐');
  await visible('.pairing [data-pair-confirm]');
  record('reopen linked audio alignment',{ready:true});
},{w:narrow?1030:1440,h:narrow?710:900});
