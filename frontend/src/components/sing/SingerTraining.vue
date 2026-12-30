<script setup>
import { computed, ref, reactive, watch, onBeforeUnmount, onDeactivated, nextTick } from 'vue';
import { t } from '../../core/i18n.js';
import { prepareDataset, trainingPlan, readTrainingPlan, datasetZip, trainerUrl, pickTrainingBank, readyTrainingBank } from '../../core/singer_training.js';
import { bridge } from '../../api';
import { useAppStore } from '../../stores/app';
import { useSingerStore } from '../../stores/singer';
import { useDiffsingerStore } from '../../stores/diffsinger';
import SingerChoices from './SingerChoices.vue';
import DiffSingerMaker from './DiffSingerMaker.vue';
import Icon from '../Icon.vue';
import { isFileDrag, leftDropZone } from '../../core/creation/file-drop.js';

const props = defineProps({ visible: Boolean });
const emit = defineEmits(['editor','banks']);
const app = useAppStore();
const singer = useSingerStore();
const ds = useDiffsingerStore();
const steps = ['环境与试唱','数据集','训练参数','导入与验收'];
const page = ref(bridge?.dsStudio ? -1 : 0);
const maker = ref(null);
defineExpose({openMaker(){
  if (busy.value || !bridge?.dsStudio) return;
  page.value = -1;
  maker.value?.openCreate();
}});
const params = reactive({ project: 'myvoice', experiment: 'myvoice_exp', name: '', author: '',
  maxUpdates:100000, saveInterval:5000, memory:'6g_safe', checkpoint:0 });
const clips = ref([]);
const silent = ref([]);
const missing = computed(() => clips.value.filter(c => !c.label.trim()).length);
const seconds = computed(() => clips.value.reduce((n,c) => n+c.frames,0)/44100);
const port = ref(7860);
const split = ref(true), threshold = ref(-40);
const progress = ref(''), busy = ref(false), issue = ref(''), message = ref('');
const filters = ref(false), input = ref(null), listening = ref('');
const filtered = computed(() => filters.value ? clips.value.filter(c => !c.label.trim()) : clips.value);
const imported = ref(null);
let task, player, url;
function silence() {
  if (player) { player.onended = player.onerror = null; player.pause(); player = null; }
  if (url) URL.revokeObjectURL(url);
  url = listening.value = '';
}
const accepting=ref(false);
function clearDrop(){
  accepting.value=false;
  window.removeEventListener('blur',clearDrop);
  window.removeEventListener('dragend',clearDrop,true);
  window.removeEventListener('keydown',escapeDrop,true);
}
function escapeDrop(e){ if(e.key==='Escape') clearDrop(); }
function offerFiles(e){
  const ok=props.visible && page.value===1 && !busy.value && isFileDrag(e.dataTransfer);
  if(e.dataTransfer)e.dataTransfer.dropEffect=ok?'copy':'none';
  if(!ok)return clearDrop();
  if(accepting.value)return;
  accepting.value=true;
  window.addEventListener('blur',clearDrop);
  window.addEventListener('dragend',clearDrop,true);
  window.addEventListener('keydown',escapeDrop,true);
}
function dropped(e){
  const allowed=accepting.value && isFileDrag(e.dataTransfer);
  clearDrop();
  if(allowed)pick(e.dataTransfer.files);
}
onBeforeUnmount(() => { clearDrop();silence(); if (task) task.aborted = true; });
onDeactivated(()=>{clearDrop();silence();});
watch([page, () => props.visible], () => { clearDrop();silence(); issue.value = message.value = ''; });
async function preview(c) {
  const same = listening.value === c.stem;
  silence();
  if (same) return;
  listening.value = c.stem;
  url = URL.createObjectURL(new Blob([c.wav], {type:'audio/wav'}));
  player = new Audio(url);
  player.onended = player.onerror = silence;
  try { await player.play(); } catch { silence(); }
}

async function run(fn) {
  if (busy.value) return;
  issue.value = message.value = '';
  try { busy.value = true; await fn(); }
  catch (error) { issue.value = t(error?.message || t('操作失败')); }
  finally { busy.value = false; progress.value = ''; task = null; }
}
function pick(files) {
  if (!files?.length || busy.value || !props.visible || page.value!==1) return;
  const batch = Array.from(files);
  if (input.value) input.value.value = '';
  return run(async () => {
    if(!batch.some(f=>/\.(wav|mp3|ogg|flac|m4a)$/i.test(f.name)) ||
        batch.some(f=>!/\.(wav|mp3|ogg|flac|m4a|lab)$/i.test(f.name))) {
      throw Error('请选择 WAV、FLAC、MP3、M4A、OGG 干声，可同时添加同名 LAB。');
    }
    if (clips.value.length && !await app.confirmDialog({msg:t('替换当前数据集及标注？')})) return;
    silence();
    task = { aborted:false };
    const result = await prepareDataset(batch, { split:split.value, threshold:threshold.value },
      (i,n) => { progress.value = i + ' / ' + n; }, task);
    if (!result) return;
    if (!result.clips.length) throw Error(t('未检测到有效人声片段'));
    clips.value = result.clips;
    silent.value = result.silent;
    filters.value = false;
  });
}
const sheet = ref(null);
function importSheet(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  return run(async () => {
    if (file.size > 4 * 1024 * 1024) throw Error(t('导入失败'));
    Object.assign(params, readTrainingPlan(await file.text()));
    message.value = file.name;
  });
}
function exportData(zip) {
  return run(async () => {
    if (!bridge?.saveBinary) throw Error(t('桌面版不可用'));
    const plan = trainingPlan(params,clips.value);
    if (zip && missing.value && !await app.confirmDialog({msg:t('部分片段缺少 LAB，导出后需在训练器中标注。')})) return;
    progress.value = t('导出中…');
    await nextTick();
    const data = zip ? datasetZip(plan,clips.value) : new TextEncoder().encode(JSON.stringify(plan,null,2));
    const result = await bridge.saveBinary({ name:params.project + (zip ? '.zip' : '.json'),data,saveCopy:true });
    if (result?.canceled) return;
    if (!result?.ok) throw Error(result?.error || t('导出失败'));
    message.value = t('已导出');
  });
}
function open(url) {
  return run(async () => {
    if (!url) return;
    const result = await bridge?.openExternal?.(url);
    if (!result?.ok) throw Error(result?.error || t('无法打开链接'));
  });
}
async function checkBank() {
  const bank = imported.value;
  if (!bank?.dir) return;
  imported.value = { dir:bank.dir, name:bank.name, ok:false };
  progress.value = t('检测中');
  const info = await bridge.diffsingerInspectVoicebank({voicebank:bank.dir, vocoder:ds.vocoderPick});
  if (!info?.ok) throw Error(info?.error || t('声库检查失败，请刷新重试'));
  imported.value = { ...info, dir:bank.dir, name:info.name || bank.name };
}
function acceptBank(folder) {
  return run(async () => {
    const result = await pickTrainingBank(bridge, folder);
    if (!result) return;
    // Keep the installed directory for a retry if the matching vocoder
    // arrives later. A new import must never leave the previous singer active.
    if (result.kind === 'voicebank') imported.value = { name:result.name, dir:result.dir, ok:false };
    await ds.refreshImport(result);
    await singer.loadBanks();
    if (result.kind === 'vocoder') message.value = t('已导入声码器');
    await checkBank();
  });
}
function installed(result) {
  imported.value = result;
  page.value = 3;
  void run(checkBank);
}
function add() {
  const voice = imported.value;
  if (!readyTrainingBank(voice) || singer.busy || busy.value) return;
  const id = singer.addTrack('diffsinger');
  singer.patchTrack(id, {singer:voice.dir, singerName:voice.name, name:params.name || voice.name,
    language:voice.languages?.includes('zh') ? 'zh' : voice.languages?.[0] || 'zh'});
  singer.selectTrack(id);
  emit('editor');
}
</script>

<template>
  <section class="training" data-guide="singer-training">
    <nav class="steps">
      <button v-if="bridge?.dsStudio" type="button" data-guide="ds-local" :aria-pressed="page===-1" :disabled="busy"
        :class="{active:page===-1}" @click="page=-1"><Icon name="spark" :size="14"/>{{ t('本机制库') }}</button>
      <button v-for="(label,i) in steps" :key="label" type="button" :disabled="busy" :aria-pressed="page === i" :class="{ active:page === i }" @click="page=i"><span>{{ i+1 }}</span>{{ t(label) }}</button>
    </nav>
    <DiffSingerMaker ref="maker" v-if="page===-1" :visible="props.visible" @installed="installed"/>
    <div class="pane" v-else-if="page === 0">
      <div class="row"><b>{{ t('本机合成') }}</b>
        <span>DiffSinger · {{ ds.checking ? t('检测中') : ds.depsOk ? t('推理就绪') : t('缺少依赖') }}</span>
        <span>{{ t('声码器') }} · {{ ds.vocoderInstalled ? t('已就绪') : t('随歌手安装') }}</span>
      </div>
      <SingerChoices v-if="visible" embedded @selected="emit('editor')" @template="emit('editor',true)" @manage="emit('banks')" />
      <div class="row">
        <button type="button" class="btn" @click="open('https://www.bilibili.com/opus/1279855814244302883')">{{ t('整合包说明') }}</button>
        <button type="button" class="btn" @click="open('https://www.bilibili.com/video/BV1fQC7zkEjA')">{{ t('训练器演示') }}</button>
        <button type="button" class="btn primary" @click="page=1">{{ t('准备自己的歌手') }}</button>
      </div>
    </div>
    <div class="pane" v-else-if="page === 1">
      <div class="row">
        <label>{{ t('项目名') }} <input v-model.trim="params.project" maxlength="64"></label>
        <label><input type="checkbox" v-model="split">{{ t('按静音切片') }}</label>
        <input v-model.number="threshold" type="range" min="-60" max="-20" :aria-label="t('静音阈值')">
        <span>{{ threshold }} dB</span>
      </div>
      <input hidden ref="input" type="file" multiple accept=".wav,.mp3,.ogg,.m4a,.flac,.lab" @change="pick($event.target.files)">
      <button type="button" class="drop" :disabled="busy" :class="{accepting}" data-recording-drop
        :title="busy?t('正在处理录音，请稍候'):t('选择有权训练的干声与同名 LAB')"
        @dragenter.prevent.stop="offerFiles" @dragover.prevent.stop="offerFiles"
        @dragleave.stop="leftDropZone($event) && clearDrop()" @drop.prevent.stop="dropped" @click="input.click()">
        <Icon name="import" :size="18"/> {{ accepting?t('松开以添加录音和标注'):t('选择有权训练的干声与同名 LAB') }} · WAV / FLAC / MP3 / M4A / OGG
      </button>
      <div class="row">
        <b>{{ clips.length }} {{ t('段') }} · {{ seconds.toFixed(1) }} s</b>
        <span>44.1 kHz · 16 bit · {{ t('单声道') }}</span>
        <label><input type="checkbox" v-model="filters">{{ t('缺少标注') }} · {{ missing }}</label>
        <span v-if="silent.length" :title="silent.join(', ')">{{ t('已跳过静音') }} · {{ silent.length }}</span>
        <button v-if="task && busy" type="button" class="btn" @click="task.aborted=true">{{ t('取消') }}</button>
        <button type="button" class="btn primary" :disabled="!clips.length || busy" @click="page=2">{{ t('训练参数') }}</button>
      </div>
      <div v-if="clips.length" class="listing">
        <div v-for="c in filtered" :key="c.stem" class="row">
          <button type="button" class="btn sm" :aria-label="t('试听')" @click="preview(c)"><Icon :name="listening === c.stem ? 'stop' : 'play'" :size="12"/></button>
          <span class="filename" :title="c.source">{{ c.source }}</span><small>{{ (c.frames/44100).toFixed(2) }} s</small>
          <textarea rows="1" :value="c.label" @change="c.label=$event.target.value.trim()" :placeholder="t('标注文本')" maxlength="65536" :disabled="busy" />
          <button type="button" class="btn sm ghost" :aria-label="t('移除')" @click="silence();clips=clips.filter(item=>item.stem!==c.stem)"><Icon name="trash" :size="12"/></button>
        </div>
      </div>
    </div>
    <div class="pane" v-else-if="page === 2">
      <div class="fields">
        <label>{{ t('项目名') }}<input v-model.trim="params.project" maxlength="64"></label>
        <label>{{ t('实验名') }}<input v-model.trim="params.experiment" maxlength="64"></label>
        <label>{{ t('训练步数') }}<input type="number" v-model.number="params.maxUpdates" min="1"></label>
        <label>{{ t('保存间隔') }}<input type="number" v-model.number="params.saveInterval" min="1"></label>
        <label>{{ t('显存预设') }}<select v-model="params.memory"><option>6g_safe</option><option>6g_balanced</option><option value="custom">{{ t('自定义') }}</option></select></label>
        <label>{{ t('检查点步数') }}<input type="number" v-model.number="params.checkpoint" min="0"></label>
        <label>{{ t('歌手名') }}<input v-model.trim="params.name" maxlength="80"></label>
        <label>{{ t('作者') }}<input v-model.trim="params.author" maxlength="80"></label>
      </div>
      <div class="row">
        <button type="button" class="btn primary" data-guide="training-zip" :disabled="busy || !clips.length" @click="exportData(true)">{{ t('导出数据集') }} · WAV + LAB</button>
        <button type="button" class="btn" data-guide="training-json" :disabled="busy" @click="exportData(false)">{{ t('导出参数单') }} · JSON</button>
        <input ref="sheet" type="file" hidden accept=".json" @change="importSheet">
        <button type="button" class="btn" :disabled="busy" @click="sheet.click()">{{ t('导入') }} · JSON</button>
        <b>{{ clips.length }} {{ t('段') }} · {{ t('缺少标注') }} {{ missing }}</b>
      </div>
      <div class="row">
        <label>127.0.0.1 <input type="number" v-model.number="port" min="1024" max="65535"></label>
        <button type="button" class="btn" data-guide="training-local" :disabled="busy || !trainerUrl(port)" @click="open(trainerUrl(port))">{{ t('打开已启动的训练器') }}</button>
      </div>
      <small>{{ t('解压后导入干声，核对标注并做 MFA 对齐。按参数单在外部训练器训练。') }}</small>
    </div>
    <div class="pane" v-else>
      <div class="row">
        <b>DiffSinger</b>
        <button type="button" class="btn primary" data-guide="training-import" :disabled="busy" @click="acceptBank(false)">{{ t('导入') }} ZIP / OUDEP</button>
        <button type="button" class="btn" data-guide="training-folder" :disabled="busy" @click="acceptBank(true)">{{ t('文件夹') }}</button>
        <button type="button" class="btn" @click="emit('banks')">{{ t('声库管理') }}</button>
      </div>
      <small v-if="!imported">{{ t('先在训练器导出声学与时长 ONNX，再打包声库。') }}</small>
      <div class="row" v-if="imported">
        <b>{{ imported.name }}</b>
        <template v-if="imported.ok">
          <span v-for="item in [['声学','hasAcoustic'],['时长','hasDur'],['声码器','vocoder']]" :key="item[1]">{{ t(item[0]) }} · {{ imported[item[1]] ? t('已就绪') : t('缺失') }}</span>
        </template>
        <button type="button" class="btn" :disabled="busy" data-guide="training-recheck" @click="run(checkBank)">{{ t('重新检查') }}</button>
        <button type="button" class="btn primary" data-guide="training-add" :disabled="busy || !readyTrainingBank(imported) || singer.busy" @click="add">{{ t('添加到声部') }}</button>
      </div>
    </div>
    <div v-if="message || issue || progress" class="row status" role="status" aria-live="polite" :class="{ error:issue }">{{ issue || progress || message }}</div>
  </section>
</template>
<style scoped>
.training { overflow:auto;color:var(--ink);background:var(--ui-panel,var(--surface));border:1px solid var(--hairline);border-radius:var(--r-lg);font-size:var(--fs-sm);flex:1;min-height:0; }
.steps,.row,.drop { display:flex;align-items:center;gap:var(--sp-3);flex-wrap:wrap; }
.steps { padding:var(--sp-3);border-bottom:1px solid var(--hairline); }
.steps button { display:flex;gap:var(--sp-2);align-items:center;border:1px solid transparent;border-radius:var(--r-md);background:none;padding:6px 10px;cursor:pointer;color:var(--text2); }
.steps span { font-variant-numeric:tabular-nums;border:1px solid currentColor;display:grid;place-items:center;width:20px;height:20px;border-radius:50%; }
.steps .active { color:var(--ui-link,var(--accent));background:color-mix(in srgb,var(--accent) 10%,transparent); }
.pane { display:grid;gap:var(--sp-4);padding:var(--sp-4); }
.pane small,.row span { font-size:var(--fs-xs);color:var(--text2); }
.drop.accepting,.drop:focus-visible { border-color:var(--accent); outline:2px solid var(--accent); outline-offset:2px; background:color-mix(in srgb,var(--accent) 9%,var(--ui-inset)); }
.drop:disabled {cursor:wait;}
.drop { justify-content:center;background:var(--ui-inset);border:1px dashed var(--accent);border-radius:var(--r-lg);padding:28px;color:var(--accent);cursor:pointer; }
.fields { display:grid;gap:var(--sp-3);grid-template-columns:repeat(auto-fit,minmax(min(185px,100%),1fr)); }
.fields label { display:grid;gap:var(--sp-2); }
input:not([type=checkbox],[type=range]),select,textarea { color:var(--ink);border:1px solid var(--hairline);background:var(--canvas);border-radius:var(--r-sm);padding:7px;min-width:0; }
.row label { display:flex;align-items:center;gap:var(--sp-2); }
.listing { max-height:46vh;overflow:auto; }
.listing .row { padding:6px;border-bottom:1px solid var(--hairline); }
.filename { max-width:135px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
.listing .row textarea { flex:1;resize:vertical;font:inherit; }
.status { padding:12px;margin-inline:var(--sp-4);background:var(--canvas);border-radius:var(--r-md); }
.status.error { color:var(--brand-coral); }
</style>
