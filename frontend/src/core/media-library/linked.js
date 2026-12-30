import {computed,shallowRef,watch} from 'vue';
import {useAppStore,cachedSongBytes,libraryAudioElement,fingerprintMatches} from '../../stores/app';
import {useListening} from '../../stores/listening.js';
import {buildSong,parseMidi} from '../midi.js';
import {linkedClock,resolveAssociation,versionOf} from './pairing.js';

// All media views read the same saved revision without selecting it or
// starting a second player. The archive is authoritative when available.
// A renamed source can match by size and hash, never by display label alone.
export async function readLinkedBytes(item) {
  if(!item?.id || item.kind==='audio')throw Error('linkChanged');
  const version=versionOf(item),path=item.meta?.path;
  let bytes=await cachedSongBytes(item);
  if(!bytes?.byteLength && path){
    bytes=await window.fuBridge?.readBinary(path,64*1024*1024);
    if(path!==item.meta?.path)throw Error('linkChanged');
  }
  if(version!==versionOf(item))throw Error('linkChanged');
  if(!bytes?.byteLength)return null;
  const view=new Uint8Array(bytes.buffer||bytes,bytes.byteOffset||0,bytes.byteLength);
  if(!fingerprintMatches(version,item.name,view))throw Error('linkChanged');
  return view;
}

export async function readMidiReference(item) {
  const bytes=await readLinkedBytes(item);
  if(bytes)return buildSong(parseMidi(bytes),{name:item.name});
  if(item.song?.secToTick)return item.song;
  throw Error('MIDI_REFERENCE');
}

export function useLinked(purpose='viz') {
  const audio=useListening(),app=useAppStore();
  const choice=computed(()=>resolveAssociation(audio.links,audio.current,app.midiSongs,purpose));
  const clock=shallowRef(null),problem=shallowRef('');
  watch(choice,async(result,old,clean)=>{
    const {status,midi,record}=result;
    let active=true;
    clean(()=>{active=false;});
    if(status!=='confirmed'){
      clock.value=null;problem.value=status==='absent'?'':status;return;
    }
    if(clock.value?.record===record && old?.midi===midi){
      // Metadata can finish after the MIDI was read. Bound subsequent
      // lookups to the actual recording without reopening the reference.
      const duration=audio.current?.duration || record.audioDuration;
      if(clock.value.map.audioDuration!==duration){
        try{clock.value=linkedClock(record,clock.value.song,duration);}
        catch{clock.value=null;problem.value='invalid';}
      }
      return;
    }
    clock.value=null;problem.value='';
    try{
      const song=await readMidiReference(midi);
      if(active)clock.value=linkedClock(record,song,audio.current?.duration);
    }catch{if(active)problem.value='invalid';}
  },{immediate:true});
  function position(){
    const el=libraryAudioElement();
    if(!clock.value || !el || !app.isAudio || app.studioPlaying || app.currentId!==clock.value.record.audioId)return null;
    // A reused HTMLMediaElement can still expose the discarded source's
    // timeline until its new src becomes current. PCM exposes matching URLs.
    if(el.src && el.currentSrc!==el.src)return null;
    return clock.value.position(el.currentTime);
  }
  return {clock,position,problem,choice};
}
