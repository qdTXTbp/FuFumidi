import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { makeVoiceIndex, voiceFilter, voiceCards, matchesWork } from '../src/core/voice_discovery.js';

const aliases=createRequire(import.meta.url)('../src/core/hoyo_voice_aliases.json');
const index=makeVoiceIndex(aliases);

test('voice aliases, language variants and game names can be combined',()=>{
  for (const [query,work,character,lang] of [
    ['フリーナ 中配','原神','芙宁娜','中文'],
    ['芙芙 en','原神','Furina','英语'],
    ['Hsr firefly zh','崩坏：星穹铁道','流萤','中文'],
    ['崩三 kiana JP','崩坏3','琪亚娜','日语'],
    ['ＺＺＺ zhu yuan','绝区零','朱鸢',''],
    ['米哈游 リン kr','绝区零','铃','韩语'],
  ]) {
    assert.ok(voiceFilter(query)(index(work,character,lang)),query);
    assert.ok(matchesWork(work,'hoyo'));
  }
  assert.ok(!voiceFilter('en')(index('原神','Furina','中文')));
  assert.ok(!voiceFilter('芙芙')(index('Other','Furina','英语')));
  assert.ok(!matchesWork('Other','hoyo'));
  assert.ok(voiceFilter(' ')(index('Other','A','中文')));
});

test('voice cards prefer installed variants, honor an explicit selection and keep duplicate languages separate',()=>{
  const v={kind:'voice',family:'原神',character:'芙宁娜',source:'collection',sr:48000,version:2};
  const rows=[
    {...v,id:'ja',lang:'日语',state:'ready'}, {...v,id:'zh',lang:'中文'},
    {...v,id:'zh2',lang:'中文'}, {...v,id:'en',lang:'英语',version:1},
    {...v,id:'ko',lang:'韩语',sr:40000}, {...v,id:'alt',lang:'中文',source:'other'},
    {kind:'asset',id:'dependency'},
  ];
  const cards=voiceCards(rows);
  assert.equal(cards.length,6);
  assert.equal(cards[0].item.id,'dependency');
  assert.equal(cards[1].item.id,'ja');
  assert.equal(voiceCards(rows,{[cards[1].key]:'zh'})[1].item.id,'zh');
  assert.deepEqual(cards.flatMap(c=>c.variants.map(v=>v.id)).sort(),rows.map(v=>v.id).sort());
  assert.equal(voiceCards(rows.map(r=>({...r,state:''})))[1].item.id,'zh');
});
