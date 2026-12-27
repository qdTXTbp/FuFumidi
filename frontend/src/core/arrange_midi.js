import { markerChord } from './chord_track.js';
// Flatten an arrangement to standard MIDI without mutating the editable
// source. As in Player, the onset selects a clip; the release may ring past
// its edge. Global conductor events stay on the destination timeline.
const globalTypes = new Set(['name','tempo','sig','key','copyright']);
const indexOf = (tracks,id) => /^t\d+$/.test(id) ? Number(id.slice(1)) : tracks.findIndex(t => t.name === id);

function intervals(state) {
  const lanes = new Map(state.tracks.map(t => [t.id,t]));
  const solo = state.tracks.some(t => t.solo);
  const groups = new Map();
  for (const clip of state.clips) {
    const lane = lanes.get(clip.trackId);
    if (!lane || lane.mute || clip.muted || (solo && !lane.solo)) continue;
    const source = clip.sourceTrackId || clip.trackId;
    const shift = clip.startTick - clip.offsetTick;
    const key = JSON.stringify([clip.trackId,source,shift]);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push({source, dest:clip.trackId, shift, from:clip.offsetTick, to:clip.endTick-shift});
  }
  const result = [];
  for (const list of groups.values()) {
    let previous;
    for (const span of list.sort((a,b) => a.from-b.from)) {
      if (previous && span.from <= previous.to) previous.to = Math.max(previous.to,span.to);
      else { previous = span; result.push(span); }
    }
  }
  return result.sort((a,b) => (a.from+a.shift)-(b.from+b.shift));
}

function projectEvents(events, target, span, channel, cc) {
  const state = new Map();
  const {from,to,shift} = span;
  for (const event of events) {
    if (event.tick >= to || (!cc && (globalTypes.has(event.type)||markerChord(event)))) continue;
    const ch = event.ch ?? channel;
    const key = cc ? ch + ':' + event.cc : ch + ':' + event.type;
    // A trim can remove the event setting the voice, pitch bend or pedal.
    // Carry only the last controller value, never an earlier lyric/marker.
    if (event.tick < from) {
      if ((cc && event.cc < 120) || (!cc && ['program','bend','chaintouch'].includes(event.type))) {
        if (!state.has(key) || state.get(key).tick <= event.tick) state.set(key,event);
      }
      continue;
    }
    if (event.tick === from) state.delete(key);
    target.push({...event,tick:event.tick+shift,ch});
  }
  for (const event of state.values()) target.push({...event,tick:from+shift,ch:event.ch ?? channel});
}

function resolveReattacks(notes) {
  // MIDI note-off addresses only (channel,key), not a particular clip.
  // End the earlier note before a retrigger, so its delayed note-off cannot
  // cut the new note short. Merge identical simultaneous onsets once.
  const last = new Map(), out = [];
  for (const note of notes.sort((a,b) => a.start-b.start)) {
    const key = note.ch*128 + note.midi;
    const earlier = last.get(key);
    if (earlier && earlier.end > note.start) {
      if (earlier.start === note.start) {
        earlier.end = Math.max(earlier.end,note.end);
        earlier.vel = Math.max(earlier.vel ?? 100,note.vel ?? 100);
        continue;
      }
      earlier.end = note.start;
    }
    last.set(key,note);
    out.push(note);
  }
  return out;
}

// An independent copy is an editable MIDI source, not a second reference.
// Keep source ticks so the editor, player, MIDI writer and offline renderer
// agree on the source window even when the destination crosses tempo changes.
export function independentClipTracks(song, clips, suffix) {
  if (!song || !clips.length || song.tracks.length+clips.length > 256) return null;
  const used = new Set([9]);
  for (const tr of song.tracks) {
    used.add(tr.ch ?? 0);
    for (const list of [tr.notes,tr.ccs,tr.events]) {
      for (const row of list || []) if (row.ch != null) used.add(row.ch);
    }
  }
  const result = [];
  for (const clip of clips) {
    const src = song.tracks[indexOf(song.tracks,clip.sourceTrackId || clip.trackId)];
    if (!src) return null;
    const from = clip.offsetTick, to = from + clip.endTick - clip.startTick;
    const notes = src.notes.filter(n => n.start >= from && n.start < to);
    const original = src.ch ?? 0;
    const events = [], ccs = [];
    projectEvents(src.events || [],events,{from,to,shift:0},original,false);
    projectEvents(src.ccs || [],ccs,{from,to,shift:0},original,true);
    const mapping = new Map();
    function channel(input) {
      const ch = input ?? original;
      if (mapping.has(ch)) return mapping.get(ch);
      let target = ch;
      if (ch !== 9) {
        for (let i=0;i<16;i++) if (!used.has(i)) { target = i; break; }
      }
      mapping.set(ch,target);
      used.add(target);
      return target;
    }
    const ch = channel(original);
    const mappedNotes = notes.map(n => ({...n, ch:channel(n.ch)}));
    for (const e of [...events,...ccs]) e.ch = channel(e.ch);
    for (const [input,output] of mapping) {
      const setup = song.chanStateAt?.(input,from);
      if (!events.some(e => e.type === 'program' && e.ch === output && e.tick === from))
        events.push({ type:'program', ch:output, tick:from, program:setup?.program ?? src.program ?? 0 });
    }
    events.sort((a,b) => a.tick-b.tick);
    ccs.sort((a,b) => a.tick-b.tick);
    const track = {
      uid:crypto.randomUUID(), index:song.tracks.length+result.length,
      name:(clip.name || src.name || clip.id) + suffix, nameEnc:'utf8',
      ch, program:song.chanStateAt?.(original,from)?.program ?? src.program ?? 0,
      isDrum:ch === 9, notes:mappedNotes, events, ccs, color:clip.color || src.color || '',
    };
    result.push(JSON.parse(JSON.stringify(track)));
  }
  return result;
}

// The MIDI reader normally returns ordered note arrays, but pasted material
// and old projects can be unordered. Verify once per source per projection,
// then seek each clip by onset instead of rescanning a long movement.
function lowerBound(notes,start) {
  let lo=0, hi=notes.length;
  while(lo<hi) {
    const mid=(lo+hi)>>>1;
    if (notes[mid].start < start) lo=mid+1;
    else hi=mid;
  }
  return lo;
}

export function arrangedMidiTracks(song, state, { from:windowStart=0, to:windowEnd=Infinity, notesOnly=false } = {}) {
  const indexed = new Map();
  const tracks = song.tracks.map(tr => ({
    name:tr.name, nameEnc:tr.nameEnc, ch:tr.ch, notes:[],
    // Keep separate conductor / lyrics / channel setup tracks in place.
    events:notesOnly ? [] : (tr.events || []).filter(e => !tr.notes?.length || globalTypes.has(e.type) || markerChord(e)),
    ccs:notesOnly || tr.notes?.length ? [] : [...(tr.ccs || [])],
  }));
  for (const span of intervals(state)) {
    const src = song.tracks[indexOf(song.tracks,span.source)];
    const dst = tracks[indexOf(song.tracks,span.dest)];
    if (!src || !dst) continue;
    const {from,to,shift} = span;
    if (from+shift >= windowEnd) continue;
    const channel = src.ch ?? 0;
    if (!indexed.has(src)) {
      const list = src.notes || [];
      indexed.set(src,list.some((n,i)=>i && n.start < list[i-1].start)
        ? list.slice().sort((a,b)=>a.start-b.start) : list);
    }
    const notes = indexed.get(src);
    const last = Math.min(windowEnd-shift,to);
    for (let i=lowerBound(notes,from);i<notes.length && notes[i].start<last;i++) {
      const n=notes[i];
      if (n.muted || n.end+shift<=windowStart) continue;
      const start = n.start + shift;
      dst.notes.push({...n, ch:n.ch ?? channel, start, end:start + Math.max(1,n.end-n.start)});
    }
    if (notesOnly) continue;
    projectEvents(src.events || [],dst.events,span,channel,false);
    projectEvents(src.ccs || [],dst.ccs,span,channel,true);
    if (!src.implicitProgram && src.program >= 0 && !(src.events || []).some(e => e.type === 'program'))
      dst.events.push({tick:from+shift, type:'program', program:src.program, ch:channel});
  }
  for (const track of tracks) track.notes = resolveReattacks(track.notes);
  if (notesOnly) return tracks;
  for (const marker of state.markers || []) {
    if (marker.title && tracks[0]) tracks[0].events.push({type:'marker',text:marker.title,tick:marker.tick});
  }
  return tracks;
}
