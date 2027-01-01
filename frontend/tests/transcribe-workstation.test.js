import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog,catalogId,pianoOptions,drumStrategy} from '../src/core/transcribe-models.js';
import {fidelityOptions,normalizeFidelity,canReviewDrums} from '../src/core/transcribe-fidelity.js';

test('every model points to its own downloadable resource',()=>{
  const ids=[...catalog.universal,...catalog.piano].map(([id])=>catalogId(id,'medium'));
  assert.deepEqual([...ids].sort(), [
    'aria_amt','dettato','hft_transformer','miros','muscriptor_medium','piano_onnx',
    'piano_transcription','transkun','transkun_v2_aug','yourmt3',
  ]);
  assert.equal(new Set(ids).size,ids.length);
  assert.ok(ids.includes('transkun') && ids.includes('transkun_v2_aug'));
  assert.ok(ids.includes('dettato') && ids.includes('piano_onnx'));
  for(const size of ['small','medium','large'])assert.equal(catalogId('muscriptor',size),'muscriptor_'+size);
  assert.equal(catalogId('piano_pt'),'piano_transcription');
});

test('piano thresholds are bounded independently, including an explicit zero pedal time',()=>{
  assert.deepEqual(pianoOptions({min_pedal_ms:0, pedal_release:2, piano_velocity:-1, release_threshold:NaN}),
    {min_pedal_ms:0,pedal_release:.99,piano_velocity:.5,release_threshold:.3});
  assert.equal(pianoOptions({min_pedal_ms:44.6}).min_pedal_ms,45);
  assert.equal(pianoOptions({piano_velocity:null}).piano_velocity,1);
});

test('drum checks respect solo, manual and per-model constraints',()=>{
  assert.equal(canReviewDrums('strings, drums'),true);
  assert.equal(canReviewDrums('strings'),false);
  assert.equal(canReviewDrums('drums'),false);
  for(const key of ['probe','none','adaptive'])assert.equal(canReviewDrums(key),true);
  assert.equal(drumStrategy('full','miros'),'off');
  assert.equal(drumStrategy('dettato','dettato'),'off');
  assert.equal(drumStrategy('dettato','miros'),'dettato');
  assert.equal(drumStrategy('gaps','muscriptor'),'gaps');
  assert.equal(drumStrategy('bad','muscriptor'),'off');
  assert.equal(fidelityOptions('muscriptor',{drum_review:'full'},'piano','greedy').drum_review,undefined);
});

test('worker receives only supported controls and keeps expressive timing unless selected',()=>{
  const options=normalizeFidelity({temperature:2,miros_precision:'fp32',miros_batch:12,drum_review:'dettato'});
  const mu=fidelityOptions('muscriptor',options,'adaptive','sample');
  assert.equal(mu.temperature,1.2);
  assert.equal(mu.probe_segment_sec,10);
  assert.equal(mu.performance_bpm,undefined);
  assert.equal(mu.miros_precision,undefined);
  const mi=fidelityOptions('miros',options,'adaptive','sample',300);
  assert.equal(mi.drum_review,'dettato');
  assert.equal(mi.miros_precision,'fp32');
  assert.equal(mi.miros_batch,8);
  assert.equal(mi.temperature,undefined);
  assert.equal(mi.performance_bpm,240);
  assert.equal(fidelityOptions('dettato',options).drum_review,undefined);
  assert.deepEqual(fidelityOptions('basic',options),{});
});
