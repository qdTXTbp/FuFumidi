import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { computed, ref, watch } from 'vue';
import { compareRegion, acceptsCoverProgress, comparableTake, previewWindow, updateTakes, takeClock } from '../src/core/cover_takes.js';

function take(out, preview_start, source = 'song.wav') {
  return { out, source, info: { preview_start } };
}

test('preview at zero and complete takes retain independent A/B pairs', () => {
  const rows = [take('mix'),take('clip',0),take('mix2'),take('clip2',0)];
  const result = rows.reduce(updateTakes, {});
  assert.equal(result.selected, 'preview');
  assert.equal(result.full.current, rows[2]);
  assert.equal(result.full.previous, rows[0]);
  assert.equal(result.preview.current, rows[3]);
  assert.equal(result.preview.previous, rows[1]);
});

test('no comparison across offsets, sources or overwritten audio', () => {
  const takes = updateTakes({}, take('clip', 1));
  for (const next of [take('new', 0), take('new',1,'other.wav'), take('clip',1)])
    assert.equal(updateTakes(takes, next).preview.previous, null);
});

test('preview matches the 100 ms minimum and 15 second maximum including short tails', () => {
  assert.equal(takeClock(.24), '0:00.24');
  assert.equal(takeClock(59.999), '1:00.00');
  assert.equal(previewWindow(0, 0).known, false);
  assert.equal(previewWindow(10, 100).seconds, 15);
  assert.equal(previewWindow(9.9, 10).end, 10);
  for (const start of ['', NaN, Infinity, -1, 9.901, 20, 86401])
    assert.equal(previewWindow(start, 10), null);
});

test('queued dual-voice cancellation and retry ignore the previous start, success, and invoke reply', async () => {
  const source = readFileSync(new URL('../src/views/ViewCover.vue', import.meta.url), 'utf8');
  const block = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));
  let publish;
  const calls = [], cancels = [], imports = [];
  const noop = () => {};
  const ctx = {
    ref, computed, watch, comparableTake, updateTakes, acceptsCoverProgress, crypto: { randomUUID: () => 'attempt-' + calls.length },
    onMounted: fn => fn(), applyPrefill: noop, load: noop, saveOpts: noop, toast: noop, t: k => k, app: { setView: noop },
    queueProjectImport: payload => imports.push(payload),
    bridge: {
      onCoverProgress: fn => { publish = fn; },
      coverRun: payload => new Promise(resolve => calls.push({payload, resolve})),
      coverCancel: async id => { cancels.push(id); return { canceled: true }; },
    },
    canRun: ref(true), currentSinger: ref({id:'lead', dir:'voice'}), audio: ref('song.wav'),
    pitchEnabled: ref(false), usesIndex: ref(false),
    outdir: ref('output'), withBacking: ref(true), preview: ref(true),
    segments: ref([{start:0, end:2, model:'lead', harmony:'duet', transpose:0}]),
  };
  for (const field of ['name','device','clarityDb','noResume','rvcAssets','mix','preVocals','preInst','selectedSepId',
    'transpose','f0Method','indexRate','rmsMixRate','protect','chunkSec','error','issue','errorText']) ctx[field] = ref('');
  ctx.transpose.value = 12;
  ctx.indexRate.value = .3;
  const view = runInNewContext([
    block('const running =', 'const segments ='), block('async function run(', 'function gotoModels()'),
    block('onMounted(() =>', 'onBeforeUnmount('),
    '({run, cancel, jobId, running, result, takes, comparingPrevious, addResultToProject})',
  ].join('\n'), ctx);
  const start = (n) => publish({id:'job-' + n, requestId:calls[n].payload.requestId, phase:'start'});
  const complete = (n, out, extra) => publish({id:'job-' + n, requestId:calls[n].payload.requestId,
    done:true, ok:true, result:{...take(out,0), dry:out + '-dry'}, ...extra});
  const first = view.run(true);
  start(0);
  assert.equal(calls[0].payload.transpose,0);
  assert.equal(calls[0].payload.indexRate,0);
  await view.cancel();
  assert.deepEqual(cancels,['job-0']);
  complete(0,'discarded',{aborted:true});
  assert.equal(view.result.value, undefined);
  ctx.segments.value = [{start:0,end:2,model:'duet',harmony:'lead',transpose:-2}];
  ctx.pitchEnabled.value = ctx.usesIndex.value = true;
  const retry = view.run(true);
  assert.equal(calls[1].payload.transpose,12);
  assert.equal(calls[1].payload.indexRate,.3);
  assert.equal(calls[0].payload.segments[0].model, 'lead');
  assert.equal(calls[1].payload.segments[0].model, 'duet');
  start(0); complete(0,'discarded');
  assert.equal(view.jobId.value,'');
  start(1);
  calls[0].resolve({ok:true,id:'job-0'});
  await first;
  assert.equal(view.jobId.value,'job-1');
  assert.equal(view.running.value,true);
  complete(1,'accepted');
  calls[1].resolve({ok:true,id:'job-1'});
  await retry;
  const next = view.run(true);
  start(2); complete(2,'new');
  calls[2].resolve({ok:true,id:'job-2'});
  await next;
  view.comparingPrevious.value = true;
  view.addResultToProject(); view.addResultToProject('dry');
  assert.equal(imports.length, 0, 'preview clips are not complete works');
  view.takes.value = updateTakes(updateTakes(view.takes.value,
    { ...take('full'), dry: 'full-dry' }), take('full2'));
  view.comparingPrevious.value = true;
  view.addResultToProject(); view.addResultToProject('dry');
  assert.deepEqual(imports.map(x => x.path),['full','full-dry']);
  view.takes.value.selected = 'preview';
  view.comparingPrevious.value = false;
  assert.equal(view.result.value.out,'new');
});

test('fixed comparison region handles unknown durations and hundred-millisecond tails', () => {
  assert.deepEqual(compareRegion(NaN,2,3),{start:0,end:0});
  assert.deepEqual(compareRegion(3,2.9,3),{start:2.9,end:3});
  assert.deepEqual(compareRegion(3,2,1),{start:2,end:3});
  assert.deepEqual(compareRegion(3,2,4),{start:2,end:3});
});

test('marked A/B phrase restarts every take at A and offsets only the original recording', async () => {
  const source = readFileSync(new URL('../src/components/CoverCompare.vue', import.meta.url), 'utf8');
  const code = source.slice(source.indexOf('const sources ='),source.indexOf('onBeforeUnmount(release)'));
  const audio = [];
  let frame;
  const view = runInNewContext(code + '\n({position, setStart, setEnd, play, change, playing, problem, clearRange, seek})', {
    ref, computed, compareRegion, URL, t:k=>k, emit:()=>{},
    requestAnimationFrame:cb=>{frame=cb;return 1;},cancelAnimationFrame:()=>{},
    props:{result:{...take('a.wav',30),info:{preview_start:30,seconds:15}},previous:take('b.wav',30)},
    Audio:class {
      constructor(){audio.push(this);}
      pause(){}
      play(){return Promise.resolve();}
    },
  });
  view.position.value=2;
  view.setStart();
  view.position.value=4;
  view.setEnd();
  assert.equal(audio.length,0);
  await view.play();
  assert.equal(audio[0].currentTime,2);
  audio[0].currentTime=3.2;
  frame();
  view.change('source');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(audio[1].currentTime,32);
  audio[1].currentTime=34;
  frame();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(audio[1].currentTime,32);
  view.change('previous');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(audio[2].currentTime,2);
  audio[1].onended();
  assert.equal(view.playing.value,true);
  audio[2].currentTime=1;
  audio[2].onended();
  assert.equal(view.playing.value,false);
  assert.equal(view.problem.value,true);
});
