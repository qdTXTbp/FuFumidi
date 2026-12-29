import { abortError } from './engraver.js';

// Verovio outlines SMuFL symbols as paths. Text uses local system serif
// faces only. Do not fetch a font or redistribute one with a rendered video.
function available(source, signal) {
  if (signal.aborted) return Promise.reject(abortError());
  if (typeof FontFace !== 'function') return Promise.resolve(false);
  return new Promise((resolve, reject) => {
    function finish(ok) {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (signal.aborted) reject(abortError()); else resolve(ok);
    }
    const timer = setTimeout(() => finish(false), 1500);
    const cancel = () => finish(false);
    signal.addEventListener('abort', cancel, { once:true });
    try {
      // Probe local names or the bundled engraver's inline font only. No
      // document-level font registrations survive a cancelled render.
      new FontFace('FuScoreProbe', source).load().then(() => finish(true), () => finish(false));
    } catch { finish(false); }
  });
}

function* localFamilies() {
  for (const name of ['Times New Roman','Noto Serif']) {
    try { if (globalThis.document?.fonts?.check('16px "' + name + '"')) yield name; }
    catch { break; }
  }
}

// Preserve the synchronous preference probe for existing callers.
export function localSerif(warn) {
  for (const name of localFamilies()) return "'" + name + "', serif";
  warn('SCORE_FONT_FALLBACK');
  return 'serif';
}

async function verifiedSerif(warn, signal) {
  for (const name of localFamilies()) {
    // FontFaceSet.check can report true for an entirely absent local family.
    if (await available('local("' + name + '")', signal)) return "'" + name + "', serif";
  }
  warn('SCORE_FONT_FALLBACK');
  return 'serif';
}

function decode(svg, signal) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svg], { type:'image/svg+xml;charset=utf-8' }));
    // Bounds a single silent image decoder, never the duration of a score.
    const timer = setTimeout(() => fail(new Error('SCORE_RASTER')), 30000);
    const clear = () => {
      clearTimeout(timer);
      img.onload = img.onerror = null;
      signal.removeEventListener('abort', cancel);
      URL.revokeObjectURL(url);
    };
    function fail(error) {
      clear();
      try { img.src = ''; } catch { /* URL already revoked. */ }
      reject(error);
    }
    function cancel() { fail(abortError()); }
    img.onload = () => { clear(); resolve(img); };
    img.onerror = () => { clear(); reject(new Error('SCORE_RASTER')); };
    signal.addEventListener('abort', cancel, { once:true });
    try { img.src = url; }
    catch { fail(new Error('SCORE_RASTER')); }
  });
}

// In older image decoders an embedded WOFF2 face can be unavailable. Preserve
// the beat unit in plain text rather than emitting an empty private-use box.
async function safeMetronome(svg, warn, fonts, signal) {
  if (!svg.includes('font-family="Leipzig"')) return svg;
  const face = /url\((data:application\/font-woff2?;(?:charset=[\w-]+;)?base64,[A-Za-z0-9+/=]+)\)/i.exec(svg);
  if (face && face[1].length <= 1024 * 1024) {
    fonts.music ??= await available('url(' + face[1] + ')', signal);
    if (fonts.music) return svg;
  }
  const units = { '\ueca2':'1', '\ueca3':'1/2', '\ueca5':'1/4', '\ueca7':'1/8', '\ueca9':'1/16', '\uecab':'1/32' };
  return svg.replace(/<tspan font-family="Leipzig" font-size="([\d.]+)px">([\ueca2-\uecab])((?:\s*\uecb7)*)<\/tspan>/g,
    (all, size, unit, dots) => {
      if (!units[unit]) return all;
      warn('SCORE_FONT_FALLBACK');
      return '<tspan font-size="' + Math.round(size * 0.52) + 'px">' +
        units[unit] + '.'.repeat(dots.replace(/\s/g, '').length) + '</tspan>';
    });
}

async function rasterize(svg, width, height, ink, fonts, signal, warn) {
  if (signal.aborted) throw abortError();
  // Only local glyph fragment references from the bundled engraver.
  if (!svg.startsWith('<svg ') || /<(?:image|script|foreignObject)\b|\bhref\s*=\s*["'](?!#)|@import|url\((?!#|data:application\/font-woff2?;)/i.test(svg)) {
    throw new Error('SCORE_RASTER');
  }
  fonts.serif ??= await verifiedSerif(warn, signal);
  const metronome = await safeMetronome(svg, warn, fonts, signal);
  if (signal.aborted) throw abortError();
  const source = metronome.replace(/^<svg /, '<svg width="' + width + '" height="' + height + '" fill="' + ink + '" ')
    .replaceAll('color="black"', 'color="' + ink + '"')
    // Some offscreen SVG decoders ignore embedded <style> blocks. Explicit
    // strokes preserve beams, bar lines, slurs and the five lines of a staff.
    .replace(/<(path|ellipse|polygon|polyline|rect)\b(?![^>]*\sstroke=)/g, '<$1 stroke="' + ink + '"')
    .replace(/font-family="(?:Times(?: New Roman)?(?:, serif)?|serif)"/g, 'font-family="' + fonts.serif + '"');
  const image = await decode(source, signal);
  if (signal.aborted) throw abortError();
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx || ctx.isContextLost?.()) throw new Error('SCORE_RASTER');
    ctx.drawImage(image, 0, 0, width, height);
    if (ctx.isContextLost?.()) throw new Error('SCORE_RASTER');
    return canvas;
  } catch {
    canvas.width = canvas.height = 0;
    throw signal.aborted ? abortError() : new Error('SCORE_RASTER');
  }
}

export function sheetCache(run, pages, plan, { signal, ink, budget, warn }) {
  const entries = new Map();
  const fonts = {};
  let bytes = 0, requested = [], job, decoding;
  const maxSheets = Math.min(pages.length, plan.mode === 'page' ? 1 : 3);
  // Tiny previews can fit thousands of canvases in the pixel budget, each
  // with its own context. Retain at most three viewports, including the live one.
  const maxEntries = maxSheets * 3;
  const limit = Math.floor(budget / maxSheets);
  function remove(id) {
    const entry = entries.get(id);
    if (!entry) return;
    entries.delete(id);
    bytes -= entry.size;
    entry.canvas.width = entry.canvas.height = 0;
  }
  signal.addEventListener('abort', () => {
    decoding?.controller.abort();
    for (const id of entries.keys()) remove(id);
  }, { once:true });
  function get(id) {
    const canvas = entries.get(id)?.canvas;
    if (!canvas) return;
    try {
      const ctx = canvas.getContext('2d');
      if (canvas.width && canvas.height && ctx && !ctx.isContextLost?.()) return canvas;
    } catch { /* Some discarded contexts throw instead of returning null. */ }
    remove(id);
  }
  async function fill() {
    let viewport;
    const loaded = new Set();
    while (!signal.aborted) {
      const id = requested.find(id => !get(id));
      if (!id) return;
      if (requested !== viewport) { viewport = requested; loaded.clear(); }
      // A device that loses every new backing store must not spin forever.
      if (loaded.has(id)) throw new Error('SCORE_RASTER');
      const page = pages[id - 1];
      const scale = Math.min(plan.pixels, Math.sqrt(limit / (4 * page.width * page.height)),
        8192 / page.width, 8192 / page.height);
      if (scale < plan.pixels * 0.999) warn('SCORE_RESOLUTION_LIMIT');
      const w = Math.max(1, Math.floor(page.width * scale)), h = Math.max(1, Math.floor(page.height * scale));
      const svg = await run('page', id);
      if (signal.aborted) throw abortError();
      if (!requested.includes(id)) continue;
      for (const key of entries.keys()) {
        if (entries.size < maxEntries && bytes + w * h * 4 <= budget) break;
        if (!requested.includes(key)) remove(key);
      }
      if (bytes + w * h * 4 > budget) throw new Error('SCORE_LIMIT');
      // Seeks within a visible page share its decode. Once offscreen, abort
      // only that image (including the font probe), leaving the layout live.
      const controller = new AbortController();
      decoding = { id, controller };
      let canvas;
      try {
        canvas = await rasterize(svg, w, h, ink, fonts, controller.signal, warn);
      } catch (error) {
        if (signal.aborted) throw abortError();
        if (controller.signal.aborted) continue;
        throw error;
      } finally { decoding = null; }
      if (signal.aborted || !requested.includes(id)) {
        canvas.width = canvas.height = 0;
        if (signal.aborted) throw abortError();
        continue;
      }
      const size = w * h * 4;
      entries.set(id, { canvas, size });
      bytes += size;
      loaded.add(id);
    }
    throw abortError();
  }
  async function preload(ids) {
    if (signal.aborted) throw abortError();
    if (ids.length > maxSheets || ids.some(id => !Number.isInteger(id) || !pages[id - 1])) {
      throw new Error('SCORE_LAYOUT');
    }
    requested = ids;
    if (decoding && !ids.includes(decoding.id)) decoding.controller.abort();
    for (const id of ids) {
      if (get(id)) {
        const entry = entries.get(id);
        entries.delete(id); entries.set(id, entry);
      }
    }
    while (requested === ids && !ids.every(id => get(id))) {
      // Rapid scrubbing retains a single decoding job and the newest viewport.
      if (!job) job = fill().finally(() => { job = null; });
      await job;
      if (signal.aborted) throw abortError();
    }
    if (signal.aborted) throw abortError();
    return ids.every(id => get(id));
  }
  return { preload, get, get bytes() { return bytes; }, get size() { return entries.size; } };
}
