import { shallowReactive, toRaw } from 'vue';
import { lyricOnsets, lyricUnits, planLyrics } from './lyric_timing.js';

// Ephemeral selection belongs to this open song, never to a path or tab index.
const ranges = shallowReactive(new WeakMap());

export function setWorkbenchRange(song, range) {
  if (!song) return;
  if (!range) { ranges.delete(song); return; }
  const from = Math.max(0, Math.floor(range.from));
  const to = Math.min(song.totalTicks, Math.ceil(range.to));
  if (Number.isFinite(from) && Number.isFinite(to) && to > from)
    ranges.set(song, { ...range, from, to });
}

export function publishEditorSelection(song, trackIndex, notes) {
  if (!song) return;
  if (!notes?.length) { ranges.delete(song); return; }
  const track = song.tracks[trackIndex];
  if (!track) return;
  const chosen = new Set(notes.map(n => toRaw(n)));
  const selected = track.notes.filter(n => chosen.has(toRaw(n)));
  if (!selected.length) return;
  let from = Infinity, to = 0;
  for (const note of selected) {
    from = Math.min(from, note.start);
    to = Math.max(to, note.end);
  }
  setWorkbenchRange(song, { from, to, track, notes: selected });
}

export function workbenchRange(song, practice) {
  if (!song) return null;
  const range = ranges.get(song);
  if (range && (!range.track || song.tracks.includes(range.track)) && range.from < song.totalTicks)
    return range.to <= song.totalTicks ? range : { ...range, to: song.totalTicks };
  return practice && practice.end > practice.start ? { from: practice.start, to: practice.end } : null;
}

export function rangeNotes(track, range) {
  const exact = range?.notes && toRaw(range.track) === toRaw(track)
    ? new Set(range.notes.map(n => toRaw(n))) : null;
  return (track?.notes || []).filter(n => !n.muted && n.vel !== 0 &&
    (!range || (exact ? exact.has(toRaw(n)) : n.start < range.to && n.end > range.from)));
}

export function markLyricsChanged(song) {
  if (song?.studioId) song.studioRev++;
}

export function addSelectedLyrics(track, notes, text, repeat = false) {
  const ticks = lyricOnsets({ notes });
  if (!track || !ticks.length || !text.trim()) return { error: '请先选择音符并输入歌词' };
  const units = repeat ? ticks.map(() => text.trim()) : lyricUnits(text.trim());
  if (units.length > ticks.length) return { error: '旋律起音不足，未导入文本' };
  const targets = new Set(ticks.slice(0, units.length));
  if (track.events?.some(e => e.type === 'lyric' && targets.has(e.tick)))
    return { error: '选中起音已有歌词，请先修改或删除原词。' };
  const added = units.map((word, i) => ({ type: 'lyric', tick: ticks[i], text: word, enc: 'utf8' }));
  track.events = [...(track.events || []), ...added].sort((a,b) => a.tick - b.tick);
  const before = JSON.stringify(added);
  return { count: added.length, undo() {
    const refs = new Set(added);
    const current = track.events.filter(e => refs.has(toRaw(e)));
    if (JSON.stringify(current) !== before) return false;
    track.events = track.events.filter(e => !refs.has(toRaw(e)));
    return true;
  } };
}

export function copyVocalSelection(singer, song, melody, lyricTrack, range) {
  if (!song || !melody || melody.isDrum || singer.busy ||
      (singer.studio && singer.studio.song !== song)) return false;
  // Use a monophonic copy, never modify the source notes or reset the clock.
  const notes = [];
  for (const n of rangeNotes(melody, range).sort((a,b) => a.start - b.start || b.midi - a.midi)) {
    const prev = notes[notes.length - 1];
    if (prev?.start === n.start || !(n.end > n.start)) continue;
    if (prev && prev.end > n.start) prev.end = n.start;
    notes.push({ ...n });
  }
  if (!notes.length) return false;
  const aligned = planLyrics(song, lyricTrack, lyricOnsets(melody), 'align');
  const words = new Map();
  for (const e of lyricTrack?.events || []) {
    if (e.type !== 'lyric') continue;
    for (const part of aligned.changes.get(e) || [e]) words.set(part.tick, part.text);
  }
  const id = singer.addTrack('diffsinger');
  const voice = singer.tracks.find(tr => tr.id === id);
  if (!voice) return false;
  if (melody.name) voice.name = melody.name;
  singer.applyMidiTrack(id, { notes, sourceSeconds: song.baseSec }, song.tpb, undefined, true, false);
  for (const [index, item] of voice.notes.entries()) item.lyric = words.get(notes[index].start) || '';
  singer.selectTrack(id);
  return true;
}
