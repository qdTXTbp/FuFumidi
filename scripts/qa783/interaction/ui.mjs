import {stageMusic} from '../stage-music.mjs'
import {midiFixture} from '../piano-scenes.mjs'
import assert from 'node:assert/strict'
import {launchApp,sleep,ARTIFACTS} from '../../e2e/lib.mjs'
import fs from 'node:fs'
import path from 'node:path'
process.env.FUFUMIDI_E2E_HIDDEN="1";
const sources=fs.realpathSync(process.env.FU_AUDIO_FIXTURES || process.argv[2]);
const manifest=JSON.parse(fs.readFileSync(path.join(sources,'manifest.json'),'utf8'));
assert.equal(manifest.generation,'Local test chirps, no recorded music');
const target=path.resolve(process.argv[3]||ARTIFACTS);
fs.mkdirSync(target,{recursive:true});
const dir=fs.mkdtempSync(path.join(target,'gestures-'));
console.log('Evidence',dir);
const assertHidden=app=>{
  const events=fs.readFileSync(path.join(app.dataRoot,'lifecycle.txt'),'utf8');
  assert.match(events,/created visible=false/);assert.doesNotMatch(events,/true|SHOW|TRAY/);
};
function prepare(root){
  const fixtures=path.join(root,'fixtures');
  fs.mkdirSync(path.join(fixtures,'audio-fixtures','pair'),{recursive:true});
  for(const f of ['pulse.wav','pulse.mid','drift.mid']){
    const src=fs.realpathSync(path.join(sources,'pair',f));
    assert(src.startsWith(sources+path.sep)&&fs.statSync(src).size<10*1024*1024);
    fs.copyFileSync(src,path.join(fixtures,'audio-fixtures','pair',f),fs.constants.COPYFILE_EXCL);
  }
  fs.writeFileSync(path.join(fixtures,'arcade.mid'),stageMusic());
  fs.writeFileSync(path.join(fixtures,'piano-scenes.mid'),midiFixture());
  return fixtures;
}
export async function run(test,opts={}){
  let port=24730;while(fs.existsSync(path.join(ARTIFACTS,'data-'+port))||fs.existsSync(path.join(ARTIFACTS,'ud-'+port)))port++;
  assert(port<25230);
  const a=await launchApp({interactionFixture:true,port,args:['--mute-audio','--force-device-scale-factor=1','--disable-renderer-backgrounding','--disable-background-timer-throttling','--disable-backgrounding-occluded-windows']});
  const $=x=>a.eval(x), log=console.log;
  a.evidence=dir;
  async function move(x,y,buttons=0){await a.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y,buttons,button:buttons?'left':'none'})}
  const down=(x,y)=>a.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1})
  const up=(x,y)=>a.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1})
  const shot=async(name,clip)=>{
    assert.match(name,/^[\w-]+$/);
    const gameplay=await $('(()=>{const stage=document.querySelector(".rh-stage[data-rhythm-stage]");if(!stage)return null;return {show:stage.dataset.show,keys:[...stage.querySelectorAll(".rs-pad kbd")].map(el=>el.textContent.trim()),time:stage.querySelector(".rs-time")?.innerText,surfaces:[...stage.querySelectorAll("canvas")].map(c=>[c.width,c.height])}})()');
    if(gameplay){
      assert.deepEqual(gameplay.keys,['A','S','D','J','K','L'],'Unexpected key layout, capture rejected');
      assert.ok(gameplay.surfaces.length>0&&gameplay.surfaces.every(([w,h])=>w>0&&h>0&&Math.max(w,h)<=1920&&Math.min(w,h)<=1080),'Unexpected drawing surface');
    }
    const marker=path.join(a.dataRoot,'capture.json'),file=path.join(a.dataRoot,'capture.png');
    const accept=png=>{
      const w=png.readUInt32BE(16),h=png.readUInt32BE(20);
      if(gameplay)assert.ok(w&&h&&Math.max(w,h)<=1920&&Math.min(w,h)<=1080,'Capture exceeds display budget');
      fs.writeFileSync(path.join(dir,name+'.png'),png,{flag:'wx'});
      if(gameplay)fs.appendFileSync(path.join(dir,'six-key-evidence.jsonl'),JSON.stringify({name,w,h,...gameplay})+'\n');
    };
    fs.writeFileSync(marker,JSON.stringify(clip||{}));
    for(let n=0;n<50;n++){
      await sleep(100); if(!fs.existsSync(marker)&&fs.existsSync(file)){accept(fs.readFileSync(file));fs.unlinkSync(file);return;}
    }
    const img=await a.capturePng();accept(Buffer.from(img.data,'base64'));
  }
  const rect=async(q,tx='',idx=0,scroll=true)=>{
    let x='[...document.querySelectorAll('+JSON.stringify(q)+')].filter(e=>e.getBoundingClientRect().width&&e.getBoundingClientRect().height&&('+JSON.stringify(tx)+'===""||(e.innerText||"").trim()==='+JSON.stringify(tx)+'||e.title==='+JSON.stringify(tx)+'||e.getAttribute("aria-label")==='+JSON.stringify(tx)+'))['+idx+']';
    await a.waitFor(x,{timeout:7500,message:q+' '+tx});
    if(scroll){await $('('+x+').scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"})');await sleep(120)}
    return $('('+x+').getBoundingClientRect().toJSON()')
  }
  async function click(q,tx='',idx=0){let r=await rect(q,tx,idx);let x=r.left+r.width/2,y=r.top+r.height/2;await move(x,y);await down(x,y);await up(x,y);await sleep(180)}
  const btn=(tx,i)=>click('button,[role="button"]',tx,i);
  const txt=()=> $('document.body.innerText.slice(0,1300)');
  const key=async k=>{await a.key(k);await sleep(65)};
  const choose=async(q,i)=>{await click(q);await key('Home');for(let j=0;j<i;j++)await key('ArrowDown');await key('Enter');await sleep(280)};
  try{
    await a.send('Emulation.setFocusEmulationEnabled',{enabled:true});
    if(opts.w)await a.send('Emulation.setDeviceMetricsOverride',{width:opts.w,height:opts.h||900,deviceScaleFactor:1,mobile:false});
    if (!opts.returning){
      for(let n=0;n<10;n++){
        const q=await $('document.querySelector(".cl-mask .btn.primary")?".cl-mask .btn.primary":document.querySelector(".guide-btn.ghost")?".guide-btn.ghost":""');
        if(q)await click(q);
        else if(await $('!!document.querySelector(".lang-welcome-mask .lw-item")'))break;
        else await sleep(130);
      }
      await a.waitFor('document.querySelector(".lang-welcome-mask .lw-item")');await sleep(420);await click('.lang-welcome-mask .lw-item');await sleep(640);if(await $('!!document.querySelector(".lang-welcome-mask")')) await click('.lang-welcome-mask .lw-item');await sleep(500);if(await $('!!document.querySelector(".guide-mask")'))await key('Escape');
    }
    await sleep(950);await key("Escape");await sleep(650);
    for(let n=0;n<4;n++){
      const q=await $('document.querySelector(".cl-mask .btn.primary")?".cl-mask .btn.primary":document.querySelector(".guide-btn.ghost")?".guide-btn.ghost":""');
      if(!q)break;
      await click(q);await sleep(410)
    }
    const fixtures=prepare(a.dataRoot);
    await test({a,$,wait:sleep,log,move,down,up,shot,click,rect,btn,key,txt,choose,dir:fixtures});
    assert.deepEqual(a.exceptions,[]);
    assertHidden(a);
    log('Verified invisible test window, no tray icons')
  }catch(e){try{await shot('failed');log(await txt())}catch{}throw e}finally{
    try{log("Exceptions",JSON.stringify(a.exceptions).slice(0,500),"Console",JSON.stringify(a.consoleErrors).slice(0,500))}catch{}
    await a.close();
  }
}
