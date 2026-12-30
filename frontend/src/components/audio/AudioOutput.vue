<script setup>
import {computed,onBeforeUnmount,ref} from 'vue';
import {useAppStore} from '../../stores/app';
import {useListening} from '../../stores/listening.js';
import {outputDevices,playbackGain} from '../../core/media-library/output.js';
import {t} from '../../core/i18n.js';
import Icon from '../Icon.vue';

const app=useAppStore(), audio=useListening();
const prefs=computed(()=>audio.prefs);
const supported=typeof AudioContext!=='undefined' && 'setSinkId' in AudioContext.prototype;
const panel=ref(null), devices=ref([]), scanning=ref(false), issue=ref(false);
const switching=ref(false);
const item=computed(()=>audio.current);
const active=computed(()=>item.value && app.isAudio && !app.studioPlaying);
const status=computed(()=>{
  if(!active.value || !app.audioOutputHz)return '';
  if(!prefs.value.gapless)return app.audioOutputHz/1000+' kHz';
  return ({pcm:t('PCM 分块播放'),armed:t('已排程无缝衔接'),fallback:t('标准切换'),ready:t('下一首已预载')})[app.audioOutputMode]||'';
});
const gain=computed(()=>{
  const row=item.value;
  if(!active.value || !row)return '';
  if(!row.gain && !row.peak)return t('无增益标签');
  const db=20*Math.log10(playbackGain(row,true));
  return (db>0?'+':'')+db.toFixed(1)+' dB';
});
const balance=computed(()=>{
  const value=Math.round(Number(prefs.value.balance)*100);
  return value ? (value<0?'L ':'R ')+Math.abs(value)+'%' : t('居中');
});
async function scan(){
  if(!supported || scanning.value)return;
  scanning.value=true;issue.value=false;
  try {devices.value=await outputDevices(navigator.mediaDevices);}
  catch {issue.value=true;}
  finally {scanning.value=false;}
}
function open(){
  panel.value.showModal();
  navigator.mediaDevices?.addEventListener('devicechange',scan);
  void scan();
}
function clean(){navigator.mediaDevices?.removeEventListener('devicechange',scan);}
onBeforeUnmount(clean);
async function apply(field,value){
  const s=prefs.value;
  s[field]=value;
  if(field==='gapless' && value)s.fade=0;
  if(field==='fade' && value)s.gapless=false;
  audio.savePrefs();
  if(active.value) {
    if(field==='output')switching.value=true;
    try {await app.applyAudioOutput();}
    finally {if(field==='output')switching.value=false;}
  }
}
</script>

<template>
  <button type="button" data-audio-output class="output-open" :title="t('音频输出')" :aria-label="t('音频输出')"
    aria-haspopup="dialog" @click="open">
    <Icon name="sliders" :size="15"/>{{ t('输出') }}
  </button>
  <dialog ref="panel" data-audio-output-panel class="output-panel" aria-labelledby="listening-output-heading"
    @close="clean" @click.self="panel.close()">
    <div class="output-content">
      <header>
        <Icon name="volume" :size="18"/>
        <h2 id="listening-output-heading">{{ t('音频输出') }}</h2>
        <small v-if="active && app.audioOutputHz">{{ app.audioOutputHz / 1000 }} kHz</small>
        <button type="button" class="icon" :aria-label="t('关闭')" @click="panel.close()"><Icon name="close" :size="16"/></button>
      </header>
      <section>
        <label for="listening-device">{{ t('输出设备') }}</label>
        <div class="row">
          <select id="listening-device" :disabled="!supported" :aria-busy="switching" :value="prefs.output" @change="apply('output',$event.target.value)">
            <option value="">{{ t('系统默认') }}</option>
            <option v-if="prefs.output && !devices.some(d=>d.deviceId===prefs.output)" :value="prefs.output" disabled>{{ t('已选设备') }}</option>
            <option v-for="(d,i) in devices" :key="d.deviceId" :value="d.deviceId">{{ d.label||t('设备')+' '+(i+1) }}</option>
          </select>
          <button type="button" class="icon" :aria-label="t('刷新设备')" :disabled="scanning||!supported" @click="scan"><Icon name="refresh" :size="16"/></button>
        </div>
        <small v-if="issue" role="alert">{{ t('无法读取设备列表') }}</small>
        <div class="switch" role="group" :aria-label="t('输出模式')">
          <button type="button" data-output-eq :aria-pressed="!prefs.direct" @click="apply('direct',false)">{{ t('标准 · EQ') }}</button>
          <button type="button" data-output-direct :aria-pressed="!!prefs.direct" @click="apply('direct',true)">{{ t('高品质 · 绕过 EQ 与压缩') }}</button>
        </div>
      </section>
      <section>
        <label class="row toggle"><span>ReplayGain</span><small data-rg>{{ gain }}</small>
          <input type="checkbox" data-output-level :checked="prefs.level" @change="apply('level',$event.target.checked)">
        </label>
        <div class="row">
          <label for="listening-balance">{{ t('左右平衡') }}</label>
          <button type="button" class="value" :title="t('居中')" @click="apply('balance',0)">{{ balance }}</button>
        </div>
        <div class="row"><small>L</small>
          <input id="listening-balance" type="range" min="-1" max="1" step=".01"
            :aria-valuetext="balance" :value="prefs.balance" @input="apply('balance',$event.target.valueAsNumber)">
          <small>R</small>
        </div>
      </section>
      <section>
        <label class="row toggle"><span>{{ t('无缝播放') }}</span>
          <small v-if="prefs.gapless" data-output-status role="status">{{ status }}</small>
          <input type="checkbox" data-output-gapless :checked="prefs.gapless" @change="apply('gapless',$event.target.checked)">
        </label>
        <small v-if="prefs.gapless">{{ t('同采样率 WAV / FLAC · 1× · 不兼容时预载') }}</small>
        <div class="row">
          <label for="listening-fade">{{ t('淡入淡出') }}</label>
          <button type="button" class="value" :title="t('关闭')" @click="apply('fade',0)">{{ prefs.fade ? prefs.fade+' s' : t('关闭') }}</button>
        </div>
        <input id="listening-fade" type="range" min="0" max="8" step=".25" :value="prefs.fade" @input="apply('fade',$event.target.valueAsNumber)">
      </section>
    </div>
  </dialog>
</template>

<style scoped>
.output-open,.icon,.switch button,.value {display:inline-flex;align-items:center;justify-content:center;gap:var(--sp-2);border:0;background:transparent;color:var(--steel);font:inherit;cursor:pointer;border-radius:var(--r-sm);padding:var(--sp-2)}
.output-open {margin-inline-start:auto}
.output-open:hover,.icon:hover,.value:hover,.switch button:hover {background:var(--ui-hover);color:var(--ink)}
.output-panel {box-sizing:border-box;width:min(414px,94vw);max-height:90vh;overflow:auto;color:var(--ink);background:var(--ui-popover);padding:0;border:1px solid var(--ui-edge);border-radius:var(--r-lg);box-shadow:var(--sh-3);font-size:var(--fs-md)}
.output-panel::backdrop {background:color-mix(in srgb,var(--canvas) 54%,transparent)}
.output-content {padding:var(--sp-4) var(--sp-5)}
header,.row {display:flex;align-items:center;justify-content:space-between;gap:var(--sp-2);min-width:0}
h2 {flex:1;font-weight:var(--fw-strong);font-size:var(--fs-lg);margin:0}
small {font-size:var(--fs-xs);color:var(--ui-muted)}
section {display:grid;gap:var(--sp-2);border-top:1px solid var(--ui-edge);margin-top:var(--sp-3);padding-top:var(--sp-3)}
select,.switch {min-width:0;flex:1;background:var(--ui-field);color:var(--ink);border-radius:var(--r-md);border:1px solid var(--ui-edge);padding:var(--sp-2);font:inherit}
.switch {display:flex;gap:var(--sp-1);padding:var(--sp-1);font-size:var(--fs-sm)}
.switch button {flex:auto;color:var(--ui-muted)}
.switch button[aria-pressed=true] {background:var(--accent);color:var(--on-accent)}
.toggle {cursor:pointer;min-height:30px}
.toggle span {flex:1}
.value {padding:var(--sp-1) var(--sp-2);color:var(--accent);font-variant-numeric:tabular-nums;font-size:var(--fs-sm)}
input {accent-color:var(--accent);cursor:pointer;margin:0}
input[type=checkbox] {width:17px;height:17px}
input[type=range] {min-width:0;width:100%;flex:1}
:focus-visible {outline:2px solid var(--accent);outline-offset:2px}
:disabled {opacity:.5;cursor:default}
</style>
