import test from 'node:test';
import assert from 'node:assert/strict';
import {confirmModelDownload} from '../src/core/model-terms.js';

test('terms are scoped to a single choice, including cancellation and retry',async()=>{
  const prompts=[], replies=[false, true, undefined, true];
  const app={confirmDialog:async c=>{prompts.push(c);return replies.shift();}};
  const item={id:'tsumugi_chords',termsRequired:true,name:'Source',note:'CC BY-NC 4.0',homepage:'https://example.org/authors'};
  const t=x=>x;
  assert.equal(await confirmModelDownload(app,{id:'dettato'},t),true);
  assert.equal(prompts.length,0);
  assert.equal(await confirmModelDownload(app,item,t),false);
  assert.equal(await confirmModelDownload(app,item,t),true);
  assert.equal(await confirmModelDownload(app,item,t),false);
  assert.match(prompts[0].msg,/CC BY-NC 4.0\nhttps:\/\/example.org\/authors/);
  assert.equal(await confirmModelDownload(app,{id:'gsv_voice_a'},t),true);
  assert.equal(prompts.length,4);
});
