import { watch, onScopeDispose } from 'vue';
import { t } from './i18n.js';
import { getActivePinia } from 'pinia';
import { useTabsStore } from '../stores/tabs';
import { useUpdateGuard, protectWrite } from './updateGuard';
import { ensureAudio } from '../audio.js';
import { trackColorOf } from './palette.js';
import { refreshArrangeDuration } from './arrange.js';

// Recorded material has a beat anchor but a real-time duration, even across tempo changes.
export function studioPartsEnd(song, tracks) {
  let end = 0;
  for (const tr of tracks) {
    if (tr.kind === 'audio') {
      const a = tr.audio;
      if (!a || tr.emptyAudio) continue;
      const start = song.baseSec((a.startBeat || 0) * song.tpb);
      const duration = Math.max(0, (a.durationMs || 0) - (a.skip || 0) - (a.trim || 0)) / 1000;
      const tick = song.secToTick(start + duration);
      if (Number.isFinite(tick)) end = Math.max(end, tick);
    } else {
      for (const n of tr.notes || []) {
        const tick = (n.startBeat + n.durBeat) * song.tpb;
        if (Number.isFinite(tick)) end = Math.max(end, tick);
      }
    }
  }
  return Math.ceil(end);
}

export function syncVocalClock(singer, song) {
  if (!song || singer.studio?.song !== song || song.smpte) return;
  const signatures = singer.sigMap || [], tempo = singer.tempoMap || [];
  if (Math.round(60e6 / singer.bpm) === song.tempoMap[0].us &&
    tempo.length === song.tempoMap.length && signatures.length === song.sigMap.length &&
    tempo.every((p,i) => Math.round(p.beat * song.tpb) === song.tempoMap[i].tick && Math.round(60e6/p.bpm) === song.tempoMap[i].us) &&
    signatures.every((p,i) => Math.round(p.beat * song.tpb) === song.sigMap[i].tick && p.num === song.sigMap[i].num && p.den === song.sigMap[i].den)) return;
  singer.bpm = 60e6 / song.tempoMap[0].us;
  singer.tempoMap = song.tempoMap.map(p => ({ beat:p.tick / song.tpb, bpm:60e6 / p.us }));
  singer.sigMap = song.sigMap.map(p => ({ beat:p.tick / song.tpb, num:p.num, den:p.den }));
}

function applyVocalClock(app, singer, song) {
  if (!song || song.smpte) return;
  const tempo = [{ tick:0, us:Math.round(60e6 / singer.bpm), sec:0 }];
  for (const p of singer.tempoMap || []) {
    const tick = Math.round(p.beat * song.tpb), prev = tempo[tempo.length-1];
    if (!Number.isFinite(tick) || tick <= prev.tick || !Number.isFinite(p.bpm) || p.bpm <= 0) continue;
    tempo.push({ tick, us:Math.round(60e6 / p.bpm), sec:prev.sec + (tick-prev.tick)*prev.us/1e6/song.tpb });
  }
  const meter = (singer.sigMap || []).map(p => ({ tick:Math.round(p.beat*song.tpb), num:p.num, den:p.den }));
  if (!meter.length || meter[0].tick !== 0) meter.unshift({ tick:0, num:4, den:4 });
  if (tempo.length === song.tempoMap.length && tempo.every((p,i) => p.tick === song.tempoMap[i].tick && p.us === song.tempoMap[i].us)
    && JSON.stringify(song.sigMap) === JSON.stringify(meter)) return;
  song.tempoMap.splice(0,song.tempoMap.length,...tempo);
  song.sigMap.splice(0,song.sigMap.length,...meter);
  song.initialBpm = Math.round(singer.bpm);
  song.totalSec = song.baseSec(song.totalTicks);
  song.studioRev++;
  if (app.currentId === song.studioId) {
    app.totalSec = song.totalSec;
    const {player} = ensureAudio();
    const playing = player.playing, tick = playing ? player.currentTick() : player.pausedTick;
    player.load(song);
    player.seekTick(Math.min(song.totalTicks, tick || 0));
    if (playing) player.play();
  }
}

// Observe the lazy singing store without loading its UI or models at startup.
export function useStudioLink(app) {
  const pinia = getActivePinia();
  const singer = () => pinia.state.value.singer;
  const studio = () => singer()?.studio;
  const tabs = useTabsStore();
  useUpdateGuard(() => {
    const s = studio(), state = singer();
    if (!s) return null;
    const saved = state.projectSaved;
    return !saved || saved.rev !== state.histRev || s.song.studioRev !== s.savedRev ||
      saved.meta !== JSON.stringify([state.meta,state.bpm,state.keySf,state.tempoMap,state.sigMap,state.sampleRate])
      ? 'UNSAVED' : null;
  });
  let lastDraft = '', drafting = false;
  async function draft() {
    const s = studio(), state = singer();
    const bridge = window.fuBridge?.project;
    if (!s || drafting || !bridge?.autosaveWrite) return;
    const signature = JSON.stringify([s.song.studioId,s.song.studioRev,state.histRev,state.meta,
      state.bpm,state.keySf,state.tempoMap,state.sigMap,state.sampleRate]);
    if (lastDraft === signature) return;
    const saved = state.projectSaved;
    if (saved && saved.rev === state.histRev && s.song.studioRev === s.savedRev &&
      saved.meta === JSON.stringify([state.meta,state.bpm,state.keySf,state.tempoMap,state.sigMap,state.sampleRate])) return;
    drafting = true;
    try {
      const {useSingerStore} = await import('../stores/singer');
      if (s !== studio()) return;
      // Drafts retain local references; only explicit saves embed the source files.
      const model = useSingerStore(pinia).projectSnapshot();
      const r = await protectWrite(() => bridge.autosaveWrite({
        docId:'studio-' + s.song.studioId, model, meta:{ kind:'studio', title:s.song.name }
      }));
      if (!r?.ok) throw Error(r?.error || '');
      lastDraft = signature;
    } catch (e) { app.toast(t('无法保存工程草稿') + ' ' + (e.message || ''),'warn'); }
    finally { drafting = false; }
  }
  const timer = setInterval(draft,60000);
  window.addEventListener('blur', draft);
  onScopeDispose(() => { clearInterval(timer); window.removeEventListener('blur',draft); });
  // Portable history is available even before the piano roll mounts.
  watch(() => studio()?.song.checkpointRevision, revision => {
    const song = studio()?.song;
    if (!revision || !song) return;
    syncVocalClock(singer(),song);
    if (app.currentSong?.song !== song) return;
    const item = app.currentSong;
    if (item.meta) item.meta.tracks = song.tracks.length;
    const controls = new Map(app.tracks.map(row=>[row.uid,row]));
    app.tracks = song.tracks.map((tr,index)=>({
      vol:1, mute:false, solo:false, pan:0, origProgram:tr.program,
      ...controls.get(tr.uid), index, uid:tr.uid, name:tr.name, ch:tr.ch,
      program:tr.program, isDrum:tr.isDrum, noteCount:tr.notes.length,
      color:trackColorOf(tr,index,{total:song.tracks.length,seed:song.name || ''}),
    }));
    const { player } = ensureAudio();
    const playing = player.playing, tick = playing ? player.currentTick() : player.pausedTick;
    const {loop,loopStart,loopEnd} = player;
    player.load(song);
    player.setScale(app.tempo);
    if (loop && loopStart < song.totalTicks && loopEnd > loopStart)
      player.setLoop(true,loopStart,Math.min(loopEnd,song.totalTicks));
    player.seekTick(Math.min(song.totalTicks,tick || 0));
    if (playing) player.play();
  });
  watch(() => singer()?.meta?.title, title => {
    const s = studio()?.song;
    if (!s || !title?.trim() || title === s.name) return;
    s.name = title.trim().slice(0,255);
    const entry = app.songs.find(it => it.studioOnly && it.id === s.studioId);
    if (entry) entry.name = s.name;
  });
  watch(studio, (next, previous) => {
    const old = previous?.song.studioId;
    if (old) {
      const index = app.songs.findIndex(x => x.id === old && x.studioOnly);
      if (index >= 0) app.songs.splice(index,1);
      tabs.forget(old);
      if (app.currentId === old) {
        ensureAudio().player.stop();
        app.currentId = null;
        app.playing = false;
        app.curSec = app.totalSec = app.progress = 0;
        app.tracks = [];
      }
    }
    if (!next) return;
    const song = next.song;
    app.songs.push({ id:song.studioId, studioOnly:true, name:song.name, song,
      meta:{ time:Date.now(), tracks:song.tracks.length, dur:song.totalSec, size:0 } });
    void app.selectSong(song.studioId);
  }, { immediate:true });
  watch(() => {
    const state = singer();
    return state?.studio && [state.studio.song.studioId, state.bpm, state.tempoMap, state.sigMap];
  }, (clock, prev) => {
    if (clock && clock[0] === prev?.[0]) applyVocalClock(app, singer(), studio().song);
  }, { deep:true });
  watch(() => {
    const state = singer(), song = state?.studio?.song;
    return song && [song, state.histRev, song.studioRev, app.currentId];
  }, value => {
    if (!value) return;
    const [song] = value;
    song.studioEndTick = studioPartsEnd(song, singer().tracks);
    refreshArrangeDuration(song);
    const item = app.songs.find(it => it.id === song.studioId);
    if (item?.meta) item.meta.dur = song.totalSec;
    if (app.currentId !== song.studioId) return;
    app.totalSec = song.totalSec;
    if (app.curSec > song.totalSec) app.seekSec(song.totalSec);
    app.progress = song.totalSec ? app.curSec / song.totalSec : 0;
  }, { immediate:true });
}
