// Recent successful exports, stored locally. This is a convenience log only:
// failing to read/write it must never affect an export or a project.
export const EXPORT_HISTORY_KEY = 'fufumidi_export_history_v1';
export const EXPORT_HISTORY_LIMIT = 30;
export const EXPORT_HISTORY_EVENT = 'fufumidi:export-history-changed';

function notifyChanged() {
  try { if (typeof window !== 'undefined') window.dispatchEvent(new Event(EXPORT_HISTORY_EVENT)); } catch (e) { /* optional */ }
}

function normalizeEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const name = String(entry.name || '').slice(0, 300);
  const path = String(entry.path || '').slice(0, 1200);
  if (!name && !path) return null;
  const kind = String(entry.kind || 'file').slice(0, 40);
  const at = Number(entry.at);
  return { at: Number.isFinite(at) ? at : Date.now(), name, path, kind };
}

export function loadExportHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem(EXPORT_HISTORY_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.map(normalizeEntry).filter(Boolean).slice(0, EXPORT_HISTORY_LIMIT);
  } catch (e) {
    return [];
  }
}

export function recordExport(entry) {
  const next = normalizeEntry(entry);
  if (!next) return loadExportHistory();
  const list = [next, ...loadExportHistory()].slice(0, EXPORT_HISTORY_LIMIT);
  try { localStorage.setItem(EXPORT_HISTORY_KEY, JSON.stringify(list)); } catch (e) { /* storage unavailable */ }
  notifyChanged();
  return list;
}

export function clearExportHistory() {
  try { localStorage.removeItem(EXPORT_HISTORY_KEY); } catch (e) { /* storage unavailable */ }
  notifyChanged();
}
