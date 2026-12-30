// Use real pointer input, wheel, pen and keyboard on the master and vertical EQ.
// Values are read through native inputs, with no app commands or store calls.
import {run} from './ui.mjs';
import assert from 'node:assert/strict';
await run(async({a,$,click,rect,wait,move,down,up,key,shot,log})=>{
  const value=sel=>$('Number(document.querySelector('+JSON.stringify(sel)+').value)');
  const check=async(sel,x)=>{await wait(150);const got=await value(sel);log('parameter',sel,got,x);assert.equal(got,x);};
  const wheel=async(x,y)=>{await a.send('Input.dispatchMouseEvent',{type:'mouseWheel',x,y,deltaX:0,deltaY:-100});await wait(140);};
  const vol='#pb-volume',box=await rect(vol),x=box.left+box.width/2,y=box.top+box.height/2;
  const initial=await value(vol);assert.equal(initial,.85);
  await wheel(x,y);await check(vol,initial);
  await move(x,y);await down(x,y);await move(box.left-130,y,1);await check(vol,0);
  await key('Escape');await up(box.left-130,y);await check(vol,initial);
  await move(x,y);await down(x,y);await up(x,y);await check(vol,.5);
  await wheel(x,y);await check(vol,.51);await key('ArrowLeft');await check(vol,.5);
  await key('Enter');await wait(200);
  const editing=()=> $('document.activeElement.matches(".ns-pop input")');
  assert.equal(await editing(),true);
  await a.send('Input.insertText',{text:'0.216'});await key('Enter');await check(vol,.22);
  await key('Enter');await key('Backspace');await key('Enter');await check(vol,.22);
  await key('Enter');await a.send('Input.insertText',{text:'0.47'});await key('Escape');await check(vol,.22);
  await wait(410);
  for(let i=0;i<2;i++){await down(x,y);await up(x,y);await wait(60);}
  await check(vol,.85);
  const fx='[data-guide="pb-fx"]';await click(fx);await wait(400);
  const knob='.eq-band .eq-vslider',b=await rect(knob);
  assert(b.height>4*b.width,'Vertical EQ track should have real height');
  assert.equal(await $('document.querySelectorAll(".eq-vslider").length'),10);
  const X=b.left+b.width/2,Y=b.top+b.height/2;
  const pen=(type,y,buttons)=>a.send('Input.dispatchMouseEvent',{type,pointerType:'pen',force:buttons?.54:0,button:'left',buttons,x:X,y,clickCount:1});
  await pen('mousePressed',Y,1);await pen('mouseMoved',b.top+6,1);await pen('mouseReleased',b.top+6,0);
  await check(knob,12);await key('Backspace');await check(knob,0);
  await key('Enter');await wait(130);assert.equal(await editing(),true);
  await a.send('Input.insertText',{text:'-6.3'});await key('Enter');await check(knob,-6.5);
  await shot('eq');
  await key('Escape');await a.waitFor('!document.querySelector(".mx-overlay")',{timeout:3200,message:'EQ returns to player'});
  assert.equal(await $('document.querySelector(".mx-overlay")===null'),true);
  assert.equal(await $('document.activeElement.matches(\'[data-guide="pb-fx"]\')'),true);
  await click(fx);await check(knob,-6.5);
  await key('Escape');
  log('PASS parameter precision, cancel, pen, EQ, focus restoration');
},{w:1500,h:888});
