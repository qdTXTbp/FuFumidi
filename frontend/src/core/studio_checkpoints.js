import { parseProject, serializeProject, resolveAssetPaths } from './song_project.js';
import { rememberEdit, reflectEdit, studioHistory } from './studio_history.js';
import { readStudio, studioDocument } from './studio_project.js';

// Optional, bounded history. Only the portable MIDI/lyrics/arrangement schema
// may cross the file boundary. Never store editor callbacks or source audio.
const MAX_STEPS = 16;
const MAX_BYTES = 2 * 1024 * 1024;
const encoder = new TextEncoder();
const domains = new Set(['midi', 'lyrics', 'arrange']);
function bytes(value) {
  const str = JSON.stringify(value);
  return str.length > MAX_BYTES ? Infinity : encoder.encode(str).length;
}

export function previousMidi(doc, snap) {
  if (!snap) return null;
  const tracks = snap.ti < 0 ? snap.all : doc.tracks.slice();
  if (snap.ti >= 0) {
    if (!snap.track?.uid || tracks[snap.ti]?.uid !== snap.track.uid) return null;
    tracks[snap.ti] = snap.track;
  }
  return studioDocument({ ...doc, tracks, tempoMap:snap.tempo || doc.tempoMap,
    arrange:snap.layout ? snap.layout.value : doc.arrange });
}

export function previousLyrics(doc, changes) {
  const tracks = doc.tracks.slice();
  for (const [uid, previous] of changes) {
    const index = tracks.findIndex(t=>t.uid===uid);
    if (index < 0) return null;
    const tr = tracks[index];
    const events = tr.events.filter(e=>e.type!=='lyric').concat(JSON.parse(previous));
    tracks[index] = { ...tr, events:events.sort((a,b)=>a.tick-b.tick) };
  }
  return { ...doc, tracks };
}

export function previousArrange(doc, snap, created) {
  if (!snap) return null;
  const tracks = doc.tracks.slice();
  for (const {index,uid,...fields} of snap.edits || []) {
    if (!uid || tracks[index]?.uid !== uid) return null;
    tracks[index] = {...tracks[index],...fields};
  }
  const keep = new Set(snap.sources.map(tr=>tr.uid));
  while (tracks.length > 1 && created?.has(tracks.at(-1).uid) && !keep.has(tracks.at(-1).uid)) {
    const tr = tracks.at(-1);
    if (tr.notes.length || tr.ccs.length || tr.events.length) return null;
    tracks.pop();
  }
  return studioDocument({ ...doc, tracks, arrange:snap.layout });
}

// A previous vocal track may only reuse audio present in this exact save.
function portableVoice(snapshot, assets) {
  const state = JSON.parse(snapshot);
  if (state.v !== 2 || !state.tracks.length) return null;
  const ids = new Map(assets.map(a=>[a.srcPath,a.id]));
  for (const tr of state.tracks) {
    if (tr.audio) {
      const id = ids.get(tr.audio.path);
      if (!tr.audio.path || !id) return null;
      tr.audio.asset = id;
    }
    if (tr.singer && /[\\/]/.test(tr.singer)) return null;
  }
  return serializeProject({...state,meta:{mix:state.mix},automationClips:state.clips}).json;
}
function readVoice(doc, singer) {
  const parsed = parseProject(doc);
  if (!parsed.ok || !singer) return null;
  const project = parsed.project;
  const paths = Object.create(null);
  for (const track of singer.tracks) if (track.audio?.asset && track.audio.path)
    paths[track.audio.asset] = track.audio.path;
  const tracks = resolveAssetPaths(project.tracks,paths);
  if (tracks.some(tr=>(tr.audio && !tr.audio.path) || /[\\/]/.test(tr.singer))) return null;
  if (new Set(tracks.map(t=>t.id)).size !== tracks.length) return null;
  return JSON.stringify({v:2, tracks, mix:project.meta.mix, clips:project.automationClips,
    activeTrackId:project.activeTrackId,sampleRate:project.sampleRate,bpm:project.bpm,
    tempoMap:project.tempoMap,sigMap:project.sigMap});
}

export function saveCheckpoints(song, current, assets = []) {
  const stack = studioHistory(song)?.undo;
  if (!stack?.length) return;
  try {
    if (bytes(current) > MAX_BYTES) return;
    let doc = current, budget = MAX_BYTES;
    const steps = [], depth = new Map();
    for (let i=stack.length-1; i>=0 && steps.length<MAX_STEPS; i--) {
      const {kind, previous} = stack[i];
      if (!previous) break;
      const offset = depth.get(kind) || 0;
      depth.set(kind,offset+1);
      const next = previous(doc, offset);
      if (!next) break;
      const domain = kind.replace(/^saved-/,'');
      const step = { domain, doc:domain==='vocal' ? portableVoice(next,assets) : next };
      if (!step.doc || (!domains.has(domain) && domain!=='vocal') || (budget-=bytes(step)) < 0) break;
      steps.unshift(step);
      if (domain!=='vocal') doc = next;
    }
    if (steps.length) return JSON.parse(JSON.stringify(steps));
  } catch { /* History is optional. Do not fail the project save. */ }
}

function apply(song, doc) {
  // Each restore gets new objects. A subsequent edit cannot mutate the checkpoint.
  const next = readStudio(JSON.parse(JSON.stringify(doc))).song;
  const audio = song.arrange?.audio;
  const revision = song.studioRev + 1, id = song.studioId;
  const refresh = (song.midiLaneRevision || 0) + 1;
  Object.assign(song,next,{studioId:id,studioRev:revision,midiLaneRevision:refresh,arrange:next.arrange});
  if (audio) (song.arrange ||= {}).audio = audio;
  song.checkpointRevision = (song.checkpointRevision || 0) + 1;
}

/** @param {any} [singer] */
export function loadCheckpoints(song, steps, singer = null) {
  if (!song?.studioId || !Array.isArray(steps) || !steps.length || steps.length > MAX_STEPS) return;
  try {
    let budget = MAX_BYTES;
    const checked = [];
    for (const step of steps) {
      if (step?.domain === 'vocal') {
        if ((budget-=bytes(step)) < 0) return;
        const snapshot = readVoice(step.doc,singer);
        if (!snapshot) return;
        checked.push(['vocal',snapshot]);
        continue;
      }
      if (!domains.has(step?.domain) || (budget-=bytes(step)) < 0 || step.doc?.tpb!==song.tpb) return;
      // Re-encode through the normal project reader to discard unknown top-level fields.
      checked.push([step.domain, studioDocument(readStudio(step.doc).song)]);
    }
    for (const [domain, before] of checked) {
      const kind = 'saved-' + domain;
      let after;
      if (domain==='vocal') {
        const restore = (snapshot,action) => {
          singer._restoreNotes(snapshot);
          singer.histRev++;
          singer.restoreRev++;
          reflectEdit(song,kind,action);
        };
        rememberEdit(song,kind,()=>{
          after = singer._snapshotNotes();
          restore(before,'undo');
        },()=>restore(after,'redo'),()=>before);
        continue;
      }
      rememberEdit(song,kind,()=>{
        after = JSON.parse(JSON.stringify(studioDocument(song)));
        apply(song,before);
        reflectEdit(song,kind,'undo');
      },()=>{
        apply(song,after);
        after = null;
        reflectEdit(song,kind,'redo');
      },()=>before);
    }
  } catch { /* A bad optional history never discards a valid current project. */ }
}
