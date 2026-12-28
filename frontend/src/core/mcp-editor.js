// Full access only. The main process validates the public schemas and authorizes
// each call. Re-resolve the live document and indices here before changing it.
import { toRaw } from 'vue';
import { documentRevision as revision } from './mcp-revision.js';
import { editorForDot, selectEditorNotes } from './dot-editor.js';
import { commitPlan, editFrame, noteScope, planNotes, tickLimit } from './dot-notes.js';
import { studioHistory } from './studio_history.js';

const fail = code => ({ok:false,code});
const integer = (value,min,max) => Number.isSafeInteger(value) && value>=min && value<=max;
const fields = {startTick:'start',endTick:'end',pitch:'midi',velocity:'vel',muted:'muted'};

function validNote(note) {
  return integer(note.start,0,tickLimit-1) && integer(note.end,note.start+1,tickLimit) &&
    integer(note.midi,0,127) && integer(note.vel,1,127) && (note.muted == null || typeof note.muted === 'boolean');
}

export function selectRequest(song,args) {
  const {mode,trackIndex,pitch,minPitch=0,maxPitch=127,startTick=0,endTick=tickLimit}=args;
  const filters = ['trackIndex','pitch','minPitch','maxPitch','startTick','endTick'].some(k=>args[k]!==undefined);
  if (!['all','filter','clear'].includes(mode) || (mode==='filter'&&!filters) ||
      (mode==='clear'&&filters) || startTick>=endTick || minPitch>maxPitch ||
      (pitch!==undefined&&(pitch<minPitch||pitch>maxPitch))) return {error:'invalid_filter'};
  if (mode==='clear') return {indices:[],notes:[]};
  if (trackIndex!==undefined&&!song.tracks[trackIndex]) return {error:'no_track'};
  const notes=[],indices=[];
  song.tracks.forEach((track,i)=>{
    if (trackIndex!==undefined&&i!==trackIndex) return;
    const before=notes.length;
    for (const note of track.notes) {
      if (note.start>=startTick && note.start<endTick && note.midi>=minPitch && note.midi<=maxPitch &&
          (pitch===undefined || pitch===note.midi)) notes.push(note);
    }
    if (notes.length>before||i===trackIndex) indices.push(i);
  });
  return {indices,notes};
}

// Prepare the complete batch first. Never partially delete or mutate a valid
// prefix when a later row is invalid, stale or addresses a duplicate note.
export function explicitNoteBatch(name, args, song, editor) {
  const insert=name==='editor_insert_notes', remove=name==='editor_delete_notes';
  const edited=new Map(), added=new Map(), removed=new Map(), seen=new Set(), tracks=new Set();
  let count=0;
  function drop(i,note) {
    if (!removed.has(i)) removed.set(i,new Set());
    removed.get(i).add(toRaw(note));
    tracks.add(i);count++;
  }
  if (remove && args.notes===undefined) {
    const selected=noteScope(song,editor,'selection');
    if (selected.error) return selected;
    for (const {notes,index} of selected.tracks) for (const note of notes) drop(index,note);
  } else {
    if (!Array.isArray(args.notes)||!args.notes.length||args.notes.length>512) return {error:'invalid_batch'};
    for (const row of args.notes) {
      const i=row.trackIndex ?? (insert ? editor.trackIndex : -1);
      if (!integer(i,0,song.tracks.length-1)) return {error:'no_track'};
      const track=song.tracks[i];
      const note=track.notes[row.noteIndex];
      if (!insert) {
        if (!integer(row.noteIndex,0,track.notes.length-1)||!note) return {error:'no_note'};
        if (seen.has(note)) return {error:'duplicate_note'};
        seen.add(note);
      }
      if (remove) {drop(i,note);continue;}
      const patch={};
      for (const [field,key] of Object.entries(fields)) if (row[field]!==undefined) patch[key]=row[field];
      if (!Object.keys(patch).length) return {error:'empty_patch'};
      if (insert) {
        const next={vel:96,...patch};
        if (!validNote(next)) return {error:'invalid_note'};
        if (!added.has(i)) added.set(i,[]);
        added.get(i).push(next);
      } else {
        if (!validNote({...note,...patch})) return {error:'invalid_note'};
        if (Object.entries(patch).every(([key,v])=>note[key]===v)) continue;
        edited.set(note,patch);
      }
      tracks.add(i);count++;
    }
  }
  if (!count) return {error:'no_change'};
  return {
    count,indices:[...tracks],
    write() {
      for (const [i,notes] of added) song.tracks[i].notes.push(...notes);
      for (const [note,patch] of edited) Object.assign(note,patch);
      for (const [i,notes] of removed) {
        const tr=song.tracks[i];
        tr.notes=tr.notes.filter(note=>!notes.has(toRaw(note)));
      }
    },
  };
}

export async function runEditorTool(name, args, {app,signal}) {
  if (signal?.aborted) return fail('aborted');
  const song=app.currentSong?.song;
  if (!song || app.isAudio) return fail('no_song');
  const editor=editorForDot(song);
  if (!editor) return fail('editor_required');
  if (editor.busy) return fail('editor_busy');
  if (args.revision!==undefined && args.revision!==revision(song)) return fail('stale');
  const success = details => ({ok:true,revision:revision(song),...details});
  const preview=!!args.previewOnly;
  try {
    if (name==='editor_select') {
      const result=selectRequest(song,args);
      if (result.error) return fail(result.error);
      if (!await selectEditorNotes(song,result.indices,result.notes,signal))
        return fail(signal?.aborted?'aborted':'stale');
      return success({selected:result.notes.length,tracks:result.indices.length});
    }
    if (name==='editor_undo'||name==='editor_redo') {
      const undo=name==='editor_undo', {canvas}=editor;
      if (!(undo?canvas.canUndo():canvas.canRedo())) return fail('empty_history');
      const last=studioHistory(song)?.[undo?'undo':'redo'].at(-1);
      if (last&&last.kind!=='midi') return fail('not_midi_history');
      if (signal?.aborted) return fail('aborted');
      if (undo) canvas.undo(); else canvas.redo();
      return success({changed:true});
    }
    if (name==='editor_edit') {
      if (args.trackIndex!==undefined && args.scope && args.scope!=='track') return fail('invalid_scope');
      const scope=args.trackIndex!==undefined?'track:'+args.trackIndex:args.scope||'selection';
      const rule=args.action==='quantize'
        ? {action:'quantize',grid:args.grid??16,strength:args.strength??100}
        : {action:args.action,amount:args.amount};
      const plan=planNotes(song,editor,scope,rule);
      if (plan.error) return fail(plan.error);
      if (signal?.aborted) return fail('aborted');
      if (!preview) {
        const result=commitPlan(plan,song,editor,'MCP');
        if (result.error) return fail(result.error);
      }
      return success({preview,changed:plan.changes.length,skipped:plan.skipped,clipped:plan.clipped,tracks:plan.tracks.length});
    }
    if (!['editor_insert_notes','editor_update_notes','editor_delete_notes'].includes(name)) return fail('unknown_tool');
    const batch=explicitNoteBatch(name,args,song,editor);
    if (batch.error) return fail(batch.error);
    if (signal?.aborted) return fail('aborted');
    if (!preview) {
      const result=editFrame(song,editor,batch.indices,'MCP',batch.write);
      if (result.error) return fail(result.error);
    }
    return success({preview,changed:batch.count,tracks:batch.indices.length});
  } catch {
    return fail('editor_failed');
  }
}
