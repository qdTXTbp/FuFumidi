import test from 'node:test';
import assert from 'node:assert/strict';
import {createPinia,setActivePinia} from 'pinia';
import {createStudio,studioDocument,readStudio} from '../src/core/studio_project.js';
const storage = new Map();
globalThis.localStorage = {getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)};
globalThis.window = { localStorage };
const {useAppStore} = await import('../src/stores/app.ts');
const {usePlaylistStore} = await import('../src/stores/playlist.ts');
test('10000 tracks: repeated search respects scope, tag changes and rename',()=>{
  setActivePinia(createPinia());
  const app=useAppStore(), pl=usePlaylistStore();
  pl.activePlaylistId='all';
  app.songs=Array.from({length:10001},(_,i)=>({name:'Piano 曲目 '+i,id:'s'+i,studioOnly:i===10000}));
  assert.equal(app.queueSongs.length,10000);
  pl.search='PIANO';
  assert.equal(app.queueSongs.length,10000);
  const t=performance.now();
  for(let i=0;i<100;i++){
    pl.search='曲目 '+(9900+i);
    assert.equal(app.queueSongs.length,1);
    assert.equal(app.queueSongs[0].id,'s'+(9900+i));
  }
  console.log('100 search queries ms',performance.now()-t);
  app.songs[9999].name='Another song';
  assert.equal(app.queueSongs.length,0);
  app.setSongTags('s9999',{artist:'Astra',album:'春天',tags:['Live']});
  for(const q of [' ＡＳＴＲＡ ','春天','live']){
    pl.search=q;
    assert.equal(app.queueSongs[0]?.id,'s9999');
  }
  app.setSongTags('s9999',{tags:[]});
  assert.equal(app.queueSongs.length,0);
  pl.search='piano';
  pl.favorites=['s1','s9999'];
  pl.activePlaylistId='favorites';
  assert.deepEqual(app.queueSongs.map(s=>s.id),['s1']);
});
test('60000 notes survive two project saves and reopens',()=>{
  const {song}=createStudio('stress','keys');
  song.tracks[0].notes=Array.from({length:60000},(_,i)=>({midi:36+i%48,ch:0,vel:1+i%127,start:i*60,end:i*60+48}));
  const reopen=s=>readStudio(JSON.parse(JSON.stringify(studioDocument(s)))).song;
  const out=reopen(reopen(song));
  assert.equal(out.tracks[0].uid,song.tracks[0].uid);
  assert.equal(out.tracks[0].notes.length,60000);
  for(const [i,n] of out.tracks[0].notes.entries()){
    for(const k of ['start','end','midi','vel','ch']) assert.equal(n[k],song.tracks[0].notes[i][k]);
  }
});
