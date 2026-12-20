import { test } from 'node:test';
import assert from 'node:assert/strict';
import { measureAxis, pageInfo } from '../src/core/score-viewport.js';
import { createEngraver } from '../src/core/score-engraver.js';
import { songToMusicXMLTrack, buildFullScore } from '../src/core/musicxml_out.js';
import { pianoLayout } from '../src/core/piano-staff.js';

const piece = (num,den,events) => ({
  tpb:480,sigMap:[{tick:0,num,den}],tracks:[{name:'Piano',events:[],
    notes:events.map(([start,end,midi])=>({start,end,midi,vel:77}))}],
});
test('小节光标锚定真实音符，处理首行谱号、休止、重复位置和小节两端', () => {
  const bar={start:480,end:1920};
  const at=measureAxis(bar,100,900,new Map([[1440,800],[480,300],[960,620],[1080,560]]));
  assert.deepEqual([0,480,720,960,1200,1440,1920,3840].map(at),[300,300,460,620,710,800,900,900]);
  const rests=measureAxis(bar,100,900,[]);
  assert.equal(rests(1200),500);
  const p = pageInfo('<svg width="229px" height="581.5px"><g class="measure"><g class="note"/></g><g class="measure rest"/></svg>');
  assert.deepEqual(p,{width:229,height:581.5,count:2});
  assert.throws(()=>pageInfo('<svg width="300" height="0"></svg>'));
});

test('八分音符按拍分组，复拍子每三音一组，双手分开且不为和弦中的每个音重复写连桁', () => {
  for (const [num,den,events,groups] of [[4,4,8,4],[6,8,6,2],[9,8,9,3],[3,8,3,1]]) {
    const s=piece(num,den,Array.from({length:events},(_,i)=>[48,67,71].map(p=>[240*i,240*(i+1),p])).flat());
    const layout = pianoLayout(s.tracks[0], 'both', 60);
    const xml=songToMusicXMLTrack(s,0,null,layout);
    const count=(x,part)=>(x.match(new RegExp('<beam number="1">'+part+'</beam>','g')) || []).length;
    assert.equal(count(xml,'begin'),2*groups);
    assert.equal(count(xml,'end'),2*groups);
    assert.equal(count(xml,'continue'),2*(events-2*groups));
    assert.equal(count(buildFullScore(s).xml,'begin'),groups);
    assert.doesNotMatch(songToMusicXMLTrack(s,0,null,layout,{beams:false}),/<beam /);
    assert.doesNotMatch(buildFullScore(s,{beams:false}).xml,/<beam /);
  }
});
test('休止符和声部边界断开连桁，短音钩不误连到下一拍', () => {
  const s=piece(4,4,[[0,240,64],[360,480,67],[480,720,72],[720,840,67],[840,960,64],[960,1200,62],[1200,1320,60]]);
  const xml=songToMusicXMLTrack(s,0);
  assert.equal((xml.match(/<beam number="1">begin/g)||[]).length,2);
  assert.match(xml,/<beam number="2">backward hook/);
});
test('节奏整理仅对齐轻微偏拍的记谱时间，不修改原文件、原始播放定位或极短音', () => {
  const s=piece(4,4,[[22,458,43],[22,458,50],[22,220,68],[246,457,70],[479,481,78]]);
  const orig=structuredClone(s);
  const source=buildFullScore(s);
  const tidy=buildFullScore(s,{tidy:true});
  assert.deepEqual(s,orig);
  assert.equal(tidy.noteMap.size,5);
  assert.notEqual(source.xml,tidy.xml);
  assert.deepEqual([...tidy.noteMap.values()].filter(n=>n.tick===0).map(n=>n.sourceTick),[22,22,22]);
  assert.ok([...tidy.noteMap.values()].every(n=>n.dur>0));
  assert.equal([...tidy.noteMap.values()].find(n=>n.midi===70).sourceEnd,457);
});

test('快速换曲时终止旧的后台排谱，下一首曲子独立完成',async () => {
  const jobs=[];
  const before={document:globalThis.document,Worker:globalThis.Worker};
  globalThis.document={baseURI:'file:///app/index.html'};
  globalThis.Worker=class {
    constructor(){jobs.push(this);}
    postMessage(m){this.sent=m;}
    terminate(){this.ended=true;}
  };
  try{
    const renderer=createEngraver(()=>assert.fail());
    const old=renderer.render('first',{},()=>assert.fail(),()=>true);
    renderer.stop();
    assert.equal(await old,false);
    assert.equal(jobs[0].ended,true);
    const pages=[];
    const next=renderer.render('next',{},p=>pages.push(p),()=>true);
    assert.equal(jobs[1].sent.xml,'next');
    jobs[1].onmessage({data:{type:'page',svg:'sheet',n:1,count:1}});
    jobs[1].onmessage({data:{type:'done'}});
    assert.equal(await next,true);
    assert.deepEqual(pages,['sheet']);
    renderer.stop();
  } finally {
    for(const [key,value] of Object.entries(before)){
      if(value===undefined)delete globalThis[key];else globalThis[key]=value;
    }
  }
});
