import test from 'node:test';
import assert from 'node:assert/strict';
import { videoWav } from '../src/core/export_audio.js';

test('video PCM uses shared peak across blocks, keeps channel order and avoids boosting quiet input', async () => {
  const length = 262145;
  const channels = [new Float32Array(length), new Float32Array(length)];
  const buf = { numberOfChannels: 2, sampleRate: 44100, length, getChannelData: c => channels[c] };
  channels[0][0] = 1;
  channels[1][0] = -.5;
  channels[0][1] = Infinity;
  channels[1][length - 1] = 2;
  const progress = [];
  const pcm = new DataView((await videoWav(buf, v => progress.push(v))).buffer);
  assert.equal(pcm.byteLength, 44 + 4 * length);
  assert.equal(pcm.getUint32(40,true),length * 4);
  assert.equal(pcm.getInt16(44,true),14602);
  assert.equal(pcm.getInt16(46,true),-7301);
  assert.equal(pcm.getInt16(48,true),0);
  assert.equal(pcm.getInt16(pcm.byteLength-2,true),29204);
  assert.equal(progress.at(-1),1);
  assert.ok(progress.every((v,i) => i===0 || progress[i-1]<=v));
  channels[0][0]=.25;
  assert.equal(new DataView((await videoWav({ ...buf, length: 1 })).buffer).getInt16(44,true),8192);
});
