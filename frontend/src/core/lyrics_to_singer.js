import { toRaw } from 'vue';
import { t } from './i18n.js';
import { singingMark, splitSingingMarks } from './openutau_lyrics.js';
import { splitNotesToFit } from './sing_align.js';
import { phraseClock } from './tempo_clock.js';

// This hand-off is local to the current tab and never part of a saved project.
const pending = new WeakSet();
export function takeLyricFocus(track) {
  return !!track && pending.delete(toRaw(track)) ? track.notes[0] : null;
}

// Keep control syllables intact. Latin words and pinyin are already units.
function syllables(text) {
  return splitSingingMarks(text).flatMap(s => singingMark(s) ? [s.trim()]
    : (s.match(/[\p{Script=Han}\p{Script=Hangul}]|[\p{Script=Hiragana}\p{Script=Katakana}][ゃゅょぁぃぅぇぉャュョァィゥェォ]?|[\p{Script=Latin}\p{M}\d]+/gu) || []));
}

function melodyNotes(track) {
  const top = new Map();
  for (const n of track.notes || []) {
    if (n.muted || n.vel === 0 || n.ch === 9 || !Number.isInteger(n.midi) || n.midi < 0 || n.midi > 127 ||
        !Number.isFinite(n.start) || !Number.isFinite(n.end) || n.start < 0 || n.end <= n.start) continue;
    const old = top.get(n.start);
    if (!old || n.midi > old.midi || (n.midi === old.midi && n.end > old.end))
      top.set(n.start, { start:n.start, end:n.end, midi:n.midi });
  }
  const notes = Array.from(top.values()).sort((a,b) => a.start-b.start);
  for (let i=1; i<notes.length; i++) notes[i-1].end = Math.min(notes[i-1].end, notes[i].start);
  return notes;
}

// A lyric with fewer beats than syllables can split sustained notes only in
// its own time window. Never discard a trailing word or steal the next line.
function fitLine(notes, words, tpb) {
  if (words.length <= notes.length) return notes;
  const beats = notes.map((n,index) => ({index, startBeat:n.start/tpb, durBeat:(n.end-n.start)/tpb, pitch:n.midi}));
  if (words.length > beats.reduce((sum,n) => sum + Math.max(1, Math.floor(n.durBeat/.08)),0)) return null;
  const {pieces, dropped} = splitNotesToFit(beats,words,Infinity);
  if (dropped) return null;
  // Use the exact original endpoints. The batch editor rounds beat positions.
  return pieces.map((p,i) => {
    const original = notes[p.index];
    const start = pieces[i-1]?.index === p.index ? p.startBeat*tpb : original.start;
    const end = pieces[i+1]?.index === p.index ? pieces[i+1].startBeat*tpb : original.end;
    return {start, end, midi:original.midi};
  });
}

function lineBounds(notes, rows, seconds) {
  // Match both ends, including the start of the next *unselected* line.
  // Otherwise LRC rounding can steal the next onset as a millisecond-long '+'.
  function snap(tick) {
    if (!Number.isFinite(tick)) return tick;
    let lo = 0, hi = notes.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (notes[mid].start<tick) lo=mid+1;
      else hi=mid;
    }
    const next = notes[lo]?.start, prev = notes[lo-1]?.start;
    const nearest = next == null || tick-prev < next-tick ? prev : next;
    return nearest != null && Math.round(seconds(nearest)*1000) === Math.round(seconds(tick)*1000) ? nearest : tick;
  }
  for (const row of rows) {
    row.tick = snap(row.tick);
    row.end = snap(row.end);
  }
}

/** Append a single editable voice with one undo entry. All checks precede addTrack. */
export function sendLyricsToSinger(singer, {song, selectedRows, melodyIndex, range} = {}) {
  const fail = error => ({ok:false, error});
  if (singer.busy) return fail(t('请等待当前歌声任务完成'));
  if (song?.studioId && toRaw(singer.studio?.song) !== toRaw(song)) return fail(t('工程已切换，请重新选择歌词'));
  const track = song?.tracks?.[melodyIndex];
  if (!track || track.isDrum || track.ch === 9) return fail(t('请选择非鼓组旋律轨'));
  const tpb = song.tpb || 480;
  const tempo = song.tempoMap?.length ? song.tempoMap : [{tick:0, us:60e6/(song.initialBpm || 120)}];
  const bpm = 60e6/tempo[0].us;
  const fallback = !song.baseSec && phraseClock(bpm, tempo.map(p => ({beat:p.tick/tpb,bpm:60e6/p.us})));
  const seconds = song.baseSec ? tick => song.baseSec(tick) : tick => fallback(tick/tpb);
  const begin = range?.startTick ?? 0, end = range?.endTick ?? Infinity;
  const rows = (selectedRows || []).filter(r => r && Number.isFinite(r.tick) && r.tick >= begin && r.tick < end)
    .map(r => ({ tick:r.tick, end:r.endTick, words:syllables(r.text) }))
    .filter(r => r.words.length).sort((a,b) => a.tick-b.tick);
  if (!rows.length) return fail(t('请选择带时间的歌词'));
  const melody = melodyNotes(track);
  lineBounds(melody,rows,seconds);
  const result = [];
  let pos = 0, extensions = 0, splitCount = 0;
  const connects = (a,b) => a && b && b.start >= a.end - 1e-6 &&
    b.start - a.end <= tpb*.15 && seconds(b.start)-seconds(a.end) <= .065;
  for (let i=0; i<rows.length; i++) {
    const {tick,words} = rows[i];
    if (tick === rows[i+1]?.tick) return fail(t('同一时间只选一行歌词') + ' · ' + tick);
    const stop = Math.min(rows[i].end ?? Infinity, rows[i+1]?.tick ?? Infinity, end);
    while (pos<melody.length && melody[pos].end<=tick) pos++;
    const window = [];
    for (let j=pos; j<melody.length && melody[j].start<stop; j++) {
      const n = melody[j];
      // A line change on a held pitch splits it. Normal overlaps were
      // already clipped in melodyNotes, before any lyric decisions.
      const start = Math.max(tick,n.start), until = Math.min(stop,n.end);
      if (until>start) window.push({start, end:until, midi:n.midi});
    }
    if (!window.length) return fail(t('歌词时间内没有旋律音符') + ' · ' + tick);
    const pieces = fitLine(window,words,tpb);
    if (!pieces) return fail(t('音符太短，请缩短歌词或扩大选区') + ' · ' + tick);
    splitCount += pieces.length-window.length;
    let k=0;
    for (let j=0; j<words.length; j++) {
      const lyric = words[j], note = pieces[k++];
      if (lyric.startsWith('+')) {
        const prev = result.at(-1);
        if (!connects(prev,note) || /^(AP|SP)$/.test(prev.lyric))
          return fail(t('延音前需要相连的歌词音符') + ' · ' + tick);
        prev.end = note.start;
        extensions++;
      }
      result.push({...note,lyric});
      if (lyric === 'AP' || lyric === 'SP') continue;
      // Spread extra pitches among syllables, but never sing through a rest.
      const limit = Math.floor((j+1)*pieces.length/words.length);
      while (k<limit && connects(result.at(-1),pieces[k])) {
        result.at(-1).end = pieces[k].start;
        result.push({...pieces[k++],lyric:'+'});
        extensions++;
      }
    }
  }

  const trackId = singer.addTrack('diffsinger');
  const imported = {notes:result, sourceSeconds:seconds, tempo, meter:song.sigMap, smpte:song.smpte};
  // Even if it has no voice yet, an attached studio owns its MIDI clock.
  const noteCount = singer.applyMidiTrack(trackId, imported, tpb, singer.studio ? undefined : bpm, true, false);
  const voice = singer.activeTrack;
  voice.name = [track.name, t('歌声')].filter(Boolean).join(' · ');
  if (result.some(n => /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(n.lyric))) voice.language = 'ja';
  for (let i=0; i<noteCount; i++) voice.notes[i].lyric = result[i].lyric;
  singer.select(voice.notes[0].id);
  pending.add(toRaw(voice));
  return {ok:true,trackId,noteCount,extensions,splitCount};
}
