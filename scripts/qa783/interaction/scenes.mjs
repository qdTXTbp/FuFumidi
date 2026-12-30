import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {run} from './ui.mjs';

// Includes the harness's failure path. No screenshots, pixel reads or app hooks.
process.env.FU_NO_CAPTURE='1';

await run(async({a,$,dir,wait,click,btn,choose,key,move,log})=>{
  const file=path.join(a.evidence,'scenes.jsonl');
  const profile=async(scene,expected)=>{
    if(!process.env.FU_OFFSCREEN_HZ)return;
    // Observe the compositor's rAF opportunities without touching the player's
    // clock or rendering internals. This does not measure physical scanout.
    const result=await $(`new Promise(resolve=>{
      const frames=[], start=Date.now(), canvas=document.querySelector("#vizRoll");
      const begin=Number(document.querySelector(".viz-hud .hud-seek").value);
      function sample(t) {
        frames.push(t);
        if(t-frames[0]<1910 && Date.now()-start<4000)return requestAnimationFrame(sample);
        resolve({start,end:Date.now(),frames,style:canvas.dataset.stageRendered,
          begin,finish:Number(document.querySelector(".viz-hud .hud-seek").value)});
      }
      requestAnimationFrame(sample);
    })`);
    assert.equal(result.style,expected);
    assert.ok(result.finish>result.begin,scene+' playback must advance during profiling');
    const deltas=result.frames.slice(1).map((t,i)=>t-result.frames[i]).sort((a,b)=>a-b);
    const fps=1000*deltas.length/(result.frames.at(-1)-result.frames[0]);
    assert.ok(fps>2,'Hidden window throttled, timings invalid');
    const p95=deltas[Math.ceil(.95*deltas.length)-1];
    const hz=Number(process.env.FU_OFFSCREEN_HZ);
    const missed=deltas.reduce((n,x)=>n+Math.max(0,Math.round(x*hz/1000)-1),0);
    fs.appendFileSync(path.join(a.evidence,'stage-profile.jsonl'),JSON.stringify({
      scene,hz,fps,p95,missed,...result})+'\n');
    log('PROFILE',scene,expected,Math.round(fps),p95.toFixed(2),missed);
  };
  const check=(expr,message)=>a.waitFor(expr,{timeout:15000,message});
  const select=async(selector,value)=>{
    const query='document.querySelector('+JSON.stringify(selector)+')';
    await check(query+'?.options?.length > 0',selector);
    const choices=await $('Array.from('+query+'.options,o=>o.value)');
    assert.ok(choices.includes(value),selector+' '+value);
    await choose(selector,choices.indexOf(value));
    await check(query+'.value==='+JSON.stringify(value),selector+' '+value);
  };
  const style='.viz-page [data-stage-style]';
  const ratio='Number(document.querySelector(".viz-hud .hud-seek")?.value)';
  const read=`(()=>{
    const root=document.querySelector('.viz-page'), cv=root.querySelector('#vizRoll');
    const bar=root.querySelector('.scene-style'), hud=root.querySelector('.viz-hud');
    const panel=bar?.querySelector('.scene-panel:popover-open');
    const b=panel?.getBoundingClientRect();
    return {
      mode:root.querySelector('.vc-head button.active')?.innerText.trim(),
      scene:bar?.dataset.scene,style:bar?.querySelector('[data-stage-style]')?.value,
      rendered:cv.dataset.stageRendered,color:bar?.querySelector('[data-stage-color]')?.value,
      quality:bar?.querySelector('[data-stage-quality]')?.value,
      canvas:[cv.width,cv.height],css:[cv.clientWidth,cv.clientHeight],
      immersive:root.classList.contains('immersive'), shell:document.documentElement.classList.contains('fu-immersive'),
      panel:!!panel, panelFits:!!b&&b.top>=0&&b.left>=0&&b.right<=innerWidth+1&&b.bottom<=innerHeight+1&&panel.scrollWidth<=panel.clientWidth+1,
      transport:hud?.querySelector('.hud-btn')?.title,progress:hud?Number(hud.querySelector('.hud-seek').value):null,
      time:hud?.querySelector('.hud-time')?.innerText, song:hud?.querySelector('.hud-name')?.innerText
    };
  })()`;
  const record=async(step,scene,expected,immersive=false)=>{
    await check('document.querySelector("#vizRoll")?.dataset.stageRendered==='+JSON.stringify(expected),step);
    const row=await $(read);
    fs.appendFileSync(file,JSON.stringify({step,...row})+'\n');
    assert.equal(row.scene,scene,step);
    assert.equal(row.style,expected,step);
    assert.equal(row.rendered,expected,step);
    assert.equal(row.immersive,immersive,step);
    assert.equal(row.shell,immersive,step);
    assert.ok(row.canvas.every(n=>n>1)&&row.css.every(n=>n>1),step);
    assert.ok(Math.max(...row.canvas)<=1920&&Math.min(...row.canvas)<=1080,step);
    if(row.panel)assert.ok(row.panelFits,'stage options outside window');
    if(immersive)assert.match(row.song,/arcade/i);
    assert.deepEqual(a.exceptions,[],step);
    log('PASS',scene,step,row.rendered,row.canvas,row.progress);
    return row;
  };
  fs.writeFileSync(path.join(a.dataRoot,'files.json'),JSON.stringify([path.join(dir,'arcade.mid')]));
  await btn('导入 MIDI');await wait(900);await click('.ed-modal-mask button','确定');await wait(1960);
  await click('.rail-item','音乐');await wait(980);await click('.gp-tab','可视化');
  await check('document.querySelector(".viz-page #vizRoll")','visualizer');
  if(process.env.FU_RECHECK==='panel-focus'){
    const fx='[data-guide=viz-fx]',nav='[data-guide=viz-nav]';
    const focus=selector=>check('document.activeElement?.matches('+JSON.stringify(selector)+')','Focus '+selector);
    const output=()=> $('document.querySelector(".viz-nav output")?.innerText');
    const panel=()=> $('document.querySelector(".fx-panel").getBoundingClientRect().toJSON()');
    await click('[data-guide=viz-waterfall]');
    await click(fx);await focus('.fx-panel-head');
    await wait(400);
    const initial=await panel();
    const direction=initial.x>12?'ArrowLeft':'ArrowRight';
    await key(direction);
    await wait(250);
    const moved=await panel();
    assert.ok(Math.abs(Math.abs(moved.left-initial.left)-4)<1,'The panel should move by one arrow step');
    await click('.fx-panel-head button[aria-expanded]');
    await check('document.querySelectorAll(".fx-panel-body label input[type=number]").length>=4','Position and size');
    await key('Escape');await focus(fx);
    await click(nav);await focus('.viz-nav');
    const before=await output();
    await click('[data-viz-nav=scale]');await click('.nav-step button','放大');
    const zoom=await output();
    assert.match(zoom,/110%/);
    await click('[data-viz-nav=turn]');await click('.nav-step button','顺时针旋转');
    const turn=await output();
    assert.match(turn,/5°/);
    await click('[data-viz-nav=reset]');assert.equal(await output(),before);
    await key('Escape');await focus(nav);
    assert.equal(await $('document.querySelector(".viz-nav")===null'),true);
    assert.deepEqual(a.exceptions,[]);assert.deepEqual(a.consoleErrors,[]);
    fs.writeFileSync(file,JSON.stringify({initial,moved,before,zoom,turn})+'\n');
    log('PASS visualizer panel, numeric fields, zoom, turn, reset, Escape and focus',before,zoom,turn);
    return;
  }
  const modes='.viz-page .vc-head button';
  const playButton='.viz-hud .hud-btn';
  const panelOpen='!!document.querySelector(".viz-page .scene-panel:popover-open")';
  for(const [scene,enhanced,color] of [['classic','ivory','pitch'],['court','sunset','track'],['trail','galaxy','vel']]){
    if(process.env.FU_RECHECK==='scene-switch'&&scene!=='classic')continue;
    const mode=scene==='trail'?'光尾':'镜头石阶';
    await click(modes,mode);
    if(scene!=='trail')await select('.viz-page [data-stone-scene]',scene);
    await record('default',scene,'original');
    await select(style,enhanced);
    await click('.viz-page [data-stage-options]');
    await check(panelOpen,'preview options');
    await select('.viz-page [data-stage-color]',color);
    await select('.viz-page [data-stage-quality]','medium');
    const preview=await record('palette',scene,enhanced);
    assert.ok(preview.panel);assert.equal(preview.color,color);assert.equal(preview.quality,'medium');
    await key('Escape');await check('!('+panelOpen+')','close preview options');
    await click('[data-guide=viz-immersive]');await wait(720);
    const hud=await record('enter',scene,enhanced,true);
    assert.equal(hud.color,color);
    if(hud.transport==='暂停')await click(playButton,'暂停');
    await click('.viz-hud .hud-seek');
    await check(ratio+'>.35 && '+ratio+'<.65','seek to the middle');
    const start=await $(ratio);
    await click(playButton,'播放');
    await check('document.querySelector(".viz-hud .hud-btn")?.title==="暂停"','start playback');
    assert.equal((await record('playing',scene,enhanced,true)).transport,'暂停');
    await profile(scene,enhanced);
    await select(style,'original');
    assert.equal((await record('original while playing',scene,'original',true)).transport,'暂停');
    await profile(scene,'original');
    await select(style,enhanced);
    await click(playButton,'暂停');await wait(350);
    const paused=await record('pause',scene,enhanced,true);
    // The global transport throttles reactive updates in hidden windows.
    // Pause reads the actual position, so compare it with the pre-play seek.
    assert.equal(paused.transport,'播放');assert.ok(paused.progress>start+.0001);
    await wait(500);assert.equal(await $(ratio),paused.progress);
    await move(10,10);await click('.viz-hud [data-stage-options]');
    await check(panelOpen,'immersive options');
    const restored=await record('palette retained',scene,enhanced,true);
    assert.equal(restored.color,color);assert.equal(restored.progress,paused.progress);
    await key('Escape');await check('!('+panelOpen+')','close options without leaving immersion');
    await click('.viz-hud .hud-seek');await key('ArrowRight');
    const sought=await record('paused seek',scene,enhanced,true);
    assert.equal(sought.transport,'播放');assert.notEqual(sought.progress,paused.progress);
    await key('Escape');
    await check('!document.querySelector(".viz-page.immersive")','exit from focused seek bar');
    await wait(650);
    await click(modes,'瀑布流');
    await check('!document.querySelector("#vizRoll[data-stage-rendered]")','clear old frame');
    await click(modes,mode);
    await record('paused return',scene,enhanced);
    await select(style,'original');await record('restore',scene,'original');
  }
  assert.deepEqual(a.consoleErrors,[]);
  log('DOM evidence',file);
},{w:1440,h:900});
