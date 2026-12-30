// Isolated Electron walkthrough. Observe only rendered controls and screens.
// No production profile, wallet edits, imported data or access to app stores.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {launchApp,ARTIFACTS,sleep} from '../e2e/lib.mjs';
assert.ok(!process.env.FUFUMIDI_E2E_EXECUTABLE&&!process.env.FUFUMIDI_E2E_ASAR);
process.env.FUFUMIDI_E2E_HIDDEN='1';
let port=24251;
while(fs.existsSync(path.join(ARTIFACTS,'data-'+port))||fs.existsSync(path.join(ARTIFACTS,'ud-'+port)))port++;
assert.ok(port<24300);
const evidence=path.resolve(process.argv[2]||ARTIFACTS);
fs.mkdirSync(evidence,{recursive:true});
const file=name=>path.join(evidence,'theme-'+port+'-'+name);
const app=await launchApp({port,args:['--mute-audio','--force-device-scale-factor=1','--disable-background-timer-throttling',
  '--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows','--disable-features=CalculateNativeWinOcclusion']});
const report={port,steps:[]};
const item=sel=>'document.querySelector('+JSON.stringify(sel)+')';
const read=source=>app.eval(source);
const wait=(source,timeout=6000)=>app.waitFor(source,{timeout,interval:60,message:source.slice(0,110)});
const size=async(width,height,dpi=1)=>{
  await app.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:dpi,mobile:false});
  await sleep(360);
};
const attr=(sel,name)=>read(item(sel)+'?.getAttribute('+JSON.stringify(name)+')');
const text=sel=>read(item(sel)+'?.innerText');
async function spot(sel,x=.5,y=.5) {
  const at='(()=>{const e='+item(sel)+';if(!e||e.disabled)return null;const b=e.getBoundingClientRect(),x=b.x+b.width*'+x+',y=b.y+b.height*'+y+';return e.contains(document.elementFromPoint(x,y))?{x,y}:null})()';
  await wait(at);
  return read(at);
}
const mouse=(type,p,press=false)=>app.send('Input.dispatchMouseEvent',{type:'mouse'+type,...p,button:'left',
  buttons:press?1:0,clickCount:type==='Moved'?0:1});
async function click(sel){
  const p=await spot(sel);
  await mouse('Moved',p);await mouse('Pressed',p,true);await mouse('Released',p);
  await sleep(165);
}
async function drag(p,q,cancel=false){
  await mouse('Moved',p);
  await mouse('Pressed',p,true);
  for(let i=1;i<=8;i++){
    await mouse('Moved',{x:p.x+(q.x-p.x)*i/8,y:p.y+(q.y-p.y)*i/8},true);await sleep(22);
  }
  if(cancel)await app.key('Escape');
  await mouse('Released',q);
  await sleep(240);
}
const snap=async name=>{
  if(process.env.FU_NO_CAPTURE==='1')return;
  const image=await app.capturePng();
  fs.writeFileSync(file(name+'.png'),Buffer.from(image.data,'base64'),{flag:'wx'});
};
const tiles=()=>read('[...document.querySelectorAll(".rc-choose")].map(v=>v.dataset.themeId)');
const rows=()=>read('[...document.querySelectorAll(".rt-layer")].map(v=>v.dataset.sortId)');
const tile=id=>'article[data-sort-id="'+id+'"]';
const row=id=>'.rt-layer[data-sort-id="'+id+'"]';
const cv='.rt-edit .rt-stage > canvas[data-selected-layer]';
const pose=()=>text('.rt-geometry output');
const screen=()=>read('[...document.querySelectorAll(".rt-desk,.rt-grid,.rt-panel,.rt-content,.rc-index,.rc-rail")].filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+3).map(e=>[e.className,e.clientWidth,e.scrollWidth])');
try{
  await app.send('Emulation.setFocusEmulationEnabled',{enabled:true});
  await size(1480,940);
  await wait(item('.lang-welcome-mask .lw-item'),25000);
  await sleep(460);
  await click('.lang-welcome-mask .lw-item');
  await sleep(780);await app.key('Escape');await sleep(1200);await app.key('Escape');await sleep(410);
  await click('.rail-item[aria-label="音游"]');
  await wait(item('#rh-tab-themes:enabled'));
  await sleep(1250);
  await click('#rh-tab-themes');
  await wait(item('.rc-sort select:enabled'));
  await sleep(400);
  const original=await tiles();
  assert.ok(original.length>10);
  report.count=original.length;
  report.locked=await read('document.querySelectorAll(".rc-choose[data-owned=false] .rc-price").length');
  assert.ok(report.locked>0);
  await snap('gallery');
  const grab=tile(original[0])+' .rc-grip';
  await drag(await spot(grab),await spot(tile(original[1])));
  assert.deepEqual((await tiles()).slice(0,2),[original[1],original[0]]);
  await click('.rc-sort button:first-of-type');
  assert.deepEqual(await tiles(),original);
  await click('.rc-sort button:last-of-type');
  assert.equal((await tiles())[0],original[1]);
  await drag(await spot(grab),await spot(tile(original[2])),true);
  assert.equal((await tiles())[0],original[1]);
  await click(tile(original[1])+' .rc-star');
  assert.equal(await attr(tile(original[1])+' .rc-star','aria-pressed'),'true');
  await click('[data-filter=saved]');
  assert.deepEqual(await tiles(),[original[1]]);
  report.steps.push('gallery, locked prices, reorder, undo, redo, Escape, star and filter');
  await click('[data-filter=owned]');
  await click('.rc-choose[data-owned=true]');
  await wait(item('.rt-rail'));
  await click('[data-theme-modify]');
  await click('[data-editor-pane=layers]');
  await wait(item('.rt-layers .rt-layer'));
  await sleep(350);
  report.order=await rows();
  await snap('edit');
  const a=report.order[1],b=report.order[2];
  await drag(await spot(row(a)+' .rt-grip'),await spot(row(b)));
  assert.equal((await rows())[1],b);
  await click(row(b)+' button:nth-child(4)');
  assert.equal(await attr(row(b)+' button:nth-child(4)','aria-pressed'),'true');
  await drag(await spot(row(a)+' .rt-grip'),await spot(row(b)));
  assert.equal((await rows())[1],b);
  await click(row(b)+' button:nth-child(4)');
  await click(row(b)+' button:nth-child(3)');
  assert.equal(await attr(row(b)+' button:nth-child(3)','aria-pressed'),'false');
  await click(row(b)+' button:nth-child(3)');
  report.steps.push('layer drag, lock, blocked reordering and visibility');
  await click(row('grade')+' .rt-layer-name');
  const prior=await pose();
  report.initial=prior;
  report.layers=await read('(()=>{const c='+item(cv)+';if(!c)return null;const b=c.getBoundingClientRect();return document.elementsFromPoint(b.x+b.width/2,b.y+b.height*.63).slice(0,6).map(n=>n.tagName+"."+n.className);})()');
  const center=await spot(cv,.5,.63);
  const moved={x:center.x+49,y:center.y-43};
  await drag(center,moved);
  report.moved=await pose();
  assert.equal(await attr(cv,'data-selected-layer'),'grade');
  assert.notEqual(report.moved,prior);
  await snap('moved');
  await drag(moved,center,true);
  assert.equal(await pose(),report.moved);
  await app.key('Ctrl+Z');await sleep(160);
  assert.equal(await pose(),prior);
  await app.key('Ctrl+Y');await sleep(160);
  assert.equal(await pose(),report.moved);
  report.steps.push('grade position, cancelled gesture, keyboard undo and redo');
  // Grip positions read from the stage at 1480 x 940, not from application internals.
  const offset=(p,x,y)=>({x:p.x+x,y:p.y+y});
  await drag(offset(moved,30,17),offset(moved,39,22));
  report.scaled=await pose();
  assert.match(report.scaled,/· 1[1-4]\d% · 0°$/);
  await drag(offset(moved,0,-43),offset(moved,28,-28));
  report.rotated=await pose();
  assert.match(report.rotated,/· 1[1-4]\d% · [34]\d(?:\.\d)?°$/);
  await snap('rotated');
  const reset='.rt-layers>.rh-row:first-child button';
  await click(reset);
  assert.equal(await pose(),prior);
  report.steps.push('canvas scale and rotation grips, reset');
  await app.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:3});
  const touch=(type,points)=>app.send('Input.dispatchTouchEvent',{type:'touch'+type,
    touchPoints:points.map(({x,y},i)=>({x,y,id:i+1,radiusX:2,radiusY:2,force:.5}))});
  await touch('Start',[center]);
  await touch('Start',[center,offset(center,90,0)]);
  await touch('Move',[center,offset(center,108,38)]);
  await sleep(120);
  await touch('End',[]);
  await sleep(340);
  report.pinched=await pose();
  await app.send('Emulation.setTouchEmulationEnabled',{enabled:false});
  assert.match(report.pinched,/· 1[1-4]\d% · [12]\d(?:\.\d)?°$/);
  await click('[data-theme-discard]');
  assert.equal(await pose(),prior);
  assert.deepEqual(await rows(),report.order);
  report.steps.push('two-touch scale, rotation, translation and full discard');
  report.overflow=await screen();
  await size(980,650,1.5);
  report.narrow=await screen();
  report.dpr=await read('devicePixelRatio');
  // Some hidden Electron capture surfaces repeat pixels at fractional DPR.
  // Exercise the scaled layout first, then capture the same CSS viewport 1:1.
  await size(980,650,1);
  report.compact=await screen();
  await snap('compact');
  assert.deepEqual(report.overflow,[]);
  assert.deepEqual(report.narrow,[]);
  assert.deepEqual(report.compact,[]);
  assert.equal(app.exceptions.length+app.consoleErrors.length,0);
  report.ok=true;
}catch(e){
  report.failure=String(e.message||e);
  report.at=await pose().catch(()=>undefined);
  await snap('error').catch(()=>{});
  throw e;
}finally{
  report.errors=app.consoleErrors;report.exceptions=app.exceptions;
  fs.writeFileSync(file('report.json'),JSON.stringify(report,null,2),{flag:'wx'});
  await app.close();
  console.log(file('report.json'),JSON.stringify(report));
}
