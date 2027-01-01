import { test } from 'node:test';
import assert from 'node:assert/strict';
import { midiDraft } from '../src/core/editor-draft.js';
import { encodeMidi } from '../src/core/midi.js';

const track = (len = 17000) => ({
  name: '试验', program: 0, ch: 1,
  notes: Array.from({length: len}, (_,i) => ({start:i*20,end:i*20+12,midi:60,vel:90})),
  ccs: [{tick:40, cc:1, cv:12}], pcs: [{tick:24,program:12}],
  events: [{tick:1, type:'lyric', text:'a'}],
});
const opts = () => ({ division:480, tempoMap:[{tick:0,us:500000}], sigMap:[{tick:0,num:4,den:4}] });

test('small and large draft materialize byte-exact MIDI and do not alter inputs', () => {
  for (const size of [0,1,16383,16384,40000]) {
    const tracks = [track(size),track(0)], options = opts();
    const draft = midiDraft(tracks,options);
    assert.deepEqual(draft.bytes(), encodeMidi(tracks,options));
    assert.equal(draft.hash,midiDraft(tracks,options).hash);
    assert.equal(tracks[0].notes.length,size);
  }
});

test('dirty checks include the last note, inherited channels, CCs, programs, names and lyrics', () => {
  const tr = track(), tracks = [tr], options = opts(), hash = () => midiDraft(tracks,options).hash;
  const before = hash();
  for (const [target,key,next] of [
    [tr.notes.at(-1),'vel',12], [tr.notes[0],'start',1], [tr.notes[301],'end',9899],
    [tr.notes[998],'midi',44], [tr.notes[2],'ch',0], [tr,'ch',4],
    [tr,'name','Edited'], [tr.ccs[0],'cv',100], [tr.pcs[0],'program',66],
    [tr.events[0],'text','b'], [options.sigMap[0],'num',3], [options,'division',384],
  ]) {
    const old=target[key]; target[key]=next;
    assert.notEqual(hash(),before,key);
    target[key]=old;
    assert.equal(hash(),before);
  }
  tracks.push(track(0));
  assert.notEqual(hash(),before);
  const prior=hash();
  tracks[1].notes.push(tr.notes.pop());
  assert.notEqual(hash(), prior);
});

test('draft does not hide changes outside 32-bit tick range or to preserved staff', () => {
  const tracks = [track()], options = {...opts(),preserveScoreStaff:true};
  const last = tracks[0].notes.at(-1);
  const before = midiDraft(tracks,options).hash;
  last.staff = 1;
  const staff = midiDraft(tracks,options).hash;
  assert.notEqual(before,staff);
  last.end += 2 ** 32;
  assert.notEqual(staff,midiDraft(tracks,options).hash);
});
