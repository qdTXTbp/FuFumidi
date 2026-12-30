'use strict';
const {directMediaPath}=require('./direct-media-path');

// The main process supplies a selected manifest, and optionally directories the
// user has already granted. A playlist cannot add a directory to that grant.
// Results are candidates for the normal audio identity / content checks, never
// playback credentials. This module does not read or write any audio bytes.
const path = require('node:path');
const {promises: fs, constants} = require('node:fs');
const {setImmediate: yieldToMain} = require('node:timers/promises');

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_ROWS = 50000;
const MAX_LINE = 32768;
const AUDIO = /\.(?:mp3|wav|wave|flac|m4a|m4b|aac|ogg|oga|opus|alac|aiff?|aifc|ape|wma|wv|wavpack|caf|dsf|dff|dts)$/i;
const FORMATS = new Set(['m3u', 'm3u8', 'pls', 'cue']);
const formatOf = file => path.extname(file).slice(1).toLowerCase();
const isAudioPlaylist = file => typeof file === 'string' && FORMATS.has(formatOf(file));
const failure = code => Object.assign(new Error(code), {code});
const unquote = value => value.trim().replace(/^"(.*)"$/, '$1');
const text = str => String(str ?? '').replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, ' ').trim().slice(0, 1024);
const duration = value => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

// Parse Windows paths conservatively even on another host. Do not decode URL
// escapes, expand environment variables, execute options, or resolve shortcuts.
function localPath(input, base) {
  if (typeof input !== 'string' || !input || input.length > MAX_LINE ||
      /^[\\/]{2}/.test(input) || /[\x00-\x1f\x7f-\x9f\u2028\u2029<>|"*?]/.test(input))
    throw failure('UNSAFE_PATH');
  const file = input.replace(/[\\/]/g, path.sep);
  const absolute = path.isAbsolute(file);
  if ((!absolute && !base) || (process.platform === 'win32' && absolute && !/^[A-Za-z]:\\/.test(file)))
    throw failure('UNSAFE_PATH');
  const parts = file.slice(path.parse(file).root.length).split(path.sep);
  if (parts.length > 128 || (!absolute && file.includes(':')) || parts.some(p => p !== '.' && (
    p.includes(':') || /[. ]$/.test(p) ||
    /^(?:con|conin\$|conout\$|prn|aux|nul|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i.test(p)
  ))) throw failure('UNSAFE_PATH');
  return absolute ? path.resolve(file) : path.resolve(base, file);
}

function within(root, file) {
  const rel = path.relative(root, file);
  return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function authorizedPath(ref, base, roots) {
  const file = localPath(ref, base);
  if (!AUDIO.test(file)) throw failure('NOT_AUDIO');
  const allowed = roots.find(root => within(root, file) &&
    (root !== path.parse(root).root || path.dirname(file) === root));
  if (!allowed) throw failure('OUTSIDE_ROOT');
  return path.join(allowed, path.relative(allowed, file));
}

async function regularFile(file, signal) {
  // lstat each ancestor *before* following a deeper path. Reject junctions,
  // symlinks, hard links, devices and directories, including for the manifest.
  const root = path.parse(file).root;
  let dir = root;
  for (const part of file.slice(root.length).split(path.sep)) {
    signal?.throwIfAborted();
    dir = path.join(dir, part);
    const st = await fs.lstat(dir);
    if (st.isSymbolicLink()) throw failure('LINK');
    if (dir !== file) {
      if (!st.isDirectory()) throw failure('NOT_DIRECTORY');
      continue;
    }
    if (!st.isFile() || st.nlink !== 1) throw failure('NOT_REGULAR');
    if (!directMediaPath(file, await fs.realpath(file))) throw failure('LINK');
    return st;
  }
  throw failure('NOT_REGULAR');
}

async function readManifest(file, signal) {
  const st = await regularFile(file, signal);
  if (st.size > MAX_BYTES) throw failure('PLAYLIST_LIMIT');
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    // Bound the read even if another process replaces or appends to the list.
    const check = async () => {
      const s = await handle.stat();
      if (!s.isFile() || s.nlink !== 1 || s.dev !== st.dev || s.ino !== st.ino ||
          s.size !== st.size || s.mtimeMs !== st.mtimeMs || s.ctimeMs !== st.ctimeMs)
        throw failure('PLAYLIST_CHANGED');
    };
    await check();
    const bytes = Buffer.alloc(st.size);
    let at = 0;
    while (at < bytes.length) {
      signal?.throwIfAborted();
      const {bytesRead} = await handle.read(bytes, at, bytes.length - at, at);
      if (!bytesRead) throw failure('PLAYLIST_CHANGED');
      at += bytesRead;
    }
    await check();
    return bytes;
  } finally { await handle.close(); }
}

function decode(bytes, format) {
  const bom = bytes.length > 1 ? bytes.readUInt16BE(0) : 0;
  // M3U8 is strictly UTF-8. For old local Chinese lists without a BOM try
  // GB18030 only if UTF-8 decoding failed, never a lossy path substitution.
  const legacy = format !== 'm3u8';
  const enc = legacy && bom === 0xfffe ? 'utf-16le' : legacy && bom === 0xfeff ? 'utf-16be' : 'utf-8';
  try {
    return new TextDecoder(enc, {fatal:true}).decode(bytes);
  } catch {
    if (legacy && enc === 'utf-8' && !bytes.subarray(0, 3).equals(Buffer.from([239,187,191]))) {
      try { return new TextDecoder('gb18030', {fatal:true}).decode(bytes); }
      catch { throw failure('PLAYLIST_ENCODING'); }
    }
    throw failure('PLAYLIST_ENCODING');
  }
}

function cueRange(start, end) {
  if (!Number.isSafeInteger(start) || start < 0 || (end != null && (!Number.isSafeInteger(end) || end <= start)))
    throw failure('INVALID_INDEX');
  return {startFrame:start, startSec:start / 75,
    ...(end == null ? {} : {endFrame:end, endSec:end / 75, durationSec:(end - start) / 75})};
}

// A comment / optional PLS field preserves CUE positions in FuFumidi without
// embedding commands for the media player. Other readers can ignore it.
function savedRange(value) {
  const m = /^(\d+)(?:,(\d+))?$/.exec(value);
  if (!m) throw failure('INVALID_INDEX');
  return cueRange(Number(m[1]), m[2] == null ? undefined : Number(m[2]));
}

async function parseM3u(lines, data) {
  let next = {};
  for (const [i, s] of lines.entries()) {
    if ((i & 511) === 0) await data.checkpoint();
    if (!s) continue;
    if (/^#EXT-X-/i.test(s)) throw failure('HLS_PLAYLIST');
    if (s[0] === '#') {
      const at = s.indexOf(':');
      if (at < 0) continue;
      const value = s.slice(at + 1).trim();
      switch (s.slice(1, at).toUpperCase()) {
        case 'PLAYLIST': data.name = text(value) || data.name; break;
        case 'EXTINF': {
          const comma = value.indexOf(',');
          if (comma >= 0) {
            next.title = text(value.slice(comma + 1));
            next.durationSec = duration(value.slice(0, comma));
          }
          break;
        }
        case 'EXTART': next.artist = text(value); break;
        case 'EXTALB': next.album = text(value); break;
        case 'FUFUMIDI-CUE': next.range = value; break;
      }
      continue;
    }
    data.add(i + 1, unquote(s), next);
    next = {};
  }
}

async function parsePls(lines, data) {
  const rows = new Map();
  let active = false;
  for (const [i, s] of lines.entries()) {
    if ((i & 511) === 0) await data.checkpoint();
    if (s.startsWith('[')) { active = /^\[playlist\]$/i.test(s); continue; }
    if (!active) continue;
    const pair = /^(File|Title|Length|Artist|Album|FufuCue)(\d{1,7})\s*=\s*(.*)$/i.exec(s);
    if (!pair || !Number(pair[2])) continue;
    const index = Number(pair[2]), key = pair[1].toLowerCase(), value = pair[3].trim();
    const row = rows.get(index) || {line:i + 1};
    if (key === 'file') {
      if (row.ref != null) { data.skip(i + 1, 'DUPLICATE_INDEX'); continue; }
      row.ref = unquote(value);
      row.line = i + 1;
    } else if (key === 'length') row.durationSec = duration(value);
    else if (key === 'fufucue') row.range = value;
    else row[key] = text(value);
    rows.set(index, row);
    if (rows.size > MAX_ROWS) throw failure('PLAYLIST_LIMIT');
  }
  for (const [i, key] of [...rows.keys()].sort((a,b) => a - b).entries()) {
    if ((i & 511) === 0) await data.checkpoint();
    const {line, ref, ...props} = rows.get(key);
    if (ref == null) data.skip(line, 'MISSING_FILE');
    else data.add(line, ref, props);
  }
}

async function parseCue(lines, data) {
  // INDEX 01 is the program start. Including INDEX 00 in the preceding slice
  // keeps the recording continuous. PREGAP/POSTGAP are not in the source file.
  let album = '', artist = '', file, track;
  async function finish() {
    if (!file) return;
    const {tracks, ref, line} = file;
    // A missing / reversed boundary would play unrelated tracks as one slice.
    // Reject that image while still importing subsequent independent FILEs.
    if (file.invalid || !tracks.length || tracks.some((t, i) =>
      t.frame == null || (i && t.frame <= tracks[i - 1].frame))) {
      data.skip(line, 'INVALID_CUE');
      return;
    }
    for (const [i, t] of tracks.entries()) {
      if (i && (i & 511) === 0) await data.checkpoint();
      data.add(t.line, ref, {album, artist:t.artist || artist, title:t.title, trackNumber:t.number,
        ...cueRange(t.frame, tracks[i + 1]?.frame)});
    }
  }
  for (const [i, s] of lines.entries()) {
    if ((i & 511) === 0) await data.checkpoint();
    const line = i + 1, key = s.split(/\s/, 1)[0].toUpperCase();
    const value = s.slice(key.length).trim();
    if (key === 'FILE') {
      await finish();
      const space = Math.max(value.lastIndexOf(' '), value.lastIndexOf('\t'));
      const ref = unquote(value.slice(0, space));
      const type = value.slice(space + 1);
      file = {line, ref, tracks:[], invalid:space <= 0 || !/^(?:WAVE|AIFF|MP3|FLAC|APE|WV)$/i.test(type)};
      track = null;
    } else if (key === 'TRACK') {
      if (!file) { data.skip(line, 'MISSING_FILE'); continue; }
      const m = /^(\d{1,4})\s+AUDIO$/i.exec(value);
      if (!m || !Number(m[1])) { file.invalid = true; continue; }
      track = {line, number:Number(m[1])};
      file.tracks.push(track);
      if (file.tracks.length > MAX_ROWS) throw failure('PLAYLIST_LIMIT');
    } else if (key === 'INDEX' && track) {
      const m = /^(\d{1,2})\s+(\d{1,6}):(\d{2}):(\d{2})$/.exec(value);
      if (!m || Number(m[3]) > 59 || Number(m[4]) >= 75) { file.invalid = true; continue; }
      if (Number(m[1]) !== 1) continue;
      if (track.frame != null) file.invalid = true;
      track.frame = (Number(m[2]) * 60 + Number(m[3])) * 75 + Number(m[4]);
    } else if (key === 'TITLE') {
      if (track) track.title = text(unquote(value));
      else data.name = album = text(unquote(value)) || data.name;
    } else if (key === 'PERFORMER') {
      if (track) track.artist = text(unquote(value));
      else artist = text(unquote(value));
    }
  }
  await finish();
}

/**
 * Select the manifest through a native dialog/drop first. Additional roots
 * must come from main-process grants, never from a line in the manifest.
 * Preserve file order and repetitions; CUE endSec is exclusive, absent at EOF.
 */
async function readAudioPlaylist(input, {signal, roots = []} = {}) {
  signal?.throwIfAborted();
  const file = localPath(input);
  if (!isAudioPlaylist(file)) throw failure('PLAYLIST_FORMAT');
  if (!Array.isArray(roots) || roots.length > 128) throw failure('PLAYLIST_ROOTS');
  const base = path.dirname(file), format = formatOf(file);
  const allowed = [base, ...roots.map(root => localPath(root))];
  const source = decode(await readManifest(file, signal), format);
  if (source.includes('\0')) throw failure('PLAYLIST_ENCODING');
  // Let cancellation and IPC through even during the parsing phase, before
  // the first asynchronous audio path check.
  const checkpoint = async () => { await yieldToMain(); signal?.throwIfAborted(); };
  const lines = [];
  for (const match of source.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    const line = match[0].replace(/[\r\n]/g, '');
    if (lines.length >= MAX_ROWS * 8 || line.length > MAX_LINE) throw failure('PLAYLIST_LIMIT');
    lines.push(line.trim());
    if ((lines.length & 2047) === 0) await checkpoint();
  }
  const errors = [], candidates = [], byPath = new Map();
  // A single long CUE filename may occur in thousands of slices.
  let previousRef, previousFile;
  const data = {
    checkpoint,
    name: path.basename(file, path.extname(file)),
    skip(line, code) {
      if (errors.length >= MAX_ROWS) throw failure('PLAYLIST_LIMIT');
      errors.push({line, code});
    },
    add(line, ref, props) {
      if (candidates.length >= MAX_ROWS) throw failure('PLAYLIST_LIMIT');
      try {
        if (ref !== previousRef) {
          try { previousFile = authorizedPath(ref, base, allowed); }
          catch (e) { previousFile = e; }
          previousRef = ref;
        }
        if (previousFile instanceof Error) throw previousFile;
        const path = previousFile;
        const {range, ...entry} = props;
        if (range != null) Object.assign(entry, savedRange(range));
        if (!byPath.has(path)) byPath.set(path, {path});
        candidates.push({line, source:byPath.get(path), entry:{path, ...entry}});
      } catch (e) { data.skip(line, e.code || 'INVALID_ENTRY'); }
    },
  };
  if (format === 'cue') await parseCue(lines, data);
  else if (format === 'pls') await parsePls(lines, data);
  else await parseM3u(lines, data);

  // Bounded I/O for large lists. Keep duplicates in the list but inspect one
  // source per CUE image / repeated path, independent of completion order.
  const files = [...byPath.values()];
  for (let i = 0; i < files.length; i += 8) {
    signal?.throwIfAborted();
    await Promise.all(files.slice(i, i + 8).map(async row => {
      try { await regularFile(row.path, signal); }
      catch (e) { row.error = e.code || 'FILE_ERROR'; }
    }));
  }
  signal?.throwIfAborted();
  const entries = [];
  for (const item of candidates) {
    if (item.source.error) data.skip(item.line, item.source.error);
    else entries.push(item.entry);
  }
  return {format, name:data.name, entries, skipped:errors.sort((a,b) => a.line - b.line)};
}

function exportRange(row) {
  if (row.startFrame == null && row.startSec == null && row.endFrame == null && row.endSec == null) return '';
  const start = row.startFrame ?? Math.round(row.startSec * 75);
  const end = row.endFrame ?? (row.endSec == null ? undefined : Math.round(row.endSec * 75));
  cueRange(start, end);
  return start + (end == null ? '' : ',' + end);
}

/** Return UTF-8 text only. Do not write until the user selects a destination. */
function formatAudioPlaylist(output, entries) {
  const file = localPath(output), base = path.dirname(file), format = formatOf(file);
  if (!isAudioPlaylist(file) || format === 'cue') throw failure('PLAYLIST_FORMAT');
  if (!Array.isArray(entries) || entries.length > MAX_ROWS) throw failure('PLAYLIST_LIMIT');
  const pls = format === 'pls';
  const lines = [pls ? '[playlist]' : '#EXTM3U'];
  let bytes = 0;
  for (const [i, row] of entries.entries()) {
    const source = localPath(row.path);
    if (!AUDIO.test(source)) throw failure('NOT_AUDIO');
    // Prefix a relative path so a filename starting with '#' remains a file.
    const target = within(base, source) ? '.' + path.sep + path.relative(base, source) : source;
    const title = text(row.title) || path.basename(source, path.extname(source));
    const n = i + 1, sec = duration(row.durationSec) ?? -1, range = exportRange(row);
    const artist = text(row.artist), album = text(row.album);
    const start = lines.length;
    if (pls) {
      lines.push('File' + n + '=' + target, 'Title' + n + '=' + title, 'Length' + n + '=' + Math.round(sec));
      if (artist) lines.push('Artist' + n + '=' + artist);
      if (album) lines.push('Album' + n + '=' + album);
      if (range) lines.push('FufuCue' + n + '=' + range);
    } else {
      lines.push('#EXTINF:' + sec + ',' + title);
      if (artist) lines.push('#EXTART:' + artist);
      if (album) lines.push('#EXTALB:' + album);
      if (range) lines.push('#FUFUMIDI-CUE:' + range);
      lines.push(target);
    }
    for (let j = start; j < lines.length; j++) {
      bytes += Buffer.byteLength(lines[j]) + 2;
      if (lines[j].length > MAX_LINE || bytes > MAX_BYTES - 128) throw failure('PLAYLIST_LIMIT');
    }
  }
  if (pls) lines.push('NumberOfEntries=' + entries.length, 'Version=2');
  return lines.join('\r\n') + '\r\n';
}

module.exports = {isAudioPlaylist, readAudioPlaylist, formatAudioPlaylist};
