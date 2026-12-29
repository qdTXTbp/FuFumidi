import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { verifyUIEffects } from '../../scripts/generate-ui-sfx.mjs';

const files = verifyUIEffects();
const settings = readFileSync(new URL('../src/components/SoundSettings.vue',import.meta.url),'utf8');
const original = readFileSync(new URL('../src/core/sfx.js',import.meta.url),'utf8');
const source = original.replace("import { reactive } from 'vue';",'')
  .replace(/import (\w+) from '\.\.\/assets\/sfx\/([\w.-]+\.wav)\?inline';/g, (_,name,file)=>{
    const {bytes} = files.find(f=>f.file===file);
    return "const "+name+"='data:audio/wav;base64,"+bytes.toString('base64')+"';";
  }).replaceAll('export function ','function ').replaceAll('export const ','const ');

function harness(saved,engine='web') {
  const listeners={}, played=[], elapsed={ms:0}, state={saved,performing:false};
  const ctx={
    atob,reactive:x=>x,performance:{now:()=>elapsed.ms},
    localStorage:{getItem:()=>JSON.stringify(state.saved),setItem:(_,s)=>{state.saved=JSON.parse(s);}},
    document:{
      querySelector:()=>state.performing ? {} : null,
      addEventListener:(name,fn)=>{ assert.ok(!listeners[name],name+' registered once');listeners[name]=fn; },
    },
    Audio:class {
      pause(){this.paused=true;}
      play(){played.push(this);this.paused=false;return Promise.resolve();}
    },
    AudioContext:engine==='media'?undefined:class {
      state = engine==='suspended'?'suspended':'running';
      resume(){return new Promise(done=>{state.unlock=()=>{this.state='running';done();};});}
      createBuffer(_,length,sr){assert.equal(sr,48000);return {length,getChannelData:()=>new Float32Array(length)};}
      createGain(){return {gain:{},connect(){},disconnect(){}};}
      createBufferSource(){return {
        start(){played.push(this);},stop(){this.stopped=true;},connect(dest){this.gain=dest.gain;},disconnect(){},
      };}
    },
  };
  const api=runInNewContext(source+'\n({SFX_CUES,sfxConfig,playSfx,previewSfx,playDoneChime,installSfxClicks,resetSfx,uiCue,'+
    'setSfxCategory,setSfxEnabled,setSfxEvent,setSfxMaster,saveSfxConfig,applySfxScheme})',ctx);
  return {...api,played,listeners,elapsed,state};
}
function target(types,attrs={}) {
  const el = {
    checked:!!attrs.checked,disabled:!!attrs.disabled,getAttribute:name=>attrs[name]??null,
    matches:selectors=>selectors.split(',').some(s=>types.includes(s)),
    closest:selectors=>el.matches(selectors)?el:null,
  };
  return el;
}
test('all samples are exact deterministic 48k PCM with a fast onset and a silent tail',()=>{
  const api=harness();
  assert.equal(files.length,11);
  assert.equal(new Set(files.map(f=>f.hash)).size,11);
  assert.deepEqual(Object.keys(api.SFX_CUES).sort(),files.map(f=>f.id).sort());
  for(const {bytes,id} of files) {
    assert.equal(bytes.toString('ascii',0,4),'RIFF');
    assert.equal(bytes.toString('ascii',8,16),'WAVEfmt ');
    assert.equal(bytes.readUInt16LE(20),1);
    assert.equal(bytes.readUInt16LE(22),1);
    assert.equal(bytes.readUInt32LE(24),48000);
    assert.equal(bytes.readUInt16LE(34),16);
    assert.equal(bytes.readUInt32LE(40),bytes.length-44);
    assert.equal(bytes.readInt16LE(44),0);
    assert.equal(bytes.readInt16LE(bytes.length-2),0);
    const pcm=Array.from({length:(bytes.length-44)/2},(_,i)=>Math.abs(bytes.readInt16LE(44+2*i)/32768));
    assert.ok(Math.max(...pcm.slice(0,96))>.02,id+' starts within 2 ms');
    assert.ok(Math.max(...pcm)<.42 && pcm.length<.35*48000,id);
    const rms=Math.sqrt(pcm.reduce((sum,n)=>sum+n*n,0)/pcm.length);
    assert.ok(rms>.015 && rms<.16,id+' RMS '+rms);
  }
  assert.ok(settings.includes('data-sfx-preview'));
});
test('first click works at time zero, repeats are throttled and previews interrupt only earlier previews',()=>{
  const {playSfx,previewSfx,played,elapsed}=harness();
  assert.equal(playSfx('click'),true);
  assert.equal(playSfx('click'),false);
  elapsed.ms+=45;
  assert.equal(playSfx('click'),true);
  assert.notEqual(played[0],played[1]);
  assert.equal(playSfx('unknown'),false);
  assert.equal(previewSfx('toggle','ui'),true);
  assert.equal(previewSfx('toggle','ui'),true);
  assert.equal(played[2].stopped,true);
  assert.equal(played[3].stopped,undefined);
});
test('old muted categories stay muted across presets and event overrides do not affect transcription',()=>{
  const h=harness({v:2,scheme:'light',master:.4,categories:{task:{enabled:false,volume:.7}}});
  assert.equal(h.sfxConfig.master,.4);
  h.applySfxScheme('standard');
  assert.equal(h.playSfx('success','task'),false);
  h.setSfxCategory('task',{enabled:true});
  h.setSfxEvent('error',false);
  assert.equal(h.playSfx('error','task'),false);
  assert.equal(h.playDoneChime(true),true);
  h.setSfxMaster(0);
  assert.equal(h.played[0].stopped,true);
  assert.equal(h.playSfx('click'),false);
  h.resetSfx();
  assert.equal(h.playSfx('notify','task'),true);
  h.setSfxEnabled(false);
  assert.equal(h.playSfx('success','task'),false);
  assert.equal(h.state.saved.enabled,false);
});
test('three completion sounds respect the current selection and work without Web Audio',()=>{
  const h=harness(null,'media');
  for(const chimeStyle of ['bright','soft','short']){
    h.saveSfxConfig({chimeStyle});
    assert.equal(h.playDoneChime(),true);
    assert.equal(h.played.at(-1).src,h.SFX_CUES['complete_'+chimeStyle].url);
  }
});
test('no stale autoplay after unlocking a suspended device', async()=>{
  const h=harness(null,'suspended');
  h.playSfx('click');
  h.elapsed.ms=500;
  h.state.unlock();
  await Promise.resolve();
  assert.equal(h.played.length,0);
});
test('calibration, rhythm pads, previews, disabled controls and nested quiet regions remain silent',()=>{
  const h=harness();
  for(const selector of ['[data-no-sfx]','[data-rhythm-key]','[data-sfx-preview]','[data-rhythm-stage]',
      '[data-sfx-dialog]','.beat-cal','.rec-cal','.rh-stage','[inert]','[aria-disabled="true"]',':disabled','[draggable="true"]'])
    assert.equal(h.uiCue(target(['button',selector])),'',selector);
  h.state.performing=true;
  assert.equal(h.playSfx('success','task'),false);
  assert.equal(h.playDoneChime(),false);
  assert.equal(h.uiCue(target(['button','.gp-tab'])),'navigate');
  assert.equal(h.uiCue(target(['button'],{'aria-pressed':'true'})),'toggle_off');
  assert.equal(h.uiCue(target(['input[type="checkbox"]'],{checked:true}),'change'),'toggle');
  assert.equal(h.uiCue(target(['input[type="range"]']),'change'),'adjust');
});
test('a committed click plays once, movement and pointer cancellation suppress feedback',()=>{
  const h=harness();
  h.installSfxClicks();h.installSfxClicks();
  const e={type:'click',target:target(['button']),button:0,pointerId:1,detail:1,clientX:10,clientY:5};
  h.listeners.pointerdown(e);
  h.listeners.pointermove({...e,clientX:50});
  h.listeners.click(e);
  h.listeners.pointerdown(e);
  h.listeners.pointercancel(e);
  h.listeners.click(e);
  assert.equal(h.played.length,0);
  h.listeners.pointerdown(e);
  assert.equal(h.played.length,0);
  h.listeners.click(e);
  assert.equal(h.played.length,1);
  h.elapsed.ms+=60;
  h.listeners.click({...e,isTrusted:false});
  assert.equal(h.played.length,1);
  h.listeners.keydown({...e,key:'Enter'});
  h.listeners.click({...e,detail:0});
  assert.equal(h.played.length,2);
});

test('task starts are delayed and one status update yields at most one result cue',()=>{
  const component=readFileSync(new URL('../src/components/TaskCenter.vue',import.meta.url),'utf8');
  const code=component.slice(component.indexOf('watch(() => list.value.map('),component.indexOf('async function toggleOpen()'));
  const played=[], list={value:[]};
  let update, start;
  runInNewContext(code,{
    watch:(_,run)=>{update=run;},list,prev:new Map(),mountedAt:10,noticeTimer:null,
    app:{toast:()=>{}},t:k=>k,displayTitle:item=>item.title,playSfx:cue=>played.push(cue),
    setTimeout:fn=>{start=fn;return 1;},clearTimeout:()=>{start=null;},
  });
  list.value=[{id:'old',kind:'render',status:'running',startedAt:1}];
  update();
  assert.equal(start,undefined);
  list.value=['a','b'].map(id=>({id,kind:'render',status:'running',startedAt:20}));
  update();
  assert.equal(played.length,0);
  start();
  list.value[0].status='done';
  list.value[1].status='error';
  update();
  assert.deepEqual(played,['notify','error']);
  list.value=[{id:'c',kind:'cover',status:'running',startedAt:22}];
  update();list.value[0].status='done';update();
  assert.equal(start,null);
  assert.deepEqual(played,['notify','error','success']);
});
