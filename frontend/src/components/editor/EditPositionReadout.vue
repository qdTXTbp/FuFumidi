<script setup>
// Isolated cursor-time readout: keeping state.curSec out of ViewEdit's own render
// avoids re-diffing the whole editor template on every playback frame (60k-note file).
import { computed } from 'vue';
import { useAppStore } from '../../stores/app';
import { t } from '../../core/i18n.js';
import { timelineOfSong, formatBarBeat } from '../../core/timeline.js';
import { timecodeOfTick } from '../../core/frame_snap.js';

const props = defineProps({
  song: { type: Object, default: null },
  videoFps: { type: Number, default: 25 },
});
const state = useAppStore();

// Player.currentSec already maps the audio clock through the tempo scale.
const axis = computed(() => props.song ? timelineOfSong(props.song) : null);
const songTick = computed(() => Math.max(0, Math.round(props.song?.secToTick(state.curSec || 0) || 0)));
const smpteText = computed(() => {
  const s = props.song;
  const fps = (s && s.smpte && s.smpte.fps) || props.videoFps || 25;
  if (!s) return '00:00:00:00';
  try {
    return timecodeOfTick(axis.value, songTick.value, fps);
  } catch (e) {
    const sec = Math.max(0, state.curSec || 0);
    const totalFrames = Math.round(sec * fps);
    const ff = totalFrames % Math.round(fps);
    const tsec = Math.floor(totalFrames / Math.round(fps));
    const pad = (n) => String(n).padStart(2, '0');
    return pad(Math.floor(tsec / 3600)) + ':' + pad(Math.floor(tsec / 60) % 60) + ':' + pad(tsec % 60) + ':' + pad(ff);
  }
});
const posText = computed(() => {
  const s = props.song; if (!s) return '1:1';
  const tick = songTick.value;
  try { return formatBarBeat(axis.value, tick); } catch (e) {
    const tpb = s.tpb || 480;
    const sig = (s.sigMap && s.sigMap[0]) ? s.sigMap[0].num : 4;
    const per = tpb * sig;
    return (Math.floor(tick / per) + 1) + ':' + (Math.floor((tick % per) / tpb) + 1);
  }
});
</script>
<template>
  <span class="st-i">{{ t('位置') }} <b>{{ posText }}</b></span>
  <span class="st-i">SMPTE <b>{{ smpteText }}</b></span>
</template>

<style scoped>
.st-i b { display:inline-block; font-family:var(--mono); font-variant-numeric:tabular-nums; }
.st-i:first-child b { min-width:7ch; }
</style>
