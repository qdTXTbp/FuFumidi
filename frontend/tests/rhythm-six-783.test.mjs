import assert from 'node:assert/strict';
import test from 'node:test';
import {LANES, settings, blankChart, chartIssues, chartHash, autoChart} from '../src/core/rhythm/chart.js';
import {Session, validateReplay} from '../src/core/rhythm/session.js';
import {laneCount, matchesLaneSpec} from '../src/core/rhythm/six.js';
import {KEY_PRESETS, validKeys, remapKeys, keyboardEvent, midiEvent, padEvents} from '../src/core/rhythm/input.js';
import {surfaceScale,surfaceSize} from '../src/core/rhythm/surface-scale.js';

test('six keys only, including implicit old charts and replay import',async()=>{
  const music={key:'f'.repeat(64)+'.0',sequence:0,title:'QA',length:3000,notes:[]};
  const ready=blankChart(music,'fall');
  assert.equal(LANES,6);
  assert.equal(laneCount(ready),6);
  assert.ok(matchesLaneSpec(ready));
  assert.ok(matchesLaneSpec(settings()));
  assert.ok(!matchesLaneSpec({...ready,algorithm:1}));
  assert.throws(()=>settings({lanes:4}),/invalidChart/);
  await assert.rejects(autoChart(music,{lanes:4}),/invalidChart/);
  for (const lanes of [4,undefined,null,5,'6',7]) {
    const chart={...ready,lanes};
    assert.equal(laneCount(chart),0);
    assert.ok(!matchesLaneSpec(chart));
    assert.ok(chartIssues(chart,music).length);
    assert.throws(()=>new Session(music,chart,{}),/invalidChart/);
    assert.throws(()=>validateReplay({options:{lanes}}),/badReplay/);
    await assert.rejects(chartHash(chart),/invalidChart/);
  }
});
test('no retired keyboard or controller profile is reachable',()=>{
  assert.deepEqual(Object.keys(KEY_PRESETS),['6']);
  for(const map of KEY_PRESETS[6]){
    assert.ok(validKeys(map,6));
    assert.deepEqual(map.map(k=>keyboardEvent(k,true,{keys:map}).lane),[0,1,2,3,4,5]);
  }
  const bad=KEY_PRESETS[6][0].slice(0,4);
  assert.equal(remapKeys(bad,0,'KeyT'),null);
  assert.equal(keyboardEvent(bad[0],true,{keys:bad}),null);
  assert.equal(midiEvent({type:'on',midi:60},4),null);
  assert.throws(()=>padEvents([],[],[],false,0,4),/invalidChart/);
  for(let pitch=0;pitch<128;pitch++){
    const result=midiEvent({type:'on',midi:pitch,ch:0,vel:73});
    assert.equal(result.lane,Math.floor(pitch%12/2));
    assert.equal(result.velocity,73);
  }
});
test('DPI, portrait and resized surfaces stay bounded without moving logical hit coordinates',()=>{
  assert.deepEqual(surfaceSize(1440,900,1.35),{w:1728,h:1080});
  for(const [w,h] of [[1280,720],[3840,2160],[900,2400],[721,931],[2560,1440],[1920,1080],[1536,1536],[1,1]]){
    for(const ratio of [.5,1,1.25,1.65,2,3]){
      const dim=surfaceSize(w,h,ratio);
      assert.ok(Math.min(dim.w,dim.h)<=1080);
      assert.ok(Math.max(dim.w,dim.h)<=1920);
      const scale=surfaceScale(w,h,ratio);
      assert.ok(Math.abs(w*scale-dim.w)<=1&&Math.abs(h*scale-dim.h)<=1);
    }
  }
});
