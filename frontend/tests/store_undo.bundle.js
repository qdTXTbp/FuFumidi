// singer store 撤销/重做集成冒烟 —— node 下 setActivePinia 直接实例化。
//
// ★ 这层是 store 集成（快照 = tracks 的 notes/curves/pitchCurve），上面
//   song_history.test.js 只测了栈语义；这里验「真的接到编辑器模型上」：
//   泳道写曲线 → undo → pitchCurve 镜像回滚；moveNotes → undo 恢复。
//
// api.ts 顶层读 `window.fuBridge`，node 下先放一个空 window 兜底。
globalThis.window = globalThis.window || {};

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';

const { useSingerStore } = await import('../src/stores/singer.ts');

function freshStore() {
  setActivePinia(createPinia());
  const s = useSingerStore();
  s.activeTrackId = s.tracks[0].id;   // fresh store 的 activeTrackId 默认为空
  return s;
}

test('undo/redo：泳道曲线写入可回滚（PIT 镜像同步恢复）', () => {
  const s = freshStore();
  const tr = s.tracks[0];
  s.pushUndo();
  s.setCurve(tr.id, 'PIT', [{ beat: 0, value: 100 }, { beat: 2, value: -50 }]);
  const t0 = s.tracks.find(x => x.id === tr.id);
  assert.equal(t0.curves.some(c => c.abbr === 'PIT'), true, '写入成功');
  assert.equal(t0.pitchCurve.length, 2, 'pitchCurve 镜像同步');
  s.undo();
  assert.equal(s.tracks.find(x => x.id === tr.id).curves.some(c => c.abbr === 'PIT'), false, 'undo 回滚曲线');
  assert.equal(s.tracks.find(x => x.id === tr.id).pitchCurve.length, 0, '镜像一起回滚');
  s.redo();
  assert.equal(s.tracks.find(x => x.id === tr.id).pitchCurve.length, 2, 'redo 恢复');
});

test('moveNotes / selectAll / undo 恢复音符', () => {
  const s = freshStore();
  const tr = s.tracks[0];
  const id = s.addNote(4, 60);
  s.pushUndo();
  s.moveNotes([id], 1, 2);
  const moved = s.tracks.find(x => x.id === tr.id).notes.find(n => n.id === id);
  assert.equal(moved.startBeat, 5);
  assert.equal(moved.pitch, 62);
  s.undo();
  const back = s.tracks.find(x => x.id === tr.id).notes.find(n => n.id === id);
  assert.equal(back.startBeat, 4, 'undo 恢复位置');
  assert.equal(back.pitch, 60, 'undo 恢复音高');

  s.selectAll();
  assert.deepEqual(s.selectedIds, [id], 'selectAll 选中当前轨全部音符');
});

test('clearHistory：换工程语义（undo 不跨工程）', () => {
  const s = freshStore();
  s.pushUndo();
  s.addNote(1, 60);
  s.clearHistory();
  assert.equal(s.canUndo, false);
});

test('undo/redo：轨道结构、FX 与调参随快照恢复', () => {
  const s = freshStore();
  const before = s.tracks.length;
  const id = s.addTrack('diffsinger');
  assert.equal(s.tracks.length, before + 1, '新增轨生效');
  s.undo();
  assert.equal(s.tracks.length, before, 'undo 删除刚添加的轨');
  assert.equal(s.tracks.some(t => t.id === id), false);
  s.redo();
  assert.equal(s.tracks.length, before + 1, 'redo 恢复轨道结构');
  assert.equal(s.tracks.some(t => t.id === id), true);

  const s2 = freshStore();
  const tr = s2.tracks[0];
  s2.addFx(tr.id, 'gain');
  assert.equal((s2.tracks.find(t => t.id === tr.id).fx || []).length, 1);
  s2.undo();
  assert.equal((s2.tracks.find(t => t.id === tr.id).fx || []).length, 0, 'undo 恢复效果链');
  s2.redo();
  assert.equal((s2.tracks.find(t => t.id === tr.id).fx || []).length, 1, 'redo 恢复效果链');
  s2.pushUndo();
  s2.patchTrack(tr.id, { depth: 0.37 });
  s2.undo();
  assert.notEqual(s2.tracks.find(t => t.id === tr.id).depth, 0.37, 'undo 恢复轨道调参');
  const audioId = s2.addAudioTrack('x.wav', 'x.wav', 1234);
  s2.undo();
  assert.equal(s2.tracks.some(t => t.id === audioId), false, 'undo 删除新增音频轨');
});

test('patchTrack：拒绝旧引擎和旧声库，不改动当前 DiffSinger 轨', () => {
  const s = freshStore();
  const tr = s.tracks[0];
  s.patchTrack(tr.id, { singer: 'ds-bank', singerName: '歌手', language: 'ja' });
  s.addNote(0, 62);
  const snapshot = JSON.stringify(tr);
  for (const patch of [
    { engine: 'utau', singer: 'voice-old' }, { engine: 'formant' }, { engine: '' },
    { engine: null }, { singer: 'fuform:voice', language: 'zh' }, { singer: ' FuForm:old' },
  ]) {
    s.patchTrack(tr.id, patch);
    assert.equal(JSON.stringify(s.tracks[0]), snapshot);
  }
  s.patchTrack(tr.id, {engine: 'diffsinger', singer: 'ds-next'});
  assert.equal(s.tracks[0].singer, 'ds-next');
});

test('loadTrack：旧声部保留音符歌词，不带入旧歌手、模型和调教曲线', () => {
  const s = freshStore();
  const tr = s.tracks[0];
  s.addNote(0, 62);
  tr.notes[0].lyric = '啊';
  s.loadTrack({ ...tr, engine: 'utau', singer: 'voice-old', singerName: '旧声库',
    pitchCurve: [{beat:0, cents:30}] });
  const track = s.tracks.find(t => t.id === s.activeTrackId);
  assert.equal(track.engine, 'diffsinger');
  assert.equal(track.singer, '');
  assert.ok(!track.singerName);
  assert.equal(track.notes.length, 1);
  assert.equal(track.notes[0].lyric, '啊');
  assert.equal(track.notes[0].pitch, 62);
  assert.deepEqual(track.pitchCurve, []);
});

test('staleRenderIds：更换歌手的渲染标记为过期', () => {
  const s = freshStore();
  const tr = s.tracks[0];
  s._acceptResult({ ok: true, bytes: new Uint8Array([1, 2, 3, 4]) }, 'test', tr.id);
  assert.equal(s.staleRenderIds.includes(tr.id), false);
  s.patchTrack(tr.id, { singer: 'other-voice' });
  assert.equal(s.staleRenderIds.includes(tr.id), true, '改歌手必须提示旧渲染已过期');
});

test('staleRenderIds：replaceNotes 批量替换后标为过期', () => {
  const s = freshStore();
  const tr = s.tracks[0];
  s.addNote(0, 60);
  s._acceptResult({ ok: true, bytes: new Uint8Array([5, 6, 7, 8]) }, 'test', tr.id);
  assert.equal(s.staleRenderIds.includes(tr.id), false);
  s.replaceNotes(tr.id, []);
  assert.equal(s.staleRenderIds.includes(tr.id), true, '批量替换音符后旧渲染必须过期');
});
