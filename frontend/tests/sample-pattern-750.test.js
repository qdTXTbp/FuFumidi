import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeSamplePattern, sampleOutputFrames, samplePlan, samplePeaks, slicePoints, splitSample,
} from '../src/core/sample_pattern.js';
import { renderSamplePattern, sampleWav } from '../src/core/sample_render.js';
import { parseProject, serializeProject } from '../src/core/song_project.js';

function stereo(length = 1000) {
  const channels = [new Float32Array(length), new Float32Array(length)];
  return { numberOfChannels:2, sampleRate:1000, length, getChannelData:i => channels[i] };
}

test('sanitize persisted patterns and bound step count, pads, cuts and repeats', () => {
  const p = normalizeSamplePattern({
    cuts:[500,100,100,1000,-1,NaN,10], steps:Array(300).fill({pad:12, pitch:50}),
    fromMs:20, toMs:9000, repeats:100, reverse:'yes', gainDb:Infinity, path:'private',
  }, 1000);
  assert.deepEqual(p.cuts,[100,500]);
  assert.equal(p.steps.length,64);
  assert.deepEqual(p.steps[0],{pad:-1,pitch:24});
  assert.equal(p.repeats,32);
  assert.equal(p.toMs,1000);
  assert.equal(p.gainDb,0);
  assert.equal(p.reverse,false);
  assert.ok(!('path' in p));
});

test('transient slicing detects right channel and does not alter original data', () => {
  const buf = stereo();
  buf.getChannelData(1).fill(1,400,450);
  assert.deepEqual(slicePoints(buf,0,1000,4),[250,500,750]);
  assert.deepEqual(slicePoints(buf,0,1000,4,true),[399]);
  assert.ok(samplePeaks(buf).includes('v78'));
  assert.equal(buf.getChannelData(1)[400],1);
});

test('manual boundary leaves later triggers on their original pads', () => {
  const p = normalizeSamplePattern({ cuts:[500], steps:[{pad:1,pitch:7},{pad:-1}] },1000);
  assert.equal(splitSample(p,500),null);
  const next = splitSample(p,250);
  assert.deepEqual(next.cuts,[250,500]);
  assert.deepEqual(next.steps,[{pad:2,pitch:7},{pad:-1,pitch:0}]);
  assert.deepEqual(p.cuts,[500]);
});

test('grid handles mid-step tempo changes, rests, repeats, and independent pitch', () => {
  const p = { startBeat:1, stepBeats:1, steps:[{pad:0,pitch:5},{pad:-1}], repeats:2, pitch:7 };
  const plan = samplePlan(p,1000,120,[{beat:1.5,bpm:60}]);
  assert.deepEqual(plan.ticks,[.5,1.25,2.25,3.25]);
  assert.deepEqual(plan.events.map(e=>[e.start,e.speed,e.length]),[[.5,2,.5],[2.25,2,.5]]);
  assert.equal(sampleOutputFrames(plan,48000),204000);
  assert.equal(sampleOutputFrames(plan,48000,true),180000);
  const fitted = samplePlan({ ...p, fit:true },1000,120,[{beat:1.5,bpm:60}]);
  assert.deepEqual(fitted.events.map(e=>e.length),[.75,1]);
});

test('oversized or silent renders fail before engine allocation', async () => {
  await assert.rejects(renderSamplePattern(stereo(), samplePlan({startBeat:100000},1000,120)), /sample-size/);
  await assert.rejects(renderSamplePattern(stereo(), samplePlan({steps:[{pad:-1}]},1000,120)), /sample-empty/);
  await assert.rejects(renderSamplePattern(stereo(), samplePlan({toMs:1,fit:true,repeats:32},1000,120)), /sample-size/);
});

test('portable song project round trips pattern parameters without any source paths', () => {
  const p = { fromMs:75, toMs:850, cuts:[300], reverse:true, fit:true, steps:[{pad:1,pitch:4}], path:'private' };
  const audio = { path:'private', fileName:'beat.wav', durationMs:1000, samplePattern:p };
  const {json} = serializeProject({tracks:[{id:'beat',kind:'audio',audio}]});
  assert.ok(!JSON.stringify(json).includes('private'));
  const restored = parseProject(json);
  assert.deepEqual(restored.project.tracks[0].audio.samplePattern, normalizeSamplePattern(p,1000));
});

test('stereo WAV uses shared PCM encoder and correct byte length', () => {
  const buf = stereo();
  buf.getChannelData(1)[0] = .5;
  const wave = sampleWav(buf);
  const view = new DataView(wave.buffer);
  assert.equal(wave.length,4044);
  assert.equal(view.getUint32(24,true),1000);
  assert.equal(view.getInt16(44,true),0);
  assert.equal(view.getInt16(46,true),16383);
});
