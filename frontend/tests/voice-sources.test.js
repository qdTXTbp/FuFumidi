import test from 'node:test';
import assert from 'node:assert/strict';
import { indexVoiceSources, pageSize, validSourceURL, voiceSourcePage } from '../src/core/voice_sources.js';

const series={kind:'series',name:'Example Studio',source:'One',version:'v2/v4',lang:'zh',keywords:'测试 集合'};
const voice={kind:'voices',name:'青空',source:'Two',version:'V2 Pro Plus',lang:'ja',keywords:'Aozora',pack:'voice_c01',license:'CC BY'};
const index={kind:'indexes',name:'目录',source:'One',version:'v2Pro+',lang:'ja'};
const items=[series,voice,index].map(x=>Object.freeze({...x,url:'https://example.invalid/'}));
const catalog=indexVoiceSources(items,{series:'作品',voices:'角色',indexes:'索引'});
const matches=options=>voiceSourcePage(catalog,options).rows.map(x=>x.row);

test('mixed source queries normalize width, punctuation, aliases, licenses and translated kind labels',()=>{
  assert.deepEqual(matches({query:'青　ＡＯＺＯＲＡ 角色'}),[items[1]]);
  assert.deepEqual(matches({query:'cc by voice-c01'}),[items[1]]);
  assert.deepEqual(matches({query:'示例'}),[]);
  assert.deepEqual(matches({query:'测试 one'}),[items[0]]);
  assert.deepEqual(matches({kind:'voices',query:'one'}),[]);
  assert.deepEqual(matches({query:'   '}),items);
  assert.equal(matches({kind:'indexes'})[0],items[2]);
});
test('version selection is exact, deduplicates alternate spellings and accepts several releases per series',()=>{
  assert.deepEqual(catalog.versions.map(x=>x.key),['v2','v2proplus','v4']);
  assert.deepEqual(matches({version:'V2'}),[items[0]]);
  assert.deepEqual(matches({version:'v4'}),[items[0]]);
  assert.deepEqual(matches({version:'V2Pro+'}),[items[1],items[2]]);
  assert.deepEqual(matches({query:'v2pro+',kind:'voices'}),[items[1]]);
  assert.deepEqual(matches({version:'v2ProPlus',kind:'indexes',query:'One ja'}),[items[2]]);
});
test('pagination retains order and clamps on catalog changes',()=>{
  const many=Array.from({length:pageSize*2+1},(_,i)=>({...series,name:'Source '+i}));
  const all=indexVoiceSources(many);
  const page=n=>voiceSourcePage(all,{page:n});
  assert.equal(page(0).current,1);
  assert.equal(page(999).current,3);
  assert.equal(page(2).rows.length,pageSize);
  assert.deepEqual([1,2,3].flatMap(n=>page(n).rows.map(r=>r.row)),many);
  const none=voiceSourcePage(all,{query:'unknown',page:3});
  assert.equal(none.current,1);assert.equal(none.total,0);assert.deepEqual(none.rows,[]);
  assert.equal(indexVoiceSources([null,{},series]).items.length,1);
});
test('only web source pages are offered, with original URL and package identity preserved',()=>{
  for(const url of ['file:///local','javascript:alert(1)','https://name@test.example/','//example.invalid','https://','https://a.test/\n',null]){
    assert.ok(!validSourceURL(url));
  }
  const url='https://example.invalid/下载?search=a%20b#v1';
  const source={...voice,url};
  const result=indexVoiceSources([source]).items[0];
  assert.ok(result.link);
  assert.equal(result.row,source);
  assert.equal(source.url,url);
});
