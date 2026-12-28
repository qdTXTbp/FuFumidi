import test from 'node:test';
import assert from 'node:assert/strict';
import { drumGrid, drumHit, isDrumTrack } from '../src/core/drum_grid.js';
import { DRUM_NAMES } from '../src/core/percussion.js';

test('Drum grid maps a downbeat to the same screen column for draw and edit', () => {
  const song = { tpb:480, totalTicks:1920 * 10 };
  const page = drumGrid(song, 0, 8);
  assert.equal(page.pages,3);
  assert.equal(page.cells.length,32);
  assert.equal(page.cells[4].start,960);
  assert.equal(page.cells[8].start,1920);
  const next = drumGrid(song,1,16);
  assert.equal(next.cells[0].start,7680);
  assert.equal(next.cells[1].start,7800);
  assert.equal(drumGrid(song,5,32).cells.length,64);
  const tr = {ch:9,notes:[{midi:36,start:967},{midi:42,start:990},{midi:42,start:1200}]};
  assert.equal(drumHit(tr,36,page.cells[4]),tr.notes[0]);
  assert.equal(drumHit(tr,42,page.cells[4]),tr.notes[1]);
  assert.equal(drumHit(tr,42,page.cells[5]),tr.notes[2]);
  assert.equal(drumHit(tr,36,page.cells[5]),null);
  assert.equal(drumHit({...tr,ch:0},36,page.cells[4]),null);
  assert.equal(isDrumTrack(null),false);
});

test('Drum grid keeps meter changes and short pickups in time with non-divisible PPQ', () => {
  const s = {tpb:101,totalTicks:1200,sigMap:[{tick:0,num:4,den:4},{tick:170,num:6,den:8}]};
  for (const d of [4,8,16,32]) {
    const {bars,cells} = drumGrid(s,0,d);
    assert.equal(cells[bars[1].offset].start,170);
    assert.equal(cells[bars[2].offset].start,473);
    cells.forEach((c,i) => {
      assert.ok(c.end > c.start);
      if (i) assert.equal(c.start,cells[i-1].end);
    });
  }
  assert.equal(DRUM_NAMES[42],'Closed Hi-Hat');
  assert.equal(DRUM_NAMES[56],'Cowbell');
  assert.equal(DRUM_NAMES[81],'Open Triangle');
});
