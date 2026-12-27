import test from 'node:test';
import assert from 'node:assert/strict';
import { fidelityOptions, normalizeFidelity } from '../src/core/transcribe-fidelity.js';

test('only relevant transcription options are sent, including explicit zeroes',()=>{
  const f={velocity_detail:0,silence_guard:0,temperature:.77,miros_batch:5,drum_review:'gaps'};
  const mu=fidelityOptions('muscriptor',f,'adaptive','sample',98);
  assert.deepEqual(mu,{velocity_detail:0,silence_guard:0,onset_detail_ms:0,temperature:.77,
    probe_segment_sec:10,drum_review:'gaps',performance_bpm:98});
  const plain=fidelityOptions('muscriptor',f,'flute','greedy',null);
  for(const field of ['temperature','drum_review','probe_segment_sec','performance_bpm'])assert.ok(!(field in plain));
  const mi=fidelityOptions('miros',f,'adaptive','sample',0);
  assert.deepEqual(mi,{velocity_detail:0,silence_guard:0,onset_detail_ms:0,miros_batch:5,miros_precision:'auto',performance_bpm:120});
  assert.deepEqual(fidelityOptions('basic',f),{});
  assert.equal(normalizeFidelity({miros_batch:900}).miros_batch,8);
  assert.equal(normalizeFidelity({temperature:NaN}).temperature,.9);
});

test('Dettato part choices are isolated from other engines and reject stale presets',()=>{
  for (const mode of ['adaptive','short','official']) {
    for (const model of ['dettato','miros','muscriptor','basic']) {
      const options=fidelityOptions(model,{dettato_parts:mode},'adaptive','greedy');
      assert.equal(options.dettato_parts,model==='dettato'?mode:undefined);
    }
  }
  assert.equal(fidelityOptions('dettato',{dettato_parts:'stale'}).dettato_parts,'adaptive');
});
