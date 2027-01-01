import test from 'node:test';
import { strict as assert } from 'node:assert';
import { computed, reactive } from 'vue';
import { indexedVisualSong } from '../src/core/visual-source.js';
import { sourceIndex, indexedWindow } from '../src/core/midi-index.js';
import { invalidateDocument } from '../src/core/mcp-revision.js';
import { overviewWindow, paintPitchOverview } from '../src/core/editor-overview.js';

test('edited MIDI rebuilds a bounded display index for preview and movie without sorting editor arrays', () => {
  const notes = Array.from({length:18000},(_,i)=>({midi:60,vel:77,start:1000+i,end:1001+i}));
  notes[1] = {midi:65,start:60,end:90,vel:71};
  const song = reactive({totalTicks:20000, tracks:[{notes,ch:0,ccs:[{tick:23,cc:64,cv:127},{tick:160,cc:64,cv:0}]}]});
  const preview = computed(() => indexedVisualSong(song));
  const render = indexedVisualSong(song);
  const tr = preview.value.tracks[0];
  assert.equal(tr,render.tracks[0]);
  assert.equal(tr.notes[0].midi,65);
  assert.equal(notes[0].midi,60);
  const ix = sourceIndex(tr.notes);
  assert.equal(ix.pitches[65],1);
  assert.equal(ix.voices[0].count,18000);
  assert.equal(sourceIndex(notes),undefined);
  const found = [];
  indexedWindow(tr.notes,ix,true,102,121,n=>found.push(n));
  assert.deepEqual(found,[notes[1]]);
  assert.equal(indexedVisualSong(song,[{mute:true}]).tracks[0].notes.length,0);
  song.tracks[0].notes[1].muted = true;
  invalidateDocument(song);
  assert.equal(preview.value.tracks[0].notes.length,17999);
  assert.equal(sourceIndex(preview.value.tracks[0].notes).pitches[65],0);
  song.tracks[0].notes = [{start:1,end:3,midi:80,vel:56}];
  assert.equal(preview.value,song);
});

test('play view follows elapsed song time and clamps both edges', () => {
  const project = { totalTicks:1000, secToTick:s=>s*100 };
  const start = overviewWindow(project,0,600), mid = overviewWindow(project,4,600), last = overviewWindow(project,12,600);
  assert.deepEqual([start.from,start.xOf(start.tick),mid.from,mid.to,mid.xOf(mid.tick)],[0,0,250,850,150]);
  assert.deepEqual([last.to,last.xOf(last.tick)],[1000,600]);
});

test('dense pitch overview paints a whole sustain, respects overpaint and has bounded commands', () => {
  const log = [], g = {fillRect(...a) { log.push([this.fillStyle,...a]); }};
  const notes = Array(100000).fill({start:0,end:800,midi:62});
  paintPitchOverview(g,{totalTicks:1000,tracks:[{notes},{notes:[{start:100,end:101,midi:62}]}]},100,60,64,5,(tr,i)=>i);
  assert.deepEqual(log.filter((_,i)=>!(i%2)).map(x=>x.slice(0,4)),[[0,0,11,10],[1,10,11,2],[0,12,11,68]]);
  assert.equal(g.globalAlpha,1);
});
