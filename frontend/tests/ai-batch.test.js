import test from 'node:test';
import assert from 'node:assert/strict';
import {processBatch,batchInfo,HOLD_LIMIT} from '../src/core/ai_batch.js';

function fixture() {
  const rows=['a','b','c'].map(token=>({phase:'pending',token}));
  const received=[],saved=[];
  const run=opts=>processBatch(rows,{
    async request(row){ received.push(row.token); return {ok:true,meta:{aiGenerated:true}}; },
    validate:async()=>({bytes:new Uint8Array(42)}),
    store:async row=>{saved.push(row.token);row.bytes=null;},
    shouldStop:()=>false,shouldPause:()=>false,describe:code=>code,...opts,
  });
  return {rows,run,received,saved};
}
test('pause finishes the active import, then resumes only pending jobs',async()=>{
  const {rows,run,received,saved}=fixture();
  assert.equal(await run({shouldPause:()=>received.length===1}),'paused');
  assert.deepEqual(saved,['a']);
  assert.deepEqual(batchInfo(rows),{held:0,done:1,unsaved:0,failed:0,pending:2});
  await run();
  assert.deepEqual(received,['a','b','c']);
  assert.deepEqual(saved,received);
});
test('rate limiting stops the batch, retry this item never touches other pending jobs',async()=>{
  const {rows,run,received,saved}=fixture();
  assert.equal(await run({request:async row=>row.token==='b'?{ok:false,code:'http-429'}:{ok:true}}),'failed');
  assert.deepEqual(rows.map(r=>r.phase),['done','failed','pending']);
  await run({only:rows[1]});
  assert.deepEqual(received,['b']);
  await run();
  assert.deepEqual(saved,['a','b','c']);
});
test('cancel during validation preserves accepted output and skips automatic import',async()=>{
  const {rows,run,received,saved}=fixture();
  let stop=false;
  await run({validate:async()=>{stop=true;return {bytes:new Uint8Array(10)};},shouldStop:()=>stop});
  assert.deepEqual(saved,[]);
  assert.equal(batchInfo(rows).unsaved,1);
  await run();
  assert.deepEqual(received,['a','b','c']);
  assert.deepEqual(saved,['b','c']);
});
test('cancelled request remains pending and a resumed batch does not duplicate previous imports',async()=>{
  const {rows,run,saved}=fixture();
  await run({request:async row=>row.token==='b'?{ok:false,code:'cancelled'}:{ok:true}});
  assert.deepEqual(rows.map(r=>r.phase),['done','pending','pending']);
  await run();
  assert.deepEqual(saved,['a','b','c']);
});
test('memory backpressure survives failed storage, saving and explicit release',async()=>{
  const {rows,run,received}=fixture();
  const result=await run({validate:async()=>({bytes:new Uint8Array(HOLD_LIMIT/2)}),
    store:async()=>{throw Error('disk');}});
  assert.equal(result,'full');
  assert.equal(rows[1].problem,'import-error');
  assert.deepEqual(received,['a','b']);
  assert.equal(batchInfo(rows).unsaved,2);
  rows[1].saved=true;
  assert.equal(batchInfo(rows).unsaved,1);
  assert.equal(await run(),'full');
  rows[1].bytes=null;
  await run();
  assert.deepEqual(received,['a','b','c']);
});
test('invalid MIDI does not block its neighbors and a failed worker stops dispatch',async()=>{
  const {rows,run,received,saved}=fixture();
  await run({validate:async()=>{if(received.at(-1)==='b')throw Error('bad');return {bytes:new Uint8Array(16)};}});
  assert.equal(rows[1].problem,'invalid-midi');
  assert.deepEqual(saved,['a','c']);
  const f=fixture();
  assert.equal(await f.run({validate:async()=>{throw Error('worker-error');}}),'failed');
  assert.deepEqual(f.received,['a']);
  assert.equal(f.rows[0].problem,'worker-error');
});

test('task reporting wraps validation, storage and every terminal outcome exactly once',async()=>{
  const {run}=fixture(),events=[];
  await run({
    begin:row=>events.push('start '+row.token),
    request:async row=>({ok:true,key:row.token}),
    validate:async result=>{
      if(result.key==='b') throw Error('bad');
      return {bytes:new Uint8Array(32)};
    },
    store:async row=>events.push('save '+row.token),
    finish:row=>events.push(row.phase+' '+row.token),
  });
  assert.deepEqual(events,['start a','save a','done a','start b','failed b','start c','save c','done c']);
});

test('platform outages stop dispatch and preserve successful files while a per-file error skips only that input',async()=>{
  for (const code of ['http-402','http-404','http-405','http-408','http-502','http-503','connection','timeout']) {
    const {rows,run,saved}=fixture();
    const outcome=await run({request:async row=>row.token==='b'?{ok:false,code,retryAt:1234}:{ok:true},
      describe:(code,time)=>code+' '+time});
    assert.equal(outcome,'failed');
    assert.equal(rows[1].problem,code+' 1234');
    assert.deepEqual(rows.map(r=>r.phase),['done','failed','pending']);
    await run();
    assert.deepEqual(saved,['a','b','c']);
  }
  const {rows,run,saved}=fixture();
  await run({request:async row=>row.token==='b'?{ok:false,code:'http-415'}:{ok:true}});
  assert.deepEqual(saved,['a','c']);
  assert.deepEqual(rows.map(r=>r.phase),['done','failed','done']);
});

test('unexpected bridge failure leaves the rest of the queue untouched',async()=>{
  const {rows,run}=fixture();
  assert.equal(await run({request:async()=>{throw Error('IPC disconnected');}}),'failed');
  assert.deepEqual(rows.map(r=>r.phase),['failed','pending','pending']);
});

test('worker crashes after transferring a paid MIDI retry validation locally without repeating the request',async()=>{
  const {rows,run}=fixture();
  const row=rows[0],calls=[];
  const opts={only:row,request:async item=>{
    calls.push(item.token);
    return {ok:true,midi:new Uint8Array([77,84,104,100]),meta:{aiGenerated:true,model:'test'}};
  },store:null};
  const crash=async result=>{
    const buf=result.midi.buffer;
    structuredClone(result,{transfer:[buf]});
    assert.equal(result.midi.byteLength,0);
    throw Error('worker-error');
  };
  assert.equal(await run({...opts,validate:crash}),'failed');
  assert.equal(row.bytes,undefined);
  assert.equal(await run({...opts,validate:crash}),'failed');
  assert.equal(await run({...opts,validate:async result=>({bytes:result.midi})}),'finished');
  assert.deepEqual(calls,['a']);
  assert.deepEqual([...row.bytes],[77,84,104,100]);
  assert.equal(row.meta.model,'test');
  assert.equal(row.phase,'done');
});

test('replacing an audio ticket after a worker failure discards its unvalidated result',async()=>{
  const {rows,run,received}=fixture();
  const only=rows[0];
  await run({only,validate:async()=>{throw Error('worker-error');}});
  Object.assign(only,{phase:'pending',token:'new-file'});
  await run({only});
  assert.deepEqual(received,['a','new-file']);
});

test('bridge returning an I/O error stops dispatch before more requests are billed',async()=>{
  const {rows,run}=fixture();
  const sent=[];
  const outcome=await run({request:async row=>{
    sent.push(row.token);
    return row.token==='b' ? {ok:false,code:'io-error'} : {ok:true};
  }});
  assert.deepEqual(sent,['a','b']);
  assert.equal(outcome,'failed');
  assert.deepEqual(rows.map(r=>r.phase),['done','failed','pending']);
});

test('overlapping resumes during import cannot submit the next paid row twice',async()=>{
  const {rows,run,received}=fixture();
  let release,started;
  const wait=new Promise(resolve=>{release=resolve;});
  const saving=new Promise(resolve=>{started=resolve;});
  const first=run({store:async()=>{started();await wait;}});
  await saving;
  try {
    assert.equal(await run(),'paused');
    assert.deepEqual(received,['a']);
  } finally { release(); await first; }
  assert.deepEqual(received,['a','b','c']);
  assert.equal(batchInfo(rows).done,3);
});

test('a later pending validation drains before new billable work and stays out of persisted rows',async()=>{
  const {rows,run,received,saved}=fixture();
  const score={bpm:120,tracks:[{notes:[[0,480,60,90]]}]};
  const opts={
    only:rows[2],
    request:async row=>{received.push(row.token);return {ok:true,score};},
    validate:async()=>{throw Error('worker-error');},
  };
  assert.equal(await run(opts),'failed');
  assert.equal(JSON.stringify(rows).includes('tracks'),false);
  assert.equal(await run({validate:async result=>{
    if (!saved.length) assert.equal(result.score,score);
    return {bytes:new Uint8Array(30)};
  }}),'finished');
  assert.deepEqual(received,['c','a','b']);
  assert.deepEqual(saved,['c','a','b']);
});

test('pending local validation is bounded and the queue can still resume at capacity',async()=>{
  const {run,rows,received}=fixture();
  rows.push({token:'d',phase:'pending'});
  for (const only of rows.slice(0,3)) {
    assert.equal(await run({only,validate:async()=>{throw Error('worker-error');}}),'failed');
  }
  assert.equal(await run({only:rows[3]}),'full');
  assert.deepEqual(received,['a','b','c']);
  assert.equal(await run(),'finished');
  assert.deepEqual(received,['a','b','c','d']);
});
