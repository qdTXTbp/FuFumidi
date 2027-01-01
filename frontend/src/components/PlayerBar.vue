<script setup>
import { computed, nextTick, onBeforeUnmount, ref, reactive, watch } from 'vue';
import { pointerDrag } from '../core/direct-manipulation.js';
import { sliderAxis } from '../core/parameter.js';
import Icon from './Icon.vue';
import { useShortcutHints } from '../core/shortcut_hints.js';
const { hint: shortcutHint } = useShortcutHints();
import { useAppStore } from '../stores/app';
import { useListening } from '../stores/listening.js';
import { getPlayer, getCtx, getSynth } from '../audio.js';
import { t } from '../core/i18n.js';
import { playbackPrefs } from '../core/playback_prefs.js';
import { useSettingsStore } from '../stores/settings';
import { GM_INSTRUMENTS, gmByProgram, gmDisplayName } from '../core/gmInstruments.js';
import { initMidiOutput, setMidiOutEnabled, midiOutOn, midiOutOff, midiAllOff, getMidiOutDeviceName } from '../core/midiout.js';
import NumSlider from './NumSlider.vue';

const app = useAppStore();
const settingsStore = useSettingsStore();

/* 跳过空白片段：用户 2026-10-14 定「默认关，但给一个显眼的开关」——
   所以它常驻在播放栏（和循环/节拍器同排），一点即用，不必进设置页。 */
function toggleSkipSilence() {
  playbackPrefs.skipSilence = !playbackPrefs.skipSilence;
  app.applyPlaybackPrefs();
  try { settingsStore.save({ skip_silence: playbackPrefs.skipSilence }); } catch (e) {}
  app.toast(playbackPrefs.skipSilence ? t('跳空白：开') : t('跳空白：关'));
}
const state = app;
const audio = useListening();
const isAudio = computed(() => state.isAudio || (!app.currentSong && audio.audioMode));
const currentSong = computed(() => app.currentSong);
const totalStr = computed(() => app.totalStr);
const togglePlay = () => app.togglePlay();
const stopPlay = () => app.stopPlay();
const seekRatio = (r) => app.seekRatio(r);
const setTempo = (v) => app.setTempo(v);
const toggleMetro = () => app.toggleMetro();
const setVolume = (v) => app.setVolume(v);
const selectSong = (id) => app.selectSong(id);
const toast = (m, t) => app.toast(m, t);
const toggleTrackMute = (i) => app.toggleTrackMute(i);
const toggleTrackSolo = (i) => app.toggleTrackSolo(i);
const setTrackVol = (i, v) => app.setTrackVol(i, v);
const setTrackPan = (i, v) => app.setTrackPan(i, v);

// 播放中 rAF 会逐帧改写 state.progress；若用户在拖动进度条，则改为显示本地拖动值，
// 避免手指/鼠标拖到哪又被拉回播放头位置（表现为“进度条拖不动”）。
const canSeek = computed(() => !!currentSong.value && state.totalSec > 0);
const dragRatio = ref(null);
const curStr = computed(() => dragRatio.value === null ? app.curStr : fmtClock(dragRatio.value * app.totalSec));
const displayProgress = computed(() => dragRatio.value ?? state.progress);
const compact = ref(false);
const moreOpen = ref(false);

const pbStyle = computed(() => ({ '--fill': (displayProgress.value * 100) + '%' }));
const volStyle = computed(() => ({ '--fill': (state.volume * 100) + '%' }));
const tempoStyle = computed(() => ({ '--fill': ((state.tempo - 0.25) / 3.75) * 100 + '%' }));

function moveProgress(e, {payload: {axis, offset, deferred}}) {
  const ratio = Math.max(0, Math.min(1, axis.ratio(e) - offset));
  if (ratio === dragRatio.value) return;
  dragRatio.value = ratio;
  if (!deferred) seekRatio(ratio);
}
function endProgress(e, {payload: {deferred, origin}}) {
  const target = dragRatio.value;
  dragRatio.value = null;
  if (deferred && target !== origin && canSeek.value) seekRatio(target);
}
const progressDrag = pointerDrag({
  threshold: 1, consumeTap: true,
  start(e, {root}) {
    if (!canSeek.value) return false;
    root.focus({preventScroll:true});
    const rect = root.getBoundingClientRect();
    const axis = sliderAxis(rect, false, getComputedStyle(root).direction === 'rtl', 13);
    const origin = state.progress, delta = axis.ratio(e) - origin;
    dragRatio.value = origin;
    // Seeking beyond a practice loop clears it. Only the final release may
    // do that, even when the cursor crosses a boundary during the drag.
    // Long scores otherwise replace multiple SVG pages and rebuild the
    // synth queue for every intermediate pointer position. Preview locally
    // and seek once on release, including a click without any pointermove.
    let deferred = !isAudio.value && !!state.practice;
    if (!deferred && !isAudio.value) {
      let count = 0;
      for (const track of currentSong.value?.song?.tracks || []) {
        count += track.notes?.length || 0;
        if (count >= 50000) { deferred = true; break; }
      }
    }
    return {axis, rect, origin, deferred, offset:Math.abs(delta) <= axis.hit ? delta : 0};
  },
  move: moveProgress, tap: endProgress, commit: endProgress,
  cancel(reason, {payload: {origin, deferred}}) {
    const changed = dragRatio.value !== origin;
    dragRatio.value = null;
    onProgressLeave();
    if (changed && !deferred && reason !== 'source' && canSeek.value) seekRatio(origin);
  },
});
function onProgressDragStart(e) {
  if (e.button !== 0) return;
  const active = progressDrag.down(e);
  e.preventDefault();
  if (active) moveProgress(e, progressDrag.state);
}
function onProgressInput(e) {
  // Native keys and assistive technology keep the range's built-in behavior.
  if (progressDrag.active || !canSeek.value) { e.target.value = displayProgress.value; return; }
  seekRatio(Number(e.target.value));
}

/* ---------------- 进度条悬停预览（用户 2026-10-14 要求，仿参考截图） ----------------
   鼠标掠过进度条时：在指针上方给出「落点时间 (-剩余) / 总长」，并在条上落一根竖线。
   拖动过程中同样显示（拖动本身就是 pointermove）。纯展示层，不碰播放/跳转逻辑。
   时长格式：≥1 小时用 h:mm:ss（截图里的 2:00:31 / -1:41:48），否则 m:ss。 */
const hoverRatio = ref(-1);      // < 0 = 没在悬停
const hoverTipPct = ref(50);     // 气泡位置（已按气泡半宽夹过，贴边不溢出）
const TIP_HALF = 78;             // 气泡半宽上限（px）
function fmtClock(sec) {
  const s = Math.max(0, Math.floor(isFinite(sec) ? sec : 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return (h > 0 ? h + ':' : '') + mm + ':' + String(ss).padStart(2, '0');
}
const hoverTip = computed(() => {
  const d = state.totalSec || 0;
  if (hoverRatio.value < 0 || d <= 0) return '';
  const at = Math.max(0, Math.min(1, dragRatio.value ?? hoverRatio.value)) * d;
  return fmtClock(at) + ' (-' + fmtClock(Math.max(0, d - at)) + ') / ' + fmtClock(d);
});
function onProgressHover(e) {
  const el = e.currentTarget;
  // Follow the same bounds as sliderAxis during a drag. Measuring again on
  // every pointermove forces pending score-page layout on the input path.
  const rect = progressDrag.state?.payload.rect ?? el?.getBoundingClientRect?.();
  if (!rect || !rect.width) return;
  const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
  hoverRatio.value = x / rect.width;
  const half = Math.min(TIP_HALF, rect.width / 2);
  hoverTipPct.value = (Math.min(Math.max(x, half), rect.width - half) / rect.width) * 100;
}
function onProgressLeave() { hoverRatio.value = -1; }
watch([currentSong, isAudio, canSeek, () => state.practice], () => {
  progressDrag.cancel('source');
  onProgressLeave();
}, {flush:'sync'});
onBeforeUnmount(() => progressDrag.cancel('source'));

function stepTempo(d) { setTempo(Math.round((state.tempo + d) * 100) / 100); }
function commitTempo(input) {
  if (Number.isFinite(input.valueAsNumber)) setTempo(input.valueAsNumber);
  input.value = String(state.tempo);
}

/* ---------------- BPM 输入（BPM = 歌曲初始速度 × 倍率） ---------------- */
const bpmVal = computed({
  get: () => {
    const s = currentSong.value && currentSong.value.song;
    return Math.round((s ? s.initialBpm : 120) * state.tempo);
  },
  set: v => {
    const s = currentSong.value && currentSong.value.song;
    const b = parseFloat(v);
    if (!s || !isFinite(b) || b <= 0) return;
    setTempo(b / s.initialBpm);
  },
});

/* ---------------- MIDI 硬件输出 ---------------- */
const midiOn = ref(false);
const midiDevice = ref('');
function noteHandler(n, t, e) {
  const ctx = getCtx();
  const now = ctx ? ctx.currentTime : 0;
  const ch = n.ch != null ? n.ch : 0;
  midiOutOn(ch, n.midi, n.vel, t, now);
  midiOutOff(ch, n.midi, e, now);
}
async function toggleMidiOut() {
  if (midiOn.value) {
    midiOn.value = false;
    setMidiOutEnabled(false);
    midiAllOff();
    toast(t('已关闭 MIDI 硬件输出'));
    return;
  }
  const ok = await initMidiOutput();
  if (!ok) { toast(t('未找到 MIDI 输出设备，或系统不支持 Web MIDI'), 'warn'); return; }
  const p = getPlayer();
  if (p) { p.onNote = noteHandler; p.onStop = () => midiAllOff(); }
  midiOn.value = true;
  midiDevice.value = getMidiOutDeviceName();
  setMidiOutEnabled(true);
  toast(t('已连接 MIDI 输出：') + midiDevice.value, 'ok');
}

/* ---------------- 混音台弹窗 ---------------- */
const mixerOpen = ref(false);
// 音色选择：instrumentFor 为正在换音色的轨道序号；instQuery 为搜索词
const instrumentFor = ref(null);
const instQuery = ref('');
const instSearch = ref(null);
// 下标 0 对应第一轨；同时防止切歌后仍通过已失效的下标访问音色。
const instrumentTrack = computed(() => instrumentFor.value === null ? null : state.tracks[instrumentFor.value]);
let instTrigger = null;
function openInstrument(i, event) {
  instTrigger = event.currentTarget;
  instrumentFor.value = i;
  instQuery.value = '';
  nextTick(() => instSearch.value?.focus());
}
function closeInstrument() {
  const trigger = instTrigger;
  instTrigger = null;
  instrumentFor.value = null;
  instQuery.value = '';
  if (trigger && mixerOpen.value) nextTick(() => trigger.focus({ preventScroll: true }));
}
watch([mixerOpen, () => app.currentId], closeInstrument);
function instPicked(i, prog) { app.setTrackProgram(i, prog); instQuery.value = ''; }
function instReset(i) { app.setTrackProgram(i, -1); instQuery.value = ''; }
function instrumentNameOf(program) {
  const it = gmByProgram(program);
  return it ? gmDisplayName(program) : (program >= 0 ? (program + 1) : '');
}
function instrumentFamilyOf(program) {
  const it = gmByProgram(program);
  return it ? it.family : '';
}
const instFiltered = computed(() => {
  const q = instQuery.value.trim().toLowerCase();
  if (!q) return GM_INSTRUMENTS;
  return GM_INSTRUMENTS.filter(it =>
    it.name.toLowerCase().includes(q) ||
    it.englishName.toLowerCase().includes(q) ||
    it.family.toLowerCase().includes(q));
});
function panStyle(i) {
  const v = state.tracks[i]?.pan || 0;
  return { '--fill': ((v + 1) / 2) * 100 + '%' };
}
function panTitle(i) {
  const v = state.tracks[i]?.pan || 0;
  return t('声像 ') + (v > 0 ? 'R' + Math.round(v * 100) : v < 0 ? 'L' + Math.round(-v * 100) : t('中'));
}

function prev() {
  app.skip(-1);
}
function next() {
  app.skip(1);
}
const playMode = computed(() => state.playMode || 'order');
const modeIcon = computed(() => ({ order: 'modeOrder', once: 'modeOnce', shuffle: 'shuffle', repeatOne: 'repeat1', loopAll: 'repeatAll' }[playMode.value] || 'modeOrder'));
const modeTitle = computed(() => ({ order: t('顺序播放'), once: t('播完就停'), shuffle: t('随机播放'), repeatOne: t('单曲循环'), loopAll: t('列表循环') }[playMode.value] || t('播放模式')));
function cycleMode() { app.cyclePlayMode(); }

/* ---------------- 书签 & 睡眠定时 ---------------- */
const bkOpen = ref(false);
const bks = ref([]);
function refreshBks() { try { bks.value = app.bookmarksFor(); } catch (e) { bks.value = []; } }
function toggleBkList() { bkOpen.value = !bkOpen.value; sleepOpen.value = false; if (bkOpen.value) refreshBks(); }
function addBk() { app.addBookmark(); refreshBks(); }
function delBk(i) { app.removeBookmark(i); refreshBks(); }
function jumpBk(b) { try { app.jumpBookmarkSec(b.t); } catch (e) {} bkOpen.value = false; }
const sleepOpen = ref(false);
const nowTick = ref(Date.now());
setInterval(() => { nowTick.value = Date.now(); }, 1000);
const sleepLeftStr = computed(() => {
  if (!state.sleepUntil) return '';
  const left = Math.max(0, Math.round((state.sleepUntil - nowTick.value) / 60000));
  return ' ' + left + 'min';
});
const sleepTitle = computed(() => state.sleepUntil ? t('睡眠定时剩余约 ') + sleepLeftStr.value : t('睡眠定时'));
function setSleepMin(m) { app.setSleep(m); sleepOpen.value = false; }

/* ---------------- 音效调节（10 段 EQ + 低音增强 + 空间声） ---------------- */
const fxOpen = ref(false);
const EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const EQ_PRESETS = {
  flat: { name: '平直', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bass: 0, spatial: 0 },
  pop: { name: '流行', gains: [-1, 1, 3, 4, 3, 1, -1, -1, -1, -2], bass: 2, spatial: 0.3 },
  rock: { name: '摇滚', gains: [4, 3, 1, 0, -1, 0, 2, 3, 4, 4], bass: 4, spatial: 0.2 },
  classical: { name: '古典', gains: [2, 1, 0, 0, 0, 0, -1, -1, 0, 2], bass: 1, spatial: 0.5 },
  jazz: { name: '爵士', gains: [2, 2, 1, 2, -1, -1, 0, 1, 2, 3], bass: 2, spatial: 0.4 },
  vocal: { name: '人声', gains: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1], bass: 0, spatial: 0.2 },
  bass: { name: '低音增强', gains: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0], bass: 8, spatial: 0 },
};
const fx = reactive({ enabled: false, gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bass: 0, spatial: 0, preset: 'flat' });
function applyFx() {
  const syn = getSynth(); if (!syn) return;
  syn.setFxEnabled(fx.enabled); syn.setEqGains(fx.gains); syn.setBassBoost(fx.bass); syn.setSpatial(fx.spatial);
}
function fxSave() { try { localStorage.setItem('fufumidi_fx', JSON.stringify({ enabled: fx.enabled, gains: fx.gains, bass: fx.bass, spatial: fx.spatial, preset: fx.preset })); } catch (e) {} }
function fxLoad() {
  try {
    const s = JSON.parse(localStorage.getItem('fufumidi_fx') || 'null');
    if (s) { fx.enabled = !!s.enabled; if (Array.isArray(s.gains)) fx.gains = s.gains.slice(0, 10); fx.bass = s.bass || 0; fx.spatial = s.spatial || 0; fx.preset = s.preset || 'custom'; }
  } catch (e) {}
  applyFx();
}
fxLoad();
function fxToggle() { fx.enabled = !fx.enabled; applyFx(); fxSave(); }
function setEqGain(i, v) { fx.gains[i] = Math.round(v * 10) / 10; fx.preset = 'custom'; applyFx(); fxSave(); }
function setBass(v) { fx.bass = Math.round(v * 10) / 10; fx.preset = 'custom'; applyFx(); fxSave(); }
function setSpatial(v) { fx.spatial = Math.round(v * 100) / 100; applyFx(); fxSave(); }
function applyPreset(name) {
  const p = EQ_PRESETS[name]; if (!p) { fx.preset = 'custom'; fxSave(); return; }
  fx.preset = name; fx.enabled = true; fx.gains = p.gains.slice(); fx.bass = p.bass; fx.spatial = p.spatial;
  applyFx(); fxSave();
}
function toggleFxOpen() { fxOpen.value = !fxOpen.value; if (fxOpen.value) { fxLoad(); } }
const midiFade = ref(localStorage.getItem('fufumidi_crossfade') !== '0');
const crossfadeOn = computed(() => isAudio.value ? audio.prefs.fade>0 : midiFade.value);
const bypass = computed(() => isAudio.value && audio.prefs.direct);
async function standardOutput(){
  audio.prefs.direct=false;
  audio.savePrefs();
  if (app.isAudio) await app.applyAudioOutput();
}
async function toggleCrossfade() {
  const on = crossfadeOn.value;
  if(isAudio.value){
    audio.prefs.fade=on?0:1;
    if(!on)audio.prefs.gapless=false;
    audio.savePrefs();
    if(app.isAudio)await app.applyAudioOutput();
  } else {
    midiFade.value=!on;
    try { localStorage.setItem('fufumidi_crossfade', on ? '0' : '1'); } catch (e) {}
  }
  toast(on ? t('曲尾淡出已关闭') : t('曲尾淡出已开启'), 'ok');
}
</script>

<template>
  <footer class="playerbar" :class="{ compact, 'audio-player': isAudio }">
    <div class="pb-main">
      <div class="pb-transport">
        <button class="tp-btn" data-guide="pb-mode" :title="shortcutHint(t('播放模式：') + modeTitle, 'cycleMode')" :aria-label="t('播放模式')" @click="cycleMode" :class="{ on: playMode !== 'order' }"><Icon :name="modeIcon" :size="15" /></button>
        <button class="tp-btn" :title="shortcutHint(t('上一首'), 'prev')" :aria-label="t('上一首')" @click="prev" :disabled="!currentSong"><Icon name="prev" :size="17" /></button>
        <button class="tp-play" :class="{ playing: (state.playing || state.studioPlaying) }" :title="shortcutHint((state.playing || state.studioPlaying) ? t('暂停') : t('播放'), 'toggle')" @click="togglePlay">
          <Icon :name="(state.playing || state.studioPlaying) ? 'pause' : 'play'" :size="20" />
        </button>
        <button class="tp-btn" :title="t('停止')" :aria-label="t('停止')" @click="stopPlay" :disabled="!currentSong"><Icon name="stop" :size="16" /></button>
        <button class="tp-btn" :title="shortcutHint(t('下一首'), 'next')" :aria-label="t('下一首')" @click="next" :disabled="!currentSong"><Icon name="next" :size="17" /></button>
        <button class="tp-btn" data-guide="pb-bookmark" :title="t('添加书签（记录当前进度）')" @click="addBk" :disabled="!currentSong"><Icon name="bookmark" :size="15" /></button>
        <button v-if="bks.length" class="tp-btn" :class="{ on: bkOpen }" :title="t('书签列表')" @click="toggleBkList"><Icon name="chevron" :size="14" /></button>
        <button class="tp-btn" data-guide="pb-sleep" :class="{ on: state.sleepUntil > 0 }" :title="sleepTitle" @click="sleepOpen = !sleepOpen; bkOpen = false"><Icon name="clock" :size="15" /></button>
      </div>
      <!-- 书签/睡眠弹层必须 Teleport 到 body：.playerbar 带 overflow:hidden + backdrop-filter，
           留在内部会被裁剪/错位（与下方混音台同理） -->
      <Teleport to="body">
        <Transition name="mnu">
        <div v-if="bkOpen" class="pb-pop pb-pop-fixed">
          <div v-for="(b, i) in bks" :key="i" class="pb-pop-row">
            <button class="pb-pop-jump" @click="jumpBk(b)"><Icon name="target" :size="12" /> {{ b.label }}</button>
            <button class="pb-pop-del" :title="t('删除书签')" @click="delBk(i)"><Icon name="trash" :size="12" /></button>
          </div>
          <div v-if="!bks.length" class="pb-pop-empty">{{ t('暂无书签，点击目标按钮在当前进度添加') }}</div>
        </div>
        </Transition>
        <Transition name="mnu">
        <div v-if="sleepOpen" class="pb-pop pb-pop-fixed">
          <button v-for="m in [15, 30, 60, 90]" :key="m" class="pb-pop-jump" @click="setSleepMin(m)">{{ m }} {{ t('分钟') }}</button>
          <button class="pb-pop-jump" @click="setSleepMin(0)">{{ t('关闭定时') }}</button>
          <div v-if="state.sleepUntil" class="pb-pop-empty">{{ t('剩余约 ') + Math.max(0, Math.round((state.sleepUntil - Date.now()) / 60000)) + t(' 分钟') }}</div>
        </div>
        </Transition>
      </Teleport>
      <div class="pb-title">
        <b>{{ currentSong?.name || t('未选择曲目') }}</b>
        <small>{{ currentSong ? (currentSong.song ? currentSong.song.tracks.length + t(' 轨 · ') : '') + curStr + ' / ' + totalStr : isAudio ? t('添加本地音乐') : t('导入 MIDI 开始播放') }}</small>
      </div>
    </div>

    <div class="pb-progress">
      <div class="pb-time"><span>{{ curStr }}</span><span>{{ totalStr }}</span></div>
      <input id="pb-progress" name="pb-progress" type="range" :aria-label="t('播放进度')" min="0" max="1" step="0.0001" :style="pbStyle" :value="displayProgress"
             :disabled="!canSeek" :aria-valuetext="curStr+' / '+totalStr"
             @pointerdown="onProgressDragStart" @blur="progressDrag.cancel('blur')"
             @pointerenter="onProgressHover" @pointermove="onProgressHover" @pointerleave="onProgressLeave"
             @input="onProgressInput">
      <!-- ★ 悬停预览（用户 2026-10-14 要求，仿参考截图）：竖线落在指针处，气泡在正上方 -->
      <template v-if="hoverRatio >= 0 && hoverTip">
        <span class="pb-hoverline" :style="{ left: (hoverRatio * 100) + '%' }" aria-hidden="true"></span>
        <span class="pb-hovertip" :style="{ left: hoverTipPct + '%' }">{{ hoverTip }}</span>
      </template>
    </div>

    <div class="pb-right">
      <div class="pb-group pb-tools">
        <button v-if="!isAudio" class="tp-btn pb-tool-secondary" data-guide="pb-midiout" :class="{ 'toggle-on': midiOn }" :title="t('MIDI 硬件输出')" :aria-label="t('MIDI 硬件输出')" @click="toggleMidiOut"><Icon name="midiOut" :size="16" /></button>
        <button v-if="!isAudio" class="tp-btn pb-tool-secondary" data-guide="pb-skip-silence" :class="{ 'toggle-on': playbackPrefs.skipSilence }" :title="t('跳过空白片段（没有音符的段落自动跳过）')" :aria-label="t('跳过空白片段')" @click="toggleSkipSilence" :disabled="isAudio" :style="isAudio ? { opacity: .4 } : null"><Icon name="skipGap" :size="16" /></button>
        <button v-if="!isAudio" class="tp-btn pb-tool-secondary" data-guide="pb-metro" :class="{ 'toggle-on': state.metro }" :title="shortcutHint(t('节拍器'), 'metro')" :aria-label="t('节拍器')" @click="toggleMetro" :disabled="isAudio" :style="isAudio ? { opacity: .4 } : null"><Icon name="metro" :size="16" /></button>
        <button v-if="!isAudio" class="tp-btn pb-tool-secondary" data-guide="pb-mixer" :class="{ 'toggle-on': mixerOpen }" :title="t('混音台')" :aria-label="t('混音台')" @click="mixerOpen = !mixerOpen" :disabled="isAudio || !state.tracks.length" :style="isAudio ? { opacity: .4 } : null"><Icon name="mixer" :size="16" /></button>
        <button class="tp-btn pb-tool-secondary" data-guide="pb-fx" :class="{ 'toggle-on': fxOpen || fx.enabled }" :title="t('音效调节')" :aria-label="t('音效调节')" @click="toggleFxOpen"><Icon name="fx" :size="16" /></button>
        <button class="tp-btn pb-compact" :class="{ 'toggle-on': compact }" :aria-pressed="compact" :title="t('紧凑/完整播放栏')" :aria-label="t('紧凑/完整播放栏')" @click="compact = !compact"><Icon name="compact" :size="16" /></button>
        <button class="tp-btn pb-more" :class="{ 'toggle-on': moreOpen }" :title="t('更多播放工具')" :aria-label="t('更多播放工具')" @click="moreOpen = !moreOpen"><Icon name="menu" :size="16" /></button>
      </div>

      <div class="pb-group pb-tempo">
        <button class="chip-btn" @click="stepTempo(-0.05)" :title="t('减速')" :aria-label="t('减速')">−</button>
        <input id="pb-tempo" name="pb-tempo" class="num-input" :aria-label="t('速度倍率')" type="number" min="0.25" max="4" step="0.05" :value="state.tempo"
               @change="commitTempo($event.target)" @keydown.enter.prevent="$event.target.blur()" style="width:52px;text-align:center" :title="t('速度倍率')">
        <button class="chip-btn" @click="stepTempo(0.05)" :title="t('加速')" :aria-label="t('加速')">＋</button>
      </div>

      <div v-if="!isAudio" class="pb-group pb-bpm">
        <div class="bpm-wrap">
          <input id="pb-bpm" name="pb-bpm" class="num-input" :aria-label="t('BPM（修改后应用到歌曲）')" type="number" min="20" max="400" step="1" v-model.number="bpmVal" style="width:64px;text-align:center" :title="t('BPM（修改后应用到歌曲）')">
          <span class="bpm-lbl">BPM</span>
        </div>
      </div>

      <div class="pb-group pb-vol">
        <div class="vol-wrap">
          <span class="vol-ic"><Icon name="volume" :size="16" /></span>
          <NumSlider :model-value="state.volume" :default-value="0.85" @update:model-value="v => { setVolume(parseFloat(v)) }" :min="0" :max="1" :step="0.01" :range-style="volStyle" input-id="pb-volume" input-name="pb-volume" :aria-label="t('音量')" :input-width="46" no-input />
        </div>
      </div>
    </div>

    <Teleport to="body">
      <Transition name="mnu">
        <div v-if="moreOpen" class="pb-more-pop" role="menu" aria-label="更多播放工具">
          <template v-if="!isAudio">
          <button class="pb-more-item" :class="{ on: midiOn }" @click="toggleMidiOut(); moreOpen = false"><Icon name="midiOut" :size="15" /><span>{{ t('MIDI 硬件输出') }}</span></button>
          <button class="pb-more-item" :class="{ on: playbackPrefs.skipSilence }" :disabled="isAudio" @click="toggleSkipSilence(); moreOpen = false"><Icon name="skipGap" :size="15" /><span>{{ t('跳过空白片段') }}</span></button>
          <button class="pb-more-item" :class="{ on: state.metro }" :disabled="isAudio" @click="toggleMetro(); moreOpen = false"><Icon name="metro" :size="15" /><span>{{ t('节拍器') }}</span></button>
          <button class="pb-more-item" :class="{ on: mixerOpen }" :disabled="isAudio || !state.tracks.length" @click="mixerOpen = true; moreOpen = false"><Icon name="mixer" :size="15" /><span>{{ t('混音台') }}</span></button>
          </template>
          <button class="pb-more-item" :class="{ on: fxOpen || fx.enabled }" @click="toggleFxOpen(); moreOpen = false"><Icon name="fx" :size="15" /><span>{{ t('音效调节') }}</span></button>
        </div>
      </Transition>
    </Teleport>

    <!-- 混音台弹窗 -->
    <!-- 必须 Teleport 到 body：.playerbar 带 backdrop-filter，会为 fixed 后代创建包含块，
         导致 fixed 覆盖层被限制在播放条内而无法正常弹出（与 SideBar 弹窗做法一致） -->
    <Teleport to="body">
    <Transition name="ov">
      <div v-if="mixerOpen" class="mx-overlay" v-focus-trap role="dialog" aria-modal="true" :aria-label="t('混音台')" @keydown.esc.stop.prevent="mixerOpen = false" @click.self="mixerOpen = false">
      <div class="mx-card" :inert="!!instrumentTrack">
        <div class="mx-head">
          <b>{{ t('混音台') }}</b>
          <button class="icon-btn" @click="mixerOpen = false" :title="t('关闭')"><Icon name="close" :size="14" /></button>
        </div>
        <div class="muted small" style="padding:0 2px var(--sp-2)">{{ t('音量/静音/独奏/声像作用于 MIDI 通道：同一通道上的多条轨会一起变化') }}</div>
        <div v-if="!state.tracks.length" class="muted small" style="padding:var(--sp-3) var(--sp-1)">{{ t('当前曲目没有可混音的轨道') }}</div>
        <div v-for="(tr, i) in state.tracks" :key="i" class="mix-track">
          <span class="mt-color" :style="{ background: tr.color }"></span>
          <div class="mt-name">
            <b>{{ tr.name }}</b>
            <button v-if="!tr.isDrum" class="mt-inst" :title="t('点击更换音色')" @click="openInstrument(i, $event)">
              <small>{{ t(instrumentNameOf(tr.program)) }}<em v-if="instrumentFamilyOf(tr.program)"> · {{ t(instrumentFamilyOf(tr.program)) }}</em></small>
              <Icon name="target" :size="11" />
            </button>
            <small v-else>Ch {{ (tr.ch || 0) + 1 }} · {{ t('打击乐') }} · {{ tr.noteCount }}{{ t(' 音符') }}</small>
          </div>
          <div class="mt-ctl">
            <button class="chip-btn" :class="{ 'on-solo': tr.solo }" :title="t('独奏')" :aria-label="t('独奏')" :aria-pressed="!!tr.solo" @click="toggleTrackSolo(i)">S</button>
            <button class="chip-btn" :class="{ 'on-mute': tr.mute }" :title="t('静音')" :aria-label="t('静音')" :aria-pressed="!!tr.mute" @click="toggleTrackMute(i)">M</button>
          </div>
          <div class="mt-vol" :title="t('音量 ') + Math.round(tr.vol * 100) + '%'">
            <NumSlider :model-value="tr.vol" :default-value="1" :aria-label="tr.name + ' · ' + t('音量')" @update:model-value="v => { setTrackVol(i, parseFloat(v)) }" :min="0" :max="1" :step="0.01" :range-style="{ '--fill': tr.vol * 100 + '%' }" :input-width="46" no-input />
          </div>
          <div style="width:70px;display:flex;align-items:center;gap:var(--sp-2)" :title="panTitle(i)">
            <span class="muted small">L</span>
            <NumSlider :model-value="tr.pan" :default-value="0" :aria-label="tr.name + ' · ' + t('声像 ')" @update:model-value="v => { setTrackPan(i, parseFloat(v)) }" :min="-1" :max="1" :step="0.01" :range-style="panStyle(i)" :input-width="46" no-input />
            <span class="muted small">R</span>
          </div>
        </div>
      </div>
      <!-- 独立于可滚动的混音卡片，单轨和多轨时都为音色列表留出可用高度。 -->
      <Transition name="ov">
        <div v-if="instrumentTrack" class="mx-instr-mask" @click.self="closeInstrument" @keydown.esc.stop.prevent="closeInstrument">
          <div class="mx-instr" v-focus-trap role="dialog" aria-modal="true" :aria-label="t('选择音色')">
            <div class="mx-head">
              <b>{{ t('选择音色') }}</b>
              <button class="icon-btn" @click="closeInstrument" :title="t('关闭')"><Icon name="close" :size="14" /></button>
            </div>
            <div class="mx-inst-search">
              <Icon name="search" :size="13" />
              <input ref="instSearch" v-model="instQuery" class="text-input" :placeholder="t('搜索音色，如「钢琴」')" />
            </div>
            <div class="mx-inst-note">{{ t('这里只改变试听音色，不写入 MIDI 文件；要保存请到编辑页修改音色并按「保存」。') }}</div>
            <div class="mx-inst-list">
              <button v-for="it in instFiltered" :key="it.program" class="mx-inst-item"
                      :class="{ sel: it.program === instrumentTrack.program }" :aria-pressed="it.program === instrumentTrack.program"
                      @click="instPicked(instrumentFor, it.program)">
                <span class="muted small" style="width:32px;flex:none">{{ ('00' + (it.program + 1)).slice(-3) }}</span>
                <span class="mx-inst-names">
                  <b>{{ t(it.name) }}</b>
                  <small>{{ it.englishName }} · {{ it.family }}</small>
                </span>
              </button>
              <div v-if="!instFiltered.length" class="muted small" style="padding:var(--sp-3) var(--sp-1)">{{ t('没有匹配的音色') }}</div>
            </div>
            <div class="mx-inst-foot">
              <button class="btn sm ghost" @click="instReset(instrumentFor)">{{ t('恢复文件音色') }}</button>
              <button class="btn sm" @click="closeInstrument">{{ t('完成') }}</button>
            </div>
          </div>
        </div>
      </Transition>
      </div>
    </Transition>
    <!-- 音效调节弹窗 -->
    <Transition name="ov">
      <div v-if="fxOpen" class="mx-overlay" v-focus-trap role="dialog" aria-modal="true" :aria-label="t('音效调节')" @keydown.esc.stop.prevent="fxOpen = false" @click.self="fxOpen = false">
      <div class="mx-card">
        <div class="mx-head">
          <b>{{ t('音效调节') }}</b>
          <button class="icon-btn" @click="fxOpen = false" :title="t('关闭')"><Icon name="close" :size="14" /></button>
        </div>
        <div v-if="bypass" class="eq-toolbar" role="status">
          {{ t('直通输出会跳过均衡器') }}
          <button class="btn sm" @click="standardOutput">{{ t('标准 · EQ') }}</button>
        </div>
        <div class="eq-toolbar">
          <label class="eq-switch">
            <input type="checkbox" :checked="fx.enabled" :disabled="bypass" @change="fxToggle"><span>{{ t('启用音效') }}</span>
          </label>
          <label class="eq-switch" :title="isAudio ? t('开启淡入淡出会关闭无缝衔接') : t('曲尾轻微淡出，让歌曲间的过渡更顺滑')">
            <input type="checkbox" :checked="crossfadeOn" @change="toggleCrossfade"><span>{{ isAudio ? t('淡入淡出') : t('曲尾淡出') }}</span>
          </label>
          <select class="eq-preset" :aria-label="t('音效调节')" :disabled="bypass" :value="fx.preset" @change="applyPreset($event.target.value)">
            <option v-for="(p, k) in EQ_PRESETS" :key="k" :value="k">{{ t(p.name) }}</option>
            <option value="custom">{{ t('自定义') }}</option>
          </select>
        </div>
        <div class="eq-bands">
          <div v-for="(f, i) in EQ_FREQS" :key="i" class="eq-band" :title="f + ' Hz'">
            <span class="eq-val">{{ (fx.gains[i] > 0 ? '+' : '') + (fx.gains[i] || 0) }}</span>
            <NumSlider :model-value="fx.gains[i]" :default-value="0" :aria-label="f+' Hz · dB'" @update:model-value="v => { setEqGain(i, parseFloat(v)) }" :min="-12" :max="12" :step="0.5" :disabled="bypass" range-class="eq-vslider" :input-width="46" no-input />
            <span class="eq-hz">{{ f >= 1000 ? (f / 1000) + 'k' : f }}</span>
          </div>
        </div>
        <div class="eq-xrow">
          <span class="eq-lbl">{{ t('低音增强') }}</span>
          <NumSlider :model-value="fx.bass" :default-value="0" :aria-label="t('低音增强')" @update:model-value="v => { setBass(parseFloat(v)) }" :min="0" :max="12" :step="0.5" :disabled="bypass" range-class="eq-hslider" :range-style="{ '--fill': (fx.bass / 12 * 100) + '%' }" :input-width="46" no-input />
          <span class="eq-lbl">{{ t('空间声') }}</span>
          <NumSlider :model-value="fx.spatial" :default-value="0" :aria-label="t('空间声')" @update:model-value="v => { setSpatial(parseFloat(v)) }" :min="0" :max="1" :step="0.05" :disabled="bypass" range-class="eq-hslider" :range-style="{ '--fill': (fx.spatial * 100) + '%' }" :input-width="46" no-input />
        </div>
        <div class="eq-note">{{ t('提示：开启「启用音效」后调节实时生效，设置自动保存。') }}</div>
      </div>
      </div>
    </Transition>
    </Teleport>
  </footer>
</template>

<style scoped>
.pb-pop {
  position: absolute;
  bottom: calc(100% + 10px);
  left: 12px;
  z-index: 70;
  min-width: 190px;
  background: var(--surface);
  border: 1px solid var(--hairline);
  border-radius: var(--r-md);
  padding: var(--sp-2);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
/* Teleport 到 body 的弹层：相对视口定位在播放栏上方居中 */
.pb-pop-fixed {
  position: fixed;
  left: 50%;
  right: auto;
  bottom: calc(var(--playerbar-h) + 10px);
  transform: translateX(-50%);
  z-index: var(--z-modal, 1000);
}
.pb-pop-row { display: flex; gap: var(--sp-1); align-items: center; }
.pb-pop-jump { flex: 1; display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-2) var(--sp-3); border: 0; background: transparent; color: var(--ink); border-radius: var(--r-sm); cursor: pointer; font-size: var(--fs-md); text-align: left; }
.pb-pop-jump:hover { background: color-mix(in srgb, var(--accent-sapphire) 13%, var(--surface)); }
.pb-pop-del { border: 0; background: transparent; color: var(--stone); cursor: pointer; padding: var(--sp-2); border-radius: var(--r-sm); }
.pb-pop-del:hover { color: var(--t-err); }
.pb-pop-empty { padding: var(--sp-2) var(--sp-3); font-size: var(--fs-sm); color: var(--stone); }
.eq-toolbar { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); padding: var(--sp-1) 2px var(--sp-3); }
.eq-switch { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-md); color: var(--ink); cursor: pointer; }
.eq-switch input { accent-color: var(--accent); }
.eq-preset { background: var(--surface); color: var(--ink); border: 1px solid var(--hairline); border-radius: var(--r-md); padding: var(--sp-1) var(--sp-3); font-size: var(--fs-md); }
.eq-bands { display: flex; gap: var(--sp-3); justify-content: space-between; padding: var(--sp-2) 2px var(--sp-1); }
.eq-band { display: flex; flex-direction: column; align-items: center; gap: var(--sp-1); flex: 1; min-width: 0; }
.eq-band :deep(.numslider){width:24px;flex:none;justify-content:center;}
.eq-band :deep(.eq-vslider) { writing-mode: vertical-lr; direction: rtl; width: 24px; height: 120px; accent-color: var(--accent); }
.eq-hz { font-size: var(--fs-xs); color: var(--stone); }
.eq-val { font-size: var(--fs-xs); color: var(--steel); min-height: 13px; }
.eq-xrow { display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-3) 2px 2px; }
.eq-xrow :deep(input[type="range"]) { flex: 1; accent-color: var(--accent); }
.eq-lbl { font-size: var(--fs-sm); color: var(--steel); flex: none; }
.eq-note { padding: var(--sp-3) 2px 0; font-size: var(--fs-sm); color: var(--stone); }
.bpm-wrap { display: flex; align-items: center; gap: var(--sp-2); flex: none; }
.bpm-lbl { font-size: var(--fs-xs); color: color-mix(in srgb, var(--on-footer) 58%, transparent); font-weight: 600; }
.mx-overlay {
  position: fixed; inset: 0; z-index: 90;
  background: rgba(10, 10, 10, 0.28);
  -webkit-backdrop-filter: blur(8px) saturate(1.4); backdrop-filter: blur(8px) saturate(1.4);
  display: flex; align-items: flex-end; justify-content: flex-end;
  padding: 0 var(--sp-4) calc(var(--playerbar-h) + 14px) 0;
}
.mx-card {
  width: 480px; max-width: calc(100vw - 28px); max-height: 58vh; overflow-y: auto;
  background: var(--glass-bg-strong);
  -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur);
  color: var(--ink);
  border: 1px solid color-mix(in srgb, var(--on-accent) 26%, transparent);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-lg); padding: var(--sp-4);
}
/* 音色选择浮层 */
.mx-instr-mask {
  position: absolute; inset: 0; z-index: 5;
  background: rgba(10, 10, 10, 0.35); color: var(--ink);
  display: flex; align-items: center; justify-content: center; padding: var(--sp-3);
}
.mx-instr {
  width: 100%; max-width: 440px; height: min(78vh, 620px); max-height: 100%;
  display: flex; flex-direction: column; box-shadow: var(--shadow-lg);
  background: var(--glass-bg-strong);
  -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur);
  border: 1px solid color-mix(in srgb, var(--on-accent) 26%, transparent);
  border-radius: var(--r-md); padding: var(--sp-3);
}
.mx-inst-search .text-input { flex: 1; min-width: 0; }
.mx-inst-search {
  display: flex; align-items: center; gap: var(--sp-2);
  padding: var(--sp-1) var(--sp-2); margin-bottom: var(--sp-2);
  border: 1px solid var(--border); border-radius: var(--r-md);
  color: var(--steel);
}
.mx-inst-note { margin: 0 2px var(--sp-2); padding: 6px 8px; border: 1px solid color-mix(in srgb, var(--accent) 22%, var(--hairline)); border-radius: var(--r-sm); background: color-mix(in srgb, var(--accent) 7%, transparent); color: var(--text2); font-size: var(--fs-xs); line-height: 1.5; }
.mx-inst-list {
  flex: 1; min-height: 0; overflow-y: auto;
  display: flex; flex-direction: column; gap: 2px;
  padding-right: 2px;
}
.mx-inst-item {
  display: flex; align-items: center; gap: var(--sp-2); text-align: left;
  padding: var(--sp-2) var(--sp-2); border-radius: var(--r-md); background: none; border: none;
  color: var(--ink); cursor: pointer;
}
.mx-inst-item:hover { background: var(--surface-soft); }
.mx-inst-item.sel { background: color-mix(in srgb, var(--accent) 16%, transparent); box-shadow: inset 0 0 0 1px var(--accent); }
.mx-inst-names { display: flex; flex-direction: column; min-width: 0; }
.mx-inst-names b { font-size: var(--fs-md); font-weight: 600; }
.mx-inst-names small { font-size: var(--fs-sm); color: var(--stone); }
.mx-inst-foot { display: flex; justify-content: space-between; gap: var(--sp-2); padding-top: var(--sp-3); }
.mt-inst {
  display: inline-flex; align-items: center; gap: var(--sp-1);
  background: none; border: none; cursor: pointer; padding: 0;
  color: var(--accent);
}
.mt-inst small { font-size: var(--fs-sm); color: var(--accent); }
.mt-inst em { font-style: normal; opacity: 0.7; color: var(--stone); }
.mt-inst:hover small { text-decoration: underline; }
.mx-head {
  display: flex; align-items: center; justify-content: space-between;
  font-size: var(--fs-lg); font-weight: 700; color: var(--ink);
  padding: 2px var(--sp-1) var(--sp-3);
}
/* 混音台在黑色播放条内部，覆盖其白色滑杆样式 */
.mx-card input[type="range"] {
  background: linear-gradient(90deg, var(--ink) 0%, var(--ink) var(--fill, 0%), var(--hairline) var(--fill, 0%));
}
.mx-card input[type="range"]::-webkit-slider-thumb { background: var(--surface); border-color: var(--ink); }

/* 进度条悬停预览（仿参考截图）：白底深字气泡 + 落点竖线；纯展示，不挡指针 */
.pb-progress { position: relative; }
#pb-progress { touch-action:none; }
#pb-progress:focus-visible { outline:2px solid var(--accent); outline-offset:4px; }
.pb-hoverline {
  position: absolute; bottom: -3px; width: 2px; height: 10px;
  background: var(--on-footer); border-radius: var(--r-sm);
  transform: translateX(-1px); pointer-events: none;
}
.pb-hovertip {
  position: absolute; bottom: calc(100% - 2px); transform: translateX(-50%);
  background: var(--surface); color: var(--ink); border: 1px solid rgba(0, 0, 0, 0.12);
  border-radius: var(--r-sm); padding: 3px var(--sp-2); font-size: var(--fs-sm); line-height: 1.2;
  font-variant-numeric: tabular-nums; white-space: nowrap; pointer-events: none;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.18); z-index: 6;
}

/* 紧凑播放栏 */
.playerbar.compact .pb-title { display: none; }
.playerbar.compact .pb-progress { max-width: 180px; }
.playerbar.compact .bpm-wrap { display: none; }
.playerbar.compact .pb-right .vol-wrap { width: 90px; }
/* In audio mode the second button is compact, not one of the MIDI tools
   hidden on small screens. Always leave a way back to the full footer. */
.playerbar.audio-player .pb-tools > .tp-btn.pb-compact { display: grid; }
.playerbar.audio-player.compact {
  gap: var(--sp-3);
  padding-inline: var(--sp-3);
}
.audio-player.compact .pb-tools, .audio-player.compact .pb-transport { gap: 0; }
.audio-player.compact .pb-title {
  display: block;
  width: clamp(112px, 16vw, 204px);
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
}
.audio-player.compact .pb-title small { display: block; white-space: nowrap; }
.audio-player.compact .pb-progress { max-width: none; min-width: 84px; }
.audio-player.compact .pb-group { padding-inline: var(--sp-2); }
.audio-player.compact .pb-vol { padding-right: 0; }
.audio-player.compact :is(.pb-time,[data-guide="pb-bookmark"],[data-guide="pb-sleep"],.pb-tempo) { display: none; }
@media (max-width: 780px) {
  .playerbar.audio-player.compact { gap: calc(var(--sp-1) * 1.5); padding-inline: calc(var(--sp-1) * 1.5); }
  .audio-player.compact .pb-main { gap: var(--sp-1); }
  .audio-player.compact .tp-btn { width: 32px; }
  .audio-player.compact .pb-group { padding-inline: 4px; }
  .audio-player.compact .pb-right .vol-wrap { width: 70px; }
}
@media (max-width: 620px) {
  .audio-player.compact .pb-vol { display: none; }
}
</style>
