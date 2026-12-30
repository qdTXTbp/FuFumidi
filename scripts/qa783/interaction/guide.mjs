// Walk the visible guide and lessons with key and pointer events only.
import assert from 'node:assert/strict'
import {appendFileSync} from 'node:fs'
import {join} from 'node:path'
import {run} from './ui.mjs'
process.env.FU_NO_CAPTURE='1'
const narrow=process.env.FU_NARROW==='1'
await run(async({a,$,wait,log,click,key,rect,move,down,up})=>{
  const help='[data-guide="topbar-help"]'
  const see=selector=>a.waitFor('!!document.querySelector('+JSON.stringify(selector)+')',{timeout:7500,message:selector})
  const gone=()=>a.waitFor('!document.querySelector(".guide-mask")')
  const note=entry=>appendFileSync(join(a.evidence,'guide.jsonl'),JSON.stringify(entry)+'\n')
  await click(help)
  await see('[data-guide-directory]')
  const chapters=await $('[...document.querySelectorAll("[data-tour-chapter]")].map(x=>x.dataset.tourChapter)')
  assert.equal(chapters.length,7)
  await a.waitFor('!document.querySelector(".ov-enter-active .guide-card,.guide-mask.ov-enter-active")')
  await key('Ctrl+f')
  await a.waitFor('document.activeElement.matches("[data-tour-search]")',{timeout:2600,message:'directory search shortcut'})
  await a.type('音频联动')
  await see('[data-tour-result="library-link"]')
  await key('Escape')
  await a.waitFor('document.querySelector("[data-tour-search]")?.value===""')
  await a.type('关闭窗口')
  await click('[data-tour-result="appearance-exit"]')
  await see('[data-tour-step="appearance-exit"]')
  await key('Escape')
  await gone()
  await click(help)
  await click('[data-tour-resume]')
  await see('[data-tour-step="appearance-exit"]')
  await key('ArrowRight')
  await see('[data-tour-step="appearance-shortcuts"]')
  await click('.guide-back')
  log('PASS search fields, Escape, resume and arrow navigation')
  if(process.env.FU_RECHECK==='directory'){
    // Only the previously obstructed destination and both ends of the list.
    // This is a local hit-test, not the 41-step guide acceptance.
    assert.ok(chapters.includes('create'))
    for(const chapter of new Set(['create',chapters.at(-1),chapters[0]])){
      await click('[data-tour-chapter="'+chapter+'"]')
      await see('[data-tour-step^="'+chapter+'-"]')
      await click('.guide-back')
      await see('[data-guide-directory]')
      log('PASS directory entry and return',chapter)
    }
    await key('Escape')
    await gone()
    assert.deepEqual(a.consoleErrors,[])
    return
  }
  const missing=[],overlap=[],unique=new Set()
  for(const chapter of chapters){
    await click('[data-tour-chapter="'+chapter+'"]')
    await see('[data-tour-step^="'+chapter+'-"]')
    const count=await $('document.querySelectorAll(".guide-progress button").length')
    assert.ok(count>0)
    for(let i=0;i<count;i++){
      await a.waitFor('document.querySelector(".guide-hint,.guide-ring")',{timeout:4200,message:chapter+'-'+i})
      await wait(380)
      const result=await $('(()=>{const e=document.querySelector("[data-tour-step]"),ring=document.querySelector(".guide-ring"),r=ring?.getBoundingClientRect(),c=e.getBoundingClientRect(),w=innerWidth,h=innerHeight;return {id:e.dataset.tourStep,url:location.hash,visible:!!r,onScreen:c.top>=-1&&c.left>=-1&&c.right<=w+1&&c.bottom<=h+1,card:[c.left,c.top,c.width,c.height],ring:r?[r.left,r.top,r.width,r.height]:null,blocked:r&&r.width<190&&r.height<100&&r.left+r.width/2>c.left&&r.left+r.width/2<c.right&&r.top+r.height/2>c.top&&r.top+r.height/2<c.bottom}})()')
      note(result)
      assert.ok(result.onScreen,JSON.stringify(result))
      if(!result.visible){
        note({missing:result.id, view:await $('[...document.querySelectorAll("main > *, .group-page,.view-enter-active,.view-leave-active,.music-switch,.rh-tabs,.vm-tab")].slice(0,12).map(el=>[el.className,el.clientWidth,el.clientHeight])')})
        missing.push(result.id)
      }
      if(result.blocked)overlap.push(result.id)
      assert(!unique.has(result.id),result.id)
      unique.add(result.id)
      const button=i===count-1?'[data-tour-finish]':'[data-tour-next]'
      await rect(button)
      await a.waitFor('(()=>{const b=document.querySelector('+JSON.stringify(button)+'),r=b?.getBoundingClientRect();return !!r&&b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()',{timeout:2600,message:result.id+' navigation reachable'})
      await click(button)
      try{await a.waitFor('document.querySelector("[data-tour-step]")?.dataset.tourStep!=='+JSON.stringify(result.id),{timeout:2000,message:result.id+' navigation advanced'})}
      catch(err){
        note({notAdvanced:result.id, state:await $('(()=>{const b=document.querySelector("[data-tour-next],[data-tour-finish]");return {button:b?.getBoundingClientRect().toJSON(),card:b?.closest(".guide-lesson")?.getBoundingClientRect().toJSON(),focus:document.activeElement?.className}})()')})
        throw err
      }
    }
    log('guide chapter',chapter,count,'missing',missing,'overlap',overlap)
  }
  assert.equal(unique.size,41)
  await click('.guide-catalog .btn.ghost')
  await click('[data-tour-chapter="library"]')
  await click('.guide-progress button','',3)
  await see('[data-audio-section="link"][aria-pressed="true"]')
  await key('Escape')
  await gone()
  await see('.music-switch .sources button:first-child[aria-pressed="true"]')
  await click(help)
  await click('[data-tour-resume]')
  await see('[data-tour-step="library-link"]')
  await click('[data-tour-try]')
  await gone()
  await see('[data-audio-section="link"][aria-pressed="true"]')
  await click(help)
  await click('[data-tour-workshop]')
  await see('[data-lesson="link"]')
  assert.equal(await $('document.querySelectorAll("[data-lesson]").length'),26)
  for(const [id,q] of [['localAudio','[data-audio-import]'],['link','[data-audio-section="link"][aria-pressed="true"]'],['bank','[data-guide="sing-tab-training"][aria-pressed="true"]'],['speech','[data-dialogue]'],['rhythm','[data-rhythm-guide]:enabled']]){
    await click('[data-lesson="'+id+'"]')
    await click('[data-practice]')
    await gone()
    await see(q)
    await wait(400)
    if(id!=='rhythm'){
      await key('F1')
      await see('[data-lesson="'+id+'"][aria-current="step"]')
    }
    log('PASS workshop destination',id)
  }
  await click('[data-rhythm-guide]')
  await see('.rg-keys')
  assert.deepEqual(await $('[...document.querySelectorAll(".rg-keys button span")].map(e=>e.innerText)'),['A','S','D','J','K','L'])
  await key('s')
  await see('[data-guide-exercise="1"][aria-pressed="true"]')
  const keyboard=(code,type)=>a.send('Input.dispatchKeyEvent',{type,key:code.toLowerCase(),code:'Key'+code,windowsVirtualKeyCode:code.charCodeAt(0)})
  await keyboard('A','rawKeyDown');await keyboard('L','rawKeyDown')
  await keyboard('A','keyUp');await keyboard('L','keyUp')
  await see('[data-guide-exercise="2"][aria-pressed="true"]')
  const r=await rect('.rg-keys button.target')
  const x=r.left+r.width/2,y=r.top+r.height/2
  await move(x,y);await down(x,y);await wait(100);await up(x,y)
  await a.waitFor('document.querySelector(".rg-footer")?.innerText.includes("再按久一点")')
  await down(x,y);await wait(830);await up(x,y)
  await a.waitFor('document.querySelector(".rg-line")?.innerText.includes("准备就绪")')
  await click('[data-guide-exercise="1"]')
  await click('.rg-footer .rh-btn')
  await see('.rg-keys .long')
  await key('Escape')
  await a.waitFor('!document.querySelector(".rg-keys")')
  log('PASS six keys, chord, short release, held pointer, retry and chord assist')
  assert.deepEqual(missing,[],'guide step without any anchor')
  assert.deepEqual(overlap,[],'guide card obscures a button')
  assert.deepEqual(a.consoleErrors,[])
},{w:narrow?715:1440,h:narrow?525:900})
