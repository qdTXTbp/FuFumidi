// Compact workbench, editor steps and KeepAlive. Exercise only visible controls.
import { expectArrangement, pressControl } from '../workbench-ui.mjs';

export default async function (app) {
  await app.completeFirstRun();
  await app.send('Emulation.setDeviceMetricsOverride', { width:1440,height:900,deviceScaleFactor:1,mobile:false });
  await app.navigate('#/views?tab=edit');
  const click = selector => pressControl(app, selector);
  const visible = selector => app.waitFor(`document.querySelector(${JSON.stringify(selector)})?.offsetWidth`);
  const header = 'Math.round(document.querySelector(".studio-heading").getBoundingClientRect().top)';
  const projectHidden = '!document.querySelector(".studio-host .studio-bar")?.offsetWidth';
  await visible('.studio-host .edit-view');
  await visible('[data-editor-panel=roll][aria-pressed=true]');
  await visible('[data-edit-save]');
  await visible('[data-edit-project][aria-expanded=false]');
  await app.waitFor(projectHidden);
  app.assert(await app.eval('getComputedStyle(document.querySelector(".studio-host")).transform==="none"'),'Workbench does not slide or scale on entry');
  app.assert(await app.eval('Array.from(document.querySelectorAll(".studio-heading .gp-tab"), b=>b.dataset.view).join(",")') === 'edit,analyze,singer,cover,dialogue','Arrangement and lyrics are both part of Edit');
  const before = await app.eval(header);
  await click('[data-edit-project]');
  await visible('[data-edit-project][aria-expanded=true]');
  await visible('.studio-bar [data-guide=studio-add-midi]');
  await click('[data-edit-project]');
  await app.waitFor(projectHidden);
  await click('[data-editor-panel=arrange]');
  await expectArrangement(app);
  await visible('[data-edit-save]');
  await app.waitFor(projectHidden);
  app.assert(await app.eval(header)===before, 'Edit header stays in place on the timeline');
  await click('[data-editor-panel=roll]');
  await visible('.studio-host .edit-view');
  await app.waitFor('location.hash==="#/views?tab=edit"');
  let captured=false;
  for (const [tab,body] of [['analyze','.gp-tab.on[data-view=analyze]'],['singer','.sing-page'],['cover','.cv-wrap'],['dialogue','[data-dialogue]'],['singer','.sing-page'],['edit','.edit-view']]) {
    await click('.studio-heading .gp-tab[data-view='+tab+']');
    await visible('.studio-host '+body);
    await app.waitFor('location.hash.includes("views?tab='+tab+'") && !!document.querySelector(".studio-heading .gp-tab.on[data-view='+tab+']")');
    app.assert(await app.eval(header)===before, 'Workbench header stays in place: '+tab);
    if (tab === 'singer') {
      await visible('[data-guide=sing-tools][aria-expanded=false]');
      await visible('[data-guide=sing-roll]');
      await visible('[data-guide=roll-midi]');
      await app.waitFor(projectHidden);
      app.assert(await app.eval('!document.querySelector(".sing-page select.eng, [data-guide=sing-tab-maker]")'), 'No legacy engine picker or voicebank maker');
      if (!captured) {
        await app.screenshot('workbench-desktop');
        captured=true;
      }
      await click('[data-guide=sing-tools]');
      await click('[data-guide=roll-project]');
      await visible('.studio-controls [data-guide=sing-save]');
      for (const name of ['sing-save','sing-import-midi','sing-add-audio','sing-add-backing']) {
        app.assert(await app.eval('document.querySelectorAll(".studio-host [data-guide='+name+']").length') === 1, 'One action per workspace: '+name);
      }
      app.assert(await app.eval('document.querySelectorAll(".studio-host .sing-head-actions, .sing-empty button, .sing-page .proj button").length') === 0, 'No duplicate project controls in the page body');
      await click('[data-guide=roll-close]');
      await app.waitFor(projectHidden);
      await click('[data-guide=sing-tools]');
      await click('[data-guide=sing-tab-banks]');
      await app.waitFor('location.hash.includes("singTab=banks") && !!document.querySelector(".studio-host .sing-page")');
      await click('[data-guide=sing-tab-editor]');
      await app.waitFor('location.hash.endsWith("views?tab=singer")');
      await visible('[data-guide=sing-tools]');
    }
  }
  await app.navigate('#/views?tab=lyrics');
  await app.waitFor('location.hash.includes("tab=edit") && location.hash.includes("panel=lyrics") && !!document.querySelector(".studio-host .ed-lyrics .ly-strip")?.offsetWidth');
  await click('[data-work-mode]');
  await app.waitFor('!!document.querySelector(".app-shell.work-mode [data-work-seek]") && !!document.querySelector(".studio-host .ed-lyrics .ly-strip")?.offsetWidth');
  await app.key('Escape');
  await app.waitFor('!document.querySelector(".app-shell.work-mode")');
  await app.navigate('#/transcode?tab=transcribe');
  await app.waitFor('!!document.querySelector(".group-body .tr-view")');
  app.assert(await app.eval('Array.from(document.querySelectorAll(".group-tabs .gp-tab"),b=>b.dataset.view).join(",")') === 'transcribe,convert,score,format', 'Creation contains the four conversion tabs and no vocal tools');
  await app.waitFor('!document.querySelector(".view-enter-active")');
  await app.screenshot('creation-desktop');
  await app.navigate('#/transcode?tab=cover');
  await app.waitFor('location.hash.includes("views?tab=cover") && !!document.querySelector(".studio-host .cv-wrap")');
  await app.navigate('#/transcode?tab=singer');
  await click('[data-guide=sing-tools]');
  await click('.studio-host [data-guide=sing-tab-training]');
  await app.waitFor('location.hash.includes("views?tab=singer") && location.hash.includes("singTab=training")');
  app.assert(await app.eval('!!document.querySelector("[data-guide=sing-ds-download]") && !document.querySelector("[data-guide=sing-tab-maker]")'), 'The vocal editor offers DiffSinger setup only');
  await app.navigate('#/singer?tab=banks');
  await app.waitFor('!!document.querySelector(".studio-host .sing-page .sn-tab.on[data-guide=sing-tab-banks]")');

  await app.key('Ctrl+6');
  await app.waitFor('location.hash==="#/views?tab=singer" && !!document.querySelector(".sing-page [data-guide=sing-tools]")?.offsetWidth');
  await app.key('Ctrl+7');
  await app.waitFor('location.hash==="#/views?tab=cover" && !!document.querySelector(".studio-host .cv-wrap")');
  // Narrow windows must keep the timeline, transport and export button on screen.
  await app.send('Emulation.setDeviceMetricsOverride', {width:980,height:640,deviceScaleFactor:1,mobile:false});
  const compactToggle = '[data-guide=cover-assets-toggle]';
  await app.waitFor('innerWidth===980 && !!document.querySelector("[data-guide=cover-assets-toggle]")?.offsetWidth && !!document.querySelector(".cv-assets")?.offsetWidth');
  const visibleCover = `(() => {
    const pane = document.querySelector('.cv-wrap').getBoundingClientRect();
    const ruler = document.querySelector('.cv-center .ruler').getBoundingClientRect();
    return ruler.width > 175 && ruler.height >= 120 && ['.ruler','.transport','[data-guide=cover-run]'].every(selector => {
      const box = document.querySelector('.cv-wrap ' + selector).getBoundingClientRect();
      return box.width > 0 && box.top >= pane.top && box.bottom <= pane.bottom + 1 && box.right <= pane.right + 1;
    });
  })()`;
  await app.waitFor(visibleCover, { message:'Compact cover timeline and controls fit the normal viewport' });
  await click(compactToggle);
  await app.waitFor('!document.querySelector(".cv-assets").offsetWidth && !!document.querySelector(".cv-inspector").offsetWidth');
  await app.waitFor(visibleCover);
  await click('[data-work-mode]');
  await app.waitFor('!!document.querySelector(".app-shell.work-mode .cv-assets")?.offsetWidth && !!document.querySelector(".cv-inspector").offsetWidth');
  await app.waitFor(visibleCover, { message:'Compact cover timeline and controls fit work mode' });
  await click('[data-work-mode]');
  await app.waitFor('!document.querySelector(".app-shell.work-mode") && !!document.querySelector(".cv-inspector").offsetWidth && !document.querySelector(".cv-assets").offsetWidth');
  await app.send('Emulation.setDeviceMetricsOverride', {width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await app.waitFor('innerWidth===1440 && !!document.querySelector(".cv-assets").offsetWidth && !!document.querySelector(".cv-inspector").offsetWidth');
  await app.key('Ctrl+K');
  await app.waitFor('!!document.querySelector(".cmd-palette .cmd-item")');
  app.assert(await app.eval(`['singer','cover','dialogue'].every(id=>{
    const tab=document.querySelector('.studio-host button[data-view='+id+']');
    const same=[...document.querySelectorAll('.cmd-palette .cmd-item')].filter(c=>c.innerText.trim()===tab.innerText.trim());
    return same.length===1&&same[0].querySelector('svg').innerHTML===tab.querySelector('svg').innerHTML;
  })`), 'Vocal shortcuts appear once with the exact same icons as their tabs');
  await app.key('Escape');
  await app.waitFor('!document.querySelector(".cmd-palette")');
  await app.key('Ctrl+4');
  await app.waitFor('location.hash==="#/transcode" && !!document.querySelector(".group-body .tr-view")');
  await app.key('Ctrl+8');
  await app.waitFor('location.hash==="#/plugins" && !!document.querySelector(".pc .pc-tabs")');
  await app.key('Ctrl+9');
  await app.waitFor('location.hash==="#/rhythm" && !!document.querySelector(".rh-page")');
}
