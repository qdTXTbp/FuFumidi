import test from 'node:test';
import assert from 'node:assert/strict';
import {smartItems,smartRule,smartCount} from '../src/core/media-library/smart.js';

const songs=[
  {id:'b',title:'音频 10',artist:'A',tags:'试验，生活',duration:140},
  {id:'c',title:'音频 2',artist:'a',tags:'试验室',duration:140},
  {id:'a',title:'音频 10',artist:'Ａ',tags:'试验',duration:100},
];
const base={version:1,field:'artist',compare:'exact',value:'a',direction:'asc',order:'title'};
const list=(rule,s=songs,favs=new Set(),stats={})=>{
  const restored=smartRule(JSON.parse(JSON.stringify({...base,...rule})));
  const rows=smartItems(restored,s,favs,stats);
  assert.equal(rows.length,smartCount(restored,s,favs,stats));
  return rows.map(x=>x.id);
};
test('A smart list keeps only its typed criteria, never a cached list of songs or an untrusted key',()=>{
  assert.deepEqual(smartRule({...base,songIds:['unexpected'],path:'private'}),{...base,liked:false});
  for(const invalid of [{field:'__proto__'},{version:2},{value:' '},{field:'c',value:0.4,compare:'min'},
    {field:'duration',value:'0',compare:'max'},{order:'path'},{direction:'reverse'}]){
    assert.equal(smartRule({...base,...invalid}),null);
    assert.deepEqual(list(invalid),[]);
  }
});
test('Tags are exact by token, normalised text rules are live and equal titles stay distinct',()=>{
  assert.deepEqual(list({}),['c','a','b']);
  assert.deepEqual(list({direction:'desc'}),['a','b','c']);
  assert.deepEqual(list({field:'tags',value:'试验'}),['a','b']);
  assert.deepEqual(list({field:'tags',value:'试验',compare:'contains'}),['c','a','b']);
  assert.deepEqual(list({},[...songs,{...songs[2],id:'d'}]),['c','a','b','d']);
  assert.deepEqual(list({},[{...songs[0],artist:''}]),[]);
  assert.deepEqual(songs.map(x=>x.id),['b','c','a']);
});
test('Favorite and play count filters respond to stat and ID membership changes, including never played',()=>{
  const favs=new Set(['a','c']),stats={b:{c:9,last:1},a:{c:2,last:2}};
  const ids=rule=>list(rule,songs,favs,stats);
  assert.deepEqual(ids({field:'favorites',order:'duration'}),['a','c']);
  assert.deepEqual(ids({field:'duration',compare:'min',value:140,liked:true}),['c']);
  favs.add('b');
  assert.deepEqual(ids({field:'duration',compare:'min',value:140,liked:true}),['c','b']);
  assert.deepEqual(ids({field:'c',compare:'max',value:0}),['c']);
  stats.c={c:4,last:3};
  assert.deepEqual(ids({field:'c',compare:'min',value:2,order:'c'}),['a','c','b']);
  assert.deepEqual(ids({field:'c',compare:'min',value:2,order:'last',direction:'desc'}),['c','a','b']);
});
test('10k current library entries produce stable unique results without touching manual ordering',()=>{
  const many=Array.from({length:10000},(_,i)=>({id:String(i),artist:i%5?'a':'b',title:'same'}));
  const ids=list({},many);
  assert.equal(ids.length,8000);
  assert.equal(new Set(ids).size,8000);
  assert.deepEqual(ids,list({},[...many].reverse()));
});
