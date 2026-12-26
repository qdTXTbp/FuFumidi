// 排版 2.0（Mochi Mono 混搭 + 三档界面字体）的契约单测：纯函数 + 静态资产/样式检查，不碰 Electron。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import {
  FONT_FACES, normalizeFontFace, applyFontFace, loadFontFace, saveFontFace,
} from '../src/core/display.js';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('normalizeFontFace：默认 mix，未知值回退 mix，三档齐全', () => {
  assert.deepEqual(FONT_FACES, ['mix', 'mono', 'sans']);
  assert.equal(normalizeFontFace(), 'mix');
  assert.equal(normalizeFontFace('mono'), 'mono');
  assert.equal(normalizeFontFace('sans'), 'sans');
  assert.equal(normalizeFontFace('serif'), 'mix');
  assert.equal(normalizeFontFace(null), 'mix');
});

test('applyFontFace 写 html[data-font]，load/save 走 localStorage 且非法值归 mix', (t) => {
  const store = new Map();
  const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const savedLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: { dataset: {} } } });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
  });
  t.after(() => {
    if (savedDoc) Object.defineProperty(globalThis, 'document', savedDoc); else delete globalThis.document;
    if (savedLs) Object.defineProperty(globalThis, 'localStorage', savedLs); else delete globalThis.localStorage;
  });

  assert.equal(loadFontFace(), 'mix');
  saveFontFace('mono');
  assert.equal(loadFontFace(), 'mono');
  assert.equal(applyFontFace('sans'), 'sans');
  assert.equal(document.documentElement.dataset.font, 'sans');
  saveFontFace('bogus');
  assert.equal(loadFontFace(), 'mix');
  applyFontFace(undefined);
  assert.equal(document.documentElement.dataset.font, 'mix');
});

test('fonts.css 声明 Mochi 两个字重：先 local() 本机完整版，再内置 woff2 子集', () => {
  const css = read('../src/styles/fonts.css');
  assert.match(css, /font-family:\s*"FuFumidi Mochi"/);
  assert.match(css, /local\("MochiMono-Regular"\)[^;]*url\("\.\.\/assets\/fonts\/mochi-mono-regular\.woff2"\)/);
  assert.match(css, /local\("MochiMono-Bold"\)[^;]*url\("\.\.\/assets\/fonts\/mochi-mono-bold\.woff2"\)/);
  for (const f of ['mochi-mono-regular.woff2', 'mochi-mono-bold.woff2']) {
    const p = new URL('../src/assets/fonts/' + f, import.meta.url);
    assert.ok(existsSync(p), f + ' 必须存在');
    assert.ok(statSync(p).size > 200000, f + ' 不应为空壳');
  }
  const manifest = JSON.parse(read('../src/assets/fonts/MANIFEST.json'));
  const mochi = manifest.fonts.filter((x) => x.family === 'FuFumidi Mochi');
  assert.equal(mochi.length, 2);
  for (const m of mochi) {
    assert.equal(m.license, 'OFL-1.1');
    assert.match(m.copyright || '', /Noto Sans Mono CJK SC/);
  }
});

test('tokens.css：默认混搭让标题/数字走 Mochi，mono/sans 两档有覆盖', () => {
  const css = read('../src/styles/tokens.css');
  assert.match(css, /--font-num:\s*"FuFumidi Mochi",\s*"FuFumidi Mono"/);
  assert.match(css, /--font-display:\s*"FuFumidi Mochi",\s*"DM Sans",\s*"FuFumidi Sans"/);
  assert.match(css, /--font-ui:\s*"DM Sans",\s*"FuFumidi Sans"/);
  // 三档覆盖必须写在 :root 之外（写在里面会变成永不匹配的后代选择器）
  const rootEnd = css.indexOf('\n}', css.indexOf(':root {'));
  const monoBlock = css.indexOf('html[data-font="mono"]');
  const sansBlock = css.indexOf('html[data-font="sans"]');
  assert.ok(monoBlock > rootEnd && sansBlock > rootEnd, 'data-font 覆盖块应在 :root 之后');
  assert.match(css.slice(monoBlock, sansBlock), /--font-ui:\s*"FuFumidi Mochi"/);
  assert.match(css.slice(sansBlock, sansBlock + 400), /--font-display:\s*"DM Sans"/);
});

test('画布数字字体指向 Mochi（刻度/音名/音符不随系统等宽漂移）', () => {
  for (const rel of ['../src/components/EditorCanvas.vue', '../src/components/pianoroll/PianoRoll.vue', '../src/components/sing/CurveCanvas.vue']) {
    const src = read(rel);
    assert.match(src, /"FuFumidi Mochi", monospace/, rel + ' 应使用 Mochi 画布刻度');
  }
});
