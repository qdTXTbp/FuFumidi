import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { computed, reactive, ref, watch, nextTick } from 'vue';
import { projectSources, projectSelection, materializeSelection, coverStamps } from '../src/core/cover_project.js';
import { updateTakes, comparableTake } from '../src/core/cover_takes.js';
import { coverEn, coverJa } from '../src/core/coverI18n750.js';

function fixture() {
  const file = (id, path) => ({ kind: 'audio', id, name: id, audio: { path } });
  return {
    tracks: [
      file('mic', 'mic.wav'), file('pair', 'backing.wav'), file('same', 'mic.wav'),
      { ...file('empty', 'empty.wav'), emptyAudio: true }, file('lost', 'lost.wav'),
      { kind: 'voice', id: 'lead', name: 'Lead/A' }, { kind: 'voice', id: 'no-render' },
      { kind: 'voice', id: 'stale' },
    ],
    renderByTrack: { lead: new Uint8Array([1, 2]), stale: new Uint8Array([3]) },
    staleRenderIds: ['stale'], missingAudio: [{ trackId: 'lost' }],
  };
}

test('project picker excludes missing/blank/stale sources and invalid pairs', async () => {
  const store = fixture();
  const rows = projectSources(store);
  assert.deepEqual(rows.map(r => r.id), ['mic', 'pair', 'same', 'lead']);
  for (const id of ['same', 'mic', 'lead', 'lost']) assert.equal(projectSelection(rows, 'mic', id), null);
  assert.equal(projectSelection(rows, 'stale', ''), null);
  assert.deepEqual(await materializeSelection({}, projectSelection(rows, 'mic', 'pair')),
    { audio: 'mic.wav', preVocals: 'mic.wav', preInst: 'backing.wav' });
  assert.deepEqual(await materializeSelection({}, projectSelection(rows, 'mic', '')),
    { audio: 'mic.wav', preVocals: '', preInst: '' });
  const chosen = projectSelection(rows, 'lead', 'pair');
  assert.deepEqual(chosen.keys, projectSelection(projectSources(store), 'lead', 'pair').keys);
  store.renderByTrack.lead = new Uint8Array([4]);
  assert.notDeepEqual(chosen.keys, projectSelection(projectSources(store), 'lead', 'pair').keys);
  store.renderByTrack = { ...store.renderByTrack };
  assert.notEqual(rows[0].key, projectSources(store)[0].key);
});

test('in-memory vocal uses a user-selected WAV and respects cancellation', async () => {
  const selection = projectSelection(projectSources(fixture()), 'lead', 'pair');
  assert.equal(await materializeSelection({ saveWavBlock: () => ({ canceled: true }) }, selection), null);
  const calls = [];
  const bridge = { saveWavBlock(block) {
    calls.push(block);
    return { ok: true, id: 'export', path: 'local.wav' };
  } };
  assert.deepEqual(await materializeSelection(bridge, selection),
    { audio: 'local.wav', preVocals: 'local.wav', preInst: 'backing.wav' });
  assert.deepEqual(calls.map(row => row.op), ['begin', 'write', 'finish']);
  assert.equal(calls[0].name, 'Lead_A.wav');
  assert.deepEqual([...calls[1].bytes], [1,2]);
});

test('bounded history compares matching source versions and offsets, avoiding overwrite aliases', () => {
  const make = (out, sourceStamp = 'A') => ({ source: 'mic.wav', out, sourceStamp });
  let takes = [make('v1'), make('v2','B'), make('v3')].reduce(updateTakes, {});
  assert.equal(takes.full.previous.out, 'v1');
  assert.equal(comparableTake(takes.full.history, takes.full.history[1]), null);
  takes = updateTakes(takes, make('v1'));
  assert.deepEqual(takes.full.history.map(row => row.out), ['v1','v3','v2']);
  for (let i=0; i<15; i++) takes = updateTakes(takes, make('extra' + i));
  assert.equal(takes.full.history.length, 12);
  assert.deepEqual(Object.keys(coverEn), Object.keys(coverJa));
});

test('manual authorization, same-path replacement, stale project and full result return', async () => {
  const view = readFileSync(new URL('../src/views/ViewCover.vue', import.meta.url), 'utf8');
  const block = (a,b) => view.slice(view.indexOf(a),view.indexOf(b,view.indexOf(a)));
  const noop = () => {};
  let revision = 1, deliveries = 0, starts = 0;
  const store = reactive(fixture());
  const context = {
    ref, computed, watch, projectSources, projectSelection, coverStamps,
    onMounted: noop, onBeforeUnmount: noop, deactivated: false, toast: noop, t: String,
    run: () => { starts++; }, addResultToProject: () => { deliveries++; },
    singerStore: store, currentSinger: ref({ready:true}), singerId: ref('local'),
    audio: ref('mic.wav'), outdir: ref('out'), result: ref(null), latest: ref(null),
    preVocals: ref(''), preInst: ref(''), segments: ref([]), profile: ref({}),
    missingSeparator: ref(false), segmentError: ref(''), running: ref(false),
    draftBusy: ref(false), missingFiles: ref([]), sourceVersion: ref(0),
    comparingPrevious: ref(false), takes: ref({selected:'full'}),
    bridge: { readAudioBlock: async (path,offset,stamp,probe) => {
      assert.equal(probe,true); return { stamp: String(revision) };
    } },
  };
  const vm = runInNewContext([
    'let submittedStamp;',
    block('const projectRows =', 'const error ='),
    block('const canRun =', 'const errorText ='),
    block('async function startCover(', 'async function pickDir('),
    '({ startCover, inspectSources, returnToProject, authorized, obsolete, linkedKeys, projectRows, sourceStamp })',
  ].join('\n'), context);
  vm.linkedKeys.value = [vm.projectRows.value[0].key];
  await vm.inspectSources();
  await vm.startCover();
  assert.equal(starts,0);
  vm.authorized.value = true;
  await vm.startCover();
  assert.equal(starts,1);
  context.result.value = {out:'work.wav',sourceStamp:vm.sourceStamp.value};
  await vm.returnToProject();
  assert.equal(deliveries,1);
  revision++;
  await vm.returnToProject();
  assert.equal(deliveries,1);
  assert.ok(vm.obsolete.value);
  assert.equal(vm.authorized.value,false);
  vm.authorized.value = true;
  store.tracks[0].audio.path = 'changed.wav';
  await nextTick();
  assert.equal(vm.authorized.value,false);
  await vm.startCover();
  assert.equal(starts,1);
});
