import { encodeMidi } from './midi.js';

function signature(bytes) {
  let h = 0x811c9dc5;
  for (const b of bytes) h = Math.imul(h ^ b, 0x01000193);
  return (h >>> 0).toString(16) + ':' + bytes.length;
}

// For large, unchanged arrangements the 4-second dirty check must not
// allocate and sort millions of note-on/off objects on the UI thread.
// Keep the real encoder for every non-note event (tempo, lyrics, CC, PC,
// keyswitches, track names, etc.) and hash the actual emitted note fields.
// This is a transient dirty check only. All saved bytes still use encodeMidi.
// The caller consumes bytes() synchronously, before crossing any await.
export function midiDraft(tracks, options) {
  const count = tracks.reduce((sum, tr) => sum + (tr.notes?.length || 0), 0);
  if (count >= 16384) {
    let metadata;
    try {
      metadata = encodeMidi(tracks.map(tr => ({ ...tr, notes: [] })), options);
    } catch {
      // Removing the notes can itself create a delta beyond the VLQ limit.
      // In that case compare the original full encoding below.
    }
    if (metadata) {
      let a = 0x811c9dc5, b = 0x9e3779b9;
      function mix(value) {
        a = Math.imul(a ^ value, 0x01000193);
        b = Math.imul(b ^ (value >>> 16) ^ a, 0x85ebca6b);
      }
      for (const tr of tracks) {
        mix(tr.notes?.length || 0);
        for (const n of tr.notes || []) {
          if (n?.midi == null) { mix(-1); continue; }
          const ch = (n.ch ?? tr.ch ?? 0) & 15;
          const vel = Math.max(1, Math.min(127, n.vel ?? 100));
          const staff = options.preserveScoreStaff && (n.staff === 1 || n.staff === 2) ? n.staff : 0;
          mix((n.midi & 127) | (ch << 7) | (vel << 11) | (staff << 18));
          const start = Math.max(0, Math.round(n.start) || 0);
          const end = Math.max(0, Math.round(n.end) || 0);
          mix(start); mix(end);
          if (start > 0xffffffff || end > 0xffffffff) { mix(start / 0x100000000); mix(end / 0x100000000); }
        }
      }
      const hash = ['large', signature(metadata), count, a >>> 0, b >>> 0].join(':');
      return { hash, bytes: () => encodeMidi(tracks, options) };
    }
  }
  const bytes = encodeMidi(tracks, options);
  return { hash: signature(bytes), bytes: () => bytes };
}
