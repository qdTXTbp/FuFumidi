import {createTimeMap, matchCandidates, selectAssociation} from './alignment.js';

export const purposes = ['viz', 'practice', 'rhythm'];
export const versionOf = r => {
  const fp=String(r?.fp||r?.meta?.fp||'');
  const versions=r?.versions;
  return fp&&versions&&versions.active!==versions.primary?fp+'|take='+versions.active:fp;
};
export const candidatesFor = (audio,midi,origins) => {
  const rows=[];
  for(const item of midi) {
    const paths=origins[item.id];
    if(paths?.length)for(const path of paths)rows.push({id:item.id,path});
    else rows.push(item);
  }
  // A path is only a proposal, never consent to use a different recording.
  const seen=new Set();
  return matchCandidates(audio,rows).filter(p=>{
    const key=JSON.stringify([p.audioId,p.midiId]);
    if(seen.has(key))return false;
    seen.add(key);return true;
  });
};

export function resolveAssociation(links,audio,midis,purpose) {
  const record=selectAssociation(links,audio?.id,purpose);
  if(!record)return {status:'absent'};
  const midi=midis.find(s=>s.id===record.midiId);
  if(!midi || midi.kind==='audio')return {status:'missing',record};
  if(record.audioVersion!==versionOf(audio)||record.midiVersion!==versionOf(midi))return {status:'changed',record};
  // Validate persisted maps before handing them to a chart or renderer.
  // A different recording length is not an excuse to reinterpret anchors.
  if(audio.duration>0 && record.audioDuration>0 &&
      Math.abs(record.audioDuration-audio.duration)>.25)return {status:'changed',record};
  if(purpose==='rhythm' && (!Number.isFinite(record.audioDuration) ||
      !Number.isFinite(record.midiDuration) || !Array.isArray(record.anchors)))return {status:'invalid',record};
  try { createTimeMap(record); }catch{return {status:'invalid',record};}
  return {status:'confirmed',record,midi};
}

// Updates are immutable so a failed transaction can restore the prior links.
// A purpose goes to one version at a time. Unselected pairs stay available.
export function saveAssociation(links,audio,midi,options={}) {
  if(!audio?.id || !midi?.id || audio.id===midi.id || midi.kind==='audio' || audio.kind==='midi')throw Error('pair-source');
  if((options.audioVersion!=null && options.audioVersion!==versionOf(audio)) ||
     (options.midiVersion!=null && options.midiVersion!==versionOf(midi)))throw Error('linkChanged');
  const {anchors=[],offsetSec=0,usage=purposes,source='manual',taskId=''}=options;
  const used=purposes.filter(p=>usage.includes(p));
  if(!used.length)throw Error('pair-use');
  const audioDuration=audio.duration || options.audioDuration || undefined;
  const midiDuration=options.midiDuration || midi.song?.totalSec || midi.meta?.dur || undefined;
  const map=createTimeMap({anchors,offsetSec,audioDuration,midiDuration});
  const old=links.find(r=>r.audioId===audio.id && r.midiId===midi.id);
  const record={audioId:audio.id,midiId:midi.id,version:(old?.version||0)+1,status:'confirmed',
    audioVersion:versionOf(audio),midiVersion:versionOf(midi),audioDuration,midiDuration,
    offsetSec:map.offsetSec,anchors:map.anchors.map(a=>({...a})),purposes:used,
    source:old?.source||source,taskId:old?.taskId||taskId};
  const others=links.filter(r=>r!==old).map(r=>r.audioId!==audio.id?r:
    {...r,purposes:r.purposes.filter(p=>!used.includes(p))});
  return [...others,record];
}

// Only a missing MIDI with the same local content fingerprint can be offered
// for recovery. The user still confirms, including after a rename.
function contentKey(fp) { return /\|\d+\|[0-9a-f]+$/i.exec(fp || '')?.[0].toLowerCase(); }
export function recoverablePair(links,audio,midi,midiIndex) {
  const key=contentKey(versionOf(midi));
  if(!key || !audio?.id || !versionOf(audio) || !midi?.id || midi.kind==='audio' ||
      versionOf(midiIndex.get(midi.id))!==versionOf(midi))return null;
  let match=null;
  for(const row of links){
    if(row.audioId!==audio.id)continue;
    if(row.midiId===midi.id)return null;
    if(row.status!=='confirmed' || midiIndex.has(row.midiId) ||
       row.audioVersion!==versionOf(audio) || contentKey(row.midiVersion)!==key ||
       !Array.isArray(row.purposes) || !row.purposes.length)continue;
    if(match || (row.audioDuration>0 && audio.duration>0 && Math.abs(row.audioDuration-audio.duration)>.25))return null;
    match=row;
  }
  return match;
}
export function restoreAssociation(links,expected,audio,midi,midiIndex){
  const previous=recoverablePair(links,audio,midi,midiIndex);
  if(!previous || expected!==previous)throw Error('linkChanged');
  const restored={...previous,midiId:midi.id,midiVersion:versionOf(midi),version:(previous.version||0)+1,
    audioDuration:audio.duration||previous.audioDuration,midiDuration:midi.song?.totalSec||midi.meta?.dur||previous.midiDuration};
  createTimeMap(restored);
  return links.map(row=>row===previous?restored:row);
}

export function linkedClock(record,song,duration) {
  const map=createTimeMap({...record,audioDuration:duration||record.audioDuration,midiDuration:song.totalSec});
  return {
    song,map,record,
    position(audioSec) {
      const sec=map.audioToMidi(audioSec);
      if(sec==null)return null;
      return {sec,tick:song.secToTick(sec)};
    },
    // Keep onsets outside the region absent, even for a negative offset.
    note(start,end) {
      const a=map.midiToAudio(song.baseSec(start));
      if(a==null || a>=map.audioEnd)return null;
      const b=map.midiToAudio(song.baseSec(end))??map.audioEnd;
      return {start:a,end:Math.max(a,b)};
    },
  };
}

// Apply one confirmed batch without scanning the entire catalogue per item.
// Views pass the exact pair + version shown to the user into the transaction.
export function saveBatch(links, pairs, audioById, midiById) {
  const assigned=new Map();
  for(const p of pairs){
    if(assigned.has(p.audioId))throw Error('pair-duplicate');
    assigned.set(p.audioId,[]);
  }
  for(const p of links)assigned.get(p.audioId)?.push(p);
  const accepted=[];
  for(const p of pairs){
    const audio=audioById.get(p.audioId),midi=midiById.get(p.midiId);
    const updated=saveAssociation(assigned.get(p.audioId),audio,midi,p);
    accepted.push(updated.pop());
    assigned.set(p.audioId,new Map(updated.map(p=>[p.midiId,p])));
  }
  const retained=[];
  for(const p of links){
    const changed=assigned.get(p.audioId);
    const entry=changed?changed.get(p.midiId):p;
    if(entry)retained.push(entry);
  }
  return retained.concat(accepted);
}

export function versionedChoices(candidates,audioById,midiById){
  return candidates.map(p=>{
    const audioVersion=versionOf(audioById.get(p.audioId)),midiVersion=versionOf(midiById.get(p.midiId));
    return {...p,audioVersion,midiVersion,id:JSON.stringify([p.audioId,p.midiId,audioVersion,midiVersion])};
  });
}

// The list must distinguish e.g. two different tracks both titled "take".
// Include basename and a stable local ID suffix only for duplicate titles.
export function editionNames(midis,origins) {
  const count=new Map(),names=new Map();
  for(const {name} of midis)count.set(name,(count.get(name)||0)+1);
  for(const {id,name} of midis){
    const file=origins[id]?.[0]?.split(/[\\/]/).pop();
    const label=file&&file.replace(/\.(?:midi?|kar|rmi)$/i,'')===name?file:name;
    names.set(id,count.get(name)>1?label+' · '+id.slice(-6):name);
  }
  return names;
}
