<script setup>
import { computed, onBeforeUnmount, onDeactivated, ref, watch } from 'vue';
import { bridge } from '../../api';
import { t } from '../../core/i18n.js';
import { useAppStore } from '../../stores/app';
import { useSingerStore } from '../../stores/singer';
import { useStudioTraining } from '../../stores/dsStudio.js';
import { useUpdateGuard } from '../../core/updateGuard';
import { bankOptions } from '../../core/voicebank_links.js';
import { trialCoverage, trialFields, freshScores, trialExcerpt, makeTrial, listeningReport } from '../../core/dsListening.js';
import { parseWav } from '../../core/phrase_render.js';
import { previewLevel } from '../../core/singer_quality.js';
import Icon from '../Icon.vue';

const props=defineProps({visible:{type:Boolean,default:true}});
const store=useSingerStore(), studio=useStudioTraining(), app=useAppStore();
const opened=ref(false), choices=ref(['','']), authorized=ref(false), coverage=ref([]), refreshing=ref(false);
const banks=computed(()=>bankOptions(store.banks,'diffsinger'));
const track=computed(()=>store.activeTrack);
const excerpt=computed(()=>trialExcerpt(track.value,store.selectedIds.length ? store.selectedIds :
  store.selectedId ? [store.selectedId] : [],store.bpm,store.tempoMap));
const chosen=computed(()=>choices.value.map(path=>banks.value.find(b=>b.dir===path)));
const rendering=ref(false), canceling=ref(false), message=ref(''), takes=ref([]), meta=ref(null);
const playing=ref(-1), revealed=ref(null), step=ref(0);
const disabled=computed(()=>!props.visible || !studio.idle || store.busy || refreshing.value || rendering.value);
const canStart=computed(()=>!disabled.value && !!bridge?.diffsingerRender && !excerpt.value.error &&
  chosen.value.every(Boolean) && choices.value[0]!==choices.value[1] && authorized.value && coverage.value.length>0);
const canReveal=computed(()=>!!listeningReport(meta.value,takes.value));
let revision=0, playback=null, sounds=[];
useUpdateGuard(()=>rendering.value ? 'WORK_ACTIVE' : null);
async function refresh() {
  if (refreshing.value || rendering.value || takes.value.length) return;
  refreshing.value=true;
  message.value='';
  try {
    const failure=await store.loadBanks();
    if (failure) throw new Error(failure);
    const available=banks.value;
    const first=available.find(b=>b.dir===choices.value[0]) || available.find(b=>b.dir===track.value?.singer) || available[0];
    const second=available.find(b=>b.dir!==first?.dir && b.dir===choices.value[1]) || available.find(b=>b.dir!==first?.dir);
    choices.value=[first?.dir||'',second?.dir||''];
  } catch { message.value=t('声库检查失败，请刷新重试'); }
  finally { refreshing.value=false; }
}
function stop() {
  playing.value=-1;
  if (!playback) return;
  playback.onended=playback.onerror=null;
  playback.pause();
  playback.removeAttribute('src');
  playback.load();
  playback=null;
}
function reset() {
  ++revision;
  stop();
  for (const url of sounds) URL.revokeObjectURL(url);
  sounds=[];
  takes.value=[];
  meta.value=revealed.value=null;
  authorized.value=false;
  message.value='';
  if (rendering.value) canceling.value=true;
}
function toggle(e) {
  opened.value=e.currentTarget.open;
  if (!opened.value) stop();
  else if (!takes.value.length && !rendering.value) void refresh();
}
// The authorization applies to this one phrase, not the next project or selection.
watch([()=>track.value?.id,()=>store.histRev,()=>store.bpm,()=>store.tempoMap,()=>store.selectedIds,()=>store.selectedId],()=>{
  if (rendering.value || takes.value.length) reset();
  else authorized.value=false;
  coverage.value=[];
},{deep:true});
watch(()=>props.visible,visible=>{ if(!visible)stop(); });
watch(()=>app.playing,playing=>{ if(playing)stop(); });
watch(choices,()=>{authorized.value=false;},{deep:true});
onBeforeUnmount(reset);
onDeactivated(reset);
async function start() {
  if (!canStart.value) return;
  const ticket=++revision, part=excerpt.value;
  const results=[];
  message.value='';
  rendering.value=store.busy=true;
  try {
    store.syncRenderEnv();
    const request=store._diffSingerRequest({...track.value,engine:'diffsinger',singer:choices.value[0],notes:part.notes});
    const plan=makeTrial(request,part,chosen.value,authorized.value,crypto.getRandomValues(new Uint8Array(1))[0]&1);
    const snapshot={authorized:true,coverage:[...coverage.value],language:request.params.language,
      steps:plan[0].request.params.steps,noteCount:part.notes.length,startBeat:part.start,seconds:part.seconds};
    for (const candidate of plan) {
      step.value=results.length+1;
      const startMs=performance.now();
      const result=await bridge.diffsingerRender(candidate.request);
      const elapsed=Math.round(performance.now()-startMs);
      if (revision!==ticket) return;
      if (!result?.ok || !result.bytes) throw Error(result?.error || t('试听失败'));
      const bytes=new Uint8Array(result.bytes);
      const {data,frames}=parseWav(bytes);
      if (!frames || !data.every(Number.isFinite) || !data.some(n=>Math.abs(n)>.0001)) throw Error(t('渲染音频无效'));
      const level=previewLevel(bytes);
      sounds.push(URL.createObjectURL(new Blob([bytes],{type:'audio/wav'})));
      results.push({candidate:candidate.candidate,name:candidate.name,device:result.device||null,elapsed,level,
        values:freshScores(),heard:false});
    }
    meta.value=snapshot;
    takes.value=results;
  } catch (error) {
    if (ticket===revision) {
      reset();
      message.value=error?.message || t('试听失败');
    }
  } finally {
    rendering.value=store.busy=false;
    canceling.value=false;
  }
}
async function listen(index) {
  const same=playing.value===index;
  stop();
  if (same || !sounds[index] || !props.visible || app.playing) return;
  message.value='';
  const take=takes.value[index];
  const player=playback=new Audio(sounds[index]);
  player.volume=take.level;
  playing.value=index;
  player.onended=()=>{ if (playback===player) { take.heard=true; stop(); } };
  const fail=()=>{ if (playback===player) { stop(); message.value=t('试听失败'); } };
  player.onerror=fail;
  try { await player.play(); } catch { fail(); }
}
function reveal() {
  stop();
  revealed.value=listeningReport(meta.value,takes.value);
}
function save() {
  if (!revealed.value) return;
  const href=URL.createObjectURL(new Blob([JSON.stringify(revealed.value,null,2)],{type:'application/json'}));
  const a=document.createElement('a');
  a.href=href;
  a.download='DiffSinger-AB-'+Date.now()+'.json';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(href),1000);
}
</script>

<template>
  <details class="listening" data-ds-listen @toggle="toggle">
    <summary><Icon name="play" :size="14"/>{{ t('声库盲听对比') }} <small>A / B</small></summary>
    <div v-if="opened" class="trial-body">
      <template v-if="!takes.length && !rendering">
        <div class="row">
          <span v-if="excerpt.error">{{t(excerpt.error)}}</span>
          <span v-else>{{t(excerpt.selected?'选中音符':'当前歌声轨')}} · {{excerpt.notes.length}} {{t('音符')}} · {{excerpt.seconds.toFixed(2)}} s</span>
          <button type="button" class="btn sm" :disabled="disabled" @click="refresh">{{t('刷新')}}</button>
        </div>
        <small v-if="banks.length<2 && !refreshing">{{t('请选择两份不同的已安装声库')}}</small>
        <div class="two">
          <label v-for="i in [0,1]" :key="i">{{t('声库')}} {{i+1}}
            <select v-model="choices[i]" :disabled="disabled" :data-ds-candidate="i+1">
              <option value="" disabled>{{t('选择声库')}}</option>
              <option v-for="bank in banks" :key="bank.dir" :value="bank.dir">{{bank.label}}</option>
            </select>
          </label>
        </div>
        <fieldset :disabled="disabled">
          <legend>{{t('本段实际覆盖的项目')}}</legend>
          <label v-for="(title,key) in trialCoverage" :key="key">
            <input v-model="coverage" type="checkbox" :value="key">{{t(title)}}
          </label>
        </fieldset>
        <label><input v-model="authorized" type="checkbox" data-ds-consent :disabled="disabled">{{t('我确认词谱已获授权，且未用于训练或验证')}}</label>
        <button type="button" class="btn primary" :disabled="!canStart" data-ds-compare @click="start">{{t('随机排序并合成两份小样')}}</button>
      </template>
      <div v-else-if="rendering" class="row" role="status">
        <span>{{t(canceling?'正在取消':'合成中')}} · {{step}} / 2</span>
        <button type="button" class="btn sm" :disabled="canceling" @click="reset">{{t('当前小样完成后停止')}}</button>
      </div>
      <template v-else>
        <small>{{meta.coverage.map(k=>t(trialCoverage[k])).join(' · ')}} · {{meta.noteCount}} {{t('音符')}} · {{meta.seconds.toFixed(2)}} s</small>
        <small v-if="app.playing">{{t('暂停音乐后可试听小样。')}}</small>
        <div class="two">
          <div v-for="(take,i) in takes" :key="i" class="take">
            <button type="button" class="btn" :data-ds-audition="i" :disabled="app.playing" @click="listen(i)">
              <Icon :name="playing===i?'stop':'play'" :size="13"/>{{i===0?'A':'B'}} · {{t(playing===i?'停止':take.heard?'再听一次':'试听')}}
            </button>
            <b v-if="revealed">{{t('声库')}} {{take.candidate}} · {{take.name}}</b>
            <small v-if="revealed">{{t('渲染耗时')}} {{take.elapsed}} ms</small>
            <label v-for="([field,min,max,inc],key) in trialFields" :key="key">
              {{t(field)}}<input type="number" :value="take.values[key]" :min="min" :max="max" :step="inc"
                :placeholder="t('未测')" :disabled="!!revealed" @input="take.values[key]=$event.target.value">
            </label>
          </div>
        </div>
        <small v-if="!revealed">{{t('完整听完两份小样，各填至少一项人工评价。未测项请留空。')}}</small>
        <div class="row">
          <button type="button" class="btn sm" @click="reset">{{t('重新选择')}}</button>
          <button v-if="!revealed" type="button" class="btn primary" :disabled="!canReveal" @click="reveal">{{t('揭晓顺序')}}</button>
          <button v-else type="button" class="btn primary" @click="save">{{t('导出盲听记录')}} · JSON</button>
        </div>
      </template>
      <p v-if="message" role="alert">{{message}}</p>
    </div>
  </details>
</template>

<style scoped>
.listening { border:1px solid var(--hairline); border-radius:var(--r-md); background:var(--ui-inset); padding:var(--sp-3); color:var(--ink); }
summary,.row,fieldset { display:flex; align-items:center; gap:var(--sp-2); flex-wrap:wrap }
.row { justify-content:space-between }
summary { cursor:pointer; font-weight:600; list-style:none }
summary::after { content:'+'; margin-inline-start:auto; color:var(--ui-link); font-size:1.2em }
[open]>summary::after { content:'−' }
.trial-body,.take { display:grid; gap:var(--sp-3); min-width:0 }
.trial-body { margin-block-start:var(--sp-3) }
.two { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(170px,100%),1fr)); gap:var(--sp-3) }
.take { padding:var(--sp-2); gap:var(--sp-2); align-content:start; border:1px solid var(--hairline); border-radius:var(--r-md) }
fieldset { min-width:0; border:none; margin:0; padding:0; column-gap:var(--sp-3) }
small,legend { color:var(--ui-muted); font-weight:400; line-height:1.6 }
legend { margin-block-end:var(--sp-1) }
label { display:flex; gap:var(--sp-1); align-items:center; min-width:0; flex-wrap:wrap; cursor:pointer }
select,input[type=number] { width:100%; min-width:0; min-height:32px; background:var(--ui-field); color:var(--ink); padding:4px 8px; border:1px solid var(--ui-edge); border-radius:var(--r-sm) }
input[type=checkbox] { accent-color:var(--accent); margin:0 }
p,b { overflow-wrap:anywhere; margin:0 }
</style>
