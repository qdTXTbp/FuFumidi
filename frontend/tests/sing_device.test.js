import test from 'node:test';
import assert from 'node:assert/strict';
import { rememberDevice, renderedDevice } from '../src/core/sing_device.js';

test('DiffSinger A/B revisions keep independent devices and fallback notices', () => {
  const old = new Uint8Array([1]), current = new Uint8Array([1]);
  rememberDevice(old, { provider: 'DmlExecutionProvider' });
  rememberDevice(current, {
    providers: ['CUDAExecutionProvider', 'CPUExecutionProvider', 'CPUExecutionProvider'],
    fallbackReason: 'runtime',
  });
  assert.deepEqual(renderedDevice(current), { label: 'CUDA + CPU', reason: 'runtime' });
  assert.deepEqual(renderedDevice(old), { label: 'DirectML', reason: null });
  assert.equal(renderedDevice(null), null);
});

test('ignore malformed or unknown device diagnostics', () => {
  const audio = new Uint8Array([1]);
  rememberDevice(audio, { providers: ['invalid'] });
  assert.equal(renderedDevice(audio), null);
  rememberDevice(audio, { provider: 'CPUExecutionProvider', fallbackReason: 'raw error' });
  assert.deepEqual(renderedDevice(audio), { label: 'CPU', reason: null });
});
