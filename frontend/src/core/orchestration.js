// Approximate concert ranges for warnings only. Never transpose or discard a note.
export const ORCHESTRA = [
  [0,21,108], [24,40,88], [32,28,67], [40,55,103], [41,48,88], [42,36,81],
  [43,28,67], [56,54,82], [57,40,72], [60,34,77], [68,58,91], [71,50,94], [73,60,96],
];

export function splitParts(song,index,divide,programs) {
  const source = song?.tracks[index];
  if (!source?.notes?.length || source.isDrum || !Number.isInteger(divide) || divide<1 || divide>127) return null;
  if (!Array.isArray(programs) || programs.length !== 2 ||
      !programs.every(program => ORCHESTRA.some(([gm]) => gm === program))) return null;
  const used = new Set([9]);
  for (const tr of song.tracks) {
    if (tr === source) continue;
    const ch = tr.ch ?? 0;
    if (tr.program != null) used.add(ch);
    for (const list of [tr.notes,tr.ccs,tr.events,tr.pcs]) {
      for (const event of list || []) {
        if (event.ch != null || list !== tr.events || ['bend','program','polytouch','chaintouch'].includes(event.type))
          used.add(event.ch ?? ch);
      }
    }
  }
  const channels = Array.from({length:16},(_,i)=>i).filter(i=>!used.has(i));
  const parts = programs.map((program,i) => {
    const range = ORCHESTRA.find(r => r[0]===program);
    const notes = source.notes.filter(n => (n.midi<divide ? 0 : 1) === i);
    const conflicts = notes.filter(n => n.midi<range[1] || n.midi>range[2]);
    return {notes,conflicts,program,range,ch:channels[i]};
  });
  return {parts,canSave:parts.every(p=>p.notes.length && p.ch!=null)};
}

export function orchestratedTracks(song,index,plan) {
  if (!plan?.canSave) return null;
  const tr = song.tracks[index];
  const parts = plan.parts.map(({ch,program,notes},i) => {
    const mapChannel = event => ({...event,ch});
    const pitches = new Set(notes.map(note => note.midi));
    const events = [];
    for (const event of tr.events || []) {
      if (event.type === 'program') continue;
      if (event.type === 'bend' || event.type === 'chaintouch') events.push(mapChannel(event));
      else if (event.type === 'polytouch') {
        if (pitches.has(event.note)) events.push(mapChannel(event));
      } else if (i === 0) events.push({...event});
    }
    return {...tr,name:(tr.name || 'Part')+(i?' H':' L'),program,ch,notes:notes.map(mapChannel),
      pcs:[],events,ccs:(tr.ccs || []).filter(c=>c.cc!==0 && c.cc!==32).map(mapChannel)};
  });
  return [...song.tracks.slice(0,index),...parts,...song.tracks.slice(index+1)];
}
