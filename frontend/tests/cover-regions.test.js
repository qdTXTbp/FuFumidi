import test from 'node:test';
import assert from 'node:assert/strict';
import { draftKey, readDraft, regionSnapshot, proposeRegions } from '../src/core/cover_regions.js';

const manual = { start: 2.5, end: 4, model: 'singer', harmony: 'second', transpose: 2 };
test('per-region harmony gain survives recovery without changing legacy defaults', () => {
  for (const harmonyDb of [0, -8.5, -24]) {
    const rows = [{ ...manual, harmonyDb }];
    assert.deepEqual(readDraft(JSON.stringify({ version: 1, duration: 12, rows }), 12), rows);
  }
  for (const harmonyDb of [null, '0', false, -25, 0.1, Infinity]) {
    assert.equal(regionSnapshot([{ ...manual, harmonyDb }], 12), null);
  }
  assert.deepEqual(regionSnapshot([manual], 12), [manual]);
});

test('draft filtered by decoded content, version, duration and region schema', () => {
  assert.notEqual(draftKey('0'.repeat(64)), draftKey('1'.repeat(64)));
  assert.equal(draftKey('song.wav'), '');
  const text = JSON.stringify({version: 1, duration: 12, rows: [{...manual, extra: 'not a setting'}]});
  assert.deepEqual(readDraft(text, 12), [manual]);
  assert.equal(readDraft(text, 10), null);
  assert.equal(readDraft(text.replace('version":1', 'version":2'), 12), null);
  assert.equal(readDraft('{', 12), null);
  for (const patch of [{start: 4}, {end: 80}, {transpose: -25}, {model: '../other'},
    {harmony: 'singer'}, {harmony: null}, {start: null}]) {
    assert.equal(regionSnapshot([{...manual, ...patch}], 12), null);
  }
  assert.equal(regionSnapshot([manual, manual], 12), null);
  assert.ok(regionSnapshot([{...manual,start:.55,end:.8}], 1));
});

test('suggestions skip pauses, preserve manual edits, and can be accepted only once', () => {
  const pauses = [[0,1], [5,6], [10,12]];
  const rows = [Object.freeze({...manual})];
  const proposed = proposeRegions(12, pauses, rows, .6, 'a', -1);
  assert.deepEqual(proposed.map(r => [r.start, r.end]), [[.88,2.5],[4,5.12],[5.88,10.12]]);
  assert.deepEqual(rows,[manual]);
  assert.deepEqual(proposeRegions(12,pauses,[...rows,...proposed],.6,'a',-1),[]);
  assert.deepEqual(proposeRegions(12,[[0,12]],[],.6,'a',0),[]);
  assert.deepEqual(proposeRegions(12,[[0,.4]],[],.6,'a',0),[]);
  assert.deepEqual(proposeRegions(12,[],[],.6,'a',0),[]);
});

test('dense pause suggestions respect 48 total regions and never overlap', () => {
  const pauses = Array.from({length: 100}, (_,i) => [i*3+1,i*3+2]);
  const proposals = proposeRegions(300,pauses,[manual],.6,'a',1);
  assert.equal(proposals.length,47);
  assert.ok(regionSnapshot([manual,...proposals],300));
});
