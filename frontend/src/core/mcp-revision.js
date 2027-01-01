import { shallowRef, toRaw, triggerRef } from 'vue';

// A library MIDI has no studioRev. Studio revisions also start at the same
// number in different projects. Give clients a per-document token, held only
// in memory. Never persist it in a MIDI, a project or the undo stack.
const tokens = new WeakMap();
const observers = new WeakMap();

// Large readers can track edits without subscribing to every individual note.
// A reader is optional and never keeps the MIDI alive after leaving a project.
export function observeDocumentRevision(song) {
  const raw = toRaw(song);
  if (!observers.has(raw)) observers.set(raw, shallowRef(null));
  void observers.get(raw).value;
  return documentRevision(song);
}
let serial = Date.now();

export function documentRevision(song) {
  if (!song || typeof song !== 'object') return null;
  const raw = toRaw(song);
  let entry = tokens.get(raw);
  if (!entry || entry.studioRev !== raw.studioRev) {
    entry = { studioRev:raw.studioRev, token:++serial };
    tokens.set(raw,entry);
  }
  return entry.token;
}

// Called by the piano roll for local edits, imports, undo/redo and AI edits.
// No token is allocated until a client actually reads the document.
export function invalidateDocument(song) {
  if (!song) return;
  const raw = toRaw(song);
  tokens.delete(raw);
  const observer = observers.get(raw);
  if (observer) triggerRef(observer);
}
