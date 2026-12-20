export const REGION_LIMIT = 48;
const round = seconds => Math.round(seconds * 100) / 100;
const modelId = id => typeof id === 'string' && id.length <= 100 && !!id.replace(/[ .]/g, '')
  && !/[\\/:\x00-\x1f]/.test(id);

// Validate a local draft independently of the installed model list. Missing models
// stay visible for reassignment instead of silently changing the performance.
export function regionSnapshot(rows, duration) {
  if (!Array.isArray(rows) || rows.length > REGION_LIMIT || !Number.isFinite(duration) || duration <= 0) return null;
  const clean = [];
  for (const row of rows) {
    if (!row) return null;
    const { start, end, model, harmony = '', transpose } = row;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > Math.min(86400, duration + .01)
        || end - start < .25 - 1e-8 || !modelId(model)
        || (harmony !== '' && (!modelId(harmony) || harmony === model))
        || !Number.isInteger(transpose) || Math.abs(transpose) > 24) return null;
    const { harmonyDb } = row;
    if (harmonyDb !== undefined && (!Number.isFinite(harmonyDb) || harmonyDb < -24 || harmonyDb > 0)) return null;
    clean.push({ start, end, model, harmony, transpose, ...(harmonyDb === undefined ? {} : { harmonyDb }) });
  }
  const sorted = [...clean].sort((a,b) => a.start - b.start);
  if (sorted.some((row,i) => i && row.start < sorted[i-1].end)) return null;
  return clean;
}

export function draftKey(hash) {
  return typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) ? 'fufumidi_cover_regions_v1:' + hash : '';
}

export function readDraft(text, duration) {
  try {
    if (!text || text.length > 65536) return null;
    const saved = JSON.parse(text);
    if (saved?.version !== 1 || saved.duration !== duration) return null;
    return regionSnapshot(saved.rows, duration);
  } catch { return null; }
}

// Only offer coverage of unassigned, audible passages. Leave a short breath on
// either side. Silence detected on a mixed song is not proof of a vocal boundary.
export function proposeRegions(duration, pauses, existing, minPause, model, transpose) {
  const manual = regionSnapshot(existing, duration);
  if (!manual || duration > 86400 || !Array.isArray(pauses) || !modelId(model)
      || !Number.isInteger(transpose) || Math.abs(transpose) > 24
      || !Number.isFinite(minPause) || minPause < .36) return [];
  const gaps = pauses.filter(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)
    && p[0] >= 0 && p[1] <= duration + .01 && p[1] - p[0] >= minPause - 1e-8);
  if (!gaps.length) return [];
  const avoid = [...manual, ...gaps.map(([start,end]) => ({
    start: start <= .12 ? 0 : round(start + .12),
    end: duration - end <= .12 ? duration : round(end - .12),
  }))].sort((a,b) => a.start - b.start);
  const candidates = [];
  let cursor = 0;
  for (const gap of [...avoid, {start: round(duration), end: duration}]) {
    if (gap.start - cursor >= .5) {
      candidates.push({ start: cursor, end: gap.start, model, harmony: '', transpose });
    }
    cursor = Math.max(cursor, gap.end);
  }
  return candidates.slice(0, REGION_LIMIT - manual.length);
}
