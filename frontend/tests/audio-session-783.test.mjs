import test from 'node:test';
import assert from 'node:assert/strict';
import {watch,reactive,nextTick} from 'vue';
import {bindLibraryMediaSession} from '../src/core/media-library/session.js';

function start(options={}) {
  const calls=[],handlers=new Map(),events=new Map(),ticks=[];
  class Metadata { constructor(info){Object.assign(this,info);} }
  const session={
    metadata:null,playbackState:'none',
    setActionHandler(name,fn){
      if(name===options.unsupported)throw Error('not supported');
      if(fn)handlers.set(name,fn);else handlers.delete(name);
    },
    setPositionState(info){ticks.push(info);},
  };
  const doc={
    preview:false,querySelector(){return this.preview;},
    addEventListener(name,fn){events.set(name,fn);},
    removeEventListener(name,fn){if(events.get(name)===fn)events.delete(name);},
  };
  const bridge={
    onHotkeysState(fn){bridge.update=fn;return ()=>{delete bridge.update;};},
    async hotkeysGet(){return {active:options.active};},
  };
  const app=reactive({isAudio:true,playing:options.playing??true,view:'music',studioPlaying:false,
    currentId:'a',currentSong:{name:'fallback',audio:{title:'Signal',artist:'Studio',album:'Album',path:'X:/private'}},
    tempo:1.25,totalSec:60,curSec:1.5,source:'a',
    togglePlay(){calls.push('toggle');app.playing=!app.playing;},
    stopPlay(){calls.push('stop');app.playing=false;app.curSec=0;},
    seekSec(sec){calls.push(sec);app.curSec=sec;},
    skip(step){calls.push('skip:'+step);},
  });
  const el={};
  const unbind=bindLibraryMediaSession({app,watch,bridge,session,doc,Metadata,source:()=>app.source,media:()=>el});
  return {app,calls,session,ticks,bridge,handlers,events,doc,el,unbind};
}

test('a selected or restored title never takes over an idle system session before user play',async()=>{
  const {app,calls,session,handlers,events,ticks,unbind}=start({playing:false});
  assert.equal(session.metadata,null);assert.equal(handlers.size,0);
  app.playing=true;await nextTick();
  assert.deepEqual({...session.metadata},{title:'Signal',artist:'Studio',album:'Album'});
  assert.deepEqual(ticks.at(-1),{duration:60,position:1.5,playbackRate:1.25});
  assert.equal(session.playbackState,'playing');
  await handlers.get('play')();await handlers.get('pause')();await handlers.get('pause')();
  assert.deepEqual(calls,['toggle']);assert.equal(session.playbackState,'paused');
  await handlers.get('play')();await handlers.get('previoustrack')();await handlers.get('nexttrack')();
  assert.deepEqual(calls,['toggle','toggle','skip:-1','skip:1']);
  await handlers.get('stop')();assert.equal(session.metadata,null);
  assert.equal(session.playbackState,'none');assert.equal(ticks.at(-1),undefined);
  assert.equal(handlers.size,0);unbind();assert.equal(events.size,0);
});

test('partial Media Session support, clamped seeking and invalid duration leave engine state alone',async()=>{
  const {app,calls,ticks,handlers,unbind}=start({unsupported:'seekforward'});
  assert.equal(handlers.has('seekforward'),false);
  await handlers.get('seekto')({seekTime:NaN});
  await handlers.get('seekto')({seekTime:82});
  await handlers.get('seekbackward')({seekOffset:12});
  await handlers.get('seekbackward')({seekOffset:400});
  assert.deepEqual(calls,[60,48,0]);assert.equal(ticks.at(-1).position,0);
  app.totalSec=Infinity;await nextTick();
  await handlers.get('seekto')({seekTime:1});
  assert.equal(calls.length,3);unbind();
});

test('an active media shortcut is dispatched only by Electron, unrelated accelerators keep system actions',async()=>{
  const {calls,handlers,bridge,unbind}=start({active:{next:'MediaNextTrack',toggle:'Ctrl+Space'}});
  await new Promise(resolve=>setImmediate(resolve));
  await handlers.get('nexttrack')();await handlers.get('previoustrack')();await handlers.get('pause')();
  assert.deepEqual(calls,['skip:-1','toggle']);
  bridge.update({active:{toggle:'MediaPlayPause'}});
  await handlers.get('play')();await handlers.get('nexttrack')();
  assert.deepEqual(calls,['skip:-1','toggle','skip:1']);unbind();
  assert.equal(bridge.update,undefined);
});

test('a delayed callback cannot affect another track, studio, rhythm stage, or MIDI playback',async()=>{
  const {app,session,calls,doc,handlers,unbind}=start();
  const old=handlers.get('nexttrack');
  app.currentId=app.source='b';app.currentSong={name:'B'};await nextTick();
  assert.equal(session.metadata.title,'B');
  await old();assert.equal(calls.length,0);
  doc.preview=true;await handlers.get('pause')();assert.equal(calls.length,0);
  doc.preview=false;
  app.studioPlaying=true;await nextTick();assert.equal(session.metadata,null);
  app.studioPlaying=false;app.view='rhythm';await nextTick();assert.equal(session.metadata,null);
  app.view='music';await nextTick();assert.equal(session.metadata.title,'B');
  app.isAudio=false;await nextTick();assert.equal(session.metadata,null);assert.equal(handlers.size,0);
  unbind();
});

test('preview audio takes precedence, muted wallpaper and the active player do not compete',async()=>{
  const {session,events,el,unbind}=start();
  const preview={isConnected:true};
  events.get('play')({target:el,type:'play'});
  events.get('play')({target:{...preview,muted:true},type:'play'});
  assert.equal(session.metadata.title,'Signal');
  events.get('play')({target:preview,type:'play'});assert.equal(session.metadata,null);
  events.get('pause')({target:preview,type:'pause'});assert.equal(session.metadata.title,'Signal');
  session.metadata={title:'Other'};unbind();assert.equal(session.metadata.title,'Other');
});

test('paused sub-second scrubbing updates position immediately without a ticking second',async()=>{
  const {app,ticks,session,unbind}=start();
  app.playing=false;await nextTick();
  app.curSec=1.9;await nextTick();
  assert.equal(session.playbackState,'paused');
  assert.equal(ticks.at(-1).position,1.9);
  unbind();
});

test('background relative seeks use the media clock once even at non-unit speed',async()=>{
  const {app,el,handlers,calls,ticks,unbind}=start();
  try{
    Object.assign(el,{src:'current',currentSrc:'current',currentTime:32.125});
    app.tempo=1.75;await nextTick();
    assert.deepEqual(ticks.at(-1),{duration:60,position:32.125,playbackRate:1.75});
    await handlers.get('seekforward')({seekOffset:2});
    el.currentTime=34.875;
    await handlers.get('seekbackward')({seekOffset:.5});
    el.currentSrc='previous';el.currentTime=55;
    await handlers.get('seekforward')({seekOffset:1});
    assert.deepEqual(calls,[34.125,34.375,35.375]);
  }finally{unbind();}
});
