import test from 'node:test';
import assert from 'node:assert/strict';
import { SingTransport } from '../src/core/sing_transport.js';

function mockAudio(t) {
  const decodedAt = [];
  const rendered = [];
  class Context {
    constructor(channels, length, rate) {
      Object.assign(this, { channels, length, sampleRate: rate, sources: [], destination: {} });
    }
    async decodeAudioData() {
      decodedAt.push(this.sampleRate);
      return { duration: 2, length: 2 * this.sampleRate, sampleRate: this.sampleRate, numberOfChannels: 2 };
    }
    createBufferSource() {
      const source = {
        playbackRate: {}, connect() {}, start(at, offset, duration) { this.times = { at, offset, duration }; },
      };
      this.sources.push(source);
      return source;
    }
    createGain() { return { gain: {}, connect() {} }; }
    async startRendering() { rendered.push(this); return this; }
  }
  const old = globalThis.window;
  t.after(() => {
    if (old === undefined) delete globalThis.window;
    else globalThis.window = old;
  });
  globalThis.window = { OfflineAudioContext: Context };
  return { transport: new SingTransport(new Context(2, 1, 48000)), decodedAt, rendered };
}

test('project-rate decode skips monitor-rate conversion and only reuses matching buffers', async t => {
  const { transport, decodedAt } = mockAudio(t);
  const item = { bytes: new Uint8Array(8) };
  for (const rate of [96000, 96000, 192000, 48000, 44100, 0]) {
    assert.equal(await transport.load([item], { sampleRate: rate }), 1);
    assert.equal(transport.lanes[0].buf.sampleRate, rate || 48000);
    assert.equal((await transport.renderOffline()).sampleRate, rate || 48000);
  }
  assert.deepEqual(decodedAt, [96000, 192000, 48000, 44100, 48000]);
  transport.clear();
});

test('explicit project rate controls stereo mix regardless of first source, trim and monitor speed', async t => {
  const { transport } = mockAudio(t);
  const lanes = [{ buf: { duration: 2, sampleRate: 44100 }, skipMs: 250, trimMs: 250 },
    { buf: { duration: 1, sampleRate: 96000 } }];
  transport.lanes = lanes;
  transport.setRate(1.5);
  for (const rate of [44100, 48000, 96000, 192000]) {
    const out = await transport.renderOffline({ sampleRate:rate });
    assert.equal(out.sampleRate, rate);
    assert.equal(out.channels, 2);
    assert.equal(out.length, Math.ceil(1.8 * rate));
    assert.equal(out.sources.length, 2);
    assert.equal(out.sources[0].playbackRate.value, 1);
    assert.deepEqual(out.sources[0].times, { at:0, offset:0.25, duration:1.5 });
    transport.lanes = [...lanes].reverse();
    assert.equal((await transport.renderOffline(rate)).length, out.length);
    transport.lanes = lanes;
  }
  assert.equal((await transport.renderOffline()).sampleRate, 44100);
});

test('unsupported rates and oversized offline buffers fail before allocation', async t => {
  const { transport, rendered } = mockAudio(t);
  const lanes = [{ buf: { duration: 20000, sampleRate: 48000 } }];
  transport.lanes = lanes;
  for (const rate of [-1, NaN, Infinity, 44100.5, 384000, '48000']) {
    await assert.rejects(transport.renderOffline({ sampleRate:rate }), RangeError);
    await assert.rejects(transport.load([], { sampleRate:rate }), RangeError);
    assert.equal(transport.lanes, lanes);
  }
  await assert.rejects(transport.renderOffline(192000), RangeError);
  assert.equal(rendered.length, 0);
});
