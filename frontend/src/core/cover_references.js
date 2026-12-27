import { localAudioURL } from './cover_timeline.js';

// Keys stay within local storage. A bookmark is never copied to the cover
// payload, output manifest or project when sharing a take.
export const referenceLimit = 12;
export function referenceId(row) {
  if (!row) return '';
  const normalized = row.path.replaceAll('\\','/');
  const path = /^[a-z]:/i.test(normalized) ? normalized.toLowerCase() : normalized;
  return JSON.stringify([path, row.start, row.end]);
}

export function referencesFrom(saved) {
  // Old profiles contain a list of whole recordings, with no selection.
  const source = Array.isArray(saved) ? saved : saved?.items;
  const items = [];
  const seen = new Set();
  if (Array.isArray(source)) {
    for (const row of source) {
      if (!localAudioURL(row?.path) || typeof row.label !== 'string') continue;
      const record = {path:row.path, label:row.label.slice(0,96)};
      if (row.start != null || row.end != null) {
        if (!(Number.isFinite(row.start) && Number.isFinite(row.end) && row.start >= 0 &&
              row.end - row.start >= .1 - 1e-8 && row.end - row.start <= 15 + 1e-8)) continue;
        Object.assign(record, {start:row.start, end:row.end});
      }
      const key = referenceId(record);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(record);
      if (items.length === referenceLimit) break;
    }
  }
  return {items, active:seen.has(saved?.active) ? saved.active : referenceId(items[0])};
}

export function searchVoices(singers, query, pinned) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return singers.filter(model => {
    const target = [model.name, model.id, model.arch, model.note].join(' ').toLowerCase();
    return terms.every(term => target.includes(term));
  }).sort((a,b) => Number(b.ready) - Number(a.ready) || Number(pinned.includes(b.id)) - Number(pinned.includes(a.id)));
}
