import test from 'node:test';
import assert from 'node:assert/strict';
import {watchOutputRecovery} from '../src/core/media-library/recovery.js';
import {libraryPlayback} from '../src/core/media-library/playback.js';
import {sinkController} from '../src/core/media-library/output.js';

function fixture(t) {
  t.mock.timers.enable({apis:['setTimeout']});
  const f={ctx:new EventTarget(),devices:new EventTarget(),media:new EventTarget(),
    page:new EventTarget(),host:new EventTarget(),playing:true,calls:0,failed:0};
  f.ctx.state='running';
  const stop=watchOutputRecovery({...f,active:()=>f.playing,recover:()=>{f.calls++;return f.work;},notify:()=>f.failed++});
  f.tick=(ms=1200)=>t.mock.timers.tick(ms);
  f.stop=stop;
  f.send=(target,type)=>f[target].dispatchEvent(new Event(type));
  t.after(stop);
  return f;
}

test('hidden/output wake coalesces checks; short suspensions and paused tracks never restart',async t=>{
  const f=fixture(t);
  f.ctx.state='suspended';
  f.send('ctx','statechange');
  f.tick(500);
  f.ctx.state='running';
  f.send('ctx','statechange');
  f.tick();
  assert.equal(f.calls,0);
  f.ctx.state='interrupted';
  f.send('page','resume');
  f.send('host','pageshow');
  f.send('devices','devicechange');
  f.tick(1199);assert.equal(f.calls,0);
  f.tick(1);assert.equal(f.calls,1);
  await Promise.resolve();
  f.send('host','focus');
  f.playing=false;
  f.tick();assert.equal(f.calls,1);
  f.send('page','visibilitychange');
  f.playing=true;f.send('media','play');
  f.tick();assert.equal(f.calls,2);
});

test('a late recovery failure cannot interrupt a replacement song or continue retrying',async t=>{
  const f=fixture(t);
  const {promise,reject}=Promise.withResolvers();
  f.work=promise;f.ctx.state='closed';
  f.send('ctx','statechange');f.tick();
  f.send('devices','devicechange');f.tick();
  assert.equal(f.calls,1);
  f.stop();
  reject(new Error('detached'));
  await Promise.resolve();
  assert.equal(f.failed,0);
  f.send('page','resume');f.tick();
  assert.equal(f.calls,1);
});

test('a second interruption during recovery is checked once, only after the context really ran',async t=>{
  const f=fixture(t),wait=Promise.withResolvers();
  f.work=wait.promise;
  f.ctx.state='suspended';f.send('ctx','statechange');f.tick();
  f.ctx.state='running';f.send('ctx','statechange');
  f.ctx.state='interrupted';f.send('ctx','statechange');
  f.send('host','focus');f.tick();assert.equal(f.calls,1);
  wait.resolve();await Promise.resolve();
  f.tick(1199);assert.equal(f.calls,1);
  f.tick(1);assert.equal(f.calls,2);
  await Promise.resolve();f.tick(12000);
  assert.equal(f.calls,2);assert.equal(f.failed,0);
});

test('a temporarily empty device inventory during sleep cannot erase the selection; a real removal after wake falls back',async()=>{
  const ctx=Object.assign(new EventTarget(),{state:'running',sinkId:'midi',async setSinkId(id){this.sinkId=id;}});
  const devices=new EventTarget();
  let present=true,failed=0;
  devices.enumerateDevices=async()=>present?[{kind:'audiooutput',deviceId:'usb'}]:[];
  const sink=sinkController(ctx,devices,()=>failed++);
  await sink.select('usb');
  for(const reconnected of [true,false]){
    ctx.state='suspended';present=false;
    devices.dispatchEvent(new Event('devicechange'));
    await new Promise(setImmediate);
    assert.equal(failed,0);assert.equal(ctx.sinkId,'usb');
    present=reconnected;ctx.state='running';
    ctx.dispatchEvent(new Event('statechange'));
    await new Promise(setImmediate);
    assert.equal(ctx.sinkId,reconnected?'usb':'');
  }
  assert.equal(failed,1);
  await sink.restore();
  assert.equal(ctx.sinkId,'midi');
});

test('sink reset on resume reapplies only the selected local output; MIDI restore wins a late device event',async()=>{
  const devices=new EventTarget(),calls=[];
  const ctx={sinkId:'midi',state:'running',async setSinkId(id){calls.push(id);this.sinkId=id;}};
  devices.enumerateDevices=async()=>[{kind:'audiooutput',deviceId:'portable'}];
  const sink=sinkController(ctx,devices,()=>assert.fail('device still present'));
  await sink.select('portable');
  ctx.sinkId='';
  devices.dispatchEvent(new Event('devicechange'));
  await new Promise(setImmediate);
  assert.equal(ctx.sinkId,'portable');
  ctx.sinkId='';
  devices.dispatchEvent(new Event('devicechange'));
  await sink.restore();
  await new Promise(setImmediate);
  assert.deepEqual(calls,['portable','portable','midi']);
});

test('a rapid audio / MIDI / audio switch preserves MIDI routing through an unfinished restore',async()=>{
  const gate=Promise.withResolvers(),started=Promise.withResolvers();
  const ctx={sinkId:'midi',state:'running',async setSinkId(id){
    if(id==='midi'){started.resolve();await gate.promise;}
    this.sinkId=id;
  }};
  const sink=sinkController(ctx);
  await sink.select('speakers');
  const previous=sink.restore();
  await started.promise;
  const next=sink.select('headphones');
  gate.resolve();
  await Promise.all([previous,next]);
  assert.equal(ctx.sinkId,'headphones');
  await sink.restore();
  assert.equal(ctx.sinkId,'midi');
  ctx.sinkId='external-midi';
  await sink.select('speakers');
  await sink.restore();
  assert.equal(ctx.sinkId,'external-midi');
});

test('sleep can reset the output without a devicechange and older enumerations must not override a reconnect',async()=>{
  const page=new EventTarget(),host=new EventTarget(),devices=new EventTarget(),ctx=new EventTarget();
  const calls=[],slow=Promise.withResolvers();
  Object.assign(ctx,{state:'running',sinkId:'midi',async setSinkId(id){calls.push(id);this.sinkId=id;}});
  const sink=sinkController(ctx,devices,()=>calls.push('fallback'),{page,host});
  await sink.select('usb');
  ctx.sinkId='';ctx.state='suspended';
  page.dispatchEvent(new Event('resume'));
  await new Promise(setImmediate);
  assert.equal(ctx.sinkId,'');
  ctx.state='running';
  ctx.dispatchEvent(new Event('statechange'));
  host.dispatchEvent(new Event('pageshow'));
  await new Promise(setImmediate);
  assert.equal(ctx.sinkId,'usb');
  devices.enumerateDevices=()=>slow.promise;
  devices.dispatchEvent(new Event('devicechange'));
  devices.enumerateDevices=async()=>[{kind:'audiooutput',deviceId:'usb'}];
  devices.dispatchEvent(new Event('devicechange'));
  await new Promise(setImmediate);
  slow.resolve([]);
  await new Promise(setImmediate);
  assert.equal(ctx.sinkId,'usb');
  await sink.restore();
  host.dispatchEvent(new Event('focus'));
  page.dispatchEvent(new Event('resume'));
  await new Promise(setImmediate);
  assert.deepEqual(calls,['usb','usb','midi']);
});

const noop=()=>{};
function graphFixture(){
  const sources=new Map();
  const node=()=>({
    links:new Set(),gain:{setValueAtTime:noop,cancelScheduledValues:noop,setTargetAtTime:noop},
    connect(to){this.links.add(to);return to;},
    disconnect(to){if(to)this.links.delete(to);else this.links.clear();},
  });
  const ctx=Object.assign(new EventTarget(),{state:'running',sampleRate:48000,currentTime:0,destination:node(),
    createGain:node,createChannelSplitter:node,createChannelMerger:node,
    createMediaElementSource(el){
      assert(!sources.has(el),'MediaElementSource can only be constructed once');
      const source=node();sources.set(el,source);return source;
    }});
  return {ctx,node,sources};
}

test('a preloaded local song never plays through the current graph, even when queue changes during I/O',async t=>{
  const calls=[],released=[];
  let next='b',player;
  const {ctx,node,sources}=graphFixture();
  const old=globalThis.Audio;
  globalThis.Audio=class extends EventTarget {
    paused=true;currentTime=10;duration=12;playbackRate=1;
    set src(url){this.url=url;this.oncanplay?.();}
    pause(){this.paused=true;}
    play(){this.paused=false;this.dispatchEvent(new Event('play'));}
    removeAttribute(){this.url='';}
    load(){}
  };
  t.after(()=>{if(old)globalThis.Audio=old;else delete globalThis.Audio;});
  const api={open(id){const ticket=Promise.withResolvers();calls.push(ticket);return ticket.promise;},
    async close(url){released.push(url);},async cancel(){}};
  const playback=libraryPlayback({ctx,synth:{master:node()},api,prefs:()=>({gapless:true}),
    lookup:id=>({id,mime:'audio/ogg'}),nextId:()=>next,media:()=>player,tempo:()=>1,volume:()=>1,
    status:noop,row:()=>({mime:'audio/ogg'}),active:()=>!player.paused,recover:noop});
  const active=()=>[...sources].filter(([el,n])=>n.links.has(playback.input)&&!el.paused).map(([el])=>el.url);
  const mount=async(el,url)=>{
    player=el;el.src=url;playback.mount(url,false);await playback.apply();el.play();
  };
  const first=new Audio();
  await mount(first,'fufu-media:a');
  const pending=playback.warm();next='c';playback.refresh();
  assert.equal(calls.length,2);
  calls[0].resolve({url:'fufu-media:b'});calls[1].resolve({url:'fufu-media:c'});
  await pending;
  assert.deepEqual(released,['fufu-media:b']);
  assert.equal(playback.claim('b'),null);
  const ready=playback.claim('c');
  assert(ready.el.paused);assert(!sources.has(ready.el));
  assert.deepEqual(active(),['fufu-media:a']);
  playback.reset(false);assert.deepEqual(active(),[]);first.pause();
  await mount(ready.el,ready.url);
  assert.deepEqual(active(),['fufu-media:c']);
  for(let i=0;i<20;i++){
    playback.reset(false);player.pause();
    const url='fufu-media:q'+i;
    await mount(i%2?ready.el:first,url);
    assert.deepEqual(active(),[url]);
  }
  playback.dispose();
  assert.equal(sources.size,2);
  assert.deepEqual(active(),[]);
});

test('a speed change replaces PCM at its exact clock position, and a stale play error cannot stop the next source',async t=>{
  const {ctx,node,sources}=graphFixture();
  const uri='fufu-media://library/'+'a'.repeat(48);
  const frames=8*ctx.sampleRate;
  const row={id:'a',mime:'audio/wav',codec:'pcm_s16le',sampleRate:ctx.sampleRate,channels:1,size:44+frames*2};
  // No media or sound device is opened. Serve only the requested silent ranges.
  t.mock.method(globalThis,'fetch',async(url,{headers})=>{
    assert.equal(url,uri);
    const [,start,end]=/^bytes=(\d+)-(\d+)$/.exec(headers.Range);
    const bytes=Buffer.alloc(Number(end)-Number(start)+1);
    if(start==='0'){
      bytes.write('RIFF');bytes.writeUInt32LE(row.size-8,4);bytes.write('WAVEfmt ',8);
      bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);
      bytes.writeUInt32LE(ctx.sampleRate,24);bytes.writeUInt32LE(ctx.sampleRate*2,28);
      bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);
      bytes.write('data',36);bytes.writeUInt32LE(frames*2,40);
    }
    return new Response(bytes,{status:206,headers:{'content-length':String(bytes.length)}});
  });
  const live=new Set(),failed=Promise.withResolvers();
  ctx.createBuffer=(_,length)=>({getChannelData:()=>new Float32Array(length)});
  ctx.createBufferSource=()=>Object.assign(node(),{start(){live.add(this);},stop(){live.delete(this);}});
  let rate=1,errors=0;
  const el=Object.assign(new EventTarget(),{
    src:uri,currentTime:4,paused:true,duration:8,playbackRate:1,
    removeAttribute(){this.src='';},load:noop,pause(){this.paused=true;},
    play(){this.paused=false;return failed.promise;},
  });
  const playback=libraryPlayback({ctx,synth:{master:node()},row:()=>row,prefs:()=>({gapless:true}),
    media:()=>el,tempo:()=>rate,volume:()=>1,nextId:()=>null,clock:noop,status:noop,
    active:()=>true,recover:noop,notify:()=>errors++});
  t.after(()=>playback.dispose());
  playback.mount(uri,false);
  await playback.apply();
  assert.ok(playback.pcm());
  await playback.current().play();
  assert.ok(live.size>0);
  assert.ok(!sources.get(el).links.has(playback.input));
  ctx.currentTime=.73;
  const position=playback.current().currentTime;
  assert.ok(Math.abs(position-4.7)<1e-9);
  rate=1.75;
  await playback.apply();
  assert.equal(live.size,0);
  assert.equal(playback.current(),el);
  assert.equal(el.currentTime,position);
  assert.equal(el.playbackRate,rate);
  assert.ok(sources.get(el).links.has(playback.input));
  playback.reset(false);
  el.src='fufu-media:replacement';
  playback.mount(el.src,false);
  await playback.apply();
  failed.reject(new Error('late native decoder error'));
  await new Promise(setImmediate);
  assert.equal(errors,0);
});
