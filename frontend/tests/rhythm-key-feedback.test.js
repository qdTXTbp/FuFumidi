import test from 'node:test';
import assert from 'node:assert/strict';
import { keyLights, responseScale } from '../src/core/rhythm/key-feedback.js';

const fixture = speed => ({
  now: 1000, lanes: 6, options: {speed},
  chart: {targets: [{lane: 2}]}, holds: new Map(),
  hits: [{lane: 0, at: 980, points: 1}, {lane: 1, at: 990, points: 0},
    {lane: 3, at: 1000, points: 2}, {lane: 6, at: 1000, points: 2},
    {lane: 4, at: 1001, points: 2}, {lane: 5, at: 760, points: 2}]
});

test('key feedback reflects the accepted lanes of a chord, ignoring misses, pedal and future notes', () => {
  const sim = fixture(1);
  const snapshot = structuredClone(sim);
  assert.equal(keyLights(sim), 0b001001);
  assert.deepEqual(sim, snapshot);
});

test('a 96 ms pulse is independent of practice speed and does not extend a held note', () => {
  for (const speed of [.5, 1, 1.5, 2]) {
    const sim = fixture(speed);
    sim.hits = sim.hits.slice(2, 3);
    sim.holds.set(2, {i: 0});
    sim.now += 95 * speed;
    assert.equal(keyLights(sim), 0b001100);
    sim.now += speed;
    assert.equal(keyLights(sim), 0b000100);
    sim.holds.clear();
    assert.equal(keyLights(sim), 0);
  }
});

test('hit labels never expand beyond the safe gap, reduced motion removes the impulse', () => {
  for (let t = 0; t <= 1; t += .01) {
    assert.equal(responseScale(t, true), 1);
    assert.ok(responseScale(t, false) <= 1 && responseScale(t, false) >= .88);
  }
  assert.equal(responseScale(.35, false), 1);
});
