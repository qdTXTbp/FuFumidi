// A file extension is not proof of MIDI. This runs before sending even the
// catalogue, before local writes and on the worker. No rendering, text decoding,
// allocation per note, note-count limit or dependence on the desktop parser.
export function midiSyncKey(value) {
  return typeof value === 'string' && value === value.trim() &&
    !/^(?:audio:|[a-z]+:\/\/)|[\\/\0-\x1f]/i.test(value) && /\.(?:mid|midi|kar|rmi|smf)$/i.test(value);
}

export function midiSyncRecord(row) {
  if (!midiSyncKey(row?.id) || (row.kind && row.kind !== 'midi')) return false;
  let meta = row.meta;
  if (typeof meta === 'string' && meta) {
    try { meta = JSON.parse(meta); } catch { return false; }
  }
  return (!meta?.kind || meta.kind === 'midi') && !/^audio:/i.test(meta?.localId || '');
}

function track(data, p, end) {
  let running = 0;
  function variable() {
    let value = 0;
    for (let n = 0; n < 4 && p < end; ++n) {
      const b = data[p++];
      value = (value << 7) | (b & 127);
      if (b < 128) return value;
    }
    return -1;
  }
  while (p < end) {
    if (variable() < 0 || p >= end) return false;
    let status = data[p];
    if (status >= 128) ++p;
    else if (running) status = running;
    else return false;
    if (status < 240) {
      running = status;
      const count = status >= 0xc0 && status < 0xe0 ? 1 : 2;
      if (count > end - p) return false;
      for (let i = 0; i < count; ++i) if (data[p++] >= 128) return false;
      continue;
    }
    if (status !== 0xff && status !== 0xf0 && status !== 0xf7) return false;
    const type = status === 0xff ? data[p++] : -1;
    const length = variable();
    if (length < 0 || length > end - p) return false;
    if (type === 0x2f) return length === 0 && p === end;
    p += length;
  }
  return false;
}

function smf(data, view, start, end) {
  if (end - start < 14 || view.getUint32(start) !== 0x4d546864) return false; // MThd
  const headerSize = view.getUint32(start + 4);
  const format = view.getUint16(start + 8), tracks = view.getUint16(start + 10);
  const division = view.getUint16(start + 12);
  if (headerSize < 6 || format > 2 || !tracks || !division ||
      (division & 0x8000 && !(division & 255))) return false;
  // Older FuFumidi versions wrote multi-track files tagged format 0.
  let p = start + 8 + headerSize;
  for (let i = 0; i < tracks; ++i) {
    if (end - p < 8 || view.getUint32(p) !== 0x4d54726b) return false; // MTrk
    const len = view.getUint32(p + 4);
    p += 8;
    if (len > end - p || !track(data, p, p + len)) return false;
    p += len;
  }
  return p === end;
}

export function midiSyncBytes(data) {
  if (!ArrayBuffer.isView(data) || data.BYTES_PER_ELEMENT !== 1 || data.length < 14) return false;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.getUint32(0) !== 0x52494646) return smf(data, view, 0, data.length);
  // RIFF RMID has one SMF data chunk, unlike RIFF WAVE. Never pass through
  // embedded sample banks or an unparsed suffix on a valid MIDI prefix.
  if (view.getUint32(4, true) !== data.length - 8 || view.getUint32(8) !== 0x524d4944) return false;
  let found = false, p = 12;
  while (p < data.length) {
    if (data.length - p < 8) return false;
    const id = view.getUint32(p), len = view.getUint32(p + 4, true);
    p += 8;
    if (len > data.length - p) return false;
    if (id === 0x64617461) { // data
      if (found || !smf(data, view, p, p + len)) return false;
      found = true;
    } else if (id === 0x4c495354) { // LIST INFO / UNFO
      if (len < 4 || ![0x494e464f, 0x554e464f].includes(view.getUint32(p))) return false;
    } else if (id !== 0x4a554e4b && id !== 0x44495350) return false; // JUNK / DISP
    p += len + (len & 1);
  }
  return found && p === data.length;
}
