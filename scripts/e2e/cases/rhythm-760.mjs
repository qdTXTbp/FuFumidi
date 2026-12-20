// Isolated desktop storage, no external traffic and no access to the user's MIDI.
export default async function (app) {
  const find=sel=>'document.querySelector('+JSON.stringify(sel)+')';
  const wait=sel=>app.waitFor('!!'+find(sel),{timeout:12000,message:sel});
  async function click(sel){await wait(sel);await app.click(sel);}
  const button=async(sel,text)=>{
    const q='Array.from(document.querySelectorAll('+JSON.stringify(sel)+')).find(b=>!b.disabled&&b.innerText.trim()==='+JSON.stringify(text)+')';
    await app.waitFor('!!'+q,{message:text});await app.eval(q+'.click()');
  };
  const choose=async(i,val)=>{
    await app.eval('(()=>{const el=document.querySelectorAll(".rh-settings select")['+i+'];el.value='+JSON.stringify(val)+';el.dispatchEvent(new Event("change",{bubbles:true}));return true})()');
  };
  await app.waitFor('!!window.__fufumidiE2E');
  await app.completeFirstRun();
  await click('.primary-rail .rail-item[aria-label="音游"]');
  try{await wait('.rh-launch button.play:enabled');}
  catch(e){console.log(await app.eval('({route:location.hash,view:document.querySelector(".rh-page")?.innerText.slice(0,154)})'));throw e;}
  app.assert(await app.eval('document.querySelectorAll(".rh-song-list .rh-song").length')===12,'All 12 titles available offline');
  app.assert(await app.eval('document.querySelectorAll(".rh-quad button").length')===4,'Four styles for one title');
  await app.screenshot('rhythm-library');
  // A single playable C4 and a 500 ms duration. Use the real file input, worker,
  // scheduler, device handler and IndexedDB instead of pre-filling game state.
  await app.eval(`(()=>{
    const transfer=new DataTransfer();
    const bytes=[77,84,104,100,0,0,0,6,0,0,0,1,1,224,77,84,114,107,0,0,0,13,0,144,60,100,131,96,128,60,0,0,255,47,0];
    transfer.items.add(new File([new Uint8Array(bytes)],'e2e-c4.mid',{type:'audio/midi'}));
    const input=document.querySelector('.rh-browser input[type=file]');
    input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));return true;
  })()`);
  await wait('.rh-song[aria-pressed=true] .simple');
  await wait('button.play:enabled');
  await choose(2,'wait');
  await click('button.play:enabled');
  await app.waitFor('document.querySelector(".rs-message")?.textContent.includes("等你")',{message:'wait for C4'});
  await app.key('D');
  await wait('.rh-result button.primary:enabled');
  app.assert(await app.eval('document.querySelector(".rh-tallies strong").innerText')==='100%','Hit the single note with D');
  await app.screenshot('rhythm-result');
  await click('.rh-result .icon');
  await click('#rh-tab-history');
  await wait('.rh-record');
  await button('.rh-record button','回放');
  await wait('.rh-finish[aria-label="回放结束"]');
  app.assert(await app.eval('document.querySelector(".rh-tallies strong").innerText')==='100%','Local replay recomputed');
  await click('.rh-result .icon');
  await click('#rh-tab-community');
  await click('.rh-pack-grid button:enabled');
  await button('#rh-panel article button','去演奏');
  await wait('button.play:enabled');
  await click('#rh-tab-studio');
  await click('.rh-new button:nth-child(3):enabled');
  await wait('.re-mark');
  await app.eval(`(()=>{
    const el=document.querySelector('.re-title');
    el.value='稿件测试';el.dispatchEvent(new Event('change',{bubbles:true}));return true;
  })()`);
  await click('.re-transport [title="撤销"]:enabled');
  app.assert(await app.eval('document.querySelector(".re-title").value')==='邮船夜航','Undo changes the draft only');
  await click('.re-transport [title="重做"]:enabled');
  await button('.rh-editor button','保存版本');
  await app.waitFor('document.querySelector(".rh-editor .rh-hint")?.textContent.includes("已保存")');
  await app.screenshot('rhythm-workshop');
  await app.eval('window.__oldRhythmPage=true;location.reload()');
  await app.waitFor('!window.__oldRhythmPage && !!window.__fufumidiE2E && !!document.querySelector(".rh-launch button.play:enabled")', {
    timeout:20000,message:'Reloaded the library before reopening the workshop',
  });
  await click('#rh-tab-studio');
  await wait('.rh-record');
  app.assert(await app.eval('document.querySelector(".rh-record").textContent.includes("稿件测试")'),'Draft survives reload');
  await click('#rh-tab-history');
  await wait('.rh-record');
  app.assert(await app.eval('document.querySelectorAll(".rh-record").length')===1,'Watching did not earn a second record');
}
