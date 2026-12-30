import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { setImmediate as flush } from 'node:timers/promises';
import { computed, effectScope, nextTick, reactive, ref, shallowRef, watch } from 'vue';
import { compileScript, compileStyle, parse } from 'vue/compiler-sfc';
import * as metadata from '../src/core/media-library/metadata.js';

const { parseAudioLyrics, audioLyricIndex, audioLabelPatch, createAudioCoverPool, vAudioCover } = metadata;

test('LRC offsets, multi-stamps, translations, word tags and instrumental gaps', () => {
  const {timed,lines} = parseAudioLyrics('\uFEFF[ti:Test]\r\n[00:05.05][00:01.2] <00:01.2>A\n' +
    '[00:01:200]甲\n[00:01.20]A\n[00:02.000]\n[00:03]B\n[offset:+100]');
  assert.equal(timed,true);
  assert.deepEqual(lines,[
    {sec:1.1,text:'A\n甲'}, {sec:1.9,text:''}, {sec:2.9,text:'B'}, {sec:4.95,text:'A'},
  ]);
  assert.deepEqual([0,1.099,1.1,1.9,2.9,5,3,1.7,NaN].map(s => audioLyricIndex(lines,s)),
    [-1,-1,0,-1,2,3,2,0,-1]);
  assert.deepEqual(parseAudioLyrics('[offset:-250]\n[00:00]X').lines,[{sec:.25,text:'X'}]);
});

test('CUE track lyrics have a local origin and exclude both adjacent tracks', () => {
  const row={startSec:1.001,duration:2};
  const {lines}=parseAudioLyrics('[00:01]first\n[00:01.001]start\n[00:03]last\n[00:03.001]next',row);
  assert.deepEqual(lines,[{sec:0,text:'start'},{sec:1.999,text:'last'}]);
  assert.deepEqual(parseAudioLyrics('[00:00]X\n[00:12]Y',{startSec:1,endSec:12}).lines,[]);
  assert.deepEqual(parseAudioLyrics('[00:00.1]X\n[offset:125]').lines,[{sec:0,text:'X'}]);
});

test('Plain embedded lyrics have no invented seek targets, malformed files stay bounded', () => {
  const plain=parseAudioLyrics('[ar:UNKNOWN]\r\n文字\r\n第二行');
  assert.deepEqual(plain,{timed:false,lines:[{sec:null,text:'文字'},{sec:null,text:'第二行'}]});
  assert.equal(audioLyricIndex(plain.lines,30),-1);
  assert.equal(parseAudioLyrics('[00:70]invalid').timed,false);
  assert.deepEqual(parseAudioLyrics(null).lines,[]);
  assert.equal(parseAudioLyrics('[ar:'.repeat(30000)).lines.length,1);
  const long = Array.from({length:18000},(_,i) => '['+Math.floor(i/60)+':'+i%60+']x').join('\n');
  const {lines}=parseAudioLyrics(long);
  assert.equal(lines.length,16000);
  assert.equal(audioLyricIndex(lines,15982.5),15982);
  assert.equal(audioLyricIndex(lines,3.1),3);
});

test('Only changed display fields go to the index. No path, artwork or media metadata escapes', () => {
  const row=Object.freeze({title:'A',artist:'X',trackNumber:2,path:'local',size:12});
  assert.deepEqual(audioLabelPatch(row,{title:' A ',artist:'Y\nZ',trackNumber:'2',path:'other',size:333,
    cover:'bad',id:'bad',write:true,year:'2026',tags:' test '}),{artist:'Y Z',year:'2026',tags:'test'});
  assert.deepEqual(audioLabelPatch(row,{trackNumber:''}),{trackNumber:0});
  assert.deepEqual(audioLabelPatch(row,{trackNumber:999999,genre:'x'.repeat(400)}),{trackNumber:99999,genre:'x'.repeat(300)});
});

const data='data:image/jpeg;base64,dGVzdA==';
const art=(id,coverVersion=0)=>({id,embedded:true,coverVersion});
test('Artwork reads coalesce, honor visibility and limit decoder concurrency', async () => {
  const seen=[],waiting=[];
  const pool=createAudioCoverPool(async id => {
    seen.push(id);
    return new Promise(resolve => waiting.push(() => resolve({data})));
  },{concurrency:1});
  let visible=true;
  const a=pool.load(art('a'));
  const b=pool.load(art('b'),()=>visible);
  const c=pool.load(art('c'),()=>visible);
  const c2=pool.load(art('c'));
  visible=false;
  assert.equal(c,c2);
  assert.deepEqual(seen,['a']);
  waiting.shift()();
  assert.equal(await a,data);
  assert.equal(await b,'');
  assert.deepEqual(seen,['a','c']);
  waiting.shift()();
  assert.equal(await c2,data);
  assert.equal(await pool.load({id:'d'}),'');
  assert.deepEqual(seen,['a','c']);
});

test('Artwork eviction respects both caps, custom cover version and failed reads', async () => {
  const seen=[];
  const read=async id=>{ seen.push(id);return {data}; };
  for (const options of [{limit:2},{bytes:data.length*4}]) {
    seen.length=0;
    const pool=createAudioCoverPool(read,options);
    for(const id of ['a','b','a','c','a','b']) await pool.load(art(id));
    assert.deepEqual(seen,['a','b','c','b']);
    await pool.load(art('b',1));
    await pool.load(art('b',1));
    await pool.load({...art('b',1),mtimeMs:2});
    assert.equal(seen.length,6);
  }
  const answers=[null,{error:'offline'},{data:'https://example.invalid/no'},{data:'data:image/svg+xml;base64,QQ=='},{data}];
  const pool=createAudioCoverPool(async()=>{ const value=answers.shift(); if(!value) throw Error('offline');return value; });
  for(let i=0;i<4;i++) assert.equal(await pool.load(art('a')),'');
  assert.equal(await pool.load(art('a')),data);
});

test('a busy cover decoder retains no more than one pending page and prioritizes the latest viewport',async()=>{
  const gate=Promise.withResolvers(),seen=[];
  const pool=createAudioCoverPool(async id=>{
    seen.push(id);
    if(id==='active')await gate.promise;
    return {data};
  },{concurrency:1});
  const first=pool.load(art('active'));
  const handles=Array.from({length:105},(_,i)=>pool.load(art(String(i))));
  gate.resolve();
  assert.equal(await first,data);
  const results=await Promise.all(handles);
  assert.deepEqual(seen,['active',...Array.from({length:96},(_,i)=>String(i+9))]);
  assert.ok(results.slice(0,9).every(src=>src===''));
  assert.ok(results.slice(9).every(src=>src===data));
});

test('Cover directive loads only in view, discards recycled rows and releases offscreen sources', async t => {
  let notify, finish;
  const calls=[];
  t.after(()=>{ delete globalThis.IntersectionObserver;delete globalThis.window; });
  globalThis.IntersectionObserver=class {
    constructor(cb){ notify=cb; }
    observe(){}
    unobserve(){}
  };
  globalThis.window={fuBridge:{localAudio:{detail(id,part){
    calls.push([id,part]);
    if (id==='old') return new Promise(resolve=>{finish=resolve;});
    if (id==='relocated' && calls.filter(([key])=>key===id).length===1) return {error:'offline'};
    return {data};
  }}}};
  const el={style:{},removeAttribute(key){delete this[key];}};
  const show=isIntersecting=>notify([{target:el,isIntersecting}]);
  vAudioCover.mounted(el,{value:art('old')});
  assert.equal(calls.length,0);
  show(true);
  vAudioCover.updated(el,{value:{id:'new',coverVersion:31}});
  show(true);
  await flush();
  assert.equal(el.src,data);
  finish({data:'data:image/png;base64,Qg=='});
  await flush();
  assert.equal(el.src,data);
  show(false);
  assert.equal(el.src,undefined);
  show(true);
  await flush();
  assert.equal(el.src,data);
  assert.deepEqual(calls,[['old','cover'],['new','cover']]);
  const moved={...art('relocated'),mtimeMs:12};
  vAudioCover.updated(el,{value:{...moved,path:'old.wav'}});
  show(true);await flush();
  assert.equal(el.src,undefined);
  vAudioCover.updated(el,{value:{...moved,path:'new.wav'}});
  show(true);await flush();
  assert.equal(el.src,data);
  assert.equal(calls.length,4);
  vAudioCover.unmounted(el);
});

// Compile the actual SFC and run its reactive setup against a local fake bridge.
// No desktop session, media files or user library are involved in these tests.
function inspector(t,localAudio,flags={}) {
  const src=readFileSync(new URL('../src/components/audio/AudioInspector.vue',import.meta.url),'utf8');
  const {descriptor,errors}=parse(src,{filename:'AudioInspector.vue'});
  assert.deepEqual(errors,[]);
  const id='audio-inspector';
  compileScript(descriptor,{id,inlineTemplate:true});
  assert.deepEqual(compileStyle({id,scoped:true,source:descriptor.styles[0].content}).errors,[]);
  const js=compileScript(descriptor,{id}).content.replace(/^import .+$/gm,'').replace('export default','return');
  const env={computed,ref,nextTick,shallowRef,watch,...metadata,t:key=>key,fmtSize:String,fmtTime:String,Icon:{},window:{fuBridge:{localAudio}}};
  const component=compileFunction(js,Object.keys(env))(...Object.values(env));
  const props=reactive({row:{id:'a',title:'A'},at:-1,playing:false,editable:true,...flags});
  const scope=effectScope(), events=[];
  t.after(()=>scope.stop());
  const ui=scope.run(()=>component.setup(props,{expose(){},emit:(...args)=>events.push(args)}));
  return {ui,props,events};
}

test('Inspector ignores stale lyrics, follows seeks across pages, and respects manual scrolling', async t=>{
  let finish;
  const raw=Array.from({length:170},(_,i)=>'['+Math.floor(i/60)+':'+i%60+']X').join('\n');
  const {ui,props,events}=inspector(t,{detail(id,kind){
    assert.equal(kind,'lyrics');
    if(id==='a')return new Promise(resolve=>{finish=resolve;});
    return {data:raw};
  }},{playing:true});
  props.row={id:'b',title:'B'};
  props.at=161;
  await flush();
  finish({data:'old'});
  await flush();
  assert.equal(ui.lines.value.length,170);
  assert.equal(ui.active.value,161);
  assert.equal(ui.offset.value,160);
  await ui.browse(-1);
  props.at=163;
  await nextTick();
  assert.equal(ui.offset.value,80);
  ui.seek(ui.page.value[2].sec);
  assert.deepEqual(events,[['seek',82]]);
  props.at=82;
  await nextTick();
  assert.equal(ui.active.value,82);
  props.at=-1;
  await nextTick();
  assert.equal(ui.offset.value,0);
});

test('Inspector saves overrides, handles cover cancellation, resets and offline errors', async t=>{
  const writes=[];
  const {ui,props,events}=inspector(t,{
    detail:async()=>({error:'offline'}),
    labels(id,fields){writes.push([id,fields]);return {id,...fields};},
    cover(id,reset){writes.push([id,reset]);return reset?{id,coverVersion:0}:{cancelled:true};},
  });
  await flush();
  assert.equal(ui.unavailable.value,true);
  ui.edit();
  ui.draft.value.title='B';
  assert.equal(props.row.title,'A');
  await ui.save('labels');
  assert.equal(ui.editing.value,false);
  await ui.save('cover');
  await ui.save('reset');
  props.editable=false;
  await ui.save('cover');
  ui.dismiss();
  assert.deepEqual(writes,[['a',{title:'B'}],['a',false],['a',true]]);
  assert.deepEqual(events,[['updated',{id:'a',title:'B'}],['updated',{id:'a',coverVersion:0}],['close']]);
});

test('legacy playback has no indexed lyrics handle and never requests another recording by its old ID',async t=>{
  let reads=0;
  const {ui}=inspector(t,{detail(){reads++;return {error:'AUDIO_MISSING'};}},
    {row:{id:'legacy',legacy:true},playing:true,editable:false});
  await flush();
  assert.equal(reads,0);
  assert.equal(ui.panel.value,'info');
  assert.equal(ui.loading.value,false);
  assert.equal(ui.unavailable.value,false);
});

test('a failed metadata save preserves the draft and passes the local error code to the library',async t=>{
  const {ui,events}=inspector(t,{detail:async()=>({}),labels:async()=>({error:'AUDIO_SPACE'})});
  ui.edit();
  ui.draft.value.title='Edited';
  await ui.save('labels');
  assert.equal(ui.editing.value,true);
  assert.equal(ui.draft.value.title,'Edited');
  assert.deepEqual(events,[['error','AUDIO_SPACE']]);
});
