import { makeMidiTrack } from './studio_project.js';

// A linked clip reads its original MIDI source even after a lane change.
// Editing that source would also change the sound of a protected lane.
export function midiLanesLocked(song,indices) {
  const arrangement=song?.arrange;
  if(!arrangement?.tracks?.length)return false;
  const locked=new Set(arrangement.tracks.filter(track=>track.locked).map(track=>track.id));
  if(!locked.size)return false;
  const ids=new Set(indices.map(i=>'t'+i));
  for(const id of ids)if(locked.has(id))return true;
  return !!arrangement.clips?.some(c=>locked.has(c.trackId)&&ids.has(c.sourceTrackId||c.trackId));
}

// Keep MIDI indexes, arrangement sources, destinations and track controls in sync.
export function changeTrackOrder(song,index,action) {
  if (!song.studioId || !song.tracks[index]) return;
  const source = song.tracks[index];
  const previous = song.tracks.slice();
  const arr = song.arrange;
  let target = index;
  if (action === 'remove') {
    if (previous.length < 2) return;
    song.tracks.splice(index,1);
    target = Math.min(index,song.tracks.length-1);
  } else if (action === 'copy') {
    if (previous.length >= 256) return;
    const blank = makeMidiTrack(previous, source.name + ' · 2',source.isDrum);
    const copy = JSON.parse(JSON.stringify(source));
    copy.uid = blank.uid;
    copy.name = blank.name;
    const channels = new Set(copy.notes.map(n=>n.ch ?? source.ch));
    if (channels.size <= 1 && (!channels.size || channels.has(source.ch))) {
      for (const ev of [...copy.notes,...copy.ccs,...copy.events]) if (ev.ch===source.ch) ev.ch=blank.ch;
      copy.ch = blank.ch;
    }
    target = index+1;
    song.tracks.splice(target,0,copy);
  } else {
    target += action === 'up' ? -1 : 1;
    if (target<0 || target>=previous.length) return;
    song.tracks.splice(index,1);
    song.tracks.splice(target,0,source);
  }
  const ids = new Map();
  song.tracks.forEach((tr,i)=>{ tr.index=i; ids.set(tr.uid,'t'+i); });
  if (arr) {
    const newId = id => /^t\d+$/.test(id) ? ids.get(previous[+id.slice(1)]?.uid) : id;
    const copyId = 't' + target;
    const original = 't' + index;
    const lanes = [],clips = [];
    for (const lane of arr.tracks) {
      const id = newId(lane.id);
      if (id) lanes.push({...lane,id});
      if (action==='copy' && lane.id===original) lanes.push({...lane,id:copyId,name:song.tracks[target].name,solo:false});
    }
    for (const c of arr.clips) {
      const trackId = newId(c.trackId);
      const sourceTrackId = newId(c.sourceTrackId || c.trackId);
      if (!trackId || !sourceTrackId) continue;
      clips.push({...c,trackId,sourceTrackId});
      if (action==='copy' && c.trackId===original) {
        clips.push({...c,id:crypto.randomUUID(),trackId:copyId,sourceTrackId:sourceTrackId===trackId ? copyId : sourceTrackId});
      }
    }
    arr.tracks = lanes.sort((a,b)=>Number(a.id.slice(1))-Number(b.id.slice(1)));
    arr.clips = clips;
  }
  return target;
}
