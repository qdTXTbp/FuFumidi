import { toRaw } from 'vue';
import { documentRevision } from './mcp-revision.js';
import { readEditorSelection } from './dot-editor.js';

// Project data never leaves the renderer in bulk. Read the current store and
// the active editor afresh, then send only bounded primitive fields.
export function readMcpSnapshot(name, args, { app, tasks }, readSelection = readEditorSelection) {
  const offset = args.offset ?? 0;
  const limit = args.limit ?? 64;
  const page = list => list.slice(offset, offset + limit);
  if (name === 'task_progress') {
    const list = tasks.tasks;
    return { total: list.length, tasks: page(list).map(item => ({
      kind: item.kind, status: item.status === 'running' && item.paused ? 'paused' : item.status, progress: item.progress,
    })) };
  }
  const song = !app.isAudio && app.currentSong?.song;
  const tracks = toRaw(song?.tracks) || [];
  const loaded = !!song && Array.isArray(song.tracks);
  const revision = loaded ? documentRevision(song) : null;
  if (name === 'project_summary') {
    const us = song?.tempoMap?.[0]?.us;
    const sig = song?.sigMap?.[0];
    return {
      loaded, revision, trackCount: tracks.length,
      noteCount: tracks.reduce((sum, track) => sum + (track.notes?.length || 0), 0),
      ticksPerQuarter: song?.smpte ? null : song?.tpb ?? null,
      totalTicks: song?.totalTicks ?? 0, durationSeconds: song?.totalSec ?? 0,
      initialBpm: us > 0 ? Math.round(6000000000 / us) / 100 : null,
      timeSignature: { numerator: sig?.num ?? null, denominator: sig?.den ?? null },
      tempoChanges: Math.max(0, (song?.tempoMap?.length || 0) - 1),
      playing: loaded && (app.playing || app.studioPlaying), playheadSeconds: loaded ? app.curSec : 0,
    };
  }
  if (name === 'list_tracks') {
    return { loaded, revision, total: tracks.length, tracks: page(tracks).map((track, i) => ({
      trackIndex: offset + i, program: track.program, channel: track.ch,
      isDrum: !!track.isDrum, noteCount: track.notes?.length || 0,
    })) };
  }
  if (name !== 'selection_notes') return null;
  // A prior range may have survived a song or tab change. Never turn that
  // range, a loop, or a missing selection into permission to read all notes.
  const active = loaded ? readSelection(song) : null;
  const selected = active?.notes || [];
  const rows = page(selected).map(toRaw);
  const wanted = new Set(rows);
  const located = new Map();
  for (let trackIndex = 0; trackIndex < tracks.length && wanted.size; trackIndex++) {
    const notes = toRaw(tracks[trackIndex].notes) || [];
    for (let noteIndex = 0; noteIndex < notes.length && wanted.size; noteIndex++) {
      const note = toRaw(notes[noteIndex]);
      if (!wanted.delete(note)) continue;
      located.set(note, { trackIndex, noteIndex, startTick: note.start, endTick: note.end,
        pitch: note.midi, velocity: note.vel });
    }
  }
  return { loaded, revision, editorActive: !!active, total: selected.length,
    notes: rows.map(row => located.get(row)).filter(Boolean) };
}
