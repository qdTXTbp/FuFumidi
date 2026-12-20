import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIdleRenderQueue } from '../src/core/sing_idle.js';

const job = (id = 'lead') => ({ id, track: {}, project: {}, signature: 'a', take: {} });

function setup(render) {
  const state = { enabled: true, busy: false, paused: false, jobs: [job()] };
  const timers = new Map();
  const started = [];
  const status = {};
  let token = 0;
  const queue = createIdleRenderQueue({
    read: () => state,
    render(id, accept) { started.push(id); return render(id, accept); },
    publish(phase, error) { Object.assign(status, { phase, error }); },
    schedule(task, delay) {
      assert.ok(delay >= 1000);
      timers.set(++token, task);
      return token;
    },
    cancel(key) { timers.delete(key); },
  });
  function fire() {
    assert.equal(timers.size, 1);
    const [key, task] = timers.entries().next().value;
    timers.delete(key);
    return task();
  }
  queue.update();
  return { queue, state, timers, started, status, fire };
}

test('debounce edits of a still-stale track and recheck busy/paused at dispatch', async () => {
  const { queue, state, timers, started, status, fire } = setup(() => { state.jobs = []; });
  state.jobs = [{ ...state.jobs[0], signature: 'changed again' }];
  queue.update();
  assert.deepEqual([...timers.keys()], [2]);
  state.busy = true;
  await fire();
  assert.equal(status.phase, 'paused');
  assert.deepEqual(started, []);
  state.busy = false;
  state.paused = true;
  queue.update();
  assert.equal(timers.size, 0);
  state.paused = false;
  queue.update();
  await fire();
  assert.deepEqual(started, ['lead']);
  assert.equal(status.phase, 'idle');
  assert.equal(timers.size, 0);
});

test('own busy flag does not invalidate a result or enqueue a duplicate', async () => {
  const { queue, state, timers, fire } = setup((id, accept) => {
    state.busy = true;
    queue.update();
    assert.equal(accept(), true);
    assert.equal(timers.size, 0);
    state.jobs = [];
    state.busy = false;
  });
  await fire();
  assert.equal(timers.size, 0);
});

for (const key of ['project', 'take', 'track', 'signature', 'paused', 'enabled', 'dispose']) {
  test('discard an in-flight result after changing ' + key, async () => {
    let finish, valid;
    const { state, queue, fire, timers } = setup((id, accept) => {
      valid = accept;
      return new Promise(resolve => { finish = resolve; });
    });
    const running = fire();
    assert.equal(valid(), true);
    if (key === 'dispose') queue.dispose();
    else if (key in state) {
      state[key] = !state[key];
      queue.update();
      state[key] = !state[key]; // Reopening cannot resurrect the old ticket.
    } else state.jobs = [{ ...state.jobs[0], [key]: 'other' }];
    queue.update();
    assert.equal(valid(), false);
    assert.equal(timers.size, 0);
    finish('obsolete');
    await running;
    assert.equal(timers.size, key === 'dispose' ? 0 : 1);
  });
}

test('one failed voice cannot starve others or trigger a loop, manual retry works', async () => {
  const { state, queue, fire, timers, started, status } = setup(id => {
    if (id === 'lead') throw new Error('missing engine');
    state.jobs = state.jobs.filter(item => item.id !== id);
  });
  state.jobs.push(job('chorus'));
  await fire();
  await fire();
  assert.deepEqual(started, ['lead', 'chorus']);
  assert.deepEqual(status, { phase: 'failed', error: 'missing engine' });
  queue.update();
  assert.equal(timers.size, 0);
  queue.retry();
  await fire();
  assert.deepEqual(started, ['lead', 'chorus', 'lead']);
  state.jobs = [{ ...state.jobs[0], signature: 'repaired' }];
  queue.update();
  assert.equal(timers.size, 1);
  queue.dispose();
  assert.equal(timers.size, 0);
});

test('a nominal success without a fresh take requires manual retry', async () => {
  const { status, timers, fire } = setup(() => '');
  await fire();
  assert.equal(status.phase, 'failed');
  assert.equal(timers.size, 0);
});
