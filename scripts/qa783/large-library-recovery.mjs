// node scripts/qa783/large-library-recovery.mjs <generated audio-fixtures directory>
// This uses only generated test pulses. A missing disk is simulated by moving
// the isolated fixture directory. Never unmount a device or touch the source.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {desktop,monitor,ui} from './large-library.mjs';

const duration=3600, longTitle='一小时范围读取';
const clock='Number(document.querySelector(".audio-now .scrub input")?.value)';
const playing='.sound-library .track.playing .start[aria-label="暂停"]';
const unavailable='.sound-library .track button[title="重新定位"]';
const isFav='.sound-library .track button[title="收藏"][aria-pressed="true"]';
export function hourlySignal(file) {
  fs.writeFileSync(file,'',{flag:'wx'});
  const sparse=process.platform!=='win32'||spawnSync('fsutil.exe',['sparse','setflag',file],{windowsHide:true}).status===0;
  const channels=sparse?2:1, hz=sparse?48000:16000, bps=channels*2*hz, n=duration*bps;
  const head=Buffer.alloc(44);
  head.write('RIFF');head.writeUInt32LE(n+36,4);head.write('WAVEfmt ',8);
  head.writeUInt32LE(16,16);head.writeUInt16LE(1,20);head.writeUInt16LE(channels,22);
  head.writeUInt32LE(hz,24);head.writeUInt32LE(bps,28);
  head.writeUInt16LE(channels*2,32);head.writeUInt16LE(16,34);
  head.write('data',36);head.writeUInt32LE(n,40);
  const fd=fs.openSync(file,'r+');
  try {
    fs.writeSync(fd,head);
    fs.ftruncateSync(fd,n+44);
    const click=Buffer.alloc(2*channels);
    for(let i=0;i<duration;i+=30) {
      click.writeInt16LE(400+i);
      fs.writeSync(fd,click,0,click.length,44+i*bps);
    }
  } finally {fs.closeSync(fd);}
  return {sparse,channels,hz,logicalBytes:fs.statSync(file).size,seconds:duration};
}

const sum=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function prepare(root,original,report) {
  assert.deepEqual(fs.readdirSync(root),[]);
  assert.equal(fs.realpathSync(root),path.resolve(root));
  const meta=JSON.parse(fs.readFileSync(path.join(original,'manifest.json'),'utf8'));
  assert.equal(meta.generation,'Local test chirps, no recorded music');
  const safe=part=>{
    const file=path.resolve(root,part);
    assert.ok(file.startsWith(path.resolve(root)+path.sep));
    return file;
  };
  function stage(item,part) {
    const input=path.resolve(original,item.file),target=safe(part);
    assert.ok(input.startsWith(path.resolve(original)+path.sep) && fs.realpathSync(input)===input);
    assert.equal(sum(input),item.sha256);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.copyFileSync(input,target,fs.constants.COPYFILE_EXCL);
    return target;
  }
  const pair=meta.media.find(f=>f.file==='pair/pulse.wav');
  const disk=meta.media.find(f=>f.file==='paths/乙/重复名.wav');
  const rename=meta.media.find(f=>f.file.startsWith('paths/')&&f.file.length>160);
  assert.equal(new Set([pair.sha256,disk.sha256,rename.sha256]).size,3);
  const main=stage(pair,'同源.wav'), alias=stage(pair,'备用/同源.wav');
  const take=stage(disk,'外置盘/暂离.wav');
  const deep=stage(rename,path.join(path.dirname(rename.file),'测试原名.wav'));
  const replacement=safe('重新定位.wav');
  report.long=hourlySignal(safe(longTitle+'.wav'));
  report.pathChars=deep.length;
  assert.ok(deep.length>260);
  function move(file,to) {
    assert.equal(fs.realpathSync(file),safe(path.relative(root,file)));
    assert.equal(to,safe(path.relative(root,to)));
    assert.equal(fs.realpathSync(path.dirname(to)),path.dirname(to));
    assert.ok(!fs.existsSync(to));
    fs.renameSync(file,to);
  }
  return {
    unplug:()=>move(path.dirname(take),safe('离线')),
    reconnect:()=>move(safe('离线'),path.dirname(take)),
    hideMain:()=>move(main,safe('同源.hidden')),
    misplace:()=>{move(deep,safe('改名后.hidden'));stage(pair,'重新定位.wav');return replacement;},
    correct:()=>{move(replacement,safe('错误选择.hidden'));move(safe('改名后.hidden'),replacement);return replacement;},
    verify:()=>[sum(alias)===pair.sha256,sum(replacement)===rename.sha256,sum(take)===disk.sha256,
      sum(safe('同源.hidden'))===pair.sha256,sum(safe('错误选择.hidden'))===pair.sha256].every(Boolean),
  };
}
async function drag(a,slider,position) {
  const prev=Number(await a.eval(clock))/duration;
  const left=slider.x-slider.width/2+7;
  const event=(type,t,buttons)=>a.send('Input.dispatchMouseEvent',{
    type,x:left+(slider.width-14)*t,y:slider.y,buttons,button:'left',clickCount:1});
  await event('mousePressed',prev,1);
  for(let j=1;j<=5;j++){
    await event('mouseMoved',prev+(position-prev)*j/5,1);
    await sleep(12);
  }
  await event('mouseReleased',position,0);
}
export async function recover(a,report,{save,select,capture,directory,source}) {
  const files=prepare(directory,source,report);
  const {dom,wait,first,hit,press,click,count,tab,library,search}=ui(a);
  const sample=await monitor(a,report);
  const state=async label=>{console.log('stage',label);report.completed.push(label);save(report);};
  const find=async title=>{
    await search(title);
    await wait(count+'===1 && '+first('.track .song-name b')+'?.innerText==='+JSON.stringify(title));
  };
  const play=async title=>{
    await find(title);
    const p=await hit('.track .start');
    const start=performance.now();
    await press(p);
    await wait(first(playing)+' && '+first('.pb-title b')+'?.innerText==='+JSON.stringify(title),18000);
    return Math.round(performance.now()-start);
  };
  await library();
  assert.equal(await dom(count),0);
  await sample('before');
  select(directory);
  await click('[data-audio-folder]');
  await wait(count+'===4 && !'+first('.sound-library .notice[role=status]'),60000);
  report.distinct=await dom(count);
  await capture('four');
  await state('5 files including 1 exact duplicate => 4 titles');
  await sample('indexed');
  report.playMs=await play(longTitle);
  await tab('正在播放');
  await wait(clock+'>0.2');
  const slider=await hit('.audio-now .scrub input');
  report.sliderWidth=slider.width;
  report.duration=await dom('Number('+first('.audio-now .scrub input')+'.max)');
  report.decoder=await dom(first('[data-audio-decoder]')+'.innerText');
  assert.equal(report.duration,duration);
  report.seeks=[];
  await sample('first play');
  for(const position of [.81,.12,.966,.44]) {
    const start=performance.now();
    await drag(a,slider,position);
    const released=performance.now();
    // Validate the intended region within one thumb's width. Pointer drags
    // preserve the press offset inside the thumb and use integer CSS pixels.
    const tolerance=Math.max(3,duration*16/slider.width);
    await wait('Math.abs('+clock+'-'+position*duration+')<'+tolerance);
    const value=await dom(clock), changed=performance.now();
    await wait(clock+'>'+(value+.08)+' && '+clock+'<'+(value+3),8000);
    const resumed=performance.now();
    await sleep(450);
    const now=await dom(clock);
    report.seeks.push({position,dragMs:Math.round(released-start),visibleMs:Math.round(changed-released),
      tickMs:Math.round(resumed-released),value,now});
    save(report);
    assert.ok(now>value+.35);
  }
  await capture('long');
  await click('.audio-now .transport .primary','暂停');
  await click('.audio-now .scrub input');
  await a.key('End');
  await wait(clock+'>='+String(duration-.02));
  report.atEnd=await dom(clock);
  await a.key('ArrowLeft');
  await wait(clock+'<'+duration+' && '+clock+'>'+(duration-.1));
  await capture('last-second');
  await a.key('Home');
  await wait(clock+'===0');
  await click('.audio-now .transport .primary','播放');
  await wait(clock+'>.1');
  await sample('after-seek');
  await state('hourly range playback');
  await tab('曲目');
  await find('暂离');
  await click('.track button','收藏');
  await wait(first(isFav));
  files.unplug();
  await click('.track .start');
  await wait(first(unavailable));
  report.previousTrack=await dom(first('.pb-title b')+'.innerText');
  await capture('offline');
  await state('missing marker on unplug');
  files.reconnect();
  report.reconnectedMs=await play('暂离');
  assert.ok(await dom('!!'+first(isFav)));
  await state('reconnect preserves favorite');
  files.hideMain();
  report.aliasMs=await play('同源');
  await state('offline primary plays via indexed alias');
  await find('测试原名');
  await click('.track button','收藏');
  await wait(first(isFav));
  select(files.misplace());
  await click('.track .start');
  await wait(first(unavailable));
  await click(unavailable);
  await wait('document.body.innerText.includes("文件内容与原记录不同")');
  report.wrongRejected=await dom('!!'+first(unavailable));
  assert.ok(report.wrongRejected);
  await capture('wrong');
  await state('locate rejects different content');
  select(files.correct());
  await click(unavailable);
  await wait(first(isFav)+' && !'+first(unavailable));
  report.renamedMs=await play('测试原名');
  await capture('renamed');
  report.originalData=files.verify();
  assert.ok(report.originalData);
  await search('');
  await wait(count+'===4');
  await sleep(900);
  await sample('recovered');
  await state('manual locate restores renamed file, original index and favorite');
}
export async function restartRecovery(a,report,{capture,save}) {
  const {dom,wait,first,click,count,library,search}=ui(a);
  await library();
  await wait(count+'===4');
  await search('重新定位.wav');
  await wait(count+'===1 && '+first('.track .song-name b')+'?.innerText==="测试原名"');
  await click('.track .start');
  await wait(first(playing));
  report.restart={favorite:await dom('!!'+first(isFav)),name:await dom(first('.pb-title b')+'.innerText')};
  await capture('reopened');
  save(report);
  assert.ok(report.restart.favorite);
  assert.equal(report.restart.name,'测试原名');
}

if(process.argv[1] && fileURLToPath(import.meta.url)===path.resolve(process.argv[1])) {
  assert.ok(process.argv[2],'Pass the generated QA fixture folder');
  const source=path.resolve(process.argv[2]);
  await desktop({completed:[]},(app,report,ctx)=>recover(app,report,{...ctx,source}),restartRecovery);
}
