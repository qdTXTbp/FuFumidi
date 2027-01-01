import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GOALS,ACTIONS,LESSON_STEPS,readActions,changedForStep,createActionSession,routeSuggestion } from '../src/core/guide_actions.js';
import { findGuideSteps } from '../src/core/guide_navigation.js';
import { lessons } from '../src/core/guide_lessons.js';
import { studioLabs } from '../src/core/guide_studio.js';
import { guideEn,guideJa } from '../src/core/guideI18n750.js';

import { guideCatalog } from '../src/core/guide_catalog.js';
import { GUIDE_HINTS } from '../src/core/guide_evidence.js';
const catalog=guideCatalog(),groups=catalog.map(c=>c.id);
const keys=catalog.flatMap(c=>c.steps.map(s=>c.id+'.'+s.id));
test('all original guide steps, academy lessons, goals and labs resolve by stable ID',()=>{
  assert.equal(groups.length,7);
  assert.equal(keys.length,46);
  assert.equal(new Set(keys).size,46);
  for(const group of catalog)for(const step of group.steps){
    assert.ok(step.selector&&step.fallback&&step.desc&&step.title);
    assert.match(step.route,/^#\/(?:home|music|views|transcode|resources|rhythm)(\?|$)/);
  }
  for(const hint of Object.values(GUIDE_HINTS))assert.ok(guideEn[hint]&&guideJa[hint],hint);
  assert.equal(lessons.length,26);assert.equal(Object.keys(studioLabs).length,6);
  for(const id of [...lessons.map(x=>x.id),...Object.keys(studioLabs)])assert.ok(keys.includes(LESSON_STEPS[id]),id);
  for(const pair of GOALS)assert.ok(keys.includes(pair.join('.')),pair.join('.'));
  for(const group of groups)assert.ok(Object.keys(ACTIONS).some(id=>id.startsWith(group+'.')),group);
  for(const [key,hint] of Object.entries(ACTIONS))assert.ok(keys.includes(key)&&guideEn[hint]&&guideJa[hint],key);
});
test('practice evidence survives corruption independently of directory and course',()=>{
  for(const raw of [null,'null','{','{}','["library","start",3]'])assert.deepEqual(readActions(raw),[]);
  assert.deepEqual(readActions('["start.dot","start.dot","constructor"]'),['start.dot']);
  assert.equal(changedForStep('playedit.training',true,true),false);
  assert.equal(changedForStep('playedit.training',false,true),true);
  assert.equal(changedForStep('library.source','midi','audio'),true);
});
test('aborted dialog, wrong project and late review cannot complete another action',()=>{
  const s=createActionSession();let n=0;
  const leave=s.enter('create.review',()=>n++);
  const wrong=s.begin('library.local',6), stale=s.begin('create.review',6);
  leave();s.enter('create.review',()=>n++);
  const old=s.begin('create.review',6), done=s.begin('create.review',7);
  assert.equal(wrong(6),false);assert.equal(stale(6),false);assert.equal(old(6),false);
  assert.equal(done(6),false);assert.equal(n,0);assert.equal(done(7),true);assert.equal(done(7),false);
  assert.equal(n,1);
});
test('current page suggestion prefers a matching secondary tab; multilingual aliases remain searchable',()=>{
  const chapters=[{id:'create',title:'Create',steps:[
    {id:'engines',title:'Choose device',route:'#/transcode?tab=transcribe'},
    {id:'render',title:'Render',route:'#/transcode?tab=convert'}]}];
  assert.equal(routeSuggestion(chapters,'#/transcode?tab=convert&x=y').title,'Render');
  assert.equal(routeSuggestion(chapters,'#/music'),null);
  assert.equal(findGuideSteps(chapters,'GPU 回退')[0].step,0);
});

test('batch progress is scoped to the initiating guide and does not persist job identity',()=>{
  const s=createActionSession(),notes=[];
  let count=0;
  const enter=()=>s.enter('create.run',()=>count++,m=>notes.push(m));
  const close=enter();
  const a=s.followJob('create.run','job1','started'),b=s.followJob('create.run','job2','started2');
  assert.equal(b('finished',true),false);
  a('paused');
  close();enter();
  assert.equal(a('finished',true),false);
  assert.equal(count,0);
  const retry=s.followJob('create.run','job1','retry');
  retry('failed',false,true);
  const c=s.followJob('create.run','job3','next');
  assert.equal(c('',true),true);
  assert.equal(count,1);
  assert.deepEqual(notes,['started','paused','retry','failed','next','']);
});

import { effectScope, reactive, shallowRef, ref, nextTick } from 'vue';
import { guideActions, requestGuide, listenForGuide } from '../src/core/guide_actions.js';
import { guideIntent, locateStep } from '../src/core/guide_navigation.js';
import { dotGuideStep, dotSearch } from '../src/core/dot-guide.js';
import { guideProof, resetGuideJob, guidedControl } from '../src/core/guide_evidence.js';
import { useGuidePractice } from '../src/core/guide_interaction.js';
import { exampleScore } from '../src/core/guide_example.js';
import { editNote } from '../src/core/creation/review.js';

test('7.8.5 chapter and step IDs still resolve to an existing translated route',()=>{
  const original={
    start:'navigate tabs dot help',library:'source import local link views viz score',rhythm:'pick keys show retry',
    playedit:'project roll inspect lyrics arrange slice analysis singer training cover speech',
    create:'engines queue review score-input render format',resources:'models bank instruments plugins space',
    appearance:'look tasks exit shortcuts'
  };
  for(const [chapter,steps] of Object.entries(original))for(const id of steps.split(' ')){
    const pair=locateStep(catalog,chapter+'.'+id);
    assert.equal(catalog[pair.chapter].steps[pair.step].id,id);
  }
  assert.equal(locateStep(catalog,'missing.route'),null);
  const model=catalog.find(x=>x.id==='create').steps;
  assert.deepEqual(model.slice(0,7).map(s=>s.id),['queue','engines','delivery','run','review','listen','takes']);
  assert.match(model[1].desc,/Dettato 2\.0\.1/);
  assert.doesNotMatch(JSON.stringify([model,lessons]),/basic.?pitch/i);
  assert.match(lessons.find(l=>l.id==='bank').where,/声库制作/);
});

test('Dot and offline search share task IDs and cannot open arbitrary destinations',()=>{
  for(const [query,step] of [
    ['转完了找不到','create.review'],['制库','playedit.training'],['怎么导出视频','create.render'],['显卡没跑','create.engines'],
    ['GPU fallback','create.engines'],['製庫','playedit.training'],['音源制作','playedit.training'],['動画を書き出す','create.render']
  ]){
    assert.equal(guideIntent(query),step);
    assert.equal(dotGuideStep(dotSearch(query)[0],query),step);
    assert.equal(findGuideSteps(catalog,query)[0].key,step.replace('.','-'));
  }
  for(const key of ['constructor','toString','https://example.invalid','__proto__'])assert.equal(dotGuideStep(key,''),null);
  const app={ui:{}},another={ui:{}},seen=[];
  requestGuide(app,'file:///local');
  assert.equal(app.ui.guideOpen,undefined);
  requestGuide(app,'create.review');
  listenForGuide(another,id=>seen.push(id));
  assert.deepEqual(seen,[]);
  const off=listenForGuide(app,id=>seen.push(id));
  requestGuide(app,'playedit.training');
  off();requestGuide(app,'create.listen');
  assert.deepEqual(seen,['create.review','playedit.training']);
  listenForGuide(app,id=>seen.push(id));
  assert.equal(seen.length,3);
});

test('the queue must really probe audio, and the right result must reach its project and track',()=>{
  const s=createActionSession(),job={},hints=[],done=[];
  const start=key=>s.enter(key,id=>done.push(key),m=>hints.push(m),guideProof(key,job));
  start('create.queue');
  const probe=s.observe('create.queue');
  for(const seconds of [undefined,0,-1,Infinity,NaN])assert.equal(probe(14,{seconds}),false);
  assert.equal(hints.at(-1),GUIDE_HINTS.probe);
  assert.equal(probe(15,{seconds:2}),true);
  assert.equal(probe(14,{seconds:30}),false);
  start('create.run');
  assert.equal(s.followJob('create.run',14,'other')('',true,false,{midiId:'unrelated'}),false);
  const a=s.followJob('create.run',15,'start');
  assert.equal(a('',true,false,{pending:true,midiId:'id17'}),false);
  a('retry',false,true);
  const b=s.followJob('create.run',15,'new attempt');
  assert.equal(a('',true,false,{midiId:'id17'}),false);
  assert.equal(b('',true,false,{dual:true,midiId:'id17'}),true);
  start('create.review');
  assert.equal(s.begin('create.review',14)(14,{project:'unrelated'}),false);
  assert.equal(s.begin('create.review',15)(15,{}),false);
  assert.equal(s.begin('create.review',15)(15,{project:'p40',dual:true,midiId:'id17'}),true);
  start('create.listen');
  const listen=s.observe('create.listen');
  const heard=(p,from,mode)=>listen(p,{from,to:8,mode});
  assert.equal(heard('p40',0,'both'),false);
  assert.equal(heard('otherproject',0,'source'),false);
  assert.equal(heard('p40',0,'midi'),false);
  assert.equal(heard('p40',3,'source'),false);
  assert.equal(heard('p40',3,'source'),false);
  assert.equal(heard('p40',3,'midi'),true);
  start('create.takes');
  assert.equal(s.begin('create.takes','id18')('id18'),false);
  job.dual=false;
  assert.equal(s.begin('create.takes','id17')('id17'),false);
  job.dual=true;
  assert.equal(s.begin('create.takes','id17')('id17'),true);
  assert.deepEqual(done,['create.queue','create.run','create.review','create.listen','create.takes']);
  resetGuideJob(job);assert.equal(job.id,null);
});

test('same task re-open ignores old probes and interrupted exercises; only complete evidence is accepted',()=>{
  const s=createActionSession(),done=[];
  const observe=key=>{
    s.enter(key,()=>done.push(key),undefined,guideProof(key,{}));
    return s.observe(key);
  };
  const old=observe('create.queue');
  observe('create.queue');
  assert.equal(old(1,{seconds:5}),false);
  const keys=observe('rhythm.keys');
  assert.equal(keys('six-keys',{pressed:2}),false);
  assert.equal(keys('six-keys',{pressed:3}),true);
  assert.equal(keys('six-keys',{pressed:3}),false);
  const model=observe('create.engines');
  assert.equal(model('dettato',{ready:false}),false);
  assert.equal(model('dettato',{ready:true}),true);
  assert.deepEqual(done,['rhythm.keys','create.engines']);
});

test('recovery, paused, unreadable result, unrelated row and single-version branches',()=>{
  const step={selector:'[data-guide="start-transcribe"]'},job={id:17};
  const recovery={dataset:{recoveryCanCpu:'true',recoveryKind:'GPU_MEMORY'}};
  const modes={dataset:{}},right={dataset:{jobId:'17',jobStatus:'done'}},wrong={dataset:{jobId:'18'}};
  const action={type:'action'};
  right.querySelector=sel=>sel==='[data-review-result]'?action:null;
  wrong.querySelector=()=>{throw Error('wrong batch item');};
  const dom=new Map([['[data-guide="gpu-recovery"]',[recovery]],['[data-guide-mode]',[modes]],
    ['.tr-batch-item[data-job-id]',[wrong,right]]]);
  const find=(sel,match=()=>true)=>dom.get(sel)?.find(match);
  const get=(key='create.run')=>guidedControl(key,step,job,find,'id');
  assert.equal(get().hint,GUIDE_HINTS.memory);
  recovery.dataset.recoveryKind='GPU_RUNTIME';assert.equal(get().hint,GUIDE_HINTS.runtime);
  recovery.dataset.recoveryCanCpu='false';assert.equal(get().hint,GUIDE_HINTS.repair);
  dom.delete('[data-guide="gpu-recovery"]');modes.dataset.guidePaused='true';
  assert.equal(get().hint,GUIDE_HINTS.paused);
  modes.dataset.guidePaused='false';right.dataset.guidePending='true';
  assert.equal(get().hint,GUIDE_HINTS.pending);
  right.dataset.guidePending='false';
  assert.equal(get('create.review').target,action);
  dom.set('.tr-batch-item[data-job-id]',[wrong]);
  assert.equal(get('create.review').hint,GUIDE_HINTS.queue);
  job.dual=false;assert.equal(get('create.takes').hint,GUIDE_HINTS.single);
  modes.dataset.guideMissing='true';
  assert.equal(get('create.engines').hint,GUIDE_HINTS.missing);
  modes.dataset.guideRepair='true';
  assert.equal(get('create.engines').hint,GUIDE_HINTS.repair);
});

test('practice copy is isolated, editable and never edits or queues a real project',()=>{
  const a=exampleScore(),b=exampleScore();
  const note=a.doc.tracks[0].notes[0];
  assert.equal(a.doc.tracks.length,2);
  a.edit(doc=>editNote(doc,note.id,{vel:Math.max(note.vel-1,1)},{lockAfter:false}),'','review');
  assert.equal(a.changed,true);assert.equal(b.changed,false);
  assert.notEqual(a.doc.tracks[0].notes[0].vel,b.doc.tracks[0].notes[0].vel);
  const prior=b.doc.tracks[0].notes.length;
  a.insert({start:1900,midi:88});
  assert.equal(a.doc.tracks[0].notes.length,prior+1);
  assert.equal(b.doc.tracks[0].notes.length,prior);
  assert.ok(a.region.to>a.region.from);
  const source=readFileSync(new URL('../src/components/GuideExample.vue',import.meta.url),'utf8');
  assert.doesNotMatch(source,/localStorage|indexedDB|fuBridge|useCreationStore|importFiles|importMidi/);
  assert.match(source,/onBeforeUnmount\(stop\)/);
});

test('a live practice saves only step IDs and cleans up the per-window subscriptions',async t=>{
  const events=new Set(),storage=[],frames=new Map();
  let cleanup=0;
  const mocks={
    window:{addEventListener:e=>events.add(e),removeEventListener:e=>events.delete(e)},
    document:{body:{},addEventListener:e=>events.add(e),removeEventListener:e=>events.delete(e)},
    localStorage:{getItem:()=>'{bad',setItem:(key,val)=>storage.push(val)},
    requestAnimationFrame:fn=>{frames.set(1,fn);return 1;},cancelAnimationFrame:i=>frames.delete(i),
    MutationObserver:class{observe(){}disconnect(){cleanup++;}}
  };
  for(const [name,mock] of Object.entries(mocks)){
    const prev=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value:mock,configurable:true});
    t.after(()=>{if(prev)Object.defineProperty(globalThis,name,prev);else delete globalThis[name];});
  }
  const state=reactive({ui:{guideOpen:true}}),library=reactive({prefs:{mode:'midi'}});
  const activeStep=shallowRef(catalog.find(c=>c.id==='create').steps[0]),stepKey=ref('create.queue');
  const scope=effectScope();
  const ui=scope.run(()=>useGuidePractice({state,library,activeStep,stepKey,measure(){},find(){}}));
  ui.handsOn.value=true;
  await nextTick();
  const stale=guideActions.observe('create.queue');
  ui.handsOn.value=false;
  assert.equal(stale(14,{seconds:1}),false);
  ui.handsOn.value=true;
  await nextTick();
  const report=guideActions.observe('create.queue');
  report(20,{seconds:2,path:'private track.wav',token:'hidden',lyrics:'lyrics'});
  report(20,{seconds:3});
  await nextTick();
  assert.deepEqual(storage,['["create.queue"]']);
  assert.equal(ui.practiced.value,true);
  assert.ok(events.size>0);
  scope.stop();
  assert.equal(events.size,0);assert.equal(frames.size,0);assert.equal(cleanup,2);
  assert.equal(guideActions.observe('create.queue'),null);
});
