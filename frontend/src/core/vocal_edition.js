// The file format retains the original engine identifier for score interchange.
export function vocalEngine(engine) {
  return engine === 'diffsinger' ? 'diffsinger' : 'utau';
}

// Keep source JSON and referenced media untouched. A pre-edition project may
// contain absolute paths to obsolete banks and checkpoints carrying the same
// data. Copy the score by whitelist, stripping clips associated with its voices.
export function importVocalScore(input) {
  if (!Array.isArray(input?.tracks)) return { json: input, migrated: false };
  const imported = new Set();
  const tracks = input.tracks.map(track => {
    if (!track || track.kind === 'audio') return track;
    if (track.vocalEdition === 2 && track.engine === 'diffsinger'
        && !/^fuform:/i.test(track.singer || '')) return track;
    imported.add(track.id);
    const { id, name, color, language, partStarts } = track;
    const notes = Array.isArray(track.notes) ? track.notes.filter(Boolean).map(note => {
      const { id, startBeat, durBeat, pitch, lyric } = note;
      return { id, startBeat, durBeat, pitch, lyric };
    }) : [];
    return { id, name, color, language, partStarts, notes, kind: 'voice', engine: 'diffsinger', vocalEdition: 2 };
  });
  if (!imported.size) return { json: input, migrated: false };
  const json = { ...input, tracks, sampleNote: '' };
  if (Array.isArray(input.automationClips)) {
    json.automationClips = input.automationClips.filter(clip => !imported.has(clip?.trackId));
  }
  if (input.studio && typeof input.studio === 'object') {
    json.studio = { ...input.studio };
    delete json.studio.history;
  }
  return { json, migrated: true };
}

// A breath or an explicit part boundary separates two phrases. Cap very long
// legato passages for fast single-phrase auditions, without splitting a note.
export function vocalPhrases(notes, parts, seconds) {
  const ordered = [...notes].sort((a, b) => a.startBeat - b.startBeat);
  const boundaries = [...(parts || [])].sort((a, b) => a - b);
  const phrases = [];
  const breath = n => /^(?:AP|SP)$/.test(String(n?.lyric || '').trim());
  let current, p = 0;
  for (const note of ordered) {
    const start = note.startBeat;
    const boundary = boundaries[p] <= start;
    while (boundaries[p] <= start) p++;
    const prev = current?.notes.at(-1);
    const close = prev && Math.abs(prev.startBeat + prev.durBeat - start) < 1e-6;
    // Never strand a continuation or a trailing breath at the 8 s limit.
    const joins = close && !breath(prev) && (String(note.lyric || '').startsWith('+') || breath(note));
    if (!current || (!joins && (boundary || breath(prev) || seconds(start) - seconds(current.end) >= .35
        || seconds(start) - seconds(current.start) >= 8))) {
      current = { start, end: start, notes: [] };
      phrases.push(current);
    }
    current.notes.push(note);
    current.end = Math.max(current.end, start + note.durBeat);
  }
  return phrases;
}
