// Component-level tests only. Preview requests are delayed so cancellation
// and export races can be reproduced without a GPU or a desktop session.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { setImmediate as flush } from 'node:timers/promises';
import { computed,effectScope,reactive,ref,shallowRef,watch } from 'vue';
import { parse,compileScript,compileStyle } from 'vue/compiler-sfc';
import { videoSceneHeight } from '../src/core/viz/video-frame.js';

function mount(t) {
  const id='ScoreVideoOptions',events=[],jobs=[],sessions=[];
  const source=readFileSync(new URL('../src/components/creation/ScoreVideoOptions.vue',import.meta.url),'utf8');
  const { descriptor,errors }=parse(source,{filename:id+'.vue'});
  assert.deepEqual(errors,[]);
  compileScript(descriptor,{id,inlineTemplate:true});
  assert.deepEqual(compileStyle({id,source:descriptor.styles[0].content,scoped:true}).errors,[]);
  const code=compileScript(descriptor,{id}).content.replace(/^import .+$/gm,'').replace('export default','return');
  const props=reactive({dimensions:{w:1728,h:1080},templateName:'subtitle',enabled:true,source:{name:'fixture'},busy:false,linked:true});
  let release,api;
  const hooks={ computed,ref,shallowRef,watch,Icon:{},t:x=>x,readScoreFile(){},readScore(){},SCORE_LIMIT:0,
    onBeforeUnmount:fn=>{ release=fn; },onActivated(){},onDeactivated(){},videoSceneHeight,
    async prepareScoreVideo(options) {
      const session={ options,info:{warnings:[]},released:false,
        dispose(){ this.released=true; },
        preload(seconds) {
          if(jobs.at(-1)?.seconds===seconds)return jobs.at(-1).promise;
          const job={seconds};
          job.promise=new Promise((resolve,reject)=>{job.resolve=resolve;job.reject=reject;});
          jobs.push(job);
          return job.promise;
        },
      };
      sessions.push(session);
      return session;
    }
  };
  const scope=effectScope();
  t.after(()=>{release();scope.stop();});
  scope.run(()=>compileFunction(code,Object.keys(hooks))(...Object.values(hooks)).setup(props,{
    expose(handle){api=handle;},emit(name){events.push(name);},
  }));
  return { props,api,events,jobs,sessions };
}

test('preview lets the latest viewport interrupt a slow one and ignores late decode failures',async t=>{
  const {api,sessions,jobs,events}=mount(t);
  await flush();
  assert.ok(api.ready.value);
  assert.equal(sessions[0].options.height,972);
  events.length=0;
  api.requestFrame(2);
  api.requestFrame(2);
  api.requestFrame(112);
  api.requestFrame(1);
  assert.deepEqual(jobs.map(j=>j.seconds),[2,112,1]);
  jobs[1].resolve(true);
  jobs[0].reject(Error('SCORE_RASTER'));
  await flush();
  assert.deepEqual(events,[]);
  assert.ok(api.ready.value);
  jobs[2].resolve(true);
  await flush();
  assert.deepEqual(events,['redraw']);
  api.requestFrame(72);
  jobs[3].reject(Error('SCORE_RASTER'));
  await flush();
  assert.deepEqual(events,['redraw','changing']);
  assert.equal(api.ready.value,false);
  assert.ok(sessions[0].released && sessions[0].options.signal.aborted);
});

test('an export pins its own score and rejects stale completions after returning to preview',async t=>{
  const {api,sessions,jobs,events,props}=mount(t);
  await flush();
  events.length=0;
  api.requestFrame(0);
  props.busy=true;
  await flush();
  api.requestFrame(5);
  props.dimensions={w:1080,h:1920};
  props.templateName='portrait';
  await flush();
  assert.equal(jobs.length,1);
  assert.equal(sessions.length,1);
  assert.ok(!sessions[0].released);
  jobs[0].resolve(true);
  await flush();
  assert.deepEqual(events,[]);
  props.busy=false;
  await flush();
  assert.ok(api.ready.value);
  assert.ok(sessions[0].released);
  assert.equal(sessions[1].options.height,1920);
  api.requestFrame(11);
  props.enabled=false;
  await flush();
  assert.ok(sessions[1].released);
  events.length=0;
  jobs[1].reject(Error('SCORE_ENGINE'));
  await flush();
  assert.deepEqual(events,[]);
  assert.equal(api.scene.value,null);
});
