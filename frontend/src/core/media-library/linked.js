import {computed,shallowRef,watch} from 'vue';
import {useAppStore,cachedSongBytes,libraryAudioElement} from '../../stores/app';
import {useListening} from '../../stores/listening.js';
import {buildSong,parseMidi} from '../midi.js';
import {linkedClock,resolveAssociation} from './pairing.js';

// Decoding a reference must not select it, create an audio engine or send MIDI.
export async function readMidiReference(item) {
  if(!item || item.kind==='audio')throw Error('MIDI_REFERENCE');
  if(item.song?.secToTick)return item.song;
  let bytes=await cachedSongBytes(item);
  if(!bytes?.byteLength && item.meta?.path)bytes=await window.fuBridge?.readBinary(item.meta.path);
  if(!bytes?.byteLength)throw Error('MIDI_REFERENCE');
  return buildSong(parseMidi(new Uint8Array(bytes.buffer||bytes,bytes.byteOffset||0,bytes.byteLength)),{name:item.name});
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
    if(clock.value?.record===record && old?.midi===midi)return;
    clock.value=null;problem.value='';
    try{
      const song=await readMidiReference(midi);
      if(active)clock.value=linkedClock(record,song,audio.current?.duration);
    }catch{if(active)problem.value='invalid';}
  },{immediate:true});
  function position(){
    const el=libraryAudioElement();
    if(!clock.value || !el || !app.isAudio || app.currentId!==clock.value.record.audioId)return null;
    return clock.value.position(el.currentTime);
  }
  return {clock,position,problem,choice};
}
