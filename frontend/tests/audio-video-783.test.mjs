import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audioVideoWindow,mediaPosition,signalPages,videoPreview,visualId,videoRoute } from '../src/core/media-library/audio-video.js';
import { linkedClock } from '../src/core/media-library/pairing.js';
import { videoClockFor } from '../src/core/viz/video-clock.js';
import { decodeErrorMessage } from '../src/core/media-library/decode-errors.js';
const row={id:'source',duration:5400,startSec:397};
const song={totalSec:12,secToTick:t=>t*100};
const record={audioId:row.id,offsetSec:.6,anchors:[{audioSec:1,midiSec:1},{audioSec:6,midiSec:5},{audioSec:9,midiSec:9}]};

test('navigation requests identify local rows, never paths or a substitute MIDI',()=>{
  const item={...row,path:'private',title:'private'};
  assert.deepEqual(videoRoute(item),{path:'/transcode',query:{tab:'convert',audio:'source'}});
  assert.deepEqual(videoRoute(item,true).query,{tab:'convert',audio:'source',linked:'1'});
  assert.equal(visualId('orchestra'),'bars');
  assert.equal(visualId('sleeve'),'sleeve');
});
test('nonzero start, speed and piecewise mapping use the same media timestamp, without adding the cue twice',()=>{
  const map=linkedClock(record,song,row.duration);
  const win=audioVideoWindow(row,1.6,11.6,1.25,map);
  assert.equal(win.seconds,8);
  assert.equal(videoClockFor(win,60).frames,480);
  assert.deepEqual(win.mux,{localAudio:{id:'source',startSec:1.6,rate:1.25}});
  assert.equal(win.at(0).tick,100);assert.equal(win.at(4).tick,500);
  assert.ok(Math.abs(win.at(6.4).tick-900)<1e-5);
  assert.deepEqual(win.at(2),mediaPosition(map,win.audioTime(2)));
  assert.ok(win.at(8).time<11.6);
});
test('no synthetic notes before the intro, in the tail, or during unlinked audio',()=>{
  const map=linkedClock(record,song,row.duration);
  const win=audioVideoWindow(row,0,row.duration,1,map);
  assert.equal(win.at(.1).tick,null);assert.equal(win.at(540).outside,true);
  const audio=audioVideoWindow(row,0,2,1);
  assert.deepEqual(audio.at(.25),{time:.25,sec:.25,tick:0,outside:false});
  assert.equal(videoClockFor(audio,60).frames,120);
});
test('range, speed, source and stale identity checks',()=>{
  for(const args of [[row,-1,3],[row,2,2],[row,5,5401],[row,1,4,0],[row,2,5,4.1],[row,1,4,NaN],[{...row,legacy:true},1,4],[row,1,4,1,{record:{audioId:'x'}}]])
    assert.throws(()=>audioVideoWindow(...args),/AUDIO_RANGE/);
});
const rows=(start,n,hz)=>Array.from({length:Math.ceil(n*hz)},(_,i)=>({time:start+i/hz,bands:[i/hz+start]}));
test('spectrum is keyed by absolute source time, paged and bounded through long random seeks',async()=>{
  const calls=[];
  const windows=signalPages({async frames(id,start,n,hz){calls.push([id,start,n,hz]);return rows(start,n,hz)}},row,120);
  for(let i=0;i<720;i++)await windows.ensure(5+i/60);
  assert.equal(calls.length,4);assert.ok(calls.every(([,t,n])=>t>=0 && n<=6));
  assert.equal(windows.read(1),null);
  const point=await windows.ensure(4);assert.equal(point.history.length,60);
  assert.ok(Math.abs(point.history[59][0]-2-1/30)<1e-6);
  assert.equal((await windows.ensure(5174.5)).time,5174.5);
  assert.ok((await windows.ensure(5400)).history.length===60);
  windows.dispose();assert.equal(windows.read(4),null);
  await assert.rejects(windows.ensure(0),{name:'AbortError'});
});
test('same-page frame requests coalesce, scrubbing discards stale seeks and never overlaps IPC work',async()=>{
  let resolve;const calls=[];
  const windows=signalPages({async frames(_,t,n,hz){
    calls.push(t);
    if(!t)await new Promise(r=>{resolve=r;});
    return rows(t,n,hz);
  }},row);
  const a=windows.ensure(0),b=windows.ensure(1);
  const stale=assert.rejects(windows.ensure(7),{name:'AbortError'});
  const last=windows.ensure(23);
  assert.deepEqual(calls,[0]);resolve();
  assert.equal((await a).time,0);assert.equal((await b).time,1);
  await stale;assert.equal((await last).time,23);assert.deepEqual(calls,[0,18]);
});
test('broken or short input does not silently loop a frozen frame',async()=>{
  const broken=signalPages({frames:async()=>({error:'AUDIO_CHANGED'})},row);
  await assert.rejects(broken.ensure(3),/AUDIO_CHANGED/);
  const short=signalPages({frames:async()=>rows(0,1,60)},row);
  await assert.rejects(short.ensure(2),/AUDIO_RANGE/);
});
test('separate local video preview lease retries unsupported native codecs once and releases both URLs',async()=>{
  const closed=[],requests=[];
  const api={async open(id,force,slot){requests.push([id,force,slot]);return {url:force?'good':'bad',decoded:force}},
    async close(url){closed.push(url)}};
  const p=videoPreview(api,()=>({pause(){},removeAttribute(){},load(){},set src(url){
    if(url==='bad')return this.onerror();this.onloadedmetadata();this.oncanplay();
  }}));
  const el=await p.prepare('source',11.2,1.5);
  assert.equal(el.currentTime,11.2);assert.equal(el.playbackRate,1.5);assert.equal(el.preservesPitch,true);
  p.close();p.close();assert.deepEqual(closed,['bad','good']);
  assert.deepEqual(requests,[['source',false,'video'],['source',true,'video']]);
});
test('cancelling a preview during a slow decode never starts it later',async()=>{
  const done=[];let finish;
  const p=videoPreview({open:()=>new Promise(resolve=>{finish=resolve}),async close(id){done.push(id)},async cancel(key){done.push(key)}},()=>assert.fail());
  const setup=p.prepare('a',0,1);p.close();finish({url:'late'});
  await assert.rejects(setup,{name:'AbortError'});assert.deepEqual(done,['video','late']);
});
test('a failed video fallback releases the native ticket and offers an actionable local decoding message',async()=>{
  for(const error of ['AUDIO_LONG','AUDIO_CACHE','AUDIO_SPACE','ENOSPC']){
    const closed=[];
    const bridge={
      async open(id,force,slot){assert.equal(slot,'video');return force?{error}:{url:'native'};},
      async close(url){closed.push(url);},
    };
    const preview=videoPreview(bridge,()=>({pause(){},removeAttribute(){},load(){},set src(url){this.onerror();}}));
    await assert.rejects(preview.prepare('a',1,1),err=>{
      assert.equal(err.message,error);
      assert.match(decodeErrorMessage(err,key=>key),error==='AUDIO_LONG'?/FLAC.*分段/:/缓存.*磁盘/);
      return true;
    });
    preview.close();
    assert.deepEqual(closed,['native']);
  }
});
