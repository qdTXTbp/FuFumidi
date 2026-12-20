// swarm-tune: 乐句级增量渲染纯函数（L71）。只测前端派生的 WAV/指纹/窗口逻辑，
// 不依赖 Electron 或真实引擎；真实引擎证据另见 _artifacts/transfer-700/swarm-tune-report.md。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitPhrases, phraseSignature, phraseWindows, parseWav, sliceSegment, composeSegments, PHRASE_GAP_BEATS } from '../src/core/phrase_render.js';
import { encodeWav16 } from '../src/core/utau_tools.js';

const note = (i, s, d, p = 60, l = 'a') => ({ id: 'n' + i, startBeat: s, durBeat: d, pitch: p, lyric: l });

test('swarm-tune L71: splitPhrases 按间隙边界切句且 gap 恰为空隙 <= 阈值不切', () => {
  assert.equal(PHRASE_GAP_BEATS, 1);
  const notes = [note(0, 0, 1), note(1, 2, 1), note(2, 4.5, 1), note(3, 5, 1)];
  const ph = splitPhrases(notes, 1);
  assert.equal(ph.length, 2, '0-2 间隔 1 合并；2.5 之后间隔 1.5 应切句');
  assert.deepEqual(ph[0].idx, [0, 1]);
  assert.deepEqual(ph[1].idx, [2, 3]);
  assert.equal(ph[0].startBeat, 0);
  assert.equal(ph[0].endBeat, 3);
  assert.equal(ph[1].endBeat, 6);
  // 输入乱序时返回原始下标（与 payload 下标一一对应）
  const shuffled = splitPhrases([notes[3], notes[0], notes[2], notes[1]], 1);
  assert.deepEqual(shuffled.flatMap(p => p.idx), [1, 3, 2, 0]);
});

test('swarm-tune L71: phraseSignature 对这句 payload 与上下文任一字段敏感', () => {
  const a = phraseSignature([note(0, 0, 1, 60, 'a')], 'ctx');
  assert.equal(phraseSignature([note(0, 0, 1, 60, 'a')], 'ctx'), a, '同输入稳定');
  assert.notEqual(phraseSignature([note(0, 0, 1, 61, 'a')], 'ctx'), a, '音高改变签名');
  assert.notEqual(phraseSignature([note(0, 0, 1, 60, 'i')], 'ctx'), a, '歌词改变签名');
  assert.notEqual(phraseSignature([note(0, 0, 1.1, 60, 'a')], 'ctx'), a, '时值改变签名');
  assert.notEqual(phraseSignature([note(0, 0, 1, 60, 'a')], 'ctx2'), a, '上下文改变签名');
  assert.notEqual(phraseSignature([{ ...note(0, 0, 1), vibrato: true }], 'ctx'), a, '颤音改变签名');
});

test('swarm-tune L71: phraseWindows 首尾相接且最后一句延伸到 totalMs', () => {
  const notes = [note(0, 0, 1), note(1, 4.5, 1), note(2, 8, 2)];
  const ph = splitPhrases(notes, 1);
  assert.equal(ph.length, 3);
  const wins = phraseWindows(ph, 120, 7000);
  assert.equal(wins[0].startMs, 0);
  assert.equal(wins[0].endMs, (1 + 4.5) / 2 * 500, '切点在静音中点 (1+4.5)/2 拍');
  assert.equal(wins[1].startMs, wins[0].endMs, '相邻窗口首尾相接');
  assert.equal(wins[1].endMs, (5.5 + 8) / 2 * 500);
  assert.equal(wins[2].startMs, wins[1].endMs);
  assert.equal(wins[2].endMs, 7000, '最后一句覆盖尾音到总时长');
  // BPM 变化直接改变窗口毫秒位置
  const w90 = phraseWindows(ph, 90, 9000);
  assert.equal(w90[0].endMs, 2.75 * (60000 / 90));
});

test('swarm-tune L71: WAV 切片/拼接在绝对时间轴保真，不重叠相加', () => {
  const sr = 8000;
  const data = new Float32Array(sr);
  for (let i = 0; i < data.length; i++) data[i] = Math.sin(2 * Math.PI * 440 * i / sr) * 0.25;
  const wav = parseWav(encodeWav16(data, sr));
  assert.equal(wav.bad, undefined);
  assert.equal(wav.sr, sr);
  assert.equal(wav.frames, sr);
  const a = sliceSegment(wav, 0, 300); // 0..300ms
  const b = sliceSegment(wav, 300, 600);
  const c = sliceSegment(wav, 600, 800);
  const out = composeSegments([
    { bytes: a.bytes, startMs: 0 },
    { bytes: b.bytes, startMs: 300 },
    { bytes: c.bytes, startMs: 600 },
  ], 800, sr);
  const got = parseWav(out);
  assert.equal(got.sr, sr);
  assert.equal(got.frames, Math.round(0.8 * sr));
  // PCM16 量化误差内保真；边界处不得出现两倍叠加
  for (const i of [0, 123, Math.round(0.3 * sr) - 1, Math.round(0.3 * sr), Math.round(0.6 * sr), got.frames - 1]) {
    assert.ok(Math.abs(got.data[i] - data[i]) < 2e-4, `sample ${i}: ${got.data[i]} vs ${data[i]}`);
  }
});

test('cached PCM16 segments preserve every signed value and respect input byte offsets', () => {
  const bytes = encodeWav16(new Float32Array(65536), 8000);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < 65536; i++) view.setUint16(44 + i*2, i, true);
  const ipc = new Uint8Array(bytes.length + 5);
  ipc.set(bytes, 3);
  const packed = parseWav(ipc.subarray(3, 3 + bytes.length), true);
  assert.equal(packed.pcm16.buffer, ipc.buffer);
  const segments = [sliceSegment(packed, 0, 3123.625), sliceSegment(packed, 3123.625, 8200)];
  ipc.fill(0);
  assert.deepEqual(composeSegments(segments, 8192, 8000), bytes);
  const clipped = composeSegments([{ ...segments[0], startMs: 5 }], 10, 8000);
  assert.ok(clipped.subarray(44, 124).every(x => x === 0));
  assert.deepEqual(clipped.subarray(124), bytes.subarray(44, 124));
});

test('invalid headers and truncated engine payloads never become silent cache hits', () => {
  const original = encodeWav16(new Float32Array(7), 44100);
  assert.equal(parseWav(original.subarray(0, -1), true).bad, true);
  for (const [offset, value] of [[16, 12], [20, 7], [22, 0], [34, 4]]) {
    const broken = original.slice();
    new DataView(broken.buffer).setUint16(offset, value, true);
    assert.equal(parseWav(broken, true).bad, true);
  }
});

test('24-bit samples retain their sign, stereo float audio uses the decoder fallback', () => {
  const pcm = encodeWav16(new Float32Array(3), 8000);
  const dv = new DataView(pcm.buffer);
  dv.setUint16(32, 3, true);
  dv.setUint16(34, 24, true);
  pcm.set([0, 0, 128, 255, 255, 127], 44);
  assert.deepEqual([...parseWav(pcm, true).data], [-1, 1 - 1/8388608]);
  const stereo = encodeWav16(new Float32Array(4), 8000);
  const view = new DataView(stereo.buffer);
  view.setUint16(20, 3, true);
  view.setUint16(22, 2, true);
  view.setUint16(32, 8, true);
  view.setUint16(34, 32, true);
  view.setFloat32(44, .75, true);
  view.setFloat32(48, -.25, true);
  const mixed = composeSegments([{ bytes: stereo, startMs: 0 }], .125, 8000);
  assert.deepEqual(mixed, encodeWav16([.25], 8000));
  view.setFloat32(44, NaN, true);
  assert.equal(parseWav(stereo, true).bad, true);
});
