import test from 'node:test';
import assert from 'node:assert/strict';
import { phraseClock, previewNotes, patchedTrack } from '../src/core/phrase_assist.js';
import { derivePhonemes } from '../src/core/phoneme.js';
import { splitTiming, joinTiming, rememberTiming, renderedTiming, renderedTimeline, phoneRange } from '../src/core/phoneme_timing.js';

const clock = phraseClock(120, [{beat: 2, bpm: 60}]);
const note = {id:'n', lyric:'sha', startBeat:1, durBeat:2};

test('tempo changes and very short phones use their own time intervals', () => {
  assert.deepEqual(phoneRange(note, null, clock), {at:.5, len:1.5});
  assert.deepEqual(phoneRange(note, {t0:.5,t1:1.5}, clock), {at:.75, len:.75});
  assert.ok(Math.abs(phoneRange(note, {from:.49,to:.5}, clock).len - .01) < 1e-9);
  assert.equal(phoneRange(note, null, clock, .25).len, 0);
});

test('alignment is private to one take, with early onsets, sparse ids and per-note fallback', () => {
  const wav = Uint8Array.of(1);
  const notes = [note, {...note, id:'other',startBeat:4}];
  rememberTiming(wav, notes, [[0,4,'a',500,2000],[0,1,'sh',450,500],
    [1,0,'',0,50],[1,0,'x',50,40],[1,0,'x',0,Infinity],[-1,0,'a',0,4],null], clock);
  const [row, estimate] = derivePhonemes(notes, renderedTiming(wav));
  assert.deepEqual(row.items.map(i=>i.engineIndex),[1,4]);
  assert.ok(row.items[0].t0 < 0);
  assert.equal(row.items[1].t1,2);
  assert.equal(estimate.items[0].engineIndex,undefined);
  assert.equal(renderedTiming(wav.slice()),undefined);
});

test('non-adjacent misses and a reused phrase follow new note indexes', () => {
  const [a,c] = splitTiming([[0,0,'a',0,90],[2,1,'c',4000,4100]], [[1,3],[0]]);
  const cached = {timing:[[0,0,'b',2000,2010]]};
  const next = joinTiming([{timing:a},cached,{timing:c}], [{idx:[1,3]},{idx:[2]},{idx:[0]}]);
  assert.deepEqual(next.map(([i,,s])=>[i,s]),[[1,'a'],[2,'b'],[0,'c']]);
  assert.deepEqual(splitTiming(undefined,[[0]]),[[]]);
});

test('voice and reference A/B stop at the same rest, retain overlaps and exclude later changes', () => {
  const notes = [4,1,1.5,3.2,13].map((startBeat,i)=>({...note,startBeat,id:i,durBeat:i===1?2:.25}));
  const track = {notes};
  const selected = previewNotes(notes,1,clock);
  assert.deepEqual(selected.map(n=>n.id),[1,2,3]);
  const changed = patchedTrack(track,[{track,note:notes[1],patch:{durBeat:.25}}],selected);
  assert.deepEqual(changed.notes.map(n=>n.id),[1,2,3]);
  assert.equal(notes[1].durBeat,2);
});

test('A/B audition uses the original note, tempo clock and phoneme boundaries of each take', () => {
  const prev = Uint8Array.of(1), latest = Uint8Array.of(2);
  const n = {...note};
  rememberTiming(prev, [n], [[0,1,'sh',460,510]], clock);
  n.startBeat = 4; n.durBeat = 1; n.lyric = 'ba';
  rememberTiming(latest, [n], [[0,1,'b',1930,2020]], phraseClock(120));
  const a = renderedTimeline(prev), b = renderedTimeline(latest);
  assert.equal(a.notes.get('n').lyric, 'sha');
  assert.deepEqual(phoneRange(a.notes.get('n'), null, a.clock), {at:.5,len:1.5});
  assert.deepEqual(phoneRange(b.notes.get('n'), null, b.clock), {at:2,len:.5});
  assert.equal(phoneRange(a.notes.get('n'), renderedTiming(prev).get('n')[0], a.clock).at, .46);
  assert.equal(phoneRange(b.notes.get('n'), renderedTiming(latest).get('n')[0], b.clock).at, 1.93);
  assert.equal(renderedTimeline(prev.slice()), undefined);
});
