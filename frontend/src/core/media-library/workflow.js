import {versionOf} from './pairing.js';

// Only a full recording has a one-to-one correspondence with a file. A CUE
// track starting at 0 is still a clip, even if the final endpoint is implicit.
export const isClip = row => row?.startSec != null || row?.endSec != null;

// A grant is retained by the format queue only. Other local tools receive a
// checked path, never a media URL, Blob or a copy of the source audio.
export async function acquireRecording(api,row) {
  if(!api?.library || !api.release || !row?.id || row.legacy || !versionOf(row) || isClip(row))
    throw Error('AUDIO_INVALID');
  const input=await api.library(row.id);
  const file=input?.files?.[0];
  if(!input?.ok || !file?.id || !file.path || input.sourceVersion!==versionOf(row)) {
    if(file?.id)await api.release([file.id]);
    throw Error(input?.error==='changed'||file?'AUDIO_CHANGED':'AUDIO_RELOCATE');
  }
  return input;
}

export async function recordingForTool(api,row) {
  const input=await acquireRecording(api,row);
  const file=input.files[0];
  await api.release([file.id]);
  return {
    audioId:row.id,audioVersion:input.sourceVersion,path:file.path,name:file.name,
    duration:Number(row.duration)||0,channels:row.channels,sampleRate:row.sampleRate,
  };
}

// app.importFiles returns no id for a duplicate in "All songs". Use the same
// full-byte fingerprint as the library and never associate by filename alone.
export function importedMidi(songs,ids,file) {
  if(ids?.length)return songs.find(m=>m.kind!=='audio' && m.id===ids[0]);
  if(!file.bytes?.byteLength)return;
  const bytes=file.bytes instanceof Uint8Array?file.bytes:new Uint8Array(file.bytes);
  const title=file.name.replace(/\.(mid|midi|kar|rmi)$/i,'').trim().toLowerCase();
  let h=0x811c9dc5;
  for(const byte of bytes)h=Math.imul(h^byte,0x01000193)>>>0;
  const fp=[title,bytes.length,h.toString(16)].join('|');
  return songs.find(m=>m.kind!=='audio'&&m.meta?.fp===fp);
}

// Keep provenance separate from user-enabled associations. Saving a result
// never turns on MIDI playback or reassigns a purpose from an existing score.
export function transcriptionRecord(previous,source,midi,task) {
  if(!source?.audioId || !source.audioVersion || !midi?.id || midi.kind==='audio' ||
    !versionOf(midi) || !task?.id)throw Error('AUDIO_INVALID');
  let version=1;
  for(const r of previous) {
    if(r.taskId===task.id)return r;
    if(r.audioId===source.audioId)version=Math.max(version,r.version+1);
  }
  return {
    audioId:source.audioId,audioVersion:source.audioVersion,midiId:midi.id,midiVersion:versionOf(midi),
    version,source:'transcription',...(task.take?{take:task.take}:{}),taskId:task.id,created:task.created,engine:task.engine,model:task.model,
  };
}

export function currentResult(result,audio,midi) {
  return Boolean(result && audio && midi && midi.kind!=='audio' &&
    result.audioId===audio.id && result.midiId===midi.id &&
    result.audioVersion===versionOf(audio) && result.midiVersion===versionOf(midi));
}

// Prefer a verified source over a filename suggestion. Multiple transcriptions
// of the same recording remain selectable and require a version choice.
export function transcriptionCandidates(records,audioById,midis,siblings) {
  if(!records?.length)return siblings;
  const midiById=new Map(midis.map(m=>[m.id,m]));
  const pairs=[],seen=new Set(),counts=new Map();
  for(const r of records) {
    const key=JSON.stringify([r.audioId,r.midiId]);
    if(seen.has(key))continue;
    seen.add(key);
    if(!currentResult(r,audioById.get(r.audioId),midiById.get(r.midiId)))continue;
    pairs.push({audioId:r.audioId,midiId:r.midiId,taskId:r.taskId,source:r.source,status:'candidate'});
  }
  for(const s of siblings)if(!seen.has(JSON.stringify([s.audioId,s.midiId])))pairs.push(s);
  for(const r of pairs)counts.set(r.audioId,(counts.get(r.audioId)||0)+1);
  return pairs.map(r=>({...r,ambiguous:r.ambiguous||counts.get(r.audioId)>1}));
}
