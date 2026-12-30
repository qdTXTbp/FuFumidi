import {run} from './ui.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// A series of isolated A4 calibration pulses. No production library and no remote assets.
function calibration(){
  const rate=44100,size=rate*6,buf=Buffer.alloc(44+size*2);
  buf.write('RIFF');buf.writeUInt32LE(buf.length-8,4);buf.write('WAVEfmt ',8);buf.writeUInt32LE(16,16);
  buf.writeUInt16LE(1,20);buf.writeUInt16LE(1,22);buf.writeUInt32LE(rate,24);buf.writeUInt32LE(rate*2,28);
  buf.writeUInt16LE(2,32);buf.writeUInt16LE(16,34);buf.write('data',36);buf.writeUInt32LE(size*2,40);
  for(let i=0;i<size;i++){
    const t=i/rate%1-.15,phase=t*440*2*Math.PI;
    const gain=t<=0||t>.64?0:Math.min(1,t*200,(.64-t)*28)*Math.exp(-2*t);
    buf.writeInt16LE(Math.round(gain*16500*(Math.sin(phase)+.26*Math.sin(2*phase)+.09*Math.sin(3*phase))),44+2*i);
  }
  return buf;
}
await run(async({dir,a,$,wait,click,btn,rect,shot,log})=>{
  if(process.env.FU_BASIC_MODEL){
    const model=fs.realpathSync(process.env.FU_BASIC_MODEL);
    assert.equal(path.basename(model),'basic_pitch_quant.onnx');
    assert.ok(fs.statSync(model).size<20*1024*1024);
    fs.mkdirSync(path.join(a.dataRoot,'models'),{recursive:true});
    fs.copyFileSync(model,path.join(a.dataRoot,'models','basic_pitch_quant.onnx'),fs.constants.COPYFILE_EXCL);
  }
  const file=path.join(dir,'校音信号.wav'),wave=calibration();
  fs.writeFileSync(file,wave,{flag:'wx'});
  fs.writeFileSync(path.join(a.dataRoot,'files.json'),JSON.stringify([file]));
  await click('.rail-item','创作');await wait(1050);
  await click('[data-guide=mode-universal]');await wait(600);
  await click('[data-guide=basic-device] button','仅 CPU');
  await click('[data-guide=audio-drop]');await wait(1550);
  const go='[data-guide=start-transcribe]';
  await a.waitFor(`document.querySelector('${go}')?.disabled===false`,{timeout:10000,message:'Missing start control'});
  await click(go);
  await btn('开始');
  const out='[data-review-result]';
  try{
    await a.waitFor(`!!document.querySelector('${out}')||[...document.querySelectorAll('.tr-batch-item button')].some(b=>b.innerText.trim()==='重试')`,{timeout:105000,message:'Transcription timed out'});
  }finally{
    log('Status',await $('document.querySelector(".tr-batch-item")?.innerText.slice(0,500)'));
  }
  await rect(out);
  await wait(2300);
  await shot('result');
  assert.equal(await $(`document.querySelector('${out}').innerText.trim()`),'校对与编排');
  await click(out);
  await rect('[data-creation-roll]');await rect('[data-roll-wave]');await wait(620);
  assert.equal(await $('document.querySelector(".group-tabs .gp-tab.on")'),null);
  const actual=await $('document.querySelector(".cd-tools small").innerText');
  assert.equal(parseInt(actual,10),6);
  const ears=await $('Array.from(document.querySelectorAll("[data-listen-mode] option"),e=>e.value)');
  assert.ok(ears.includes('both')&&ears.includes('midi'));
  await shot('review');
  await click('[data-creation-open]');await rect(out);
  assert.ok(await $('document.querySelector(".gp-tab.on")?.dataset.view==="transcribe"'));
  await click('[data-creation-open]');await rect('[data-roll-wave]');
  assert.ok(fs.readFileSync(file).equals(wave));
  assert.deepEqual(a.consoleErrors,[]);
  log('PASS transcribed locally',actual,ears,'source unchanged');
},{w:1430,h:865});
