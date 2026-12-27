import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { computed, ref } from 'vue';
import { compareRegion, previewWindow } from '../src/core/cover_takes.js';
import { changedRegions, localAudioURL, peakPath, phraseRange, phraseSource, playableRegion, timelineSources } from '../src/core/cover_timeline.js';

import { referenceId, referencesFrom, searchVoices } from '../src/core/cover_references.js';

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
test('references retain independent phrases, remove invalid or remote paths and restore the selected recording', () => {
  const path = 'D:/歌手/voice.WAV';
  const whole = {path,label:'full'};
  const first = {path,label:'first',start:1.5,end:3};
  const second = {path,label:'second',start:7,end:9};
  const older = referencesFrom([whole,{...whole,path:'d:\\歌手\\voice.wav'}]);
  assert.deepEqual(older.items,[whole]);
  assert.equal(older.active,referenceId(whole));
  const items = [whole,first,second,{...first,label:'duplicate'},
    {path:'https://external',label:'remote'}, {...first,end:17}, {...first,start:-.01},
    {...second,end:null}, {...second,path:'//host/name'}, null];
  const saved = referencesFrom({items,active:referenceId(second)});
  assert.equal(saved.active,referenceId(second));
  assert.deepEqual(saved.items,[whole,first,second]);
  assert.equal(referencesFrom({items,active:'stale'}).active,referenceId(whole));
  assert.deepEqual(referencesFrom(null),{items:[],active:''});
  assert.equal(referencesFrom(Array.from({length:17},(_,i)=>({...whole,path:path+i}))).items.length,12);
});
test('search supports multiple metadata terms, keeps unavailable models last and never reorders the native picker', () => {
  const list = [
    {id:'missing',name:'Lost',ready:false}, {id:'a',name:'Alice',arch:'v2',ready:true},
    {id:'b',name:'Jun',arch:'v2',note:'soft',ready:true},
  ];
  assert.deepEqual(searchVoices(list,'',['missing','b']).map(s=>s.id),['b','a','missing']);
  assert.deepEqual(searchVoices(list,'  V2   SOFT  ',[]),[list[2]]);
  assert.deepEqual(searchVoices(list,'not present',[]),[]);
  assert.deepEqual(list.map(s=>s.id),['missing','a','b']);
});
test('A/B phrase audition requires matching coverage and prefers isolated vocals over a mix', () => {
  const list = timelineSources(project);
  const range = {start:30,end:34};
  assert.equal(phraseSource(list,range).id,'vocals');
  assert.equal(phraseSource(list,range,true).id,'dry');
  assert.equal(phraseSource(list.filter(s=>s.id!=='vocals'),range).id,'source');
  assert.equal(phraseSource(list,{start:32,end:40},true),null);
  assert.equal(phraseSource(list,{start:30,end:30},true),null);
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
