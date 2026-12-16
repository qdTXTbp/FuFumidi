// L57/L59/L60 · singer store 工程保存/交接 相关集成测试（esbuild 打包后在 node 下跑）。
// 构建并运行：
//   frontend/node_modules/.bin/esbuild frontend/tests/swarm-project-store.bundle.js --bundle --format=esm --platform=node --outfile=frontend/.tmp/swarm-project-store.test.mjs --external:pinia --external:vue
//   node --test frontend/.tmp/swarm-project-store.test.mjs
globalThis.window = globalThis.window || {};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';

const mock = { saveCalls: [], openCalls: 0, saveImpl: null, openImpl: null };
globalThis.window.fuBridge = {
  convert: async () => ({}),
  project: {
    save: async (payload) => { mock.saveCalls.push(payload); return mock.saveImpl(payload); },
    open: async () => { mock.openCalls++; return mock.openImpl(); },
  },
};

const { useSingerStore } = await import('../src/stores/singer.ts');

function freshStore() {
  mock.saveCalls = [];
  mock.openCalls = 0;
  mock.saveImpl = async () => ({ ok: false, error: 'mock saveImpl not set' });
  mock.openImpl = async () => ({ ok: false, error: 'mock openImpl not set' });
  setActivePinia(createPinia());
  const s = useSingerStore();
  if (!s.activeTrackId && s.tracks[0]) s.activeTrackId = s.tracks[0].id;
  return s;
}
function doc(opts = {}) {
  const tracks = [{
    id: 'tr1', name: '主旋律', kind: 'voice', engine: 'diffsinger', singer: '', singerName: '',
    language: 'zh', notes: opts.notes || [{ id: 'n1', startBeat: 0, durBeat: 1, pitch: 60, lyric: 'a', vibrato: false }],
    pitchCurve: [], muted: false, gainDb: 0,
  }];
  if (opts.audio) {
    tracks.push({
      id: 'tr2', name: '伴奏', kind: 'audio', engine: 'utau', language: 'zh', notes: [], pitchCurve: [],
      audio: { asset: 'a1', fileName: 'backing.wav', durationMs: 12345, skip: 1.5, trim: 250, fadeIn: 100, fadeOut: 300, gainDb: -3, muted: false },
    });
  }
  return {
    format: 'fufumidi-song', version: 1, app: 'FuFumidi', createdAt: '2026-12-16T00:00:00.000Z',
    bpm: 120, tempoMap: [{ beat: 0, bpm: 120 }], sigMap: [{ beat: 0, num: 4, den: 4 }], keySf: 0,
    device: 'auto', sampleNote: 'C4', activeTrackId: 'tr1', tracks,
    assets: opts.audio ? { a1: { name: 'backing.wav' } } : {}, meta: { title: opts.title || '测试工程', comment: '', artist: '', groups: [] },
    automationClips: [], ...(opts.extra || {}),
  };
}
function openResult(opts = {}) {
  return {
    ok: true, filePath: opts.filePath || 'C:/proj/a.fufumidi', revision: opts.revision || 'rev-a',
    legacy: !!opts.legacy, json: opts.json || doc({ audio: opts.audio }),
    resolved: opts.resolved !== undefined ? opts.resolved : (opts.audio ? { a1: 'C:/cache/a1.wav' } : {}),
  };
}
function metaJson(s) { return JSON.stringify([s.meta, s.bpm, s.keySf, s.tempoMap, s.sigMap]); }

/* ---------------------------------------------------------------- save cancel / errors */
test('P01/P02 store：另存取消返回 null；COPY_REQUIRED/CHANGED/VERIFY_FAILED 等失败不改工程状态', async () => {
  const s = freshStore();
  s.projectPath = 'C:/proj/current.fufumidi';
  s.projectRevision = 'rev-cur';
  s.originalProject = 'C:/proj/legacy.fufumidi';
  s.addNote(0, 60);
  const before = { path: s.projectPath, rev: s.projectRevision, orig: s.originalProject, notes: s.tracks[0].notes.length, histRev: s.histRev };

  mock.saveImpl = async () => ({ ok: false, cancelled: true });
  const cancelled = await s.saveProject(true);
  assert.equal(cancelled, null, '取消返回 null（不是错误）');
  assert.equal(mock.saveCalls[0].filePath, '', '另存为传空 filePath 让主进程弹框');
  assert.equal(mock.saveCalls[0].currentPath, before.path);
  assert.equal(mock.saveCalls[0].originalPath, before.orig);
  assert.equal(mock.saveCalls[0].revision, before.rev);
  assert.equal(s.projectPath, before.path); assert.equal(s.projectRevision, before.rev);
  assert.equal(s.tracks[0].notes.length, before.notes); assert.equal(s.histRev, before.histRev);

  for (const code of ['COPY_REQUIRED', 'CHANGED', 'VERIFY_FAILED']) {
    mock.saveCalls = [];
    mock.saveImpl = async () => ({ ok: false, code });
    const err = await s.saveProject(false);
    assert.equal(typeof err, 'string');
    assert.ok(err.length > 0, code + ' 应有提示');
    assert.equal(s.projectPath, before.path, code + ' 不应改 projectPath');
    assert.equal(s.projectRevision, before.rev, code + ' 不应改 projectRevision');
    assert.equal(s.tracks[0].notes.length, before.notes, code + ' 不应丢内存修改');
    assert.equal(s.histRev, before.histRev, code + ' 不改撤销历史版本');
    assert.equal(mock.saveCalls[0].filePath, before.path, '保存传当前路径+revision 供外部修改检测');
    assert.equal(mock.saveCalls[0].revision, before.rev);
  }
});

/* ---------------------------------------------------------------- P03 migration via store */
test('P03 store：打开旧包 → projectPath 置空/originalProject 记录 → 首次保存写 migration → 重开 restored migratedAt', async () => {
  const s = freshStore();
  mock.openImpl = async () => openResult({ legacy: true, audio: true, filePath: 'C:/old/legacy.fufumidi', revision: 'rev-old' });
  assert.equal(await s.openProject(), '');
  assert.equal(s.projectPath, '', '旧包不能作为直接覆盖目标');
  assert.equal(s.originalProject, 'C:/old/legacy.fufumidi');
  assert.equal(s.migratedAt, '');
  assert.equal(s.tracks.length, 2);
  assert.equal(s.tracks.find(x => x.kind === 'audio').audio.path, 'C:/cache/a1.wav', 'resolveAssetPaths 回填缓存路径');
  assert.equal(s.missingAudio.length, 0);

  mock.saveImpl = async () => ({ ok: true, filePath: 'C:/new/migrated.fufumidi', revision: 'rev-new', migratedAt: '2026-12-16T10:00:00.000Z' });
  assert.equal(await s.saveProject(false), '');
  const call = mock.saveCalls.at(-1);
  assert.equal(call.filePath, '', '旧包首次保存必须走另存为对话框');
  assert.equal(call.originalPath, 'C:/old/legacy.fufumidi');
  assert.equal(call.migratedAt, '', '首次迁移 migratedAt 为空由主进程生成');
  assert.equal(s.projectPath, 'C:/new/migrated.fufumidi');
  assert.equal(s.projectRevision, 'rev-new');
  assert.equal(s.migratedAt, '2026-12-16T10:00:00.000Z');

  // 再次打开（模拟重开新包）：migratedAt 从 json.migration.at 恢复
  mock.openImpl = async () => openResult({
    json: doc({ audio: true, extra: { packageRevision: 1, migration: { fromPackageRevision: 0, at: '2026-12-16T10:00:00.000Z' } } }),
    audio: true, filePath: 'C:/new/migrated.fufumidi', revision: 'rev-new2', legacy: false,
  });
  assert.equal(await s.openProject(), '');
  assert.equal(s.projectPath, 'C:/new/migrated.fufumidi');
  assert.equal(s.originalProject, '', '非 legacy 包原路径不设为旧包');
  assert.equal(s.migratedAt, '2026-12-16T10:00:00.000Z');
  assert.equal(s.projectRevision, 'rev-new2');
});

/* ---------------------------------------------------------------- P04 missing audio */
test('P04 store：MISSING_AUDIO 填充 missingAudio，保留轨道/修改/路径与 dirty', async () => {
  const s = freshStore();
  mock.openImpl = async () => openResult({ audio: true });
  assert.equal(await s.openProject(), '');
  const savedRev = s.histRev;
  const savedAt = s.histRev;
  s.addNote(4, 67); // 修改一个音符 → pushUndo → histRev 变化
  assert.notEqual(s.histRev, savedAt, '修改后 histRev 改变 → dirty');
  mock.saveImpl = async () => ({ ok: false, code: 'MISSING_AUDIO', missing: ['backing.wav'], missingIds: ['a1'] });
  const err = await s.saveProject(false);
  assert.ok(err && err.length > 0);
  assert.equal(s.missingAudio.length, 1);
  assert.deepEqual(s.missingAudio[0], { trackId: 'tr2', fileName: 'backing.wav', asset: 'a1', sourcePath: 'C:/cache/a1.wav' });
  assert.equal(s.projectPath, 'C:/proj/a.fufumidi', '失败不改 projectPath');
  assert.equal(s.projectRevision, 'rev-a', '失败不改 revision');
  assert.equal(s.tracks.length, 2, '轨道不丢');
  assert.equal(s.tracks[0].notes.length, 2, '内存修改保留');
  assert.notEqual(s.histRev, savedAt, '未保存标记保留');
  assert.equal(savedRev, savedAt);
});

/* ---------------------------------------------------------------- P06 / P12 open errors */
test('P06/P12 store：打开 INVALID_AUDIO/UNSUPPORTED_PROJECT 失败不改当前工程/路径/撤销状态', async () => {
  const s = freshStore();
  mock.openImpl = async () => openResult({ audio: true, filePath: 'C:/proj/A.fufumidi', revision: 'rev-A' });
  assert.equal(await s.openProject(), '');
  s.addNote(2, 62); // dirty
  const snapshot = () => JSON.stringify({
    tracks: s.tracks, path: s.projectPath, rev: s.projectRevision, orig: s.originalProject,
    migratedAt: s.migratedAt, missing: s.missingAudio, histRev: s.histRev,
  });
  const before = snapshot();
  for (const code of ['INVALID_AUDIO', 'UNSUPPORTED_PROJECT', 'CHANGED']) {
    mock.openImpl = async () => ({ ok: false, code });
    const err = await s.openProject();
    assert.equal(typeof err, 'string');
    assert.ok(err.length > 0, code + ' 应有提示');
    assert.equal(snapshot(), before, code + ' 失败后当前工程状态必须完全不变');
  }
  assert.equal(s.projectPath, 'C:/proj/A.fufumidi');
  assert.equal(s.tracks.length, 2);
  assert.equal(s.tracks[0].notes.length, 2);
});

/* ---------------------------------------------------------------- P08 in-flight edits */
test('P08 store：保存进行中继续加音符——保存完成新编辑仍在且 dirty 保持；再次保存写入新音符', async () => {
  const s = freshStore();
  s.projectPath = 'C:/proj/p08.fufumidi';
  s.projectRevision = 'rev-1';
  s.addNote(0, 60);
  let savedAt = s.histRev;
  let savedMeta = metaJson(s);

  let resolveFirst;
  mock.saveImpl = (payload) => new Promise((res) => { resolveFirst = res; mock.firstPayload = payload; });
  const saving = s.saveProject(false);
  // 等 mock.save 已被调用
  for (let i = 0; i < 20 && !resolveFirst; i++) await Promise.resolve();
  assert.ok(resolveFirst, 'saveProject 应调用 bridge.project.save');
  const capturedRev = s.histRev;
  const capturedMeta = metaJson(s);
  // 保存进行中继续编辑
  s.addNote(4, 64);
  assert.notEqual(s.histRev, capturedRev, '编辑后 histRev 已变 → 保存完成时按 ViewSing 逻辑仍 dirty');
  resolveFirst({ ok: true, filePath: 'C:/proj/p08.fufumidi', revision: 'rev-2', migratedAt: '' });
  assert.equal(await saving, '');
  assert.equal(mock.firstPayload.json.tracks[0].notes.length, 1, '第一次保存的 payload 是调用时快照（1 个音符）');
  assert.equal(s.tracks[0].notes.length, 2, '保存完成不得覆盖/丢失新编辑');
  assert.equal(s.tracks[0].notes.some(n => n.pitch === 64), true);
  savedAt = capturedRev; savedMeta = capturedMeta; // ViewSing 成功后保存的是“发起时”的基准
  assert.equal(s.histRev !== savedAt || metaJson(s) !== savedMeta, true, '保存期间有编辑 → dirty 仍显示');
  assert.equal(s.projectRevision, 'rev-2');

  // 再次保存：payload 应包含 2 个音符，成功后 dirty 清除
  const revBefore2 = s.histRev, metaBefore2 = metaJson(s);
  mock.saveImpl = async (payload) => { mock.secondPayload = payload; return { ok: true, filePath: 'C:/proj/p08.fufumidi', revision: 'rev-3', migratedAt: '' }; };
  assert.equal(await s.saveProject(false), '');
  assert.equal(mock.secondPayload.json.tracks[0].notes.length, 2);
  assert.ok(mock.secondPayload.json.tracks[0].notes.some(n => n.pitch === 64));
  assert.equal(mock.secondPayload.revision, 'rev-2');
  savedAt = revBefore2; savedMeta = metaBefore2;
  assert.equal(s.histRev !== savedAt || metaJson(s) !== savedMeta, false, '第二次保存成功后 dirty 清除');
});

/* ---------------------------------------------------------------- P09 relink */
test('P09 store：patchAudio 重新关联保留 skip/trim/fade/gain，清 missingAudio，序列化给新资产与源路径', async () => {
  const s = freshStore();
  mock.openImpl = async () => openResult({ audio: true, legacy: true, resolved: {}, filePath: 'C:/proj/legacy-missing.fufumidi', revision: '' });
  assert.equal(await s.openProject(), '');
  assert.equal(s.missingAudio.length, 1, '旧包缺伴奏 → missingAudio 1 条');
  const track = s.tracks.find(x => x.kind === 'audio');
  const before = { ...track.audio };
  s.patchAudio(track.id, { path: 'C:/new/relinked.wav', asset: '', fileName: 'relinked.wav', durationMs: 999 });
  s.missingAudio = s.missingAudio.filter(m => m.trackId !== track.id);
  assert.equal(s.missingAudio.length, 0);
  const after = s.tracks.find(x => x.id === track.id).audio;
  for (const k of ['skip', 'trim', 'fadeIn', 'fadeOut', 'gainDb']) assert.equal(after[k], before[k], k + ' 保留');
  assert.equal(after.path, 'C:/new/relinked.wav');
  assert.equal(after.asset, '');
  assert.equal(after.fileName, 'relinked.wav');
  mock.saveImpl = async () => ({ ok: true, filePath: 'C:/new/relinked.fufumidi', revision: 'rev-r', migratedAt: '' });
  assert.equal(await s.saveProject(true), '');
  const call = mock.saveCalls.at(-1);
  const at = call.json.tracks.find(x => x.kind === 'audio').audio;
  assert.ok(at.asset && at.asset.length > 0, '序列化为新伴奏分配 asset id');
  const asset = call.assets.find(a => a.id === at.asset);
  assert.equal(asset.srcPath, 'C:/new/relinked.wav');
  assert.equal(asset.fileName, 'relinked.wav');
  for (const k of ['skip', 'trim', 'fadeIn', 'fadeOut', 'gainDb', 'durationMs']) assert.equal(at[k], after[k]);
});

/* ---------------------------------------------------------------- L59 import undo */
test('L59：交接音频轨/ MIDI 新轨各只占一步撤销；undo 单次回退整条新轨', () => {
  const s = freshStore();
  const base = s.tracks.length;
  // 音频交接：ViewSing → store.addAudioTrack
  const rev0 = s.histRev;
  const audioId = s.addAudioTrack('C:/results/cover.wav', 'cover.wav', 180000);
  assert.equal(s.tracks.length, base + 1);
  assert.equal(s.histRev, rev0 + 1, '加音频轨只 push 一次 undo');
  assert.equal(s.tracks.find(x => x.id === audioId).audio.path, 'C:/results/cover.wav');
  s.undo();
  assert.equal(s.tracks.some(x => x.id === audioId), false, '一次 undo 移除整个音频交接轨');
  assert.equal(s.tracks.length, base);
  s.redo();
  assert.equal(s.tracks.some(x => x.id === audioId), true, 'redo 恢复');
  s.undo();

  // MIDI 交接：addTrack → applyMidiTrack(pushHistory=false) → patchTrack（不 push undo）
  const rev1 = s.histRev;
  const newId = s.addTrack('diffsinger');
  const n = s.applyMidiTrack(newId, { notes: [
    { start: 0, end: 480, midi: 60 }, { start: 480, end: 960, midi: 64 },
  ] }, 480, 120, true, false);
  s.patchTrack(newId, { name: '转录结果' });
  assert.equal(n, 2);
  assert.equal(s.histRev, rev1 + 1, 'MIDI 新轨导入整个流程只 push 一次 undo');
  const created = s.tracks.find(x => x.id === newId);
  assert.equal(created.name, '转录结果');
  assert.equal(created.notes.length, 2);
  assert.equal(s.tracks.length, base + 1);
  s.undo();
  assert.equal(s.tracks.some(x => x.id === newId), false, '一次 undo 移除整条新 MIDI 轨（不留空轨）');
  assert.equal(s.tracks.length, base);
  s.redo();
  assert.equal(s.tracks.find(x => x.id === newId).notes.length, 2, 'redo 恢复 MIDI 轨与音符');
});

/* ---------------------------------------------------------------- L60 60k notes (in-process) */
test('L60 60k 音符：单轨载入/新增/撤销/重做（代表性进程内时延记录）', () => {
  const s = freshStore();
  const id = s.addTrack('diffsinger');
  const notes = new Array(60000);
  for (let i = 0; i < 60000; i++) notes[i] = { start: i * 10, end: i * 10 + 5, midi: 48 + (i % 36) };
  const t0 = performance.now();
  const count = s.applyMidiTrack(id, { notes }, 480, 120, true, false);
  const loadMs = performance.now() - t0;
  assert.equal(count, 60000);
  assert.equal(s.tracks.find(x => x.id === id).notes.length, 60000);
  const t1 = performance.now();
  const addedId = s.addNote(999999, 72); // pushUndo 会快照全轨 60k 音符
  const addMs = performance.now() - t1;
  assert.ok(addedId);
  assert.equal(s.tracks.find(x => x.id === id).notes.length, 60001);
  const t2 = performance.now();
  s.undo();
  const undoSaved = performance.now() - t2;
  assert.equal(s.tracks.find(x => x.id === id).notes.length, 60000);
  s.redo();
  assert.equal(s.tracks.find(x => x.id === id).notes.length, 60001);
  console.log('[L60] 60k notes: load=' + loadMs.toFixed(1) + 'ms add+snapshot=' + addMs.toFixed(1) + 'ms undo=' + undoSaved.toFixed(1) + 'ms');
  assert.ok(loadMs < 5000 && addMs < 5000 && undoSaved < 5000, '代表性阈值 5s（非性能门禁）');
});
