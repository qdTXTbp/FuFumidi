import { fft } from '../spectrogram.js';

const size = 2048;
const fps = 24;
const windowFn = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (size - 1)));
const cache = new WeakMap();

// Absolute frame keys make export, playback and scrubbing agree. Keep only the
// two-second history plus a few neighbouring transforms for each audio buffer.
export function spectrumRow(buffer, frame) {
  if (!buffer || frame < 0 || !Number.isFinite(frame) || !(buffer.sampleRate > 0)) return null;
  let rows = cache.get(buffer);
  if (!rows) { rows = new Map(); cache.set(buffer, rows); }
  if (rows.has(frame)) return rows.get(frame);
  const center = Math.round(frame * buffer.sampleRate / fps);
  const count = 64;
  const row = new Float32Array(count);
  const re = new Float32Array(size), im = new Float32Array(size);
  // Keep left and right independent so antiphase material does not vanish.
  for (let ch = 0; ch < Math.min(2, buffer.numberOfChannels || 1); ch++) {
    const pcm = buffer.getChannelData(ch);
    if (center >= pcm.length) return null;
    for (let i = 0; i < size; i++) re[i] = (pcm[center + i - size / 2] || 0) * windowFn[i];
    im.fill(0);
    fft(re, im, size);
    const maxHz = Math.min(18000, buffer.sampleRate / 2);
    for (let k = 1; k <= size / 2; k++) {
      const hz = k * buffer.sampleRate / size;
      if (hz > maxHz) break;
      const col = Math.min(count - 1, Math.floor(count * Math.log1p(hz / 120) / Math.log1p(maxHz / 120)));
      const amplitude = Math.sqrt(re[k] ** 2 + im[k] ** 2) * 4 / size;
      row[col] = Math.max(row[col], Math.min(1, 1 + Math.log10(Math.max(1e-4, amplitude)) / 4));
    }
  }
  if (rows.size >= 64) rows.delete(rows.keys().next().value);
  rows.set(frame, row);
  return row;
}

export function paintSpectrum(ctx, w, h, buffer, seconds) {
  if (!buffer) return;
  const frame = Math.floor(seconds * fps);
  const rowH = h / (2 * fps);
  for (let age = 0; age < 2 * fps; age++) {
    const row = spectrumRow(buffer, frame - age);
    if (!row) continue;
    for (let i = 0; i < row.length; i++) {
      const v = row[i];
      if (v <= 0) continue;
      ctx.fillStyle = 'hsla(' + Math.round(227 - 62 * v) + ',86%,54%,' + v + ')';
      ctx.fillRect(i * w / row.length, h - (age + 1) * rowH, w / row.length + 0.25, rowH + 0.25);
    }
  }
}

// All sizes use export's 540-unit reference height, including portrait frames.
export const panelIds = ['spectrum', 'scope', 'chord'];

export function visualLayout(raw = {}) {
  const values = Object.fromEntries(panelIds.map(id => [id, raw?.[id] !== false]));
  if (!panelIds.some(id => values[id])) values.spectrum = true;
  const integer = (n, low, high, fallback) => Number.isInteger(n) && n >= low && n <= high ? n : fallback;
  return {
    spectrum: values.spectrum, scope: values.scope, chord: values.chord,
    keyboard: integer(raw?.keyboard, 10, 25, 14),
    pedal: raw?.pedal !== false, lock: raw?.lock === true, center: integer(raw?.center, 21, 108, 60),
  };
}

export function dashboardLayout(width, height, options, footer) {
  const config = visualLayout(typeof options === 'boolean' ? { chord: options } : options);
  const ids = panelIds.filter(id => config[id]);
  const pad = 14;
  const bottom = height - footer;
  const narrow = width < 570;
  const gap = narrow ? 8 : pad;
  const stack = narrow && ids.length === 3;
  const panelHeight = Math.min(narrow ? 192 : 170, Math.max(stack ? 108 : 60, Math.floor(bottom * .46)));
  const y = bottom - panelHeight;
  const widthInside = width - pad * 2;
  const cols = stack ? 2 : ids.length;
  const w = (widthInside - (cols - 1) * gap) / cols;
  const h = stack ? Math.round((panelHeight - gap) * .57) : panelHeight;
  const cards = ids.map((id,i) => stack && i === 2
    ? { id, x: pad, y: y + h + gap, w: widthInside, h: panelHeight - h - gap }
    : { id, x: pad + i * (w + gap), y, w, h });
  return { cards, rollH: y - gap };
}
