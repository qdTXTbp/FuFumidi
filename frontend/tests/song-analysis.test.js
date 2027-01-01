import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSong, maxPolyphony } from '../src/core/analysis.js';
import { drawOnsets, packAnalysis, summarizeSong, unpackAnalysis } from '../src/core/song-analysis.js';
import { analyzeForView } from '../src/core/song-analysis-view.js';

function songOf(n) {
  const notes=Array.from({length:n},(_,i)=>({start:i*35,end:i*35+70,midi:55+i%18,vel:i%128,ch:i%17===0?9:undefined}));
  return {tpb:480,totalSec:n/18,totalTicks:35*n+35,sigMap:[{tick:0,num:3,den:4},{tick:2880,num:5,den:8}],
    tracks:[{isDrum:false,ch:2,notes},{isDrum:true,ch:9,notes:[{midi:42,start:25,end:55,vel:93}]}],
    audio:{data:new Uint8Array(256)},baseSec:x=>x/960};
}

test('worker snapshot is transferable without media and matches direct statistics',async()=>{
  const song=songOf(6104);
  const packet=await packAnalysis(song);
  assert.equal('audio' in packet,false);
  const copy=structuredClone(packet,{transfer:packet.tracks.map(tr=>tr.values.buffer)});
  assert.equal(packet.tracks[0].values.byteLength,0);
  const stats=summarizeSong(unpackAnalysis(copy));
  assert.deepEqual(stats,summarizeSong(song));
  const baseline=analyzeSong(song);
  assert.equal(stats.stats.offCount,baseline.off.length);
  assert.equal(stats.stats.off,undefined);
  assert.equal(stats.stats.onsets.length,6105);
  assert.equal(stats.stats.maxP,3); // two pitches and the 25–55 drum hit
  assert.equal(song.tracks[0].notes.length,6104);
});

test('long ticks and tied releases survive large-array scan', async()=>{
  const song=songOf(5300);
  for(const n of song.tracks[0].notes){n.start+=2**33;n.end+=2**33;}
  const copy=unpackAnalysis(await packAnalysis(song));
  assert.equal(copy.tracks[0].notes.at(-1).end,song.tracks[0].notes.at(-1).end);
  assert.equal(maxPolyphony(copy.tracks[0].notes),2);
  assert.equal(maxPolyphony(Array.from({length:4096},(_,i)=>({start:i,end:i+1}))),1);
});

test('sorted onsets map through tempo changes and saturate only coincident pixels',()=>{
  const ticks=Float64Array.from([0,0,10,20,20,21,37,44,50,60,80]);
  const sec=x=>x<=30?x/10:3+(x-30)/5;
  for(const width of [1,8,100,3500]){
    const result=new Map(), expected=new Map();
    for(const t of ticks){
      const x=Math.round(sec(t)/9*width);
      if(x<width)expected.set(x,(expected.get(x)||0)+1);
    }
    drawOnsets(ticks,sec,9,width,(x,count)=>result.set(x,count));
    assert.deepEqual(result,expected);
  }
});

test('leaving the page terminates in-flight analysis and suppresses stale completion',async()=>{
  const s=songOf(4500), c=new AbortController();
  let terminated=0, posted=0;
  const pending=analyzeForView(s,c.signal,()=>({
    terminate(){++terminated;},
    postMessage(){++posted;c.abort();this.onmessage({data:{stats:{all:-1}}});}
  }));
  assert.equal(await pending,null);
  assert.equal(terminated,1);
  assert.equal(posted,1);
  assert.equal(await analyzeForView(s,c.signal,()=>assert.fail()),null);
});

test('small scores avoid worker startup, settled workers release resources',async()=>{
  const signal=new AbortController().signal;
  assert.equal((await analyzeForView(songOf(20),signal,()=>assert.fail())).stats.all,21);
  let terminated=false;
  const result=await analyzeForView(songOf(4400),signal,()=>({
    postMessage(packet){this.onmessage({data:summarizeSong(unpackAnalysis(packet))});},
    terminate(){terminated=true;}
  }));
  assert.equal(result.stats.all,4401);
  assert.ok(terminated);
});
