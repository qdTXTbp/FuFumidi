// Isolated desktop storage, no external traffic and no access to the user's MIDI.
export default async function (app) {
  const find=sel=>'document.querySelector('+JSON.stringify(sel)+')';
  const wait=sel=>app.waitFor('!!'+find(sel),{timeout:12000,message:sel});
  async function click(sel){await wait(sel);await app.click(sel);}
  const button=async(sel,text)=>{
    const q='Array.from(document.querySelectorAll('+JSON.stringify(sel)+')).find(b=>!b.disabled&&b.innerText.trim()==='+JSON.stringify(text)+')';
    await app.waitFor('!!'+q,{message:text});await app.eval(q+'.click()');
  };
  await app.waitFor('!!window.__fufumidiE2E');
  await app.completeFirstRun();
  await click('.primary-rail .rail-item[aria-label="音游"]');
  const ready='.lv-dock button.play:enabled';
  await wait(ready);
  app.assert(await app.eval('document.querySelectorAll(".lv-sleeve[data-group^=album-]").length')===13,'Offline albums');
  app.assert(await app.eval('document.querySelector(".lv-sleeve[data-group=all]").title.endsWith("150")'),'Full catalogue');
  await app.screenshot('rhythm-library');
  await click('.lv-sleeve[data-group=selection]');
  await wait('.lv-now');
  await click(ready);
  await wait('.ld-page');
  app.assert(await app.eval('document.querySelectorAll(".ld-card").length')===4,'Four difficulties');
  await click('.ld-card[data-band="3"]');
  await click('.ld-page [data-level="15"]');
  await wait('.ld-cta .play:enabled');
  await app.screenshot('rhythm-difficulties');
  await app.key('Escape');
  await wait(ready);
  await click('.lv-create:enabled');
  await wait('.re-mark');
  const oldName=await app.eval('document.querySelector(".re-title").value');
  await app.eval(`(()=>{
    const el=document.querySelector('.re-title');
    el.value='稿件测试';el.dispatchEvent(new Event('change',{bubbles:true}));return true;
  })()`);
  await click('.re-transport [title="撤销"]:enabled');
  app.assert(await app.eval('document.querySelector(".re-title").value')===oldName,'Undo changes the draft only');
  await click('.re-transport [title="重做"]:enabled');
  await button('.rh-editor button','保存版本');
  await app.waitFor('document.querySelector(".rh-editor .rh-hint")?.textContent.includes("已保存")');
  await app.screenshot('rhythm-workshop');
  await app.eval('window.__oldRhythmPage=true;location.reload()');
  await app.waitFor('!window.__oldRhythmPage && !!window.__fufumidiE2E && !!document.querySelector(".lv-dock button.play:enabled")', {
    timeout:20000,message:'Reloaded the library before reopening the workshop',
  });
  await click('#rh-tab-studio');
  await wait('.rh-record');
  app.assert(await app.eval('document.querySelector(".rh-record").textContent.includes("稿件测试")'),'Draft survives reload');

}
