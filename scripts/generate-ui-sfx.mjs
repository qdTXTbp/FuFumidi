#!/usr/bin/env node
// Original non-musical UI transients. Only the reproducible PCM output ships.
// node scripts/generate-ui-sfx.mjs --write  /  node scripts/generate-ui-sfx.mjs
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const folder = fileURLToPath(new URL('../frontend/src/assets/sfx/', import.meta.url));
const rate = 48000;
const pi2 = 2 * Math.PI;

// A short impact excites a body, two inharmonic overtones and a filtered
// noise layer. The bend falls off independently of the resonance. No samples
// or score data are read by the generator.
function impact(samples, seed, offset, hz, decay, size, grain, bend, strike = .00065) {
  let random = seed;
  let low = 0, high = 0;
  const first = Math.round(rate * offset / 1000);
  for (let i = first; i < samples.length; i++) {
    random = (Math.imul(1664525, random) + 1013904223) >>> 0;
    const white = random / 2147483648 - 1;
    low += .105 * (white - low);
    high += .54 * (white - high);
    const t = (i-first) / rate;
    const phase = pi2 * hz * (t + bend * .013 * (1 - Math.exp(-t/.013)));
    const damp = t / decay;
    const resonance = Math.sin(phase) * Math.exp(-damp) +
      .35 * Math.sin(1.683 * phase) * Math.exp(-1.75 * damp) +
      .14 * Math.sin(2.936 * phase) * Math.exp(-3.8 * damp);
    const friction = (high-low) * grain * Math.exp(-t / Math.min(.014, decay * .74));
    samples[i] += size * (1 - Math.exp(-t/strike)) * (resonance + friction);
  }
}

// Duration (ms), peak, then one or two contacts per tactile event.
const designs = {
  click:           [44, .25, [0, 1130, .006, 1, 1.65, .28], [5, 610, .007, .42, .8, .21]],
  navigate:        [83, .23, [0, 730, .016, 1, .64, -.49], [8, 1860, .009, .2, .24, -.3]],
  toggle:          [67, .27, [0, 710, .006, .9, .75, .34], [13, 1210, .011, 1, .54, -.22]],
  toggle_off:      [63, .26, [0, 1195, .006, .85, .65, .28], [12, 590, .011, 1, .82, .2]],
  adjust:          [32, .21, [0, 1600, .004, 1, 1.42, .15]],
  notify:          [137, .29, [0, 655, .027, 1, .26, -.36], [14, 1462, .016, .24, .3, -.09]],
  success:         [224, .39, [0, 925, .042, 1, .22, -.52], [23, 2070, .029, .24, .12, -.075]],
  error:           [202, .37, [0, 343, .036, .9, .52, .91], [57, 315, .031, 1, .47, .33]],
  complete_bright: [327, .4, [0, 1210, .061, 1, .31, -.14], [8, 2739, .04, .2, .13, -.04]],
  complete_soft:   [293, .35, [0, 610, .054, 1, .19, -.12, .003], [19, 1405, .043, .14, .1, .08, .005]],
  complete_short:  [108, .36, [0, 1010, .019, 1, .38, -.33]],
};

function render([ms, peak, ...contacts], seed) {
  const count = Math.round(rate * ms / 1000);
  const samples = new Float64Array(count);
  contacts.forEach((args,index) => impact(samples,seed+index,...args));
  let max = 0;
  for (let i=0; i<count; i++) {
    const edge = Math.min(1, (count-i-1) / (rate * .004));
    samples[i] *= edge * edge * (3-2*edge);
    max = Math.max(max, Math.abs(samples[i]));
  }
  const out = Buffer.alloc(44+2*count);
  out.write('RIFF'); out.writeUInt32LE(out.length-8, 4);
  out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate*2, 28);
  out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34);
  out.write('data', 36); out.writeUInt32LE(2*count, 40);
  for (let i=0; i<count; i++) out.writeInt16LE(Math.round(samples[i]*peak*32767/max), 44+i*2);
  return out;
}

export function makeUIEffects() {
  return Object.entries(designs).map(([id,design]) => {
    const seed = [...id].reduce((x,c) => (Math.imul(x,31)+c.charCodeAt(0)) >>> 0, 2026);
    const bytes = render(design,seed);
    return { id, file:'fu-'+id.replaceAll('_','-')+'.wav', bytes,
      hash:createHash('sha256').update(bytes).digest('hex').slice(0,24) };
  });
}

export function verifyUIEffects() {
  const expected = makeUIEffects();
  const files = readdirSync(folder).filter(x=>x.endsWith('.wav'));
  if (files.length !== expected.length) throw new Error('Unexpected WAV files in '+folder);
  for (const {file,bytes} of expected) {
    if (!readFileSync(path.join(folder,file)).equals(bytes))
      throw new Error('Incorrect UI effect '+file+' (run node scripts/generate-ui-sfx.mjs --write)');
  }
  return expected;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--write')) {
    for (const {file,bytes} of makeUIEffects()) writeFileSync(path.join(folder,file),bytes);
  }
  for (const {file,bytes,hash} of verifyUIEffects()) console.log(file, bytes.length, hash);
}
