// Run against a built development renderer, using the synthetic directory from
// node scripts/qa783/audio-fixtures.mjs OUT
// node scripts/qa783/audio-player-ui.mjs OUT
// The dialog fixture grants only this isolated run's input folder. All playback
// assertions come from visible rows, buttons, decoder indicator and progress,
// never stores, IPC calls or audio-engine internals.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ARTIFACTS, launchApp, sleep } from '../e2e/lib.mjs';
import { fileURLToPath } from 'node:url';

const labels=['matrix','tags','paths','bad'];
const broken=['empty.flac','no-stream.m4a','truncated.wav'];
export function samples(directory) {
  const meta=JSON.parse(fs.readFileSync(path.join(directory,'manifest.json'),'utf8'));
  assert.equal(meta.generation,'Local test chirps, no recorded music');
  return meta.media.filter(x=>labels.includes(x.file.split('/')[0]));
}
export function stage(directory,target) {
  const files=samples(directory).map(x=>x.file).concat('tags/高解析.lrc',broken.map(n=>'bad/'+n));
  for(const file of files) {
    assert.ok(!file.includes('\\') && !file.includes(':') && !file.split('/').some(s=>!s||s==='.'||s==='..'));
    const source=path.join(directory,file),dest=path.join(target,file);
    assert.ok(fs.lstatSync(source).isFile() && fs.realpathSync(source)===path.resolve(source));
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.copyFileSync(source,dest,fs.constants.COPYFILE_EXCL);
  }
}
function controls(a) {
  const dom=expr=>a.eval(expr);
  const wait=(expr,ms=5000)=>a.waitFor(expr,{timeout:ms,interval:50,message:expr.slice(0,80)});
  const first=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  async function point(selector,label='',index=0) {
    const element='[...document.querySelectorAll('+JSON.stringify(selector)+')].filter(e=>e.offsetWidth && e.offsetHeight && !e.disabled && ('+
      (!label?'true':'[e.innerText.trim(),e.title,e.getAttribute("aria-label")].includes('+JSON.stringify(label)+')')+'))['+index+']';
    await wait(element);
    const hit='(()=>{const e='+element+';if(!e)return null;const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return e.contains(document.elementFromPoint(x,y))?{x,y}:null;})()';
    if (!await dom(hit)) {
      await dom(element+'.scrollIntoView({block:"nearest",behavior:"instant"})');
      await wait(hit);
    }
    return dom(hit);
  }
  async function press(xy,delay=90) {
    await a.send('Input.dispatchMouseEvent',{type:'mouseMoved',...xy});
    await a.send('Input.dispatchMouseEvent',{type:'mousePressed',...xy,button:'left',buttons:1,clickCount:1});
    await a.send('Input.dispatchMouseEvent',{type:'mouseReleased',...xy,button:'left',buttons:0,clickCount:1});
    if(delay)await sleep(delay);
  }
  async function click(...args) {await press(await point(...args));}
  async function search(value) {
    await click('.local-shelf input[type=search]');
    await a.key('Ctrl+A');
    if(value)await a.type(value);else await a.key('Backspace');
    await sleep(95);
  }
  const count=()=>dom('Number(document.querySelector(".s-head .heading small")?.innerText)');
  const tab=label=>click('.music-switch .gp-tab',label);
  async function library() {
    await click('.rail-item','音乐');
    await click('.sources button','音频曲库');
    await tab('曲目');
    await wait(first('.sound-library [data-audio-folder]:not(:disabled)'));
  }
  return {dom,wait,first,point,press,click,search,count,tab,library};
}
const clock='Number(document.querySelector(".audio-now .scrub input")?.value)';
const playing='.track.playing .start[aria-label="暂停"]';
const title='.pb-title b';
export async function inspectAudio(a,fixtures,{save,shot=async()=>{}}) {
  const {dom,wait,first,point,press,click,search,count,tab,library}=controls(a);
  const report={expected:fixtures.length,observed:[],rejected:[],failures:[]};
  await library();
  await click('[data-audio-folder]');
  await wait('document.querySelector(".sound-library .notice summary") && !document.querySelector(".sound-library .notice[role=status]")',90000);
  report.count=await count();
  await click('.sound-library .notice summary');
  report.rejected=await dom('[...document.querySelectorAll(".sound-library details>div")].map(e=>e.innerText)');
  await shot('failures');
  if(report.count!==report.expected)report.failures.push('import count');
  if(!broken.every(name=>report.rejected.some(line=>line.includes(name))))report.failures.push('corrupt fixture diagnosis');
  await click('.sound-library .notice summary');
  await search('重复名');
  report.sameName=await count();
  if(report.sameName!==3)report.failures.push('different files with identical titles');
  await shot('same-name');
  save(report);

  const indexed=fixtures.map(f=>({file:f.file,codec:f.codec,hz:f.sampleRateHz,bits:f.bitsPerSample,seconds:f.decoderDurationMs/1000}));
  const repeats=new Set();
  for(const file of indexed) {
    const name=path.parse(file.file).name;
    if(repeats.has(name))continue;
    repeats.add(name);
    const options=fixtures.find(x=>x.file===file.file);
    let query=options.tags?.title||name;
    await search(query);
    if(!await count() && query!==name) {query=name;await search(name);}
    const found=await count();
    if(!found) {report.failures.push('missing '+file.file);continue;}
    const group=await dom('[...document.querySelectorAll(".track")].map(e=>({title:e.querySelector(".song-name b").innerText,codec:e.querySelector(".codec").innerText,length:e.querySelector(".clock").innerText}))');
    // Searching "opus" or "pcm" also returns other files by codec. Never
    // pause the just-started track by mistaking it for the target title.
    const matches=group.map((visible,idx)=>({idx,visible})).filter(({visible})=>visible.title===query);
    if(!matches.length)report.failures.push('missing visible label '+file.file);
    for(const {idx,visible} of matches) {
      // Same-name entries are distinguished by the order actually displayed,
      // not an assumption about the filesystem's order during a scan.
      const item={sample:matches.length===1?file:{name,row:idx+1},visible};
      try {
        const button=await point('.track .start','',idx);
        const when=performance.now();
        await press(button,20);
        await wait('document.querySelectorAll(".track")['+idx+']?.matches(".playing") && '+first(playing)+' && '+first(title)+'?.innerText==='+JSON.stringify(visible.title),7000);
        item.toPlayingMs=Math.round(performance.now()-when);
        await tab('正在播放');
        await wait(first('[data-audio-decoder]')+' && '+clock+'>=0');
        item.path=await dom(first('[data-audio-decoder]')+'.innerText');
        item.stream=await dom(first('.audio-now .stream')+'.innerText');
        item.first=await dom(clock);
        await sleep(1170);
        item.second=await dom(clock);
        item.now=await dom(first('.audio-now h2')+'.innerText');
        item.pass=item.now===visible.title && ['原生播放','本地解码'].includes(item.path) && item.second-item.first>=1;
        if(['one-bit','theater','lossless','错后缀','高解析'].includes(name))await shot(name);
      } catch (error) {
        item.error=error.message.split(' — ')[0].slice(0,150);
        item.pass=false;
      } finally {
        report.observed.push(item);
        if(!item.pass)report.failures.push('playback '+name+' #'+idx);
        console.log(JSON.stringify(item));
        save(report);
        await tab('曲目');
      }
    }
  }
  await search('');
  const picks=await dom('[...document.querySelectorAll(".track")].slice(0,8).map(e=>e.querySelector(".song-name b").innerText)');
  const targets=picks.map((name,i)=>({name,i})).filter(({name},i)=>picks.indexOf(name)===i).slice(0,4);
  assert.ok(targets.length>=3);
  const positions=[];
  for(const {i} of targets) positions.push(await point('.track .start','',i));
  for(const position of positions)await press(position,65);
  const expected=targets.at(-1).name;
  await wait(first(title)+'?.innerText==='+JSON.stringify(expected)+' && '+first(playing),8000);
  await sleep(1150);
  report.rapid={requested:targets.map(t=>t.name),final:await dom(first(title)+'.innerText')};
  if(report.rapid.final!==expected)report.failures.push('rapid selection');
  const position=async()=>({title:await dom(first(title)+'.innerText'),ratio:await dom('Number(document.querySelector("#pb-progress").value)')});
  const before=await position();
  await click('.sources button','MIDI 曲库');
  await sleep(1050);
  const midi=await position();
  await click('.sources button','音频曲库');
  await sleep(1050);
  const audio=await position();
  report.browse={before,midi,audio};
  if(!(midi.title===before.title && audio.title===before.title && before.ratio<midi.ratio && midi.ratio<audio.ratio))report.failures.push('browse interruption');
  await shot('returned');
  report.exceptions=a.exceptions;
  report.consoleErrors=a.consoleErrors;
  save(report);
  return report;
}

export async function inspectRestart(a,report,save) {
  const {library,count,search,click,wait,first,tab,dom}=controls(a);
  await library();
  await search('');
  const restart=report.restart={count:await count()};
  await search('one-bit');
  if(await count()) {
    await click('.track .start');
    await wait(first(playing),7000);
    await tab('正在播放');
    await wait(first('[data-audio-decoder]'));
    restart.path=await dom(first('[data-audio-decoder]')+'.innerText');
    restart.first=await dom(clock);
    await sleep(1170);
    restart.second=await dom(clock);
  }
  if(restart.count!==report.count || !(restart.second-restart.first>=1)) report.failures.push('restart');
  restart.exceptions=a.exceptions;
  restart.consoleErrors=a.consoleErrors;
  save(report);
}

async function main(directory) {
  assert.ok(directory,'Usage: node scripts/qa783/audio-player-ui.mjs OUT');
  assert.ok(!process.env.FUFUMIDI_E2E_EXECUTABLE && !process.env.FUFUMIDI_E2E_ASAR,'Development build only');
  process.env.FUFUMIDI_E2E_HIDDEN='1';
  const source=path.resolve(directory), files=samples(source);
  const portAfter=start=>{
    let p=start;
    while(fs.existsSync(path.join(ARTIFACTS,'data-'+p)) || fs.existsSync(path.join(ARTIFACTS,'ud-'+p))) p++;
    assert.ok(p<65535);
    return p;
  };
  const first=portAfter(31000+process.pid%12000);
  const userDataDir=path.join(ARTIFACTS,'ud-'+first);
  const dataRoot=path.join(ARTIFACTS,'data-'+first);
  const destination=path.join(ARTIFACTS,'player-'+first+'.json');
  const save=report=>fs.writeFileSync(destination,JSON.stringify(report,null,2));
  const args=['--mute-audio','--force-device-scale-factor=1','--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding','--disable-background-timer-throttling'];
  async function session(restart,run) {
    const app=await launchApp({port:restart?portAfter(first+1):first,formatFixture:true,userDataDir,
      args,env:restart?{FUFUMIDI_E2E_DATA_ROOT:dataRoot}:{}});
    try {
      await app.send('Emulation.setFocusEmulationEnabled',{enabled:true});
      await app.send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
      if(!restart) {
        const {click,wait}=controls(app);
        await wait('document.querySelector(".lang-welcome-mask .lw-item")',20000);
        await sleep(500);
        await click('.lang-welcome-mask .lw-item');
        await sleep(700);
        await app.key('Escape');
      }
      await sleep(1100);
      await app.key('Escape');
      await sleep(500);
      return await run(app);
    } finally { await app.close(); }
  }
  const report=await session(false,async app=>{
    // The existing format fixture points its directory chooser to qa-outputs.
    // Reuse only the synthetic files; never point the test at a real library.
    stage(source,path.join(dataRoot,'qa-outputs'));
    return inspectAudio(app,files,{save});
  });
  await session(true,a=>inspectRestart(a,report,save));
  console.log('Report',destination);
  assert.deepEqual(report.failures,[]);
  assert.equal(report.observed.length,report.expected);
  assert.deepEqual([...report.exceptions,...report.consoleErrors,...report.restart.exceptions,...report.restart.consoleErrors],[]);
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) await main(process.argv[2]);
