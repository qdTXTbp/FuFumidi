// 公共文本解码（歌词页 .lrc/.txt 导入也用它）。
// 与 MIDI 共用同一套判定：UTF-8 → Shift-JIS / GBK 严格解码 → 字符分布打分。
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeTextBytes, encodeTextBytes, withBom } from '../src/core/text_decode.js';

test('withBom：只加 U+FEFF 前缀，字节是 EF BB BF', () => {
  assert.equal(withBom('abc'), '\uFEFFabc');
  const b = Array.from(new TextEncoder().encode(withBom('あ')));
  assert.deepEqual(b.slice(0, 3), [0xef, 0xbb, 0xbf]);
  assert.equal(Array.from(new TextEncoder().encode(withBom(''))).length, 3, '空文本也要留 BOM');
});

test('LRC：GBK 的中文歌词整篇解得对', () => {
  const src = '[ti:鸟之诗]\n[00:12.34]我们走过的路\n[00:15.00]人声';
  const raw = encodeTextBytes(src, 'gbk');
  const r = decodeTextBytes(raw);
  assert.equal(r.text, src);
  assert.equal(r.enc, 'gbk');
});

test('LRC：Shift-JIS 的日文歌词整篇解得对', () => {
  const src = '[ti:鳥の詩]\n[00:12.34]消える飛行機雲\n[00:15.00]僕たちは見送った';
  const raw = encodeTextBytes(src, 'sjis');
  const r = decodeTextBytes(raw);
  assert.equal(r.text, src);
  assert.equal(r.enc, 'sjis');
});

test('LRC：UTF-8（含 BOM）与无 BOM 都走 UTF-8', () => {
  const src = '[00:01.00]あい';
  const plain = new TextEncoder().encode(src);
  assert.deepEqual(decodeTextBytes(plain), { text: src, enc: 'utf8' });
  const bom = new TextEncoder().encode('\uFEFF' + src);
  assert.deepEqual(decodeTextBytes(bom), { text: src, enc: 'utf8' });
});

test('空文件不报错', () => {
  assert.deepEqual(decodeTextBytes(new Uint8Array(0)), { text: '', enc: 'utf8' });
});

/* ---------------- UTF-16：记事本「Unicode」保存的 LRC ---------------- */
function utf16(s, little) {
  const out = [];
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (little) out.push(cp & 0xff, (cp >> 8) & 0xff);
    else out.push((cp >> 8) & 0xff, cp & 0xff);
  }
  return out;
}

test('UTF-16LE（BOM FF FE）的日文 LRC 解得对', () => {
  const src = '[00:08.60]月が綺麗ね';
  const raw = Uint8Array.from([0xff, 0xfe, ...utf16(src, true)]);
  const r = decodeTextBytes(raw);
  assert.equal(r.text, src);
  assert.equal(r.enc, 'utf8');
});

test('UTF-16BE（BOM FE FF）的日文 LRC 解得对', () => {
  const src = '[00:08.60]月が綺麗ね';
  const raw = Uint8Array.from([0xfe, 0xff, ...utf16(src, false)]);
  const r = decodeTextBytes(raw);
  assert.equal(r.text, src);
});

test('UTF-16 的中文 LRC 也解得对', () => {
  const src = '[00:12.34]我们走过的路';
  const r = decodeTextBytes(Uint8Array.from([0xff, 0xfe, ...utf16(src, true)]));
  assert.equal(r.text, src);
});

/* ---------------- 只坏一两个字节的真实文件（酷狗 LRC） ---------------- */
// 实测样本：酷狗导出的 GBK 歌词里，正文中间插了一个孤立的 0xAD。
// 严格解码整篇失败 → 旧实现判成「不是 GBK」→ 落到 UTF-8 兜底 → 满屏 ◆。
test('GBK 文本里夹一个非法字节：仍判 gbk，且 99% 内容保住', () => {
  const src = '[ti:月が綺麗ねと言われたい！]\n[00:12.97]センチメンタル 嫌になる\n[00:15.45]悲しみの君の言葉遊び';
  const raw = Array.from(encodeTextBytes(src, 'gbk'));
  raw.splice(20, 0, 0xad);                       // 插一个孤立高字节
  const r = decodeTextBytes(Uint8Array.from(raw));
  assert.equal(r.enc, 'gbk', '不能因为一个坏字节就整篇放弃 GBK');
  const bad = (r.text.match(/\uFFFD/g) || []).length;
  assert.ok(bad <= 2, '替换字符应只有 1~2 个，实际 ' + bad);
  assert.ok(r.text.includes('センチメンタル'), '正文必须保住：' + r.text.slice(0, 40));
  assert.ok(r.text.includes('月が綺麗ね'), '标题必须保住');
});

test('整篇都是垃圾字节时不会崩，仍返回字符串', () => {
  const junk = Uint8Array.from(Array.from({ length: 64 }, (_, i) => (i % 2 ? 0x81 : 0xfe)));
  const r = decodeTextBytes(junk);
  assert.equal(typeof r.text, 'string');
});
