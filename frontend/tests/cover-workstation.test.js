import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { computed, ref } from 'vue';
import { compareRegion, previewWindow } from '../src/core/cover_takes.js';
import { changedRegions, localAudioURL, peakPath, phraseRange, playableRegion, timelineSources } from '../src/core/cover_timeline.js';

const project = {
  recording:'D:/song.wav', lead:'D:/lead.wav', backing:'D:/back.wav', duration:65,
  result:{out:'D:/take.wav', dry:'D:/dry.wav', info:{seconds:4,preview_start:30}},
  previous:{out:'D:/prev.wav', info:{seconds:2,preview_start:30}},
};
test('preview occupies its original interval and never substitutes a stale reference', () => {
  const tracks = timelineSources(project);
  assert.deepEqual(tracks.map(t => t.id),['source','vocals','dry','instrumental','out','previous']);
  const region = {start:31,end:44};
  assert.deepEqual(playableRegion(tracks[1],region),region);
  assert.deepEqual(playableRegion(tracks[2],region),{start:31,end:34});
  assert.deepEqual(playableRegion(tracks[5],region),{start:31,end:32});
  assert.equal(tracks[5].offset,-30);
  assert.deepEqual(timelineSources({...project,obsolete:true}).map(t=>t.id),['source','vocals','instrumental']);
  assert.deepEqual(timelineSources({recording:'D:/voice.wav',result:{dry:'dry',out:'dry'}}).map(t=>t.id),
    ['source','dry']);
});
test('range normalization, guard rails, optional short previews, safe local URLs', () => {
  assert.deepEqual(phraseRange(4.2,1.18,4),{start:1.18,end:4});
  assert.deepEqual(phraseRange(.05,.11,4),{start:.05,end:.05});
  assert.equal(phraseRange(2,NaN,4),null);
  assert.equal(peakPath([0,NaN,2]),'M2 3v94');
  assert.equal(previewWindow(30,32,1.2).seconds,1.2);
  assert.equal(previewWindow(30,32,3.2).seconds,2);
  for (const value of [16,0,-1,Infinity,NaN]) assert.equal(previewWindow(30,32,value),null);
  for (const path of ['https://untrusted','//host/take.wav','relative.wav','file:///a.wav'])
    assert.equal(localAudioURL(path),'');
  assert.equal(localAudioURL('D:/a #?%.wav'),'file:///D:/a%20%23%3F%25.wav');
});
test('mix-only changes, removed regions and a single voice correction are distinguished', () => {
  const rows = [{start:1,end:2,model:'a'},{start:3,end:4,model:'b'}];
  const setup = {voice:'voice',mix:'mix',rows:rows.map(x=>JSON.stringify(x))};
  assert.deepEqual(changedRegions('voice',rows,'other',setup),{base:false,changed:[],mix:true});
  assert.deepEqual(changedRegions('voice',rows.slice(0,1),'mix',setup),{base:true,changed:[],mix:false});
  rows[1].model = 'c';
  assert.deepEqual(changedRegions('voice',rows,'mix',setup).changed,[1]);
});
test('switching while playing preserves the exact song time, including inside an A/B loop', async () => {
  const source = readFileSync(new URL('../src/components/CoverCompare.vue',import.meta.url),'utf8');
  const code = source.slice(source.indexOf('const waveformSources ='),source.indexOf('onBeforeUnmount(release)'));
  const players = [];
  let frame;
  const view = runInNewContext(code+'\n({position,setStart,setEnd,play,change,seek,selected})',{
    computed,ref,compareRegion,playableRegion,timelineSources,localAudioURL,URL,
    props:{...project,followPosition:true},emit:()=>{},t:k=>k,
    requestAnimationFrame:fn=>{frame=fn;return 1;},cancelAnimationFrame:()=>{},
    Audio:class {
      constructor(path){this.path=path;players.push(this);}
      pause(){this.stopped=true;}
      play(){this.stopped=false;return Promise.resolve();}
    },
  });
  view.position.value=31;view.setStart();
  view.position.value=33;view.setEnd();
  await view.play();
  assert.equal(players[0].currentTime,1);
  players[0].currentTime=1.74;
  view.change('source');
  assert.equal(players[0].stopped,true);
  assert.equal(players[1].currentTime,31.74);
  await new Promise(resolve=>setImmediate(resolve));
  players[1].currentTime=33;
  frame();
  assert.equal(players[1].currentTime,31);
  view.change('dry');
  assert.equal(players[2].currentTime,1);
  view.seek({target:{value:'51'}});
  assert.equal(players[1].currentTime,51);
  assert.equal(view.selected.value,'source');
});
