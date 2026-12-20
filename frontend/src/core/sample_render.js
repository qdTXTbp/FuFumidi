import { sampleOutputFrames } from './sample_pattern.js';
import { wavSource } from './wav_export.js';
import { midiVoiceRate, loopPosition } from './sample_midi.js';

// Limit copies to the selected slice, never reverse the shared source in place.
function reversedSlice(ctx, buffer, event) {
  const start = Math.round(event.offset * buffer.sampleRate);
  const end = Math.min(buffer.length, Math.round((event.offset + event.source) * buffer.sampleRate));
  if (end <= start || (end - start) * buffer.numberOfChannels > 32 * 1024 * 1024)
    throw new RangeError('sample-size');
  const out = ctx.createBuffer(buffer.numberOfChannels, end - start, buffer.sampleRate);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = out.getChannelData(c);
    data.set(buffer.getChannelData(c).subarray(start, end));
    data.reverse();
  }
  return out;
}

function envelope(ctx, dest, when, length, gain, attack, release) {
  const node = ctx.createGain();
  const scale = Math.min(1, length / (attack + release || length));
  node.gain.setValueAtTime(attack ? 0 : gain, when);
  if (attack) node.gain.linearRampToValueAtTime(gain, when + attack * scale);
  if (release) {
    node.gain.setValueAtTime(gain, when + Math.max(attack * scale, length - release * scale));
    node.gain.linearRampToValueAtTime(0, when + length);
  }
  node.connect(dest);
  return node;
}

function play(ctx, buffer, dest, when, offset, length, speed) {
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = speed;
  source.connect(dest);
  source.start(when, offset, length * speed);
  source.stop(when + length);
  return source;
}

// Direct pad hits have no sequencer gate and don't wait for an offline render.
export function playSamplePad(ctx, buffer, p, pad) {
  const edges = [p.fromMs, ...p.cuts, p.toMs];
  const offset = edges[pad] / 1000;
  const source = edges[pad + 1] / 1000 - offset;
  const speed = 2 ** (p.pitch / 12);
  const data = p.reverse ? reversedSlice(ctx, buffer, { offset, source }) : buffer;
  const when = ctx.currentTime;
  const out = envelope(ctx, ctx.destination, when, source / speed, 10 ** (p.gainDb / 20),
    p.fadeIn / 1000, p.fadeOut / 1000);
  return play(ctx, data, out, when, p.reverse ? 0 : offset, source / speed, speed);
}

// Optional granular fit. Grain playback speed controls pitch, while the hop
// between read positions follows the slice duration. Complementary linear
// crossfades avoid level jumps, including the two boundary grains.
function grains(event, fit) {
  const natural = event.source / Math.max(event.speed,event.initial || 0);
  if (event.granular) return Math.max(2,Math.ceil(2*event.length / Math.min(.064,natural))-1);

  if (!fit || Math.abs(event.length - natural) < 1e-6) return 1;
  return Math.max(2, Math.ceil(2 * event.length / Math.min(.08, natural)) - 1);
}

function midiEnvelope(ctx,e,when,settings,volume) {
  const gain = ctx.createGain();
  const param = gain.gain;
  const peak = volume * e.level;
  const sustain = peak * settings.sustain / 100;
  const attack = settings.attack / 1000, decay = settings.decay / 1000;
  const release = settings.release / 1000;
  // For a short one-shot reserve a small fade before the natural sample end.
  const gate = e.length >= e.hold + release ? e.hold
    : Math.min(e.hold,e.length-Math.min(release,e.length*.25));
  const a = Math.min(attack,gate);
  param.setValueAtTime(attack ? 0 : peak,when);
  if (a) param.linearRampToValueAtTime(peak * a / attack,when+a);
  if (gate > a) {
    const d = Math.min(decay,gate-a);
    if (d) param.linearRampToValueAtTime(peak + (sustain-peak) * d / decay,when+a+d);
    if (!decay) param.setValueAtTime(sustain,when+a);
    if (a+d < gate) param.setValueAtTime(sustain,when+gate);
  }
  if (e.length > gate) param.linearRampToValueAtTime(0,when+e.length);
  gain.connect(ctx.destination);
  return gain;
}

function midiVoice(ctx,data,out,when,offset,e,count) {
  if (!e.granular) {
    const src = ctx.createBufferSource();
    src.buffer = data;
    src.playbackRate.setValueAtTime(e.initial,when);
    if (e.glide) src.playbackRate.exponentialRampToValueAtTime(e.speed,when+e.glide);
    if (e.loop) {
      src.loop = true;
      src.loopStart = offset;
      src.loopEnd = offset + e.source;
    }
    src.connect(out);
    // A variable-rate one-shot must still stop exactly at its slice boundary.
    if (e.loop) src.start(when,offset);
    else src.start(when,offset,e.source);
    src.stop(when+e.length);
    return;
  }
  const hop = e.length / (count+1);
  for (let i=0;i<count;i++) {
    const t = i*hop;
    const rate = midiVoiceRate(e,t+hop);
    const available = Math.max(0,e.source - 2*hop*rate);
    const position = e.loop ? Math.min(available,loopPosition(t,e.source)) : available*i/(count-1);
    const grain = envelope(ctx,out,when+t,2*hop,1,i ? hop : 0,i === count-1 ? 0 : hop);
    play(ctx,data,grain,when+t,offset+position,2*hop,rate);
  }
}

export async function renderSamplePattern(buffer, plan, {
  preview = false, click = false, Offline = globalThis.OfflineAudioContext,
} = {}) {
  const { pattern:p, events, ticks } = plan;
  const frames = sampleOutputFrames(plan, buffer.sampleRate, preview);
  if (!events.length) throw new RangeError('sample-empty');
  let copies = 0, nodes = 0;
  const sizes = new Map();
  for (const event of events) {
    nodes += grains(event, !plan.midi && p.fit);
    if (p.reverse && !sizes.has(event.pad)) {
      sizes.set(event.pad, true);
      copies += event.source * buffer.sampleRate * buffer.numberOfChannels;
    }
  }
  if (nodes > 12000 || copies > 32 * 1024 * 1024) throw new RangeError('sample-size');
  const ctx = new Offline(2, frames, buffer.sampleRate);
  const reversed = new Map();
  const base = preview ? plan.start : 0;
  for (const e of events) {
    const when = e.start - base;
    const out = plan.midi ? midiEnvelope(ctx,e,when,p.midi,10 ** (p.gainDb / 20))
      : envelope(ctx, ctx.destination, when, e.length, 10 ** (p.gainDb / 20),
      p.fadeIn / 1000, p.fadeOut / 1000);
    if (p.reverse && !reversed.has(e.pad)) reversed.set(e.pad, reversedSlice(ctx, buffer, e));
    const data = p.reverse ? reversed.get(e.pad) : buffer;
    const offset = p.reverse ? 0 : e.offset;
    const count = grains(e,!plan.midi && p.fit);
    if (plan.midi) {
      midiVoice(ctx,data,out,when,offset,e,count);
      continue;
    }
    if (count === 1) {
      play(ctx, data, out, when, offset, e.length, e.speed);
      continue;
    }
    const hop = e.length / (count + 1);
    const stride = Math.max(0, e.source - 2 * hop * e.speed) / (count - 1);
    for (let i = 0; i < count; ++i) {
      const t = when + i * hop;
      const gain = envelope(ctx, out, t, 2 * hop, 1, i ? hop : 0, i === count - 1 ? 0 : hop);
      play(ctx, data, gain, t, offset + i * stride, 2 * hop, e.speed);
    }
  }
  // The cue is deliberately excluded from project renders.
  if (click && preview) ticks.forEach((start, i) => {
    const t = start - base;
    const cue = ctx.createOscillator();
    cue.frequency.value = i % p.steps.length === 0 ? 1400 : 900;
    cue.connect(envelope(ctx, ctx.destination, t, .02, .12, .001, .019));
    cue.start(t);
    cue.stop(t + .02);
  });
  return ctx.startRendering();
}

// saveBinary's exclusive-create mode protects both the input and earlier takes.
export function sampleWav(audio) {
  const source = wavSource(audio);
  const bytes = new Uint8Array(source.size);
  let pos = 0;
  for (const block of source.blocks()) {
    bytes.set(block, pos);
    pos += block.length;
  }
  return bytes;
}
