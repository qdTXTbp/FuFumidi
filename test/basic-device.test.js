'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {makeQueueHarness, waitFor} = require('./swarm-transcribe-harness.js');

for (const device of ['cpu','auto']) {
  test('Basic Pitch keeps '+device+' preference when the worker falls back to CLI',async t=>{
    const h=makeQueueHarness(t);
    const promise=h.convert({id:'device-'+device,mode:'universal',model:'basic',basic_device:device,suppress_octaves:device==="cpu"});
    await waitFor(()=>h.spawned[0]?.stdin.writes.length,2000,'worker request');
    const worker=h.spawned[0];
    const request=JSON.parse(worker.stdin.writes[0]);
    assert.equal(request.basic_device,device);
    assert.equal(!!request.suppress_octaves,device==='cpu');
    worker.emitOut('###RESULT '+JSON.stringify({_id:request._id,ok:false,error:'worker unavailable'})+'\n');
    await waitFor(()=>h.spawned.length===2,2000,'CLI fallback');
    const cli=h.spawned[1];
    const i=cli.args.indexOf('--basic-device');
    assert.ok(i>0);
    assert.equal(cli.args[i+1],device);
    assert.equal(cli.args.includes('--suppress-octaves'),device==='cpu');
    fs.writeFileSync(request.out,'MThd');
    const execution={engine:'Basic Pitch',device:'cpu',requested:device==='cpu'?'cpu':'cuda',
      fallback:device==='cpu'?null:'GPU_INIT',cached:false};
    cli.emitOut('###RESULT '+JSON.stringify({ok:true,out:request.out,note_count:16,execution})+'\n');
    cli.closeWith(0);
    const result=await promise;
    assert.equal(result.ok,true);
    assert.deepEqual(result.execution,execution);
    assert.deepEqual(h.center.list().find(item=>item.kind==='transcribe').result.execution,execution);
  });
}
