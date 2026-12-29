import { sourceKey } from './creation-queue.js';

// Keep in sync with main/score.js picker filters. Validate a batch before any
// renderer-side read: the main process treats unknown extensions as MusicXML.
const raster = new Set('pdf png jpg jpeg gif webp bmp tif tiff ico ppm pgm avif'.split(' '));
const score = new Set(['xml','musicxml','mxl']);

export function scoreSelection(items) {
  const seen = new Set();
  const inputs = [];
  let kind = '';
  for (const input of items) {
    const path = input?.path;
    if (typeof path !== 'string' || !path || /[\0\r\n]/.test(path)) return {error:'path'};
    const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase();
    const next = raster.has(ext) ? 'raster' : score.has(ext) ? 'score' :
      ext === 'mid' || ext === 'midi' ? 'midi' : '';
    if (!next) return {error:'format'};
    if (kind && kind !== next) return {error:'mixed'};
    kind = next;
    const key = sourceKey(path);
    if (seen.has(key)) continue;
    seen.add(key);
    inputs.push(input);
  }
  return inputs.length ? {inputs, kind} : {error:'path'};
}
