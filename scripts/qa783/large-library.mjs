// Node 24, built development renderer. Launches a fresh, hidden Electron.
// node scripts/qa783/large-library.mjs [count=10000]
// No cached index is injected. User actions + visible DOM are the sole evidence.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as sleep} from 'node:timers/promises';
import {ARTIFACTS,launchApp} from '../e2e/lib.mjs';

const exec=promisify(execFile);
const q=JSON.stringify;
export function makeCollection(directory,amount) {
  assert.ok(Number.isInteger(amount) && amount>=1000 && amount<=10000);
  assert.deepEqual(fs.readdirSync(directory),[]);
  const buf=Buffer.alloc(4044);
  buf.write('RIFF');buf.writeUInt32LE(buf.length-8,4);buf.write('WAVEfmt ',8);
  buf.writeUInt32LE(16,16);buf.writeUInt16LE(1,20);buf.writeUInt16LE(1,22);
  buf.writeUInt32LE(8000,24);buf.writeUInt32LE(16000,28);buf.writeUInt16LE(2,32);
  buf.writeUInt16LE(16,34);buf.write('data',36);buf.writeUInt32LE(buf.length-44,40);
  for(let i=0;i<amount;i++) {
    const album=path.join(directory,'合成信号 '+String(Math.floor(i/100)).padStart(3,'0'));
    if(i%100===0)fs.mkdirSync(album);
    const name='检测脉冲-'+String(i).padStart(5,'0');
    // Synthetic impulse with a unique time and amplitude (no musical content).
    buf.fill(0,44);
    buf.writeInt16LE(1000+i,44+2*(250+i%1500));
    fs.writeFileSync(path.join(album,name+'.wav'),buf,{flag:'wx'});
  }
}

export async function monitor(a,report) {
  report.perf=[];
  report.metrics='Elapsed wall ms, CDP renderer JS heap (MiB), cumulative renderer tasks (ms), DOM rows, and sampled Electron tree working set (MiB) / CPU (one logical core = 100%, excludes FFmpeg).';
  await a.send('Performance.enable');
  const started=performance.now();
  let prev;
  const pid=a.child.pid;
  assert.ok(Number.isInteger(pid) && pid>0);
  const cmd="$list=Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\";$ids=@("+pid+");"+
    "foreach($i in 1..4){$ids+=@($list|Where-Object {($ids -contains [int]$_.ParentProcessId) -and ($ids -notcontains [int]$_.ProcessId)}|ForEach-Object {[int]$_.ProcessId})};"+
    "$p=Get-Process -Id $ids -ErrorAction SilentlyContinue;[pscustomobject]@{cpuS=($p|Measure-Object CPU -Sum).Sum;ws=($p|Measure-Object WorkingSet64 -Sum).Sum;n=$p.Count}|ConvertTo-Json -Compress";
  const sample=async(stage,processes=true)=>{
    const data=(await a.send('Performance.getMetrics')).metrics;
    const read=name=>data.find(m=>m.name===name)?.value||0;
    const item={stage,ms:Math.round(performance.now()-started),
      heapMiB:+(read('JSHeapUsedSize')/1048576).toFixed(1),
      taskMs:Math.round(1000*read('TaskDuration')),
      rows:await a.eval('document.querySelectorAll(".sound-library .track").length')};
    if(processes && process.platform==='win32') {
      try {
        const r=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',cmd],{windowsHide:true,timeout:10000});
        const data=JSON.parse(r.stdout);
        item.electronMiB=+(data.ws/1048576).toFixed(1);
        item.n=data.n;
        const time=performance.now();
        if(prev && prev.n===data.n && data.cpuS>=prev.cpuS) {
          item.cpuPct=+(100000*(data.cpuS-prev.cpuS)/(time-prev.time)).toFixed(1);
        }
        prev={...data,time};
      } catch(err){item.counterError=String(err.message).slice(0,140);}
    }
    report.perf.push(item);
    console.log('telemetry',q(item));
    return item;
  };
  return sample;
}
export function ui(a) {
  const dom=x=>a.eval(x);
  const wait=(x,ms=10000)=>a.waitFor(x,{timeout:ms,interval:65,message:x.slice(0,100)});
  const first=s=>'document.querySelector('+q(s)+')';
  async function hit(sel,text='',idx=0) {
    const label=text?' && [e.innerText.trim(),e.title,e.getAttribute("aria-label")].includes('+q(text)+')':'';
    const item='[...document.querySelectorAll('+q(sel)+')].filter(e=>e.offsetWidth&&e.offsetHeight&&!e.disabled'+label+')['+idx+']';
    await wait(item);
    const pos='(()=>{const e='+item+';if(!e)return null;const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return e.contains(document.elementFromPoint(x,y))?{x,y,width:r.width}:null})()';
    if(!await dom(pos)) {
      await dom(item+'.scrollIntoView({block:"nearest",behavior:"instant"})');
      await wait(pos);
    }
    return dom(pos);
  }
  async function press({x,y}) {
    await a.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
    await a.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
    await a.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1});
  }
  const click=async(...args)=>{await press(await hit(...args));await sleep(110);};
  const count='Number('+first('.sound-library .s-head .heading small')+'?.innerText)';
  const tab=label=>click('.music-switch .gp-tab',label);
  async function library() {
    await click('.rail-item','音乐');
    await click('.sources button','音频曲库');
    await tab('曲目');
    await wait(first('.sound-library [data-audio-folder]:not(:disabled)'),60000);
  }
  async function search(value) {
    await click('.local-shelf input[type=search]');
    await a.key('Ctrl+A');
    const start=performance.now();
    if(value)await a.type(value);else await a.key('Backspace');
    return start;
  }
  return {dom,wait,first,hit,press,click,count,tab,library,search};
}

export async function start(a,firstRun) {
  const {wait,first,click}=ui(a);
  await a.send('Emulation.setFocusEmulationEnabled',{enabled:true});
  await a.send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  if(firstRun) {
    await wait(first('.lang-welcome-mask .lw-item'),25000);
    await sleep(500);
    await click('.lang-welcome-mask .lw-item');
    await sleep(650);
    await a.key('Escape');
  }
  await sleep(1100);
  await a.key('Escape');
  await sleep(400);
}

export async function bulk(a,report,{select,save,capture}) {
  const {dom,wait,first,click,count,library,search}=ui(a);
  const sample=await monitor(a,report);
  await library();
  assert.equal(await dom(count),0);
  await sample('empty');
  const button='[data-audio-folder]';
  const busy=first('.sound-library .notice[role=status]');
  async function ingest(tag,cancel=false) {
    select();
    const t=performance.now();
    await click(button);
    await wait(busy+' || '+count+'==='+report.amount,30000);
    if(cancel) {
      await wait(count+'>=24',60000);
      await click('.sound-library .notice button','取消');
      await wait('!'+busy);
    } else {
      let next=t+8000;
      while(await dom('!!'+busy)) {
        if(performance.now()-t>2100000)throw Error('Scanner timeout');
        if(performance.now()>next) {
          const status=await dom(busy+'?.innerText');
          await sample(tag+' '+status);
          save(report);
          next=performance.now()+20000;
        }
        await sleep(300);
      }
    }
    report[tag]={count:await dom(count),ms:Math.round(performance.now()-t),
      error:await dom(first('.sound-library details summary')+'?.innerText || ""')};
    console.log(tag,q(report[tag]));save(report);
    if(cancel)assert.ok(report[tag].count>0 && report[tag].count<report.amount);
    else assert.equal(report[tag].count,report.amount);
  }
  await ingest('cancel',true);
  await ingest('scan',false);
  const full=await sample('full');
  assert.ok(full.rows>0 && full.rows<100);
  await capture('full');
  await ingest('rescan',false);
  report.queries=[];
  for(const idx of [report.amount-1,0,Math.floor(report.amount/2)]) {
    const name='检测脉冲-'+String(idx).padStart(5,'0');
    const at=await search(name);
    await wait(count+'===1 && '+first('.track .song-name b')+'?.innerText==='+q(name));
    report.queries.push({name,ms:Math.round(performance.now()-at)});
  }
  await click('.track button','收藏');
  await wait(first('.track [title="收藏"][aria-pressed=true]'));
  await capture('favorite');
  await search('');
  await wait(count+'==='+report.amount);
  await sleep(900);
  await sample('after-search');
  save(report);
}

export async function restarted(a,report,{save,capture}) {
  const {dom,wait,first,count,library,search}=ui(a);
  await library();
  await wait(count+'==='+report.amount,60000);
  const name=report.queries.at(-1).name;
  report.restarted={count:await dom(count)};
  await search(name);
  await wait(count+'===1 && '+first('.track .song-name b')+'?.innerText==='+q(name));
  report.restarted.favorite=await dom('!!'+first('.track [title="收藏"][aria-pressed=true]'));
  await capture('restart');
  save(report);
  assert.ok(report.restarted.favorite);
}

export async function desktop(report,firstAction,secondAction,grant='重新定位.wav') {
  assert.ok(['重新定位.wav','override.png'].includes(grant));
  assert.ok(!process.env.FUFUMIDI_E2E_EXECUTABLE && !process.env.FUFUMIDI_E2E_ASAR,'Development only');
  process.env.FUFUMIDI_E2E_HIDDEN='1';
  let port=36000+process.pid%10000;
  function nextPort(){
    while(['data-','ud-'].some(x=>fs.existsSync(path.join(ARTIFACTS,x+port))))port++;
    assert.ok(port<65535);
    return port++;
  }
  const initial=nextPort();
  const userDataDir=path.join(ARTIFACTS,'ud-'+initial);
  const root=path.join(ARTIFACTS,'data-'+initial);
  const directory=path.join(root,'qa-outputs');
  report.port=initial;
  report.profile=root;
  console.log('Report',path.join(ARTIFACTS,'library-'+initial+'.json'));
  const save=record=>fs.writeFileSync(path.join(ARTIFACTS,'library-'+initial+'.json'),JSON.stringify(record,null,2));
  const args=['--mute-audio','--force-device-scale-factor=1','--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding','--disable-background-timer-throttling'];
  const run=async(firstRun,action)=>{
    const a=await launchApp({port:firstRun?initial:nextPort(),formatFixture:true,userDataDir,args,
      env:{FUFUMIDI_E2E_DATA_ROOT:root,FUFUMIDI_QA_PDF:path.join(directory,grant)}});
    try {
      await start(a,firstRun);
      await action(a,report,{save,directory,select:()=>{},capture:async label=>{
        if(process.env.FU_NO_CAPTURE==='1')return;
        await a.screenshot('large-library-'+initial+'-'+label);
      }});
      assert.deepEqual([...a.exceptions,...a.consoleErrors],[]);
    } finally {
      report[firstRun?'initialErrors':'restartErrors']=[...a.exceptions,...a.consoleErrors];
      save(report);
      await a.close();
    }
  };
  await run(true,firstAction);
  await run(false,secondAction);
}

if(process.argv[1] && fileURLToPath(import.meta.url)===path.resolve(process.argv[1])) {
  const amount=Number(process.argv[2]||10000);
  await desktop({amount},async (app,report,ctx)=>{
    makeCollection(ctx.directory,amount);
    await bulk(app,report,ctx);
  },restarted);
}
