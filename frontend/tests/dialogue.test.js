import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultSteps, dialogueBatch, dialogueTrackName, languageOf, lineLimit, referenceValid, selectionOf,
  splitDialogue, takeFor, textLimit, usesSteps } from '../src/core/dialogue.js';

const row=(text,checked=true)=>({text,checked});
test('Dialogue inserts use readable, short track names, independently of the cache path',()=>{
  assert.equal(dialogueTrackName('台词',[row('先听一遍节拍。'),row('开始')]),'台词 · 先听一遍节拍.wav');
  assert.equal(dialogueTrackName('台词',[row('  你好 / 世界?  ')]),'台词 · 你好 世界.wav');
  assert.equal(dialogueTrackName('台词',[]),'台词.wav');
  assert.equal(dialogueTrackName('台词',[row('a'.repeat(15)+'😀!!b')]),'台词 · '+'a'.repeat(15)+'😀….wav');
});
const audio=(id,key,durationMs=1000)=>({id,key,durationMs});

test('script import preserves lines and punctuation, including mixed decimal numbers',()=>{
  assert.deepEqual(splitDialogue(' 早。\r\n \n晚。   \r测试  '),['早。','晚。','测试']);
  assert.deepEqual(splitDialogue('“3.14。” どうですか？！ Good. Next…',true),['“3.14。”','どうですか？！','Good.','Next…']);
  assert.deepEqual(splitDialogue('   ',true),[]);
  assert.deepEqual(splitDialogue('早。晚。',false),['早。晚。']);
});

test('do not silently truncate pasted dialogue or break a supplementary character',()=>{
  const text='甲'.repeat(textLimit-1)+'🦉'+'乙'.repeat(600);
  const lines=splitDialogue(text);
  assert.equal(lines.join(''),text);
  assert.equal(lines[1][0]+lines[1][1],'🦉');
  assert.ok(lines.every(x=>x.length>0&&x.length<=textLimit));
  assert.equal(splitDialogue('字。'.repeat(lineLimit),true).length,lineLimit);
  assert.throws(()=>splitDialogue('字。'.repeat(lineLimit+1),true),/LINE_LIMIT/);
  assert.throws(()=>splitDialogue('row\n'.repeat(lineLimit+1)),/LINE_LIMIT/);
});

test('reference length and engine controls obey their model boundaries',()=>{
  for(const durationMs of [3000,5500,10000])assert.ok(referenceValid({key:'x',durationMs}));
  for(const durationMs of [2999,10001,NaN,Infinity,null])assert.ok(!referenceValid({key:'x',durationMs}));
  assert.ok(!referenceValid({durationMs:3500}));
  for(const v of ['v2','v2Pro','v2ProPlus'])assert.equal(usesSteps(v),false);
  for(const v of ['v4','v5dev','v5turbo'])assert.equal(usesSteps(v),true);
  assert.equal(defaultSteps('v5turbo'),4);
  assert.equal(defaultSteps('v4'),32);
  assert.deepEqual(['ja-JP','jp','zh_CN','英语','粤语','ko','auto',''].map(languageOf),
    ['ja','ja','zh','en','yue','ko','auto','zh']);
});

test('batch payload is detached, trimmed and does not cross the IPC line limits',()=>{
  const rows=[row('  hello '),row(' 你好 ')];
  const batch=dialogueBatch(rows,'job','A','en');
  assert.deepEqual(batch.lines,[{id:'job_0',text:'hello'},{id:'job_1',text:'你好'}]);
  for(const input of [[],Array.from({length:101},()=>row('ok'))])assert.throws(()=>dialogueBatch(input,'job'),/LINE_LIMIT/);
  for(const text of ['  ','x'.repeat(301)])assert.throws(()=>dialogueBatch([row(text)],'job'),/LINE_LENGTH/);
  rows[0].text='changed';
  assert.equal(batch.lines[0].text,'hello');
  assert.equal(batch.accept(audio('job_0','old')),null);
  assert.equal(takeFor(rows[0]),null);
});

test('out-of-order progress, callback replay and stale jobs do not reorder or replace takes',()=>{
  const rows=[row('A'),row('B'),row('C')];
  const batch=dialogueBatch(rows,'first','One','zh');
  for(const i of [2,0,1])batch.accept(audio('first_'+i,'a'+i,600+i*100));
  assert.equal(batch.pending.size,0);
  assert.equal(batch.accept(audio('first_1','bad')),null);
  assert.equal(batch.completed.size,3);
  const retry=dialogueBatch([rows[1]],'second','Two','en');
  assert.equal(retry.accept(audio('first_1','bad')),null);
  assert.equal(retry.accept(audio('second_0','',400)),null);
  assert.equal(retry.accept(audio('second_0','noise',NaN)),null);
  assert.equal(retry.accept(audio('second_0','noise',0)),null);
  assert.equal(takeFor(rows[1]).key,'a1');
  assert.deepEqual(retry.accept(audio('second_0','new',1500)),{discard:'a1'});
  assert.deepEqual(rows.map(x=>x.take.speaker),['One','Two','One']);
  const selection=selectionOf(rows,450);
  assert.equal(selection.canSave,true);
  assert.equal(selection.durationMs,3800);
  assert.deepEqual(selection.keys,['a0','new','a2']);
});

test('a partial cancellation retains unprocessed takes and avoids exporting stale audio',()=>{
  const rows=[row('one'),row('two'),row('three'),row('  ')];
  const active=rows.slice(0,3);
  const first=dialogueBatch(active,'old','One','zh');
  first.lines.forEach(({id},i)=>first.accept(audio(id,'take'+i)));
  const next=dialogueBatch(active,'new','Two','ko');
  next.accept(audio('new_0','v2'));
  assert.deepEqual(selectionOf(rows,0).keys,['v2','take1','take2']);
  rows[1].text='modified';
  assert.equal(selectionOf(rows,0).canSave,false);
  assert.deepEqual(selectionOf(rows,0).keys,[]);
  rows[1].checked=false;
  assert.deepEqual(selectionOf(rows,5000).keys,['v2','take2']);
  assert.equal(selectionOf(rows,5000).durationMs,7000);
  for(const gap of [-1,5001,1.2,NaN,''])assert.equal(selectionOf(rows,gap).canSave,false);
  rows[0].checked=false;
  assert.equal(selectionOf(rows,123).durationMs,1000);
  rows[2].checked=false;
  assert.equal(selectionOf(rows,0).canSave,false);
});
