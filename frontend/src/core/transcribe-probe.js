import { encodeWav } from './export_audio.js';
import { buildSong,parseMidi } from './midi.js';

// Three isolated strikes of one key, with known silence. No external audio,
// playback, library entry, shared user file, or dependency on a SoundFont.
export function calibrationClip(rate=44100) {
  const pcm=new Float32Array(4*rate);
  for (const onset of [0.25,1.5,2.75]) {
    for(let i=0;i<rate;i++) {
      const t=i/rate;
      const w=t*2*Math.PI*261.625565;
      const env=Math.min(t*200,1,(1-t)*18)*Math.exp(-2.7*t);
      pcm[Math.round(onset*rate)+i]=.46*env*(Math.sin(w)+.32*Math.sin(2*w)+.14*Math.sin(3*w)+.07*Math.sin(4*w));
    }
  }
  return encodeWav([pcm], rate, {bitDepth:16});
}

export async function probeTranscription(bridge,id) {
  const started=performance.now();
  const result=await bridge.reviewClip({id,model:'dettato',sampleRate:44100,wav:calibrationClip()});
  if (!result?.ok) return {ok:false,issue:result?.issue,canceled:result?.canceled};
  const song=buildSong(parseMidi(result.bytes,{strict:true}));
  const hits=song.tracks.flatMap(track=>track.notes).filter(n=>n.midi===60 && n.ch!==9 && n.end>n.start);
  const device=result.execution?.device;
  if (!device || ![.25,1.5,2.75].every(t=>hits.some(n=>Math.abs(song.baseSec(n.start)-t)<.12))) return {ok:false,issue:'NO_MATCH'};
  return {ok:true,execution:result.execution,notes:hits.length,ms:Math.round(performance.now()-started)};
}
