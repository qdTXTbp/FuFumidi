// Real file drags in the disposable UI profile. No renderer operation APIs,
// screenshots, model runs or file pickers. Only use the generated fixtures.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {run} from './ui.mjs';

process.env.FU_NO_CAPTURE='1';

await run(async({a,$,dir,wait,click,rect,log,key})=>{
  const voice=path.join(dir,'audio-fixtures','pair','pulse.wav');
  const mix=path.join(dir,'mix.wav'),midi=path.join(dir,'arcade.mid');
  fs.copyFileSync(voice,mix,fs.constants.COPYFILE_EXCL);
  const originals=[voice,mix,midi].map(file=>[file,fs.readFileSync(file)]);
  const evidence=[];
  function record(action,observed){
    assert.deepEqual(a.exceptions,[],action);
    assert.deepEqual(a.consoleErrors,[],action);
    evidence.push({action,observed});
    fs.writeFileSync(path.join(a.evidence,'controls-remaining.json'),JSON.stringify(evidence,null,2));
    log('PASS',action,observed);
  }
  const query=q=>'document.querySelector('+JSON.stringify(q)+')';
  const ready=expr=>a.waitFor(expr,{timeout:18000,message:expr});
  const tab=async id=>{
    const q='.gp-tab[data-view='+id+']';
    await click(q);await ready(query(q+'[aria-pressed=true]'));await wait(650);
  };
  const rows=q=>'[...document.querySelectorAll('+JSON.stringify(q)+')].map(e=>e.title)';
  async function names(q,files){
    await ready(rows(q)+'.length==='+files.length);
    const list=(await $(rows(q))).map(title=>path.basename(title)).sort();
    assert.deepEqual(list,files.map(file=>path.basename(file)).sort(),q);
    return list;
  }
  async function drag(q,indicator,files,action='drop'){
    await ready('!document.querySelector(".tr-inputs [class*=trSwap-]")');
    const box=await rect(q);
    const x=box.left+box.width/2,y=box.top+box.height/2;
    const hit='document.elementFromPoint('+x+','+y+')';
    assert.ok(await $(hit+'?.closest('+JSON.stringify(q)+')!=null'),q+' must be reachable, got '+await $(hit+'?.outerHTML?.slice(0,120)'));
    assert.equal(await $('!!'+query(indicator)),false,q+' starts without a pending drag');
    const send=type=>a.send('Input.dispatchDragEvent',{type,x,y,data:{items:[],files,dragOperationsMask:1}});
    await send('dragEnter');
    let release=false;
    try{
      await send('dragOver');await wait(160);
      if(action==='reject')assert.equal(await $('!!'+query(indicator)),false,q+' refuses multiple files');
      else await ready(query(indicator));
      release=action==='drop';
    }finally{
      await send(release?'drop':'dragCancel');
    }
    await ready('!'+query(indicator));await wait(250);
  }

  const queueOnly=process.env.FU_RECHECK==='batch-order';
  if(!queueOnly){
    await click('.rail-item','工作台');await wait(800);await tab('cover');
    const source='[data-guide=cover-pick-audio]',lead='[data-guide=cover-pick-lead]',backing='[data-cover-pick-backing]';
    const coverFiles='#cover-assets [data-relink]';
    async function assets(){
      await ready(query('.cv-wrap[aria-busy=false]'));
      if(!await $(query(source)+'?.getClientRects().length'))await click('[data-guide=cover-assets-toggle]');
      await rect(source+':enabled');
    }
    async function coverDrop(q,file){
      await assets();
      await drag(q,q+'.drop-ready',[file],'cancel');
      await drag(q,q+'.drop-ready',[voice,mix],'reject');
    }
    await coverDrop(source,mix);
    assert.equal(await $('!!'+query(coverFiles)),false);
    await drag(source,source+'.drop-ready',[mix]);
    await ready(query('[data-relink=audio]')+'?.title.endsWith("mix.wav")');
    await assets();await ready(query('[data-cover-step="0"][aria-current=step]'));
    record('cover whole-song drop, cancel and multiple-file refusal',await names(coverFiles,[mix]));
    await coverDrop(lead,voice);await names(coverFiles,[mix]);
    await drag(lead,lead+'.drop-ready',[voice]);
    await ready(query('[data-relink=audio]')+'?.title.endsWith("pulse.wav")');
    await assets();await ready(query('[data-cover-step="1"][aria-current=step]'));
    record('cover dry vocal replaces only on drop',await names(coverFiles,[voice]));
    await coverDrop(backing,mix);await names(coverFiles,[voice]);
    await drag(backing,backing+'.drop-ready',[voice]);
    await assets();await names(coverFiles,[voice]);
    await drag(backing,backing+'.drop-ready',[mix]);
    await ready(query('[data-relink=preInst]')+'?.title.endsWith("mix.wav")');
    await ready(query('[data-relink=preVocals]')+'?.title.endsWith("pulse.wav")');
    record('cover backing rejects the voice as its own backing and commits a separate file',await names(coverFiles,[voice,voice,mix]));
  }

  await click('.rail-item','创作');await wait(900);await tab('transcribe');
  const trans='.tr-inputs .tr-drop',accept='.tr-inputs.tr-accept',queue='.tr-batch-item .tb-name';
  await click('[data-guide=mode-universal]');await wait(640);
  await drag(trans,accept,[voice,mix],'cancel');await names(queue,[]);
  await drag(trans,accept,[voice,mix]);await names(queue,[voice,mix]);
  await drag(trans,accept,[voice]);
  record('transcription batch drop, cancel and duplicate handling',await names(queue,[voice,mix]));
  const ordered=async()=> (await $(rows(queue))).map(name=>path.basename(name));
  const sorted=await ordered();
  await click('.tr-batch-item [data-order-grip]:enabled','',0);
  await click('.tr-batch-item [data-order-step="1"]:enabled');
  await wait(400);
  const moved=await ordered();
  assert.deepEqual(moved,[...sorted].reverse());
  await click('[data-guide=mode-separate]');await wait(760);
  await ready('!document.querySelector(".tr-inputs [class*=trSwap-]") && document.querySelector(".tr-inputs .tr-drop[aria-disabled]")');
  const sepLabel=query(trans+' .td-txt b')+'.innerText';
  const before=await $(sepLabel);
  await drag(trans,accept,[voice,mix],'reject');
  await drag(trans,accept,[voice],'cancel');
  assert.equal(await $(sepLabel),before);
  await drag(trans,accept,[voice]);await ready(sepLabel+'==="pulse.wav"');
  await drag(trans,accept,[mix],'cancel');
  assert.equal(await $(sepLabel),'pulse.wav');
  await click('[data-guide=mode-universal]');await wait(760);
  record('single-file separation preserves the batch and ignores canceled replacement',await names(queue,[voice,mix]));

  assert.deepEqual(await ordered(),moved,'The queue changed order when switching engines');
  await click('.tr-batch-item [data-order-grip]:enabled','',1);
  await key('ArrowUp');await wait(400);
  assert.deepEqual(await ordered(),sorted);
  await key('Escape');
  record('queue button move, engine round trip and keyboard restoration',{sorted,moved});
  if(queueOnly){
    for(const [file,bytes] of originals)assert.ok(fs.readFileSync(file).equals(bytes),path.basename(file));
    return;
  }
  await tab('format');
  const overlay='[data-format-view] .fc-overlay',entries='[data-fc-row] .fc-entry';
  await drag('[data-fc-drop]',overlay,[mix],'cancel');await names(entries,[]);
  await drag('[data-fc-drop]',overlay,[mix]);await names(entries,[mix]);
  await rect('[data-fc-choose]:enabled');
  await drag('[data-fc-choose]',overlay,[mix]);await ready(query('[data-format-view] .fc-bad[role=status]'));
  record('format queue cancels, accepts one file and explains a duplicate',await names(entries,[mix]));

  await tab('score');
  const score='.sc-card.sc-drop-on',files='.sc-files li span',preview='.sc-preview canvas';
  await drag('.sc-dropzone',score,[midi],'cancel');
  assert.equal(await $('!!'+query(files)),false);
  await drag('.sc-dropzone',score,[midi]);
  await ready(query(files)+'?.innerText==="arcade.mid" && '+query(preview)+' && '+query('.sc-main:enabled'));
  await drag('.sc-main',score,[voice]);await ready(query('.sc-err[role=alert]'));
  assert.equal(await $(query(files)+'.innerText'),'arcade.mid');
  assert.ok(await $('!!'+query(preview)));
  record('score MIDI drop and cancellation, invalid WAV preserves existing preview',await $(query(files)+'.innerText'));
  for(const [file,bytes] of originals)assert.ok(fs.readFileSync(file).equals(bytes),path.basename(file));
  record('input fixtures remain byte-identical',originals.map(([file])=>path.basename(file)));
},{w:1440,h:900});
