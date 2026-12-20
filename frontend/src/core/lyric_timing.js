const isLyric = event => event.type === 'lyric';
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined,{granularity:'grapheme'}) : null;

export function lyricUnits(line) {
  const letters = segmenter ? Array.from(segmenter.segment(line), x => x.segment) : Array.from(line);
  // Preserve punctuation and internal word spacing without charging another onset.
  const out = [];
  let prefix = '';
  for (const ch of letters) {
    if (/^[\p{P}\s]+$/u.test(ch)) {
      if (out.length) out[out.length-1] += ch;
      else prefix += ch;
    } else {
      out.push(prefix+ch);
      prefix = '';
    }
  }
  return out.length ? out : [line];
}

export function lyricOnsets(track) {
  const ticks = (track?.notes || []).filter(n => !n.muted && n.vel !== 0).map(n => n.start);
  return [...new Set(ticks.filter(Number.isFinite))].sort((a,b) => a-b);
}

export function parseTimedLyrics(text, song) {
  const offset = Number(text.match(/\[offset\s*:\s*([+-]?\d+)\]/i)?.[1] || 0);
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const times = [];
    const words = line.replace(/\[(\d+):(\d{1,2})(?:[.:](\d{1,3}))?\]/g,(_,m,s,ms) => {
      if (+s < 60) times.push((+m*60 + +s)*1000 + Number((ms || '').padEnd(3,'0')) - offset);
      return '';
    }).trim();
    if (!words) continue;
    for (const ms of times) {
      const tick = Math.round(song.secToTick(Math.max(0,ms/1000)));
      if (Number.isSafeInteger(tick) && tick >= 0) rows.push({tick,type:'lyric',text:words,enc:'utf8'});
    }
  }
  return rows.sort((a,b) => a.tick-b.tick);
}

// TXT has no timestamps. Reserve the syllable count of each line when
// possible, always leaving one onset for each remaining line.
export function placePlainLyrics(lines, onsets) {
  if (lines.length > onsets.length) return null;
  let next = 0;
  return lines.map((text,i) => {
    const tick = onsets[next];
    next = Math.min(next + lyricUnits(text).length, onsets.length - (lines.length - i - 1));
    return {type:'lyric', text, tick, enc:'utf8'};
  });
}

// LRC has millisecond precision. A high-PPQ song may read back a timestamp
// a couple of ticks after the onset. Snap both sides of every line boundary
// consistently so the preceding line cannot consume that onset.
function alignmentBounds(song, lines, onsets) {
  let head = 0;
  return lines.map(({tick}) => {
    while (head < onsets.length && onsets[head] < tick) head++;
    if (!head || onsets[head] === tick || !song.baseSec) return tick;
    const previous = onsets[head-1];
    return Math.round(song.baseSec(previous)*1000) === Math.round(song.baseSec(tick)*1000) ? previous : tick;
  });
}

// Build replacements on a single lyric track. A line never borrows from the next one.
export function planLyrics(song, track, onsets, mode, offsetMs = 0) {
  const lines = (track?.events || []).filter(e => isLyric(e) && e.text?.trim()).sort((a,b) => a.tick-b.tick);
  const changes = new Map(), skipped = [], missing = [];
  const bounds = mode === 'align' ? alignmentBounds(song,lines,onsets) : null;
  let head = 0;
  for (let i=0; i<lines.length; ++i) {
    const e = lines[i], limit = bounds?.[i+1] ?? lines[i+1]?.tick ?? (song.totalTicks+1);
    if (mode === 'offset') {
      const tick = Math.round(song.secToTick(Math.max(0,song.baseSec(e.tick)+offsetMs/1000)));
      if (Number.isSafeInteger(tick) && tick !== e.tick) changes.set(e,[{...e,tick}]);
      continue;
    }
    const words = lyricUnits(e.text);
    const ticks = [];
    if (mode === 'align') {
      while (head < onsets.length && onsets[head] < bounds[i]) missing.push(onsets[head++]);
      while (head < onsets.length && onsets[head] < limit && ticks.length < words.length) ticks.push(onsets[head++]);
    } else {
      const step = Math.min(Math.round((song.tpb || 480)/8),Math.floor((limit-e.tick)/words.length));
      if (step > 0) for (let j=0;j<words.length;++j) ticks.push(e.tick+j*step);
    }
    if (ticks.length < words.length) { skipped.push(e.tick); continue; }
    if (words.length === 1 && ticks[0] === e.tick) continue;
    changes.set(e,words.map((text,j) => ({...e,text,tick:ticks[j]})));
  }
  if (mode === 'align') while (head < onsets.length) missing.push(onsets[head++]);
  return {changes,skipped,missing};
}

export function rewriteLyrics(track, changes) {
  const before = track.events.filter(isLyric);
  const after = before.flatMap(e => changes.get(e) || [e]).sort((a,b) => a.tick-b.tick);
  const replace = items => {
    track.events = track.events.filter(e => !isLyric(e)).concat(items).sort((a,b) => a.tick-b.tick);
  };
  const fingerprint = JSON.stringify(after);
  replace(after);
  return () => {
    if (JSON.stringify(track.events.filter(isLyric)) !== fingerprint) return false;
    replace(before);
    return true;
  };
}
