<script setup>
import { computed, inject, watch } from 'vue';
import Icon from '../Icon.vue';
import { useAppStore } from '../../stores/app';
import { fmtTime } from '../../core/util.js';
import { t } from '../../core/i18n.js';
import { createProjectSeek, workModeKey } from './work_mode.js';

defineProps({editor:Boolean});
const app = useAppStore();
const { active, toggle } = inject(workModeKey);
const seek = createProjectSeek(app);
const { ratio } = seek;
const playing = computed(() => app.playing || app.studioPlaying);
const elapsed = computed(() => fmtTime(seek.seconds.value));
const modeLabel = computed(() => active.value ? t('退出工作模式') : t('工作模式'));
const title = computed(() => app.currentSong?.name || t('未选择曲目'));
watch([active, () => app.currentId], seek.cancel, { flush:'sync' });
</script>

<template>
  <div class="work-tools" :class="{ expanded:active||editor, compact:editor }" @keydown.space.stop>
    <div v-if="active||editor" class="project-player" data-work-player role="group" :aria-label="t('工程播放')" :title="title">
      <span v-if="!editor" class="player-name">{{ app.currentSong ? t('工程播放') : t('未选择曲目') }}</span>
      <button type="button" class="icon-btn main-play" data-work-play :disabled="!app.currentSong"
        :title="playing ? t('暂停') : t('播放')" :aria-label="playing ? t('暂停') : t('播放')" @click="app.togglePlay()">
        <Icon :name="playing ? 'pause' : 'play'" :size="14"/>
      </button>
      <button type="button" class="icon-btn" data-work-stop :disabled="!app.currentSong"
        :title="t('停止')" :aria-label="t('停止')" @click="app.stopPlay()"><Icon name="stop" :size="14"/></button>
      <span class="work-time">{{ elapsed }}</span>
      <input type="range" data-work-seek :aria-label="t('播放进度')" :aria-valuetext="elapsed + ' / ' + app.totalStr"
        min="0" max="1" step="0.0001" :value="ratio" :disabled="!app.currentSong || !(app.totalSec > 0)"
        :style="{ '--fill': (100 * ratio) + '%' }" @pointerdown="seek.begin"
        @input="seek.input($event.target.valueAsNumber)" @change="seek.finish" @pointerup="seek.finish"
        @blur="seek.cancel" @pointercancel="seek.cancel" @keydown.esc.stop="seek.cancel" />
      <span class="work-time">{{ app.totalStr }}</span>
    </div>
    <button v-if="active" type="button" class="icon-btn work-dot" data-work-dot aria-haspopup="dialog"
      :title="t('Dot 智能助手')" :aria-label="t('Dot 智能助手')" @click="app.ui.dotOpen=true">
      <Icon name="spark" :size="15"/>
    </button>
    <button type="button" class="btn sm work-switch" :class="{ primary:active }"
      data-work-mode :aria-label="modeLabel" :aria-pressed="active" :title="modeLabel + (active ? ' · Esc' : '')" @click="toggle">
      <Icon :name="active ? 'panel' : 'expand'" :size="14"/><span>{{ modeLabel }}</span>
    </button>
  </div>
</template>

<style scoped>
.work-tools,.project-player { display:flex; align-items:center; min-width:0; }
.work-tools { gap:var(--sp-2); justify-content:flex-end; margin-inline-start:auto; }
.work-tools.expanded { flex:1 1 410px; }
.work-switch { flex:none; white-space:nowrap; }
.work-dot { width:28px; height:28px; flex:none; color:var(--brand-text); }
.project-player {
  flex:1 1 auto; max-width:520px; gap:var(--sp-1); padding:3px var(--sp-3);
  background:var(--surface); border:1px solid var(--hairline); border-radius:var(--r-pill);
}
.player-name,.work-time { color:var(--text2); font-size:var(--fs-sm); white-space:nowrap; }
.player-name { overflow:hidden; text-overflow:ellipsis; min-width:0; }
.work-time { flex:none; font-family:var(--font-num); font-variant-numeric:tabular-nums; }
.project-player .icon-btn { flex:none; width:28px; height:28px; border-radius:var(--r-pill); }
.project-player .main-play { background:var(--accent); color:var(--on-accent); }
.project-player input[type="range"] {
  flex:1 0 56px; min-width:0; width:auto; height:26px; margin:0 var(--sp-1);
  background:linear-gradient(to right,var(--accent) 0 var(--fill),var(--hairline) var(--fill) 100%) center/100% 4px no-repeat;
  touch-action:pan-y;
}
.project-player input::-webkit-slider-thumb { border-color:var(--accent); }
.project-player input:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
.project-player :disabled { opacity:.5; cursor:default; }
.work-tools.compact { flex:1 1 230px; min-width:min(240px,100%); }
.compact .project-player { max-width:460px; border:0; padding:0; background:transparent; }
.compact .project-player .main-play { box-shadow:0 2px 6px color-mix(in srgb,var(--accent) 14%,transparent); }
.compact .work-switch { min-height:28px; }
@container studio-heading (max-width: 1210px) {
  .compact .work-switch span,.compact .work-time:last-child { display:none; }
  .compact .work-switch { padding-inline:var(--sp-2); }
}
@container studio-heading (max-width: 1100px) {
  .compact:has(.work-dot) { gap:var(--sp-1); }
  .compact:has(.work-dot) .work-time { display:none; }
  .compact:has(.work-dot) .project-player input[type="range"] { flex-basis:40px; margin:0; }
}
@container studio-heading (max-width: 980px) {
  .work-tools.compact { flex:1 1 210px; min-width:min(210px,100%); }
}
@container studio-heading (max-width: 610px) {
  .work-tools { width:100%; }
  .work-tools.expanded { flex-basis:100%; }
  .project-player { padding-inline:var(--sp-2); }
}
@container studio-heading (max-width: 440px) {
  .player-name { display:none; }
  .work-tools.expanded { flex-wrap:wrap; }
}
</style>
