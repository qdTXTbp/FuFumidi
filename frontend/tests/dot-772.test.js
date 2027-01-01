import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {DOT_ATLAS,DOT_COUNTS,DOT_FRAME,dotFrame} from '../src/core/dot-motion.js';
import {TOPICS,dotSearch,dotAction,dotSuggestions} from '../src/core/dot-guide.js';
import {createDotClock,dotSeat} from '../src/core/rhythm/dot-actor.js';
import ai from '../../main/ai-generate.js';

test('Dot uses the supplied 74 poses without touching empty cells',()=>{
  const bytes=readFileSync(new URL(DOT_ATLAS));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),'36bde3986d74737cf19f40b855ae2c907aab3c0f4462b39ad7a31d7444ae56ee');
  assert.equal(bytes.readUInt32BE(16),DOT_FRAME.cols*DOT_FRAME.width);
  assert.equal(bytes.readUInt32BE(20),DOT_FRAME.rows*DOT_FRAME.height);
  const poses=new Set();
  for(const name of ['idle','wave','left','right','jump','waiting','conduct','review','failed','look','bow']){
    for(let i=0;i<3500;i+=31){
      const {row,col}=dotFrame(name,i,{direction:i*.5});
      assert.ok(col>=0&&col<DOT_COUNTS[row]);
      poses.add(row+':'+col);
    }
  }
  assert.equal(poses.size,74);
  assert.deepEqual(dotFrame('conduct',1210,{reduce:true}),{row:0,col:0,delay:0});
});

test('Dot uses music time, waits, missed hits, 12-combo milestones and score cues',()=>{
  const pose=createDotClock();
  const sim={now:-800,start:0,show:{actor:'idle'},stats:{combo:0},music:{bars:[{at:0,beat:500}]},next:{at:280}};
  assert.equal(pose(sim).row,3);
  sim.now=100;assert.equal(pose(sim).row,7);
  sim.now=110;sim.last={at:109,points:0};assert.equal(pose(sim).row,5);
  sim.now=1200;sim.stats.combo=12;sim.last={at:1199,points:1};assert.equal(pose(sim).row,4);
  sim.waiting=true;assert.equal(pose(sim).row,6);
  sim.waiting=false;sim.now=3800;sim.actorAt=3600;sim.show.actor='wave';
  assert.equal(pose(sim).row,3);
  assert.equal(pose(sim,true).row,0);
  assert.equal(dotSeat(720,530,680),null);
  for(const [w,h] of [[1024,690],[1440,900],[1920,1080]]){
    const seat=dotSeat(w,h,w*.70);
    assert.ok(seat&&seat.x+seat.height*.39<=w*.15+.1);
  }
});

test('Local assistant routes only whitelisted actions and supports three languages',()=>{
  for(const [q,id] of [['如何把音频转成 MIDI？','transcribe'],['如何识谱','omr'],['怎么写歌','generate'],['配置 AI 接口','ai'],['清理缓存','storage'],['soundfonts','fonts'],['楽譜認識','omr'],['低配显卡','gpu'],['音游谱面','rhythm']])
    assert.equal(dotSearch(q)[0],id,q);
  assert.equal(dotSearch('paint')[0],undefined);
  assert.equal(dotSuggestions('transcode','score')[0],'omr');
  const app={ui:{},setView(view){this.view=view;},syncHash(tab){this.tab=tab;}},tasks={};
  assert.equal(dotAction('__proto__',app,tasks),false);
  assert.equal(dotAction('https://example.invalid',app,tasks),false);
  for (const id of Object.keys(TOPICS))if(id!=='import')assert.ok(dotAction(id,app,tasks),id);
  assert.equal(dotAction('storage',app,tasks),true);
  assert.deepEqual([app.view,app.tab],['resources','storage']);
  assert.equal(tasks.openAssistant,true);
});

function setup(){
  const handlers={},settings={'ai.enabled':true,'ai.provider_cmd':'@platform','ai.source':'manual','ai.model':'test-only','ai.endpoint':'https://example.invalid/chat'};
  const sender=new EventEmitter();
  sender.mainFrame={};
  const event={sender,senderFrame:sender.mainFrame};
  ai.registerAiIpc({ipcMain:{handle:(id,fn)=>{handlers[id]=fn;}},readSettings:()=>settings});
  const request={confirmed:true,revision:handlers['ai:status']().revision,text:'How to import?'};
  return {settings,handlers,event,request};
}

test('Question help rejects a missing consent, stale revision, subframe or command endpoint without fetching',async t=>{
  const {handlers:h,event:e,settings,request:r}=setup();
  const fetch=t.mock.method(globalThis,'fetch',()=>assert.fail('unexpected network'));
  assert.equal((await h['ai:help'](e,{...r,confirmed:false})).code,'confirm');
  assert.equal((await h['ai:help']({...e,senderFrame:{}},r)).code,'confirm');
  assert.equal((await h['ai:help'](e,{...r,text:'x'.repeat(1601)})).code,'bad-request');
  settings['ai.model']='different';assert.equal((await h['ai:help'](e,r)).code,'confirm');
  settings['ai.provider_cmd']='@midi-api';assert.equal((await h['ai:help'](e,r)).code,'bad-kind');
  settings['ai.enabled']=false;assert.equal((await h['ai:help'](e,r)).code,'disabled');
  assert.equal(fetch.mock.callCount(),0);
});

test('Dot sends just one question plus generic guide, no history or paths, no redirection, plain text reply',async t=>{
  const {handlers:h,event:e,request:r}=setup();
  let body,signal;
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    body=JSON.parse(opts.body);signal=opts.signal;
    assert.equal(url.origin,'https://example.invalid');
    assert.equal(opts.redirect,'error');
    return Response.json({choices:[{message:{content:'<img onerror="x">text'}}]});
  });
  const answer=await h['ai:help'](e,{...r,history:['not attached'],file:'private.mid',audioToken:'do not include'});
  assert.equal(answer.text,'<img onerror="x">text');
  assert.equal(body.messages.length,2);
  assert.deepEqual(body.messages[1],{role:'user',content:r.text});
  assert.doesNotMatch(JSON.stringify(body),/private\.mid|not attached|do not include/);
  assert.ok(!signal.aborted);assert.equal(e.sender.listenerCount('destroyed'),0);
});
test('Dot has sender-bound cancellation independent of the MIDI queue',async t=>{
  const {handlers:h,event:e,request:r}=setup();
  t.mock.method(globalThis,'fetch',async (_url,{signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(Error('abort')),{once:true});
  }));
  const inflight=h['ai:help'](e,r);
  assert.equal((await h['ai:help'](e,r)).code,'busy');
  assert.equal(h['ai:help-cancel']({sender:{}}),false);
  assert.equal(h['ai:cancel'](e),false);
  assert.equal(h['ai:help-cancel'](e),true);
  assert.equal((await inflight).code,'cancelled');
  assert.equal(h['ai:help-cancel'](e),false);
  assert.equal(e.sender.listenerCount('destroyed'),0);
});

test('Dot 可引导并路由到 ACE 本机作曲模块',()=>{
  assert.equal(dotSearch('ACE 本机作曲')[0],'ace');
  assert.equal(dotSearch('怎么写歌')[0],'generate','不抢占原「写歌 → AI 创作助手」意图');
  assert.ok(dotSuggestions('transcode','compose').includes('ace'));
  const app={ui:{},setView(view){this.view=view;},syncHash(tab){this.tab=tab;}},tasks={};
  assert.equal(dotAction('ace',app,tasks),true);
  assert.equal(app.view,'transcode');
  assert.equal(app.tab,'compose');
});
