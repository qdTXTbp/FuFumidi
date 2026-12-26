import test from 'node:test';
import assert from 'node:assert/strict';
import albums from '../src/core/rhythm/albums.js';
import {registerSelection,readSelection,LIBRARY} from '../src/core/rhythm/repertoire.js';
import {albumGroups} from '../src/core/rhythm/library.js';
import {decodeScore} from '../src/core/rhythm/score.js';
import {creditSong,buyTheme,THEME_PRICE} from '../src/core/rhythm/rewards.js';
import {CONCERTS,FIRST_CONCERT,DEFAULT_THEME_SOURCE} from '../src/core/rhythm/concert.js';
import {pageRange,assembleSheets} from '../src/core/score-sheets.js';
import {encodeMidi,parseMidi} from '../src/core/midi.js';
import {executeRecipe} from '../src/core/creation/recipes.js';

test('Built-in albums are self-contained and provide enough unique credit for all themes',async()=>{
  registerSelection(albums,n=>import('../src/core/rhythm/album-parts/batch-'+n+'.js').then(m=>m.default));
  assert.equal(LIBRARY.length,150);
  assert.equal(new Set(LIBRARY.map(r=>r.key)).size,150);
  const groups=albumGroups(LIBRARY);
  assert.equal(groups.length,14);
  assert.equal(groups[0].items.length,19);
  let wallet;
  for(const group of groups){
    assert.ok(group.name);
    assert.ok(group.items.every((r,i,rows)=>!i||r.track>rows[i-1].track));
    for(const row of group.items){
      const m=await decodeScore(await readSelection(row.id),{title:row.title});
      assert.equal(m.key,row.key);
      assert.equal(m.notes.length,row.count);
      const play={summary:{category:'ranked',expected:2,total:2,perfect:1,miss:1},musicKey:m.key,options:{level:'9'}};
      const cleared=creditSong(wallet,play);
      assert.equal(cleared.bonus,120);
      wallet=cleared.wallet;
      assert.equal(creditSong(wallet,play).bonus,0);
    }
  }
  assert.equal(wallet.balance,18000);
  for(let i=0;i<CONCERTS.length;i++)wallet=buyTheme(wallet,i+FIRST_CONCERT);
  assert.ok(!wallet.owned.includes(DEFAULT_THEME_SOURCE));
  assert.equal(wallet.owned.length,25);
  assert.equal(wallet.balance,18000-25*THEME_PRICE);
});

test('Nonconsecutive PDF pages retain source ids, with explicit ties restricted to adjacent pages',()=>{
  assert.deepEqual(pageRange('39–41，61',959),[39,40,41,61]);
  for(const invalid of ['39-42,41','0','1,','1-960','4-1','1a'])assert.throws(()=>pageRange(invalid,959));
  const bytes=encodeMidi([{name:'Piano',ch:0,notes:[{midi:64,ch:0,start:0,end:1920,vel:90}],ccs:[],events:[]}],{division:480});
  const ids=[39,40,41,61];
  const rows=new Map(ids.map(page=>[page,{page,file:1,tie:true,image:String(page),bytes,info:{}}]));
  const result=assembleSheets(rows,ids,'Sheet');
  const notes=parseMidi(result.bytes).tracks.flatMap(t=>t.notes);
  assert.deepEqual(result.info.pageChecks.map(c=>c.page),ids);
  assert.deepEqual(notes.map(n=>[n.start,n.end]),[[0,5760],[5760,7680]]);
  rows.delete(40);
  assert.equal(assembleSheets(rows,ids,'Sheet').info.joined,0);
});

test('Recipe checkpoints survive pause and failure. Explicit reruns reuse only valid predecessors',async()=>{
  const map=new Map(),calls=[];
  const plan=['extract','transcribe','correct','deliver'].map(type=>({type}));
  const cfg={scope:{id:'test'},plan,signal:new AbortController().signal,run:async({type})=>{
    calls.push(type);return new Uint8Array([calls.length]);
  },apply:async()=>{},cache:{get:k=>map.get(k),put:(k,d)=>map.set(k,d)}};
  assert.equal((await executeRecipe({...cfg,pause:()=>true})).paused,true);
  await assert.rejects(executeRecipe({...cfg,apply:async({type})=>{if(type==='correct')throw Error('fail');}}));
  await executeRecipe(cfg);
  assert.deepEqual(calls,['extract','transcribe','correct','correct']);
  await executeRecipe({...cfg,rerun:'transcribe'});
  assert.deepEqual(calls.slice(4),['transcribe','correct']);
  await executeRecipe(cfg);
  assert.equal(calls.length,6);
  plan[0].preset='changed';
  await executeRecipe(cfg);
  assert.equal(calls.length,9);
});
