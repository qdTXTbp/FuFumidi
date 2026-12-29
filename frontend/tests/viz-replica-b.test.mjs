// Replica B · JMBox Neo Trail — FuFumidi adapter tests (Node built-ins, no browser needed).
// The real upstream renderer is exercised against a lightweight Canvas2D/DOM mock:
// imported module code, score building, mode layout and every draw call path run for real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { encodeMidi, parseMidi, buildSong } from '../src/core/midi.js';

const near = (a, b, eps = 1e-9, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} 期望 ${b}，实际 ${a}`);
const B_ROOT = new URL('../src/core/viz/replica/B/', import.meta.url);

/* ---------- 轻量 Canvas2D / DOM mock（vendor 在模块求值时就会做发光贴图） ---------- */
function makeGradient() {
  return {
    stops: 0,
    addColorStop(offset, color) {
      if (!Number.isFinite(offset) || typeof color !== 'string') throw new TypeError('bad color stop');
      this.stops += 1;
    },
  };
}
function createMockContext(canvas) {
  const calls = { total: 0, fillRect: 0, drawImage: 0, fillText: 0, stroke: 0, fill: 0, gradient: 0, save: 0, restore: 0 };
  const base = {
    canvas, calls,
    save() { calls.save += 1; calls.total += 1; },
    restore() { calls.restore += 1; calls.total += 1; },
    beginPath() { calls.total += 1; },
    closePath() { calls.total += 1; },
    moveTo() { calls.total += 1; },
    lineTo() { calls.total += 1; },
    rect() { calls.total += 1; },
    roundRect() { calls.total += 1; },
    ellipse() { calls.total += 1; },
    arc() { calls.total += 1; },
    fill() { calls.fill += 1; calls.total += 1; },
    stroke() { calls.stroke += 1; calls.total += 1; },
    clip() { calls.total += 1; },
    fillRect() { calls.fillRect += 1; calls.total += 1; },
    strokeRect() { calls.total += 1; },
    clearRect() { calls.total += 1; },
    drawImage() { calls.drawImage += 1; calls.total += 1; },
    fillText() { calls.fillText += 1; calls.total += 1; },
    translate() { calls.total += 1; },
    scale() { calls.total += 1; },
    rotate() { calls.total += 1; },
    setTransform() { calls.total += 1; },
    setLineDash() { calls.total += 1; },
    createLinearGradient() { calls.gradient += 1; calls.total += 1; return makeGradient(); },
    createRadialGradient() { calls.gradient += 1; calls.total += 1; return makeGradient(); },
  };
  return new Proxy(base, {
    get(target, key) {
      if (key in target) return target[key];
      if (typeof key === 'symbol') return undefined;
      return () => { calls.total += 1; };
    },
    set(target, key, value) { target[key] = value; return true; },
  });
}
class MockCanvas {
  constructor() { this.width = 300; this.height = 150; this._ctx = null; }
  getContext(kind) {
    if (kind !== '2d') return null;
    if (!this._ctx) this._ctx = createMockContext(this);
    return this._ctx;
  }
  getBoundingClientRect() {
    return { x: 0, y: 0, left: 0, top: 0, width: this.width, height: this.height, right: this.width, bottom: this.height };
  }
}
const createdCanvases = [];
globalThis.window = { devicePixelRatio: 1 };
globalThis.document = {
  createElement(tag) {
    if (tag !== 'canvas') throw new Error('unexpected element: ' + tag);
    const c = new MockCanvas();
    createdCanvases.push(c);
    return c;
  },
};
const B = await import('../src/core/viz/replica/B/index.js');

function makeHostCtx() {
  const draws = [];
  return { draws, drawImage(...args) { draws.push(args); } };
}
function createInspected(song, options) {
  const before = createdCanvases.length;
  const renderer = B.createSongRenderer(song, options);
  assert.equal(createdCanvases.length, before + 1, 'renderer owns exactly one isolated canvas');
  const internal = createdCanvases[createdCanvases.length - 1];
  return { renderer, internal, ictx: internal.getContext('2d') };
}

/* 真实经过 FuFumidi 的 encodeMidi → parseMidi → buildSong 的曲目：
   三轨（Lead ch1、Bass ch2、Drums ch9），480 tpb，
   tick 0–960 = 120 BPM（1.0s），tick 960 起 240 BPM（每 480 tick = 0.25s），
   4/4 → tick 1920 起 3/4。总长 totalSec = 1.75s。 */
function makeEncodedSong() {
  const bytes = encodeMidi([
    { name: 'Lead', ch: 1, program: 0, notes: [
      { start: 0, end: 480, midi: 60, vel: 127, ch: 1 },
      { start: 480, end: 960, midi: 64, vel: 80, ch: 1 },
      { start: 960, end: 1440, midi: 67, vel: 90, ch: 1 },
    ], events: [], ccs: [] },
    { name: 'Bass', ch: 2, program: 32, notes: [
      { start: 0, end: 1920, midi: 36, vel: 100 },
    ], events: [], ccs: [] },
    { name: 'Drums', ch: 9, program: 0, notes: [
      { start: 480, end: 600, midi: 36, vel: 110, ch: 9 },
    ], events: [], ccs: [] },
  ], {
    division: 480,
    tempoMap: [{ tick: 0, us: 500000 }, { tick: 960, us: 250000 }],
    sigMap: [{ tick: 0, num: 4, den: 4 }, { tick: 1920, num: 3, den: 4 }],
  });
  return buildSong(parseMidi(bytes), { name: 'replica-b-test.mid' });
}

test('vendor 原件 / 许可证 / 上游提交固定且未改', async () => {
  const sha = async (rel) => createHash('sha256').update(await readFile(new URL(rel, B_ROOT))).digest('hex');
  assert.equal(await sha('vendor/neo-renderer.mjs'), 'b521bbb1e7b072e8f53955a6e64be723048423a203ed6ead0ae1d7041a422189');
  assert.equal(await sha('vendor/waterfall-helpers.mjs'), 'bfcf0f9beca3511bab49996bb65cfe0d4da5e01d3b2dd7bdd21a4ba052164614');
  assert.equal(await sha('vendor/LICENSE-JMBox-WebUI.txt'), '2568c0d0309a7cc59dc777be6d380f704fdc52dfbebf507ff678037cea7fa4bc');
  assert.equal(B.upstreamCommit, '6355b998e7c2182c1db8b0f81a99a5ffa6478dd5');
  const license = await readFile(new URL('vendor/LICENSE-JMBox-WebUI.txt', B_ROOT), 'utf8');
  assert.match(license, /MIT License/);
  assert.match(license, /Copyright \(c\) 2024 haveyouwantto/);
  const readme = await readFile(new URL('README.md', B_ROOT), 'utf8');
  assert.match(readme, /6355b998e7c2182c1db8b0f81a99a5ffa6478dd5/);
  assert.match(readme, /MIT/);
  for (const name of ['createSongRenderer', 'createBRenderer', 'mapSongToB', 'songToBEvents', 'songToBRenderOptions', 'toJMBoxMidi']) {
    assert.equal(typeof B[name], 'function', 'export ' + name);
  }
  assert.equal(B.logicalWidth, 1280);
  assert.equal(B.logicalHeight, 720);
  assert.equal(B.createBRendererFromSong, B.createSongRenderer);
  assert.equal(typeof B.default, 'function');
  const alias = await import('../src/core/viz/replica/B/index.mjs');
  assert.equal(alias.createSongRenderer, B.createSongRenderer);
  assert.equal(alias.default, B.default);
  assert.equal(alias.mapSongToB, B.mapSongToB);
});

test('真实 song（encodeMidi→parseMidi→buildSong）：秒 / 变速 / 多轨 / 鼓通道 / 节拍映射', () => {
  const song = makeEncodedSong();
  // 先钉住真实 song 模型的字段与时间语义（不是猜测）
  assert.equal(song.tpb, 480);
  assert.equal(song.tracks.length, 3);
  assert.equal(song.tracks[0].notes[0].vel, 127);
  near(song.baseSec(480), 0.5, 1e-12, 'tick 480');
  near(song.baseSec(960), 1.0, 1e-12, 'tick 960');
  near(song.baseSec(1440), 1.25, 1e-12, 'tick 1440（变速后）');
  near(song.totalSec, 1.75, 1e-12, 'totalSec');

  const { events, options } = B.mapSongToB(song);
  assert.equal(events.length, 5);
  assert.deepEqual(events.map(e => [e.start, e.end, e.pitch, e.channel, e.track, e.trackIndex]), [
    [0, 0.5, 60, 1, 0, 0],
    [0, 1.5, 36, 2, 1, 1],
    [0.5, 1.0, 64, 1, 0, 0],
    [0.5, 0.625, 36, 9, 2, 2], // 120 tick @120 BPM
    [1.0, 1.25, 67, 1, 0, 0],
  ]);
  for (const e of events) near(e.duration, e.end - e.start, 1e-12, 'duration');
  const lead = events.find(e => e.pitch === 60);
  assert.equal(lead.velocity, 1, '127/127');
  assert.equal(lead.midiVelocity, 127);
  assert.equal(lead.trackName, 'Lead');
  assert.equal(lead.isDrum, false);
  assert.equal(events.find(e => e.pitch === 64).velocity, 80 / 127);
  assert.equal(events.find(e => e.pitch === 64).midiVelocity, 80);
  const bass = events.find(e => e.channel === 2);
  assert.equal(bass.track, 1); assert.equal(bass.trackIndex, 1); assert.equal(bass.trackName, 'Bass');
  assert.equal(bass.midiVelocity, 100); near(bass.velocity, 100 / 127, 1e-12);
  const drum = events.find(e => e.channel === 9);
  assert.equal(drum.track, 2); assert.equal(drum.isDrum, true); assert.equal(drum.trackName, 'Drums');
  assert.equal(drum.trackIndex, 2);
  assert.deepEqual(options.tempos, [
    { tick: 0, time: 0, bpm: 120 },
    { tick: 960, time: 1, bpm: 240 },
  ]);
  assert.deepEqual(options.meter, [
    { tick: 0, numerator: 4, denominator: 4 },
    { tick: 1920, numerator: 3, denominator: 4 },
  ]);
  assert.equal(options.ticksPerQuarter, 480);
  assert.equal(options.ticksPerSecond, undefined);
  assert.equal(options.duration, song.totalSec);

  // 适配器交给源包的 toJMBoxMidi 之后仍保持 16 通道、秒、1..127 力度
  const data = B.toJMBoxMidi(events, options);
  assert.equal(data.channels.length, 16);
  assert.equal(data.channels[0].notes.length, 0);
  assert.equal(data.channels[1].notes.length, 3);
  assert.equal(data.channels[2].notes.length, 1);
  assert.equal(data.channels[9].notes.length, 1);
  assert.equal(data.channels[9].notes[0].midiVelocity, 110);
  assert.equal(data.header.resolution, 480);
  assert.deepEqual(data.tempoTrack.map(t => [t.timing, t.time, t.value]), [[0, 0, 120], [960, 1, 240]]);
  assert.deepEqual(data.beatTrack.map(t => [t.timing, ...[...t.value]]), [[0, 4, 4], [1920, 3, 4]]);
  near(data.lastEventTime, 1.75, 1e-12);
});

test('手工 song：速度换算兜底、通道回退、力度 0/缺省、非法音符与轨道元数据', () => {
  // 没有 baseSec，只有 tempoMap（且故意只有 tick/us，没有 sec）→ 走本地积分
  const song = {
    tpb: 480,
    tempoMap: [{ tick: 0, us: 500000 }, { tick: 960, us: 240000 }],
    sigMap: [{ tick: 0, num: 4, den: 4 }],
    tracks: [
      { index: 0, name: 'Notation', ch: 3, notes: [
        { start: 0, end: 480, midi: 60, vel: 127, ch: 3 },
        { start: 480, end: 960, midi: 62, vel: 64 },
        { start: 960, end: 1200, midi: 64, vel: 0 },
        { start: 0, end: 100, midi: 200, vel: 90 },
        { start: 0, end: 100, midi: 60.5, vel: 90 },
        { start: -480, end: 0, midi: 60, vel: 90 },
        { start: 0, end: NaN, midi: 60, vel: 90 },
        { start: 100, end: 50, midi: 65, vel: 90, ch: 5 },
      ] },
      { index: 4, name: 'DrumKit', ch: 9, notes: [
        { start: 0, end: 240, midi: 36 },
      ] },
    ],
  };
  assert.equal(B.songTempoTrack(song).length, 2);
  near(B.songTempoTrack(song)[1].time, 1, 1e-12, '缺 sec 时按前一段速度积分');
  near(B.songTempoTrack(song)[1].bpm, 250, 1e-9);
  near(B.tickToSeconds(song, 480), 0.5, 1e-12);
  near(B.tickToSeconds(song, 960), 1, 1e-12);
  near(B.tickToSeconds(song, 1200), 1.12, 1e-12); // 240 tick @240 BPM = 0.12s

  const events = B.songToBEvents(song);
  assert.equal(events.length, 5, '四个合法音符 + 鼓轨一个；非法音符被跳过');
  const n1 = events.find(e => e.pitch === 60 && e.start === 0);
  assert.equal(n1.channel, 3); assert.equal(n1.track, 0); assert.equal(n1.trackIndex, 0); assert.equal(n1.trackName, 'Notation');
  const n2 = events.find(e => e.pitch === 62);
  assert.equal(n2.channel, 3, '缺省取 track.ch'); assert.equal(n2.track, 0); near(n2.start, 0.5); near(n2.end, 1);
  const n3 = events.find(e => e.pitch === 64);
  assert.equal(n3.midiVelocity, 1, 'vel=0 → 至少 1'); near(n3.velocity, 1 / 127, 1e-12);
  near(n3.start, 1); near(n3.end, 1.12);
  const n4 = events.find(e => e.pitch === 65);
  assert.equal(n4.channel, 5); near(n4.start, 100 * 0.5 / 480, 1e-12); near(n4.end, n4.start, 1e-12); assert.equal(n4.duration, 0);
  const drum = events.find(e => e.channel === 9);
  assert.equal(drum.track, 4, 'tr.index 优先于数组下标'); assert.equal(drum.trackIndex, 1); assert.equal(drum.trackName, 'DrumKit');
  assert.equal(drum.midiVelocity, 100, '缺省力度按 core/midi.js encodeMidi 的 100'); near(drum.velocity, 100 / 127, 1e-12);
  assert.equal(drum.isDrum, true);
  assert.ok(events.every(e => Number.isFinite(e.start) && Number.isFinite(e.end) && e.end >= e.start));
  assert.deepEqual(events.map(e => e.start), events.map(e => e.start).slice().sort((a, b) => a - b), '按秒排序');

  // 无 totalSec / baseSec 时 duration 兜底 = 最后事件 + 0.65s
  const mapped = B.mapSongToB(song);
  near(mapped.options.duration, 1.12 + B.DEFAULT_TAIL_SEC, 1e-12);
  assert.ok(mapped.events.every(e => Number.isInteger(e.pitch) && e.pitch >= 0 && e.pitch <= 127));
  assert.ok(mapped.events.every(e => Number.isInteger(e.channel) && e.channel >= 0 && e.channel <= 15));

  // currentSong 条目 wrapper（{ name, song }）与纯 song 文档等价
  const wrapped = { name: 'Wrapped', song };
  assert.deepEqual(B.songToBEvents(wrapped), events);
  assert.deepEqual(B.mapSongToB(wrapped).events, events);
  assert.equal(B.unwrapSong(wrapped), song);
  assert.equal(B.unwrapSong(song), song);

  const custom = B.mapSongToB(song, { neoTrailTilt: 72, neoTrailSingleArc: true, neoTrailLinkMode: 'lookahead', neoLegacyPalette: true, duration: 3.5 });
  assert.equal(custom.options.duration, 3.5, '显式 duration 覆盖兜底');
  assert.equal(custom.options.neoTrailTilt, 72);
  assert.equal(custom.options.neoTrailSingleArc, true);
  assert.equal(custom.options.neoTrailLinkMode, 'lookahead');
  assert.equal(custom.options.neoLegacyPalette, true);
  assert.deepEqual(custom.options.tempos, mapped.options.tempos);
});

test('SMPTE song：秒由 fps×ticksPerFrame 决定，ticksPerSecond 传给适配器', () => {
  const bytes = encodeMidi([
    { name: 'P', ch: 1, program: 0, notes: [
      { start: 0, end: 40, midi: 60, vel: 100, ch: 1 },
      { start: 40, end: 80, midi: 62, vel: 100, ch: 1 },
    ], events: [], ccs: [] },
  ], { division: 480, smpte: { fps: 25, ticksPerFrame: 40 } });
  const song = buildSong(parseMidi(bytes));
  assert.deepEqual(song.smpte, { fps: 25, ticksPerFrame: 40 });
  const mapped = B.mapSongToB(song);
  assert.equal(mapped.options.ticksPerSecond, 1000);
  assert.equal(mapped.options.ticksPerQuarter, song.tpb);
  assert.deepEqual(mapped.events.map(e => [e.start, e.end, e.pitch]), [[0, 0.04, 60], [0.04, 0.08, 62]]);
  near(mapped.options.duration, song.totalSec, 1e-12);
  const renderer = B.createSongRenderer(song);
  assert.equal(renderer.getStats().notes, 2);
  renderer.dispose();
});

test('空曲 / 无轨：映射为空、不抛错、首帧仍可画', () => {
  const empty = {
    tpb: 480, tempoMap: [{ tick: 0, us: 500000, sec: 0 }], sigMap: [{ tick: 0, num: 4, den: 4 }],
    totalSec: 0, tracks: [], baseSec: (tick) => tick / 960,
  };
  assert.deepEqual(B.mapSongToB({ name: 'wrapped-empty', song: empty }).events, []);
  const wrappedRenderer = B.createSongRenderer({ name: 'wrapped-empty', song: empty });
  assert.equal(wrappedRenderer.getStats().notes, 0);
  wrappedRenderer.dispose();
  const mapped = B.mapSongToB(empty);
  assert.deepEqual(mapped.events, []);
  assert.equal(mapped.options.duration, 0);
  const { renderer, internal, ictx } = createInspected(empty);
  assert.equal(renderer.duration, 0);
  assert.deepEqual(renderer.getStats().notes, 0);
  assert.equal(renderer.getStats().engine, 'JMBox Neo Trail');
  const host = makeHostCtx();
  renderer.render(host, 0, 320, 180);
  assert.equal(host.draws.length, 1, '空曲首帧依然 drawImage');
  assert.equal(host.draws[0][0], internal);
  assert.ok(ictx.calls.fillRect > 0, '背景/星空仍由上游渲染');
  assert.deepEqual(B.songToBEvents(null), []);
  assert.deepEqual(B.songToBEvents({ tracks: [{ notes: [] }, null] }), []);
  renderer.dispose();
});

test('createSongRenderer 首帧 / 无效入参 / resize（横竖屏像素上限）', () => {
  const song = makeEncodedSong();
  window.devicePixelRatio = 1;
  try {
    const { renderer, internal, ictx } = createInspected(song);
    assert.equal(renderer.width, 1280);
    assert.equal(renderer.height, 720);
    assert.equal(renderer.duration, song.totalSec);
    assert.ok(Object.isFrozen(renderer));
    assert.deepEqual(renderer.getStats(), {
      duration: song.totalSec, notes: 5, engine: 'JMBox Neo Trail',
      upstreamCommit: '6355b998e7c2182c1db8b0f81a99a5ffa6478dd5',
    });
    const host = makeHostCtx();
    const before = ictx.calls.total;
    renderer.render(host, 0, 640, 360);
    assert.equal(host.draws.length, 1);
    assert.equal(host.draws[0][0], internal);
    assert.deepEqual(host.draws[0].slice(1), [0, 0, 640, 360]);
    assert.ok(ictx.calls.total > before, '首帧真的调用了上游绘制');
    assert.ok(ictx.calls.fillRect > 0 && ictx.calls.gradient > 0);
    assert.equal(internal.width, 640);
    assert.equal(internal.height, 360);
    // 默认尺寸
    renderer.render(host, 0.1);
    assert.deepEqual(host.draws.at(-1).slice(1), [0, 0, 1280, 720]);
    // 无效入参被忽略，不产生宿主 drawImage
    const drawsBeforeBad = host.draws.length;
    renderer.render(host, NaN, 640, 360);
    renderer.render(host, 0, 0, 360);
    renderer.render(host, 0, 640, -1);
    renderer.render(null, 0, 640, 360);
    assert.equal(host.draws.length, drawsBeforeBad);
    renderer.dispose();

    // dpr = 2 时仍以宿主实际物理尺寸为准。
    window.devicePixelRatio = 2;
    const hi = createInspected(song);
    const host2 = makeHostCtx();
    hi.renderer.render(host2, 0, 640, 360);
    assert.equal(hi.internal.width, 1280); assert.equal(hi.internal.height, 720);
    hi.renderer.render(host2, 0.1, 1920, 1080);
    assert.equal(hi.internal.width, 1920); assert.equal(hi.internal.height, 1080);
    hi.renderer.render(host2, 0.2, 1080, 1920);
    assert.equal(hi.internal.width, 1080); assert.equal(hi.internal.height, 1920);
    host2.getTransform = () => ({a:1,b:0,c:0,d:1});
    hi.renderer.render(host2, 0.25, 1280, 720);
    assert.equal(hi.internal.width, 1280); assert.equal(hi.internal.height, 720);
    // dpr 变化后重新建缓冲
    window.devicePixelRatio = 1;
    hi.renderer.render(host2, 0.3, 800, 450);
    assert.equal(hi.internal.width, 800); assert.equal(hi.internal.height, 450);
    hi.renderer.dispose();
  } finally {
    window.devicePixelRatio = 1;
  }
});

test('seek / 时间跳变 / dispose 生命周期', () => {
  window.devicePixelRatio = 1;
  const { renderer, ictx } = createInspected(makeEncodedSong());
  const host = makeHostCtx();
  renderer.seek(0.75);
  assert.equal(host.draws.length, 0, 'seek 仅重置状态，不直接画宿主');
  renderer.render(host, 0.75, 960, 540);
  assert.equal(host.draws.length, 1);
  let before = ictx.calls.total;
  renderer.seek(0);
  assert.equal(host.draws.length, 1);
  renderer.render(host, 0, 960, 540);
  assert.equal(host.draws.length, 2);
  assert.ok(ictx.calls.total > before, 'seek 后下一帧照常重画');
  // 顺序向前
  renderer.render(host, 1 / 60, 960, 540);
  assert.equal(host.draws.length, 3);
  // 时间回退 > 1ms → 适配器自动 seek
  renderer.render(host, 1.4, 960, 540);
  before = ictx.calls.total;
  renderer.render(host, 0.05, 960, 540);
  assert.ok(ictx.calls.total > before);
  // 向前跳 > 0.45s → 自动 seek
  renderer.render(host, 1.2, 960, 540);
  // 非有限 t 直接忽略
  const n = host.draws.length;
  renderer.render(host, NaN, 960, 540);
  assert.equal(host.draws.length, n);
  // seek 对非法值不抛错；负值按 0 处理
  renderer.seek(NaN); renderer.seek(Infinity); renderer.seek(-3);
  renderer.render(host, 0, 960, 540);
  assert.equal(host.draws.length, n + 1);
  // 另一块宿主画布（不同尺寸）仍可复用同一 renderer
  const host2 = makeHostCtx();
  renderer.render(host2, 0.2, 640, 360);
  assert.deepEqual(host2.draws[0].slice(1), [0, 0, 640, 360]);
  // dispose 幂等；之后 render / seek 为 no-op
  renderer.dispose();
  renderer.dispose();
  renderer.seek(0);
  renderer.render(host2, 0.3, 640, 360);
  assert.equal(host2.draws.length, 1);
  assert.equal(renderer.getStats().notes, 5);
});

test('createBRenderer 直连（B events）兼容源包 API，并透传原版参数', () => {
  window.devicePixelRatio = 1;
  try {
    const events = [
      { start: 0.1, duration: 0.2, pitch: 60, velocity: 0.5, channel: 2 },
      { t: 0.3, d: 0.1, p: 64, v: 1, c: 3 },
      { start: -1, duration: 0.2, pitch: 60, velocity: 0.5, channel: 2 },
      { start: 0, duration: 0.2, pitch: 130, velocity: 0.5, channel: 2 },
    ];
    const data = B.toJMBoxMidi(events);
    assert.equal(data.channels[2].notes.length, 1);
    assert.equal(data.channels[2].notes[0].midiVelocity, Math.round(0.5 * 127));
    assert.equal(data.channels[3].notes[0].pitch, 64);
    near(data.channels[3].notes[0].startTime, 0.3);
    near(data.channels[3].notes[0].stopTime, 0.4);
    const before = createdCanvases.length;
    const renderer = B.createBRenderer(events);
    assert.equal(createdCanvases.length, before + 1);
    assert.equal(renderer.getStats().notes, 2);
    near(renderer.getStats().duration, 0.4, 1e-12);
    near(renderer.duration, 1.05, 1e-12, '无 duration 时 = 最后事件 + 0.65');
    const host = makeHostCtx();
    renderer.render(host, 0.15, 640, 360);
    assert.equal(host.draws.length, 1);
    renderer.dispose();

    // 显式 duration + 原版参数透传（singleArc / lookahead / legacy palette）
    const styled = B.createBRenderer(events, {
      duration: 2, neoTrailTilt: 45, neoTrailSingleArc: true, neoTrailLinkMode: 'lookahead', neoLegacyPalette: true,
    });
    assert.equal(styled.duration, 2);
    assert.equal(styled.getStats().duration, 2);
    const host2 = makeHostCtx();
    styled.render(host2, 0.2, 480, 270);
    styled.seek(0.15);
    styled.render(host2, 0.15, 480, 270);
    assert.equal(host2.draws.length, 2);
    styled.dispose();
    // 空 events 也能创建与渲染
    const emptyR = B.createBRenderer([]);
    assert.equal(emptyR.getStats().notes, 0);
    const host3 = makeHostCtx();
    emptyR.render(host3, 0, 320, 180);
    assert.equal(host3.draws.length, 1);
    emptyR.dispose();
  } finally {
    window.devicePixelRatio = 1;
  }
});
