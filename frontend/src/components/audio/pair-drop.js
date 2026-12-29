import {onBeforeUnmount,onDeactivated,ref} from 'vue';
import {useAppStore} from '../../stores/app';
import {useListening} from '../../stores/listening.js';
import {t} from '../../core/i18n.js';

export const midiName=name=>/\.(?:mid|midi|kar|rmi)$/i.test(name);
const MAX_MIDI=64*1024*1024;
function validMidiHeader(bytes){
  const kind=String.fromCharCode(...bytes.subarray(0,4));
  return kind==='MThd'||(kind==='RIFF'&&String.fromCharCode(...bytes.subarray(8,12))==='RMID');
}

// Dropping chooses an editable candidate only. Audio stays local. The normal
// association action, with the existing review/confirmation, owns all writes.
export function usePairDrop(choose){
  const app=useAppStore(),audio=useListening(),pairBusy=ref(false);
  let generation=0;
  function reset(){generation++;pairBusy.value=false;}
  onBeforeUnmount(reset);onDeactivated(reset);
  function offer(row,id){
    if(!row||!audio.byId.has(row.id)||!app.midiSongs.some(m=>m.id===id)){
      app.toast(t('MIDI 不可用'),'warn');return;
    }
    reset();choose(row,id);
  }
  async function importMidi(row,file){
    if(pairBusy.value)return;
    if(!row||file&&(!midiName(file.name)||!file.size||file.size>MAX_MIDI)){
      app.toast(t('请拖入一份 MIDI 文件（不超过 64 MB）'),'warn');return;
    }
    const seq=++generation;
    pairBusy.value=true;
    try{
      const b=window.fuBridge;
      const path=file?b?.pathForFile?.(file):await b?.pickFile({filters:[{name:'MIDI',extensions:['mid','midi','kar','rmi']}]});
      if(!path&&!file||seq!==generation)return;
      const name=file?.name||path.split(/[\\/]/).pop();
      if(!midiName(name))throw Error('MIDI');
      const bytes=new Uint8Array(file?await file.arrayBuffer():await b.readBinary(path));
      if(seq!==generation)return;
      if(!validMidiHeader(bytes))throw Error('MIDI');
      const ids=await app.importFiles([{sourcePath:path,name,bytes}],'all',{background:true});
      if(seq!==generation)return;
      const matches=ids.length?ids:app.midiSongs.filter(m=>path&&audio.origins[m.id]?.includes(path)).map(m=>m.id);
      offer(row,matches.length===1?matches[0]:null);
    }catch{if(seq===generation)app.toast(t('无法读取 MIDI'),'warn');}
    finally{if(seq===generation)pairBusy.value=false;}
  }
  return {offer,importMidi,pairBusy,reset};
}
