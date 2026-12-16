// Replica A 适配层测试（独立运行）：
//   node --test frontend/tests/viz-replica-a.test.mjs
// 覆盖：真实 FuFumidi song → A prepare 映射（秒/音高/力度/音符数/tempo/拍）、
//       空曲/单音/多轨、mock ctx 渲染、seek 可复现、resize/destroy、原样保留的 renderer 哈希。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseMidi, encodeMidi, buildSong } from '../src/core/midi.js';
import {
  mapFuFumidiSong, prepareFuFumidiSong, drawFuFumidiFrame, createFuFumidiVizA,
} from '../src/core/viz/replica/A/adapter.mjs';
import * as A from '../src/core/viz/replica/A/orchestra.mjs';
import * as AIndex from '../src/core/viz/replica/A/index.mjs';

const RENDERER_SHA256 = 'fdf57b31cc8847cccb5f8e8bffdf6e5a669ff48756722765904ff59eb2e86459';
const TPB = 480;

function near(actual, expected, eps = 1e-9, msg = '') {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= eps,
    `${msg} 期望 ${expected}，实际 ${actual}（容差 ${eps}）`);
}

/* 用 FuFumidi 真实的 encodeMidi → parseMidi → buildSong 造一首多轨、变速、含中途换音色与鼓的曲目。
 * tempo：0 tick 起 120bpm；1920 tick(2s) 起 60bpm；3840 tick(6s) 起 80bpm；totalSec = 7.5s。 */
function makeRealFixture() {
  const tracks = [
    { name: 'Conductor', ch: 0, events: [], notes: [] },
    { name: 'Strings', ch: 0, program: 40, notes: [
      { start: 0, end: 240, midi: 67, vel: 96 },
      { start: 480, end: 960, midi: 69, vel: 110 },
      { start: 1920, end: 2880, midi: 64, vel: 90 },
      { start: 3840, end: 4320, midi: 71, vel: 100 },
    ] },
    { name: 'Bass', ch: 1, program: 32, notes: [
      { start: 0, end: 960, midi: 40, vel: 100 },
      { start: 960, end: 1920, midi: 43, vel: 1 },          // 原始力度 1：适配层必须先 /127，不能当成 A 的 1.0
      { start: 1920, end: 2880, midi: 45, vel: 120 },
    ] },
    { name: 'Changing', ch: 2, events: [
      { tick: 0, type: 'program', program: 40, ch: 2 },   // 小提琴
      { tick: 1920, type: 'program', program: 73, ch: 2 },// 中途换成 长笛
    ], notes: [
      { start: 480, end: 1200, midi: 76, vel: 80 },
      { start: 1920, end: 2880, midi: 74, vel: 85 },
    ] },
    { name: 'Drums', ch: 9, notes: [
      { start: 0, end: 120, midi: 36, vel: 120 },         // 底鼓
      { start: 480, end: 600, midi: 38, vel: 100 },       // 军鼓
      { start: 960, end: 1080, midi: 42, vel: 70 },       // 踩镲 (<43 → lane 8)
      { start: 1440, end: 1560, midi: 46, vel: 90 },      // 踩镲 (>=43 → lane 9)
    ] },
  ];
  const tempoMap = [
    { tick: 0, us: 500000 },      // 120 bpm
    { tick: 1920, us: 1000000 },  // 60 bpm
    { tick: 3840, us: 750000 },   // 80 bpm
  ];
  const bytes = encodeMidi(tracks, { division: TPB, tempoMap, sigMap: [{ tick: 0, num: 4, den: 4 }] });
  const song = buildSong(parseMidi(bytes), { name: '测试曲 · 多轨变速' });
  return { song, bytes, tracks, tempoMap };
}

const SINGLE_SONG = {
  tpb: 480,
  initialBpm: 120,
  tempoMap: [{ tick: 0, us: 500000, sec: 0 }],
  tracks: [{ name: 'Solo', ch: 0, program: 56, isDrum: false, notes: [{ start: 480, end: 960, midi: 60, vel: 64 }] }],
};

/* 最小 CanvasRenderingContext2D 替身：记录调用、可做确定性签名、不做真正的像素光栅化。 */
function makeMockCanvas(width = 720, height = 1280) {
  const log = [];
  const stateStack = [];
  const ctx = {
    canvas: null,
    fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, font: '10px sans-serif',
    textAlign: 'left', textBaseline: 'alphabetic', globalAlpha: 1,
    save() {
      stateStack.push({ fillStyle: this.fillStyle, strokeStyle: this.strokeStyle, lineWidth: this.lineWidth,
        font: this.font, textAlign: this.textAlign, textBaseline: this.textBaseline, globalAlpha: this.globalAlpha });
      log.push({ op: 'save' });
    },
    restore() {
      const s = stateStack.pop();
      if (s) Object.assign(this, s);
      log.push({ op: 'restore' });
    },
    setTransform(...args) { log.push({ op: 'setTransform', args }); },
    beginPath() { log.push({ op: 'beginPath' }); },
    closePath() { log.push({ op: 'closePath' }); },
    rect(...args) { log.push({ op: 'rect', args }); },
    clip() { log.push({ op: 'clip' }); },
    fillRect(...args) { log.push({ op: 'fillRect', args, fill: this.fillStyle, alpha: this.globalAlpha }); },
    strokeRect(...args) { log.push({ op: 'strokeRect', args, stroke: this.strokeStyle }); },
    translate(...args) { log.push({ op: 'translate', args }); },
    scale(...args) { log.push({ op: 'scale', args }); },
    moveTo(...args) { log.push({ op: 'moveTo', args }); },
    lineTo(...args) { log.push({ op: 'lineTo', args }); },
    arc(...args) { log.push({ op: 'arc', args }); },
    fill() { log.push({ op: 'fill', fill: this.fillStyle, alpha: this.globalAlpha }); },
    stroke() { log.push({ op: 'stroke', stroke: this.strokeStyle, width: this.lineWidth }); },
    fillText(...args) { log.push({ op: 'fillText', args, font: this.font, align: this.textAlign }); },
    measureText(text) { return { width: String(text).length * 11 }; },
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; },
  };
  const canvas = {
    width, height, clientWidth: 0, clientHeight: 0,
    getContext(kind) { return kind === '2d' ? ctx : null; },
    getBoundingClientRect() { return { width: this.clientWidth, height: this.clientHeight }; },
  };
  ctx.canvas = canvas;
  canvas.ctx = ctx;
  canvas.log = log;
  canvas.reset = () => { log.length = 0; };
  canvas.counts = () => { const c = {}; for (const e of log) c[e.op] = (c[e.op] || 0) + 1; return c; };
  canvas.signature = () => createHash('sha1').update(JSON.stringify(log)).digest('hex');
  return canvas;
}

test('orchestra.mjs 原样保留（sha256 一致、无 import/require），A 原有导出齐全', () => {
  const rendererPath = fileURLToPath(new URL('../src/core/viz/replica/A/orchestra.mjs', import.meta.url));
  const buf = fs.readFileSync(rendererPath);
  assert.equal(createHash('sha256').update(buf).digest('hex'), RENDERER_SHA256);
  const src = buf.toString('utf8');
  assert.equal(/^\s*import\s/m.test(src), false, 'A renderer 不应有 import（无外部依赖）');
  assert.equal(/\brequire\s*\(/.test(src), false, 'A renderer 不应有 require');
  for (const name of ['createOrchestra', 'prepareOrchestraSong', 'drawOrchestra', 'bt', 'viewport',
    'worldPoint', 'floorXY', 'cubeWorld', 'focusAt', 'tileLook', 'actorPose', 'actorSupport', 'tileTop']) {
    assert.equal(typeof A[name], 'function', `A.${name} 应为函数`);
  }
  assert.equal(AIndex.createFuFumidiVizA, createFuFumidiVizA);
  assert.equal(AIndex.mapFuFumidiSong, mapFuFumidiSong);
  assert.equal(AIndex.prepareFuFumidiSong, prepareFuFumidiSong);
  assert.equal(AIndex.drawFuFumidiFrame, drawFuFumidiFrame);
  assert.equal(AIndex.drawOrchestra, A.drawOrchestra);
});

test('真实 FuFumidi song → A prepare：秒/音高/力度/音符数/tempo/拍/轨与乐器', () => {
  const { song } = makeRealFixture();
  assert.equal(typeof song.baseSec, 'function');
  assert.equal(song.tracks.length, 5);
  const srcCount = song.tracks.reduce((a, t) => a + t.notes.length, 0);
  assert.equal(srcCount, 13);
  near(song.totalSec, 7.5, 1e-9, 'fixture totalSec');

  const mapped = mapFuFumidiSong(song);
  assert.equal(mapped.title, '测试曲 · 多轨变速');
  near(mapped.duration, song.totalSec);
  assert.equal(mapped.notes.length, srcCount);
  assert.deepEqual(mapped.tracks, song.tracks.map((t, i) => ({ index: i, name: t.name })));

  // 逐音符核对：映射顺序 = 轨顺序 × 轨内（已按 start 排序），秒由 song.baseSec 求得
  let idx = 0;
  for (let ti = 0; ti < song.tracks.length; ti++) {
    for (const n of song.tracks[ti].notes) {
      const m = mapped.notes[idx++];
      const s0 = song.baseSec(n.start), s1 = song.baseSec(n.end);
      near(m.start, s0, 1e-12, `note ${idx - 1} start`);
      near(m.end, s1, 1e-12, `note ${idx - 1} end`);
      near(m.duration, s1 - s0, 1e-12, `note ${idx - 1} duration`);
      assert.equal(m.pitch, n.midi);
      assert.equal(m.channel, n.ch);
      assert.equal(m.track, ti);
      assert.equal(m.trackName, song.tracks[ti].name);
      near(m.velocity, n.vel / 127, 1e-12, `note ${idx - 1} velocity`);
      assert.equal(m.isDrum, ti === 4, `note ${idx - 1} isDrum`);
    }
  }
  assert.equal(idx, srcCount);

  // 力度 1 的原始 MIDI 值被归一化为 1/127（不是 1.0）
  const quiet = mapped.notes.find((n) => n.track === 2 && n.pitch === 43);
  assert.ok(quiet, '应有原始 vel=1 的音符');
  near(quiet.velocity, 1 / 127, 1e-12);
  assert.ok(quiet.velocity < 0.01);

  // 中途换音色：chanStateAt(ch=2, tick) 有真实 program，不拿 track.program(最后的 73) 一刀切
  const changing = mapped.notes.filter((n) => n.track === 3);
  assert.deepEqual(changing.map((n) => n.program), [40, 73]);
  assert.deepEqual(mapped.notes.filter((n) => n.track === 1).map((n) => n.program), [40, 40, 40, 40]);
  assert.deepEqual(mapped.notes.filter((n) => n.track === 2).map((n) => n.program), [32, 32, 32]);

  // tempoMap：tick/us → 秒 + bpm（与 song.baseSec(entry.tick) 对齐）
  assert.equal(mapped.tempoMap.length, 3);
  const expTempo = song.tempoMap.map((e) => ({ time: song.baseSec(e.tick), bpm: 60e6 / e.us }));
  mapped.tempoMap.forEach((p, i) => {
    near(p.time, expTempo[i].time, 1e-12, `tempo[${i}].time`);
    near(p.bpm, expTempo[i].bpm, 1e-9, `tempo[${i}].bpm`);
  });
  near(mapped.tempoMap[0].time, 0); near(mapped.tempoMap[0].bpm, 120);
  near(mapped.tempoMap[1].time, 2); near(mapped.tempoMap[1].bpm, 60);
  near(mapped.tempoMap[2].time, 6); near(mapped.tempoMap[2].bpm, 80);

  const prepared = prepareFuFumidiSong(song);
  assert.equal(prepared.notes.length, srcCount);
  near(prepared.duration, song.totalSec, 1e-9);
  assert.equal(prepared.title, '测试曲 · 多轨变速');
  assert.equal(prepared.custom, true, '通用曲目应走 A 的 custom 模式');
  assert.equal(prepared.beats, null);

  // 拍：A 的 bt(prepared, 秒) 必须回到 tick/tpb（四分音符拍），跨变速仍成立
  for (const tick of [0, 240, 480, 960, 1920, 2400, 2880, 3840, 4320, 4800]) {
    near(A.bt(prepared, song.baseSec(tick)), tick / TPB, 1e-7, `beat @tick ${tick}`);
  }
  near(A.bt(prepared, 2.5), 4.5, 1e-9);
  near(A.bt(prepared, 6.75), 9, 1e-9);
  near(prepared.tempo.bpm(1), 120, 1e-9);
  near(prepared.tempo.bpm(3), 60, 1e-9);
  near(prepared.tempo.bpm(7), 80, 1e-9);

  // prepared：每音符 [b,e,p,v,lane] 与 mapped 对齐；标签取 GM 乐器名 / 鼓件名（中途换音色标签跟着变）
  prepared.notes.forEach((row, i) => {
    const m = mapped.notes[i];
    near(row[0], m.start, 1e-12); near(row[1], m.duration, 1e-12);
    assert.equal(row[2], m.pitch); assert.equal(row[3], m.velocity);
  });
  assert.deepEqual(prepared.tags, [
    '小提琴', '小提琴', '小提琴', '小提琴',
    '原声贝斯', '原声贝斯', '原声贝斯',
    '小提琴', '长笛',
    '底鼓', '军鼓', '踩镲', '踩镲',
  ]);
  assert.deepEqual(prepared.notes.map((n) => n[4]), [3, 3, 3, 3, 4, 4, 4, 3, 5, 8, 8, 8, 9]);
  assert.deepEqual([...prepared.activeLanes].sort((a, b) => a - b), [3, 4, 5, 8, 9]);

  // currentSong 包装对象（{name, song}）：song 无 name 时用包装条目的名字
  const unnamed = buildSong(parseMidi(encodeMidi([{ name: 'Lead', ch: 0, program: 40, notes: [{ start: 0, end: 120, midi: 60, vel: 90 }] }], { division: TPB })));
  assert.equal(mapFuFumidiSong({ name: '来自曲库条目的名字', song: unnamed }).title, '来自曲库条目的名字');
});

test('空曲 / 单音 / 多轨：边界、兜底与无效音符过滤', () => {
  // 空对象
  const emptyMapped = mapFuFumidiSong({});
  assert.deepEqual(emptyMapped.notes, []);
  assert.deepEqual(emptyMapped.tracks, []);
  assert.deepEqual(emptyMapped.tempoMap, [{ time: 0, bpm: 120 }]);
  assert.equal(emptyMapped.title, '本地 MIDI');
  assert.equal(emptyMapped.duration, 0);
  const emptyPrepared = prepareFuFumidiSong({});
  assert.equal(emptyPrepared.notes.length, 0);
  assert.equal(emptyPrepared.duration, 0.05);
  assert.deepEqual(emptyPrepared.activeLanes, []);
  const emptyCtx = makeMockCanvas();
  const emptyRender = drawFuFumidiFrame(emptyCtx.ctx, 0, emptyPrepared, 720, 1280);
  assert.ok(emptyRender && Array.isArray(emptyRender.labels));
  assert.equal(emptyRender.labelCount, 0);
  assert.ok(emptyCtx.counts().fillRect >= 1, '空曲仍应画背景/HUD');
  assert.equal(emptyCtx.log.some((e) => e.op === 'fillRect' && e.fill === '#e9e8e0'), true);

  // 真实 buildSong 产出的零音符曲目（tpb 尾巴让 totalSec > 0）
  const emptyReal = buildSong(parseMidi(encodeMidi([{ name: '空曲', ch: 0, notes: [] }], { division: TPB })));
  assert.equal(emptyReal.tracks.reduce((a, t) => a + t.notes.length, 0), 0);
  const emptyRealPrepared = prepareFuFumidiSong(emptyReal);
  assert.equal(emptyRealPrepared.notes.length, 0);
  near(emptyRealPrepared.duration, emptyReal.totalSec, 1e-9);
  assert.ok(emptyRealPrepared.duration > 0);

  // 单音（没有 baseSec，按 tpb/tempoMap 积分兜底）
  const singleMapped = mapFuFumidiSong(SINGLE_SONG);
  assert.equal(singleMapped.notes.length, 1);
  near(singleMapped.notes[0].start, 0.5);
  near(singleMapped.notes[0].duration, 0.5);
  near(singleMapped.notes[0].end, 1);
  assert.equal(singleMapped.notes[0].pitch, 60);
  near(singleMapped.notes[0].velocity, 64 / 127, 1e-12);
  assert.equal(singleMapped.notes[0].program, 56);
  assert.equal(singleMapped.notes[0].channel, 0);
  assert.equal(singleMapped.notes[0].isDrum, false);
  assert.equal(singleMapped.notes[0].track, 0);
  near(singleMapped.duration, 1.0);
  const singlePrepared = prepareFuFumidiSong(SINGLE_SONG);
  assert.equal(singlePrepared.notes.length, 1);
  assert.deepEqual([...singlePrepared.notes[0].slice(0, 4).map((x, i) => (i === 3 ? +x.toFixed(9) : x))],
    [0.5, 0.5, 60, +(64 / 127).toFixed(9)]);
  assert.equal(singlePrepared.tags[0], '小号');
  assert.deepEqual(singlePrepared.activeLanes, [7]);
  near(singlePrepared.duration, 1.0);
  // 极短单音：A 的 duration 下限 0.05s
  const shortSong = { ...SINGLE_SONG, tracks: [{ ...SINGLE_SONG.tracks[0], notes: [{ start: 0, end: 5, midi: 60, vel: 64 }] }] };
  const shortMapped = mapFuFumidiSong(shortSong);
  near(shortMapped.notes[0].duration, 5 / 960, 1e-12);
  assert.equal(prepareFuFumidiSong(shortSong).duration, 0.05);

  // 多轨 + 变速兜底（无 baseSec）：100bpm@0 → 200bpm@tick 960(1.2s)
  const multiSong = {
    tpb: 480, initialBpm: 100,
    tempoMap: [{ tick: 0, us: 600000, sec: 0 }, { tick: 960, us: 300000, sec: 1.2 }],
    tracks: [
      { name: 'Lead', ch: 0, program: 40, isDrum: false, notes: [
        { start: 0, end: 480, midi: 60, vel: 100 },     // 0 → 0.6s
        { start: 960, end: 1440, midi: 62, vel: 100 },   // 1.2 → 1.5s（换速后 1 拍 = 0.3s）
        { start: 0, end: 0, midi: 64, vel: 100 },        // 零时长：跳过
        { start: 0, end: 480, vel: 100 },                // 缺 midi：跳过
        { start: -10, end: 100, midi: 60, vel: 100 },    // 负起点：跳过
        { start: 200, end: 400, midi: 65, vel: 0 },      // 力度 0：跳过
      ] },
      { name: 'Drums', ch: 9, isDrum: true, notes: [
        { start: 480, end: 720, midi: 36, vel: 127 },    // 0.6 → 0.9s；底鼓（lane 8）
      ] },
    ],
  };
  const multiMapped = mapFuFumidiSong(multiSong);
  assert.equal(multiMapped.notes.length, 3, '无效音符应被过滤');
  assert.deepEqual(multiMapped.tempoMap.map((p) => +p.time.toFixed(9)), [0, 1.2]);
  near(multiMapped.tempoMap[0].bpm, 100, 1e-9);
  near(multiMapped.tempoMap[1].bpm, 200, 1e-9);
  const [m0, m1, m2] = multiMapped.notes;
  near(m0.start, 0); near(m0.duration, 0.6); assert.equal(m0.pitch, 60); assert.equal(m0.track, 0);
  near(m1.start, 1.2); near(m1.duration, 0.3); assert.equal(m1.pitch, 62);
  near(m2.start, 0.6); near(m2.duration, 0.3); assert.equal(m2.pitch, 36);
  assert.equal(m2.isDrum, true); assert.equal(m2.channel, 9); assert.equal(m2.track, 1);
  const multiPrepared = prepareFuFumidiSong(multiSong);
  assert.equal(multiPrepared.notes.length, 3);
  assert.deepEqual(multiPrepared.tags, ['小提琴', '小提琴', '底鼓']);
  assert.deepEqual([...multiPrepared.activeLanes].sort((a, b) => a - b), [3, 8]);
  near(A.bt(multiPrepared, 0.6), 1, 1e-9);
  near(A.bt(multiPrepared, 1.2), 2, 1e-9);
  near(A.bt(multiPrepared, 1.5), 3, 1e-9);
  near(A.bt(multiPrepared, 0.9), 1.5, 1e-9);
  near(multiPrepared.duration, 1.5, 1e-9);
});

test('A 模块 API：prepared / drawFuFumidiFrame 在 mock ctx 上可创建并渲染', () => {
  const { song } = makeRealFixture();
  const prepared = prepareFuFumidiSong(song);
  const canvas = makeMockCanvas(720, 1280);
  canvas.reset();
  const res = drawFuFumidiFrame(canvas.ctx, 0.1, prepared, 720, 1280, { labels: 'auto' });
  assert.ok(res && typeof res === 'object');
  assert.equal(res.labelCount, res.labels.length);
  assert.ok(res.labelCount >= 1, `t=0.1 应有标签，实际 ${res.labelCount}`);
  const labels = res.labels.map((l) => l.label);
  assert.ok(labels.includes('小提琴'), `标签应含 GM 乐器名 小提琴，实际 ${labels}`);
  assert.ok(labels.includes('底鼓'), `标签应含鼓件名 底鼓，实际 ${labels}`);
  assert.ok(res.focus && Number.isFinite(res.focus.zoom));

  const counts = canvas.counts();
  assert.ok(counts.fillRect >= 1, '应画背景 HUD');
  assert.ok(counts.fill >= 10, '应画方块/多边形');
  assert.ok(counts.fillText >= 3, '应画标题/BPM/标签文字');
  assert.ok(counts.stroke >= 1, '应画进度线/引线');
  assert.ok(canvas.log.some((e) => e.op === 'fillRect' && e.fill === '#e9e8e0'), 'A 的浅色底应为 #e9e8e0');
  assert.ok(canvas.log.some((e) => e.op === 'setTransform'), '默认应重置变换');

  // prepared 路径与 song 文档直接路径（内部 map→prepare）画面调用完全一致
  canvas.reset(); drawFuFumidiFrame(canvas.ctx, 0.1, prepared, 720, 1280);
  const sigPrepared = canvas.signature();
  canvas.reset(); drawFuFumidiFrame(canvas.ctx, 0.1, song, 720, 1280);
  const sigRaw = canvas.signature();
  assert.equal(sigRaw, sigPrepared);

  // labels:false 无字导出；useCurrentTransform:true 不动宿主基准变换
  canvas.reset();
  const noLabels = drawFuFumidiFrame(canvas.ctx, 0.1, prepared, 720, 1280, { labels: false, useCurrentTransform: true });
  assert.equal(noLabels.labelCount, 0);
  assert.equal(canvas.log.some((e) => e.op === 'setTransform'), false);
  assert.equal(canvas.log.some((e) => e.op === 'fillText' && e.args[0] === '小提琴'), false);
  assert.ok(canvas.counts().fill >= 10, '无字仍应画世界几何');

  // 不同时间点渲染结果不同（同一份 prepared 可重复 seek）
  canvas.reset(); drawFuFumidiFrame(canvas.ctx, 3.5, prepared, 720, 1280);
  const sigLate = canvas.signature();
  assert.notEqual(sigLate, sigPrepared);
  // 宽屏自动布局 / 固定竖屏 / focus:false 都可渲染
  for (const opts of [{ layout: 'wide' }, { layout: 'portrait' }, { focus: false }]) {
    canvas.reset();
    const r = drawFuFumidiFrame(canvas.ctx, 3.5, prepared, 1280, 720, opts);
    assert.ok(r && r.labels); assert.ok(canvas.counts().fill > 0);
  }
});

test('宿主控制器：setSong / seek 可复现 / resize / 换曲 / destroy', () => {
  const { song } = makeRealFixture();
  const canvas = makeMockCanvas(300, 150);
  const viz = createFuFumidiVizA(canvas, { autoResize: false });
  assert.equal(viz.canvas, canvas);

  // setSong：映射 13 个音符，并在当前时间（初始 0）立即重绘
  let st = viz.setSong(song);
  assert.equal(st.noteCount, 13);
  assert.equal(st.time, 0);
  assert.equal(st.bpm, 120);
  near(st.duration, song.totalSec, 1e-9);
  assert.ok(canvas.log.length > 0, 'setSong 应立即渲染');
  assert.equal(viz.getMappedSong().notes.length, 13);

  // seek：秒单位；t=0.6s 时弦乐(0.5–1.0) + 军鼓(0.5–0.625) 在响
  canvas.reset();
  const resA = viz.seek(0.6);
  assert.ok(resA.labelCount >= 1);
  const stateA = viz.getState();
  near(stateA.time, 0.6); near(stateA.beat, 1.2, 1e-9); assert.equal(stateA.bpm, 120);
  assert.ok(stateA.actors.length >= 2, 't=0.6 应有弦乐和鼓的 actor');
  const sigA = canvas.signature();

  // 跳到别处再跳回：同一时间的画面调用逐条一致（time-addressable，无帧间依赖）
  canvas.reset(); viz.seek(3.5);
  const stateB = viz.getState();
  near(stateB.time, 3.5); near(stateB.beat, 5.5, 1e-9); assert.equal(stateB.bpm, 60);
  const sigB = canvas.signature();
  assert.notEqual(sigB, sigA);
  canvas.reset(); viz.seek(0.6);
  assert.equal(canvas.signature(), sigA, '回到同一秒应得到相同渲染调用序列');
  assert.deepEqual(viz.getState(), stateA);

  // 越界安全：负时间夹 0，超时长夹 duration
  viz.seek(-3); assert.equal(viz.getState().time, 0);
  viz.seek(1e6); near(viz.getState().time, song.totalSec, 1e-9);
  viz.seek(0.6);

  // resize(cssW,cssH,dpr)→ 物理 backing 尺寸（A.resize 按 dpr 取整并重绘）
  canvas.reset();
  const sized = viz.resize(800, 600, 2);
  assert.deepEqual(sized, { width: 1600, height: 1200 });
  assert.equal(canvas.width, 1600); assert.equal(canvas.height, 1200);
  assert.ok(canvas.log.length > 0, '尺寸改变后应重绘');
  near(viz.getState().time, 0.6);
  assert.equal(viz.resize(0, 600, 2), null);
  assert.equal(viz.resize(800, -1, 2), null);
  assert.equal(canvas.width, 1600);
  // 宽屏布局 + 新尺寸下仍可寻址重绘
  canvas.reset(); viz.seek(3.5);
  const sigWide = canvas.signature();
  canvas.reset(); viz.seek(3.5); assert.equal(canvas.signature(), sigWide);
  assert.equal(viz.getState(3.5).time, 3.5);

  // 换曲：setSong 后按最后时间（夹到新时长）重绘，状态跟随新曲
  const single = viz.setSong(SINGLE_SONG);
  assert.equal(single.noteCount, 1);
  assert.ok(single.time <= single.duration + 1e-9);
  near(single.duration, 1.0);
  viz.seek(0.6);
  const sSingle = viz.getState(0.6);
  assert.deepEqual(sSingle.activeLanes, [7]);
  assert.equal(sSingle.actors.some((a) => a.label === '小号'), true);

  // 空曲：setSong / seek 不抛错，时长用 A 的下限 0.05s
  const empty = viz.setSong({});
  assert.equal(empty.noteCount, 0);
  assert.equal(empty.duration, 0.05);
  canvas.reset(); const re = viz.seek(1);
  assert.ok(re && typeof re.labelCount === 'number');
  assert.equal(viz.getState(1).time, 0.05);
  assert.ok(canvas.counts().fillRect >= 1);

  // destroy：幂等、清理引用、所有方法不再动作/返回 null
  viz.destroy();
  const frozenLogLength = canvas.log.length;
  assert.equal(viz.getState(), null);
  assert.equal(viz.seek(0.2), null);
  assert.equal(viz.setSong(song), null);
  assert.equal(viz.resize(640, 480, 1), null);
  assert.equal(viz.getMappedSong(), null);
  assert.doesNotThrow(() => viz.destroy());
  assert.equal(canvas.log.length, frozenLogLength, 'destroy 后不应再绘制');
});

test('autoResize：ResizeObserver 按 CSS 尺寸 × dpr 同步，destroy 断开', () => {
  const prevRO = globalThis.ResizeObserver;
  const created = [];
  class FakeRO {
    constructor(cb) { this.cb = cb; this.observed = []; this.disconnected = false; created.push(this); }
    observe(el) { this.observed.push(el); }
    disconnect() { this.disconnected = true; }
  }
  globalThis.ResizeObserver = FakeRO;
  try {
    const canvas = makeMockCanvas(300, 150);
    canvas.clientWidth = 640; canvas.clientHeight = 360;
    const viz = createFuFumidiVizA(canvas, { dpr: 2 });   // autoResize 默认开启
    assert.equal(created.length, 1);
    assert.deepEqual(created[0].observed, [canvas]);
    assert.equal(canvas.width, 1280);
    assert.equal(canvas.height, 720);
    viz.setSong(SINGLE_SONG);
    viz.seek(0.6);
    // 模拟窗口/布局尺寸变化 → 回调读取新的 CSS 尺寸
    canvas.clientWidth = 800; canvas.clientHeight = 450;
    created[0].cb();
    assert.equal(canvas.width, 1600);
    assert.equal(canvas.height, 900);
    near(viz.getState().time, 0.6);
    assert.ok(canvas.log.length > 0);
    viz.destroy();
    assert.equal(created[0].disconnected, true);
    // destroy 后的迟到回调不得再动画面
    const w = canvas.width, h = canvas.height;
    canvas.clientWidth = 500; canvas.clientHeight = 500;
    created[0].cb();
    assert.equal(canvas.width, w); assert.equal(canvas.height, h);
  } finally {
    if (prevRO === undefined) delete globalThis.ResizeObserver; else globalThis.ResizeObserver = prevRO;
  }
});

test('真实离屏 canvas（若 @napi-rs/canvas 可用）：A 输出非空像素', async (t) => {
  let napi;
  try { napi = await import('@napi-rs/canvas'); }
  catch (e) { t.skip('@napi-rs/canvas 不可用，跳过真实 canvas 冒烟：' + e.message); return; }
  if (typeof napi.createCanvas !== 'function') { t.skip('@napi-rs/canvas 无 createCanvas'); return; }
  const { song } = makeRealFixture();
  const prepared = prepareFuFumidiSong(song);
  for (const [w, h] of [[720, 1280], [1280, 720]]) {
    const off = napi.createCanvas(w, h);
    const ctx = off.getContext('2d');
    const res = drawFuFumidiFrame(ctx, 1.05, prepared, w, h, { labels: 'auto' });
    assert.ok(res && res.labelCount >= 1, `${w}x${h} 在 t=1.05 应有标签`);
    const data = ctx.getImageData(0, 0, w, h).data;
    let diff = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] !== 233 || data[i + 1] !== 232 || data[i + 2] !== 224) diff++;
    }
    assert.ok(diff > 5000, `${w}x${h} 应画出非背景像素，实际 ${diff}`);
  }
});
