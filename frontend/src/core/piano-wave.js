// The dry piano source is independent of the key's envelope, velocity,
// expression and filter. Keep the exact inharmonic partials, but schedule
// one source per repeated short key instead of fourteen Web Audio nodes.
export const PIANO_PARTIALS = [[1, 1], [1.98, .52], [3.01, .3], [4.02, .18], [5, .12], [6.02, .08], [8.01, .05]];

const buffers = new WeakMap();
const BYTE_LIMIT = 12 * 1024 * 1024;

export function shortPianoWave(ctx, frequency, duration) {
  const rate = ctx.sampleRate;
  if (!(duration > 0 && duration <= 1 && frequency > 0 && frequency < rate / 2) ||
      typeof ctx.getOutputTimestamp !== 'function' || !ctx.createBufferSource ||
      !ctx.createBuffer || rate > 96000) return null;
  let cache = buffers.get(ctx);
  if (!cache) {
    cache = new Map();
    buffers.set(ctx, cache);
  }
  const current = cache.get(frequency);
  if (current) {
    cache.delete(frequency);
    cache.set(frequency, current);
    return current;
  }
  // One second, never looped. AudioBufferSource.stop is scheduled by the
  // same owner as OscillatorNode.stop, including cancellation before onset.
  const frames = Math.ceil(rate) + 1;
  const buf = ctx.createBuffer(1, frames, rate);
  const pcm = buf.getChannelData(0);
  for (const [ratio, level] of PIANO_PARTIALS) {
    const hz = Math.fround(frequency * ratio);
    if (hz >= rate / 2) continue;
    const phase = hz * 2 * Math.PI / rate;
    const twiceCos = 2 * Math.cos(phase);
    let prev = 0, value = Math.sin(phase) * level;
    for (let i = 1; i < frames; i++) {
      pcm[i] += value;
      const next = twiceCos * value - prev;
      prev = value;
      value = next;
    }
  }
  while (cache.size && (cache.size + 1) * pcm.byteLength > BYTE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(frequency, buf);
  return buf;
}
