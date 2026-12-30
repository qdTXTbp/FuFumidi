// Click the native titlebar replacement, the real modal and Settings. No OS tray
// is created. Only an isolated profile's preferences and lifecycle are observed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { run } from './ui.mjs';

process.env.FU_NO_CAPTURE='1';
const mode=process.env.FU_CLOSE_TEST || 'normal';
assert.ok(['normal','busy','no-tray','direct'].includes(mode));
process.env.FU_CLOSE_TEST=mode;
await run(async ({a,$,click,wait,log,key})=>{
  const events=()=>fs.readFileSync(path.join(a.dataRoot,'lifecycle.txt'),'utf8');
  const pref=()=>JSON.parse(fs.readFileSync(path.resolve(a.dataRoot,'..','ud-'+a.port,'fufumidi','settings.json'),'utf8')).window_close_action;
  const shown='!!document.querySelector("dialog[data-window-close][open]")';
  const action=name=>click('[data-close-action="'+name+'"]');
  const ask=async()=>{
    await click('.win-btn.win-close');
    await a.waitFor(shown,{timeout:4500,message:'close dialog did not open'});
    assert.equal(await $('document.querySelector("[data-close-remember]")?.checked'),false);
    assert.equal(await $('document.activeElement?.getAttribute("data-close-action")'),'cancel');
  };
  const settings=async (from,index)=>{
    await click('[data-guide=topbar-settings]');
    await click('.settings-search-input');
    await a.type('关闭窗口');await wait(250);
    await click('[data-hit=tray]');
    const choice=action=>'[data-close-choice="'+action+'"]';
    const selected='document.querySelector(\'#window-close-action [aria-checked="true"]\')?.dataset.closeChoice';
    await a.waitFor(selected+'==='+JSON.stringify(from));
    const expected=['ask','tray','quit'][index];
    const control=choice(from==='tray'?from:expected);
    const controlsState='(()=>{const el=document.querySelector('+JSON.stringify(control)+'),r=el?.getBoundingClientRect(),hit=r?document.elementFromPoint(r.x+r.width/2,r.y+r.height/2):null;return {reachable:el?.contains(hit),hit:hit?.className,rect:r?.toJSON(),focus:document.activeElement?.getAttribute("data-close-choice"),current:'+selected+'}})()';
    await a.waitFor('('+controlsState+').reachable',{timeout:4000,message:'settings choice hittable'});
    await wait(350);
    log('profile before',await $(controlsState),pref());
    if(from==='tray'){
      await click(choice(from));await key('Home');
      log('profile key',await $(controlsState),pref());
      await a.waitFor('document.activeElement.dataset.closeChoice==="ask"',{timeout:3000});
    } else await click(choice(expected));
    log('profile after',await $(controlsState),pref());
    await a.waitFor(selected+'==='+JSON.stringify(expected),{timeout:3000});
    assert.equal(pref(),expected);
    await click('button.settings-close');
    await wait(280);
  };
  const exit=async()=>{
    for(let i=0;i<100 && a.child.exitCode==null;i++) await wait(100);
    assert.equal(a.child.exitCode,0,events());
    assert.match(events(),/will quit/);
    assert.doesNotMatch(events(),/unexpected native fallback|TRAY|SHOW|visible=true/);
  };
  if (mode==='direct') {
    await settings('ask',2);
    await click('.win-btn.win-close');
    await exit();
    log('PASS immediate settings selection to Quit and normal process exit');
    return;
  }
  await ask();
  assert.equal(await $('!!document.querySelector("[data-close-action=tray]")'),mode!=='no-tray');
  await click('[data-close-remember]');
  await key('Escape');await wait(220);
  assert.equal(await $(shown),false);
  assert.equal(pref(),'ask');
  await ask();
  if (mode==='normal') {
    await action('tray');
    assert.equal(pref(),'ask');
    await ask();
    await click('[data-close-remember]');
    await action('tray');
    assert.equal(pref(),'tray');
    await click('.win-btn.win-close');
    assert.equal(await $(shown),false);
    assert.equal((events().match(/hide requested/g)||[]).length,3);
    await a.send('Page.reload');
    await wait(1000);
    await a.waitFor('document.querySelector(".win-btn.win-close")');
    await wait(650);
    await settings('tray',0);
    await ask();
    log('PASS ask, Escape, temporary tray, remembered tray, reload, settings search and reset');
  }
  if (mode==='busy') {
    await click('[data-close-remember]');
    await action('quit');
    assert.ok(await $(shown));
    assert.match(await $('document.querySelector("#close-explain").innerText'),/任务/);
    await action('cancel');
    assert.equal(pref(),'ask');
    await ask();
    log('PASS active task warning and cancellation');
  }
  await click('[data-close-remember]');
  await action('quit');
  if(mode==='busy')await action('quit');
  await exit();
  assert.equal(pref(),'quit');
  log('PASS '+mode+' opt-in Quit persisted, clean shutdown');
},{w:mode==='no-tray'?1030:1440,h:mode==='no-tray'?710:900});
