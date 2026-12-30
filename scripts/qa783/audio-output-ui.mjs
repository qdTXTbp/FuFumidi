// Drive the shipped renderer with pointer and keyboard events. The existing
// test-only folder picker grants only the generated QA files for this run.
// node scripts/qa783/audio-output-ui.mjs <audio-fixtures> [evidence-directory]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {launchApp,ARTIFACTS,sleep} from '../e2e/lib.mjs';
assert.ok(process.argv[2] && !process.env.FUFUMIDI_E2E_EXECUTABLE && !process.env.FUFUMIDI_E2E_ASAR);
const sources=fs.realpathSync.native(process.argv[2]);
const manifest=JSON.parse(fs.readFileSync(path.join(sources,'manifest.json'),'utf8'));
assert.equal(manifest.generation,'Local test chirps, no recorded music');
assert.equal(manifest.gapless.samplesIdentical,true);
process.env.FUFUMIDI_E2E_HIDDEN='1';
let port=24061;
while(fs.existsSync(path.join(ARTIFACTS,'data-'+port))||fs.existsSync(path.join(ARTIFACTS,'ud-'+port)))port++;
assert.ok(port<24110);
const evidence=path.resolve(process.argv[3]||ARTIFACTS);
fs.mkdirSync(evidence,{recursive:true});
const file=name=>path.join(evidence,'output-'+port+'-'+name);
const opts={port,formatFixture:true,args:['--force-device-scale-factor=1','--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding','--disable-background-timer-throttling','--mute-audio']};
const app=await launchApp(opts);
const report={port,observation:'UI playback only, system output muted for this isolated app',steps:[]};
const first=sel=>'document.querySelector('+JSON.stringify(sel)+')';
const read=expr=>app.eval(expr);
const wait=(expr,timeout=6000)=>app.waitFor(expr,{timeout,interval:40,message:expr.slice(0,90)});
async function click(selector,label='',index=0,ratio=.5) {
  const item='[...document.querySelectorAll('+JSON.stringify(selector)+')].filter(e=>e.offsetWidth&&e.offsetHeight&&!e.disabled'+
    (label?'&&[e.innerText.trim(),e.title,e.getAttribute("aria-label")].includes('+JSON.stringify(label)+')':'')+')['+index+']';
  const at='(()=>{const e='+item+';if(!e)return null;const b=e.getBoundingClientRect(),x=b.x+b.width*'+ratio+',y=b.y+b.height/2;return e.contains(document.elementFromPoint(x,y))?{x,y}:null})()';
  await wait(at);
  const xy=await read(at);
  await app.send('Input.dispatchMouseEvent',{type:'mouseMoved',...xy});
  for(const pressed of [true,false])await app.send('Input.dispatchMouseEvent',{type:pressed?'mousePressed':'mouseReleased',
    ...xy,button:'left',buttons:pressed?1:0,clickCount:1});
  await sleep(100);
}
const text=sel=>read(first(sel)+'?.innerText');
const screenshot=async name=>{
  if(process.env.FU_NO_CAPTURE==='1')return;
  const result=await app.capturePng();
  fs.writeFileSync(file(name+'.png'),Buffer.from(result.data,'base64'),{flag:'wx'});
};
const tab=label=>click('.music-switch .gp-tab',label);
const title='.audio-now .meta h2', panel='[data-audio-output-panel][open]',status='[data-output-status]';
const clock='Number('+first('.audio-now .scrub input')+'?.value)';
const rows='[...document.querySelectorAll(".track .song-name b")].map(e=>e.innerText)';
async function search(query) {
  await click('.local-shelf input[type=search]');
  await app.key('Ctrl+A');
  await app.type(query);
  await sleep(220);
}
try {
  const out=path.join(app.dataRoot,'qa-outputs');
  for(const [src,dest] of [['gapless/01.wav','seam-01.wav'],['gapless/02.wav','seam-02.wav'],['tags/高解析.flac','level.flac'],
    ['matrix/stereo.m4a','compressed-01.m4a'],['matrix/vorbis.ogg','compressed-02.ogg']]) {
    const input=path.join(sources,src);
    assert.ok(fs.lstatSync(input).isFile() && fs.realpathSync(input)===path.resolve(input));
    fs.copyFileSync(input,path.join(out,dest),fs.constants.COPYFILE_EXCL);
  }
  await app.send('Emulation.setFocusEmulationEnabled',{enabled:true});
  await app.send('Emulation.setDeviceMetricsOverride',{width:1340,height:820,deviceScaleFactor:1,mobile:false});
  await wait(first('.lang-welcome-mask .lw-item'),25000);
  await sleep(450);
  await click('.lang-welcome-mask .lw-item');
  await sleep(720);
  await app.key('Escape');
  await sleep(1200);
  await app.key('Escape');
  await sleep(400);
  await click('.rail-item','音乐');
  await click('.sources button','音频曲库');
  await tab('曲目');
  await click('[data-audio-folder]');
  await wait('document.querySelectorAll(".track").length===5',30000);
  await search('seam');
  await wait('document.querySelectorAll(".track").length===2');
  if((await read(rows))[0].includes('02'))await click('.sound-library [aria-label="逆序"]');
  report.rows=await read(rows);
  assert.ok(report.rows[0].includes('01'));
  await click('.track .start');
  await wait(first('.track.playing'));
  await tab('正在播放');
  await wait(clock+'>0');
  await click('[data-audio-output]');
  await click('[data-output-direct]');
  await click('[data-output-gapless]');
  report.output=await text(status);
  report.devices=await read(first('#listening-device')+'.options.length');
  report.steps.push('direct');
  console.log(report.output);
  await wait(first(status)+'?.innerText==="已排程无缝衔接"',6100);
  report.steps.push('armed');
  report.at=await read(clock);
  await wait(first(title)+'?.innerText?.includes("02") && '+clock+'>0',8000);
  report.nextAt=await read(clock);
  report.next=await text(title);
  report.steps.push('advanced');
  await app.key('Escape');
  await wait('!'+first(panel));
  await click('.audio-now .transport .primary');
  await wait(first('.audio-now .transport .primary')+'.title==="播放"');
  await click('.audio-now .scrub input','',0,.08);
  await click('[data-audio-output]');
  await click('[data-output-level]');
  await click('#listening-balance','',0,.73);
  report.pan=await read(first('#listening-balance')+'.value');
  assert.ok(+report.pan>.25);
  await click('#listening-fade','',0,.25);
  report.fade=await read(first('#listening-fade')+'.value');
  assert.ok(+report.fade>0);
  assert.equal(await read(first('[data-output-gapless]')+'.checked'),false);
  const before=await read(clock);
  await app.key('Escape');
  await wait('!'+first(panel));
  await click('.audio-now .transport .primary');
  await wait(clock+'>'+String(before+.2));
  report.after=await read(clock);
  report.steps.push('switched to native with fade');
  await tab('曲目');
  await search('高解析');
  await wait('document.querySelectorAll(".track").length===1');
  await click('.track .start');
  await wait(first('.track.playing'));
  await tab('正在播放');
  await click('[data-audio-output]');
  report.gain=await text('[data-rg]');
  assert.equal(report.gain,'-4.5 dB');
  assert.ok(await read(first('[data-output-level]')+'.checked'));
  report.steps.push('ReplayGain');
  const device=first('#listening-device');
  if(report.devices>1 && await read('!'+device+'.disabled')) {
    await click('[data-output-direct]');
    for(let i=0;i<15 && !await read('document.activeElement==='+device);i++) {
      await app.key('Shift+Tab');
      await sleep(70);
    }
    await wait('document.activeElement==='+device);
    await app.key('ArrowDown');
    await sleep(240);
    await wait(device+'.getAttribute("aria-busy")==="false"');
    report.changed=await read(device+'.selectedIndex');
    await app.key('Home');
    await sleep(240);
    await wait(device+'.getAttribute("aria-busy")==="false" && '+device+'.selectedIndex===0');
    report.restored=true;
    report.steps.push('select device and reset');
  }
  await app.send('Emulation.setDeviceMetricsOverride',{width:900,height:590,deviceScaleFactor:1,mobile:false});
  await sleep(280);
  report.overflow=await read(first(panel)+'.scrollWidth - '+first(panel)+'.clientWidth');
  assert.ok(report.overflow<=1);
  await screenshot('output');
  await app.key('Escape');
  await wait('!'+first(panel));
  await app.send('Emulation.setDeviceMetricsOverride',{width:1340,height:820,deviceScaleFactor:1,mobile:false});
  await tab('曲目');
  await search('compressed');
  await wait('document.querySelectorAll(".track").length===2');
  const compressed=await read(rows);
  await click('.track .start');
  await wait(first('.track.playing'));
  await tab('正在播放');
  await wait(clock+'>0');
  await click('.audio-now .scrub input','',0,.60);
  await click('[data-audio-output]');
  await click('[data-output-gapless]');
  await wait(first(status)+'?.innerText==="下一首已预载"',5200);
  report.preloaded=await text(status);
  await wait(first(title)+'?.innerText==='+JSON.stringify(compressed[1])+' && '+clock+'>0',7000);
  report.compressed=[compressed[0],await text(title)];
  report.steps.push('compressed preload');
  assert.equal(app.exceptions.length+app.consoleErrors.length,0);
  report.ok=true;
} catch(e) {
  report.failure=String(e?.message||e);
  report.panel=await text(status);
  report.now=await text(title);
  await screenshot('error').catch(()=>{});
  throw e;
} finally {
  report.exceptions=app.exceptions;
  report.errors=app.consoleErrors;
  fs.writeFileSync(file('report.json'),JSON.stringify(report,null,2),{flag:'wx'});
  await app.close();
  console.log(file('report.json'),JSON.stringify(report));
}
