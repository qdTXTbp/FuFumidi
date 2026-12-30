import { BANDS, bandOf, completionUnits, ratingIndex, ratingOf } from './evaluation.js';
import { BAND_BONUSES } from './rewards.js';

// The shelf indexes songs, never chart variations. A built-in arrangement keeps
// its catalogue ID across key counts and translated titles. Imports use the
// verified MIDI key, even when two files have exactly the same display name.
export const songId = item => item?.id || item?.key || '';
export function recentSongs(records) {
  const played = new Map();
  for (const row of records) {
    if (row.category === 'external' || row.category === 'preview') continue;
    const id = row.official || row.musicKey;
    if (id && (!played.has(id) || played.get(id) < row.at)) played.set(id, row.at);
  }
  return played;
}

// Keep filenames and search keys intact. Only split explicit credits, never
// guess that any trailing underscore or hyphen denotes an artist.
export function sleeveCaption(item) {
  const raw = String(item?.title || '').trim();
  const artist = String(item?.artist || '').trim();
  const style = item?.style || '';
  const suffix = raw.match(/^(.+?)(?:\s+-\s+|_\s*)(?:([^_]{1,32}?)\s*_\s*)?(HOYO-MiX)$/iu);
  if (suffix) {
    return {title:suffix[1].trim(),credit:artist || suffix.slice(2).filter(Boolean).join(' & ')};
  }
  const cut = raw.indexOf(' - ');
  if (cut > 0 && raw.slice(cut+3).trim()) {
    const prefix = raw.slice(0,cut).trim();
    if (prefix === artist || /\bHOYO-MiX\b/iu.test(prefix)) {
      return {title:raw.slice(cut+3).trim(),credit:artist || prefix};
    }
  }
  if (artist && raw.endsWith('_'+artist) && raw.length > artist.length+1) {
    return {title:raw.slice(0,-artist.length-1).trim(),credit:artist};
  }
  return {title:raw,credit:artist || style};
}

export function libraryIndex(item) {
  const id = songId(item);
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h;
}

// Each complete rotation includes every alternative once. Pinning the chosen
// song lets a player shuffle the other two without interrupting an audition.
export function highlights(songs, current, turn) {
  const other = songs.filter(song => songId(song) !== songId(current));
  const picks = current ? [current] : [];
  const count = Math.min(3 - picks.length, other.length);
  for (let i = 0; i < count; i++) {
    picks.push(other[(turn * 2 + i) % other.length]);
  }
  return picks;
}

export function neighbours(songs, current, before = 2, after = 4) {
  if (!songs.length) return [];
  const list = songs;
  const selected = list.findIndex(song => songId(current) === songId(song));
  if (selected < 0) return [];
  const offsets = [];
  for (let n = 1; n <= Math.max(before, after); n++) {
    if (n <= after) offsets.push(n);
    if (n <= before) offsets.push(-n);
  }
  const seen = new Set([selected]);
  const result = [];
  for (const offset of offsets) {
    const index = (selected + offset % list.length + list.length) % list.length;
    if (seen.has(index)) continue;
    seen.add(index);
    result.push({ offset, item:list[index] });
  }
  return result.sort((a, b) => a.offset - b.offset);
}

export function filterSongs(items, { term = '', order = 'recent', recent = false, starred = false, playing, favorites }) {
  const search = term.trim().toLocaleLowerCase();
  const names = item => String(item.title || item.name || '');
  const filtered = items.filter(item => {
    const id = songId(item);
    if (recent && !playing.has(id)) return false;
    if (starred && !favorites.has(id)) return false;
    return !search || [names(item),item.name,item.artist,item.style,item.album,item.titleRaw,item.styleRaw]
      .some(field => field && String(field).toLocaleLowerCase().includes(search));
  });
  if(order === 'order')return filtered;
  const plays = x => playing.get(songId(x)) || 0;
  const size = x => x.count || 0;
  return filtered.sort((a,b) => order === 'name' ? names(a).localeCompare(names(b)) :
    order === 'size' ? size(b) - size(a) : order === 'length' ? (b.length || 0) - (a.length || 0) :
    order === 'recent' ? plays(b) - plays(a) : 0);
}

// Only compare full personal performances. The record index intentionally
// excludes downloaded replays, fragments, aided runs and bonus variants.
// It is a title-level personal best, not a substitute for chart leaderboards.
export function personalBests(records, { musicKey, official, mode, lanes, hidden = false, fixed = false,
  noteMode='', noMiss=false, veil=false, normalize = x => x }) {
  const best = new Map();
  if (!musicKey) return best;
  for (const row of records) {
    if (!['free', 'ranked'].includes(row.category) || !Number.isFinite(row.accuracy)) continue;
    if (row.mode !== mode || row.lanes !== 6 || lanes !== 6 || row.musicKey !== musicKey) continue;
    if (Boolean(row.board?.split('/')[5] === 'bonus') !== hidden) continue;
    if (row.official && row.official !== official) continue;
    if (fixed && row.official) continue;
    if (row.adaptive || row.level === 'adaptive') continue;
    if ((row.noteMode||'')!==(noteMode||'') || !!row.noMiss!==!!noMiss || !!row.veil!==!!veil) continue;
    const level = row.rawNotes || row.level === 'original' ? 'original' : String(normalize(row.level));
    if (!best.has(level) || best.get(level).accuracy < row.accuracy) best.set(level, row);
  }
  return best;
}

// Keep the player's order and many-to-many membership. These objects retain
// references to source rows, not parsed scores or copies of the MIDI bytes.
export function playlistGroups(songs, playlists, imports) {
  const players = new Map();
  for (const item of songs) if (item?.kind !== 'audio' && item?.id) players.set(item.id,item);
  const used = new Set();
  const groups = playlists.map(playlist => {
    const items = [], seen = new Set();
    for (const id of playlist.songIds || []) {
      if (!players.has(id) || seen.has(id)) continue;
      items.push(players.get(id));
      seen.add(id);
      used.add(id);
    }
    return {id:'pl:'+playlist.id,playlist:playlist.id,name:playlist.name,items};
  });
  const copies = new Map();
  const local = [];
  for (const item of imports) {
    const links = [item.libraryId,...(item.libraryIds || [])].filter(id => id && players.has(id));
    if (!links.length) local.push(item);
    else for (const id of links) if (!copies.has(id)) copies.set(id,item);
  }
  const loose = [...players.values()].filter(x => !used.has(x.id));
  return {groups,loose,local,copies,players};
}

export function libraryCover(value) {
  // Covers chosen by the app are embedded bitmap data, never external URLs.
  return typeof value === 'string' && value.length < 16 * 1024 * 1024 &&
    /^data:image\/(?:png|jpe?g|gif|bmp|webp);base64,[A-Za-z0-9+/]/i.test(value) ? value : '';
}

// Retain audio-only entries and external edits while the sheet was open.
// Only membership of MIDI rows the user actually changed can be overwritten.
export function membershipChanges(ids, initial, selected, existing) {
  const removed = ids.filter(id => initial.has(id) && !selected.has(id) && existing.has(id));
  const before = new Set(ids);
  const added = [...selected].filter(id => !initial.has(id) && !before.has(id) && existing.has(id));
  return {added,removed};
}

// Fingerprint suffixes are a display hint, never a source for playing, scoring
// or rewarding a song. A verified music key supersedes the hint after import.
const suffix = fp => typeof fp==='string'?fp.match(/\|\d+\|[0-9a-f]+$/i)?.[0].toLowerCase():'';
export function catalogueLinks(catalogue, players, imports) {
  const keys=new Map(), hints=new Map(), aliases=new Map(), originals=new Map();
  for(const row of players.values()) {
    const fp=suffix(row.entry?.meta?.fp);
    if(row.musicKey) {
      if(!keys.has(row.musicKey))keys.set(row.musicKey,row);
    } else if(fp&&!hints.has(fp)) hints.set(fp,row);
  }
  for(const row of imports)if(!keys.has(row.id))keys.set(row.id,row);
  for(const item of catalogue) {
    const row=keys.get(item.musicKey)||hints.get(suffix(item.entry?.fp));
    if(!row)continue;
    aliases.set(item.id,row);
    originals.set(row.id,item);
  }
  return {aliases,originals};
}

// Each band previews an actual playable level. Return to the last chosen one,
// otherwise show the best completed level or the default for an unplayed band.
export function previewBands(grades,current,rawNotes,claimed,preferences={}) {
  let cap=0;
  return BANDS.map((entry,index)=>{
    const active=bandOf(current)===index;
    let best,level=entry.defaultLevel;
    for(let n=entry.min;n<=entry.max;n++){
      const record=grades.get(String(n));
      if(record&&(!best||completionUnits(record)>completionUnits(best)||
        completionUnits(record)===completionUnits(best)&&record.score>best.score)){
        best=record;level=n;
      }
    }
    level=active?current:preferences[index]||level;
    const raw=rawNotes&&active;
    const record=grades.get(raw?'original':String(level));
    cap+=BAND_BONUSES[index];
    return {...entry,index,active,level,raw,record,rating:ratingIndex(record),caption:ratingOf(record),
      reward:claimed<cap?BAND_BONUSES[index]:0};
  });
}

// Keep the recording order. The same MIDI may also belong to several user
// playlists. Its identity (and first-clear credit) does not depend on a sleeve.
export function albumGroups(items) {
  const albums = new Map();
  for (const item of items) {
    const {albumId, album:name} = item.entry || item;
    const id = albumId === 'album-0' ? 'selection' : albumId;
    if (!id || !name) continue;
    if (!albums.has(id)) albums.set(id, {id, name, official:true, items:[]});
    albums.get(id).items.push(item);
  }
  return [...albums.values()];
}
