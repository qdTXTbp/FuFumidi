// GM channel 10. MIDI keys are zero based, MusicXML midi-unpitched is one based.
// https://www.w3.org/2021/06/musicxml40/tutorial/percussion/
const names = [
  'Acoustic Bass Drum', 'Bass Drum 1', 'Side Stick', 'Acoustic Snare', 'Hand Clap',
  'Electric Snare', 'Low Floor Tom', 'Closed Hi-Hat', 'High Floor Tom', 'Pedal Hi-Hat',
  'Low Tom', 'Open Hi-Hat', 'Low-Mid Tom', 'Hi-Mid Tom', 'Crash Cymbal 1',
  'High Tom', 'Ride Cymbal 1', 'Chinese Cymbal', 'Ride Bell', 'Tambourine',
  'Splash Cymbal', 'Cowbell', 'Crash Cymbal 2', 'Vibraslap', 'Ride Cymbal 2',
  'Hi Bongo', 'Low Bongo', 'Mute Hi Conga', 'Open Hi Conga', 'Low Conga',
  'High Timbale', 'Low Timbale', 'High Agogo', 'Low Agogo', 'Cabasa',
  'Maracas', 'Short Whistle', 'Long Whistle', 'Short Guiro', 'Long Guiro',
  'Claves', 'Hi Wood Block', 'Low Wood Block', 'Mute Cuica', 'Open Cuica',
  'Mute Triangle', 'Open Triangle',
];
export const DRUM_NAMES = Object.freeze(Object.fromEntries(names.map((name, i) => [35 + i, name])));

// Staff position is independent from the sounding key. Keep non-GM samples
// on the middle line with their exact playback key in the part list.
const positions = {
  35:'F4',36:'F4',37:'C5',38:'C5',39:'D5',40:'C5',41:'G4',42:'G5',43:'A4',
  44:'D4',45:'B4',46:'G5',47:'D5',48:'E5',49:'A5',50:'F5',51:'F5',52:'A5',
  53:'F5',54:'E5',55:'A5',56:'D5',57:'A5',59:'F5',
};
const crosses = new Set([37,42,44,46,49,51,52,53,54,55,57,59]);

export function percussionInstruments(notes, part) {
  const keys = [...new Set(notes.map(n => n.midi))].sort((a,b) => a-b);
  if (keys.some(key => !Number.isInteger(key) || key < 0 || key > 127)) throw new RangeError('MIDI percussion key');
  const ids = new Map(keys.map(key => [key, 'P' + part + '-I' + (key + 1)]));
  // All score-instruments precede all midi-instruments in the score-part.
  const instruments = keys.map(key => '<score-instrument id="' + ids.get(key) + '"><instrument-name>'
    + (DRUM_NAMES[key] || ('Drum ' + key)) + '</instrument-name></score-instrument>').join('');
  const bindings = keys.map(key => '<midi-instrument id="' + ids.get(key) + '"><midi-channel>10</midi-channel>'
    + '<midi-unpitched>' + (key + 1) + '</midi-unpitched></midi-instrument>').join('');
  return { ids, xml: instruments + bindings };
}

export function percussionNote(key, ids) {
  const [step, octave] = positions[key] || 'B4';
  return {
    position: '<unpitched><display-step>' + step + '</display-step><display-octave>' + octave + '</display-octave></unpitched>',
    instrument: ids ? '<instrument id="' + ids.get(key) + '"/>' : '',
    head: crosses.has(key) ? '<notehead>x</notehead>' : '',
  };
}
