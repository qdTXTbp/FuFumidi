import test from 'node:test';
import assert from 'node:assert/strict';
import {createPinia,setActivePinia} from 'pinia';
import {useFormatStore} from '../src/stores/format.js';
import {drainPending,jobPositions,mediaInput,reorderJobs,sourceKey,splitInputs} from '../src/core/creation-queue.js';

test('file identity keeps distinct paths, rejects unrelated extensions and respects Windows aliases',()=>{
  assert.equal(sourceKey('F:\\音乐\\声音.WAV'),sourceKey('f:/音乐/声音.wav'));
  assert.equal(sourceKey('\\\\NAS\\mix.M4A'),sourceKey('//nas/mix.m4a'));
  assert.notEqual(sourceKey('/data/Solo.wav'),sourceKey('/data/solo.wav'));
  assert.notEqual(sourceKey('E:/A/Mix.wav'),sourceKey('E:/B/Mix.wav'));
  for(const path of ['C:\\视频\\一.MOV','D:/test/a.v2.OPUS','long.demo.flac','A.B.aiff'])assert.ok(mediaInput(path));
  for(const path of ['.txt','foo.wav.exe','D:/A.mp4/directory','file\0.flac','wav',null])assert.equal(mediaInput(path),false);
});

test('grants retained across duplicate imports, capacity evaluated after filtering, overflow atomic',()=>{
  const a={id:'1',path:'D:\\A.wav'}, b={id:'2',path:'d:/a.WAV'}, c={id:'3',path:'D:/c.wav'};
  const input=splitInputs([a],[a,b,c,c],2);
  assert.deepEqual(input,{added:[c],duplicate:a,release:['2'],overflow:false});
  const full=splitInputs([a],[a,b,c,c],1);
  assert.deepEqual(full,{added:[],duplicate:a,release:['2','3'],overflow:true});
});

test('reorder uses IDs, honors drop side and pins running jobs even when drag becomes stale',()=>{
  const rows=[1,2,3,4,5].map(id=>({id}));
  const keys=[1,3,5];
  const order=()=>rows.map(x=>x.id);
  assert.equal(jobPositions(keys).get('3').index,1);
  assert.ok(reorderJobs(rows,keys,1,5,false));
  assert.deepEqual(order(),[3,2,5,4,1]);
  assert.ok(reorderJobs(rows,keys,1,3,true));
  assert.deepEqual(order(),[1,2,3,4,5]);
  assert.equal(reorderJobs(rows,[1,5],1,3,false),false);
  assert.equal(reorderJobs(rows,[3,5],1,3,true),false);
  assert.equal(reorderJobs(rows,keys,1,3,true),false);
  assert.deepEqual(order(),[1,2,3,4,5]);
});

test('four workers resume from a reordered queue and claim each remaining entry exactly once',async()=>{
  const jobs=[1,2,3,4,5].map(id=>({id,status:'pending'})), seen=[];
  let hold=true;
  const gate=Promise.withResolvers();
  const workers=Array.from({length:4},()=>drainPending({
    items:()=>jobs,paused:()=>hold,stopped:()=>false,wait:()=>gate.promise,
    run:async job=>{
      assert.equal(job.status,'running');seen.push(job.id);
      await new Promise(r=>setImmediate(r));
      job.status='done';
    },
  }));
  assert.deepEqual(seen,[]);
  jobs[2].status='canceled';
  reorderJobs(jobs,[1,2,4,5],5,1,true);
  jobs.push({id:6,status:'pending'});
  hold=false;gate.resolve();
  await Promise.all(workers);
  assert.deepEqual(seen,[5,1,2,4,6]);
});

test('cancel during pause leaves every unclaimed job ready to resume',async()=>{
  const jobs=[{id:1,status:'pending'}];
  let stopped=false;
  await drainPending({items:()=>jobs,paused:()=>true,stopped:()=>stopped,wait:async()=>{stopped=true;},run:()=>assert.fail()});
  assert.equal(jobs[0].status,'pending');
});

const file=id=>({name:id+'.wav',id,path:'D:/files/'+id+'.wav'});
function init(t,custom={}) {
  const before=globalThis.window, calls=[], released=[], listeners=new Set();
  t.after(()=>{if(before===undefined)delete globalThis.window;else globalThis.window=before;});
  const formats={
    choose:async()=>({ok:true,files:['a','b','c','d'].map(file)}),
    drop:async files=>({ok:true,files}), release:async ids=>released.push(...ids),
    inspect:async()=>({ok:true,info:{kind:'audio',formats:['wav','mp3']}}),
    folder:async()=>({ok:true,folder:{id:'out'}}),cancel:async()=>true,
    onProgress:fn=>{listeners.add(fn);return ()=>listeners.delete(fn);},
    run:async request=>{calls.push(request);return {ok:true,files:[{name:'out.'+request.format}]};},...custom,
  };
  globalThis.window={fuBridge:{formats}};
  setActivePinia(createPinia());
  return {q:useFormatStore(),formats,calls,released,listeners};
}

test('while converting, inspection may append only to next batch and reorder cannot displace a running job',async t=>{
  const {q,formats,calls,released,listeners}=init(t);
  const gate=Promise.withResolvers(), started=Promise.withResolvers(), run=formats.run;
  formats.run=async request=>{const value=await run(request);started.resolve();await gate.promise;return value;};
  await q.add();
  const processing=q.run();await started.promise;
  const row=q.rows[0];
  assert.equal(row.status,'running');
  q.toggleFormat(row,'mp3');q.mode('join');q.remove([row]);q.move(row,2);
  assert.equal(q.rows[0],row);assert.deepEqual(row.formats,['wav']);assert.equal(q.group,'');
  q.place('d','b',true);
  q.skipQueued(q.rows.find(x=>x.id==='c'));
  await q.add([file('e'),{id:'alias',path:'d:/FILES/A.WAV'},file('a')]);
  assert.deepEqual(released,['alias']);
  assert.equal(q.notice,'duplicateInput');
  assert.equal(q.active.id,'a');
  assert.equal(q.rows.at(-1).status,'ready');
  for(const callback of listeners)callback({id:q.running,progress:.6});
  assert.equal(row.progress,.6);
  gate.resolve();await processing;
  assert.deepEqual(calls.map(r=>r.ids[0]),['a','d','b']);
  assert.deepEqual(q.rows.map(x=>x.status),['done','done','done','canceled','ready']);
  assert.deepEqual(q.batch,{done:4,total:4});
  assert.equal(listeners.size,0);
});

test('cancel and retry a multi-target batch keeps completed outputs and resumes untouched jobs',async t=>{
  const {q,formats,calls,listeners}=init(t);
  const gate=Promise.withResolvers(), begun=Promise.withResolvers(), run=formats.run;
  formats.run=async request=>{
    const reply=await run(request);
    if(calls.length===2){begun.resolve();return gate.promise;}
    return reply;
  };
  let cancels=0;
  formats.cancel=async()=>{cancels++;gate.resolve({ok:false,canceled:true});};
  await q.add();
  q.toggleFormat(q.active,'mp3');
  const first=q.run();await begun.promise;
  q.place('d','b',true);
  await Promise.all([q.cancel(),q.cancel(),first]);
  assert.equal(cancels,1);
  assert.deepEqual(q.rows.map(r=>r.status),['canceled','ready','ready','ready']);
  assert.deepEqual(q.active.failed,['mp3']);
  await q.run();
  assert.deepEqual(calls.map(r=>r.ids[0]+r.format),['awav','amp3','amp3','dwav','bwav','cwav']);
  assert.deepEqual(q.active.outputs.map(f=>f.name),['out.wav','out.mp3']);
  assert.equal(listeners.size,0);
});

test('double submission cannot open a second destination or issue a second conversion',async t=>{
  const gate=Promise.withResolvers();
  let dialogs=0;
  const {q,calls}=init(t,{folder:async()=>{dialogs++;return gate.promise;}});
  await q.add();
  const go=q.run(q.active);
  assert.equal(q.choosing,true);
  await q.run(q.active);
  assert.equal(dialogs,1);
  gate.resolve({ok:true,folder:{id:'out'}});
  await go;
  assert.equal(calls.length,1);
  assert.equal(q.busy,false);
});
