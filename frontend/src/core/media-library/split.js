// All local-only objects live outside the MIDI sync namespace. Version 1 audio
// imports have random ids and sometimes no extension, so test kind *first*.
export { midiSyncKey, midiSyncBytes, midiSyncRecord } from '../../../../shared/midi-sync-guard.mjs';
export const AUDIO_PREFIX = 'audio:';
export const AUDIO_DEFAULT = 'audio:default';
export const AUDIO_STATE = 'fufumidi_audio_library_v1';
export const SPLIT_SNAPSHOT = 'fufumidi_before_audio_split_v1';
export const AUDIO_EXT = /\.(mp3|wav|wave|flac|m4a|m4b|aac|ogg|oga|opus|alac|aiff?|aifc|ape|wma|wv|wavpack|caf|dsf|dff|dts|ac3|mka|weba)$/i;
const MIDI_EXT = /\.(mid|midi|kar|rmi|smf)$/i;
export const audioKey = id => typeof id === 'string' && /^audio:/i.test(id);
export function audioRecord(row) {
  return !!row && (audioKey(row.id) || row.kind === 'audio' || (!row.kind && AUDIO_EXT.test(String(row.name || '').trim())));
}

export function midiForSync(row) {
  if (typeof row?.id !== 'string' || !row.id || /[\\/\0-\x1f]/.test(row.id) ||
      audioRecord(row) || (row.kind && row.kind !== 'midi') ||
      row.meta?.kind==='audio' || row.audio?.id===row.id ||
      AUDIO_EXT.test(String(row.path || '').trim()) || AUDIO_EXT.test(String(row.meta?.path || '').trim())) return false;
  const name = String(row.name || '').trim();
  if (!name || audioKey(name) || AUDIO_EXT.test(name)) return false;
  return MIDI_EXT.test(name) || !/\.[a-z0-9]+$/i.test(name);
}

// Desktop fingerprints may contain the original filename followed by a
// length and a checksum. Never send a stale recording name or local path.
export function syncFingerprint(fp) {
  if (typeof fp !== 'string' || /[\\/\0-\x1f]/.test(fp) || audioKey(fp) ||
      AUDIO_EXT.test(fp.split('|',1)[0].trim())) return '';
  return fp;
}

// A stale MIDI mirror must not reclaim a legacy audio id. 'origins' keys and
// link.midiId belong to the MIDI side, so they must remain eligible to sync.
export function localAudioIds(state, original) {
  const ids = new Set(original?.ids || []);
  for (const id of state?.ids || []) ids.add(id);
  for (const p of state?.playlists || []) for (const id of p.songIds || []) ids.add(id);
  for (const key of ['libraryOrder','queueIds','favorites']) for (const id of state?.[key] || []) ids.add(id);
  for (const key of ['links','transcriptions']) {
    for (const link of state?.[key] || []) if (link.audioId) ids.add(link.audioId);
  }
  // A deleted queue entry can still be the current local playback source.
  // Its successor is recorded as an occurrence key (number:recording id).
  const cursor=state?.queueCursor;
  if(cursor?.id)ids.add(cursor.id);
  for(const slot of [cursor?.slot,cursor?.next]) {
    if(typeof slot==='string'&&/^\d+:.+/.test(slot))ids.add(slot.slice(slot.indexOf(':')+1));
  }
  for (const id of Object.keys(state?.stats || {})) ids.add(id);
  return ids;
}

export function snapshotOf({playlists, favorites, activePlaylistId}, stats, rows) {
  const set = new Set(rows.filter(audioRecord).map(r => r.id));
  // An offline drive can leave no song rows on first boot. Unambiguous
  // namespaced references still belong to local audio, in their saved order.
  for (const list of playlists) for (const id of list.songIds) if (audioKey(id)) set.add(id);
  for (const id of favorites) if (audioKey(id)) set.add(id);
  for (const id of Object.keys(stats || {})) if (audioKey(id)) set.add(id);
  const ids = [...set];
  // This is a snapshot of *references*, not the recordings or a second index.
  return JSON.parse(JSON.stringify({version:1, playlists, favorites, activePlaylistId, ids,
    stats:Object.fromEntries(Object.entries(stats || {}).filter(([k]) => set.has(k)))}));
}

export function splitSnapshot(snap, defaultName) {
  if (snap?.version !== 1 || !Array.isArray(snap.ids) || !Array.isArray(snap.playlists) ||
      !Array.isArray(snap.favorites) || !snap.playlists.every(p => p?.id && Array.isArray(p.songIds))) {
    throw new Error('Bad playlist snapshot');
  }
  const ids = new Set(snap.ids);
  const isAudio = id => ids.has(id) || audioKey(id);
  const midi = [], audio = [], privateLists = [];
  let audioActive = AUDIO_DEFAULT;
  for (const p of snap.playlists) {
    const songIds = p.songIds.filter(isAudio), rest = p.songIds.filter(id => !isAudio(id));
    // Keep offline MIDI references and their relative positions. Never guess
    // from a display title; distinct identically named versions remain distinct.
    if (p.id === 'default' || !songIds.length || rest.length) midi.push({...p, songIds:rest});
    else privateLists.push(p.id);
    if (songIds.length || p.id === 'default') {
      const id = p.id === 'default' ? AUDIO_DEFAULT : 'audio:legacy:' + p.id;
      audio.push({...p, id, sourceId:p.id, songIds});
      if (p.id === snap.activePlaylistId) audioActive = id;
    }
  }
  if (!midi.length) midi.push({id:'default', name:defaultName, songIds:[]});
  if (!audio.some(p => p.id === AUDIO_DEFAULT)) audio.unshift({id:AUDIO_DEFAULT, name:defaultName, songIds:[]});
  return {
    midi:{ playlists:midi, favorites:snap.favorites.filter(id => !isAudio(id)),
      activePlaylistId:privateLists.includes(snap.activePlaylistId) ? midi[0].id : snap.activePlaylistId },
    audio:{ playlists:audio, favorites:snap.favorites.filter(isAudio), activePlaylistId:audioActive, stats:snap.stats || {}, privateLists },
  };
}

const originalKeys = ['fufumidi_playlists_v1','fufumidi_favs','fufumidi_active_playlist'];
const midiValues = p => [JSON.stringify(p.playlists), JSON.stringify(p.favorites), p.activePlaylistId];

// Keep a journal until all writes are durable. On quota errors restore exactly
// the old strings (including the distinction between an absent and empty key).
function transaction(storage, keys, values) {
  const previous = keys.map(k => storage.getItem(k));
  try {
    keys.forEach((key, i) => {
      if (previous[i] === values[i]) return;
      if (values[i] == null) storage.removeItem(key);
      else storage.setItem(key, values[i]);
      if (storage.getItem(key) !== values[i]) throw new Error('Incomplete write');
    });
  } catch (e) {
    for (let i = keys.length-1; i >= 0; i--) {
      if (storage.getItem(keys[i]) === previous[i]) continue;
      if (previous[i] == null) storage.removeItem(keys[i]);
      else storage.setItem(keys[i], previous[i]);
    }
    throw e;
  }
}

export function installSplit(storage, snapshot, name) {
  const encoded = storage.getItem(AUDIO_STATE);
  if (encoded) {
    const audio = JSON.parse(encoded);
    if (audio.version !== 1 || !Array.isArray(audio.playlists) || !Array.isArray(audio.favorites)) throw new Error('Unknown audio schema');
    return { audio };
  }
  // A process exit between writes leaves the original snapshot as the only
  // authority. The commit marker is the last write of this transaction.
  const journal = storage.getItem(SPLIT_SNAPSHOT);
  const original = journal ? JSON.parse(journal) : snapshot;
  const {midi,audio} = splitSnapshot(original,name);
  const state = {version:1,...audio};
  if (!original.ids.length && !journal && !audio.favorites.length &&
      !audio.playlists.some(p => p.songIds.length)) return {audio:state};
  transaction(storage,[SPLIT_SNAPSHOT,...originalKeys,AUDIO_STATE],
    [JSON.stringify(original),...midiValues(midi),JSON.stringify(state)]);
  return {midi,audio:state,original};
}

// A downgrade can rejoin untouched lists exactly. Never erase changes made
// since migration or remove audio state unless the projections still match.
export function rollbackSplit(storage, name) {
  const raw = storage.getItem(SPLIT_SNAPSHOT);
  if (!raw) return false;
  const original = JSON.parse(raw), {midi,audio} = splitSnapshot(original,name);
  const saved = JSON.parse(storage.getItem(AUDIO_STATE) || 'null');
  if (midiValues(midi).some((v,i) => storage.getItem(originalKeys[i]) !== v) ||
      JSON.stringify(saved) !== JSON.stringify({version:1,...audio})) return false;
  transaction(storage,[...originalKeys,AUDIO_STATE,SPLIT_SNAPSHOT],[...midiValues(original),null,null]);
  return original;
}

export function syncPlaylist(id, state) {
  return typeof id === 'string' && !!id && !audioKey(id) && !state?.privateLists?.includes(id)
    && !['__proto__','constructor','prototype'].includes(id);
}
