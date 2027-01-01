import assert from 'node:assert/strict';
import test from 'node:test';
import { shortPianoWave, PIANO_PARTIALS } from '../src/core/piano-wave.js';

function engine(sampleRate = 48000) {
  return {
    sampleRate, createBufferSource() {}, getOutputTimestamp() {},
    createBuffer(num, length, rate) {
      assert.equal(num, 1);
      assert.equal(rate, sampleRate);
      const pcm = new Float32Array(length);
      return { getChannelData:()=>pcm };
    }
  };
}
test('real-time piano retains velocity-independent waveform, pitch and inharmonicity', () => {
  for (const rate of [44100, 48000, 96000]) {
    const ctx = engine(rate);
    for (const freq of [8.1758, 27.5, 440, 440 * 2 ** (3/12), 4186.01]) {
      const buf = shortPianoWave(ctx, freq, .44);
      assert.equal(shortPianoWave(ctx, freq, .78), buf);
      const pcm = buf.getChannelData(0);
      assert.ok(pcm.length >= rate);
      for (let i = 0; i < pcm.length; i += 97) {
        let sample = 0;
        for (const [k, gain] of PIANO_PARTIALS) {
          const hz = Math.fround(k * freq);
          if (hz < rate / 2) sample += gain * Math.sin(i * 2 * Math.PI * hz / rate);
        }
        assert.ok(Math.abs(pcm[i] - sample) < 2e-6);
      }
    }
  }
});

test('single-context bounded LRU, offline rendering and long releases bypass cache', () => {
  const ctx = engine();
  const first = shortPianoWave(ctx, 440, .5);
  assert.notEqual(shortPianoWave(engine(), 440, .5), first);
  assert.equal(shortPianoWave(ctx, 440, 1.00001), null);
  assert.equal(shortPianoWave(ctx, 440, NaN), null);
  assert.equal(shortPianoWave({...ctx, getOutputTimestamp:undefined}, 440, .5), null);
  for (let i = 0; i < 67; i++) shortPianoWave(ctx, 450 + i, .5);
  assert.notEqual(shortPianoWave(ctx, 440, .5), first);
});
