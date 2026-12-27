import test from 'node:test';
import assert from 'node:assert/strict';
import { calibrationTaps, limitOffset, outputTime, rounds, signed, suggestion } from '../src/core/rhythm/calibration.js';
import { deviceOffsetKey } from '../src/core/rhythm/input.js';
import { settings } from '../src/core/rhythm/chart.js';
import { feel } from '../src/core/rhythm/feel.js';
import { MusicClock } from '../src/core/rhythm/audio.js';
import { visualTime } from '../src/core/rhythm/stage-art.js';

const delays=[-450,-250,0,250,450];
function simulate(index,offset,guess,jitter=[0],omit=[]){
  const m=calibrationTaps(index,guess);
  assert.equal(m.pulses.length,rounds[index].count);
  for(const [i,ms] of m.pulses.entries()){
    if(omit.includes(i))continue;
    const delta=offset+jitter[i%jitter.length];
    const tap=ms+delta;
    assert.ok(tap>0&&tap<m.end);
    assert.equal(m.tap(tap),delta);
    assert.equal(m.tap(tap+13),undefined);
  }
  return m.estimate();
}
test('three passes keep the signed input delay with early and late jitter, skipped taps and key bounce',()=>{
  for(const ms of delays){
    const coarse=simulate(0,ms,0,[8,-10,13,-5,0,-9],[1]);
    assert.ok(coarse.stable);
    const slow=simulate(1,ms,coarse.value,[-11,10,0,8,-6,0],[0,7]);
    const fast=simulate(2,ms,coarse.value,[-2,14,-8,7,0,-10],[3,11]);
    assert.equal(slow.total,10);
    assert.equal(fast.valid,10);
    assert.ok(slow.mad<=10&&fast.mad<=10);
    assert.ok(Math.abs(suggestion(slow,fast)-ms)<=4);
  }
});
test('a trial estimates raw delay even if a different device left the opposite offset',()=>{
  for(const ms of [-500,...delays,500]){
    for(const draft of [-500,...delays,500]){
      const trial=simulate(3,ms,draft,[6,-4,0,0,-8,3],[0]);
      assert.ok(trial.stable);
      assert.equal(trial.value,ms);
      assert.equal(trial.value-draft,ms-draft);
    }
  }
});
test('unstable rounds, too few taps and disagreements cannot produce a saved recommendation',()=>{
  const m=calibrationTaps(1,0);
  for(const at of [NaN,Infinity,-1,m.pulses[0]-270,m.end])assert.equal(m.tap(at),undefined);
  assert.equal(m.estimate().total,0);
  const short=simulate(1,40,45,[0],[2,4,6,8,10]);
  const noisy=simulate(2,40,40,[-83,83]);
  const good=simulate(2,40,40);
  const outlier=simulate(1,40,40,[0,0,0,180]);
  assert.equal(outlier.valid,9);
  assert.equal(suggestion(outlier,good),40);
  assert.equal(suggestion(short,good),null);
  assert.equal(suggestion(good,noisy),null);
  assert.equal(suggestion(good,simulate(1,61,40)),null);
  assert.equal(suggestion(good,simulate(1,60,40)),50);
  assert.equal(suggestion(null,good),null);
});
test('output timestamp accounts for event dispatch delay once, stale or unavailable samples fall back',()=>{
  const now=25000,ctx={currentTime:10,getOutputTimestamp:()=>({contextTime:9.8,performanceTime:24950})};
  const live=outputTime(ctx,now,24975);
  assert.ok(live.synced);
  assert.ok(Math.abs(live.seconds-9.825)<1e-9);
  for(const pair of [null,{contextTime:9.4,performanceTime:24500},{contextTime:11,performanceTime:now},
    {contextTime:0,performanceTime:0},{contextTime:8,performanceTime:now}]){
    ctx.getOutputTimestamp=()=>pair;
    assert.deepEqual(outputTime(ctx,now,24975),{seconds:9.975,synced:false});
  }
  ctx.getOutputTimestamp=()=>{throw Error('sink reset');};
  assert.deepEqual(outputTime(ctx,now,now+800),{seconds:10,synced:false});
  assert.deepEqual(outputTime(ctx,now,now-900),{seconds:9.5,synced:false});
});
test('visual offset is independent of judgement, wall-clock milliseconds scale once at each playback speed',()=>{
  for(const speed of [.5,1,2])for(const offset of delays)for(const visual of [-300,0,300]){
    const o=settings({offset,speed});
    const clock={o,feel:feel({visual}),audibleAt:()=>4000+offset*speed};
    const now=MusicClock.prototype.stamp.call(clock);
    assert.equal(now,4000);
    const drawing=visualTime({now,options:o},{inputOffset:offset,feel:clock.feel});
    assert.equal(drawing,clock.audibleAt()+visual*speed);
    assert.equal(clock.feel.visual,visual);
    assert.equal(o.offset,offset);
  }
  assert.equal(limitOffset(-550),-500);
  assert.equal(limitOffset('500.9'),500);
  assert.equal(signed(.25),'0 ms');
  assert.equal(signed(-250),'-250 ms');
  assert.equal(signed(450),'+450 ms');
});
test('input, speaker and latency mode select separate calibration profiles',()=>{
  const devices=[['keyboard',''],['midi','first'],['midi','second'],['pad','first'],['pointer',''],['touch','']];
  const keys=new Set();
  for(const [device,id] of devices)for(const output of ['','speaker-a','speaker-b'])for(const interactive of [true,false]){
    keys.add(deviceOffsetKey(device,id,output,interactive));
  }
  assert.equal(keys.size,devices.length*3*2);
});
