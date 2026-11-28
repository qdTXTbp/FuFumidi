// MIDI 文本编码：日文 MIDI 的歌词/轨名是 Shift-JIS，必须能正确解开、并按原编码写回。
//
// 旧实现解析时无条件 TextDecoder('utf-8')，Shift-JIS 的日文歌词整句变成「�」——
// 这就是「MIDI 里的日语支持不全」。这里钉住四件事：
//   1. SJIS 字节解得对，且 enc 标为 sjis；
//   2. UTF-8 字节仍走 UTF-8（纯 ASCII 不会被误判成 SJIS）；
//   3. 导出按原编码写回（字节级还原），新加的无 enc 歌词跟随轨道编码；
//   4. SJIS 编不出的字符（简体汉字）整条退回 UTF-8，不写 '?'。
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMidi, encodeMidi, buildSong, decodeMidiText, encodeMidiText } from '../src/core/midi.js';

const vlq = (n) => { const out = [n & 0x7f]; n >>= 7; while (n > 0) { out.unshift((n & 0x7f) | 0x80); n >>= 7; } return out; };
const bytes = (s) => Array.from(new TextEncoder().encode(s));

function rawMidi(trackEvents) {
  const track = trackEvents.flat();
  const len = track.length;
  const hdr = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0];
  const trk = [0x4d, 0x54, 0x72, 0x6b, (len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255];
  return new Uint8Array([...hdr, ...trk, ...track]);
}
const evName = (b) => [0x00, 0xff, 0x03, ...vlq(b.length), ...b];
const evLyric = (b) => [0x00, 0xff, 0x05, ...vlq(b.length), ...b];
const evNote = [0x00, 0x90, 60, 100];
const evOff = [0x83, 0x60, 0x80, 60, 64];     // delta 480 → note off
const evEot = [0x00, 0xff, 0x2f, 0x00];

// "あい" 的 Shift-JIS 字节
const SJIS_AI = [0x82, 0xa0, 0x82, 0xa2];

test('decodeMidiText：Shift-JIS 日文解得对、标 sjis', () => {
  const r = decodeMidiText(Uint8Array.from(SJIS_AI));
  assert.equal(r.text, 'あい');
  assert.equal(r.enc, 'sjis');
});

test('decodeMidiText：UTF-8 日文不会被误判成 SJIS', () => {
  const r = decodeMidiText(Uint8Array.from(bytes('あい')));
  assert.equal(r.text, 'あい');
  assert.equal(r.enc, 'utf8');
});

test('decodeMidiText：纯 ASCII / 空串', () => {
  assert.deepEqual(decodeMidiText(Uint8Array.from(bytes('Piano'))), { text: 'Piano', enc: 'utf8' });
  assert.deepEqual(decodeMidiText(new Uint8Array(0)), { text: '', enc: 'utf8' });
});

test('encodeMidiText：SJIS 字节级还原', () => {
  assert.deepEqual(Array.from(encodeMidiText('あい', 'sjis')), SJIS_AI);
  assert.deepEqual(Array.from(encodeMidiText('あい', 'utf8')), bytes('あい'));
});

test('encodeMidiText：SJIS 编不出的字符整条退回 UTF-8（不写问号）', () => {
  const out = Array.from(encodeMidiText('你好', 'sjis'));
  assert.deepEqual(out, bytes('你好'), '简体汉字必须保留原文，不能变成 ??');
});

test('parseMidi：SJIS 歌词与轨名带到 song 上，enc 正确', () => {
  const raw = rawMidi([evName(SJIS_AI), evLyric(SJIS_AI), evNote, evOff, evEot]);
  const mid = parseMidi(raw);
  const tr = mid.tracks[0];
  assert.equal(tr.name, 'あい');
  assert.equal(tr.nameEnc, 'sjis');
  const lyric = tr.events.find((e) => e.type === 'lyric');
  assert.equal(lyric.text, 'あい');
  assert.equal(lyric.enc, 'sjis');

  const song = buildSong(mid, {});
  assert.equal(song.tracks[0].nameEnc, 'sjis', 'buildSong 不能把编码丢掉');
  assert.equal(song.tracks[0].events.find((e) => e.type === 'lyric').text, 'あい');
});

test('encodeMidi：日文歌词按原编码写回（round-trip 字节级一致）', () => {
  const raw = rawMidi([evName(SJIS_AI), evLyric(SJIS_AI), evNote, evOff, evEot]);
  const song = buildSong(parseMidi(raw), {});
  const out = encodeMidi(song.tracks, { division: 480 });
  // 歌词/轨名的字节必须仍是 SJIS 的 82 A0 82 A2，而不是 UTF-8 的 E3 81 82...
  assert.ok(out.includes(0x82) && out.includes(0xa0), '导出后仍是 SJIS 字节');
  assert.ok(!out.includes(0xe3), '不能混进 UTF-8 日文字节');

  const back = parseMidi(out);
  assert.equal(back.tracks[0].name, 'あい');
  assert.equal(back.tracks[0].nameEnc, 'sjis');
  assert.equal(back.tracks[0].events.find((e) => e.type === 'lyric').text, 'あい');
});

test('encodeMidi：新加的无 enc 歌词跟随轨道编码（原曲 SJIS → 仍是 SJIS）', () => {
  const raw = rawMidi([evName(SJIS_AI), evLyric(Uint8Array.from(SJIS_AI)), evNote, evOff, evEot]);
  const song = buildSong(parseMidi(raw), {});
  // 模拟用户在歌词页新增一句（ViewLyrics 只写 text，没有 enc）
  song.tracks[0].events.push({ tick: 480, type: 'lyric', text: 'うえ' });
  const out = encodeMidi(song.tracks, { division: 480 });
  const back = parseMidi(out);
  const list = back.tracks[0].events.filter((e) => e.type === 'lyric').map((e) => [e.text, e.enc]);
  assert.deepEqual(list, [['あい', 'sjis'], ['うえ', 'sjis']], '新歌词也要用 SJIS，不能一轨两种编码');
});

test('UTF-8 曲目导出后仍是 UTF-8（不被强行改成 SJIS）', () => {
  const raw = rawMidi([evName(bytes('钢琴')), evLyric(bytes('你好')), evNote, evOff, evEot]);
  const song = buildSong(parseMidi(raw), {});
  const out = encodeMidi(song.tracks, { division: 480 });
  const back = parseMidi(out);
  assert.equal(back.tracks[0].name, '钢琴');
  assert.equal(back.tracks[0].nameEnc, 'utf8');
  assert.equal(back.tracks[0].events.find((e) => e.type === 'lyric').text, '你好');
});

/* ---------------- 中文 MIDI（GBK）：只看 SJIS 会解成一串半角片假名 ---------------- */
// 实测样本：国内做的「鸟之诗」MIDI 轨名是 GBK 的 C4F1 D6AE CAAB，只按 SJIS 解得到「ﾄｮﾊｫ」。

test('decodeMidiText：GBK 中文不会被 SJIS 抢走（半角片假名是误判信号）', () => {
  const cases = [
    [[0xc4, 0xf1, 0xd6, 0xae, 0xca, 0xab], '鸟之诗'],
    [[0xc8, 0xcb, 0xc9, 0xf9, 0x56, 0x6f, 0x69, 0x63, 0x65], '人声Voice'],
    [[0xc4, 0xe3, 0xba, 0xc3], '你好'],
  ];
  for (const [b, want] of cases) {
    const r = decodeMidiText(Uint8Array.from(b));
    assert.equal(r.text, want, want + ' 应被识别为 GBK');
    assert.equal(r.enc, 'gbk');
  }
});

test('decodeMidiText：带假名的 SJIS 不会被 GBK 抢走', () => {
  const r = decodeMidiText(Uint8Array.from([0x41, 0x49, 0x52, 0x20, 0x81, 0x75, 0x96, 0x7b, 0x82, 0xcc, 0x8e, 0x8d]));
  assert.equal(r.enc, 'sjis');
  assert.ok(r.text.includes('の') && r.text.includes('詩'), '实际内容：' + r.text);
});

test('encodeMidiText：GBK 字节级还原', () => {
  assert.deepEqual(Array.from(encodeMidiText('鸟之诗', 'gbk')), [0xc4, 0xf1, 0xd6, 0xae, 0xca, 0xab]);
  assert.deepEqual(Array.from(encodeMidiText('你好', 'gbk')), [0xc4, 0xe3, 0xba, 0xc3]);
});

test('encodeMidi：GBK 曲目导出后仍是 GBK，新歌词一并继承', () => {
  const raw = rawMidi([evName([0xc4, 0xf1, 0xd6, 0xae, 0xca, 0xab]), evLyric([0xc4, 0xe3, 0xba, 0xc3]), evNote, evOff, evEot]);
  const song = buildSong(parseMidi(raw), {});
  assert.equal(song.tracks[0].name, '鸟之诗');
  assert.equal(song.tracks[0].nameEnc, 'gbk');
  song.tracks[0].events.push({ tick: 480, type: 'lyric', text: '再见' });
  const out = encodeMidi(song.tracks, { division: 480 });
  const back = parseMidi(out);
  assert.equal(back.tracks[0].name, '鸟之诗');
  assert.equal(back.tracks[0].nameEnc, 'gbk');
  const list = back.tracks[0].events.filter((e) => e.type === 'lyric').map((e) => [e.text, e.enc]);
  assert.deepEqual(list, [['你好', 'gbk'], ['再见', 'gbk']]);
});
