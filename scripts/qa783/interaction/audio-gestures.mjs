// P0 7–12. Run once in the disposable profile prepared by ui.mjs.
// No app API calls, screenshots, injected DOM events or file-picker shortcuts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {run} from './ui.mjs';

process.env.FU_NO_CAPTURE='1';
delete process.env.FU_RECORD;

await run(async({a,$,dir,wait,click,btn,rect,move,down,up,key,log})=>{
  const pair=path.join(dir,'audio-fixtures','pair');
  const pulse=path.join(pair,'pulse.wav'),midi=path.join(pair,'pulse.mid');
  const duplicate=path.join(dir,'duplicate.wav'),other=path.join(dir,'padded.wav');
  const input=fs.readFileSync(pulse);
  assert.equal(input.toString('ascii',0,4),'RIFF');
  assert.equal(input.toString('ascii',8,12),'WAVE');
  assert.equal(input.readUInt32LE(4),input.length-8);
  fs.copyFileSync(pulse,duplicate,fs.constants.COPYFILE_EXCL);
  // Exact copies must deduplicate. A different file fingerprint is needed
  // for sorting two rows, so insert a legal RIFF padding chunk before fmt.
  const padded=Buffer.concat([input.subarray(0,12),Buffer.from('JUNK\x04\0\0\0QA78','latin1'),input.subarray(12)]);
  padded.writeUInt32LE(padded.length-8,4);
  assert.ok(padded.subarray(24).equals(input.subarray(12)));
  fs.writeFileSync(other,padded,{flag:'wx'});
  const originals=[pulse,duplicate,other,midi].map(file=>[file,fs.readFileSync(file)]);
  const fingerprints=['f62c16e9be5078c1','1a69a9b382a871a7','8624b51b9d29c84e',
    'd907c599f6544e13','74faa1a6395b24d6','595f38ba6ee32560'];
  const results=[];
  function record(p0,action,observed){
    assert.deepEqual(a.exceptions,[],action);
    assert.deepEqual(a.consoleErrors,[],action);
    for(const [file,bytes] of originals)assert.ok(fs.readFileSync(file).equals(bytes),path.basename(file));
    results.push({p0,fingerprint:fingerprints[p0-7],action,observed,filesUnchanged:true});
    fs.writeFileSync(path.join(a.evidence,'audio-gestures.json'),JSON.stringify(results,null,2));
    log('PASS',p0,action,observed);
  }
  const q=s=>'document.querySelector('+JSON.stringify(s)+')';
  const all=s=>'[...document.querySelectorAll('+JSON.stringify(s)+')]';
  const ready=expr=>a.waitFor(expr,{timeout:18000,message:expr});
  const count=(s,n)=>ready(all(s)+'.length==='+n);
  const text=s=>$(q(s)+'.innerText.trim()');
  const near=(actual,expected,tolerance=.04)=>assert.ok(Number.isFinite(actual)&&
    Math.abs(actual-expected)<tolerance,actual+' expected '+expected);
  async function point(s,index=0,fx=.5,fy=.5){
    const b=await rect(s,'',index);
    const x=b.left+fx*b.width,y=b.top+fy*b.height;
    assert.ok(await $('document.elementFromPoint('+x+','+y+')?.closest('+JSON.stringify(s)+')==='+all(s)+'['+index+']'),
      'Unreachable control '+s+' row '+index);
    return {x,y};
  }
  async function fileDrag(selector,files,indicator,cancel=false){
    const target=await point(selector);
    const send=type=>a.send('Input.dispatchDragEvent',{type,...target,data:{files,items:[],dragOperationsMask:1}});
    if(indicator)await ready('!'+q(indicator));
    await send('dragEnter');
    let commit=false;
    try{
      await send('dragOver');
      if(indicator)await ready(q(indicator));
      commit=!cancel;
    }finally{await send(commit?'drop':'dragCancel');}
    if(indicator)await ready('!'+q(indicator));
    await wait(250);
  }
  async function drag(start,end,preview,cancel='',shift=false){
    await move(start.x,start.y);
    if(shift)await a.send('Input.dispatchMouseEvent',{type:'mousePressed',...start,button:'left',buttons:1,modifiers:8,clickCount:1});
    else await down(start.x,start.y);
    try{
      for(let i=1;i<=8;i++){
        await move(start.x+(end.x-start.x)*i/8,start.y+(end.y-start.y)*i/8,1);
        await wait(24);
      }
      await preview();
      if(cancel)await key(cancel);
    }finally{await up(end.x,end.y);}
    await wait(220);
  }
  const tracks='.sound-library .scroll[data-audio-scroll] [data-audio-slot]';
  const shelf='.local-shelf',lists=shelf+' .lists[data-audio-scroll] [data-audio-list]';
  const favorites=shelf+' [data-audio-target=favorites]',library=shelf+' [data-audio-target=all]';
  const slots=()=>$(all(tracks)+'.map(e=>e.dataset.audioSlot)');
  const listNames=()=>$(all(lists)+'.map(e=>e.title)');
  const songsReady=async n=>{
    await count(tracks,n);
    await ready(q('[data-audio-import]:enabled'));
    await ready(q(library+' small')+'.innerText.trim()==='+JSON.stringify(String(n)));
  };
  await click('.rail-item','音乐');await wait(850);await btn('音频曲库');
  await ready(q('[data-audio-import]:enabled'));
  await ready(q('.sound-library .vacant'));
  await fileDrag('.sound-library .vacant',[pulse]);
  await songsReady(1);
  const original=(await slots())[0];
  await fileDrag(tracks+' .caption',[other],tracks+'.target',true);
  assert.deepEqual(await slots(),[original]);
  await fileDrag(tracks+' .caption',[other],tracks+'.target');
  await songsReady(2);
  const initial=await slots();
  assert.equal(new Set(initial).size,2);assert.ok(initial.includes(original));
  const titles=await $(all(tracks+' .song-name b')+'.map(e=>e.title)');
  record(7,'drop into empty audio library, cancel over row, then add second WAV',{titles,cancelledCount:1,initial});

  async function reorder(row,handle,read){
    const before=await read(),reversed=[before[1],before[0],...before.slice(2)];
    const source=await point(row+' '+handle,1),dest=await point(row,0,.37,.18);
    const preview=async()=>{
      await ready(q('.audio-ghost')+'&&'+q(row+'.before'));
      assert.deepEqual(await read(),before);
    };
    await drag(source,dest,preview,'Escape');
    await ready('!'+q('.audio-ghost'));assert.deepEqual(await read(),before);
    await drag(source,dest,preview);
    await ready('!'+q('.audio-ghost'));assert.deepEqual(await read(),reversed);
    await click(row,'',0);
    await key('Ctrl+z');await wait(240);assert.deepEqual(await read(),before);
    return {before,cancelled:before,committed:reversed,undone:await read()};
  }
  record(8,'track drag preview, Escape, release and Ctrl+Z',await reorder(tracks,'.grip',slots));
  await fileDrag(favorites,[duplicate],favorites+'.copying',true);
  assert.equal(await text(favorites+' small'),'0');
  await fileDrag(favorites,[duplicate],favorites+'.copying');
  await ready(q(favorites+' small')+'.innerText.trim()==="1"');
  await songsReady(2);
  await click(favorites);await count(tracks,1);
  assert.deepEqual(await slots(),[original]);
  await key('Ctrl+z');await count(tracks,0);
  assert.equal(await text(favorites+' small'),'0');
  await click(library);await songsReady(2);
  assert.deepEqual(await slots(),initial);
  record(10,'cancel file drop, add exact copy to favorites, verify deduplication and undo',
    {favoriteSlot:original,afterUndo:await text(favorites+' small'),library:await slots()});

  const existing=await listNames();
  assert.deepEqual(existing,['默认歌单']);
  for(const name of ['QA-A','QA-B']){
    await click(shelf+' button[aria-label="新建歌单"]');
    await click('#global-prompt-input');
    await a.send('Input.insertText',{text:name});await key('Enter');
    await ready(q(lists+'[title="'+name+'"].active'));
    await ready('!'+q('#global-prompt-input'));
  }
  assert.deepEqual(await listNames(),[...existing,'QA-A','QA-B']);
  const playlistHistory=await reorder(lists,'.handle',listNames);
  await click(library);await songsReady(2);
  const dest=lists+'[title="QA-A"]';
  const cross=async cancel=>drag(await point(tracks+' .grip',initial.indexOf(original)),await point(dest),
    ()=>ready(q('.audio-ghost')+'&&'+q(dest+'.copying')),cancel);
  await cross('Escape');assert.equal(await text(dest+' small'),'0');
  await cross();assert.equal(await text(dest+' small'),'1');
  await click(dest);await count(tracks,1);assert.deepEqual(await slots(),[original]);
  record(11,'playlist drag, cancel, commit, undo and cross-list track copy',
    {...playlistHistory,copiedSlot:original,sourceCount:await text(library+' small')});

  await click(tracks+' .caption');
  await click('[data-audio-section=link]');
  const pairArea='.pairing .sources[data-pair-target]',dropTarget=pairArea+' label b';
  const midiSelect='[data-pair-midi]',confirm='[data-pair-confirm]';
  const value=selector=>$(q(selector)+'.value');
  const saved='.pairing [aria-label="解除关联"]';
  await ready(q(pairArea));await wait(350);
  const songId=original.slice(original.indexOf(':')+1);
  assert.equal(await value(pairArea+' select'),songId);
  const previous=await value(midiSelect);
  await fileDrag(dropTarget,[midi],pairArea+'.pair-over',true);
  assert.equal(await value(midiSelect),previous);
  await fileDrag(dropTarget,[duplicate],pairArea+'.pair-over');
  await ready(q('.toast-line')+'?.innerText.includes("请拖入一份 MIDI")');
  assert.equal(await value(midiSelect),previous);
  const refused=await text('.toast-line');
  await fileDrag(dropTarget,[midi],pairArea+'.pair-over');
  await ready(q(midiSelect)+'.value!=='+JSON.stringify(previous)+'&&'+q(confirm+':enabled'));
  await ready(all('.pairing .line button')+'.some(e=>e.innerText.trim()==="起音对齐建议"&&!e.disabled)');
  await count(saved,0);
  const chosen=await value(midiSelect);
  assert.ok(chosen);
  record(9,'cancel MIDI drag, reject WAV, preview a single MIDI without saving',
    {songId,previous,refused,chosen,label:await $(q(midiSelect)+'.selectedOptions[0].textContent')});

  const graph='.pairing .joint-graph',canvas=graph+' canvas[role=slider]';
  const range=graph+' input[type=range]',inputs='.pairing .line input[type=number]:not([data-pair-offset])';
  const controls='.pairing .line button',pin='.pairing [aria-label="删除锚点"]';
  const now=()=>$('Number('+q(canvas)+'.getAttribute("aria-valuenow"))');
  const scroll=()=>$(q(range)+'.valueAsNumber');
  const fields=()=>$(all(inputs)+'.map(e=>e.valueAsNumber)');
  const duration=await $('Number('+q(canvas)+'.getAttribute("aria-valuemax"))');
  near(duration,12);
  const playing=all(controls)+'.some(e=>e.innerText.trim()==="暂停")';
  await click(controls,'试听');await ready(playing);
  await click(controls,'暂停');await ready('!'+playing);await wait(280);
  const startTime=await now();await wait(220);near(await now(),startTime,.01);
  const box=await rect(canvas);
  const ruler=10/box.height;
  async function scrub(fraction,cancel=''){
    await drag(await point(canvas,0,.14,ruler),await point(canvas,0,fraction,ruler),async()=>{
      await ready(q(graph+' .head.scrub'));
      near(await now(),duration*fraction);
    },cancel);
    await ready('!'+q(graph+' .head.scrub'));
    assert.equal(await $(playing),false);
  }
  await scrub(.7,'Escape');near(await now(),startTime,.01);
  await scrub(.42,'Tab');near(await now(),startTime,.01);
  await scrub(.61);
  const seek=await now();near(seek,duration*.61);
  await key('ArrowRight');near(await now(),seek+.01,.003);
  const at=await now(),center=await point(canvas);
  await a.send('Input.dispatchMouseEvent',{type:'mouseWheel',...center,deltaX:0,deltaY:-120,modifiers:2});
  await ready(q(graph+' .fit')+'.innerText.trim()==="2×"');
  const zoomAt=await scroll();near(zoomAt,duration/4);
  const pan=async cancel=>drag(await point(canvas,0,.6,.32),await point(canvas,0,.38,.32),async()=>{
    assert.ok(await scroll()>zoomAt+.5);
  },cancel,true);
  await pan('Escape');near(await scroll(),zoomAt);
  await pan();const panAt=await scroll();assert.ok(panAt>zoomAt+.5);
  await key('0');await ready(q(range)+'.disabled');near(await scroll(),0);near(await now(),at,.01);

  async function pick(index,fraction,cancel=''){
    const before=await fields(),y=index ? .75 : .33;
    await drag(await point(canvas,0,.15,y),await point(canvas,0,fraction,y),async()=>{
      const preview=await text(graph+' .readout');
      if(index)assert.match(preview,/^MIDI /);
      near(parseFloat(preview.replace(/^MIDI /,'')),duration*fraction);
      assert.deepEqual(await fields(),before);
    },cancel);
    const after=await fields();
    if(cancel)assert.deepEqual(after,before);
    else {near(after[index],duration*fraction);assert.equal(after[1-index],before[1-index]);}
    near(await now(),at,.01);
  }
  await pick(0,.4,'Escape');await pick(0,.34);await pick(1,.31);
  const committed=await fields();
  await click(controls,'添加锚点');await count(pin,1);
  const pairLabel=await text('.pairing .pairs .saved button:first-child');
  for(const point of committed)assert.ok(pairLabel.includes(point.toFixed(3)),pairLabel);
  await count(saved,0);
  await click(confirm);await count(saved,1);
  await click('[data-audio-section=library]');await ready(q('.sound-library'));
  await click('[data-audio-section=link]');await count(saved,1);await count(pin,1);
  assert.equal(await value(midiSelect),chosen);
  assert.ok(await $(all('.pairing .pairs .saved button')+'.some(e=>e.innerText.trim()==='+JSON.stringify(pairLabel)+')'));
  record(12,'paused scrub, Escape and focus cancellation, keyboard seek, wheel zoom, pan and anchor persistence',
    {duration,startTime,seek,keyboard:at,zoomAt,panAt,committed,pairLabel,saved:true});
  assert.deepEqual(results.map(r=>r.p0).sort((x,y)=>x-y),[7,8,9,10,11,12]);
},{w:1440,h:900});
