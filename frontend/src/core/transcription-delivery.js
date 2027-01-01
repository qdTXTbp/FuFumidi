import { buildSong, parseMidi } from './midi.js';

// A receipt can be retried after restart. Never keep the score, audio or a
// second MIDI buffer in the queue. Validate the exact bytes we are importing.
export function checkOutput(raw, t = s => s) {
  if (!raw?.byteLength && !raw?.length) throw Error(t('转录结果文件不存在或为空'));
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const song = buildSong(parseMidi(bytes, { strict: true }));
  const edges = [];
  let tracks = 0, longNotes = 0, maxPoly = 0, active = 0;
  for (const tr of song.tracks) {
    if (tr.notes?.length) tracks++;
    for (const note of tr.notes || []) {
      if (!(note.end > note.start)) continue;
      if (song.baseSec(note.end) - song.baseSec(note.start) > 15) longNotes++;
      edges.push([note.start, 1], [note.end, -1]);
    }
  }
  if (!edges.length) throw Error(t('未识别出音符，请更换模型或调整阈值'));
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const [, delta] of edges) maxPoly = Math.max(maxPoly, active += delta);
  return {
    checkedMidi: { bytes, tracks: song.tracks.length, duration: song.totalSec },
    quality: { notes: edges.length / 2, tracks, sec: song.totalSec, longNotes, maxPoly },
  };
}

// Keep conflict suffixes produced by both the engine (_1) and OS dialogs (2).
export function withoutTakeMarker(path) {
  return path.replace(/_原演奏(?=(?:_\d+|[ _-]?\(\d+\))?\.midi?$)/i, '');
}

export async function deliverMidi(item, checked, app, library, t = s => s, takes=null) {
  const d = item.delivery;
  const leaf = String(item.out).replace(/^.*[\\/]/, '');
  // The library row represents both variants. Keep the real export paths in
  // the receipt, including conflict suffixes chosen by the filesystem.
  const name = d.policy === 'dual' && takes?.performance
    ? withoutTakeMarker(leaf) : leaf;
  const file = { name, bytes: checked.checkedMidi.bytes };
  const start = performance.now();
  d.pending = true;
  try {
    const existing=d.midiId&&app.midiSongs.find(m=>m.id===d.midiId);
    const ids = existing?[existing.id]:await app.importFiles([file], d.target, {
      background: true, keepPlaying: true, linkExisting: true, checkedMidi: checked.checkedMidi,
    });
    const midi = ids?.length && app.midiSongs.find(m => m.id === ids[0]);
    if (!midi) throw Error(t('转录结果尚未入库，请先载入校对'));
    d.midiId = midi.id;
    if(takes&&d.policy==='dual')await app.registerTakes(midi.id,d.id,d.primary,takes,d.files);
    if (item.recording) {
      item.receipt = library.rememberTranscription(item.recording, midi, {
        id: d.id, created: item.startedAt || Date.now(),
        engine: item.review?.engine, model: item.review?.model, take:d.primary,
      });
      if (!item.receipt) throw Error(t('音频曲库未能保存'));
    }
    d.pending = false;
  } finally {
    d.importMs = Math.round(performance.now() - start);
  }
}
