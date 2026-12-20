import {test} from 'node:test';
import assert from 'node:assert/strict';
import {playVoice} from '../src/core/synth.js';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

test('offline audio host can bundle synth without a const assignment', async () => {
  await build({entryPoints:[fileURLToPath(new URL('../src/core/synth.js',import.meta.url))],
    bundle:true,write:false,format:'esm',logLevel:'silent'});
});
test('invalid and late note-offs release without scheduling nonfinite times',()=>{
  for(const end of [undefined,Infinity,-Infinity,NaN,-2,3.4]){
    const ramps=[], stops=[];
    const record=(v,t)=>ramps.push([v,t]);
    const ctx={currentTime:3,
      createGain:()=>({connect(){},gain:{setValueAtTime:record,linearRampToValueAtTime:record,exponentialRampToValueAtTime:record}}),
      createOscillator:()=>({connect(){},frequency:{},start(){},stop(t){stops.push(t)}})};
    playVoice(ctx,-1,64,90,'organ',{},end,[]);
    const off=Number.isFinite(end)?Math.max(3.02,end):3.6;
    assert.deepEqual(ramps.at(-1),[.0001,off+.07]);
    assert.ok(ramps.every(([v,t])=>Number.isFinite(v)&&Number.isFinite(t)&&t>=3));
    assert.equal(stops.length,4);
    assert.ok(stops.every(t=>Number.isFinite(t)&&t>=off));
  }
});
