// All captures and preferences live under the isolated E2E artifact root.
// The stimulus is deterministic noise, not a recording from the user's files.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { build } from '../../frontend/node_modules/esbuild/lib/main.js';
import { ARTIFACTS, launchApp, sleep } from '../e2e/lib.mjs';

delete process.env.FUFUMIDI_E2E_EXECUTABLE;
delete process.env.FUFUMIDI_UPDATE_TOKEN;
process.env.FUFUMIDI_E2E_HIDDEN='1';
const out=path.join(ARTIFACTS,'rhythm-settings');
fs.mkdirSync(out,{recursive:true});
const fixture=name=>path.join(out,name);
function wave(seconds,silent=false){
  const rate=48000,n=Math.floor(rate*seconds),buf=Buffer.alloc(44+2*n);
  buf.write('RIFF');buf.writeUInt32LE(buf.length-8,4);buf.write('WAVEfmt ',8);
  buf.writeUInt32LE(16,16);buf.writeUInt16LE(1,20);buf.writeUInt16LE(1,22);buf.writeUInt32LE(rate,24);
  buf.writeUInt32LE(2*rate,28);buf.writeUInt16LE(2,32);buf.writeUInt16LE(16,34);
  buf.write('data',36);buf.writeUInt32LE(n*2,40);
  let seed=113;
  if(!silent)for(let i=0;i<n;i++){
    seed=Math.imul(1664525,seed)+1013904223|0;
    if(i>rate*.021)buf.writeInt16LE(Math.round(30000*Math.exp(-42*(i/rate-.021))*seed/2147483648),44+2*i);
  }
  return buf;
}
const tap=wave(.19);
fs.writeFileSync(fixture('tap.wav'),tap);
fs.writeFileSync(fixture('large.wav'),Buffer.alloc(2*1024*1024+1));
fs.writeFileSync(fixture('long.wav'),wave(3.05));
fs.writeFileSync(fixture('silent.wav'),wave(.16,true));
fs.writeFileSync(fixture('malformed.ogg'),Buffer.from('OggS'));
fs.writeFileSync(fixture('invalid.mp3'),Buffer.from('ID3bad-data'));
const formats=['wav'];
for(const ext of ['ogg','mp3']){
  const encode=spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-y','-i',fixture('tap.wav'),fixture('tap.'+ext)],{windowsHide:true});
  if(encode.status===0)formats.push(ext);
  else if(encode.error?.code!=='ENOENT')throw Error(String(encode.stderr||encode.error));
}
const app=await launchApp({args:['--mute-audio','--force-device-scale-factor=1','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']});
const wait=sel=>app.waitFor('!!document.querySelector('+JSON.stringify(sel)+')',{timeout:15000,message:sel});
async function click(sel){await wait(sel);await app.click(sel);}
async function open(){
  await click('.rail-item[aria-label="音游"]');
  await click('[data-rhythm-options]:enabled');
  await click('[data-setting=tapSfx]');
  await wait('[data-sfx-dialog]');
}
async function choose(name){
  const {root}=await app.send('DOM.getDocument');
  const {nodeId}=await app.send('DOM.querySelector',{nodeId:root.nodeId,selector:'input[data-sfx-file]'});
  await app.send('DOM.setFileInputFiles',{nodeId,files:[fixture(name)]});
}
async function stage(){
  await app.key('Escape');
  await app.waitFor('!document.querySelector("[data-sfx-dialog]")');
  await click('[data-settings-close]');
  await app.send('Emulation.setFocusEmulationEnabled',{enabled:true});
  for(const lanes of [6,4]){
    await click('[data-lanes="'+lanes+'"]');
    await wait('.lv-cream.play:enabled');
    // Capture only node metadata in this disposable test profile. This checks
    // the selected tap actually reaches a live session after a profile reload.
    await app.eval('('+function(){
      const proto=AudioBufferSourceNode.prototype;
      const original=proto.start;
      const events=[];
      proto.start=function(...args){
        events.push({t:performance.now(),duration:this.buffer?.duration});
        return original.apply(this,args);
      };
      window.finishProbe=()=>{proto.start=original;return events;};
    }.toString()+')()');
    await click('.lv-cream.play:enabled');
    await wait('.rh-stage');
    await app.waitFor('document.querySelector(".rs-count,.rs-veil,.rs-pads [data-rhythm-key]")');
    if(await app.eval('!!document.querySelector("[data-resume]")'))await click('[data-resume]');
    await app.waitFor('[...document.querySelectorAll(".rs-pads [data-rhythm-key]")].length==='+lanes+'&&!document.querySelector(".rs-veil")');
    const first=lanes===6?'A':'D';
    const event={key:first.toLowerCase(),code:'Key'+first,windowsVirtualKeyCode:first.charCodeAt(0),nativeVirtualKeyCode:first.charCodeAt(0)};
    await app.send('Input.dispatchKeyEvent',{type:'rawKeyDown',...event});
    await wait('.rs-pad.live');
    await app.send('Input.dispatchKeyEvent',{type:'keyUp',...event});
    const attacks=await app.eval('window.finishProbe()');
    assert.ok(attacks.some(x=>x.duration>=.145&&x.duration<=.21),'no custom attack '+JSON.stringify(attacks));
    await app.key('Escape');
    await click('.rs-actions .rh-btn.text');
    await app.waitFor('!document.querySelector(".rh-stage")');
    console.log(lanes+'K live local feedback',attacks.filter(x=>x.duration>=.145&&x.duration<=.21));
  }
  await sleep(280);
  await app.send('Page.reload');
  await sleep(850);
  await app.waitFor('window.__fufumidiE2E');
  await click('.rail-item[aria-label="音游"]');
  await wait('[data-lanes="4"][aria-pressed=true]');
  await click('[data-rhythm-options]:enabled');
  await click('#co-tab-keys');
  await wait('[data-key-count="4"][aria-pressed=true]');
  await click('#co-tab-basic');
  await click('[data-setting=tapSfx]');
  await wait('[data-sfx=remove]:enabled');
  console.log('4K persisted across reload');
}
async function ui(){
  await app.completeFirstRun();
  await app.send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await open();
  for(const name of ['large.wav','long.wav','silent.wav','malformed.ogg','invalid.mp3']){
    await choose(name);
    await wait('[data-sfx-dialog][aria-busy=false] [role=alert]');
    console.log('Rejected',name,await app.eval('document.querySelector("[data-sfx-dialog] [role=alert]").textContent'));
    assert.equal(await app.eval('!!document.querySelector("[data-sfx=apply]")'),false);
  }
  for(const ext of formats){
    const name='tap.'+ext;
    await choose(name);
    await wait('[data-sfx=apply]:enabled');
    assert.equal(await app.eval('document.querySelector("[data-sfx-draft]").textContent'),name);
    assert.equal(await app.eval('!!document.querySelector("[data-sfx=key][aria-pressed=true]")'),true);
    await click('[data-sfx=apply]');
    await wait('[data-sfx=remove]:enabled');
    assert.equal(await app.eval('document.querySelector("[data-sfx-current]").textContent'),name);
    console.log('Decoded, auditioned and saved',name);
  }
  for(const cue of ['key','hit','hold','combo','wrong']){
    await click('[data-sfx='+cue+']:enabled');
    await wait('[data-sfx='+cue+'][aria-pressed=true]');
    await sleep(100);
  }
  await sleep(500);
  const capture=await app.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width:1440,height:900,scale:1}});
  fs.writeFileSync(fixture('tap-dialog.png'),Buffer.from(capture.data,'base64'));
  await app.send('Page.reload');
  await sleep(850);
  await app.waitFor('window.__fufumidiE2E');
  await open();
  await wait('[data-sfx=remove]:enabled');
  assert.equal(await app.eval('document.querySelector("[data-sfx-current]").textContent'),'tap.'+formats.at(-1));
  if(process.argv.includes('--stage'))await stage();
  await click('[data-sfx=remove]');
  await app.waitFor('!document.querySelector("[data-sfx=remove]")');
  await click('[data-sfx=key]');
  await wait('[data-sfx=key][aria-pressed=true]');
  await app.key('Escape');
  await app.waitFor('!document.querySelector("[data-sfx-dialog]")');
  await wait('.co-sheet[open]');
  console.log('Settings reload, removal, fallback and Esc verified');
}

// Run these sources in the web engine's actual OfflineAudioContext. This
// measures signal onset in the graph, not speaker or OS input latency.
async function offline(bytes){
  const samples=[];
  for(const rate of [44100,48000]){
    for(const test of ['key','hit','hold','tail','wrong','combo','balanced','masterMute','cueMute','local','chord','rapid','stress']){
      const ctx=new OfflineAudioContext(2,Math.ceil(rate*.9),rate);
      const muted=test==='cueMute',stress=test==='stress';
      const feedback={lowLatency:test!=='balanced',key:muted?0:1,hit:muted?0:1,wrong:muted?0:1};
      const clock=new MusicClock({notes:[]},{targets:[],extras:[]},{volume:test==='masterMute'?0:1,speed:1,offset:0},{context:ctx,feedback});
      const custom=['local','rapid'].includes(test);
      clock.fx.prepare(custom?await decodeTap(ctx,new Uint8Array(bytes)):null);
      const t=.05;
      if(['chord','rapid','stress','masterMute','cueMute'].includes(test)){
        if(stress){
          // Opposing full-scale step transitions stand in for an overloaded
          // accompaniment to verify the final safety curve.
          const input=ctx.createBuffer(1,rate/2|0,rate),data=input.getChannelData(0);
          for(let i=0;i<data.length;i++)data[i]=i%197<90?15:-15;
          const src=ctx.createBufferSource();src.buffer=input;src.connect(clock.mix);src.start(t);
        }
        for(let i=0;i<(test==='chord'?1:28);i++){
          const at=t+i*.02;
          for(let lane=0;lane<6;lane++){
            clock.fx.trigger('key',lane,at);
            clock.fx.trigger('hit',lane,at);
            if(i%25===0)clock.fx.trigger('combo',lane,at);
          }
        }
      }else clock.fx.trigger(test==='balanced'||custom?'key':test,0,t);
      const result=await ctx.startRendering(),pcm=result.getChannelData(0);
      let first=-1,last=-1,peak=0,energy=0;
      for(let i=0;i<pcm.length;i++){
        const q=Math.abs(pcm[i]);
        if(q>.00001){if(first<0)first=i;last=i;}
        peak=Math.max(q,peak);energy+=q*q;
      }
      samples.push({rate,test,peak,onsetMs:first<0?null:(first/rate-t)*1000,
        rms:Math.sqrt(energy/Math.max(1,last-first+1)),tailMs:last<0?null:(last/rate-t)*1000});
      clock.close();
    }
  }
  return samples;
}
async function measure(){
  const source='import { MusicClock } from "./frontend/src/core/rhythm/audio.js";\n'+
    'import { decodeTap } from "./frontend/src/core/rhythm/tap-sfx.js";\nexport const render='+offline.toString()+';\n';
  const result=await build({stdin:{contents:source,resolveDir:process.cwd()},write:false,bundle:true,
    platform:'browser',logLevel:'error',format:'iife',globalName:'TapProbe',minify:true});
  const levels=await app.eval('(()=>{'+result.outputFiles[0].text+'\nreturn TapProbe.render('+JSON.stringify([...tap])+');})()');
  fs.writeFileSync(fixture('offline-levels.json'),JSON.stringify(levels,null,2)+'\n');
  console.table(levels.map(({rate,test,peak,rms,onsetMs})=>({rate,test,peak:peak.toFixed(4),rms:rms.toFixed(4),onset:onsetMs?.toFixed(3)})));
  for(const r of levels){
    assert.ok(Number.isFinite(r.peak)&&r.peak<.97,JSON.stringify(r));
    if(r.test.endsWith('Mute'))assert.equal(r.peak,0);
    else{
      assert.ok(r.peak>.001,JSON.stringify(r));
      assert.ok(r.onsetMs>=-.05&&r.onsetMs<(r.test==='balanced'?8:1),JSON.stringify(r));
    }
  }
}
try{
  await app.waitFor('window.__fufumidiE2E');
  if(!process.argv.includes('--ui'))await measure();
  if(!process.argv.includes('--offline'))await ui();
  assert.deepEqual(app.exceptions,[]);
  console.log('Audio proof OK');
}finally{await app.close();}
