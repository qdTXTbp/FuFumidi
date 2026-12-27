// Voice paths are edition-specific. Formant IDs never identify a file on disk.
export const FORMANT_BANKS = Object.freeze([
  { dir: 'fuform:dew', name: '晨露', language: 'zh', tone: '轻柔气声', range: 'C4–G5' },
  { dir: 'fuform:reed', name: '青苇', language: 'zh', tone: '明亮厚实', range: 'G2–E4' },
  { dir: 'fuform:silk', name: '绫音', language: 'ja', tone: '清透细腻', range: 'A3–E5' },
]);

export function vocalEngine(engine) {
  return engine === 'diffsinger' || engine === 'formant' ? engine : 'utau';
}

export function rendererFor(id) {
  return id === 'WORLDLINE-R' ? id : 'CLASSIC';
}

// Keep source JSON and referenced media untouched. A pre-edition project may
// contain absolute paths to obsolete banks and checkpoints carrying the same
// data. Copy the score by whitelist, stripping clips associated with its voices.
export function importVocalScore(input) {
  if (!Array.isArray(input?.tracks)) return { json: input, migrated: false };
  const imported = new Set();
  const tracks = input.tracks.map(track => {
    if (!track || track.kind === 'audio' || track.vocalEdition === 2) return track;
    imported.add(track.id);
    const { id, name, color, language, partStarts } = track;
    const notes = Array.isArray(track.notes) ? track.notes.filter(Boolean).map(note => {
      const { id, startBeat, durBeat, pitch, lyric } = note;
      return { id, startBeat, durBeat, pitch, lyric };
    }) : [];
    return { id, name, color, language, partStarts, notes, kind: 'voice', engine: 'formant', vocalEdition: 2 };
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
  let current, p = 0;
  for (const note of ordered) {
    const start = note.startBeat;
    const boundary = boundaries[p] <= start;
    while (boundaries[p] <= start) p++;
    if (!current || boundary || seconds(start) - seconds(current.end) >= .35
        || seconds(start) - seconds(current.start) >= 8) {
      current = { start, end: start, notes: [] };
      phrases.push(current);
    }
    current.notes.push(note);
    current.end = Math.max(current.end, start + note.durBeat);
  }
  return phrases;
}
