import test from 'node:test';
import assert from 'node:assert/strict';
import {measureMap} from '../src/core/measure_map.js';
import {measureAxis} from '../src/core/score-viewport.js';
import {createTimeMap} from '../src/core/media-library/alignment.js';
import {
  edgeIndex, edgePosition, scoreTickAt, clampZoom, pointerRange, keyboardRange, linkedLoop
} from '../src/core/score-gestures.js';

const song={tpb:480,totalTicks:4360,
  sigMap:[{tick:0,num:4,den:4},{tick:1400,num:7,den:8},{tick:3080,num:3,den:4}],
  baseSec:tick=>tick<=1400?tick/1000:1.4+(tick-1400)/800};
const map=measureMap(song);
const box={index:1,geom:{left:800,right:4100,xAt:measureAxis(map.at(1),800,4100,[[1400,1420],[1640,1970],[1880,2960],[2840,3600]])},
  rect:{left:230,width:460}};

test('each engraved tick in a stretched 7/8 bar maps back to itself across DPI and viewport changes',()=>{
  for(const width of [120,406.125,850,2550]){
    const hit={...box,rect:{left:130.33,width}};
    for(let t=1400;t<=3080;t++)assert.equal(scoreTickAt(hit,map.at(1),edgePosition(hit,t)),t);
    assert.equal(scoreTickAt(hit,map.at(1),-10),1400);
    assert.equal(scoreTickAt(hit,map.at(1),5000),3080);
  }
  assert.equal(clampZoom(2.8),1.8);
  assert.equal(clampZoom(.236),.3);
  assert.equal(clampZoom(.456),.46);
});

test('exclusive loop ends stay on the preceding bar across a partial meter, signature and page change',()=>{
  for(const [tick,index] of [[1400,1],[3080,2]]){
    assert.equal(edgeIndex(map,tick,'from'),index);
    assert.equal(edgeIndex(map,tick,'to'),index-1);
    assert.equal(edgeIndex(map,tick+1,'to'),index);
  }
});

test('boundary drag supports bar, beat and tick resolution without mutating the previous selection',()=>{
  const old=Object.freeze({from:0,to:4360});
  const move=(tick,mod)=>pointerRange(old,'from',box,edgePosition(box,tick),map,song,mod);
  assert.deepEqual(move(1885),{from:1400,to:4360});
  assert.deepEqual(move(2520),{from:3080,to:4360});
  assert.deepEqual(move(1885,{shiftKey:true}),{from:1880,to:4360});
  assert.deepEqual(move(1885,{altKey:true}),{from:1885,to:4360});
  assert.deepEqual(pointerRange({from:1400,to:3080},'from',box,900,map,song),{from:1400,to:3080});
  assert.deepEqual(pointerRange({from:1400,to:3080},'to',box,0,map,song),{from:1400,to:3080});
});

test('keyboard edge changes handle clipped last bars, whole bars, fine steps and the crossing guard',()=>{
  const old=Object.freeze({from:1400,to:3080});
  const step=(edge,key,mod)=>keyboardRange(old,edge,map,song,key,mod);
  assert.deepEqual(step('from','ArrowLeft'),{from:0,to:3080});
  assert.deepEqual(step('from','ArrowRight'),old);
  assert.deepEqual(step('to','ArrowLeft'),old);
  assert.deepEqual(step('to','ArrowRight'),{from:1400,to:4360});
  assert.deepEqual(step('to','ArrowLeft',{shiftKey:true}),{from:1400,to:2840});
  assert.deepEqual(step('from','ArrowRight',{altKey:true}),{from:1401,to:3080});
  assert.deepEqual(step('to','End'),{from:1400,to:4360});
  assert.deepEqual(step('from','Home'),{from:0,to:3080});
  assert.equal(step('from','Escape'),null);
});

test('linked loop bounds use the audio clock through tempo and non-linear anchors, no invented out-of-range endpoint',()=>{
  const time=createTimeMap({anchors:[{midiSec:0,audioSec:.2},{midiSec:1.4,audioSec:2},{midiSec:3.5,audioSec:5}],
    audioDuration:5.01,midiDuration:6});
  assert.deepEqual(linkedLoop(song,time,1400,3080),{from:1400,to:3080,a:2,b:5});
  assert.equal(linkedLoop(song,time,1400,4100),null);
  assert.equal(linkedLoop(song,time,50,60),null);
  assert.equal(linkedLoop(song,time,1400,1200),null);
});
