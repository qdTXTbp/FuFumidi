import { readStudioMidi } from './studio_midi_tracks.js';

self.onmessage = ({data}) => {
  try { self.postMessage(readStudioMidi(data)); }
  catch { self.postMessage(null); }
};
