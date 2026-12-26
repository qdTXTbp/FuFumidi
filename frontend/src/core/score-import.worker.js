import { readScore } from './score-container.js';
import { parseMusicXMLToSong, validateScoreMidi } from './musicxml.js';

self.onmessage = async ({data}) => {
  try {
    const source = await readScore(data.bytes);
    self.postMessage({progress:35});
    const song = parseMusicXMLToSong(source.xml, data.name);
    self.postMessage({progress:75});
    const bytes = validateScoreMidi(song);
    const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data.bytes)),
      x => x.toString(16).padStart(2,'0')).join('');
    const info = { fingerprint, encoding:source.encoding, container:source.root || 'XML',
      tracks:song.tracks.length, notes:song.tracks.reduce((n,tr)=>n+tr.notes.length,0),
      durationMs:Math.round(song.totalSec*1000), warnings:[...source.warnings,...song.importWarnings],
      instruments:song.tracks.map(tr=>({name:tr.name,channel:tr.ch,program:tr.program})),
      tempoMap:song.tempoMap, sigMap:song.sigMap, keySig:song.keySig };
    self.postMessage({bytes,info},[bytes.buffer]);
  } catch (e) { self.postMessage({error:String(e.message||e)}); }
};
