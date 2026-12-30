import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { setImmediate as flush } from 'node:timers/promises';
import { computed,effectScope,nextTick,reactive,ref,shallowRef,watch } from 'vue';
import { compileScript,compileStyle,parse } from 'vue/compiler-sfc';
import { spectrumMeter,createPlaybackAnalyser } from '../src/core/media-library/analyser.js';
import { audioLyricIndex } from '../src/core/media-library/metadata.js';

test('4096 point stereo FFT retains anti-phase and single-channel power including narrow bass bins',()=>{
  const meter=spectrumMeter(48000);
  const left=new Float32Array(4096),right=new Float32Array(4096),out=new Float32Array(64);
  assert.equal(meter(left,right,out),0);
  assert.ok(out.every(v=>v===0));
  left[2048]=1;right[2048]=-1;
  meter(left,right,out);
  assert.ok(out.every(v=>Math.abs(v-(1+Math.log10(4/4096)/4))<1e-6));
  right[2048]=0;
  meter(left,right,out);
  assert.ok(out.every(v=>Math.abs(v-(1+Math.log10(4/4096/Math.SQRT2)/4))<1e-6));
  right[4095]=1;
  assert.equal(meter(left,right,out),Math.sqrt(1/512));
  spectrumMeter(16000)(left,right,out);
  assert.equal(out[63],0);
});
function graph(onsets=[]) {
  const calls=[],split={
    connect(node,channel){calls.push(['split',channel]);node.channel=channel;},
    disconnect(){calls.push(['release']);},
  };
  const context={sampleRate:48000,currentTime:0,
    createChannelSplitter(n){assert.equal(n,2);return split;},
    createAnalyser(){return {getFloatTimeDomainData(buffer){
      assert.equal(this.fftSize,4096);
      assert.equal(this.smoothingTimeConstant,0);
      buffer.fill(0);
      for(const sec of onsets) {
        const start=buffer.length+Math.round((sec-context.currentTime)*context.sampleRate);
        if(start<buffer.length && start+120>0)buffer.fill(this.channel?-.5:.5,Math.max(0,start),start+120);
      }
    }};},
  };
  const source={context,connect(target){assert.equal(target,split);calls.push(['tap']);},
    disconnect(target){assert.equal(target,split);calls.push(['untap']);}};
  const tap=createPlaybackAnalyser(source);
  return {tap,calls,read(t,mono){context.currentTime=t;return tap.read(t,mono);}};
}
test('The analyser owns one parallel tap only, releases once and never connects to destination',()=>{
  const {tap,calls,read}=graph([.099]);
  const frame=read(.1);
  assert.equal(read(.101),frame);
  assert.equal(frame.left.length,256);
  assert.equal(frame.left.at(-1),.5);
  assert.equal(frame.right.at(-1),-.5);
  assert.equal(read(.2,true).right,null);
  assert.deepEqual(frame.history.slice(1,3),[null,null]);
  assert.equal(read(9).history.length,1);
  assert.equal(read(8).history.length,1);
  tap.reset();
  assert.equal(read(8).history.length,1);
  tap.dispose();tap.dispose();
  assert.equal(read(10),null);
  assert.deepEqual(calls,[['split',0],['split',1],['tap'],['untap'],['release']]);
});
test('Only measured attacks after four matching intervals make a beat, and the tail expires on silence',()=>{
  const signal=graph([0,.5,1,1.5,2]),irregular=graph([0,.41,1,1.48,2]);
  let peak=0;
  for(let i=0;i<=90;i++) {
    const a=signal.read(i/30);
    assert.equal(irregular.read(i/30).beat,0);
    if(i<=60||i>=67)assert.equal(a.beat,0);
    peak=Math.max(peak,a.beat);
    assert.ok(a.history.length<=60);
  }
  assert.ok(peak>.15);
  assert.equal(signal.read(0).beat,0);
  signal.tap.dispose();irregular.tap.dispose();
});

function component(name,env,t) {
  const source=readFileSync(new URL('../src/components/audio/'+name+'.vue',import.meta.url),'utf8');
  const {descriptor,errors}=parse(source,{filename:name+'.vue'});
  assert.deepEqual(errors,[]);
  compileScript(descriptor,{id:name,inlineTemplate:true});
  assert.deepEqual(compileStyle({id:name,source:descriptor.styles[0].content,scoped:true}).errors,[]);
  const code=compileScript(descriptor,{id:name}).content.replace(/^import .+$/gm,'').replace('export default','return');
  const hooks={computed,nextTick,ref,shallowRef,watch,Icon:{},AudioOutput:{},audioLyricIndex,t:x=>x,...env};
  const scope=effectScope();
  t.after(()=>scope.stop());
  return scope.run(()=>compileFunction(code,Object.keys(hooks))(...Object.values(hooks)).setup({},{expose(){},emit(){}}));
}
test('Now playing does not disturb a playing MIDI while browsing. A lyric click explicitly requests audio and then seeks',async t=>{
  const calls=[],selected={id:'local',title:'clip',duration:30};
  const app=reactive({currentId:'midi',isAudio:false,playing:true,curSec:12,seekSec(sec){calls.push(sec);}});
  const audio=reactive({selected,current:null,favs:new Set(),queue:[],library:[selected],
    play(id){calls.push(id);this.current=selected;app.currentId=id;app.isAudio=true;}});
  const ui=component('AudioNow',{useListening:()=>audio,useAppStore:()=>app,
    readLibraryLyrics:async()=>({timed:true,lines:[{sec:2,text:'A'},{sec:10,text:'B'}]}),
  },t);
  await flush();
  assert.equal(ui.at.value,0);
  assert.equal(ui.running.value,false);
  assert.equal(ui.index.value,-1);
  assert.deepEqual(calls,[]);
  await ui.jump(10);
  await flush();
  assert.deepEqual(calls,['local',10]);
  assert.equal(ui.index.value,1);
  app.curSec=3;app.playing=false;
  assert.equal(ui.index.value,0);
  ui.open('queue');
  assert.equal(ui.index.value,0);
});

test('Visual tab reads the media clock, only analyses the owned source and releases its listeners on exit',async t=>{
  const jobs=new Map(),events=[],frames=[];
  let serial=0, totalTaps=0, disposed=0, mount, leave;
  const target={id:'local',title:'sample',channels:2};
  const app=reactive({currentId:'midi',isAudio:false,playing:true,curSec:8});
  const audio=reactive({current:null,selected:target,prefs:{visual:'bars'},savePrefs(){events.push('saved');}});
  const source={};
  let el={currentTime:1.15, paused:false, addEventListener(name){events.push(name);},removeEventListener(name){events.push('-'+name);}};
  const Observer=class{observe(){} disconnect(){}};
  const doc={addEventListener(){},removeEventListener(){},hidden:false,documentElement:{classList:{contains:()=>false}}};
  const flushFrame=()=>{ const [id,fn]=jobs.entries().next().value;jobs.delete(id);fn(); };
  const ui=component('AudioVisual',{useListening:()=>audio,useAppStore:()=>app,
    libraryAudioElement:()=>el,libraryAudioSource:()=>source,
    createPlaybackAnalyser(node){assert.equal(node,source);totalTaps++;
      return {read:time=>({rms:time*.1}),reset(){},dispose(){disposed++;}};},
    createAudioSpectrum:({mode})=>({draw:(_,frame,w,h)=>frames.push({mode,...frame,w,h}),dispose(){}}),
    readLibraryLyrics:async()=>null,loadAudioCover:async()=>'',
    requestAnimationFrame:cb=>{jobs.set(++serial,cb);return serial;},cancelAnimationFrame:id=>jobs.delete(id),
    onMounted:fn=>{mount=fn;},onActivated(){},onDeactivated(){},onBeforeUnmount:fn=>{leave=fn;},
    document:doc,window:{...doc,devicePixelRatio:2,matchMedia:()=>doc},
    MutationObserver:Observer,ResizeObserver:Observer,getComputedStyle:()=>({getPropertyValue:()=>'#4488ff'}),
  },t);
  ui.stage.value={clientWidth:720,clientHeight:450};
  ui.surface.value={getContext:()=>({})};
  mount();
  await flush();
  flushFrame();
  assert.equal(totalTaps,0);
  assert.equal(frames[0].time,0);
  assert.equal(frames[0].w,1440);
  assert.equal(frames[0].h,900);
  app.currentId=target.id;app.isAudio=true;audio.current=target;
  await flush();
  flushFrame();
  assert.equal(totalTaps,1);
  assert.equal(frames.at(-1).time,1.15);
  ui.choose('ring');
  await nextTick();
  flushFrame();
  assert.equal(frames.at(-1).mode,'ring');
  assert.equal(totalTaps,1);
  el={...el,currentTime:1.3}; // A rate change kept the graph but replaced the PCM deck.
  flushFrame();
  assert.equal(totalTaps,2);
  assert.equal(frames.at(-1).time,1.3);
  app.playing=false;
  await nextTick();flushFrame();
  assert.equal(disposed,2);
  assert.equal(jobs.size,0);
  assert.deepEqual(events,['seeking','saved','-seeking','seeking','-seeking']);
  leave();
  assert.equal(disposed,2);
});
test('A drag to a different lyric line suspends following until the user selects it',async t=>{
  const selected={id:'local',title:'clip',duration:30};
  const app=reactive({currentId:'local',isAudio:true,playing:true,curSec:0,seekSec(sec){app.curSec=sec;}});
  const audio=reactive({current:selected,selected,favs:new Set(),queue:[],library:[selected]});
  const ui=component('AudioNow',{useListening:()=>audio,useAppStore:()=>app,
    readLibraryLyrics:async()=>({timed:true,lines:[{sec:0,text:'A'},{sec:10,text:'B'}]}),
  },t);
  await flush();
  ui.list.value={scrollTop:600,clientHeight:200,querySelector:()=>({offsetTop:100,offsetHeight:34})};
  ui.scrolled();
  assert.equal(ui.follow.value,false);
  app.curSec=10;
  await flush();
  assert.equal(ui.list.value.scrollTop,600);
  await ui.jump(0);await flush();
  assert.equal(ui.list.value.scrollTop,17);
  ui.scrolled();
  assert.equal(ui.follow.value,true);
});

test('changing cover or title preserves a manually browsed queue page, shrinking the queue keeps a visible page',async t=>{
  const queue=Array.from({length:68},(_,i)=>({id:'item'+i,duration:10}));
  const app=reactive({currentId:'item0',isAudio:true,playing:true,curSec:2});
  const audio=reactive({current:queue[0],favs:new Set(),queue,library:queue});
  let reads=0;
  const ui=component('AudioNow',{useListening:()=>audio,useAppStore:()=>app,
    readLibraryLyrics:async()=>{reads++;return null;},
  },t);
  await flush();
  ui.open('queue');ui.pageBy(1);
  audio.current={...audio.current,title:'edited',coverVersion:1};
  await flush();
  assert.equal(reads,1);
  assert.equal(ui.follow.value,false);
  assert.equal(ui.page.value[0].id,'item64');
  audio.queue=audio.queue.slice(0,3);
  await flush();
  assert.equal(ui.page.value.length,3);
  assert.equal(ui.offset.value,0);
});

test('switching songs while lyrics load keeps the replacement pending until its own response arrives',async t=>{
  const app=reactive({currentId:'a',isAudio:true,playing:true,curSec:2});
  const audio=reactive({current:{id:'a'},favs:new Set(),queue:[],library:[]});
  const jobs={a:Promise.withResolvers(),b:Promise.withResolvers()};
  const ui=component('AudioNow',{useListening:()=>audio,useAppStore:()=>app,
    readLibraryLyrics:item=>jobs[item.id].promise,
  },t);
  ui.open('lyrics');
  app.currentId='b';audio.current={id:'b'};
  await nextTick();
  jobs.a.resolve({timed:true,lines:[{sec:0,text:'first'}]});
  await flush();
  assert.equal(ui.loading.value,true);
  assert.equal(ui.items.value.length,0);
  jobs.b.resolve({timed:true,lines:[{sec:1,text:'second'}]});
  await flush();
  assert.equal(ui.loading.value,false);
  assert.equal(ui.page.value[0].text,'second');
});
