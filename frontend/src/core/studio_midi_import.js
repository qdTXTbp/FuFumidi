import { onActivated, onDeactivated, onMounted, shallowReactive, shallowRef, watch } from 'vue';
import { t } from './i18n.js';

// The task drawer may request a live, validated local AI result. Store only
// an accessor here. Task logs, exported reports and saved settings stay clean.
export const studioAssistantRows = shallowReactive(new Map());
export const stagedMidi = shallowRef(null);
let selecting = false;

function refuse(job) {
  if (stagedMidi.value !== job) return;
  clearTimeout(job.timer);
  stagedMidi.value = null;
  job.app.toast(t('工程已变化，未添加音轨。请重新选择。'), 'warn');
}

export async function stageStudioMidi(app, song, tracks, current) {
  if (selecting || stagedMidi.value || !current()) return false;
  selecting = true;
  try {
    const id = song.studioId;
    if (app.currentId !== id) await app.selectSong(id);
    if (!current() || app.currentSong?.song !== song) return false;
    const job = { app, song, tracks, rev:song.studioRev };
    stagedMidi.value = job;
    job.timer = setTimeout(() => refuse(job), 12000);
    try { app.setView('edit'); }
    catch (e) { clearTimeout(job.timer); stagedMidi.value = null; throw e; }
    return true;
  } finally { selecting = false; }
}

// The editor owns undo and player refresh. Pass it one complete batch only
// after its canvas and the exact destination song are both active.
export function useStudioMidiImport(song, editor, merge) {
  const active = shallowRef(false);
  onMounted(() => { active.value = true; });
  onActivated(() => { active.value = true; });
  onDeactivated(() => { active.value = false; });
  watch([stagedMidi, active, song, editor], ([job, ready, target, canvas]) => {
    if (!job || !ready || !canvas) return;
    if (target !== job.song || job.app.currentSong?.song !== target ||
        target.studioRev !== job.rev || target.tracks.length + job.tracks.length > 256) return refuse(job);
    clearTimeout(job.timer);
    stagedMidi.value = null;
    try {
      if (merge(job.tracks) === false) throw new Error('not-ready');
      job.app.toast(t('已添加 MIDI 轨，可在编辑页撤销。'), 'ok');
    } catch { job.app.toast(t('无法添加 MIDI 轨'), 'warn'); }
  }, { flush:'post' });
}

export async function loadResultBytes(app, bridge, row, path) {
  let bytes;
  if (row) {
    const item = row.songId && app.songs.find(s => s.id === row.songId);
    bytes = row.bytes || item?.__bytes;
    if (!bytes && item?.__dbBytes) {
      try { bytes = (await bridge.dbSongGet(item.id))?.bytes; } catch { /* try local mirror */ }
    }
    if (!bytes) path = item?.meta?.path;
    if (item && !app.songs.includes(item)) throw new Error('missing');
  }
  if (!bytes && typeof path === 'string' && /\.midi?$/i.test(path) &&
      !/^[\\/]{2}/.test(path) && /^(?:[a-z]:[\\/]|\/)/i.test(path)) bytes = await bridge.readBinary(path);
  // Transfer a copy to the worker. Never detach held bytes or database cache.
  const copy = bytes instanceof ArrayBuffer ? new Uint8Array(bytes.slice(0)) : new Uint8Array(bytes || []);
  if (!copy.byteLength) throw new Error('missing');
  return copy;
}
