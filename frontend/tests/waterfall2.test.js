// 音符瀑布 v2（重写版）纯单测：用假 Canvas2D 上下文验证「自适应音域 / 键盘 / 网格 / 开关」。
// 不启浏览器：任何属性都读得到、任何方法都可调用，只记录调用。
import test from 'node:test';
import assert from 'node:assert/strict';
import { drawWaterfall2 } from '../src/core/viz/waterfall2.js';

const TPS = 1000;
function makeSong(midis) {
  const notes = [];
  midis.forEach((midi, i) => notes.push({ midi, start: 10000 + i * 2000, end: 10000 + i * 2000 + 1200, vel: 90 }));
  return {
    name: 'wf2-test', initialBpm: 120, tpb: 480,
    tempoMap: [{ sec: 0, us: 500000 }],
    sigMap: [{ tick: 0, num: 4, den: 4 }],
    tracks: [{ index: 0, notes, color: '#4f9dff' }],
    baseSec: (tk) => tk / TPS,
    totalTicks: 50000,
  };
}

const CTX_RET = {
  createLinearGradient: () => ({ addColorStop() {} }),
  createRadialGradient: () => ({ addColorStop() {} }),
  measureText: () => ({ width: 8 }),
  getTransform: () => ({ a: 1 }),
};
function anyCtx() {
  const calls = [];
  const base = {
    calls, filter: 'none', fillStyle: '', strokeStyle: '', font: '', lineWidth: 1,
    globalAlpha: 1, globalCompositeOperation: 'source-over', textAlign: 'left', textBaseline: 'alphabetic',
    shadowBlur: 0, shadowColor: '', lineJoin: 'miter', lineCap: 'butt', lineDashOffset: 0,
  };
  return new Proxy(base, {
    get(t, k) {
      if (k in t) return t[k];
      if (k in CTX_RET) return CTX_RET[k];
      return (...a) => { calls.push([k, ...a]); };
    },
    set(t, k, v) { t[k] = v; return true; },
  });
}

const texts = (ctx) => ctx.calls.filter((c) => c[0] === 'fillText').map((c) => String(c[1]));
const opts = (fx = {}, extra = {}) => ({ fx: { keyNames: false, ...fx }, theme: 'studio', zoom: 1, ...extra });
const keyLabel = /^[A-G]#?\d$/;

test('空曲/无曲不抛错，主题档会铺舞台底', () => {
  const ctx = anyCtx();
  assert.doesNotThrow(() => drawWaterfall2(ctx, 800, 400, null, 0, opts()));
  assert.ok(ctx.calls.some((c) => c[0] === 'fillRect' || c[0] === 'fill'), '舞台底要真的画');
});

test('音域自适应：窄音域的歌只铺自己那段键，不再默认摊满 88 键', () => {
  const narrow = makeSong([60, 62, 64, 65, 67]);       // C4..G4
  const wide = makeSong(Array.from({ length: 88 }, (_, i) => 21 + i));  // 整个 88 键
  const a = anyCtx(), b = anyCtx();
  drawWaterfall2(a, 800, 400, narrow, 10 * TPS, opts({ keyNames: true }));
  drawWaterfall2(b, 800, 400, wide, 10 * TPS, opts({ keyNames: true }));
  const keysNarrow = texts(a).filter((s) => keyLabel.test(s)).length;
  const keysWide = texts(b).filter((s) => keyLabel.test(s)).length;
  assert.ok(keysNarrow > 0, '应画出键名');
  assert.ok(keysNarrow < 24, '窄音域应只铺一段键，实际 ' + keysNarrow);
  assert.ok(keysWide >= 40, '宽音域才铺满，实际 ' + keysWide);
  assert.ok(keysNarrow < keysWide, '自适应后键数应明显少于摊满 88 键');
});

test('缩放：zoom 变大 → 可见键变少（更近）；zoom 变小 → 键变多', () => {
  const song = makeSong([48, 52, 55, 60, 64, 67]);
  const base = anyCtx(), closer = anyCtx(), farther = anyCtx();
  drawWaterfall2(base, 800, 400, song, 10 * TPS, opts({ keyNames: true }, { zoom: 1 }));
  drawWaterfall2(closer, 800, 400, song, 10 * TPS, opts({ keyNames: true }, { zoom: 2 }));
  drawWaterfall2(farther, 800, 400, song, 10 * TPS, opts({ keyNames: true }, { zoom: 0.5 }));
  const n = (c) => texts(c).filter((s) => keyLabel.test(s)).length;
  assert.ok(n(closer) < n(base), '放大应看到更少键（' + n(closer) + ' < ' + n(base) + '）');
  assert.ok(n(farther) > n(base), '缩小应看到更多键（' + n(farther) + ' > ' + n(base) + '）');
});

test('keysOn=false 不画键盘；keyNames 关闭时只标 C 键八度', () => {
  const song = makeSong([60, 64, 67]);
  const off = anyCtx();
  drawWaterfall2(off, 800, 400, song, 10 * TPS, opts({ keysOn: false }, { zoom: 1 }));
  assert.equal(texts(off).filter((s) => keyLabel.test(s)).length, 0, '关掉琴键就没有键名');
  const on = anyCtx();
  drawWaterfall2(on, 800, 400, song, 10 * TPS, opts({ keyNames: false }, { zoom: 1 }));
  const names = texts(on).filter((s) => keyLabel.test(s));
  assert.ok(names.length > 0, '默认仍应有 C 键八度标记');
  assert.ok(names.every((s) => s.startsWith('C')), 'keyNames 关闭时只标 C 键：' + names.join(','));
});

test('网格开关：grid=false 不画小节号/小节线；grid=true 有', () => {
  const song = makeSong([60, 64, 67]);
  const on = anyCtx(), off = anyCtx();
  drawWaterfall2(on, 800, 400, song, 10 * TPS, opts({ grid: true, keyNames: true }, { zoom: 1 }));
  drawWaterfall2(off, 800, 400, song, 10 * TPS, opts({ grid: false, keyNames: true }, { zoom: 1 }));
  const hasBarLabel = (c) => texts(c).some((s) => /^\d+$/.test(s));
  assert.ok(hasBarLabel(on), '网格开：应有小节编号');
  assert.ok(!hasBarLabel(off), '网格关：不应有小节编号');
  assert.ok(off.calls.some((c) => c[0] === 'fillRect'), '音符/键盘仍照画');
});

test('按键按下时琴键会着色（sounding 音符 → 键盘颜色变化）', () => {
  const song = makeSong([60]);
  // 该音符在 [10s, 11.2s] 内。在 10.2s 时它正在响（sounding）；在 0.2s 时还没到。
  const playing = anyCtx(), before = anyCtx();
  drawWaterfall2(playing, 800, 400, song, Math.round(10.2 * TPS), opts({}, { zoom: 2 }));
  drawWaterfall2(before, 800, 400, song, Math.round(0.2 * TPS), opts({}, { zoom: 2 }));
  const dump = (c) => JSON.stringify(c.calls.filter((x) => x[0] === 'fill' || x[0] === 'fillRect').slice(0, 40));
  assert.notEqual(dump(playing), dump(before), '按下时琴键/音符的绘制应与空闲时不同');
});

test('动态壁纸档走唯一的 paintVizBgDirect（会 drawImage 视频帧）', () => {
  const song = makeSong([60]);
  const ctx = anyCtx();
  const video = { videoWidth: 1280, videoHeight: 720, readyState: 4 };
  drawWaterfall2(ctx, 800, 400, song, 10 * TPS, opts({}, { bg: { mode: 'wallpaper', video, blur: 0, dim: 0.2 } }));
  assert.ok(ctx.calls.some((c) => c[0] === 'drawImage'), '壁纸帧应被画进来');
});

test('bg=keep（导出仪表盘卡片）不铺背景，也不清屏', () => {
  const song = makeSong([60]);
  const ctx = anyCtx();
  drawWaterfall2(ctx, 800, 400, song, 10 * TPS, opts({}, { bg: { mode: 'keep' } }));
  assert.ok(!ctx.calls.some((c) => c[0] === 'clearRect' || c[0] === 'drawImage'), 'keep 档不应动背景');
  assert.ok(ctx.calls.some((c) => c[0] === 'fill'), '音符/键盘照画');
});

test('确定性：同一 tick 画两遍，调用序列一致（导出可复现）', () => {
  const song = makeSong([48, 60, 64, 67, 72]);
  const a = anyCtx(), b = anyCtx();
  drawWaterfall2(a, 800, 400, song, 10.5 * TPS, opts({ keyNames: true }));
  drawWaterfall2(b, 800, 400, song, 10.5 * TPS, opts({ keyNames: true }));
  const norm = (c) => JSON.stringify(c.calls.map((x) => x.map((v) => (typeof v === 'object' && v != null ? '[obj]' : v))));
  assert.equal(norm(a), norm(b));
});
