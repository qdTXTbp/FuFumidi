import test from 'node:test';
import assert from 'node:assert/strict';
import { reactive, toRaw } from 'vue';
import { readMcpSnapshot } from '../src/core/mcp-snapshot.js';
import { installMcpService } from '../src/core/mcp-service.js';

function context() {
  const song = {
    name: 'private song', studioRev: 11, totalTicks: 960, totalSec: 1, tpb: 480,
    tempoMap: [{ tick: 0, us: 500000 }], sigMap: [{ tick: 0, num: 4, den: 4 }],
    tracks: [
      { ch: 0, program: 0, isDrum: false, name: 'C:\\private', notes: [
        { start: 0, end: 240, midi: 60, vel: 81, lyrics: 'private lyrics' },
        { start: 480, end: 960, midi: 67, vel: 78 },
      ] },
      { ch: 9, program: 1, isDrum: true, notes: [{ start: 240, end: 420, midi: 50, vel: 90 }] },
    ],
  };
  const app = reactive({ currentSong: { song, path: 'C:\\private' }, playing: false, curSec: .25 });
  const tasks = { tasks: [{ title: 'private task', kind: 'cover', status: 'running',
    progress: .75, logs: ['private log'], result: { path: 'private output' } }] };
  return { app, tasks };
}

test('summary and paginated tracks use the live MIDI object without names, paths or lyrics', () => {
  const ctx = context();
  const read = (name, args = {}) => readMcpSnapshot(name, args, ctx);
  const summary = read('project_summary');
  assert.equal(summary.initialBpm, 120);
  assert.equal(summary.ticksPerQuarter, 480);
  assert.ok(Number.isSafeInteger(summary.revision));
  assert.equal(read('list_tracks').revision, summary.revision);
  ctx.app.currentSong.song.studioRev++;
  assert.notEqual(read('project_summary').revision, summary.revision);
  assert.equal(summary.noteCount, 3);
  assert.equal(summary.trackCount, 2);
  assert.deepEqual(read('list_tracks', { offset: 1, limit: 1 }).tracks, [
    { trackIndex: 1, channel: 9, program: 1, isDrum: true, noteCount: 1 },
  ]);
  assert.deepEqual(read('task_progress').tasks, [{ kind: 'cover', status: 'running', progress: .75 }]);
  ctx.tasks.tasks[0].paused = true;
  assert.equal(read('task_progress').tasks[0].status, 'paused');
  assert.doesNotMatch(JSON.stringify([summary, read('list_tracks'), read('task_progress')]), /private/);
  ctx.app.currentSong.song.tracks[0].notes.pop();
  assert.equal(read('project_summary').noteCount, 2);
  ctx.app.currentSong = null;
  assert.equal(read('project_summary').loaded, false);
  assert.deepEqual(read('list_tracks').tracks, []);
  assert.deepEqual(read('selection_notes').notes, []);
});

test('selection preserves cross-track order, resolves raw refs, ignores prior songs and never falls back to the track', () => {
  const ctx = context();
  const song = ctx.app.currentSong.song;
  const notes = [song.tracks[1].notes[0], toRaw(song.tracks[0].notes[1])];
  const read = (selection, args = {}) => readMcpSnapshot('selection_notes', args, ctx, () => selection);
  const selected = read({ notes });
  assert.equal(selected.editorActive, true);
  assert.deepEqual(selected.notes, [
    { trackIndex: 1, noteIndex: 0, pitch: 50, velocity: 90, startTick: 240, endTick: 420 },
    { trackIndex: 0, noteIndex: 1, pitch: 67, velocity: 78, startTick: 480, endTick: 960 },
  ]);
  assert.deepEqual(read({ notes }, { offset: 1, limit: 1 }).notes, selected.notes.slice(1));
  assert.deepEqual(read({ notes: [] }).notes, []);
  assert.equal(read(null).editorActive, false);
  assert.deepEqual(read(null).notes, []);
  ctx.app.currentSong = context().app.currentSong;
  assert.deepEqual(read({ notes }).notes, []);
  ctx.app.isAudio = true;
  assert.equal(read({ notes }).loaded, false);
});

test('renderer service unsubscribes and suppresses canceled results without exposing exceptions', async () => {
  let receive;
  const replies = [];
  let disposed = false;
  const dispose = installMcpService({
    onRequest(fn) { receive = fn; return () => { disposed = true; }; },
    respond(id, data) { replies.push([id, data]); },
  }, context);
  const request = { op: 'run', group: 'snapshot', name: 'project_summary', args: {}, id: 'a' };
  const first = receive(request);
  await receive({ op: 'cancel', id: 'a' });
  await first;
  assert.equal(replies.length, 0);
  await receive({ ...request, id: 'b' });
  assert.equal(replies[0][1].noteCount, 3);
  await receive({ ...request, id: 'c', group: 'unknown' });
  assert.deepEqual(replies[1], ['c', null]);
  const last = receive({ ...request, id: 'd' });
  dispose();
  await last;
  assert.equal(disposed, true);
  assert.equal(replies.length, 2);
});

test('a local permission dialog takes priority over direct editor requests', async () => {
  const ctx = context();
  let receive;
  const replies = [];
  const dispose = installMcpService({
    onRequest(fn) { receive = fn; return () => {}; },
    respond(id, data) { replies.push([id, data]); },
  }, () => ctx);
  const request = { op: 'run', group: 'editor', name: 'editor_edit', args: {}, id: 'a' };
  ctx.app.ui = { settingsOpen: true };
  await receive(request);
  ctx.app.ui.settingsOpen = false;
  ctx.app.dialog = { kind: 'confirm' };
  await receive({ ...request, id: 'b' });
  await receive({ ...request, id: 'c', group: 'snapshot', name: 'project_summary' });
  for (const [, data] of replies.slice(0, 2)) {
    assert.deepEqual(data, { ok: false, code: 'user_interaction_required' });
  }
  assert.equal(replies[2][1].noteCount, 3);
  dispose();
});
