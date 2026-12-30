// Only the native picker's input files are supplied. All edits use visible
// controls and actual pointer/key events, including the cancellation paths.
import {run} from './ui.mjs';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

process.env.FU_NO_CAPTURE='1';
await run(async({a,$,dir,click,btn,rect,wait,key,move,down,up,log})=>{
  const midi=path.join(dir,'arcade.mid'),wav=path.join(dir,'audio-fixtures','pair','pulse.wav');
  const original=[midi,wav].map(file=>fs.readFileSync(file));
  const pick=file=>fs.writeFileSync(path.join(a.dataRoot,'files.json'),JSON.stringify([file]),{flag:'wx'});
  const ready=expr=>a.waitFor(expr,{timeout:12500,message:expr});
  const panel='[data-guide="studio-parts"]',lane=i=>panel+' .lane:nth-child('+i+')';
  const clip=i=>lane(i)+' button.part';
  const read=()=>$('({lanes:[...document.querySelectorAll(".parts .lane")].map(row=>{'+
    'const c=row.querySelector("button.part");return c?{name:c.innerText.trim(),left:c.style.left,width:c.style.width}:null}),'+
    'fields:[...document.querySelectorAll(".parts .inspect input[type=number]")].slice(0,6).map(el=>Number(el.value))})');
  const trace=[];
  async function mark(action,preview=''){
    const state=await read();
    trace.push({action,preview,...state});
    fs.writeFileSync(path.join(a.evidence,'arrange-flow.json'),JSON.stringify(trace,null,2));
    log('PASS',action,preview,state.fields);
    return state;
  }
  const box=q=>rect(q,'',0,false);
  // Like click(), let a suspended inspector layout settle before pressing.
  // Once down, always use the original pointer and never retarget a gesture.
  const center=async q=>{
    for(let i=0;i<6;i++){
      const r=await box(q),x=r.left+r.width/2,y=r.top+r.height/2;
      await move(x,y);await wait(80);
      const after=await box(q);
      if(Math.abs(after.top+after.height/2-y)>=1||Math.abs(after.left+after.width/2-x)>=1)continue;
      assert.ok(await $('document.elementFromPoint('+x+','+y+')?.closest('+JSON.stringify(q)+')!=null'),'Unreachable '+q);
      return {x,y};
    }
    assert.fail('Unstable handle '+q);
  };
  async function drag(q,dx,dy=0,cancel='',invalid=false){
    const {x,y}=await center(q);
    const beatBefore=await $('document.querySelector(".parts .strip").style.getPropertyValue("--beat")');
    await down(x,y);
    try{
      for(let i=1;i<=6;i++){await move(x+dx*i/6,y+dy*i/6,1);await wait(38);}
      assert.equal(await $('document.querySelector(".parts .strip").style.getPropertyValue("--beat")'),beatBefore,'Auto-fit changed the scale during a drag');
      await ready('document.querySelector(".parts .hint")');
      const preview=await $('document.querySelector(".parts .hint").innerText');
      assert.equal(await $('!!document.querySelector(".parts .hint.invalid")'),invalid,preview);
      assert.equal(await $('!!document.querySelector(".parts .ghost.part")'),!invalid,preview);
      if(cancel){await key(cancel);await ready('!document.querySelector(".parts .hint")');}
      return preview;
    }finally{
      await up(x+dx,y+dy);await wait(350);
      assert.equal(await $('!!document.querySelector(".parts .part.ghost,.parts .hint")'),false);
    }
  }
  async function history(combo,expected,row){
    await key(combo);await wait(350);
    if(row)await click(clip(row));
    assert.deepEqual(await read(),expected,combo+' must restore the complete previous edit');
  }
  pick(midi);await btn('导入 MIDI');await wait(920);await click('.ed-modal-mask button','确定');await wait(1950);
  await click('.rail-item','工作台');await wait(850);
  await click('[data-edit-project]');
  for(let i=1;i<=3;i++){
    await click('.studio-controls button','空白音频轨');
    await ready('[...document.querySelectorAll(".studio-lane button")].filter(b=>b.innerText.trim()==="添加音频").length==='+i);
  }
  for(let i=1;i<=2;i++){
    pick(wav);await click('.studio-lane button','添加音频');
    await ready('document.querySelectorAll(\'.studio-lane span[title="pulse.wav"]\').length==='+i);
  }
  await click('[data-edit-project]');await click('[data-editor-panel=arrange]');
  await rect(clip(2));await wait(500);await click(clip(2));await wait(350);
  const before=await mark('import');
  assert.deepEqual(before.fields,[0,0,0,0,0,0]);
  assert.deepEqual(before.lanes.map(row=>!!row),[true,true,false]);
  const beat=await $('parseFloat(document.querySelector(".parts .strip").style.getPropertyValue("--beat"))');
  const row=(await box(lane(1))).height;
  assert.ok(beat>8&&row>24,'need usable timeline geometry');
  const q=clip(2),edge=type=>q+' [data-edge='+type+']';
  const recheck=process.env.FU_RECHECK;
  function sourcesUnchanged(){
    for(const [i,file] of [midi,wav].entries())assert.ok(original[i].equals(fs.readFileSync(file)),'source file changed');
    assert.deepEqual(a.consoleErrors,[]);
  }
  if(recheck!=='part-edges'){
    await drag(q,beat*2,row,'Escape');assert.deepEqual(await read(),before);
    await drag(q,beat*2,-row,'',true);assert.deepEqual(await read(),before);
    await mark('escape and occupied target');
    const cross=await drag(q,beat*2,row);
    const shifted=await read();
    assert.deepEqual(shifted.lanes.map(v=>!!v),[true,false,true]);
    assert.equal(shifted.fields[0],2);
    await mark('cross-lane move',cross);
    await history('Ctrl+z',before,2);
    await history('Ctrl+y',shifted,3);
    await history('Ctrl+z',before,2);
    await mark('undo redo');
    await drag(q,0,row*2,'',true);
    assert.deepEqual(await read(),before,'Release below the last track must discard the gesture');
    sourcesUnchanged();
    await mark('outside drop rejected and source files unchanged');
    if(recheck==='part-move')return;
  }
  let prior=before;
  for(const [field,index,beats,ms] of [['skip',1,2,1000],['trim',2,-2,800],['fadeIn',3,1,500],['fadeOut',4,-1,400]]){
    const source=edge(field),dx=beat*beats;
    await drag(source,dx,0,'Ctrl+z');
    assert.deepEqual(await read(),prior,'Ctrl+Z during a drag must cancel only the preview');
    const outside=(await box(lane(2)+' .strip')).left-28;
    await drag(source,outside-(await center(source)).x,0,'',true);
    assert.deepEqual(await read(),prior,'Outside release must leave '+field+' unchanged');
    const preview=await drag(source,dx);
    const next=await read();
    // A physical pointer can round a free fade to the nearest CSS pixel.
    const tolerance=field.startsWith('fade')?500/beat+1:1;
    assert.ok(Math.abs(next.fields[index]-ms)<=tolerance,field+' in ms: '+next.fields[index]);
    assert.ok(preview.includes(Math.round(next.fields[index])+' ms'),preview);
    if(field==='skip')assert.equal(next.fields[0],2);
    if(field==='trim'||field==='skip')assert.ok(parseFloat(next.lanes[1].width)<parseFloat(prior.lanes[1].width));
    await mark(field,preview);
    await history('Ctrl+z',prior);
    await history('Ctrl+y',next);
    prior=next;
  }
  if(recheck==='part-edges'){
    sourcesUnchanged();
    await mark('checked clip edges, unchanged source files');
    return;
  }
  const first=await center(clip(1));
  await move(first.x,first.y);
  for(const type of ['mousePressed','mouseReleased']){
    await a.send('Input.dispatchMouseEvent',{...first,type,modifiers:8,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1});
  }
  await ready('document.querySelectorAll(".parts .lane.picked").length===2');
  const grouped=await drag(clip(1),0,row);
  const group=await read();
  assert.deepEqual(group.lanes,[null,prior.lanes[0],prior.lanes[1]]);
  await mark('move two lanes together',grouped);
  await history('Ctrl+z',prior,2);
  await mark('group undo');
  sourcesUnchanged();
  log('PASS arrangement gestures, original MIDI and WAV unchanged');
},{w:process.env.FU_NARROW?1030:1440,h:process.env.FU_NARROW?710:900});
