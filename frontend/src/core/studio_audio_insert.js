import { nextTick } from 'vue';
import { createStudio, readStudio, studioDocument } from './studio_project.js';

// Promote a standalone vocal project without replacing its voices, tracks,
// undo stack, tempo changes or time signatures with a library song.
function fromVocals(singer, name) {
  const { song } = createStudio(singer.meta.title || name, 'MIDI');
  const doc = studioDocument(song);
  const tempo = [{ beat:0, bpm:singer.bpm || 120 }, ...(singer.tempoMap || []).filter(x=>x.beat>0)];
  doc.tempoMap = tempo.map(x=>({ tick:Math.round(x.beat*song.tpb), us:Math.round(60e6/x.bpm) }));
  if (singer.sigMap?.length) {
    const first = singer.sigMap[0].beat === 0 ? [] : [{ beat:0,num:4,den:4 }];
    doc.sigMap = [...first,...singer.sigMap].map(x=>({ tick:Math.round(x.beat*song.tpb),num:x.num,den:x.den }));
  }
  return readStudio(doc);
}

function attach(singer, source, name) {
  const occupied = singer.projectPath || singer.meta.title || singer.tracks.some(t=>t.kind==='audio'||t.notes?.length||t.singer);
  if (!source || occupied) {
    singer.studio = fromVocals(singer,name);
  } else {
    // Like StudioBar.linkCurrent, clone the MIDI. Keep a local reference
    // in this session only. Portable studio documents intentionally omit it.
    const session = readStudio(JSON.parse(JSON.stringify(studioDocument(source))));
    if (source.arrange?.audio && session.song.arrange) session.song.arrange.audio = { ...source.arrange.audio };
    singer.studio = session;
    if (!source.smpte) {
      singer.bpm = 60e6 / source.tempoMap[0].us;
      singer.tempoMap = source.tempoMap.map(p=>({beat:p.tick/source.tpb,bpm:60e6/p.us}));
      singer.sigMap = source.sigMap.map(p=>({beat:p.tick/source.tpb,num:p.num,den:p.den}));
    }
  }
  singer.studio.savedRev = -1;
  singer.meta.title ||= singer.studio.song.name;
}

// The caller probes the finished WAV and handles write protection/navigation.
// One addAudioTrack = one undo entry, including the position and lane role.
export async function insertStudioAudio(app,singer,{path,fileName,durationMs}={}) {
  if (typeof path !== 'string' || !path.trim() || !Number.isFinite(durationMs) || durationMs<=0) throw Error('INVALID_AUDIO');
  if (singer.busy) throw Error('STUDIO_BUSY');
  const name = fileName || path.split(/[\\/]/).pop() || 'audio.wav';
  const current = app.currentSong?.song;
  const sec = Math.max(0,Number(app.curSec)||0);
  const creating = !singer.studio;
  if (creating) attach(singer,current,name.replace(/\.[^.]+$/,'') || name);
  const song = singer.studio.song;
  // useStudioLink registers the newly attached song as a tab and selects
  // it on the next Vue tick. Reselecting the active tab resets its cursor.
  if (creating) await nextTick();
  if (app.currentSong?.song !== song) await app.selectSong(song.studioId);
  if (singer.busy || singer.studio?.song !== song || app.currentSong?.song !== song) throw Error('STUDIO_CHANGED');
  const at = Math.max(0,Math.min(song.totalSec,sec));
  const beat = song.secToTick(at)/song.tpb;
  if (!Number.isFinite(beat)) throw Error('INVALID_STUDIO');
  const id = singer.addAudioTrack(path,name,durationMs);
  const lane = singer.tracks.find(tr=>tr.id===id);
  lane.audioRole = 'audio';
  lane.audio.startBeat = beat;
  await nextTick();
  if (current!==song && app.currentSong?.song===song) app.seekSec(at);
  return id;
}
