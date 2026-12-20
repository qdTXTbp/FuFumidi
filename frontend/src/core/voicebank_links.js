// Native projects store a path. USTX stores a singer name, scoped to a renderer.
export function bankPathKey(dir) {
  const path = String(dir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  return /^(?:[a-z]:|\/\/)/i.test(path) ? path.toLowerCase() : path;
}

const fold = name => String(name || '').trim().toLowerCase();
export const bankFolder = dir => String(dir || '').split(/[\\/]/).filter(Boolean).pop() || '';

export function bankKey(track) {
  return JSON.stringify([track.engine, bankPathKey(track.singer), track.singer ? '' : fold(track.singerName)]);
}

export function bankOptions(banks, engine) {
  const unique = new Map();
  for (const b of banks) {
    const key = bankPathKey(b.dir);
    if (b.engine === engine && key && !unique.has(key)) unique.set(key, b);
  }
  const names = new Set(), duplicates = new Set();
  for (const b of unique.values()) {
    if (names.has(fold(b.name))) duplicates.add(fold(b.name));
    names.add(fold(b.name));
  }
  return Array.from(unique.values(), b => ({
    ...b, label: duplicates.has(fold(b.name)) ? b.name + ' · ' + b.dir : b.name || bankFolder(b.dir),
  }));
}

export function bankMatches(banks, track) {
  const want = fold(track.singerName || bankFolder(track.singer));
  if (!want) return [];
  return bankOptions(banks, track.engine).filter(b => fold(b.name) === want || fold(bankFolder(b.dir)) === want);
}

export function brokenBank(track, links) {
  if (track.kind !== 'voice') return false;
  if (!track.singer) return !!fold(track.singerName);
  return ['missing', 'invalid', 'mismatch'].includes(links[bankKey(track)]?.status);
}

export function bankGroups(tracks, links, banks) {
  const groups = new Map();
  for (const track of tracks) {
    if (!brokenBank(track, links)) continue;
    const key = bankKey(track);
    if (!groups.has(key)) groups.set(key, {
      key, engine: track.engine, dir: track.singer, name: track.singerName || bankFolder(track.singer),
      status: track.singer ? links[key].status : 'unbound',
      choices: bankMatches(banks, track).filter(b => bankPathKey(b.dir) !== bankPathKey(track.singer)),
      tracks: [],
    });
    groups.get(key).tracks.push(track);
  }
  return [...groups.values()];
}
