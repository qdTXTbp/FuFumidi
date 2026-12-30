// Audio-library lyrics stay in the recording's time domain. MIDI timing and
// playback rate do not belong here. Match the editor's positive-offset rule.
const lrcTag = /\[(\d{1,6}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const metadataTag = /\[(?:ar|al|ti|au|by|re|ve|length|offset|tool|la|id)\s*:[^\[\]\r\n]*\]/gi;
const wordTag = /<\d{1,6}:\d{1,2}(?:[.:]\d{1,3})?>/g;

export function parseAudioLyrics(source, row = {}) {
  const text = String(source || '').slice(0, 524288).replace(/^\uFEFF/, '');
  const offset = Number(text.match(/\[offset\s*:\s*([+-]?\d{1,9})\s*\]/i)?.[1] || 0);
  const start = Math.max(0, Number(row.startSec) || 0);
  const end = Number(row.endSec) || (row.duration > 0 ? start + Number(row.duration) : Infinity);
  const startMs = Math.round(start * 1000), endMs = Math.round(end * 1000);
  const plain = [], byTime = new Map();
  let timed = false;
  // Limit expansion of malformed files containing thousands of duplicate tags.
  let budget = 1048576;
  for (const raw of text.split(/\r\n?|\n/)) {
    const times = [];
    const content = raw.replace(metadataTag, '').replace(lrcTag, (_, m, s, fraction) => {
      if (+s < 60 && times.length < 128) {
        times.push((+m * 60 + +s) * 1000 + Number((fraction || '').padEnd(3,'0')) - offset);
      }
      return '';
    }).replace(wordTag, '').trim();
    if (!times.length) {
      if (content && !timed && plain.length < 16000) plain.push({sec:null, text:content});
      continue;
    }
    timed = true;
    for (const stamp of times) {
      if ((budget -= content.length + 1) < 0 || byTime.size >= 16000) break;
      // Per-file sidecars include all CUE tracks. Never show a previous or
      // subsequent track's lines on the current track, including at the cut.
      if ((startMs > 0 && stamp < startMs) || stamp >= endMs) continue;
      const ms = Math.max(0, stamp - startMs);
      if (!byTime.has(ms)) byTime.set(ms, new Set());
      if (content) byTime.get(ms).add(content);
    }
    if (budget < 0 || byTime.size >= 16000) break;
  }
  // Same-stamp translations stay together. Empty timed rows explicitly end
  // the last line during an instrumental gap, even when the audio is paused.
  const lines = timed
    ? Array.from(byTime, ([ms, words]) => ({sec:ms/1000, text:[...words].join('\n')})).sort((a,b) => a.sec-b.sec)
    : plain;
  return {timed, lines};
}

export function audioLyricIndex(lines, sec) {
  if (!lines?.length || lines[0].sec == null || !Number.isFinite(sec)) return -1;
  let lo = 0, hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid].sec <= sec) lo = mid + 1;
    else hi = mid;
  }
  return lines[lo-1]?.text ? lo-1 : -1;
}

// Only write changed display fields, never anything originating from the
// source index (path, clip boundaries, hashes or playback information).
const editable = ['title', 'artist', 'album', 'genre', 'year', 'trackNumber', 'tags'];
export function audioLabelPatch(row, draft) {
  const patch = {};
  for (const key of editable) {
    if (!Object.hasOwn(draft, key)) continue;
    const clean = value => key === 'trackNumber'
      ? Math.min(99999, Math.max(0, Math.trunc(Number(value) || 0)))
      : String(value ?? '').replace(/[\0-\x1f]/g, ' ').trim().slice(0, 300);
    const value = clean(draft[key]);
    if (value !== clean(row[key])) patch[key] = value;
  }
  return patch;
}

function coverKey(row) {
  if (!row?.id || !(row.embedded || row.coverVersion)) return '';
  // A relocated copy can have the same content and timestamp as an
  // unavailable original. A visible slot must retry the new location.
  return [row.id, row.fp, row.mtimeMs, row.coverVersion || 0, row.path].join(':');
}

// Bound both decoded-cover requests and the encoded cache. Reusing a promise
// for the same artwork avoids simultaneous FFmpeg runs in the grid and player.
export function createAudioCoverPool(read, {limit=48, bytes=6*1024*1024, concurrency=2} = {}) {
  const images = new Map(), pending = new Map(), queue = [];
  let cost = 0, active = 0;
  const workers = Math.max(1, Math.min(4, Math.trunc(concurrency) || 1));
  function remember(key, src) {
    const size = src.length * 2;
    if (size > bytes || limit < 1) return;
    images.set(key, src);
    cost += size;
    while (images.size > limit || cost > bytes) {
      const first = images.keys().next().value;
      cost -= images.get(first).length * 2;
      images.delete(first);
    }
  }
  async function run({id,key,resolve}) {
    active++;
    try {
      const result = await read(id);
      const data = result?.data || '';
      if (typeof data !== 'string' || !/^data:image\/(?:jpeg|png|webp);base64,[a-z0-9+/]+=*$/i.test(data)) {
        resolve('');
        return;
      }
      remember(key, data);
      resolve(data);
    } catch {
      // Missing disks and temporary decoder failures can be retried later.
      resolve('');
    } finally {
      pending.delete(key);
      active--;
      drain();
    }
  }
  function drain() {
    while (queue.length && active < workers) {
      const item = queue.shift();
      if (item.wanted.some(check => check())) {
        // Once a read starts its callers only need the shared promise.
        item.wanted = null;
        void run(item);
      }
      else { pending.delete(item.key); item.resolve(''); }
    }
  }
  function load(row, wanted = () => true) {
    const key = coverKey(row);
    if (!key || !wanted()) return Promise.resolve('');
    if (images.has(key)) {
      const src = images.get(key);
      images.delete(key);
      images.set(key, src);
      return Promise.resolve(src);
    }
    const task = pending.get(key);
    if (task) {
      task.wanted?.push(wanted);
      return task.promise;
    }
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    const job = {key,id:row.id,wanted:[wanted],promise,resolve};
    pending.set(key,job);
    if (queue.length >= 96) {
      // Fast scrolling can enqueue obsolete rows faster than they can decode.
      for (let i = queue.length-1; i >= 0; --i) {
        const old = queue[i];
        if (old.wanted.some(check => check())) continue;
        queue.splice(i,1);
        pending.delete(old.key);
        old.resolve('');
      }
      // Preserve the latest viewport even when a full page of thumbnails
      // still reports visible while its replacement is being mounted.
      if (queue.length >= 96) {
        const old = queue.shift();
        pending.delete(old.key);
        old.resolve('');
      }
    }
    queue.push(job);
    drain();
    return promise;
  }
  return {load};
}

const covers = createAudioCoverPool(id => window.fuBridge?.localAudio?.detail(id,'cover'));
export const loadAudioCover = covers.load;

const bound = new WeakMap();
let observer;
function renderCover(el, visible) {
  const entry = bound.get(el);
  if (!entry || visible === entry.visible) return;
  entry.visible = visible;
  if (!visible) {
    el.style.visibility = 'hidden';
    el.removeAttribute('src');
    return;
  }
  const wanted = () => bound.get(el) === entry && entry.visible;
  void loadAudioCover(entry.row, wanted).then(src => {
    if (!src || !wanted()) return;
    el.src = src;
    el.style.visibility = '';
  });
}
function attach(el, binding) {
  const row = binding.value;
  const key = coverKey(row);
  if (key === bound.get(el)?.key) return;
  observer?.unobserve(el);
  bound.set(el, {row,key,visible:false});
  el.style.visibility = 'hidden';
  el.removeAttribute('src');
  if (!key) return;
  if (typeof IntersectionObserver !== 'function') return renderCover(el, true);
  // Observe a sized artwork slot. A hidden <img> has no box of its own, so use
  // visibility instead of display:none while it is waiting for the viewport.
  observer ||= new IntersectionObserver(entries => {
    for (const entry of entries) renderCover(entry.target, entry.isIntersecting);
  }, {rootMargin:'128px'});
  observer.observe(el);
}
export const vAudioCover = {
  mounted:attach,
  updated:attach,
  unmounted(el) {
    observer?.unobserve(el);
    bound.delete(el);
  },
};
