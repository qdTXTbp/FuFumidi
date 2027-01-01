import {markRaw,toRaw} from 'vue';
import {loadMidi,WORKER_BYTES} from './midi-loader.js';
import {sourceIndex,detachTrack} from './midi-index.js';

const pending=new WeakMap(), decoded=new WeakMap();
const jobs=new Map();

export function cancelMidiJobs() {
  for(const job of jobs.values())job.abort();
  jobs.clear();
}

// Cold imports use a separate lane so browsing the library never cancels the
// user's import. Only one foreground selection and one lookahead can exist.
export async function readMidiSource(bytes,name,slot='',strict=false) {
  if(bytes.byteLength<WORKER_BYTES)return (await loadMidi(bytes,name,{strict})).song;
  const controller=new AbortController();
  if(slot) {
    jobs.get(slot)?.abort();
    jobs.set(slot,controller);
  }
  try{
    const data=await loadMidi(bytes,name,{signal:controller.signal,strict});
    const song=data.song;
    if(data.events) {
      for (const tr of song.tracks)markRaw(tr.notes);
      pending.set(song,data);
      decoded.set(song,{count:data.events.length,bytes,at:performance.now(),metrics:data.metrics});
    }
    return song;
  }finally{
    if(slot&&jobs.get(slot)===controller)jobs.delete(slot);
  }
}

export function playbackData(song) {
  const raw=toRaw(song);
  const data=pending.get(raw);
  pending.delete(raw);
  const record=decoded.get(raw);
  if(record)record.at=performance.now();
  return data?{song,tree:data.tree,events:data.events,controls:data.controls}:undefined;
}

export function midiMeasurements(song){return decoded.get(toRaw(song))?.metrics;}
export function editingMidi(song) {
  if(!song || !decoded.has(toRaw(song)))return;
  pending.delete(toRaw(song));
  decoded.delete(toRaw(song));
  // Editors rely on deep reactive edits. Detach the view-only index and use
  // the exact original note objects, including IDs and staff hints.
  for(const tr of song.tracks)if(sourceIndex(tr.notes)){
    tr.notes=detachTrack(tr.notes);
  }
}

// Evict *only* re-creatable, non-editing decoded views. A stale file path,
// unsaved document, edited take or changed bytes must never be inferred safe.
export function trimMidiViews(library,currentId,keepId='',budget=180000) {
  const rows=[];
  for (const item of library) {
    if (item.id===currentId||item.id===keepId||item.versions||item.studioOnly||!item.song)continue;
    const view=decoded.get(toRaw(item.song));
    if(!view||view.bytes!==toRaw(item.__bytes))continue;
    rows.push({view,item});
  }
  for (const {item,view} of rows.sort((a,b)=>b.view.at-a.view.at)) {
    if(view.count<=budget){budget-=view.count;continue;}
    const raw=toRaw(item.song);
    pending.delete(raw);
    decoded.delete(raw);
    item.song=null;
  }
}
