import { comparableTake } from './cover_takes.js';

export const versionSlots = ['out', 'dry', 'vocals', 'instrumental'];

function stampsOnly(stamp) {
  try {
    const rows = JSON.parse(stamp);
    if (!rows.length || rows.some(row => !row[1])) return [];
    return rows.map(row => row[1]);
  } catch { return []; }
}

// Only persist references and display metadata. Machine paths for models and
// output folders, permissions and inference options must never come from a take.
export function saveVersions(takes, selectedOutput, sourceStamp, diskStamp, stale) {
  if (!takes?.selected) return undefined;
  const selected = takes.selected;
  const index = Math.max(0, takes[selected].history.findIndex(row => row.out === selectedOutput));
  const versions = { selected, index, source: stampsOnly(diskStamp) };
  for (const mode of ['full', 'preview']) {
    versions[mode] = (takes[mode]?.history || []).map(item => {
      const info = item.info || {};
      const row = {
        start: info.preview_start ?? null, seconds: Number(info.seconds) || 0,
        singer: String(info.singer || ''), transpose: Number(info.transpose) || 0,
        f0Method: info.f0_method || '', linked: !stale && item.sourceStamp === sourceStamp,
        stamps: { ...item.stamps },
      };
      for (const field of versionSlots) if (item[field]) row[field] = item[field];
      return row;
    });
  }
  return versions;
}

export function restoreVersions(raw, audio, sourceStamp, diskStamp, missingSource) {
  if (!raw) return { takes: {}, selectedOutput: '' };
  const same = !missingSource && raw.source.length > 0 &&
    JSON.stringify(raw.source) === JSON.stringify(stampsOnly(diskStamp));
  const takes = { selected: raw.selected };
  for (const mode of ['full', 'preview']) {
    if (!raw[mode].length) continue;
    const history = raw[mode].map(row => {
      const current = same && row.linked;
      const item = {
        source: current ? audio : '', sourceStamp: current ? sourceStamp : '',
        stamps: { ...row.stamps }, missing: [...(row.missing || [])],
        info: { preview_start: row.start, seconds: row.seconds, singer: row.singer,
          transpose: row.transpose, f0_method: row.f0Method },
      };
      for (const field of versionSlots) if (row[field]) item[field] = row[field];
      return item;
    });
    takes[mode] = { history, current: history[0], previous: comparableTake(history, history[0]) };
  }
  return { takes, selectedOutput: raw.index ? takes[raw.selected].history[raw.index].out : '' };
}

export function playableVersion(take, obsolete) {
  const result = { ...take };
  for (const key of take.missing || []) delete result[key];
  if (obsolete) {
    delete result.source;
    delete result.vocals;
  }
  return result;
}

export function relinkVersion(takes, item, field, path) {
  if (!item?.missing?.includes(field) || !versionSlots.includes(field) || !path) return false;
  if ((field === 'out' || field === 'dry') && !/\.wav$/i.test(path)) return false;
  if (field === 'out' && ['full', 'preview'].some(mode => takes[mode]?.history.some(row =>
    row !== item && row.out.toLowerCase() === path.toLowerCase()))) return false;
  item[field] = path;
  delete item.stamps[field];
  item.missing = item.missing.filter(name => name !== field);
  return true;
}
