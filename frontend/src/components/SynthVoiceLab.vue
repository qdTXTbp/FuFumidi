<script setup>
import { computed, onBeforeUnmount, onDeactivated, ref } from 'vue';
import { ensureAudio } from '../audio.js';
import { t, getLang } from '../core/i18n.js';
import { playVoice, presetFromMode } from '../core/synth.js';
import { activeVoice, setActiveVoice, SYNTH_MODELS, voiceSettings } from '../core/synth_voice.js';

const props = defineProps({ activate:Function, enabled:Boolean });
const names = { auto:'自动（按音色号）',wavetable:'波表合成',pluck:'物理拨弦',fm:'FM 合成',subtractive:'减法合成' };
const labels = {
  '内置合成器':['Built-in synth','内蔵シンセ'],
  '起音':['Attack','アタック'], '衰减':['Decay','ディケイ'],
  '延持':['Sustain','サステイン'], '释放':['Release','リリース'],
  '明亮度':['Brightness','明るさ'],
  '试听音色':['Preview sound','音色を試聴'],
  '恢复预设':['Reset preset','初期値に戻す'],
  '应用到内置合成器':['Use built-in synth','内蔵シンセに適用'],
  '已保存，后续音符和自动导出将使用此音色。':['Saved for new notes and automatic exports.','以降のノートと自動書き出しに適用しました。'],
  '仅本次会话生效':['Applied for this session only','今回のセッションのみ有効'],
  '应用会切换到内置合成器并关闭 GM 自动加载。鼓组保留原音色。':['Applying switches to the built-in synth and disables GM auto-load. Drum kits stay unchanged.','適用すると内蔵シンセに切り替わり、GM の自動読み込みを無効にします。ドラムの音色は変更しません。'],
  '无法使用合成器':['Synth unavailable','シンセを使用できません'],
};
function tr(text) {
  const lang = getLang();
  const label = labels[text];
  if (label && lang === 'en') return label[0];
  if (label && lang === 'ja') return label[1];
  return t(text);
}
const fields = [
  { key:'a', name:'起音', min:1, max:2000, scale:1000 },
  { key:'d', name:'衰减', min:1, max:3000, scale:1000 },
  { key:'s', name:'延持', min:0, max:100, scale:100 },
  { key:'r', name:'释放', min:5, max:3000, scale:1000 },
  { key:'brightness', name:'明亮度', min:0, max:100, scale:100 },
];
const current = ref(activeVoice());
const draft = ref({...current.value});
const busy = ref(false);
const notice = ref('');
const curve = computed(() => {
  const {a,d,s,r} = draft.value;
  const unit = 200 / (a + d + r + .5);
  return [[0,34],[a*unit,2],[(a+d)*unit,34-32*s],[(a+d+.5)*unit,34-32*s],[200,34]]
    .map(p => p.join(',')).join(' ');
});
function choose(mode) {
  draft.value = voiceSettings({mode});
  notice.value = '';
}
let preview = [], generation = 0;
function stopPreview() {
  generation++;
  for (const {o} of preview) {
    try { o.stop(); } catch {}
    o.disconnect();
  }
  preview = [];
}
async function audition() {
  stopPreview();
  const token = generation;
  try {
    const {ctx,synth} = ensureAudio();
    await ctx.resume();
    if (token !== generation) return;
    const v = voiceSettings(draft.value);
    const preset = presetFromMode(v.mode,0,false);
    const duration = Math.max(.75,(v.a || 0) + (v.d || 0) + .2);
    playVoice(ctx,ctx.currentTime,60,94,preset,synth.master,ctx.currentTime + duration,preview,1,v);
  } catch { notice.value = '无法使用合成器'; }
}
async function apply() {
  if (busy.value) return;
  busy.value = true;
  try {
    const next = voiceSettings(draft.value);
    if (!props.enabled) await props.activate();
    const saved = setActiveVoice(next);
    current.value = activeVoice();
    notice.value = saved ? '已保存，后续音符和自动导出将使用此音色。' : '仅本次会话生效';
  } catch { notice.value = '无法使用合成器'; }
  finally { busy.value = false; }
}
onBeforeUnmount(stopPreview);
onDeactivated(stopPreview);
</script>

<template>
  <fieldset class="lab" :disabled="busy">
    <div class="tools">
      <b>{{ tr('内置合成器') }}</b>
      <select class="select-input" :value="draft.mode" :aria-label="tr('内置合成器')" @change="choose($event.target.value)">
        <option v-for="id in ['auto',...SYNTH_MODELS]" :key="id" :value="id">{{ tr(names[id]) }}</option>
      </select>
      <button class="btn sm" @click="audition">{{ tr('试听音色') }}</button>
      <button v-if="draft.mode!=='auto'" class="btn sm" @click="choose(draft.mode)">{{ tr('恢复预设') }}</button>
      <button class="btn sm primary" @click="apply">{{ tr('应用到内置合成器') }}</button>
      <span v-if="enabled">✓ {{ tr(names[current.mode]) }}</span>
    </div>
    <div v-if="draft.mode!=='auto'" class="controls">
      <svg viewBox="0 0 200 36" aria-label="ADSR" role="img">
        <polyline :points="curve" fill="none" stroke="currentColor" stroke-width="1.8" />
      </svg>
      <label v-for="f in fields" :key="f.key">
        <span>{{ tr(f.name) }}</span>
        <output>{{ Math.round(draft[f.key] * f.scale) }} {{ f.scale===100?'%':'ms' }}</output>
        <input type="range" :min="f.min" :max="f.max" :value="Math.round(draft[f.key]*f.scale)"
               @input="draft[f.key]=$event.target.valueAsNumber/f.scale;notice=''" />
      </label>
    </div>
    <small v-if="!enabled">{{ tr('应用会切换到内置合成器并关闭 GM 自动加载。鼓组保留原音色。') }}</small>
    <small v-if="notice" role="status">{{ tr(notice) }}</small>
  </fieldset>
</template>

<style scoped>
.lab { display:grid; gap:var(--sp-3); min-width:0; border:0; border-top:1px solid var(--hairline); margin:var(--sp-3) 0 0; padding:var(--sp-3) 0 0; }
.tools { display:flex; align-items:center; flex-wrap:wrap; gap:var(--sp-2); font-size:var(--fs-sm); }
.tools select { width:auto; }
.controls { display:grid; gap:var(--sp-3); grid-template-columns:repeat(auto-fit,minmax(138px,1fr)); align-items:center; }
.controls svg { color:var(--accent-sapphire); width:100%; background:color-mix(in srgb,var(--accent-sapphire) 6%,var(--surface)); border-radius:var(--r-sm); }
.controls label { display:flex; align-items:center; flex-wrap:wrap; font-size:var(--fs-xs); }
.controls input { width:100%; }
output { margin-left:auto; font-variant-numeric:tabular-nums; }
small,output { color:var(--muted); }
</style>
