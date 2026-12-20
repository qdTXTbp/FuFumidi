import { test } from 'node:test';
import assert from 'node:assert/strict';
import {renderSongWithSf2} from '../src/core/sf2render.js';

test('offline conversion places notes and sustain on sample boundaries and serializes shared synth use', async t=>{
  const previous=globalThis.window;
  t.after(()=>{if(previous===undefined) delete globalThis.window;else globalThis.window=previous;});
  const events=[];
  class Synth {
    init() {}
    async loadSFont(){}
    midiProgramChange(){}
    midiSystemReset(){this.position=0;this.play=0;}
    midiNoteOn(){events.push(['on',this.position]);this.play=1;}
    midiNoteOff(){events.push(['off',this.position]);this.play=0;}
    midiControl(ch,cc,value){if(ch===0 && cc===64)events.push(['pedal',this.position,value]);}
    render([left,right]){
      assert.ok(left.length && left.length<=2048);
      this.position+=left.length;
      left.fill(this.play);right.fill(this.play);
    }
  }
  globalThis.window={
    Module:{},__fufumidi_activeSoundfont:'test.sf2',
    fuBridge:{readSoundFont:async()=>new ArrayBuffer(40)},
    JSSynth:{Synthesizer:Synth,waitForReady:async()=>{}},
    OfflineAudioContext:class {
      createBuffer(n,length){
        const channels=Array.from({length:n},()=>new Float32Array(length));
        return {getChannelData:i=>channels[i]};
      }
    }
  };
  const song={baseSec:x=>x/8000,totalSec:.2,tracks:[{ch:0,notes:[
    {midi:60,vel:100,start:333,end:701},{midi:56,vel:40,start:300,end:550,muted:true}
  ],ccs:[{tick:666,ch:0,cc:64,cv:127}]}]};
  const [a,b]=await Promise.all([renderSongWithSf2(song,{rate:8000}),renderSongWithSf2(song,{rate:8000,startSec:.05,endSec:.08})]);
  assert.deepEqual(events,[['on',333],['pedal',666,127],['off',701],['pedal',1600,0],
    ['on',0],['pedal',240,0],['off',240]]);
  assert.equal(a.getChannelData(0)[332],0);
  assert.equal(a.getChannelData(0)[333],1);
  assert.equal(a.getChannelData(1)[701],0);
  assert.equal(b.getChannelData(1)[239],1);
  assert.equal(b.getChannelData(0)[240],0);
  let checks = 0;
  const cancelled = renderSongWithSf2(song, {rate:8000, checkCancelled() {
    if (++checks === 2) throw new DOMException('Stopped','AbortError');
  }});
  const retry = renderSongWithSf2(song, {rate:8000});
  await assert.rejects(cancelled, error => error.name === 'AbortError');
  assert.equal((await retry).getChannelData(0)[333],1);
  assert.equal(checks,2);
});
