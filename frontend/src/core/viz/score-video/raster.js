import { abortError } from './engraver.js';

// Verovio outlines SMuFL symbols as paths. Text uses local system serif
// faces only. Do not fetch a font or redistribute one with a rendered video.
export function localSerif(warn) {
  try {
    const fonts = globalThis.document?.fonts;
    if (fonts?.check('16px "Times New Roman"')) return "'Times New Roman', serif";
    if (fonts?.check('16px "Noto Serif"')) return "'Noto Serif', serif";
  } catch { /* A disabled font service still allows a generic system face. */ }
  warn('SCORE_FONT_FALLBACK');
  return 'serif';
}

function decode(svg, signal) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svg], { type:'image/svg+xml;charset=utf-8' }));
    const clear = () => {
      img.onload = img.onerror = null;
      signal.removeEventListener('abort', cancel);
      URL.revokeObjectURL(url);
    };
    function cancel() { clear(); img.src = ''; reject(abortError()); }
    img.onload = () => { clear(); resolve(img); };
    img.onerror = () => { clear(); reject(new Error('SCORE_RASTER')); };
    signal.addEventListener('abort', cancel, { once:true });
    try { img.src = url; }
    catch (error) { clear(); reject(error); }
  });
}

// In older image decoders an embedded WOFF2 face can be unavailable. Preserve
// the beat unit in plain text rather than emitting an empty private-use box.
function safeMetronome(svg, warn) {
  if (typeof FontFace === 'function' && svg.includes('data:application/font-woff')) return svg;
  const units = { '\ueca2':'1', '\ueca3':'1/2', '\ueca5':'1/4', '\ueca7':'1/8', '\ueca9':'1/16', '\uecab':'1/32' };
  return svg.replace(/<tspan font-family="Leipzig" font-size="([\d.]+)px">([\ueca2-\uecab])((?:\s*\uecb7)*)<\/tspan>/g,
    (all, size, unit, dots) => {
      if (!units[unit]) return all;
      warn('SCORE_FONT_FALLBACK');
      return '<tspan font-size="' + Math.round(size * 0.52) + 'px">' +
        units[unit] + '.'.repeat(dots.replace(/\s/g, '').length) + '</tspan>';
    });
}

async function rasterize(svg, width, height, ink, font, signal, warn) {
  if (signal.aborted) throw abortError();
  // Only local glyph fragment references from the bundled engraver.
  if (!svg.startsWith('<svg ') || /<(?:image|script|foreignObject)\b|\bhref\s*=\s*["'](?!#)|@import/i.test(svg)) {
    throw new Error('SCORE_RASTER');
  }
  const source = safeMetronome(svg, warn).replace(/^<svg /, '<svg width="' + width + '" height="' + height + '" fill="' + ink + '" ')
    .replaceAll('color="black"', 'color="' + ink + '"')
    // Some offscreen SVG decoders ignore embedded <style> blocks. Explicit
    // strokes preserve beams, bar lines, slurs and the five lines of a staff.
    .replace(/<(path|ellipse|polygon|polyline|rect)\b(?![^>]*\sstroke=)/g, '<$1 stroke="' + ink + '"')
    .replace(/font-family="(?:Times(?: New Roman)?(?:, serif)?|serif)"/g, 'font-family="' + font + '"');
  const image = await decode(source, signal);
  if (signal.aborted) throw abortError();
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx || ctx.isContextLost?.()) throw new Error('SCORE_RASTER');
  ctx.drawImage(image, 0, 0, width, height);
  return canvas;
}

export function sheetCache(run, pages, plan, { signal, ink, budget, warn }) {
  const entries = new Map();
  const font = localSerif(warn);
  let bytes = 0, requested = [], job;
  const maxSheets = Math.min(pages.length, plan.mode === 'page' ? 1 : 3);
  const limit = Math.floor(budget / maxSheets);
  function remove(id) {
    const canvas = entries.get(id);
    if (!canvas) return;
    entries.delete(id);
    bytes -= canvas.width * canvas.height * 4;
    canvas.width = canvas.height = 0;
  }
  signal.addEventListener('abort', () => {
    for (const id of entries.keys()) remove(id);
  }, { once:true });
  function get(id) {
    const canvas = entries.get(id);
    if (canvas?.getContext('2d')?.isContextLost?.()) { remove(id); return; }
    return canvas;
  }
  async function fill() {
    while (!signal.aborted) {
      const id = requested.find(id => !get(id));
      if (!id) return;
      const page = pages[id - 1];
      const scale = Math.min(plan.pixels, Math.sqrt(limit / (4 * page.width * page.height)),
        8192 / page.width, 8192 / page.height);
      if (scale < plan.pixels * 0.999) warn('SCORE_RESOLUTION_LIMIT');
      const w = Math.max(1, Math.floor(page.width * scale)), h = Math.max(1, Math.floor(page.height * scale));
      const svg = await run('page', id);
      if (!requested.includes(id)) continue;
      for (const key of entries.keys()) {
        if (bytes + w * h * 4 <= budget) break;
        if (!requested.includes(key)) remove(key);
      }
      if (bytes + w * h * 4 > budget) throw new Error('SCORE_LIMIT');
      const canvas = await rasterize(svg, w, h, ink, font, signal, warn);
      if (signal.aborted) { canvas.width = canvas.height = 0; throw abortError(); }
      entries.set(id, canvas);
      bytes += w * h * 4;
    }
    throw abortError();
  }
  async function preload(ids) {
    if (signal.aborted) throw abortError();
    requested = ids;
    for (const id of ids) {
      const canvas = get(id);
      if (canvas) { entries.delete(id); entries.set(id, canvas); }
    }
    if (!ids.every(id => get(id))) {
      // Rapid scrubbing retains a single decoding job and the newest viewport.
      if (!job) job = fill().finally(() => { job = null; });
      await job;
    }
    if (signal.aborted) throw abortError();
    return ids.every(id => get(id));
  }
  return { preload, get, get bytes() { return bytes; }, get size() { return entries.size; } };
}
