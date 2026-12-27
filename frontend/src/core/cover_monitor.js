import { localAudioURL } from './cover_timeline.js';

// The desktop preview bridge returns at most 15 s of stereo PCM16. Measure
// just the selected interval. Stereo power avoids cancelling anti-phase audio.
export function phraseRms(bytes, seconds) {
  if (!(bytes instanceof Uint8Array) || !Number.isFinite(seconds) || seconds <= 0 ||
      seconds > 15.001 || bytes.byteLength < 48 || bytes.byteLength > 48000 * 4 * 15 + 4096) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = i => String.fromCharCode(...bytes.subarray(i,i+4));
  const u16 = i => view.getUint16(i,true);
  const u32 = i => view.getUint32(i,true);
  if (tag(0) !== 'RIFF' || u32(4) !== bytes.length - 8 || tag(8) !== 'WAVE') return null;
  let pcm = false;
  for (let p = 12; p+8 <= bytes.length;) {
    const id = tag(p), size = u32(p+4);
    p += 8;
    if (p + size > bytes.length) return null;
    if (id === 'fmt ') {
      pcm = size === 16 && u16(p) === 1 && u16(p+2) === 2 && u32(p+4) === 48000 &&
        u16(p+12) === 4 && u16(p+14) === 16;
    }
    if (id === 'data') {
      const frames = Math.round(seconds*48000);
      if (!pcm || !frames || size % 4 !== 0 || size/4 < frames - 480 || !size) return null;
      const end = p + Math.min(size, frames * 4);
      let energy = 0;
      for (let i=p; i<end; i+=2) energy += view.getInt16(i,true) ** 2;
      return Math.sqrt(energy / ((end-p)/2)) / 32768;
    }
    p += size + (size % 2);
  }
  return null;
}

// Only turn down louder sources. A silent backing track must not mute an
// entire comparison, and a bad file must not change the playback clock.
export async function monitorGains(tracks, phrase, preview, current) {
  const seconds = phrase.end - phrase.start;
  const levels = new Map();
  if (!(seconds >= .1 - 1e-8 && seconds <= 15.001)) return null;
  const paths = new Map();
  for (const row of tracks) {
    if (!row || !localAudioURL(row.path) || row.start > phrase.start+.01 || row.end < phrase.end-.01) continue;
    const at = Math.max(0,phrase.start + (row.offset || 0));
    const key = JSON.stringify([row.path,at]);
    if (!paths.has(key)) paths.set(key, {path:row.path,at,ids:[]});
    paths.get(key).ids.push(row.id);
  }
  const pending = [...paths.values()];
  async function read() {
    while (pending.length && current()) {
      const {path,at,ids} = pending.shift();
      let rms;
      try { rms = phraseRms(await preview(path,at),seconds); }
      catch { continue; }
      if (rms > .001) for (const id of ids) levels.set(id,rms);
    }
  }
  await Promise.all([read(),read()]);
  if (!current() || levels.size < 2) return null;
  const target = Math.min(...levels.values());
  return Object.fromEntries([...levels].map(([id,level]) => [id,target/level]));
}
