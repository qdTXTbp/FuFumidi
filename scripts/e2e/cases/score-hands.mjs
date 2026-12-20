import { encodeMidi } from '../../../frontend/src/core/midi.js';

export default async function (app) {
  await app.waitFor('!!window.__fufumidiE2E');
  const notes = [];
  for (let i=0; i<8; i++) {
    const start = i*480;
    notes.push({midi:40+i%4,start,end:start+480,vel:65,ch:0});
    for (let j=0; j<2; j++) notes.push({midi:64+j*4,start:start+j*240,end:start+(j+1)*240,vel:80,ch:0});
  }
  const bytes = encodeMidi([{ name:'Piano', ch:0, program:0, notes, events:[], ccs:[] }], {division:480});
  await app.eval("window.__fufumidiE2E.importMidi('piano-hands.mid',"+JSON.stringify(Array.from(bytes))+")");
  await app.waitFor('window.__fufumidiE2E.hasSong()');
  await app.navigate('#/music?tab=score');
  await app.waitFor('!!document.querySelector(".score-pages") && !!document.querySelector(".score-hands")',{timeout:30000});
  for (const [mode,l,r] of [['auto',8,16],['left',8,0],['right',0,16],['both',8,16]]) {
    await app.eval('(()=>{const s=document.querySelector(".score-hands");s.value="'+mode+'";s.dispatchEvent(new Event("change",{bubbles:true}));return true})()');
    await app.waitFor('!!document.querySelector(".score-pages") && document.querySelectorAll("#abcScore [data-hand=left]").length==='+l+' && document.querySelectorAll("#abcScore [data-hand=right]").length==='+r);
  }
  app.assert(await app.eval('document.querySelectorAll("#abcScore .measure").length===2'), 'Two measures on one grand staff');
  await app.eval('document.querySelector(".score-menu-button").click()');
  await app.waitFor('!!document.querySelector(".score-output")');
  await app.eval('document.querySelector(".score-menu-button").click()');
  await app.eval('document.querySelector(".score-pop-wrap button").click()');
  await app.waitFor('!!document.querySelector(".score-options .score-switches")');
}
