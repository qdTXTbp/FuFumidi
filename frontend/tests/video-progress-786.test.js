import { test } from 'node:test';
import assert from 'node:assert/strict';
import { videoProgressReporter, frameProgress } from '../src/core/video-progress.js';

test('both video paths use one bounded whole-task percentage, never 100 before commit', () => {
  assert.deepEqual([0,.2,.5,1,4,NaN].map(frameProgress),[20,35,59,97,97,20]);
});

test('frame progress is independent of encoder chunks, throttled and monotone', async () => {
  const calls = [];
  let now = 0;
  const bridge = { videoExportWrite:async (...args) => { calls.push(args); return {ok:true}; } };
  const meter = videoProgressReporter(bridge, {id:'own',frameProgress:true}, () => now);
  assert.equal(await meter(20),20); now = 47; assert.equal(await meter(23),20);
  now = 130; assert.equal(await meter(36),36);
  now = 350; await meter(35); await meter(Infinity); await meter(67); await meter(97);
  assert.equal(await videoProgressReporter(bridge, {id:'legacy'})(80),80);
  assert.deepEqual(calls, [20,36,67,97].map(x => ['own',null,x]));
});

test('a task-center cancellation is distinguishable from a stream failure', async () => {
  const stream = {id:'own',frameProgress:true};
  await assert.rejects(videoProgressReporter({videoExportWrite:async()=>({canceled:true})},stream)(24),{name:'AbortError'});
  await assert.rejects(videoProgressReporter({videoExportWrite:async()=>({error:'write failed'})},stream)(42),/write failed/);
});
