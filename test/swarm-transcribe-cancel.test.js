'use strict';
// L66: transcription cancellation in startup, resident-worker and one-shot fallback phases.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeQueueHarness, waitFor, delay } = require('./swarm-transcribe-harness.js');

const isWorker = (c) => c.args && c.args[1] === 'worker';
const isOneShot = (c) => c.args && c.args[1] === 'convert';

test('L66 startup: cancel before the queued inference ticket is granted never starts a worker', async (t) => {
  const h = makeQueueHarness(t);
  const hold = h.center.requestInference('separate');
  assert.equal(await hold.ready, true);
  const p = h.convert({ id: 'queued1' });
  await waitFor(() => h.center.list().some((x) => x.kind === 'transcribe' && x.title.includes('song')), 1000, 'task registration');
  assert.equal(h.spawned.length, 0, 'still waiting at the gate — no process yet');
  const task = h.center.list().find((x) => x.kind === 'transcribe');
  const r = await h.center.cancel(task.id);
  assert.deepEqual(r, { ok: true });
  const out = await p;
  assert.equal(out.ok, false);
  assert.equal(out.canceled, true);
  assert.equal(h.spawned.length, 0, 'cancelled queued job must not fall back to one-shot');
  assert.equal(h.center.get(task.id).status, 'canceled');
  assert.equal(h.pluginEvents.length, 0);
  hold.release();
});

test('L66 startup: cancel during worker spawn sends no request, leaves no fallback, and does not poison the next job', async (t) => {
  let h;
  let fired = false;
  h = makeQueueHarness(t, {
    onSpawn(child) {
      if (!fired) {
        fired = true;
        // The worker process has been spawned but engineWorkerConvert has not yet
        // registered a pending request (it is awaiting the supervisor ensure()).
        const ret = h.cancel('startup1');
        assert.deepEqual(ret, { ok: true });
      }
    },
  });
  const first = await h.convert({ id: 'startup1' });
  assert.equal(first.ok, false);
  assert.equal(first.canceled, true);
  assert.equal(h.spawned.length, 1);
  const worker = h.spawned[0];
  assert.equal(isWorker(worker), true);
  assert.equal(worker.stdin.writes.length, 0, 'cancelled startup must not send inference');
  assert.equal(worker.killCalls, 0, 'spawn startup cancel must not kill an unrelated/new request');

  // Next job reuses the started worker; old cancel id must not kill it.
  const next = h.convert({ id: 'next1' });
  await waitFor(() => worker.stdin.writes.length === 1, 1000, 'next request write');
  assert.equal(h.spawned.length, 1, 'next job reuses the idle worker');
  const req = JSON.parse(worker.stdin.writes[0]);
  assert.match(req._id, /^w\d+$/);
  const oldCancel = await h.cancel('startup1');
  assert.equal(oldCancel.ok, false, 'old id is no longer pending');
  assert.equal(worker.killCalls, 0, 'cancel of old job must not kill the new job');
  fs.writeFileSync(path.join(h.root, 'next1.mid'), 'midi');
  worker.emitOut('###RESULT ' + JSON.stringify({ _id: req._id, ok: true, out: path.join(h.root, 'next1.mid') }) + '\n');
  const nextOut = await next;
  assert.equal(nextOut.ok, true);
  assert.equal(nextOut.out, path.join(h.root, 'next1.mid'));
  assert.equal(h.spawned.length, 1);
});

test('L66 resident worker: cancel stops worker, cancelled job never falls back, sibling settles and falls back exactly once', async (t) => {
  const h = makeQueueHarness(t);
  const pA = h.convert({ id: 'A', __slots: 1 });
  const pB = h.convert({ id: 'B', __slots: 1, out: path.join(h.root, 'B.mid') });
  await waitFor(() => h.spawned.length === 1 && h.spawned[0].stdin.writes.length === 2, 1500, 'two worker requests');
  const worker = h.spawned[0];
  assert.equal(isWorker(worker), true);
  const reqs = worker.stdin.writes.map((s) => JSON.parse(s));
  assert.equal(reqs.length, 2);
  assert.notEqual(reqs[0]._id, reqs[1]._id);

  const c = await h.cancel('A');
  assert.deepEqual(c, { ok: true });
  const outA = await pA;
  assert.deepEqual(outA, { ok: false, canceled: true });
  assert.equal(worker.killCalls, 1, 'resident worker is killed for the cancelled job');
  assert.equal(h.center.list().find((x) => x.title.includes('song') && x.status === 'canceled') !== undefined, true);

  // B is a sibling on the same worker: it must reject/fallback (not hang), and only B starts one-shot.
  await waitFor(() => h.spawned.length === 2, 2000, 'fallback spawn for sibling B');
  await delay(15);
  assert.equal(h.spawned.length, 2, 'exactly one fallback spawn for B; A must not spawn one');
  const oneShot = h.spawned[1];
  assert.equal(isOneShot(oneShot), true, 'fallback is the one-shot convert entrypoint');
  assert.ok(oneShot.args.includes(path.join(h.root, 'B.mid')));
  assert.equal(oneShot.stdin.writes.length, 0);
  // Finish the one-shot fallback.
  fs.writeFileSync(path.join(h.root, 'B.mid'), 'midi-b');
  oneShot.emitOut('###RESULT ' + JSON.stringify({ ok: true, out: path.join(h.root, 'B.mid'), note_count: 2 }) + '\n');
  oneShot.closeWith(0);
  const outB = await pB;
  assert.equal(outB.ok, true);
  assert.equal(outB.out, path.join(h.root, 'B.mid'));
  assert.equal(oneShot.killCalls, 0);
  assert.equal(h.pluginEvents.filter(([ev]) => ev === 'transcribe-done').length, 1);
  assert.equal(h.spawned.length, 2);
});

test('L66 fallback one-shot: forced spawn cancel kills only that process and never re-launches inference', async (t) => {
  const h = makeQueueHarness(t);
  const p = h.convert({ id: 'fallback1', forceSpawn: true });
  await waitFor(() => h.spawned.length === 1, 1500, 'one-shot spawn');
  const oneShot = h.spawned[0];
  assert.equal(isOneShot(oneShot), true);
  assert.equal(h.center.list().find((x) => x.kind === 'transcribe').status, 'running');
  const c = await h.cancel('fallback1');
  assert.deepEqual(c, { ok: true });
  assert.equal(oneShot.killCalls, 1, 'cancel actually kills the spawned fallback process');
  const out = await p;
  assert.deepEqual(out, { ok: false, canceled: true });
  await delay(25);
  assert.equal(h.spawned.length, 1, 'no second process after cancelled fallback');
  const task = h.center.list().find((x) => x.kind === 'transcribe');
  assert.equal(task.status, 'canceled');
  assert.equal(task.result, undefined);
  assert.equal(h.pluginEvents.filter(([ev]) => ev === 'transcribe-done').length, 0);
});

test('L66 worker crash: pending rejects and falls back to one-shot exactly once (BUG-1 regression)', async (t) => {
  const h = makeQueueHarness(t);
  const p = h.convert({ id: 'crash1' });
  await waitFor(() => h.spawned.length === 1 && h.spawned[0].stdin.writes.length === 1, 1500, 'worker request');
  const worker = h.spawned[0];
  assert.equal(isWorker(worker), true);
  worker.emitOut('###LOG ' + JSON.stringify({ _id: JSON.parse(worker.stdin.writes[0])._id, line: '崩溃前日志' }) + '\n');
  worker.closeWith(1);
  await waitFor(() => h.spawned.length === 2, 1500, 'one-shot fallback after worker crash');
  assert.equal(isOneShot(h.spawned[1]), true, '崩溃的 worker 必须回退一次性进程');
  assert.equal(h.spawned.length, 2, '只回退一次，不重复推理');
  const outPath = path.join(h.root, 'crash1.mid');
  fs.writeFileSync(outPath, 'midi');
  h.spawned[1].emitOut('###RESULT ' + JSON.stringify({ ok: true, out: outPath, note_count: 3 }) + '\n');
  h.spawned[1].closeWith(0);
  const out = await p;
  assert.equal(out.ok, true, '崩溃后一次性回退成功，pending Promise 不得挂死');
  assert.equal(out.out, outPath);
  assert.equal(h.spawned.length, 2);
  const task = h.center.list().find((x) => x.kind === 'transcribe');
  assert.equal(task.status, 'done');
  assert.equal(h.pluginEvents.filter(([ev]) => ev === 'transcribe-done').length, 1);
});

test('L66 new task after resident cancel is not affected by the old worker close event and cannot be killed by old id', async (t) => {
  const h = makeQueueHarness(t);
  const pA = h.convert({ id: 'old' });
  await waitFor(() => h.spawned.length === 1 && h.spawned[0].stdin.writes.length === 1, 1500, 'old worker request');
  const oldWorker = h.spawned[0];
  assert.deepEqual(await h.cancel('old'), { ok: true });
  assert.deepEqual(await pA, { ok: false, canceled: true });
  // Start the new job immediately, before the old worker's asynchronous close event has fired.
  const pB = h.convert({ id: 'new' });
  await waitFor(() => h.spawned.length === 2 && h.spawned[1].stdin.writes.length === 1, 1500, 'new worker request');
  const newWorker = h.spawned[1];
  assert.equal(isWorker(newWorker), true);
  assert.notEqual(newWorker, oldWorker);
  await delay(15); // let old close event arrive
  assert.equal(newWorker.exitCode, null, 'old close must not stop the new worker');
  assert.equal(newWorker.killCalls, 0);
  const staleCancel = await h.cancel('old');
  assert.equal(staleCancel.ok, false, 're-cancelling old id must not match the new request');
  assert.equal(newWorker.killCalls, 0);
  const req = JSON.parse(newWorker.stdin.writes[0]);
  fs.writeFileSync(path.join(h.root, 'new.mid'), 'midi-new');
  newWorker.emitOut('###LOG ' + JSON.stringify({ _id: req._id, line: '[推理] 新任务继续' }) + '\n');
  newWorker.emitOut('###RESULT ' + JSON.stringify({ _id: req._id, ok: true, out: path.join(h.root, 'new.mid') }) + '\n');
  const outNew = await pB;
  assert.equal(outNew.ok, true);
  assert.equal(outNew.out, path.join(h.root, 'new.mid'));
  assert.equal(h.spawned.length, 2, 'no additional spawn after cancel');
});
