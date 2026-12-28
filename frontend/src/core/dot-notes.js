import { toRaw } from 'vue';
import { isDrumTrack } from './drum_grid.js';
import { previewNoteBatch, sameBatch } from './note_batch.js';
import { studioHistory } from './studio_history.js';

export const tickLimit = 0x0fffffff;
export const quantizeGrids = [4, 8, 16, 32, 64];
export const actionLimits = {
  transpose: [-24, 24], velocity: [-126, 126], 'velocity-set': [1, 127], duration: [10, 400],
};

export function defaultScope(editor) {
  return editor?.notes.length ? 'selection' : editor ? 'track' : 'song';
}

// An explicitly empty selection or missing track is never broadened to a song.
export function noteScope(song, editor, scope) {
  if (!song?.tracks) return { error:'no_song' };
  if (scope === 'selection' && !editor?.notes.length) return { error:'no_selection' };
  const selected = scope === 'selection' ? new Set(editor.notes.map(toRaw)) : null;
  const trackIndex = scope === 'track' ? editor?.trackIndex :
    /^track:\d+$/.test(scope) ? Number(scope.slice(6)) : null;
  if (!selected && scope !== 'song' && !song.tracks[trackIndex]) return {error:'no_track'};
  const tracks = [];
  let count = 0;
  for (const [i,track] of song.tracks.entries()) {
    if (scope !== 'song' && !selected && i !== trackIndex) continue;
    const notes = selected ? track.notes.filter(note => selected.has(toRaw(note))) : track.notes;
    if (selected && !notes.length) continue;
    tracks.push({track, notes, index:i});
    count += notes.length;
  }
  if (selected && count !== selected.size) return {error:'stale'};
  return { tracks, count, scope };
}

export function describeNotes(song, editor, scope) {
  const result = noteScope(toRaw(song), editor, scope);
  if (result.error) return result;
  const step = song.tpb / 4;
  let count=0, velocity=0, pitched=0, highVel=0, lowVel=0, earlyLate=0;
  let minPitch=128, maxPitch=-1, minVel=128, maxVel=0, start=Infinity, end=0;
  for (const {track,notes} of result.tracks) {
    for (const note of notes) {
      if (note.muted || !note.vel) continue;
      count++;
      velocity+=note.vel;
      minVel=Math.min(minVel,note.vel);
      maxVel=Math.max(maxVel,note.vel);
      if (note.vel>112) highVel++;
      if (note.vel<32) lowVel++;
      if (!isDrumTrack(track) && note.ch !== 9) {
        pitched++;
        minPitch=Math.min(minPitch,note.midi);
        maxPitch=Math.max(maxPitch,note.midi);
      }
      start=Math.min(start,note.start);
      end=Math.max(end,note.end);
      // Only flag small near-grid offsets. Do not describe triplets or
      // deliberately syncopated passages as mistakes.
      const shift=Math.abs(Math.round(note.start/step)*step-note.start);
      if (shift>=1 && shift<=step*.18) earlyLate++;
    }
  }
  const advice = !count ? 'empty' :
    earlyLate >= Math.max(2,count*.25) ? 'timing' :
    highVel >= count*.4 ? 'loud' : lowVel >= count*.4 ? 'quiet' :
    pitched && maxPitch<48 ? 'low' : pitched && minPitch>84 ? 'high' : 'balanced';
  return {count, pitched, minPitch, maxPitch, minVel, maxVel, meanVel:count ? Math.round(velocity/count) : 0,
    start:count ? start : 0, end, highVel, lowVel, earlyLate, advice, tracks:result.tracks.length};
}

function validRule(rule) {
  if (rule?.action === 'quantize') {
    return quantizeGrids.includes(rule.grid) && Number.isInteger(rule.strength)
      && rule.strength > 0 && rule.strength <= 100;
  }
  const bounds = Object.hasOwn(actionLimits, rule?.action) && actionLimits[rule.action];
  return bounds && Number.isInteger(rule.amount) && rule.amount >= bounds[0] && rule.amount <= bounds[1];
}

function revision(song) {
  return [song.studioRev,song.midiLaneRevision,song.checkpointRevision,song.tpb].join(':');
}

// Preview and submit deliberately share the exact same finite, reversible operations.
export function planNotes(song, editor, scope, rule) {
  if (!validRule(rule)) return {error:'invalid_rule'};
  const target = noteScope(song, editor, scope);
  if (target.error) return target;
  if (!target.count) return {error:'no_notes'};
  const changes = [];
  let skipped = 0;
  let clipped = 0;
  for (const {track,notes,index} of target.tracks) {
    const eligible = notes.filter(n => {
      if (n.muted || !n.vel || n.end <= n.start) return false;
      if (rule.action === 'transpose' && (isDrumTrack(track) || n.ch === 9 ||
          n.midi + rule.amount < 0 || n.midi + rule.amount > 127)) return false;
      if (rule.action === 'velocity' && (n.vel+rule.amount < 1 || n.vel+rule.amount > 127)) clipped++;
      return true;
    });
    skipped+=notes.length-eligible.length;
    if (rule.action === 'duration') {
      for (const note of eligible) {
        const {start,end,midi,vel} = note;
        const newEnd = start + Math.max(1,Math.round((end-start)*rule.amount/100));
        if (newEnd > tickLimit) return {error:'invalid_rule'};
        if (newEnd !== end) changes.push({index,note,before:{start,end,midi,vel},after:{start,end:newEnd,midi,vel}});
      }
      continue;
    }
    const action = ({'velocity-set':'vel_fix',velocity:'vel_inc'})[rule.action] || rule.action;
    const batch = previewNoteBatch(eligible,{action,amount:rule.amount,grid:4*song.tpb/rule.grid,strength:rule.strength/100});
    for (const change of batch) {
      if (change.after.end > tickLimit) return {error:'invalid_rule'};
      changes.push({...change,index});
    }
  }
  if (!changes.length) return {error:skipped===target.count?'not_applicable':'no_change'};
  return {song,canvas:editor?.canvas,version:editor?.version,revision:revision(song),scope,rule:{...rule},
    changes,skipped,clipped,tracks:[...new Set(changes.map(c=>c.index))]};
}

export function matchesPlan(plan, song, editor) {
  if (!plan?.changes || plan.song !== song || plan.canvas !== editor?.canvas ||
      // Mounting a roll refreshes selection metadata without changing any notes.
      // Only a selection-bound preview depends on that counter.
      (plan.scope === 'selection' && plan.version !== editor?.version) || plan.revision !== revision(song)) return false;
  const fresh = planNotes(song, editor, plan.scope, plan.rule);
  return !fresh.error && fresh.skipped === plan.skipped && fresh.clipped === plan.clipped &&
    sameBatch(plan.changes, fresh.changes) && plan.changes.every((c,i)=>c.index === fresh.changes[i].index);
}

function topSnapshot(canvas) {
  const h = canvas.historySnapshots();
  const top = h.at(-1);
  return top ? [h.length,top.ti,top.label,top.at,top.notes,top.bytes].join(':') : '';
}

// Exactly one native history frame per transaction, including multi-track edits.
// notifyExternalEdit re-sorts onsets, updates the transport and the project revision.
export function editFrame(song, editor, indices, label, write) {
  if (!song || !editor?.canvas) return {error:'editor_required'};
  if (editor.busy) return {error:'editor_busy'};
  if (!indices.length || indices.some(i=>!song.tracks[i])) return {error:'no_track'};
  const {canvas} = editor;
  canvas.pushStateForTrack(indices.length === 1 ? indices[0] : -1, label);
  try {
    write();
    canvas.notifyExternalEdit();
  } catch (error) {
    canvas.undo();
    throw error;
  }
  return {song,canvas,revision:revision(song),top:topSnapshot(canvas),entry:studioHistory(song)?.undo.at(-1)};
}

export function commitPlan(plan, song, editor, label) {
  if (!editor?.canvas) return {error:'editor_required'};
  if (!matchesPlan(plan,song,editor)) return {error:'stale'};
  return editFrame(song,editor,plan.tracks,label,()=>{
    for (const c of plan.changes) Object.assign(c.note,c.after);
  });
}

// Never undo a different edit made after the assistant's preview was applied.
export function undoDot(receipt, song, editor) {
  if (!receipt?.top || receipt.song !== song || receipt.canvas !== editor?.canvas || editor.busy ||
      receipt.revision !== revision(song) || receipt.top !== topSnapshot(editor.canvas) ||
      receipt.entry !== studioHistory(song)?.undo.at(-1)) return false;
  editor.canvas.undo();
  return true;
}
