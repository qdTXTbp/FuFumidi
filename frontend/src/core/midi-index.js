import {visitWindow} from './event-window.js';

// Keys are immutable source arrays from the decoder. Replacing a track, switching
// a take or entering the editor creates new arrays. Nothing here owns the song.
const tracks=new WeakMap();
export function registerTrack(notes,derived){tracks.set(notes,derived);}
export function sourceIndex(notes){return tracks.get(notes);}
// An editable slice contains the same events at handoff. Preserve only its
// identity for derived roll views, never a stale playback tree or the old array.
const identities = new WeakMap();
export function noteContentKey(notes) {
  if (!notes) return notes;
  if (!identities.has(notes)) identities.set(notes, {});
  return identities.get(notes);
}
export function detachTrack(notes) {
  const copy = notes.slice();
  identities.set(copy, noteContentKey(notes));
  identities.delete(notes);
  tracks.delete(notes);
  return copy;
}

export function indexedWindow(notes,index,pedal,from,to,visit) {
  const held=pedal&&index.sustained;
  visitWindow(notes,held?index.pedalTree:index.tree,from,to,visit,held||null);
}
