// All lyric positions stay in project ticks. Convert only at display and export.
export function collectLyrics(song) {
  const items = [];
  const seen = new Set();
  for (const tr of song?.tracks || []) for (const ev of tr.events || []) {
    if (ev.type !== 'lyric' || !ev.text?.trim()) continue;
    const text = ev.text.trim();
    const key = ev.tick + '|' + text;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ tick: ev.tick, text, ev });
  }
  items.sort((a,b) => a.tick-b.tick);
  // A skipped line still ends the previous phrase. Simultaneous translations
  // share the next distinct timestamp, including for subtitle export.
  let stop = song?.totalTicks;
  for (let i=items.length-1;i>=0;--i) {
    if (items[i+1]?.tick > items[i].tick) stop = items[i+1].tick;
    if (stop > items[i].tick) items[i].endTick = stop;
  }
  return items;
}

export function selectionForSinger(rows, checked, range) {
  const explicit = checked.size > 0;
  const selectedRows = [];
  for (const row of rows) {
    if (explicit ? !checked.has(row.ev) : (!range || row.tick < range.from || row.tick >= range.to)) continue;
    const endTick = explicit ? row.endTick : Math.min(row.endTick ?? range.to, range.to);
    selectedRows.push({ tick: row.tick, text: row.text, endTick });
  }
  return {
    selectedRows,
    range: !explicit && range ? { startTick: range.from, endTick: range.to } : undefined,
  };
}

export function formatSubtitles(rows, song) {
  function stamp(ms) {
    const pad = v => String(v).padStart(2, '0');
    return pad(Math.floor(ms/3600000)) + ':' + pad(Math.floor(ms/60000)%60) + ':' +
      pad(Math.floor(ms/1000)%60) + ',' + String(ms%1000).padStart(3,'0');
  }
  const cues = [];
  for (const row of rows) {
    const last = cues[cues.length-1];
    const start = Math.round(song.baseSec(row.tick)*1000);
    if (last?.start === start) last.text += '\n' + row.text;
    else cues.push({ start, text: row.text });
  }
  return cues.map(({ start, text }, i) => {
    const tail = Math.min(Math.round(song.totalSec*1000) || start+3000, start+3000);
    const end = cues[i+1]?.start ?? (tail > start ? tail : start+1000);
    return (i+1)+'\n'+stamp(start)+' --> '+stamp(end)+'\n'+text+'\n';
  }).join('\n');
}

export function moveLyric(song, event, tick) {
  if (!Number.isSafeInteger(tick) || tick < 0 || tick > Math.min(0x0fffffff, song.totalTicks) || event.tick === tick) return false;
  const tr = song.tracks.find(track => track.events?.includes(event));
  if (!tr) return false;
  event.tick = tick;
  tr.events.sort((a,b) => a.tick-b.tick);
  return true;
}
