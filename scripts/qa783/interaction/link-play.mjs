import assert from 'node:assert/strict';
import {run} from './ui.mjs'
import fs from 'node:fs';import path from 'node:path';
await run(async({dir,$,a,wait,log,move,down,up,btn,click,rect,shot,txt,key,choose})=>{
  const select=(...names)=>fs.writeFileSync(path.join(a.dataRoot,'files.json'),JSON.stringify(names.map(n=>path.join(dir,'audio-fixtures/pair/',n))));
  await click('.rail-item','音乐');await wait(900);await btn('音频曲库');await wait(400);select('pulse.wav');await click('[data-audio-import]');
  await wait(1400);await btn('MIDI 联动');await wait(720);
  select('pulse.mid');await click('[data-pair-open]');await wait(1150);log('sources',await txt());
  await btn('起音对齐建议');await wait(350);log('suggest',await txt());await btn('应用建议');await click('[data-pair-confirm]');await wait(420);
  const demo=process.env.FU_AUTO==='1';
  const name=demo?'linked-six-demo':'link-play';
  const six=async()=>{
    const labels=await $('Array.from(document.querySelectorAll(".rs-pads .rs-pad kbd"),k=>k.innerText.trim())');
    log('six pads',labels);
    assert.deepEqual(labels,['A','S','D','J','K','L']);
  };
  const snap=async id=>{await move(5,10);await wait(780);await shot(name+'-'+id);log(id,await txt())}
  const check=async (what,t=11500)=>a.waitFor(what,{timeout:t,message:what})
  await click('footer.line button','音游');await wait(2600)
  await snap('enter')
  await check('document.querySelector(".lv-demo")?.disabled===false')
  await check('!document.querySelector("[data-lanes]")');await click('[data-library=advanced]');await snap('adv')
  await click('.rh-setup .rh-round');await wait(1600);await snap('listen')
  await click('.rh-setup .rh-round');await wait(390);await click('.lv-drawer-title .rh-push');await wait(490)
  if(demo){
    await click('.lv-demo');
    await check('!!document.querySelector(".rs-hold")');
    await six();
    await move(5,10);
    await check('document.querySelector(".rs-time")?.innerText.startsWith("0:02")');
    await wait(150);
    await shot(name+'-02s');
    await six();
    log('position',await $('document.querySelector(".rs-time").innerText'));
  }else{
    await click('.lv-cream.play');await snap('level');await click('button.play[title*="开始演奏"]');
    await check('!!document.querySelector(".rs-hold")');await six();await wait(2000);
    for(const k of ['A','S','D','J','K','L']){await key(k);await wait(179);}
    await snap('playing');
  }
  await click('.rs-hold');await snap('pause');await check('document.querySelector(".rs-panel")?.innerText.includes("音频联动")')
  await click('[data-resume]');await wait(1640);await six();await click('.rs-hold');await snap('resume')
  await click('.rs-panel button','退出演奏');
  if(!demo){
    await check('document.activeElement?.matches(".ld-page")');
    await key('Escape');
    await check('!document.querySelector(".ld-page")');
  }
  await click('[data-library=advanced]');await wait(460)
  await click('.rh-own button','音频联动 · 对齐');await wait(1050);await snap('relink')
  await check('!!document.querySelector(".pairing [data-pair-confirm]")')
  if(a.exceptions.length)throw Error('Exception')
},{w:1440,h:900});
