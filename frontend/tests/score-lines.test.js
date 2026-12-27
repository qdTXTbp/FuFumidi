import test from 'node:test';
import assert from 'node:assert/strict';
import {cropBounds} from '../src/core/score-raster.js';
import {assembleSheets, sheetKey} from '../src/core/score-sheets.js';
import {encodeMidi,parseMidi} from '../src/core/midi.js';

test('A drag on the preview maps in either direction to the same rotated page coordinates',()=>{
  const region={x:.90,y:.40,x2:.05,y2:.15};
  assert.deepEqual(cropBounds(region,2000,1000),{sx:100,sy:150,w:1700,h:250});
  assert.deepEqual(cropBounds({x:.05,x2:.9,y:.15,y2:.4},400,200),{sx:20,sy:30,w:340,h:50});
  assert.deepEqual(cropBounds({x:-.1,x2:1.1,y:.1,y2:.25},500,1000),{sx:0,sy:100,w:500,h:150});
  for(const x of [.05,NaN,undefined])assert.throws(()=>cropBounds({...region,x},100,50));
});

test('A trailing measure of rests still delays the next page',()=>{
  const bytes=encodeMidi([{name:'Solo',ch:0,notes:[{midi:64,ch:0,start:0,end:480,vel:86}],ccs:[],events:[]}],{division:480});
  const rows=new Map([1,2].map(page=>[page,{bytes,page,file:1,image:String(page),
    info:{lines:[{start:0,end:3840,notes:1}],pageChecks:[{bars:2}]}}]));
  const starts=()=>parseMidi(assembleSheets(rows,[1,2],'solo').bytes).tracks.flatMap(t=>t.notes.map(n=>n.start));
  assert.deepEqual(starts(),[0,3840]);
  rows.get(1).exact=true;
  assert.deepEqual(starts(),[0,480]);
});

test('Line margin, transposition and engine choices invalidate recognition checkpoints',async()=>{
  const cfg={backend:'notelia',lineMargin:1.6,lineTranspose:0};
  const keys=await Promise.all([{}, {lineMargin:1.8},{lineTranspose:2},{backend:'homr'}]
    .map(patch=>sheetKey('same image',{...cfg,...patch})));
  assert.equal(new Set(keys).size,4);
});
