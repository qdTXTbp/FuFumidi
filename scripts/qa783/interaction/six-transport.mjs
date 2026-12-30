// Run with the isolated, generated chirp fixture directory and an evidence
// directory. Disable the harness's error capture before it is imported.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
process.env.FU_NO_CAPTURE='1';
delete process.env.FU_RECORD;
const {run}=await import('./ui.mjs');
const production=process.env.FU_PRODUCTION||'theatre';
const index=['theme','classic','theatre','prism'].indexOf(production);
assert.ok(index>=0);
const keys=['A','S','D','J','K','L'];
await run(async({dir,a,$,wait,click,btn,choose,key})=>{
  const until=(expr,timeout=8500)=>a.waitFor(expr,{timeout,interval:60,message:expr});
  const visible=selector=>until('!!document.querySelector('+JSON.stringify(selector)+')?.getClientRects().length');
  const files=['arcade.mid','piano-scenes.mid','audio-fixtures/pair/pulse.mid','audio-fixtures/pair/drift.mid'];
  fs.writeFileSync(path.join(a.dataRoot,'files.json'),JSON.stringify(files.map(f=>path.join(dir,f))));
  await btn('导入 MIDI');
  await click('.ed-modal-mask button','确定');await wait(2050);
  await click('.rail-item','音游');await wait(2060);
  await click('.lv-sleeve[data-playlist]');
  await until('document.querySelector(".lv-now")?.innerText.includes("arcade")');
  if(index)await choose('select[data-production]',index);
  assert.equal(await $('document.querySelector("select[data-production]").value'),production);
  assert.equal(await $('document.querySelectorAll("[data-lanes]").length'),0);
  await click('[data-rhythm-options]');
  await click('[data-setting=diagnostics]');
  assert.equal(await $('document.querySelector("[data-setting=diagnostics]").getAttribute("aria-checked")'),'true');
  await click('[data-settings-close]');await wait(400);
  await click('.lv-band-choice button[data-level="8"]');
  await wait(920);await click('.lv-cream.play:enabled');
  await click('button.play[title*="开始演奏"]:enabled');
  const compact=process.env.FU_RECHECK==='compact-hud';
  if(compact)await a.send('Emulation.setDeviceMetricsOverride',{width:715,height:525,deviceScaleFactor:1,mobile:false});
  await visible('.rs-diag');
  const sample=async()=>{
    const state=await $('(()=>{const s=document.querySelector(".rh-stage");return {show:s.dataset.show,keys:Array.from(s.querySelectorAll(".rs-pads.six .rs-pad kbd"),k=>k.innerText.trim()),progress:s.querySelector(".rs-line").getAttribute("aria-valuenow"),time:s.querySelector(".rs-time").innerText,surfaces:Array.from(s.querySelectorAll("canvas"),c=>[c.width,c.height])}})()');
    assert.equal(state.show,production);
    assert.deepEqual(state.keys,keys);
    assert.ok(state.surfaces.length);
    for(const [w,h] of state.surfaces)assert.ok(w>0&&h>0&&Math.max(w,h)<=1920&&Math.min(w,h)<=1080);
    return state;
  };
  if(process.env.FU_RECHECK==='phrase'){
    await until('!!document.querySelector("[data-stage-summary] [data-retry]:enabled")',34000);
    await click('[data-review]');
    await click('.rh-review summary');await visible('.rh-phrases button');
    const choices=await $('[...document.querySelectorAll(".rh-phrases button")].map(e=>e.getAttribute("aria-label"))');
    assert.ok(choices.length>=2&&choices.length<=64,'A non-initial phrase is required');
    const i=choices.length-1;
    await click('.rh-phrases button','',i);
    await until('document.querySelectorAll(".rs-pads.six .rs-pad kbd").length===6');
    const practice=await sample();
    await key('Escape');await visible('[data-resume]');
    await visible('[data-rehearsal-range]');
    const paused=await $('document.querySelector("[data-rehearsal-range]").innerText.trim()');
    console.log('Review',choices[i],'Paused',paused);
    assert.ok(paused&&choices[i].startsWith(paused+' · '));
    await click('.rs-panel button','退出演奏');
    await until('!document.querySelector("[data-rhythm-stage]")');
    assert.deepEqual(a.exceptions,[]);assert.deepEqual(a.consoleErrors,[]);
    fs.writeFileSync(path.join(a.evidence,'phrase.json'),JSON.stringify({production,choices,i,paused,practice},null,2),{flag:'wx'});
    console.log('PASS non-initial phrase from score review to the paused loop',paused);
    return;
  }
  const event=(k,type)=>a.send('Input.dispatchKeyEvent',{key:k.toLowerCase(),code:'Key'+k,type,windowsVirtualKeyCode:k.charCodeAt(0)});
  const live='document.querySelectorAll(".rs-pad.live").length';
  const started=await sample();
  await until('Number(document.querySelector(".rs-diag")?.dataset.frames)>0');
  const compactReport=async()=>$('(()=>{const el=document.querySelector(".rs-diag"),d=el.getBoundingClientRect(),keys=[...document.querySelectorAll(".rs-pads.six .rs-pad kbd")];return {width:innerWidth,height:innerHeight,label:el.innerText,rect:d.toJSON(),keys:keys.map(k=>k.getBoundingClientRect().toJSON()),overlap:[".rs-time",".rs-hold",".rs-score",".rs-title",".rs-streak"].filter(s=>{const r=document.querySelector(s)?.getBoundingClientRect();return r?.width&&r.left<d.right&&r.right>d.left&&r.top<d.bottom&&r.bottom>d.top})}})()');
  const layout=compact?await compactReport():null;
  if(compact){
    console.log('HUD',layout.width,layout.height,layout.label,layout.rect,layout.overlap);
    const {rect:r,keys:v,width,height,label,overlap}=layout;
    assert.ok(r.left>=0&&r.top>=0&&r.right<=width+1&&r.bottom<=height&&r.width>1);
    assert.ok(label.trim().length>0&&!label.includes('N/A'));
    assert.deepEqual(overlap,[]);
    assert.ok(v.every((key,i)=>key.left>=0&&key.right<=width&&key.bottom<=height&&key.width>1&&(!i||key.left>=v[i-1].right)));
  }
  try{
    for(const k of keys)await event(k,'keyDown');
    await until(live+'===6');
  }finally{
    for(const k of keys)await event(k,'keyUp');
  }
  await until(live+'===0');
  await key('Escape');await visible('[data-resume]');
  assert.equal(await $('document.activeElement.matches("[data-resume]")'),true);
  const paused=await sample();
  if(compact){
    await wait(370);
    assert.equal((await sample()).time,paused.time);
    await click('[data-resume]');
    await until('Number(document.querySelector(".rs-line")?.getAttribute("aria-valuenow"))>'+paused.progress,16000);
    const resumed=await sample();
    await key('Escape');await visible('[data-resume]');
    await click('.rs-panel button','退出演奏');
    await until('!document.querySelector("[data-rhythm-stage]")');
    assert.deepEqual(a.exceptions,[]);assert.deepEqual(a.consoleErrors,[]);
    fs.writeFileSync(path.join(a.evidence,'compact-hud.json'),JSON.stringify({production,started,layout,paused,resumed},null,2),{flag:'wx'});
    console.log('PASS narrow HUD, six simultaneous key presses, release, pause and resume',paused.time,resumed.time);
    return;
  }
  await click('.rs-panel details summary');
  const bg='select[data-stage-background]';
  await choose(bg,3);
  await visible('div.rh-scene-layer');
  const gradient=()=>$('document.querySelector("div.rh-scene-layer").style.backgroundPosition');
  const position=await gradient();
  assert.ok(position);await wait(420);assert.equal(await gradient(),position);
  const changeMotion=value=>a.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value}]});
  await changeMotion('reduce');
  await visible('.rh-stage.rs-quiet');
  await choose(bg,4);
  await until('document.querySelector("select[data-stage-background]")?.value==="stone"');
  const initialized='document.querySelector("canvas.rh-scene-layer")?.width>300';
  await until(initialized);
  const before=await sample();
  await a.send('Emulation.setDeviceMetricsOverride',{width:1030,height:710,deviceScaleFactor:1,mobile:false});
  await until('document.querySelector("canvas.rh-scene-layer")?.width===1030');
  const after=await sample();
  assert.notDeepEqual(after.surfaces,before.surfaces);
  await choose(bg,5);
  await until('document.querySelector("select[data-stage-background]")?.value==="light"');
  await until(initialized);
  await changeMotion('no-preference');
  await until('!document.querySelector(".rh-stage.rs-quiet")');
  const held=await sample();
  assert.equal(held.time,paused.time);assert.equal(held.progress,paused.progress);
  await click('[data-resume]');
  await until('Number(document.querySelector(".rs-line")?.getAttribute("aria-valuenow"))>'+paused.progress);
  const resumed=await sample();
  if(process.env.FU_RECHECK==='backdrop'){
    assert.ok(Number(resumed.progress)>Number(paused.progress));
    await key('Escape');await visible('[data-resume]');
    await click('.rs-panel button','退出演奏');
    await until('!document.querySelector("[data-rhythm-stage]")');
    assert.deepEqual(a.exceptions,[]);assert.deepEqual(a.consoleErrors,[]);
    fs.writeFileSync(path.join(a.evidence,'six-backdrop.json'),JSON.stringify({started,paused,position,before,after,held,resumed},null,2));
    console.log('PASS six-key paused gradient, reduced motion, stone, resize, trail and resume',paused.progress,held.progress,resumed.progress);
    return;
  }
  await until('!!document.querySelector("[data-stage-summary] [data-retry]:enabled")',27000);
  await click('[data-review]');
  assert.equal(await $('document.querySelectorAll(".rh-phrases button").length'),0);
  await click('.rh-review summary');await visible('.rh-phrases button');
  const phrases=await $('document.querySelectorAll(".rh-phrases button").length');
  assert.ok(phrases>0&&phrases<=64);
  await click('.rh-phrases button');
  await until('document.querySelectorAll(".rs-pads.six .rs-pad kbd").length===6');
  const practice=await sample();
  await key('Escape');await visible('[data-resume]');
  await click('.rs-panel button','退出演奏');
  await until('!document.querySelector("[data-rhythm-stage]")');
  assert.deepEqual(a.exceptions,[]);
  fs.writeFileSync(path.join(a.evidence,'six-transport.json'),JSON.stringify({production,started,paused,before,after,held,resumed,phrases,practice},null,2),{flag:'wx'});
},{w:1440,h:900});
