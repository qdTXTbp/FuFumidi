// MIDI tracks may have no uid outside a studio project. The editor restores
// structural track edits in reverse order, so use track indexes on its stack.
// Keep the original index of each lyric among same-tick MIDI meta events.
export function lyricSnapshot(song,indexes) {
  const result=[];
  for (const index of indexes || song.tracks.keys()) {
    const tr=song.tracks[index];
    if (!tr) return null;
    const rows=[];
    (tr.events || []).forEach((e,i)=>{ if (e.type==='lyric') rows.push([i,e]); });
    result.push({index,uid:tr.uid,events:JSON.stringify(rows)});
  }
  return result;
}
export function changedLyricTracks(before,song) {
  const current=lyricSnapshot(song,before.map(item=>item.index));
  if (!current || before.some((row,i)=>row.uid!==current[i].uid)) return [];
  return before.filter((row,i)=>row.events!==current[i].events);
}
export function restoreLyrics(song,changes) {
  if (!changes.length || changes.some(({index,uid})=>!song.tracks[index] || song.tracks[index].uid!==uid)) return null;
  const current=lyricSnapshot(song,changes.map(row=>row.index));
  const updates=changes.map(({index,events})=>{
    const tr=song.tracks[index];
    const others=(tr.events || []).filter(e=>e.type!=='lyric');
    const restored=[];
    let i=0;
    for (const [target,event] of JSON.parse(events)) {
      while (restored.length<target && i<others.length) restored.push(others[i++]);
      restored.push(event);
    }
    return [tr,restored.concat(others.slice(i))];
  });
  for (const [tr,events] of updates) tr.events=events;
  return current;
}
