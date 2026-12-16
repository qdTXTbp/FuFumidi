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
  for (const [key, val] of [['fufumidi_ds_vocoder', 'v2'], ['fufumidi_ds_speaker', 'spk2'], ['fufumidi_utau_renderer', 'WORLDLINE-R'], ['fufumidi_utau_engine', 'legacy']]) {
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
  for (const [key, val] of [['fufumidi_ds_vocoder', 'v2'], ['fufumidi_ds_speaker', 'spk2'], ['fufumidi_utau_renderer', 'WORLDLINE-R'], ['fufumidi_utau_engine', 'legacy']]) {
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
  assert.equal(storage.getItem('fufumidi_ds_vocoder'), 'voc-keep', '只改 renderer 不应覆盖 vocoder');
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
