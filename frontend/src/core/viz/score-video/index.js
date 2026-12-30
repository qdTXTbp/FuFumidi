import { parseMidi, buildSong } from '../../midi.js';
import { openEngraver, abortError } from './engraver.js';
import { engravingOptions, indexPage, scoreSource } from './layout.js';
import { scoreTimeline } from './timeline.js';
import { sheetCache } from './raster.js';
import { palettes, paint, projection } from './paint.js';

/**
 * The caller supplies original media seconds, including its tempo/mapping
 * correction. No animation loop, WebAudio state, or wall clock is used here.
 * For XML, use toMidi() for the matching expanded performance. For played
 * MIDI, always retain the original song/audio, including human timing.
 */
export async function prepareScoreVideo({
  song, xml, track, width = 1920, height = 1080, pixelRatio = 1, mode = 'horizontal',
  theme = 'paper', cacheBytes = 96 * 1024 * 1024, signal:external, onProgress,
} = {}) {
  if (external?.aborted) throw abortError();
  if (![width,height,pixelRatio,cacheBytes].every(n => Number.isFinite(n) && n > 0) ||
      !['horizontal','vertical','page'].includes(mode)) throw new Error('SCORE_CONFIG');
  const controller = new AbortController();
  const { signal } = controller;
  const pages = [], warnings = [];
  let time, cache, plan, run, expansion, performance, queued;
  const warn = code => { if (!warnings.includes(code)) warnings.push(code); };
  function check() { if (signal.aborted) throw abortError(); }
  function dispose() {
    external?.removeEventListener('abort', dispose);
    controller.abort();
    pages.length = 0;
    time = cache = plan = run = expansion = performance = queued = null;
  }
  external?.addEventListener('abort', dispose, { once:true });
  const colors = theme === 'night' ? palettes.night : palettes.paper;
  const budget = Math.floor(cacheBytes);
  function at(seconds) { check(); return time.at(seconds); }
  function preload(seconds) {
    // Consecutive frames share a job only when all visible sheets match.
    // The same primary page can straddle different seams while scrubbing.
    let ids;
    try { ids = plan.sheets(at(seconds)).map(slot => slot.page.number); }
    catch (err) { return Promise.reject(signal.aborted ? abortError() : err); }
    const key = ids.join(',');
    if (queued?.key === key) return queued.job;
    const job = cache.preload(ids).finally(() => {
      if (queued?.job === job) queued = null;
    });
    queued = { key, job };
    return job;
  }
  function draw(ctx, seconds, w = width, h = height) {
    if (signal.aborted || !ctx || ctx.isContextLost?.()) return false;
    return paint(ctx, w, h, plan, cache, colors, at(seconds), seconds, pages.length);
  }
  async function toMidi() {
    check();
    if (expansion) return expansion.slice();
    const encoded = await run('midi');
    check();
    const data = atob(encoded);
    if (!data.startsWith('MThd')) throw new Error('SCORE_TIMING');
    return Uint8Array.from(data, ch => ch.charCodeAt(0));
  }
  try {
    onProgress?.({ phase:'engrave', done:0, total:1 });
    check();
    const source = scoreSource(song, xml, track);
    run = await openEngraver(signal);
    check();
    const total = await run('load', { xml:source.xml, options:engravingOptions(mode, width, height) });
    if (!Number.isSafeInteger(total) || total < 1) throw new Error('SCORE_LAYOUT');
    if (total > 10000) throw new Error('SCORE_LIMIT');
    const timing = source.noteMap ? null : await run('time');
    if (timing) {
      // Millisecond timemap stamps round both up and down. Anchor the score
      // to the tempo track and PPQ of this exact expanded performance.
      expansion = await toMidi();
      const clock = buildSong(parseMidi(expansion));
      if (!clock.tracks.some(t => t.notes?.length)) throw new Error('SCORE_EMPTY');
      performance = clock;
      for (const event of timing) {
        if (Number.isFinite(event.qstamp)) event.seconds = clock.baseSec(Math.round(event.qstamp * clock.tpb));
      }
    }
    for (let n = 1; n <= total; ++n) {
      check();
      const svg = await run('page', n);
      check();
      pages.push(indexPage(svg, n));
      onProgress?.({ phase:'index', done:n, total });
    }
    check();
    // An external MusicXML score owns its expanded tempo track. A MIDI in
    // the library may still be selected while that external file is open.
    time = scoreTimeline(pages, source, performance || song, timing);
    plan = projection(mode, pages, width, height, pixelRatio);
    cache = sheetCache(run, pages, plan, { signal, ink:colors.ink, budget, warn });
    await preload(0);
    check();
    const info = {
      mode, pages:total, measures:time.measures, visits:time.count, duration:time.duration, warnings,
      cacheLimit:budget, get cacheBytes() { return cache?.bytes || 0; }, get cachedPages() { return cache?.size || 0; },
    };
    onProgress?.({ phase:'ready', done:total, total });
    check();
    return { info, at, preload, draw, toMidi, dispose, get performance() { return performance; } };
  } catch (err) {
    dispose();
    throw err;
  }
}
