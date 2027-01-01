import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detachTrack, registerTrack, sourceIndex } from '../src/core/midi-index.js';
import { computed, reactive, markRaw, toRaw } from 'vue';
import { invalidateDocument } from '../src/core/mcp-revision.js';
import { rollSource } from '../src/core/roll-source.js';

function track(count) {
  const notes = Array.from({length:count}, (_,i) =>
    ({start:10*i,end:10*i+30,midi:50+i%7,vel:62,ch:0}));
  return reactive({tracks:[{notes}],tpb:480,totalTicks:10*count+30,baseSec:t=>t/1000});
}
const bounds = roll => roll.select([0]).bounds.map(n => n.midi);

test('the dashboard and the full roll share a large index until an edit or take switch', () => {
  const song = track(16000);
  const live = computed(() => rollSource(song).roll);
  const a = live.value;
  assert.equal(rollSource(song).roll, a);
  assert.deepEqual(bounds(a), [50,56]);
  song.tracks[0].notes[0].midi = 80;
  invalidateDocument(song);
  const b = live.value;
  assert.notEqual(a, b);
  assert.deepEqual(bounds(b), [50,80]);
  song.tracks[0].notes = track(16000).tracks[0].notes;
  assert.notEqual(b, live.value);
  assert.deepEqual(bounds(live.value), [50,56]);
});

test('small scores remain reactive without an explicit edit signal', () => {
  const song = track(4);
  const source = computed(() => rollSource(song));
  const live = computed(() => source.value.roll);
  assert.deepEqual(bounds(live.value),[50,53]);
  song.tracks[0].notes[0].midi = 84;
  assert.deepEqual(bounds(live.value),[51,84]);
  assert.equal(rollSource(null).roll.duration,0);
});

test('large roll ignores a stale worker, keeps explicit markers and reuses the fresh result',async()=>{
  const s=track(16000);
  s.playbackTailStart=s.totalTicks-480;
  const r=rollSource(s);
  const aborted=new AbortController();
  let stopped=false;
  const pending=r.loadChords(aborted.signal,()=>({
    postMessage(){aborted.abort();},
    terminate(){stopped=true;},
  }));
  assert.equal(await pending,null);
  assert.equal(stopped,true);
  const signal=new AbortController().signal;
  let sent;
  const result=await r.loadChords(signal,()=>({
    postMessage(data){sent=data;this.onmessage({data:[{name:'G'}]});},
    terminate(){},
  }));
  assert.equal(sent.harmony,true);
  assert.equal(sent.playbackTailStart,s.playbackTailStart);
  assert.equal(result[0].name,'G');
  assert.equal(r.chords,result);
  s.tracks[0].events=[{type:'marker',tick:0,text:'FuFuChord[480,L] C'}];
  const edited=rollSource(s);
  let spawned=false;
  const saved=await edited.loadChords(signal,()=>{spawned=true;});
  assert.equal(spawned,false);
  assert.equal(saved[0].name,'C');
});

test('editor handoff reuses roll until an edit or independent replacement',()=>{
  const s=track(16000);
  const tr=s.tracks[0], original=markRaw(toRaw(tr.notes));
  registerTrack(original,{tree:{}});
  const live=computed(()=>rollSource(s).roll);
  const first=live.value;
  tr.notes=detachTrack(original);
  assert.notEqual(toRaw(tr.notes),original);
  assert.equal(sourceIndex(original),undefined);
  assert.equal(sourceIndex(toRaw(tr.notes)),undefined);
  assert.equal(live.value,first);
  tr.notes[0].midi=81;
  invalidateDocument(s);
  const changed=live.value;
  assert.notEqual(changed,first);
  assert.deepEqual(bounds(changed),[50,81]);
  tr.notes=track(16000).tracks[0].notes;
  assert.notEqual(live.value,changed);
  assert.deepEqual(bounds(live.value),[50,56]);
});
