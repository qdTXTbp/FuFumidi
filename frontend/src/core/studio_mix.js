import { activeVoice } from './synth_voice.js';
import { arrangedMidiTracks } from './arrange_midi.js';
import { buildChannelState } from './midi.js';
import { readArrangeFromSong } from './arrange.js';

export function studioMixSource(song) {
  if (!song || song.includeMidi === false) return null;
  const state = readArrangeFromSong(song);
  const projected = state && state.tracks.length ? arrangedMidiTracks(song,state) : song.tracks;
  let lastTick = 0;
  const tracks = projected.map((part,index) => {
    const tr = song.tracks[index];
    const notes = part.notes.filter(n => !n.muted && n.end > n.start);
    for (const n of notes) lastTick = Math.max(lastTick,n.end);
    return { ...tr,...part,index,notes };
  });
  if (!lastTick) return null;
  const totalTicks = lastTick + song.tpb;
  return { ...song,tracks,chanStateAt:buildChannelState(tracks),totalTicks,totalSec:song.baseSec(totalTicks) };
}

// Keep one decoded instrumental. A lyric edit never invalidates the MIDI render.
let cached;
export async function studioMidiLane(song, rate, active) {
  if (!song || song.includeMidi === false) return null;
  const rev = song.studioRev;
  const voice = activeVoice();
  const {activeSf2Source} = await import('./sf2render.js');
  const soundfont = activeSf2Source();
  const changed = () => !active() || rev !== song.studioRev || voice !== activeVoice() || soundfont !== activeSf2Source();
  if (changed()) throw Error('MIDI_RENDER_CHANGED');
  if (cached && cached.id === song.studioId && cached.rev === rev && cached.rate === rate &&
      cached.voice === voice && cached.soundfont === soundfont) return cached.item;
  const source = studioMixSource(song);
  if (!source) return null;
  const checkCancelled = () => {
    if (changed()) throw Error('MIDI_RENDER_CHANGED');
  };
  if (!Number.isFinite(source.totalSec) || (source.totalSec + 2) * rate * 8 > 512 * 1024 * 1024)
    throw Error('MIDI_MIX_TOO_LONG');
  const {renderAudioBuffer} = await import('./midi_offline.js');
  checkCancelled();
  const buffer = await renderAudioBuffer(source,{rate,checkCancelled});
  checkCancelled();
  const item = { buffer,bus:'midi',label:song.name,trackId:'studio-midi-'+song.studioId };
  cached = { id:song.studioId,rev,rate,voice,soundfont,item };
  return item;
}
export function clearStudioMix() { cached = undefined; }
