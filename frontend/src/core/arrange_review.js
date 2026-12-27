import { scoreMeasureMap } from './measure_map.js';
import { detectHarmony, protectChords, writeChords } from './chord_track.js';
import { arrangedMidiTracks } from './arrange_midi.js';
import { clipShift, inClip } from './arrange_detail.js';

// Ranges are in playback ticks. Notes in a trimmed or displaced clip still
// live in the original track's coordinate system.
export function selectionWindow(clip, track, picked = []) {
  if (!clip) return null;
  let start = Infinity, end = 0;
  const shift = clipShift(clip);
  for (const index of picked) {
    const n = track?.notes?.[index];
    if (!n || !inClip(clip,n)) continue;
    start = Math.min(start, n.start + shift);
    end = Math.max(end, n.end + shift);
  }
  if (end > start) return { start, end:Math.min(end,clip.endTick) };
  return { start:clip.startTick, end:clip.endTick };
}

function portion(row,tick,end) {
  return row.tick === tick && row.end === end ? row : { ...row,id:'chord-'+tick,tick,end };
}

// Analyze complete measures for context, but replace only the requested
// interval. Never touch manual/locked chords, even if they straddle an edge.
export function recalculateHarmony(song,layout,previous,range,measureGrid) {
  if (!song?.tpb || !range || !Number.isInteger(range.start) || !Number.isInteger(range.end)) return previous;
  const start = Math.max(0,range.start), end = Math.min(range.end,song.totalTicks);
  if (!(end > start)) return previous;
  const map = measureGrid || scoreMeasureMap(song);
  const base = map.indexAt(start);
  const count = map.indexAt(end-1) - base + 1;
  const bars = { count, at:i => map.at(base+i), indexAt:tick=>Math.max(0,map.indexAt(tick)-base) };
  const from = bars.at(0).start, to = bars.at(count-1).end;
  // Creation documents have no clip layout. Use their pickup-aware grid and
  // include held notes which started before the selected measures.
  const tracks = layout ? arrangedMidiTracks(song,layout,{ from,to,notesOnly:true }) :
    song.tracks.map(tr=>({ch:tr.ch,isDrum:tr.isDrum,notes:tr.notes.filter(n=>n.start<to&&n.end>from)}));
  const scanned = detectHarmony({ tracks,tpb:song.tpb,totalTicks:song.totalTicks },{ bars,end });
  // A bounded scan may deliberately stop on an exceptionally long score.
  // In that case retain the unscanned tail rather than replacing it with rests.
  const stop = Math.min(end,scanned.at(-1)?.end ?? start);
  if (stop <= start) return previous;
  const fresh = scanned.filter(m=>m.end>start).map(m=>portion(m,Math.max(start,m.tick),m.end));
  const outside = [];
  for (const m of previous) {
    if (m.end<=start || m.tick>=stop || m.locked || m.source==='user') {
      outside.push(m);
    } else {
      if (m.tick<start) outside.push(portion(m,m.tick,start));
      if (m.end>stop) outside.push(portion(m,stop,m.end));
    }
  }
  const result = protectChords(fresh,outside);
  return result.concat(outside.filter(m=>!m.locked && m.source!=='user')).sort((a,b)=>a.tick-b.tick);
}

// Commit the visible chord strip to the exported MIDI, even if no symbol has
// ever been edited. Source tracks and the in-memory undo stack stay untouched.
export function exportArrangementTracks(song,layout,harmony) {
  const tracks = arrangedMidiTracks(song,layout);
  for (let i=0; i<tracks.length; i++) tracks[i].events = writeChords(tracks[i].events, i ? [] : harmony);
  return tracks;
}

export function laneDestinations(layout, selected, primaryId) {
  const indices = new Map(layout.tracks.map((tr,i)=>[tr.id,i]));
  const primary = indices.get(primaryId);
  if (primary == null) return [];
  const rows = [...new Set(selected.map(c=>indices.get(c.trackId)))];
  return layout.tracks.map((tr,i)=>{
    const delta = i-primary;
    return { ...tr, delta, disabled:rows.some(row=>!layout.tracks[row+delta] || layout.tracks[row+delta].locked) };
  });
}

// Prefix note ends let a zoomed view include long sustains crossing its left
// edge while skipping the rest of an earlier movement.
export function previewIndex(source) {
  const notes = source.some((n,i)=>i && n.start<source[i-1].start)
    ? source.slice().sort((a,b)=>a.start-b.start) : source;
  const ends=new Float64Array(notes.length);
  let max=0;
  for(let i=0;i<notes.length;i++) ends[i]=max=Math.max(max,notes[i].end);
  return function* visible(clip,start,end) {
    const delta=clipShift(clip);
    const from=Math.max(start-delta,clip.offsetTick);
    const to=Math.min(end,clip.endTick)-delta;
    let lo=0,hi=ends.length;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(ends[mid]<=from)lo=mid+1;
      else hi=mid;
    }
    for(let i=lo;i<notes.length && notes[i].start<to;i++){
      const n=notes[i];
      if(n.start>=clip.offsetTick && n.end>from && !n.muted) yield n;
    }
  };
}
