import { buildSong, parseMidi } from './midi.js';

const musical = new Set(['program','bend','cc7','polytouch','chaintouch','lyric','marker','cue','text']);

// The worker exports real seconds, not the incoming tempo or meter. Format 2
// contains separate timelines and cannot safely be treated as one sequence.
export function readStudioMidi(bytes) {
  const parsed = parseMidi(bytes, {strict:true});
  if (parsed.format > 1 || !parsed.ticksPerBeat) throw new Error('MIDI');
  const source = buildSong(parsed);
  const tracks = [];
  for (const tr of source.tracks) {
    const events = tr.events.filter(e => musical.has(e.type));
    if (!tr.notes.length && !events.length && !tr.ccs.length) continue;
    const event = e => ({ ...e, tick:source.baseSec(e.tick) });
    const notes = tr.notes.map(n => ({ ...n, start:source.baseSec(n.start), end:source.baseSec(n.end) }));
    tracks.push({ index:tr.index, name:parsed.tracks[tr.index].name, nameEnc:tr.nameEnc, ch:tr.ch,
      program:tr.program, implicitProgram:tr.implicitProgram, notes, events:events.map(event), ccs:tr.ccs.map(event) });
  }
  if (!tracks.some(tr => tr.notes.length)) throw new Error('MIDI');
  return tracks;
}

function usedChannels(tracks) {
  const channels = new Set();
  for (const tr of tracks) {
    if (tr.notes.length || tr.ccs?.length || tr.events?.some(e => e.ch != null)) channels.add(tr.ch);
    for (const list of [tr.notes,tr.ccs,tr.events]) {
      for (const e of list || []) if (e.ch != null) channels.add(e.ch);
    }
  }
  return channels;
}

// Allocate once per source channel so a separate controller track continues
// to address the same notes. MIDI channel 10 remains the percussion channel.
export function planStudioChannels(song, selected) {
  const used = usedChannels(song.tracks);
  const incoming = usedChannels(selected);
  const mapping = new Map();
  const available = Array.from({length:16},(_,i) => i).filter(ch => ch !== 9 && !used.has(ch));
  let shared = false;
  for (const ch of incoming) {
    if (!used.has(ch) || ch === 9) {
      mapping.set(ch,ch);
      if (ch === 9 && used.has(ch)) shared = true;
    }
  }
  const free = available.filter(ch => !incoming.has(ch));
  for (const ch of incoming) {
    if (mapping.has(ch)) continue;
    if (!free.length) shared = true;
    mapping.set(ch, free.shift() ?? ch);
  }
  return { shared, mapping };
}

export function makeStudioImports(song, selected, title) {
  if (!song?.studioId || !selected.length || !selected.some(tr => tr.notes.length) ||
      song.tracks.length + selected.length > 256) throw new Error('MIDI');
  const { mapping } = planStudioChannels(song, selected);
  function tick(seconds) {
    const value = Math.round(song.secToTick(seconds));
    if (!Number.isSafeInteger(value) || value < 0 || value > 0x0fffffff) throw new Error('MIDI');
    return value;
  }
  const channel = ch => mapping.get(ch) ?? ch;
  const event = e => ({ ...e, tick:tick(e.tick), ...(e.ch == null ? {} : { ch:channel(e.ch) }) });
  return selected.map((source, i) => {
    const ch = channel(source.ch);
    return {
      uid: globalThis.crypto.randomUUID(), index: song.tracks.length+i,
      name: source.name || title + ' · ' + (source.index+1),
      nameEnc: source.name ? source.nameEnc : 'utf8',
      ch, isDrum: ch === 9, program:source.program, implicitProgram:source.implicitProgram,
      notes:source.notes.map(n => {
        const start = tick(n.start), end = Math.max(start + 1, tick(n.end));
        if (end > 0x0fffffff) throw new Error('MIDI');
        return { ...n, start, end, ch:channel(n.ch ?? source.ch) };
      }),
      ccs:source.ccs.map(event), events:source.events.map(event),
    };
  });
}
