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

test('a preloaded local song never plays through the current graph, even when queue changes during I/O',async t=>{
  const calls=[],released=[],sources=new Map();
  let next='b',player;
  const noop=()=>{};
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
