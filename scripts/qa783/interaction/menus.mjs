import {run} from './ui.mjs';
process.env.FU_NO_CAPTURE='1';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
await run(async({a,$,dir,wait,click,rect,btn,log,key,move})=>{
  const active=async q=>await $('!![...document.querySelectorAll('+JSON.stringify(q)+')].find(e=>e.getClientRects().length)');
  const take=async (name,delay=710)=>{
    await move(460,12);await wait(delay);assert.deepEqual(a.consoleErrors,[],name+' emitted an error');
    log('PASS',name,await $('Array.from(document.querySelectorAll(".rail-item.on,.gp-tab.on,.rc-tab.on,.ov-tab.active,.vm-tab.on")).map(e=>e.innerText.slice(0,18)).join(" | ")'));
  };
  const rail=async text=>{await click('.rail-item',text);await wait(980)};
  const tab=async id=>{await click('.gp-tab[data-view='+id+']');await wait(1050)};
  const tool=async id=>{await click('[data-guide='+id+']');await wait(700)};
  fs.writeFileSync(path.join(a.dataRoot,'files.json'),JSON.stringify([path.join(dir,'arcade.mid')]));
  await btn('导入 MIDI');await wait(900);await click('.ed-modal-mask button','确定');await wait(1960);
  if(process.env.FU_RECHECK==='recipes'){
    await tool('topbar-wallpaper')
    await click('.ap-modes button','深色');await key('Escape');await wait(640)
    await rail('创作');await take('transcribe')
    await tab('convert');await click('[data-render-tab=publish]')
    await take('publish');await click('[data-render-tab=recipes]')
    await rect('[data-recipe]');await take('current-song recipe without a saved job')
    await tab('score');await take('score')
    await tab('format');await click('[data-format-history]')
    await rect('.fc-log');await click('[data-format-history]')
    assert.equal(await active('.fc-log'),false)
    await take('format session history and return')
    return
  }
  if(process.env.FU_MENU_THEME==='dark'){
    await tool('topbar-wallpaper');
    await click('.ap-modes button','深色');await take('appearance-dark');
    await click('#ap-tab-display');await take('display-dark');await key('Escape');await wait(650);
    await rail('工作台');await click('.et-menu');await take('edit-menu');
    await tool('edit-more');await take('advanced-tools');await click('.adv-close');
    await click('.et-insp');await take('inspector');
    await tab('singer');await tool('sing-tools');await take('singer-tools');
    await tool('roll-properties');await take('singer-detail');
    await tab('cover');await take('cover-dark');
    await tab('dialogue');await take('dialogue-dark');
    await rail('创作');await take('transcribe-dark');
    if(await active('.tr-adv-head[aria-expanded=false]'))await click('.tr-adv-head');
    await rect('.tr-adv-inner');await take('advanced-dark');
    await tab('convert');await click('[data-render-tab=publish]');await take('publish');await click('[data-render-tab=recipes]');await rect('[data-recipe]');await take('recipes');
    assert.deepEqual(a.consoleErrors,[],'Current-song recipes must open without a saved job');
    await rail('资源');await tool('vm-tab-ds');await take('ds-dark');
    await rail('音游');await click('.lv-sleeve[data-playlist]');await wait(1350);await take('game-dark');
    await click('[data-rhythm-options]');await take('game-basic');
    await click('#co-tab-keys');await take('game-keys');await key('Escape');await wait(640);
    await click('#rh-tab-themes');await take('themes-dark');
    await click('[data-theme-edit]');await take('theme-editor');
    assert.deepEqual(a.consoleErrors,[]);
    return;
  }
  await rail('工作台');await take('edit');
  await click('[data-edit-project]');await take('edit-project');await click('[data-edit-project]');
  await click('[data-editor-panel=arrange]');await take('arrange');
  await tab('analyze');await take('analyze');
  await tab('singer');await take('singer');
  await tab('cover');await take('cover');
  await tab('dialogue');await take('dialogue');
  await rail('创作');await take('transcribe');
  if(await active('.tr-adv-head[aria-expanded=false]'))await click('.tr-adv-head');
  await rect('.tr-adv-inner');await take('advanced');
  await tool('mode-piano');await take('piano');await tool('mode-separate');await take('separate');
  if(await active('.tr-pill.ghost-like')){await btn('更换模型');await take('choose-model');await key('Escape');await wait(650);}
  await tab('convert');await take('render');
  await tab('score');await take('omr');
  await tab('format');await take('format');
  await rail('资源');await take('resources');
  for(const id of ['ds','rvc','gpt'])if(await active('[data-guide=vm-tab-'+id+']')){await tool('vm-tab-'+id);await take(id);}
  await rail('音乐');await take('play');
  await tool('topbar-wallpaper');await take('appearance');
  await click('#ap-tab-display');await take('display');await key('Escape');await wait(680);
  await tool('topbar-settings');await take('settings');
  for(const id of ['keys','sound']){await tool('set-tab-'+id);await take('settings-'+id);}
  await click('.settings-close');await wait(710);
  await tool('task-center-btn');await take('tasks');await key('Escape');await wait(460);
  await rail('音游');await click('.lv-sleeve[data-playlist]');await wait(1490);await take('game');
  await click('#rh-tab-themes');await take('themes');
  assert.deepEqual(a.consoleErrors,[]);
},{w:1440,h:900});