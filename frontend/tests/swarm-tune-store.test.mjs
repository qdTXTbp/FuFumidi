// swarm-tune: 歌声 store 回归（L71 增量缓存 / L72 渲染签名 / L74 撤销 v2）。
// 通过 esbuild 现打包 src/stores/singer.ts 到 frontend/.tmp（已被 gitignore），
// 仅模拟 window.fuBridge / localStorage / URL，不启动 Electron、不读写真实数据根。
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createPinia, setActivePinia } from 'pinia';
import { singingMark, splitSingingMarks } from '../src/core/openutau_lyrics.js';
import { phraseClock, proposePhrases, applyPhrases, patchedTrack, phraseWindow } from '../src/core/phrase_assist.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONT = path.resolve(HERE, '..');
const OUTDIR = path.join(FRONT, '.tmp');
fs.mkdirSync(OUTDIR, { recursive: true });
const OUT = path.join(OUTDIR, `swarm-tune-store-${process.pid}.mjs`);
const requireFromFront = createRequire(path.join(FRONT, 'package.json'));
const esbuild = requireFromFront('esbuild');

// ---- 最小浏览器环境桩（必须在 import store 之前设置） ----
const storageMap = new Map();
const storage = {
  getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
  setItem: (k, v) => { storageMap.set(String(k), String(v)); },
  removeItem: (k) => { storageMap.delete(String(k)); },
  clear: () => storageMap.clear(),
};
let bridgeSettings = { utau_renderer: 'CLASSIC', utau_engine: 'openutau' };
const engineCalls = [];
let engineSamples = 0;
function makeMockWav(cfg) {
  const sr = 8000;
  const bpm = Number(cfg.bpm) || 120;
  const tl = Array.isArray(cfg.tempoMap) && cfg.tempoMap.length ? cfg.tempoMap : [{ beat: 0, bpm }];
  const beatMs = (beat) => {
    // 仅支持单点与单调 tempoMap 的简化换算（测试用 1~2 段即可）
    let ms = 0, prevBeat = 0, curBpm = Number(tl[0].bpm) || bpm;
    for (const p of tl) { const b = Number(p.beat) || 0; const nb = Number(p.bpm) || bpm; ms += (b - prevBeat) * 60000 / curBpm; prevBeat = b; curBpm = nb; }
    return ms + (beat - prevBeat) * 60000 / curBpm;
  };
  const lastEndBeat = Math.max(...(cfg.notes || []).map((n) => Number(n.startBeat) + Number(n.durBeat)), 0);
  const lastEndMs = beatMs(lastEndBeat);
  const durationMs = Math.max(1, Math.round(lastEndMs + 200));
  const frames = Math.max(1, Math.round(durationMs / 1000 * sr));
  const data = new Float32Array(frames);
  engineSamples += 1;
  const amp = 0.08 + (engineSamples % 7) * 0.01; // 每次调用略有不同，用于 A/B 字节比较
  for (let i = 0; i < frames; i++) data[i] = Math.sin(2 * Math.PI * 220 * i / sr) * amp;
  return { sr, data, durationMs, lastEndMs };
}
function encodeWav(data, sr) {
  const n = data.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(data[i] * 32767))), 44 + i * 2);
  return new Uint8Array(buf);
}
const bridge = {
  convert: async () => ({ ok: true }),
  getSettings: async () => ({ ...bridgeSettings }),
  utauRenderTrack: async (cfg) => {
    engineCalls.push(JSON.parse(JSON.stringify(cfg)));
    const w = makeMockWav(cfg);
    return { ok: true, bytes: encodeWav(w.data, w.sr), duration_ms: w.durationMs,
      engine: 'openutau', engineVersion: 'test-0.2.0', warnings: [] };
  },
  diffsingerRender: async (cfg) => ({ ok: false, error: 'not used in unit test' }),
};
globalThis.localStorage = storage;
globalThis.window = { fuBridge: bridge, localStorage: storage };
let urlSeq = 0;
const revokedUrls = [];
URL.createObjectURL = () => 'blob:swarm-tune/' + (++urlSeq);
URL.revokeObjectURL = (u) => { revokedUrls.push(u); };

let useSingerStore;
let getLastWavBytes;
before(async () => {
  await esbuild.build({
    entryPoints: [path.join(FRONT, 'src/stores/singer.ts')],
    outfile: OUT, bundle: true, format: 'esm', platform: 'node',
    external: ['pinia', 'vue'], absWorkingDir: FRONT, logLevel: 'silent',
  });
  ({ useSingerStore, getLastWavBytes } = await import(pathToFileURL(OUT).href + '?t=' + Date.now()));
});
after(() => { try { fs.unlinkSync(OUT); } catch (_) {} });
beforeEach(() => {
  storageMap.clear(); urlSeq = 0; revokedUrls.length = 0; engineCalls.length = 0; engineSamples = 0;
  bridgeSettings = { utau_renderer: 'CLASSIC', utau_engine: 'openutau' };
});
function freshStore() {
  setActivePinia(createPinia());
  const s = useSingerStore();
  s.activeTrackId = s.tracks[0].id;
  return s;
}
const makeNote = (id, startBeat, durBeat, pitch, lyric) => ({
  id, startBeat, durBeat, pitch, lyric: lyric || 'a', vibrato: false, vibDepth: 35, vibFreq: 5.5, vibFade: 0,
  velocity: 100, volume: 100, params: {},
});
const assist = { join: true, trim: true, vibrato: true, minMs: 650, depth: 30, hz: 5.2, gapMs: 65, overlapMs: 30 };
test('phrase assistant respects tempo changes, preserves manual vibrato and is one undo', () => {
  const s = freshStore();
  const clock = phraseClock(120, [{ beat: 1, bpm: 60 }]);
  assert.equal(clock(1.5), 1);
  const tr = s.activeTrack;
  tr.notes = [makeNote('a', 0, 0.9, 60), makeNote('b', 1, 1.02, 61),
    { ...makeNote('c', 2, 1, 62), vibrato: true, vibDepth: 55 }, makeNote('d', 3.1, 0.5, 64)];
  const before = JSON.stringify(tr.notes);
  const changes = proposePhrases(s.tracks, () => true, clock, assist);
  assert.equal(JSON.stringify(tr.notes), before);
  assert.deepEqual(changes.map(c => c.note.id), ['a', 'b']);
  assert.equal(applyPhrases(s, changes), 2);
  assert.deepEqual(tr.notes.map(n => n.durBeat), [1, 1, 1, 0.5]);
  assert.equal(tr.notes[1].vibFreq, 5.2);
  assert.equal(tr.notes[2].vibDepth, 55);
  s.undo();
  assert.equal(JSON.stringify(s.activeTrack.notes), before);
  assert.equal(applyPhrases(s, changes), 0, 'reject a stale preview');
  s.redo();
  assert.equal(s.activeTrack.notes[1].vibrato, true);
});

test('phrase assistant never bridges unselected notes or trims a chord', () => {
  const s = freshStore();
  s.activeTrack.notes = [makeNote('a', 0, 0.9, 60), makeNote('b', 1, 0.9, 61),
    makeNote('c', 2, 1.01, 62), makeNote('d', 2, 1.01, 65), makeNote('e', 3, 1, 67)];
  const changes = proposePhrases(s.tracks, n => n.id !== 'b', phraseClock(120), assist);
  assert.deepEqual(changes, []);
  assert.equal(applyPhrases(s, changes), 0);
  assert.equal(s.canUndo, false);
});

test('slide suggestions preserve existing curves, excluded phrases and exact undo', () => {
  const s = freshStore();
  const tr = s.activeTrack;
  tr.notes = [makeNote('a',0,1,60), makeNote('b',1,1,62), makeNote('c',4,1,63), makeNote('d',5,1,61)];
  const opts = { ...assist, vibrato:false, slide:true, slideMs:100 };
  const clock = phraseClock(120);
  const changes = proposePhrases([tr], () => true, clock, opts);
  assert.deepEqual(changes.map(c => c.phrase), [1,2]);
  const update = patchedTrack(tr, changes.slice(1));
  assert.ok(update.pitchCurve.every(p => p.beat > 4));
  assert.equal(Math.min(...update.pitchCurve.map(p => p.cents)), -84);
  assert.equal(tr.pitchCurve.length, 0);
  assert.equal(applyPhrases(s, changes.slice(1)), 1);
  assert.deepEqual(tr.pitchCurve, update.pitchCurve);
  assert.deepEqual(tr.curves.find(c => c.abbr === 'PIT').points, tr.pitchCurve.map(p => ({beat:p.beat, value:p.cents})));
  s.undo();
  assert.deepEqual(s.activeTrack.pitchCurve, []);
  assert.equal(s.canUndo, false);
  const restored = s.activeTrack;
  restored.pitchCurve = [{beat:.4,cents:20}, {beat:.86,cents:16}, {beat:2,cents:0}];
  const next = proposePhrases([restored], () => true, clock, opts);
  assert.deepEqual(next.map(c => c.phrase), [2]);
  assert.deepEqual(patchedTrack(restored, next).pitchCurve.slice(0,3), restored.pitchCurve);
  restored.notes[2].lyric = 'SP';
  assert.deepEqual(proposePhrases([restored], () => true, clock, opts), []);
});

test('phrase audition isolates UTAU A/B, rebases tempo and crops pitch automation', async () => {
  const s = freshStore();
  const tr = s.activeTrack;
  tr.singer = 'fake';
  tr.engine = 'utau';
  tr.notes = [makeNote('earlier',0,1,60),makeNote('a',128,.96,60),makeNote('b',129,1,62),makeNote('late',170,1,67)];
  s.bpm = 120;
  s.tempoMap = [{beat:6,bpm:60},{beat:129,bpm:90}];
  const proposals = proposePhrases([tr], () => true, phraseClock(s.bpm,s.tempoMap),
    { ...assist, vibrato:false, slide:true });
  const copy = patchedTrack(tr,proposals);
  const bytes = await s.auditionPhrase(copy, 128);
  assert.ok(bytes.length > 44);
  assert.equal(engineCalls.length, 1);
  const cfg = engineCalls[0];
  assert.equal(cfg.bpm, 60);
  assert.deepEqual(cfg.tempoMap, [{beat:1,bpm:90}]);
  assert.deepEqual(cfg.notes.map(n => [n.startBeat,n.durBeat]), [[0,1],[1,1]]);
  assert.ok(cfg.curves.find(c => c.abbr === 'PIT').points.some(p => p.value === 84 && p.beat < 1));
  assert.equal(tr.notes[1].durBeat, .96);
  assert.equal(s.busy,false);
  assert.equal(s.canUndo,false);
  assert.equal(s.renderUrl,'');
  assert.deepEqual(s.renderedTrackIds, []);
  assert.deepEqual(s._phraseCache, {});
  assert.equal(cfg.outPath, undefined);
});

test('DiffSinger audition preserves full render, clips held pitch and releases busy on failure', async () => {
  const s = freshStore();
  const tr = s.activeTrack;
  tr.singer = 'fake';
  tr.engine = 'diffsinger';
  tr.notes = [makeNote('long',30,40,64)];
  tr.pitchCurve = [{beat:10,cents:20},{beat:50,cents:60}];
  s.bpm = 120;
  const original = bridge.diffsingerRender;
  try {
    let cfg;
    bridge.diffsingerRender = async r => { cfg = r; return {ok:true, bytes: Uint8Array.of(1,2)}; };
    await s.auditionPhrase(tr,30);
    assert.ok(Math.abs(cfg.notes[0].durBeat - 16) < 1e-6);
    assert.equal(cfg.pitchCurve[0].cents, 40);
    assert.ok(Math.abs(cfg.pitchCurve.at(-1).cents - 56) < 1e-6);
    bridge.diffsingerRender = async () => ({ok:false,error:'unavailable'});
    await assert.rejects(s.auditionPhrase(tr,30), /unavailable/);
    assert.equal(s.busy,false);
    assert.equal(s.renderUrl,'');
    assert.deepEqual(s.renderedTrackIds, []);
  } finally { bridge.diffsingerRender = original; }
  assert.equal(phraseWindow({notes:[],bpm:120,outPath:'no.wav'}, 0).outPath, undefined);
});

test('phoneme edits and clear each undo on the active voice only', () => {
  const {s} = setupUtauPhraseStore();
  s.setPhonemeExpression('a1', 4, 'vol', 80);
  s.setPhonemeExpression('a1', 4, 'vol', 80);
  s.clearPhonemeExpressions('a1',4);
  const read = () => s.activeTrack.notes[0].phExpressions?.[4]?.vol;
  assert.equal(read(),undefined);
  s.undo();
  assert.equal(read(),80);
  s.undo();
  assert.equal(read(),undefined);
  s.redo();
  assert.equal(read(),80);
});

function setupUtauPhraseStore() {
  const s = freshStore();
  const tr = s.tracks[0];
  tr.engine = 'utau'; tr.singer = 'test-voicebank'; tr.language = 'ja';
  tr.resampler = ''; tr.wavtool = ''; tr.curves = []; tr.pitchCurve = []; tr.fx = [];
  tr.notes = [
    makeNote('a1', 0, 1, 60, 'a'), makeNote('a2', 1, 1, 62, 'i'),
    makeNote('b1', 4, 1, 64, 'u'), makeNote('b2', 5, 1, 65, 'e'),
    makeNote('c1', 8, 1, 67, 'o'), makeNote('c2', 9, 1, 69, 'a'),
  ];
  s.bpm = 120; s.tempoMap = []; s.sampleNote = 'C4'; s.device = 'cpu'; s.automationClips = [];
  return { s, tid: tr.id };
}

/* ============================ L71 增量渲染 ============================ */
test('swarm-tune L71: 3 句轨全量渲染 1 次调用，未改动时全部复用且 0 次引擎调用', async () => {
  const { s, tid } = setupUtauPhraseStore();
  assert.equal(await s.renderTrack(tid), '');
  assert.equal(engineCalls.length, 1, '全量一次调用');
  assert.equal(engineCalls[0].notes.length, 6);
  assert.deepEqual({ phrases: s._phraseStats.phrases, reused: s._phraseStats.reused, rendered: s._phraseStats.rendered, calls: s._phraseStats.calls },
    { phrases: 3, reused: 0, rendered: 3, calls: 1 });
  assert.ok(s.renderByTrack[tid] && s.renderByTrack[tid].length > 44);
  const bytes = s.renderByTrack[tid].slice();
  assert.equal(await s.renderTrack(tid), '');
  assert.equal(engineCalls.length, 1, '未改动时不调用引擎');
  assert.deepEqual({ reused: s._phraseStats.reused, rendered: s._phraseStats.rendered, calls: s._phraseStats.calls },
    { reused: 3, rendered: 0, calls: 0 });
  assert.ok(Buffer.from(s.renderByTrack[tid]).equals(Buffer.from(bytes)), '复用后长度/内容一致');
});

test('swarm-tune L71: 只改中间一句只重渲那一句（局部重算）', async () => {
  const { s, tid } = setupUtauPhraseStore();
  await s.renderTrack(tid);
  assert.equal(engineCalls.length, 1);
  s.updateNote('b1', { pitch: 70 });
  assert.equal(await s.renderTrack(tid), '');
  assert.equal(engineCalls.length, 2, '只多一次引擎调用');
  assert.equal(engineCalls[1].notes.length, 2, '仅下发第二句 2 个音符');
  assert.deepEqual(engineCalls[1].notes.map(n => n.pitch), [70, 65]);
  assert.deepEqual({ phrases: s._phraseStats.phrases, reused: s._phraseStats.reused, rendered: s._phraseStats.rendered, calls: s._phraseStats.calls },
    { phrases: 3, reused: 2, rendered: 1, calls: 1 });
});

test('swarm-tune L71: 只改最后一句会重渲末句并保留前两句缓存', async () => {
  const { s, tid } = setupUtauPhraseStore();
  await s.renderTrack(tid);
  const cache = s._phraseCache[tid];
  const firstHash = cache.phrases[0].hash, secondHash = cache.phrases[1].hash, lastHash = cache.phrases[2].hash;
  s.updateNote('c2', { lyric: 'u' });
  assert.equal(await s.renderTrack(tid), '');
  assert.equal(engineCalls.length, 2);
  assert.equal(engineCalls[1].notes.length, 2, '仅末句两个音符');
  assert.deepEqual({ reused: s._phraseStats.reused, rendered: s._phraseStats.rendered, calls: s._phraseStats.calls },
    { reused: 2, rendered: 1, calls: 1 });
  assert.equal(s._phraseCache[tid].phrases[0].hash, firstHash, '第一句指纹保持');
  assert.equal(s._phraseCache[tid].phrases[1].hash, secondHash, '第二句指纹保持');
  assert.notEqual(s._phraseCache[tid].phrases[2].hash, lastHash, '末句指纹改变');
});

test('swarm-tune L71: 改速度 / 改首句边界 / 改 PIT 曲线会整份上下文失效并全句重渲', async () => {
  const { s, tid } = setupUtauPhraseStore();
  await s.renderTrack(tid);
  let n = 1;
  s.bpm = 90;
  await s.renderTrack(tid);
  assert.equal(engineCalls.length, ++n); assert.equal(engineCalls[n - 1].notes.length, 6);
  assert.deepEqual({ reused: s._phraseStats.reused, rendered: s._phraseStats.rendered }, { reused: 0, rendered: 3 });
  assert.equal(engineCalls[n - 1].bpm, 90);
  s.bpm = 120;
  await s.renderTrack(tid);
  assert.equal(engineCalls.length, ++n); assert.equal(engineCalls[n - 1].notes.length, 6);
  s.updateNote('a1', { startBeat: 0.5 }); // 首句边界变化，整轨上下文键改变
  await s.renderTrack(tid);
  assert.equal(engineCalls.length, ++n); assert.equal(engineCalls[n - 1].notes.length, 6);
  assert.deepEqual({ reused: s._phraseStats.reused, rendered: s._phraseStats.rendered }, { reused: 0, rendered: 3 });
  s.setCurve(tid, 'PIT', [{ beat: 0, value: 0 }, { beat: 8, value: 100 }]);
  await s.renderTrack(tid);
  assert.equal(engineCalls.length, ++n, 'PIT 改变需重渲');
  assert.ok(engineCalls[n - 1].curves.some(c => c.abbr === 'PIT'));
});

test('swarm-tune L71: 末句时值改变触发边界上下文失效（整轨重渲而非错用旧窗口）', async () => {
  const { s, tid } = setupUtauPhraseStore();
  await s.renderTrack(tid);
  s.updateNote('c2', { durBeat: 2 });
  await s.renderTrack(tid);
  assert.equal(engineCalls.length, 2);
  assert.equal(engineCalls[1].notes.length, 6, '末句变长改变了末句 endBeat，上下文键包含 phrase endBeat');
  assert.deepEqual({ reused: s._phraseStats.reused, rendered: s._phraseStats.rendered }, { reused: 0, rendered: 3 });
});

test('swarm-tune L71: A/B 渲染结果保留上一版，切换与采用 A 的 store 状态', async () => {
  const { s, tid } = setupUtauPhraseStore();
  await s.renderTrack(tid);
  const b1 = s.renderByTrack[tid].slice();
  assert.equal(s.renderUrlA, '', '首版没有 A');
  const urlB1 = s.renderUrlB;
  s.updateNote('b1', { pitch: 71 });
  await s.renderTrack(tid);
  const b2 = s.renderByTrack[tid].slice();
  assert.equal(Buffer.compare(Buffer.from(b1), Buffer.from(b2)) !== 0, true, '两次渲染字节不同');
  assert.equal(Buffer.compare(Buffer.from(s.renderPrevByTrack[tid]), Buffer.from(b1)), 0, 'A 保留上一版');
  assert.ok(s.renderUrlA && s.renderUrlB && s.renderUrlA !== s.renderUrlB);
  assert.equal(s.abWhich, 'B'); assert.equal(s.renderUrl, s.renderUrlB);
  s.toggleAB('A');
  assert.equal(s.abWhich, 'A'); assert.equal(s.renderUrl, s.renderUrlA);
  assert.ok(s._phraseCache[tid], '仅切换 A/B 不清乐句缓存');
  s.adoptA(tid);
  assert.equal(Buffer.compare(Buffer.from(s.renderByTrack[tid]), Buffer.from(b1)), 0, 'adoptA 后当前字节=上一版');
  assert.equal(Buffer.compare(Buffer.from(s.renderPrevByTrack[tid]), Buffer.from(b2)), 0, 'adoptA 后上一版=刚换下的 B');
  assert.equal(s._phraseCache[tid], undefined, 'adoptA 作废乐句缓存');
  assert.equal(s.abWhich, 'B', 'adoptA 后回到当前版(B)，不能停在 A 继续听被换下的旧版');
  assert.equal(s.renderUrl, s.renderUrlB, 'adoptA 后 renderUrl 指向当前版 B 的 URL');
});

test('swarm-tune L71: 选择 A 时传输器拿到上一版字节，切回 B 恢复当前版', async () => {
  const { s, tid } = setupUtauPhraseStore();
  await s.renderTrack(tid);
  const b1 = s.renderByTrack[tid].slice();
  s.updateNote('b1', { pitch: 71 }); await s.renderTrack(tid);
  const b2 = s.renderByTrack[tid].slice();
  assert.equal(Buffer.compare(Buffer.from(s.transportBytes[tid]), Buffer.from(b2)), 0, 'B 模式装当前版');
  s.toggleAB('A');
  assert.equal(Buffer.compare(Buffer.from(s.transportBytes[tid]), Buffer.from(b1)), 0, 'A 模式应装上一版字节');
  assert.equal(Buffer.compare(Buffer.from(s.renderByTrack[tid]), Buffer.from(b2)), 0, '切换 A/B 不应篡改当前渲染结果');
  s.toggleAB('B');
  assert.equal(Buffer.compare(Buffer.from(s.transportBytes[tid]), Buffer.from(b2)), 0, '切回 B 恢复当前版');
});

test('swarm-tune L71: 多轨下 A/B 按轨取上一版，未重渲的轨保持当前版', async () => {
  const { s, tid } = setupUtauPhraseStore();
  await s.renderTrack(tid);
  const t1old = s.renderByTrack[tid].slice();
  const other = s.addTrack('utau');
  const tr2 = track(s, other);
  tr2.singer = 'test-voicebank'; tr2.language = 'ja'; tr2.curves = []; tr2.pitchCurve = []; tr2.fx = [];
  tr2.notes = [makeNote('o1', 0, 1, 60, 'a'), makeNote('o2', 1, 1, 62, 'i')];
  const keepOther = s.activeTrackId;
  assert.ok(keepOther);
  await s.renderTrack(other);
  const t2 = s.renderByTrack[other].slice();
  assert.equal(s.renderPrevByTrack[other], undefined, '第二轨首版没有 A');
  // 只重渲第一轨 → 只有第一轨有上一版；第二轨保持自己的当前版
  s.updateNote('b1', { pitch: 71 });
  await s.renderTrack(tid);
  const t1new = s.renderByTrack[tid].slice();
  assert.notEqual(Buffer.compare(Buffer.from(t1old), Buffer.from(t1new)), 0);
  s.toggleAB('A');
  assert.equal(Buffer.compare(Buffer.from(s.transportBytes[tid]), Buffer.from(t1old)), 0, '第一轨取上一版');
  assert.equal(Buffer.compare(Buffer.from(s.transportBytes[other]), Buffer.from(t2)), 0, '未重渲的第二轨保持当前版');
  s.toggleAB('B');
  assert.equal(Buffer.compare(Buffer.from(s.transportBytes[tid]), Buffer.from(t1new)), 0, 'B 模式第一轨恢复当前版');
});

/* ============================ L72 渲染过期签名 ============================ */
function renderedStore() {
  const s = freshStore();
  const tr = s.tracks[0];
  tr.engine = 'utau'; tr.singer = 'voice-a'; tr.language = 'ja'; tr.curves = []; tr.pitchCurve = [];
  tr.notes = [makeNote('n1', 0, 1, 60, 'a'), makeNote('n2', 1, 1, 62, 'i')];
  tr.notes[0].phonemeOverrides = []; tr.notes[0].phExpressions = {};
  s.bpm = 120; s.tempoMap = []; s.sampleNote = 'C4'; s.device = 'auto'; s.automationClips = [];
  s._acceptResult({ ok: true, bytes: new Uint8Array([1, 2, 3, 4]) }, 'test', tr.id);
  return { s, tid: tr.id, tr };
}
const track = (s, tid) => s.tracks.find(t => t.id === tid);
test('changed-only rendering skips current voices and rejects detached or modified tracks', async () => {
  const {s,tr,tid}=renderedStore();
  const guard=s._renderGuard(tr);
  assert.ok(guard());
  const calls=[];
  s._renderOne=async voice=>{calls.push(voice.id);return '';};
  assert.equal(await s.renderAll(true),'');
  assert.deepEqual(calls,[]);
  tr.notes[0].pitch++;
  assert.equal(guard(),false);
  assert.deepEqual(s.pendingRenderIds,[tid]);
  assert.equal(await s.renderAll(true),'');
  assert.deepEqual(calls,[tid]);
  const next=s._renderGuard(tr);
  s.tracks=[{...tr}];
  assert.equal(next(),false);
});
test('import keeps source seconds in an existing variable-tempo project and supports undo', () => {
  const s = freshStore(), id=s.tracks[0].id;
  const midi={
    tempo:[{tick:0,us:1000000},{tick:480,us:500000}],
    meter:[{tick:0,num:3,den:4}],sourceSeconds:t=>t<=480?t/480:1+(t-480)/960,
    notes:[{start:240,end:960,midi:65}]
  };
  s.applyMidiTrack(id,midi,480,60);
  assert.equal(s.bpm,60);
  assert.equal(s.sigMap[0].num,3);
  assert.equal(s.tempoMap[1].bpm,120);
  assert.equal(s.tracks[0].notes[0].durBeat,1.5);
  s.undo();
  assert.equal(s.bpm,120);
  assert.equal(s.tempoMap.length,0);
  s.redo();
  s.bpm=120;
  s.tempoMap=[{beat:1,bpm:60}];
  const second=s.addTrack('diffsinger');
  s.applyMidiTrack(second,midi,480,60,true,false);
  const n=track(s,second).notes[0];
  assert.equal(s.bpm,120);
  assert.equal(n.startBeat,1);
  assert.equal(n.durBeat,1);
  s.undo();
  assert.equal(s.tracks.length,1);
  assert.equal(s.bpm,120);
});
const sigCases = [
  ['音符 startBeat', (s, tid) => { track(s, tid).notes[0].startBeat = 0.5; }],
  ['音符 durBeat', (s, tid) => { track(s, tid).notes[0].durBeat = 2; }],
  ['音符 pitch', (s, tid) => { track(s, tid).notes[0].pitch = 61; }],
  ['歌词 lyric', (s, tid) => { track(s, tid).notes[0].lyric = 'o'; }],
  ['vibrato', (s, tid) => { track(s, tid).notes[0].vibrato = true; }],
  ['vibDepth', (s, tid) => { track(s, tid).notes[0].vibDepth = 50; }],
  ['vibFreq', (s, tid) => { track(s, tid).notes[0].vibFreq = 6; }],
  ['vibIn', (s, tid) => { track(s, tid).notes[0].vibIn = 10; }],
  ['vibOut', (s, tid) => { track(s, tid).notes[0].vibOut = 10; }],
  ['vibShift', (s, tid) => { track(s, tid).notes[0].vibShift = 10; }],
  ['vibDrift', (s, tid) => { track(s, tid).notes[0].vibDrift = 10; }],
  ['vibVolLink', (s, tid) => { track(s, tid).notes[0].vibVolLink = true; }],
  ['phonemeOverrides', (s, tid) => { track(s, tid).notes[0].phonemeOverrides = [{ index: 0, phoneme: 'a', ms: 12 }]; }],
  ['phExpressions', (s, tid) => { track(s, tid).notes[0].phExpressions = { 0: { vol: 80 } }; }],
  ['pitchOffset', (s, tid) => { track(s, tid).notes[0].pitchOffset = 10; }],
  ['velocity', (s, tid) => { track(s, tid).notes[0].velocity = 80; }],
  ['gender', (s, tid) => { track(s, tid).notes[0].gender = 10; }],
  ['singer', (s, tid) => { track(s, tid).singer = 'voice-b'; }],
  ['engine', (s, tid) => { s.patchTrack(tid, { engine: 'diffsinger' }); }],
  ['language', (s, tid) => { track(s, tid).language = 'zh'; }],
  ['resampler', (s, tid) => { track(s, tid).resampler = 'resampler.exe'; }],
  ['wavtool', (s, tid) => { track(s, tid).wavtool = 'wavtool.exe'; }],
  ['depth', (s, tid) => { track(s, tid).depth = 0.45; }],
  ['steps', (s, tid) => { track(s, tid).steps = 28; }],
  ['curves DYN', (s, tid) => { s.setCurve(tid, 'DYN', [{ beat: 0, value: 80 }]); }],
  ['pitchCurve', (s, tid) => { s.setPitchCurve([{ beat: 0, cents: 80 }]); }],
  ['partStarts', (s, tid) => { track(s, tid).partStarts = [0, 4]; }],
  ['BPM', (s) => { s.bpm = 132; }],
  ['tempoMap', (s) => { s.tempoMap = [{ beat: 0, bpm: 120 }, { beat: 4, bpm: 132 }]; }],
  ['sampleNote', (s) => { s.sampleNote = 'D4'; }],
  ['device', (s) => { s.device = 'cpu'; }],
  ['automationClips（本轨）', (s, tid) => { s.automationClips = [{ id: 'clip1', trackId: tid }]; }],
];
for (const [name, mutate] of sigCases) {
  test('swarm-tune L72: 改 ' + name + ' 后旧渲染必须过期', () => {
    const { s, tid } = renderedStore();
    assert.equal(s.staleRenderIds.includes(tid), false, '初始签名匹配');
    mutate(s, tid);
    assert.equal(s.staleRenderIds.includes(tid), true, name + ' 未使旧渲染过期');
  });
}
test('swarm-tune L72: 其它轨的 automation clip 不应让本轨过期', () => {
  const { s, tid } = renderedStore();
  assert.equal(s.staleRenderIds.includes(tid), false);
  s.automationClips = [{ id: 'clip-other', trackId: 'tr-other' }];
  assert.equal(s.staleRenderIds.includes(tid), false, 'JSON 数组过滤后其他轨 clip 不改变本轨签名');
});

test('swarm-tune L72: DS vocoder / speaker 与 UTAU renderer / engine 写入 localStorage 并同步后旧渲染应过期', () => {
  for (const [key, val] of [['fufumidi_ds_vocoder_v2', 'v2'], ['fufumidi_ds_speaker_v2', 'spk2'], ['fufumidi_utau_renderer', 'WORLDLINE-R'], ['fufumidi_utau_engine', 'legacy']]) {
    storageMap.clear();
    const { s, tid } = renderedStore();
    // 不先读取 staleRenderIds：改 key 后同步到 store 再首次读取，签名应包含该设置
    storage.setItem(key, val);
    s.syncRenderEnv();
    assert.equal(s.staleRenderIds.includes(tid), true, key + ' 未进入签名');
  }
});

test('swarm-tune L72: 改 vibFade 后旧渲染必须过期', () => {
  const { s, tid } = renderedStore();
  assert.equal(s.staleRenderIds.includes(tid), false);
  track(s, tid).notes[0].vibFade = 10;
  assert.equal(s.staleRenderIds.includes(tid), true, 'vibFade 未进入音符指纹');
});
test('swarm-tune L72: 先读过 staleRenderIds 后本地设置变化，syncRenderEnv 使缓存 getter 失效', () => {
  for (const [key, val] of [['fufumidi_ds_vocoder_v2', 'v2'], ['fufumidi_ds_speaker_v2', 'spk2'], ['fufumidi_utau_renderer', 'WORLDLINE-R'], ['fufumidi_utau_engine', 'legacy']]) {
    storageMap.clear();
    const { s, tid } = renderedStore();
    assert.equal(s.staleRenderIds.includes(tid), false, '初始签名匹配');
    storage.setItem(key, val);
    s.syncRenderEnv();
    assert.equal(s.staleRenderIds.includes(tid), true, key + ' 变化后同步渲染环境，staleRenderIds 必须重算');
  }
});
test('swarm-tune L72: setRenderEnv 写 localStorage 并使旧渲染过期，单字段更新不覆盖其它键', () => {
  const { s, tid } = renderedStore();
  s.setRenderEnv({ dsVocoder: 'voc-keep' });
  s._acceptResult({ ok: true, bytes: new Uint8Array([5, 6, 7]) }, 'test', tid);
  assert.equal(s.staleRenderIds.includes(tid), false);
  s.setRenderEnv({ utauRenderer: 'WORLDLINE-R' });
  assert.equal(storage.getItem('fufumidi_utau_renderer'), 'WORLDLINE-R');
  assert.equal(storage.getItem('fufumidi_ds_vocoder_v2'), 'voc-keep', '只改 renderer 不应覆盖 vocoder');
  assert.equal(s.renderEnv.utauRenderer, 'WORLDLINE-R');
  assert.equal(s.staleRenderIds.includes(tid), true, 'setRenderEnv 后旧渲染应立刻显示过期');
});

test('swarm-tune L72: replaceNotes 不清空 renderSig，旧渲染过期', () => {
  const { s, tid } = renderedStore();
  const before = track(s, tid).renderSig;
  assert.ok(before, '渲染后签名非空');
  s.replaceNotes(tid, [{ id: 'n1', startBeat: 0, durBeat: 1, pitch: 60, lyric: 'a' }, { id: 'n3', startBeat: 2, durBeat: 1, pitch: 67, lyric: 'i' }]);
  assert.equal(track(s, tid).renderSig, before, 'replaceNotes 不改写 renderSig');
  assert.equal(s.staleRenderIds.includes(tid), true, '替换音符后旧渲染必须过期');
});
test('swarm-tune L72: undo 回到渲染时状态后保留的 renderSig 重新匹配为不过期', () => {
  const { s, tid } = renderedStore();
  const sig = track(s, tid).renderSig;
  s.pushUndo(); // 在渲染状态（pitch=60）下记录快照
  s.updateNote('n1', { pitch: 65 });
  assert.equal(s.staleRenderIds.includes(tid), true);
  s.undo();
  assert.equal(track(s, tid).notes[0].pitch, 60);
  assert.equal(track(s, tid).renderSig, sig, 'renderSig 不随快照回滚，仍为渲染时签名');
  assert.equal(s.staleRenderIds.includes(tid), false, '状态回到渲染时，旧签名应重新匹配');
});

/* ============================ L74 撤销/重做 v2 ============================ */
test('swarm-tune L74: 新增/删除轨道 undo/redo 完整恢复轨道字段', () => {
  const s = freshStore();
  const base = s.tracks.length;
  const id = s.addTrack('utau');
  const tr = track(s, id);
  tr.name = '新轨'; tr.singer = 'vb'; tr.language = 'ja'; tr.resampler = 'r'; tr.wavtool = 'w';
  assert.equal(s.tracks.length, base + 1);
  s.undo();
  assert.equal(s.tracks.some(t => t.id === id), false, 'undo 新增轨');
  s.redo();
  assert.equal(s.tracks.some(t => t.id === id), true, 'redo 恢复轨');
  const gone = s.addTrack('utau');
  track(s, gone).name = '将被删'; track(s, gone).gainDb = -4;
  const before = JSON.parse(JSON.stringify(track(s, gone)));
  s.removeTrack(gone);
  assert.equal(s.tracks.some(t => t.id === gone), false);
  s.undo();
  const back = track(s, gone);
  assert.equal(!!back, true, 'undo 删除轨');
  assert.equal(back.name, '将被删'); assert.equal(back.gainDb, -4);
  s.redo();
  assert.equal(s.tracks.some(t => t.id === gone), false, 'redo 再删除');
});

test('swarm-tune L74: 加/删 FX、改 FX 参数 undo/redo 完整恢复', () => {
  const s = freshStore(); const id = s.tracks[0].id;
  s.addFx(id, 'gain');
  const one = track(s, id).fx[0];
  assert.ok(one && one.id);
  s.pushUndo();
  s.patchFx(id, one.id, { params: { gainDb: -6 } });
  assert.equal(track(s, id).fx[0].params.gainDb, -6);
  s.undo();
  assert.equal(track(s, id).fx[0].params.gainDb, one.params.gainDb, 'undo FX 参数');
  s.redo();
  assert.equal(track(s, id).fx[0].params.gainDb, -6, 'redo FX 参数');
  s.addFx(id, 'reverb');
  assert.equal(track(s, id).fx.length, 2);
  const ids = track(s, id).fx.map(f => f.id);
  s.undo();
  assert.equal(track(s, id).fx.length, 1, 'undo 新增 FX');
  s.redo();
  assert.deepEqual(track(s, id).fx.map(f => f.id), ids, 'redo 新增 FX 保序保 id');
  s.removeFx(id, ids[0]);
  assert.deepEqual(track(s, id).fx.map(f => f.id), [ids[1]]);
  s.undo();
  assert.deepEqual(track(s, id).fx.map(f => f.id), ids, 'undo 删除 FX');
});

test('swarm-tune L74: 改歌手/引擎/语言/depth/steps/增益 undo/redo 完整恢复，换引擎同时回退曲线', () => {
  const s = freshStore(); const id = s.tracks[0].id; const tr = track(s, id);
  tr.engine = 'utau'; tr.singer = 'old-v'; tr.singerName = '旧'; tr.language = 'ja';
  tr.resampler = 'old-r'; tr.wavtool = 'old-w'; tr.depth = 0.9; tr.steps = 12; tr.gainDb = -2;
  tr.curves = [{ abbr: 'DYN', points: [{ beat: 0, value: 80 }] }, { abbr: 'PIT', points: [{ beat: 0, value: 20 }] }];
  tr.pitchCurve = [{ beat: 0, cents: 20 }];
  const before = JSON.parse(JSON.stringify(tr));
  s.pushUndo();
  s.patchTrack(id, { engine: 'diffsinger' }); // 真实 UI/预设也是先切引擎，再写歌手
  s.patchTrack(id, { singer: 'new-ds', singerName: '新', language: 'zh', depth: 0.4, steps: 32, gainDb: 3, resampler: 'new-r', wavtool: 'new-w' });
  assert.equal(track(s, id).engine, 'diffsinger');
  assert.equal(track(s, id).curves.some(c => c.abbr === 'DYN'), false, '切 DS 后清掉不适用 DYN');
  assert.equal(track(s, id).curves.some(c => c.abbr === 'PIT'), true, 'PIT 两引擎通用保留');
  s.undo();
  const back = JSON.parse(JSON.stringify(track(s, id)));
  delete back.renderSig; // renderSig 是渲染态元数据，故意不随模型快照回退
  assert.deepEqual(back, before, 'undo 完整恢复旧引擎/旧歌手/曲线/参数/增益');
  s.redo();
  const again = track(s, id);
  assert.equal(again.engine, 'diffsinger'); assert.equal(again.depth, 0.4); assert.equal(again.steps, 32); assert.equal(again.gainDb, 3);
  assert.equal(again.singer, 'new-ds'); assert.equal(again.language, 'zh'); assert.equal(again.resampler, 'new-r');
  assert.equal(again.curves.some(c => c.abbr === 'DYN'), false);
});

test('swarm-tune L74: 撤销后选中状态不留失效 id；activeTrackId 与 automationClips 随 v2 快照恢复', () => {
  const s = freshStore(); const id = s.tracks[0].id;
  const created = s.tracks[0];
  s.pushUndo();
  const nid = s.addNote(0, 60);
  assert.ok(nid); assert.equal(s.selectedId, nid);
  s.undo();
  assert.equal(s.tracks[0].notes.length, 0, 'undo addNote');
  assert.equal(s.selectedId, null, '被撤销的音符不能留在 selectedId');
  assert.deepEqual(s.selectedIds, []);
  const id2 = s.addNote(1, 62);
  s.selectMany([id2]);
  const clip = { id: 'c1', trackId: id, startBeat: 0, endBeat: 2, points: [{ beat: 0, value: 0 }, { beat: 2, value: 1 }] };
  s.pushUndo();
  s.automationClips = [{ id: 'c1', trackId: id, abbr: 'DYN', startBeat: 0, endBeat: 2, points: [{ beat: 0, value: 50 }, { beat: 2, value: 50 }], loop: false }];
  s.undo();
  assert.deepEqual(s.automationClips, [], 'undo 加 automation clip 恢复');
  s.redo();
  assert.equal(s.automationClips.length, 1, 'redo 恢复 clip');
  // activeTrackId 在快照里：新增轨后 undo 回原活动轨
  s.selectTrack(id);
  const t2 = s.addTrack('utau');
  assert.equal(s.activeTrackId, t2);
  s.undo(); assert.equal(s.activeTrackId, id, 'undo addTrack 恢复活动轨');
  s.redo(); assert.equal(s.activeTrackId, t2, 'redo 恢复新活动轨');
});

test('swarm-tune L74: 删除轨再 undo 后该轨的渲染/乐句缓存不误留', async () => {
  const { s, tid } = setupUtauPhraseStore();
  await s.renderTrack(tid);
  const other = s.addTrack('utau');
  track(s, other).singer = 'vb2'; track(s, other).notes = [makeNote('x1', 0, 1, 60, 'a')];
  await s.renderTrack(other);
  assert.ok(s._phraseCache[other] && s.renderByTrack[other]);
  const otherUrl = s.renderUrl;
  s.removeTrack(other);
  assert.equal(s._phraseCache[other], undefined); assert.equal(s.renderByTrack[other], undefined);
  assert.ok(revokedUrls.includes(otherUrl), '已删轨的 Blob URL 应被 revoke');
  assert.notEqual(s.renderUrl, otherUrl, '重建后的 URL 不应仍是已删轨的旧 URL');
  assert.ok(s.renderUrl, '仍存在的 tid 渲染结果仍可导出/播放');
  assert.equal(s.exportBytes !== null, true, '仍存在的 tid 渲染结果仍可导出');
  s.undo();
  assert.equal(s.tracks.some(t => t.id === other), true, '轨本体已恢复');
  assert.equal(s.renderByTrack[other], undefined, '恢复的轨不应错误继承已删缓存');
  assert.equal(s._phraseCache[other], undefined);
  // 还剩 tid 的渲染结果：全局引用重建到仍存在的轨，旧轨 URL 被 revoke，不能继续指向已删轨
  assert.ok(s.renderUrl, 'undo 恢复无渲染轨后，仍存在的 tid 渲染结果仍可导出/播放');
});

test('swarm-tune L74: 撤销删轨后清理并 revoke _lastBytes/renderUrl/renderUrlA/renderUrlB', () => {
  const s = freshStore();
  const firstId = s.tracks[0].id;
  const other = s.addTrack('utau'); // pushUndo：历史栈顶只有这一条新增轨操作
  s._acceptResult({ ok: true, bytes: new Uint8Array([9, 9, 9, 9]) }, 'test', other);
  const otherBytes = s.renderByTrack[other].slice();
  const otherUrl = s.renderUrl;
  assert.equal(getLastWavBytes() !== null, true, '前置：_lastBytes 有值');
  s.undo(); // 撤回到添加前：只剩 firstId（未渲染）
  assert.equal(s.tracks.some(t => t.id === other), false, '轨已撤销');
  assert.equal(s.renderByTrack[other], undefined, '按轨字节已清理');
  assert.equal(s.activeTrackId, firstId);
  assert.equal(s.renderUrl, '', 'renderUrl 应清空');
  assert.equal(s.renderUrlA, '', 'renderUrlA 应清空');
  assert.equal(s.renderUrlB, '', 'renderUrlB 应清空');
  assert.equal(s.abWhich, 'B');
  assert.equal(s.exportBytes, null, 'exportBytes 不应回退到已删轨字节');
  assert.equal(getLastWavBytes(), null, '_lastBytes 应清空');
  assert.ok(revokedUrls.includes(otherUrl), '已删轨 Blob URL 应被 revoke');
  assert.notEqual(otherUrl, '', '前置：确有已删轨 URL');
  assert.ok(otherBytes.length > 0);
});

test('swarm-tune L74: undo/redo 真正恢复快照后递增 restoreRev，供传输器重装', () => {
  const s = freshStore(); const id = s.tracks[0].id;
  s.patchTrack(id, { gainDb: 0 });
  s.pushUndo();
  s.patchTrack(id, { gainDb: -6 });
  const r0 = s.restoreRev;
  s.undo();
  assert.equal(s.restoreRev, r0 + 1, 'undo 成功后 restoreRev 递增');
  assert.equal(track(s, id).gainDb, 0, 'undo 恢复旧增益');
  s.redo();
  assert.equal(s.restoreRev, r0 + 2, 'redo 成功后 restoreRev 递增');
  assert.equal(track(s, id).gainDb, -6, 'redo 恢复新增益');
  // 栈顶为空时 undo 不递增
  s.clearHistory();
  const r1 = s.restoreRev;
  s.undo();
  assert.equal(s.restoreRev, r1, '空撤销不应触发无意义重装');
});
;

test('swarm-tune L74: 连续 50 步撤销上限与内存规模（300 音符 × 60 次编辑）', (t) => {
  const s = freshStore(); const id = s.tracks[0].id; const tr = track(s, id);
  tr.engine = 'diffsinger'; tr.singer = 'voice'; tr.language = 'zh'; tr.fx = []; tr.curves = []; tr.pitchCurve = [];
  tr.notes = Array.from({ length: 300 }, (_, i) => makeNote('m' + i, i * 0.5, 0.4, 60 + (i % 12), 'la'));
  for (let step = 0; step < 60; step++) {
    s.pushUndo();
    s.updateNote('m' + (step % 300), { pitch: 60 + ((step + 1) % 24), lyric: 's' + step });
  }
  const snap = s._snapshotNotes();
  const bytes = Buffer.byteLength(snap, 'utf8');
  // 最多留 50 份 undo + 至多 50 份 redo；这里 undo 栈满后容量应封顶 50× 单份大小
  t.diagnostic(`snapshot JSON ${bytes} bytes × 50 ≈ ${(bytes * 50 / 1024 / 1024).toFixed(2)} MiB`);
  assert.ok(bytes > 1000, '快照非空');
  assert.ok(bytes * 50 < 64 * 1024 * 1024, `50 份快照应 <64MiB，实测 ${(bytes * 50 / 1024 / 1024).toFixed(2)} MiB`);
  let undone = 0;
  while (s.canUndo && undone < 100) { s.undo(); undone += 1; }
  assert.equal(undone, 50, 'undo 栈应封顶 50 步');
  assert.equal(s.canUndo, false, '50 步前史被丢弃（合理上限，符合文档）');
  assert.equal(s.canRedo, true);
  let redone = 0;
  while (s.canRedo && redone < 100) { s.redo(); redone += 1; }
  assert.equal(redone, 50, 'redo 全部 50 步');
  assert.equal(track(s, id).notes.find(n => n.id === 'm59').lyric, 's59', 'redo 回到最新状态');
});

test('batch moves keep duplicate IDs isolated by track and preserve undo', () => {
  const s = freshStore();
  const first = s.activeTrack;
  first.notes = [makeNote('same', 1, 1, 60)];
  const id = s.addTrack('utau');
  const other = s.tracks.find(t => t.id === id);
  other.notes = [makeNote('same', 2, 2, 64), makeNote('next', 3, 1, 65)];
  s.pushUndo();
  assert.equal(s.applyNoteMoves([
    { trackId: first.id, noteId: 'same', pitch: -5, durBeat: .001 },
    { trackId: first.id, noteId: 'same', pitch: 60 },
    { trackId: other.id, noteId: 'same', pitch: 135, startBeat: -1 },
    { trackId: other.id, noteId: 'missing', pitch: 62 },
  ]), 2);
  assert.deepEqual([first.notes[0].pitch, first.notes[0].durBeat], [0, .0625]);
  assert.deepEqual([other.notes[0].pitch, other.notes[0].startBeat], [127, 0]);
  assert.equal(s.nudgeNotes(['same', 'next', 'missing', 'same'], .25, 1), 3);
  assert.deepEqual(first.notes.map(n => [n.startBeat, n.pitch]), [[1.5, 2]]);
  assert.deepEqual(other.notes.map(n => [n.startBeat, n.pitch]), [[0, 127], [3.25, 66]]);
  s.undo();
  assert.deepEqual(s.tracks.map(t => t.notes[0].pitch), [60, 64]);
});

test('large batch absolute and relative moves scan the track once per action', () => {
  const s = freshStore();
  const tr = s.activeTrack;
  let reads = 0;
  const n = 3000;
  tr.notes = Array.from({length:n}, (_,i) => ({
    ...makeNote(String(i), i, 1, 60),
    get id() { reads++; return String(i); },
  }));
  const ids = Array.from({length:n}, (_,i) => String(n-i-1));
  reads = 0;
  assert.equal(s.applyNoteMoves(ids.map(noteId => ({trackId:tr.id, noteId, pitch:71}))), n);
  assert.ok(reads <= 3*n);
  reads = 0;
  assert.equal(s.nudgeNotes(ids, .5, 1), n);
  assert.ok(reads <= 3*n);
  assert.equal(tr.notes[n-1].pitch, 72);
});

test('failed UTAU decode keeps the previous render and retries the changed phrase', async () => {
  const { s, tid } = setupUtauPhraseStore();
  assert.equal(await s.renderTrack(tid), '');
  const previous = s.renderByTrack[tid];
  s.tracks[0].notes[2].pitch++;
  const real = bridge.utauRenderTrack;
  try {
    bridge.utauRenderTrack = async () => ({ ok:true, bytes:new Uint8Array(5) });
    assert.match(await s.renderTrack(tid), /音频无效/);
    assert.equal(s.renderByTrack[tid], previous);
  } finally {
    bridge.utauRenderTrack = real;
  }
  assert.equal(await s.renderTrack(tid), '');
  assert.equal(s._phraseStats.rendered, 1);
  assert.equal(s._phraseStats.reused, 2);
});

test('raw stems use a single project snapshot, preserve tempo and report missing voices', async () => {
  const { s, tid } = setupUtauPhraseStore();
  const other = s.addTrack('diffsinger');
  const ds = s.tracks.find(t => t.id === other);
  ds.engine = 'diffsinger';
  ds.singer = 'ds';
  ds.notes = [makeNote('d', 5, 1, 65)];
  ds.name = s.tracks[0].name = 'A';
  s.tempoMap = [{beat:0,bpm:120},{beat:4,bpm:81}];
  const missing = s.addTrack('utau');
  s.tracks.find(t => t.id === missing).notes = [makeNote('m', 3, 1, 55)];
  s.tracks.find(t => t.id === missing).singer = '';
  s.tracks.push({id:'music',kind:'audio',audio:{fileName:'Piano.flac',path:'in.flac'}});
  const calls = [], original = {...bridge};
  const job = cfg => {
    calls.push(cfg);
    ds.notes[0].pitch = 77;
    s.tempoMap[1].bpm = 100;
    return {ok:true, savedTo:cfg.outPath || cfg.dest};
  };
  try {
    Object.assign(bridge,{pickDirectory:async () => 'out',utauRenderTrack:job,diffsingerRender:job,project:{copyAsset:job}});
    const result = await s.exportStems();
    assert.equal(result.total,4);
    assert.equal(result.saved.length,3);
    assert.equal(result.failed.length,1);
    assert.equal(result.stopped,false);
    assert.equal(s.busy,false);
    assert.equal(s.renderByTrack[tid],undefined);
    assert.deepEqual(calls.slice(0,2).map(c => c.tempoMap[1].bpm),[81,81]);
    assert.equal(calls[1].notes[0].pitch,65);
    assert.match(calls[1].outPath,/A \(2\)\.wav$/);
    assert.match(calls[2].dest,/Piano\.wav$/);
  } finally {
    delete bridge.pickDirectory;
    delete bridge.project;
    Object.assign(bridge,original);
  }
});

test('stop after the current stem and reject any unconfirmed write', async () => {
  const {s} = setupUtauPhraseStore();
  const original = bridge.utauRenderTrack;
  s.tracks.push({id:'backing',kind:'audio',audio:{fileName:'A.wav',path:'a.wav'}});
  try {
    bridge.pickDirectory = async () => null;
    assert.equal(await s.exportStems(),undefined);
    assert.equal(s.busy,false);
    bridge.pickDirectory = async () => 'out';
    bridge.utauRenderTrack = async () => { s.cancelRender(); return {ok:true}; };
    const result = await s.exportStems();
    assert.equal(result.failed.length,1);
    assert.equal(result.stopped,true);
    assert.equal(result.saved.length,0);
    assert.equal(s.busy,false);
  } finally {
    delete bridge.pickDirectory;
    bridge.utauRenderTrack = original;
  }
});

test('playback-only automation does not invalidate voice synthesis or erase A/B', async () => {
  const { s, tid } = setupUtauPhraseStore();
  assert.equal(await s.renderTrack(tid), '');
  const previous = s.renderByTrack[tid];
  s.setCurve(tid, 'VOL', [{beat:0,value:-6}]);
  s.setCurve(tid, 'PAN', [{beat:2,value:-1}]);
  s.automationClips=['track.gain','curve.VOL','curve.PAN'].map(parameterId => ({trackId:tid,parameterId}));
  assert.deepEqual(s.staleRenderIds, []);
  assert.equal(await s.renderAll(true), '');
  assert.equal(engineCalls.length,1);
  assert.equal(s.renderByTrack[tid], previous);
  s.automationClips.push({trackId:tid,parameterId:'curve.PIT'});
  assert.deepEqual(s.staleRenderIds,[tid]);
});

function stubBanks(t, props) {
  const old = {...bridge};
  Object.assign(bridge, props);
  t.after(() => {
    for (const k of Object.keys(props)) {
      if (k in old) bridge[k] = old[k];
      else delete bridge[k];
    }
  });
}

test('relink groups old Windows paths by engine and undo restores all voices together', async t => {
  const {s, tid} = setupUtauPhraseStore();
  const a = track(s, tid), b = track(s, s.addTrack('utau')), ds = track(s,s.addTrack('diffsinger'));
  a.singer = ds.singer = 'C:\\OLD\\Singer';
  b.singer = 'c:/old/singer/';
  b.singerName = 'Singer';
  ds.engine = 'diffsinger';
  const notes = JSON.stringify(a.notes);
  s.clearHistory();
  stubBanks(t, {checkVoicebanks: async items => items.map(({dir}) =>
    ({status: dir === 'C:/new' ? 'ready' : dir === 'C:/wrong' ? 'mismatch' : 'missing'}))});
  assert.ok(s.bankInUse('c:/OLD/SINGER'));
  await s.scanBankLinks();
  assert.equal(s.missingBanks.length, 2);
  const {key,tracks} = s.missingBanks[0];
  assert.equal(tracks.length,2);
  assert.equal(s.pendingRenderIds.length,0);
  assert.equal(s.renderableTracks.length,0);
  assert.ok(await s.relinkBank(key, 'C:/wrong', tracks));
  assert.equal(s.canUndo, false);
  assert.ok(await s.renderTrack(tid));
  assert.equal(await s.relinkBank(key, 'C:/new', tracks), '');
  assert.equal(a.singer, 'C:/new');
  assert.equal(b.singer, a.singer);
  assert.equal(ds.singer, 'C:\\OLD\\Singer');
  assert.equal(JSON.stringify(a.notes), notes);
  s.undo();
  assert.equal(track(s,tid).singer, 'C:\\OLD\\Singer');
  assert.equal(track(s,b.id).singer, 'c:/old/singer/');
  assert.equal(s.canUndo, false);
  s.redo();
  assert.equal(track(s,b.id).singer, 'C:/new');
});

test('an old bank check cannot replace a new result or overwrite a track edited during folder selection', async t => {
  const {s, tid} = setupUtauPhraseStore();
  let done;
  stubBanks(t, {checkVoicebanks: () => new Promise(resolve => { done = resolve; })});
  const pending = s.scanBankLinks();
  bridge.checkVoicebanks = async () => [{status:'missing'}];
  await s.scanBankLinks();
  done([{status:'ready'}]);
  await pending;
  assert.equal(s.missingBanks.length,1);
  const group = s.missingBanks[0];
  bridge.checkVoicebanks = () => new Promise(resolve => { done = resolve; });
  const repair = s.relinkBank(group.key, 'C:/new', group.tracks);
  track(s,tid).singer = 'C:/working';
  done([{status:'ready'}]);
  assert.ok(await repair);
  assert.equal(track(s,tid).singer,'C:/working');
});

test('refresh deduplicates scans, retains the failed catalog and checks external paths independently', async t => {
  const {s} = setupUtauPhraseStore();
  let calls = 0;
  s.banks = [{name:'keep',dir:'D:/ds',engine:'diffsinger'}];
  stubBanks(t, {
    utauListVoicebanks: async () => { calls++; return {ok:true,list:[{dir:'D:/a',name:'A'},{dir:'d:\\A',name:'A'}]}; },
    diffsingerListVoicebanks: async () => ({ok:false,error:'offline'}),
    checkVoicebanks: async () => [{status:'ready',stamp:'one'}],
  });
  await Promise.all([s.loadBanks(), s.loadBanks()]);
  assert.equal(calls,1);
  assert.equal(s.banks.length,2);
  assert.equal(s.banks[1].name,'keep');
  assert.equal(s.bankLoadError,'offline');
  assert.equal(s.missingBanks.length,0);
});

test('replacement at the same path invalidates audio and phrase reuse', async t => {
  const {s,tid} = setupUtauPhraseStore();
  let stamp = 'one';
  stubBanks(t, { checkVoicebanks: async () => [{status:'ready',stamp}] });
  await s.scanBankLinks();
  await s.renderTrack(tid);
  assert.deepEqual(s.staleRenderIds,[]);
  stamp = 'two';
  await s.scanBankLinks();
  assert.deepEqual(s.staleRenderIds,[tid]);
  await s.renderTrack(tid);
  assert.equal(s._phraseStats.reused,0);
  assert.deepEqual(s.staleRenderIds,[]);
});

test('USTX resolves only an unambiguous name within the same engine and resets all old renders', async t => {
  const {s,tid} = setupUtauPhraseStore();
  await s.renderTrack(tid);
  s.renderPrevByTrack[tid] = s.renderByTrack[tid];
  const tracks = ['Alice','Bob','Carol',''].map((name,index) => ({
    ...track(s,tid),id:'n'+index,singerName:name,singer:'',engine:'utau',
  }));
  stubBanks(t, {
    project:{ importUstx: async () => ({ok:true,json:{format:'fufumidi-song',version:1,tracks}}) },
    utauListVoicebanks: async () => ({ok:true,list:[
      {dir:'D:/1',name:'Alice'},{dir:'D:/2',name:'ALICE'},{dir:'D:/Bob',name:'B'}]}),
    diffsingerListVoicebanks: async () => ({ok:true,list:[{dir:'D:/3',name:'Carol'}]}),
  });
  const msg = await s.importUstx();
  assert.deepEqual(s.tracks.map(tr => tr.singer),['','D:/Bob','',''],msg);
  assert.equal(s.tracks[2].engine,'utau');
  assert.deepEqual(s.missingBanks.map(g => g.choices.length),[2,0]);
  for (const key of ['renderByTrack','renderPrevByTrack','_phraseCache']) assert.deepEqual(s[key],{});
});

test('A/B export, replacement URLs and adopted audio follow the same selected take', async () => {
  const { s, tid } = setupUtauPhraseStore();
  await s.renderTrack(tid);
  const first = s.renderByTrack[tid];
  s.updateNote('b1', {pitch:71});
  await s.renderTrack(tid);
  const second = s.renderByTrack[tid], secondURL = s.renderUrlB;
  s.toggleAB('A');
  assert.equal(s.exportBytes, first);
  s.updateNote('b1', {pitch:72});
  await s.renderTrack(tid);
  assert.ok(revokedUrls.includes(secondURL), 'replace both URLs while comparing the previous take');
  assert.equal(s._phraseStats.reused, 2);
  s.toggleAB('A');
  assert.equal(s.exportBytes, second);
  s.adoptA();
  assert.equal(s.exportBytes, second);
  assert.equal(getLastWavBytes(), second);
  assert.equal(s._phraseCache[tid], undefined);
});

// Exercise actual <script setup> handlers without mounting Electron or opening an audio device.
function singerControls(scope, names) {
  scope = { deck: { value: null }, isDs: {value: false}, singingMark, splitSingingMarks, ...scope };
  const { parse, compileScript } = requireFromFront('vue/compiler-sfc');
  const filename = path.join(FRONT, 'src/views/ViewSing.vue');
  const { descriptor } = parse(fs.readFileSync(filename, 'utf8'), { filename });
  const { scriptSetupAst } = compileScript(descriptor, { id: 'sing-controls' });
  const code = scriptSetupAst
    .filter(node => names.includes(node.id?.name || node.declarations?.[0]?.id.name))
    .map(node => descriptor.scriptSetup.content.slice(node.start, node.end)).join('\n');
  const js = esbuild.transformSync(code, { loader: 'ts', target: 'es2022' }).code;
  return new Function(...Object.keys(scope), js + '\nreturn {' + names.join(',') + '}')(...Object.values(scope));
}

test('DiffSinger lyric entry preserves ties, breaths and rests in auto and single-character modes', () => {
  const { tokenizeLyrics } = singerControls({ isDs: { value:true } }, ['CJK_RE','isWordChar','tokenizePlainLyrics','tokenizeLyrics']);
  for(const mode of ['auto','char']){
    assert.deepEqual(tokenizeLyrics('啊++~+* AP SP嗯',mode), ['啊','+','+~','+*','AP','SP','嗯']);
  }
  assert.deepEqual(tokenizeLyrics('HAPPY SPRING', 'auto'), ['HAPPY','SPRING']);
  assert.deepEqual(tokenizeLyrics('HAPPY', 'char'), ['H','A','P','P','Y']);
});

test('LRC and playhead follow project tempo changes, with one undo for a full import', () => {
  const store = freshStore();
  store.bpm = 120;
  store.tempoMap = [{ beat: 2, bpm: 60 }];
  store.activeTrack.notes = [makeNote('a', 1, .5, 60, 'old'), makeNote('b', 3, .5, 62, 'old')];
  const ui = singerControls({
    store, phraseClock, computed: requireFromFront('vue').computed,
    tr: { get value() { return store.activeTrack; } }, tpos: { value: 2000 },
    say() {}, sayErr: assert.fail, t: k => k,
  }, ['projectClock', 'beatAtMs', 'playheadBeat', 'CJK_RE', 'isWordChar', 'tokenizePlainLyrics', 'tokenizeLyrics', 'fillFromLrc']);
  assert.equal(ui.playheadBeat.value, 3);
  ui.fillFromLrc('[00:02.00]歌\n[00:00.50]唱');
  assert.deepEqual(store.activeTrack.notes.map(n => n.lyric), ['唱', '歌']);
  store.undo();
  assert.deepEqual(store.activeTrack.notes.map(n => n.lyric), ['old', 'old']);
  assert.equal(store.canUndo, false);
});

test('switching takes preserves position and play state, but stop during decode wins', async () => {
  const store = { abWhich: 'B', toggleAB(which) { this.abWhich = which; } };
  const transport = {
    positionMs: 1750, playing: true, durationMs: 5000,
    stop() { this.positionMs = 0; this.playing = false; },
    play() { this.playing = true; },
    seek(ms) { this.positionMs = ms; },
  };
  const ui = singerControls({
    store, transport, tpending: { value: false }, mixBusy: { value: false }, tplaying: {}, tpos: {},
    async reloadTransport() { transport.stop(); return ''; },
  }, ['resumeTake', 'switchTake', 'reloadQueued', 'scheduleTransportReload', 'tstop']);
  const toggle = async (take, stop = false) => {
    ui.switchTake(take);
    assert.equal(store.abWhich, take);
    ui.scheduleTransportReload();
    if (stop) queueMicrotask(ui.tstop);
    await new Promise(resolve => setImmediate(resolve));
  };
  await toggle('A');
  assert.equal(transport.positionMs, 1750);
  assert.equal(transport.playing, true);
  transport.playing = false;
  await toggle('B');
  assert.equal(transport.positionMs, 1750);
  assert.equal(transport.playing, false);
  transport.playing = true;
  await toggle('A', true);
  assert.equal(transport.positionMs, 0);
  assert.equal(transport.playing, false);
});

test('play on A never auto-renders a stale B or overwrites A for another pending voice', async () => {
  const store = {
    abWhich: 'A', renderPrevByTrack: { main: new Uint8Array([1]) },
    pendingRenderIds: ['main', 'unrendered'], staleRenderIds: ['main'],
    async renderAll() { assert.fail('renderAll would replace A'); },
  };
  const transport = { lanes: [{}], playing: false, play() { this.playing = true; } };
  const ui = singerControls({
    store, transport, tplaying: {}, refreshMix() {}, reloadTransport: assert.fail,
  }, ['tplay']);
  await ui.tplay();
  assert.equal(transport.playing, true);
});

test('vocal edition isolates obsolete bindings, preserves the score and never writes to the old path', () => {
  const s = freshStore();
  const old = s.activeTrack;
  old.engine = 'diffsinger';
  old.singer = 'old/location';
  old.singerName = 'old bank';
  old.notes = [makeNote('first', 2, 1, 61, 'na')];
  old.notes[0].vibrato = true;
  old.pitchCurve = [{ beat: 2, cents: -25 }];
  const json = s.projectSnapshot().json;
  delete json.tracks[0].vocalEdition;
  const before = JSON.stringify(json);
  const filePath = 'test.old.fufumidi';
  assert.equal(s.applyProjectData({ json, filePath }), '');
  assert.equal(JSON.stringify(json), before);
  assert.equal(s.originalProject, filePath);
  assert.equal(s.projectPath, '');
  assert.equal(s.activeTrack.engine, 'formant');
  assert.equal(s.activeTrack.singer, '');
  assert.equal(s.activeTrack.notes[0].lyric, 'na');
  assert.equal(s.activeTrack.notes[0].pitch, 61);
  assert.equal(s.activeTrack.notes[0].vibrato, false);
  assert.deepEqual(s.activeTrack.pitchCurve, []);
  s.patchTrack(s.activeTrackId, { singer: 'fuform:reed' });
  const saved = s.projectSnapshot().json;
  assert.equal(saved.tracks[0].vocalEdition, 2);
  const target = freshStore();
  assert.equal(target.applyProjectData({ json: saved, filePath: 'new.fufumidi' }), '');
  assert.equal(target.originalProject, '');
  assert.equal(target.projectPath, 'new.fufumidi');
  assert.equal(target.activeTrack.singer, 'fuform:reed');
});

test('formant audition preserves long notes and sends only the selected phrase', async () => {
  const s = freshStore();
  s.patchTrack(s.activeTrackId, { engine: 'formant', singer: 'fuform:silk' });
  const tr = s.activeTrack;
  tr.notes = [makeNote('a', 1, 2, 60), makeNote('b', 4, 20, 61)];
  await s.auditionPhrase({ ...tr, notes: [tr.notes[1]] }, 4, 10.1);
  const request = engineCalls.at(-1);
  assert.equal(request.voicebank, 'fuform:silk');
  assert.equal(request.notes.length, 1);
  assert.equal(request.notes[0].durBeat, 20);
  assert.equal(request.notes[0].startBeat, 0);
  assert.equal(s.busy, false);
});
