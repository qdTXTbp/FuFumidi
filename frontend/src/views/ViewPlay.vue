<script setup>
import { computed } from 'vue';
import Icon from '../components/Icon.vue';
import PianoRoll from '../components/PianoRoll.vue';
import { useAppStore } from '../stores/app';
import { fmtSize, fmtTime } from '../core/util.js';
import { t } from '../core/i18n.js';
import NumSlider from '../components/NumSlider.vue';

const app = useAppStore();
const state = app;
const currentSong = computed(() => app.currentSong);
const takeTitle=key=>key==='performance'?t('原演奏'):
  t('智能编排')+(key.startsWith('arranged_')?' '+key.slice(9):'');
async function exportCurrentTake(){
  const s=currentSong.value;
  if(!s?.__bytes||!s.versions)return;
  const name=s.name.replace(/_(?:原演奏|智能编排)$/,'')+'_'+takeTitle(s.versions.active)+'.mid';
  const res=await window.fuBridge?.saveBinary({name,data:s.__bytes,saveCopy:true});
  if(res&&!res.ok&&res.error)app.toast(res.error,'warn');
}
const toggleTrackMute = (i) => app.toggleTrackMute(i);
const toggleTrackSolo = (i) => app.toggleTrackSolo(i);
const setTrackVol = (i, v) => app.setTrackVol(i, v);
const setTrackPan = (i, v) => app.setTrackPan(i, v);

const stats = computed(() => {
  const song = currentSong.value && currentSong.value.song;
  if (!song) return null;
  const sig = song.sigMap[0];
  const notes = song.tracks.reduce((a, t) => a + t.notes.length, 0);
  return {
    bpm: song.initialBpm,
    sig: sig ? sig.num + '/' + sig.den : '4/4',
    bars: song.bars,
    notes,
    dur: fmtTime(song.totalSec),
  };
});

function panStyle(i) {
  const v = state.tracks[i]?.pan || 0;
  return { '--fill': ((v + 1) / 2) * 100 + '%' };
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="page-ic"><Icon name="performance" :size="20" /></div>
      <div class="grow">
        <div class="page-title">{{ currentSong?.name || t('演奏工作区') }}</div>
        <div v-if="state.isAudio" class="page-sub">
          {{ t('音频') }}<template v-if="currentSong.meta?.size"> · {{ fmtSize(currentSong.meta.size) }}</template>
        </div>
        <div v-else class="page-sub">{{ currentSong ? t('钢琴卷帘预览 · 轨道混音 · 实时播放') : t('导入 MIDI 文件即可开始演奏与混音') }}</div>
      </div>
      <div v-if="stats" class="row" style="gap:var(--sp-2);flex-wrap:wrap">
        <span class="tag accent">♩ {{ stats.bpm }} BPM</span>
        <span class="tag">{{ stats.sig }}</span>
        <span class="tag">{{ stats.bars }}{{ t(' 小节') }}</span>
        <span class="tag">{{ stats.notes }}{{ t(' 音符') }}</span>
        <span class="tag">{{ stats.dur }}</span>
      </div>
    </div>

    <!-- 空状态 -->
    <div v-if="!state.isAudio&&currentSong?.versions?.takes.length>1" class="take-strip" data-guide="song-versions">
      <div class="take-tabs" role="group" :aria-label="t('曲目版本')">
        <button v-for="v in currentSong.versions.takes" :key="v.id" class="btn sm" :class="{primary:v.id===currentSong.versions.active}"
          :disabled="currentSong.__switching" :aria-pressed="v.id===currentSong.versions.active" @click="app.switchTake(v.id)">
          {{v.id==='performance'?'A':'B'}} · {{takeTitle(v.id)}}<small v-if="v.step"> · 1/{{v.step*4}} · {{v.strength}}%</small><span v-if="v.edited"> · {{t('已编辑')}}</span>
        </button>
      </div>
      <small v-if="currentSong.versions.active!==currentSong.versions.primary">{{t('本地版本，联动原音前请核对时间映射。')}}</small>
      <button class="btn sm ghost" @click="exportCurrentTake"><Icon name="download" :size="14"/>{{t('导出当前版本')}}</button>
    </div>

    <div v-if="!currentSong" class="empty card">
      <div class="empty-ic"><Icon name="music" :size="34" /></div>
      <b>{{ t('还没有载入曲目') }}</b>
      <p>{{ t('点击左侧「导入 MIDI」按钮，或直接把 .mid / .midi 文件拖进窗口，即可在此查看钢琴卷帘并实时播放。') }}</p>
    </div>

    <div v-else-if="state.isAudio" class="card audio-preview">
      <button class="btn primary" :aria-label="state.playing ? t('暂停') : t('试听')" @click="app.togglePlay()">
        <Icon :name="state.playing ? 'pause' : 'play'" :size="16" />
        {{ state.playing ? t('暂停') : t('试听') }}
      </button>
      <span class="small">{{ state.curStr }}</span>
      <input type="range" :aria-label="t('播放位置')" min="0" max="1" step="0.0001" :disabled="!state.totalSec"
             :value="state.progress" @input="app.seekRatio($event.target.valueAsNumber)" />
      <span class="small">{{ state.totalSec ? state.totalStr : '—' }}</span>
    </div>

    <template v-else-if="stats">
      <PianoRoll />

      <div class="grid play-grid">
        <!-- 轨道混音 -->
        <div class="card">
          <div class="card-title"><span class="dot"></span>{{ t('轨道混音器') }}</div>
          <div class="mix-track" v-for="(tr, i) in state.tracks" :key="i">
            <span class="mt-color" :style="{ background: tr.color }"></span>
            <div class="mt-name">
              <b>{{ tr.name }}</b>
              <small>{{ t('音色 ') }}#{{ tr.program }}{{ tr.isDrum ? t(' · 打击乐') : '' }} · {{ tr.noteCount }}{{ t(' 音符') }}</small>
            </div>
            <div class="mt-ctl">
              <button class="chip-btn" :class="{ 'on-solo': tr.solo }" :title="t('独奏')" @click="toggleTrackSolo(i)">S</button>
              <button class="chip-btn" :class="{ 'on-mute': tr.mute }" :title="t('静音')" @click="toggleTrackMute(i)">M</button>
            </div>
            <div class="mt-vol" :title="t('音量 ') + Math.round(tr.vol * 100) + '%'">
              <NumSlider :model-value="tr.vol" :default-value="1" :aria-label="tr.name+' · '+t('音量')" @update:model-value="v => { setTrackVol(i, parseFloat(v)) }" :min="0" :max="1" :step="0.01" :range-style="{ '--fill': tr.vol * 100 + '%' }" :input-id="'mt-vol-' + i" :input-name="'mt-vol-' + i" :input-width="52" no-input />
            </div>
            <div style="width:70px;display:flex;align-items:center;gap:var(--sp-2)" :title="t('声像 ') + (tr.pan > 0 ? 'R' + Math.round(tr.pan * 100) : tr.pan < 0 ? 'L' + Math.round(-tr.pan * 100) : t('中'))">
              <span class="muted small">L</span>
              <NumSlider :model-value="tr.pan" :default-value="0" :aria-label="tr.name+' · '+t('声像 ')" @update:model-value="v => { setTrackPan(i, parseFloat(v)) }" :min="-1" :max="1" :step="0.01" :range-style="panStyle(i)" :input-id="'mt-pan-' + i" :input-name="'mt-pan-' + i" :input-width="52" no-input />
              <span class="muted small">R</span>
            </div>
          </div>
          <div v-if="!state.tracks.length" class="muted small">{{ t('该曲目没有可混音的轨道') }}</div>
        </div>

        <!-- 曲目信息 -->
        <div class="card">
          <div class="card-title"><span class="dot" style="background:var(--accent2)"></span>{{ t('曲目概览') }}</div>
          <div style="display:flex;flex-direction:column;gap:var(--sp-3)">
            <div class="spread" v-for="(row, i) in [
              { k: t('曲名'), v: currentSong?.name },
              { k: t('速度'), v: stats.bpm + ' BPM' },
              { k: t('拍号'), v: stats.sig },
              { k: t('小节数'), v: stats.bars },
              { k: t('音符数'), v: stats.notes },
              { k: t('时长'), v: stats.dur },
              { k: t('轨道数'), v: state.tracks.length },
            ]" :key="i">
              <span class="muted small">{{ row.k }}</span>
              <span class="small" style="font-weight:600">{{ row.v }}</span>
            </div>
          </div>
          <div class="row" style="margin-top:14px;gap:var(--sp-2);flex-wrap:wrap">
            <span class="tag" v-for="(tr, i) in state.tracks.slice(0, 8)" :key="i" :style="{ color: tr.color, borderColor: tr.color + '55' }">
              {{ tr.name }}
            </span>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.take-strip,.take-tabs{display:flex;align-items:center;flex-wrap:wrap;gap:var(--sp-2)}
.take-strip{padding-block:var(--sp-2);gap:var(--sp-3)}
.take-strip small{font-size:var(--fs-sm);opacity:.8}
.take-strip>button{margin-inline-start:auto}

.page { width: 100%; min-width: 0; }
.audio-preview {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  font-variant-numeric: tabular-nums;
}
.audio-preview input { flex: 1; min-width: 0; accent-color: var(--accent); }
.audio-preview button { flex: none; }
/* 卷帘 + 混音/概览两栏：窄窗口自动堆叠，避免轨道行被挤压。
   内容区 ≈ 视口 − 580px；1280 宽窗口只有 ~700px，若还保持两栏，轨道名会被挤成两行、
   音量和声像滑块缩到几乎不可用。所以 ≤1400 直接单栏。 */
.play-grid { margin-top: 16px; grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr); align-items: start; }
.mix-track { min-width: 0; }
@media (max-width: 1400px) {
  .play-grid { grid-template-columns: minmax(0, 1fr); }
}
</style>
