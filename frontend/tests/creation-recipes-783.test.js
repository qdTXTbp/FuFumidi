import test from 'node:test';
import assert from 'node:assert/strict';
import {executeRecipe,recipeChanges,restoreRecipe,settingsForRecipe} from '../src/core/creation/recipes.js';

const source={id:'p',version:'v1',region:{first:2,last:4}};
const recipe={name:'workbench',correct:'strict',arrange:'electric',budget:64};
const job={type:'recipe',version:'v1',first:2,last:4,phase:'running',states:{correct:'cached',arrange:'running'}};
const project={id:'p',assets:[],recipes:[recipe],jobs:[job]};

test('Current MIDI and missing selections never inherit project settings or compare absent versions',()=>{
  const empty={project:null,assets:[],config:settingsForRecipe(),phase:'',states:{}};
  for(const input of [undefined,{}, {region:source.region}, {...source,version:undefined},
    {...source,region:null}, {...source,region:{first:4,last:2}}, {...source,id:'other'}]){
    assert.deepEqual(restoreRecipe(project,input),empty);
    assert.throws(()=>recipeChanges(project,input,{},'',{}),/projectChanged/);
  }
  assert.deepEqual(restoreRecipe(null,{region:source.region}),empty);
  assert.deepEqual(restoreRecipe({jobs:[{type:'recipe'}]},{region:{}}),empty);
});

test('Recover only a matching version and bar range, keeping interrupted steps paused',()=>{
  const noJob=restoreRecipe({id:'p',recipes:[recipe]},source);
  assert.equal(noJob.phase,'');
  assert.deepEqual(noJob.config,settingsForRecipe(recipe));
  const mismatched=[{...job,version:'v2'},{...job,first:1},{...job,last:5},{...job,type:'other'}];
  const different=restoreRecipe({...project,jobs:mismatched},source);
  assert.equal(different.phase,'');
  assert.deepEqual(different.states,{});
  assert.equal(different.config.correct,'strict');
  const restored=restoreRecipe({...project,jobs:[null,...mismatched,job]},source);
  assert.equal(restored.phase,'paused');
  assert.deepEqual(restored.states,{correct:'cached',arrange:'paused'});
  assert.equal(job.states.arrange,'running');
});

test('Broken records, unknown states and missing assets do not cause phantom progress',()=>{
  assert.deepEqual(settingsForRecipe(null),settingsForRecipe());
  for(const broken of [null,42,'oops',{},[null,42]]){
    const saved=restoreRecipe({...project,recipes:broken,jobs:broken,assets:broken},source);
    assert.deepEqual(saved.config,settingsForRecipe());
    assert.equal(saved.phase,'');
    assert.deepEqual(saved.assets,[]);
  }
  for(const bad of [{...job,phase:'unknown'}, {...job,states:[]}, {...job,states:null}]){
    assert.equal(restoreRecipe({...project,jobs:[bad]},source).phase,'');
  }
  const partial={...recipe,steps:[null,{type:'model',preset:'unknown'},{type:'arrange',preset:'chamber'}]};
  const saved=restoreRecipe({...project,recipes:[null,partial],jobs:[{...job,states:{...job.states,other:'done',render:'unknown'}}]},source);
  assert.deepEqual(saved.config,{correct:'strict',arrange:'chamber',model:'basic',asset:'',budget:64});
  assert.deepEqual(saved.states,{correct:'cached',arrange:'paused'});
  const missing=restoreRecipe({...project,recipes:[{...recipe,asset:'gone'}]},source);
  assert.equal(missing.config.asset,'');
  assert.equal(missing.phase,'');
});

test('Save replaces only workbench records and a new project starts clean after pause or cancel',()=>{
  const other={name:'other'},task={type:'export'};
  const p={...project,recipes:[null,other,recipe],jobs:[null,job,task]};
  for(const phase of ['paused','canceled']){
    const changes=recipeChanges(p,source,settingsForRecipe(recipe),phase,{correct:'done',arrange:phase});
    assert.deepEqual(changes.recipes.slice(1),[other]);
    assert.deepEqual(changes.jobs.slice(1),[task]);
    const saved=restoreRecipe({...p,...changes},source);
    assert.equal(saved.phase,phase);
    assert.equal(saved.states.arrange,phase);
    const fresh=restoreRecipe({id:'new'},{...source,id:'new'});
    assert.deepEqual(fresh.config,settingsForRecipe());
    assert.equal(fresh.phase,'');
    assert.deepEqual(fresh.states,{});
  }
});

test('Cancel during checkpoint or cache access wins over pausing and does not start the next operation',async()=>{
  for(const at of ['running','cache','done']){
    const controller=new AbortController(),calls=[];
    const cancel=where=>{if(where===at)controller.abort();};
    const options={
      plan:[{type:'correct'},{type:'deliver'}],scope:source,signal:controller.signal,
      notify:(_,state)=>cancel(state),pause:()=>true,
      cache:{get:()=>cancel('cache'),put:()=>{}},
      run:step=>{calls.push(step.type);return new Uint8Array([1]);},apply:()=>{},
    };
    await assert.rejects(executeRecipe(options),{name:'AbortError'});
    assert.deepEqual(calls,at==='done'?['correct']:[]);
    const next=await executeRecipe({...options,scope:{id:'new'},signal:new AbortController().signal,
      cache:{get:()=>null,put:()=>{}},notify:undefined,pause:()=>false});
    assert.equal(next.paused,false);
  }
});
