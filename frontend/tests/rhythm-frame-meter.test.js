import test from 'node:test';
import assert from 'node:assert/strict';
import { createFrameMeter, frameReading } from '../src/core/rhythm/frame-meter.js';

test('measure whole elapsed windows from the first visible frame, regardless of page age', () => {
  for (const fps of [30, 60, 120, 240]) {
    const meter = createFrameMeter();
    for (let i = 0; i < fps; i++) assert.equal(meter.sample(16000 + 1000*i/fps), null);
    const first = meter.sample(17000);
    assert.equal(first.fps, fps);
    assert.equal(first.count, fps);
    assert.ok(Math.abs(first.p95 - 1000/fps) < 1e-7);
    assert.equal(first.sequence, 1);
    assert.equal(meter.sample(18000).sequence, 2);
  }
});

test('throttling, sparse windows and long active frames never clear the HUD indefinitely', () => {
  const meter = createFrameMeter();
  meter.sample(0);
  assert.equal(meter.sample(800), null);
  const frame = meter.sample(1000);
  assert.deepEqual(frame, { sequence:1, count:2, elapsed:1000, fps:2, p95:800, worst:800 });
  for (let i=2; i<=14; i++) {
    const sparse = meter.sample(i*1000);
    assert.equal(sparse.sequence, i);
    assert.equal(frameReading(sparse), '1.0 FPS · P95 1000.0 ms');
  }
  assert.equal(frameReading(meter.sample(16000)), '0.5 FPS · P95 2000.0 ms');
});

test('a pause clears the old baseline, consecutive windows share a boundary without overlap', () => {
  const meter = createFrameMeter();
  for (const at of [NaN, undefined, 20, 350, 350]) assert.equal(meter.sample(at), null);
  meter.reset();
  assert.equal(meter.sample(62000), null);
  for (let i=1; i<=19; i++) assert.equal(meter.sample(62000+i*40), null);
  const stats=meter.sample(63000);
  assert.equal(stats.count,20);
  assert.equal(stats.p95,40);
  assert.equal(stats.worst,240);
  assert.equal(stats.fps,20);
  assert.equal(meter.sample(63000),null);
  assert.equal(meter.sample(62900),null);
  assert.equal(meter.sample(63900).count,1);
});
