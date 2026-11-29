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
