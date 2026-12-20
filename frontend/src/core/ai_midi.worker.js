import {prepareAiMidi} from './ai_midi.js';

// The main window only needs the marked SMF and library summary. The decoded
// event graph stays here and is released between entries of a serial batch.
self.onmessage=({data})=>{
  try {
    const output=prepareAiMidi(data);
    self.postMessage(output,[output.bytes.buffer]);
  } catch {
    self.postMessage(null);
  }
};
