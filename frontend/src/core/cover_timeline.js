// One clock, always in original-file seconds. A generated excerpt starts
// at its own sample zero even when the selection starts halfway into a song.
export function timelineSources({ recording, lead, backing, duration, result, previous, obsolete }) {
  const take = obsolete ? {} : result || {};
  const origin = Number(take.info?.preview_start) || 0;
  const total = Number(duration) || 0;
  const clip = Number(take.info?.seconds) || Math.max(0, total - origin);
  const master = recording || take.source;
  const source = (id, path) => ({ id, path, start: 0, end: total, offset: 0 });
  const rendered = (id, path, length = clip) => ({
    id, path, start: origin, end: Math.min(total || Infinity, origin + length), offset: -origin,
  });
  const tracks = [
    source('source', master),
    lead ? source('vocals', lead) : rendered('vocals', take.vocals),
    rendered('dry', take.dry || (!take.instrumental && take.out)),
    backing ? source('instrumental', backing) : rendered('instrumental', take.instrumental),
    rendered('out', take.dry !== take.out || take.instrumental ? take.out : null),
    rendered('previous', !obsolete && previous?.out, Number(previous?.info?.seconds) || clip),
  ];
  return tracks.filter(track => track.path && (track.id !== 'vocals' || track.path !== master));
}

// Comparing a different excerpt with the original would sound plausible
// but use a different part of the song. Allow one frame of codec rounding.
export function phraseSource(sources, range, converted = false) {
  if (!range || !(range.end > range.start)) return null;
  for (const id of converted ? ['dry','out'] : ['vocals','source']) {
    const track = sources.find(s => s.id === id && s.start <= range.start+.01 && s.end >= range.end-.01);
    if (track) return track;
  }
  return null;
}

export function playableRegion(source, range) {
  const lo = source?.start || 0;
  const hi = source?.end || range.end;
  const start = Math.max(lo, range.start), end = Math.min(hi, range.end);
  // A previous phrase can remain marked after choosing a different take.
  return end > start ? {start, end} : {start: lo, end: hi};
}

export function phraseRange(first, last, duration) {
  if (![first, last, duration].every(Number.isFinite) || duration <= 0) return null;
  const bound = t => Math.max(0, Math.min(duration, Math.round(t * 100) / 100));
  const start = bound(Math.min(first, last)), end = bound(Math.max(first, last));
  return { start, end: end - start >= .1 - 1e-8 ? end : start };
}

export function localAudioURL(path) {
  // Never play a network URL supplied by a project file or a stored bookmark.
  if (typeof path !== 'string' || !/^(?:[a-z]:[\\/]|\/(?![\\/]))/i.test(path) || /[\x00-\x1f]/.test(path)) return '';
  if (typeof path.isWellFormed === 'function' && !path.isWellFormed()) return '';
  const url = new URL('file:///');
  url.pathname = path.replaceAll('\\', '/').split('/').map((p, i) =>
    i === 0 && /^[A-Za-z]:$/.test(p) ? p : encodeURIComponent(p)).join('/');
  return url.href;
}

const pending = new Map();
export function probeWave(path) {
  if (!path) return Promise.resolve(null);
  // Share a single in-flight probe with the phrase editor. Avoid caching a
  // resolved waveform by filename because users can overwrite that file.
  if (!pending.has(path)) {
    const job = Promise.resolve().then(() => window.fuBridge.audioDuration(path, true))
      .then(r => r?.ok && r.seconds > 0 ? r : null, () => null)
      .finally(() => pending.delete(path));
    pending.set(path, job);
  }
  return pending.get(path);
}

export function peakPath(peaks) {
  if (!Array.isArray(peaks) || !peaks.length) return '';
  const lines = [];
  for (let i = 0; i < peaks.length; i++) {
    const amp = Math.round(47 * Math.sqrt(Math.max(0, Math.min(1, Number(peaks[i]) || 0))));
    if (amp > 0) lines.push('M' + i + ' ' + (50 - amp) + 'v' + (amp * 2));
  }
  return lines.join(' ');
}

// Match edits to rendered phrases without invalidating the entire conversion
// when only levels or reverb changed.
export function changedRegions(voice, rows, mix, rendered) {
  if (!rendered) return { base: false, changed: [], mix: false };
  const base = rendered.voice !== voice;
  const before = new Set(rendered.rows);
  const current = rows.map(row => JSON.stringify(row));
  const changed = current.map((row, i) => base || !before.has(row) ? i : -1).filter(i => i >= 0);
  return {
    base: base || changed.length > 0 || before.size !== current.length,
    changed, mix: rendered.mix !== mix,
  };
}
