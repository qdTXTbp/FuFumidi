import assert from 'node:assert/strict';
import {run} from './ui.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

const warp=process.env.FU_WARP==='1';
const full=process.env.FU_FULL==='1', linked=process.env.FU_LINKED==='1';
const track=process.env.FU_VIDEO_MODE||'waterfall', speed=Number(process.env.FU_SPEED||1);
const start=Number(process.env.FU_FROM||0),duration=Number(process.env.FU_SECONDS||2);
const name=(linked?'link-':'audio-')+track;
await run(async({dir,$,a,wait,log,btn,click,shot,txt,key,choose})=>{
  const check=(expr,time=9000)=>a.waitFor(expr,{timeout:time,message:expr});
  const select=(...names)=>fs.writeFileSync(path.join(a.dataRoot,'files.json'),JSON.stringify(names.map(n=>path.join(dir,'audio-fixtures/pair/',n))));
  const input=async(q,n)=>{
    await click(q);await key('Control+a');await a.send('Input.insertText',{text:String(n)});await key('Tab');await wait(220);
    assert.equal(await $('document.querySelector('+JSON.stringify(q)+').valueAsNumber'),n);
  };
  const row=()=> $('document.querySelector("[data-audio-source]")?.innerText');
  await click('.rail-item','音乐');await wait(780);await btn('音频曲库');await wait(400);select('pulse.wav');await click('[data-audio-import]');
  await wait(1400);await click('[data-audio-slot]');await wait(390);
  if(linked){
    await btn('MIDI 联动');await wait(700);select(warp?'drift.mid':'pulse.mid');await click('[data-pair-open]');await wait(1450);
    if(warp){
      // Three distinct slopes with two actual tempo and signature changes.
      for(const [audio,midi] of [[.2,0],[4.2,4],[8.2,8.2],[10.64,10.579]]){
        await input('.pairing input[step=".001"]:nth-of-type(1)',audio);
        const q='.pairing .line label:nth-of-type(2) input[step=".001"]';
        await input(q,midi);await btn('添加锚点');
      }
      const count=await $('document.querySelectorAll(\'.pairing button[aria-label="删除锚点"]\').length');
      log('anchors',count);assert.equal(count,4);
    }else{
      await btn('起音对齐建议');await wait(380);await btn('应用建议');
    }
    await click('[data-pair-confirm]');await wait(480);
    await click('[data-pair-video]');
  }else{
    await btn('可视化');await wait(650);await click('button[aria-label="导出视频"]');
  }
  await check('!!document.querySelector(".ve-timeline button")');
  await wait(550);log('source',await row());assert.ok((await row()).includes('pulse'));
  const pick=linked?'#ve-visual':'#ve-spectrum';
  assert.equal(await $('document.querySelectorAll(".conv-duo .conv-col").length'),1);
  const modes=await $('Array.from(document.querySelector('+JSON.stringify(pick)+').options,o=>o.value)');
  assert.ok(modes.includes(track),modes.join(','));
  await choose(pick,modes.indexOf(track));
  if(speed!==1)await choose('#ve-local-rate',[.5,.75,1,1.25,1.5,2].indexOf(speed));
  if(full){await choose('#ve-resolution',1);await choose('#ve-fps',2);}
  if(start)await input('#ve-score-from',start);
  if(duration<12){await choose('#ve-duration',1);await input('#ve-seconds',duration);}
  await check('!!document.querySelector(".ve-timeline button:enabled")');
  await wait(500);
  log('form',await $('document.querySelector(".ve-card").innerText.slice(-440)'));
  log('layout',await $('Array.from(document.querySelectorAll(".ve-card,.av-source,.ve-form-grid,.conv-duo")).map(e=>[e.className,e.scrollWidth-e.clientWidth])'));
  await shot(name+'-start');
  await click('.ve-timeline button');
  await check('Number(document.querySelector(".ve-timeline input")?.value)>'+String(start+.08),20000);
  log('playing',await $('document.querySelector(".ve-timeline")?.innerText'));
  await click('.ve-timeline button');await wait(400);
  if(process.env.FU_CANCEL==='1'){
    await click('[data-export-mp4]');await click('.ve-card button','取消导出');
    await check('!!document.querySelector("[data-export-mp4]:enabled")',18000);
    await wait(420);assert.ok(!fs.existsSync(path.join(a.dataRoot,'saved.txt')));
    log('cancelled before mux, retrying');
  }
  await click('[data-export-mp4]');
  const saved=path.join(a.dataRoot,'saved.txt');
  let result='',detail='';
  for(let i=0;i<550;i++){
    await wait(250);
    if(fs.existsSync(saved)) result=fs.readFileSync(saved,'utf8').trim().split(/\r?\n/).at(-1);
    if(await $('!!document.querySelector("[data-export-mp4]:enabled")')){
      detail=await txt();break;
    }
  }
  if(!result||!fs.existsSync(result))throw Error('missing MP4 '+detail.slice(-320));
  const file=path.join(a.evidence,name+'.mp4');
  fs.copyFileSync(result,file,fs.constants.COPYFILE_EXCL);
  const info=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_name,codec_type,width,height,avg_frame_rate,nb_frames,start_time,duration','-of','json',file],{windowsHide:true,encoding:'utf8'}));
  log('mp4',file,JSON.stringify(info));
  const [video]=info.streams.filter(s=>s.codec_type==='video');
  const [audio]=info.streams.filter(s=>s.codec_type==='audio');
  assert.equal(info.streams.length,2);assert.equal(video.codec_name,'h264');assert.equal(audio.codec_name,'aac');
  const fps=full?60:24;
  assert.equal(video.width,full?1920:1280);assert.equal(video.height,full?1080:720);
  const secs=Math.min(duration,(12-start)/speed);
  assert.equal(Number(video.nb_frames),Math.ceil(secs*fps-1e-8));
  assert.ok(Math.abs(Number(audio.duration)-secs)<1/fps);
  assert.equal(a.exceptions.length,0);
},{w:process.env.FU_NARROW?1030:1440,h:process.env.FU_NARROW?710:900});
