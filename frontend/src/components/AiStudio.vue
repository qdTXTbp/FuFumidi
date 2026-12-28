<script setup>
import { computed, ref, onBeforeUnmount, onActivated, onDeactivated, watch } from 'vue';
import { useTasksStore } from '../stores/tasks';
import DotSprite from './DotSprite.vue';
import StudioMidiButton from './StudioMidiButton.vue';
import { useAppStore } from '../stores/app';
import { useUpdateGuard } from '../core/updateGuard';
import { t } from '../core/i18n.js';
import { noteName } from '../core/util.js';
import { queueProjectImport } from '../core/project_import_queue.js';
import { batchInfo, processBatch, hasPendingValidation, HOLD_LIMIT } from '../core/ai_batch.js';

const props = defineProps({blocked:Boolean});
const app = useAppStore(), bridge = window.fuBridge?.ai;
const tasks = useTasksStore();
const panel = ref(null), status = ref(null), prompt = ref(''), title = ref(''), audio = ref([]);
const transcribe = ref(false), confirmed = ref(false), autoImport = ref(true), running = ref(false);
const queue = ref([]), seed = ref(0), message = ref(''), picking = ref(false);
const saving = ref(false), busy = computed(() => running.value || saving.value || picking.value);
const ready = computed(() => status.value?.ready && confirmed.value && !busy.value && !props.blocked &&
  (transcribe.value ? audio.value.length : prompt.value.trim().length));
const destination = computed(() => status.value?.route === 'command' ? t('自备程序') :
  [status.value?.destination,status.value?.model].filter(Boolean).join(' · '));
const workflows = [
  ['piano','Compose 16 bars of expressive solo piano in 4/4 with a melody, a left-hand part, varied velocities and a cadence.'],
  ['band','Compose a 16-bar instrumental arrangement with separate bass, harmony and lead tracks. Use distinct GM instruments.'],
  ['voice','Compose an 8-bar monophonic vocal melody, MIDI range 55–76. Include rests for breathing and no overlapping notes.'],
];
const defaultAudio = 'Transcribe the entire recording to MIDI. Preserve timing, duration, dynamics and separate instrumental parts. Return no invented notes.';
const rules = computed(()=>[t('检查 MIDI'),autoImport.value?t('自动入库'):t('手动入库')].join(' → '));
const preferenceKey = 'fufumidi_ai_workflow_710';
const templateKey = preferenceKey + '_templates';
const templateName = ref(''), templates = ref([]);
function readTemplates() {
  try {
    const rows = JSON.parse(localStorage.getItem(templateKey) || '[]');
    if (!Array.isArray(rows)) return [];
    return rows.filter(x => typeof x?.name === 'string' && x.name.trim() && x.name.length <= 40 &&
      typeof x.prompt === 'string' && x.prompt.length <= 2000 && typeof x.transcribe === 'boolean' &&
      typeof x.autoImport === 'boolean' && Number.isInteger(x.seed) && x.seed >= 0 && x.seed <= 2147483647)
      .slice(0,16).map(({name,prompt,transcribe,autoImport,seed})=>({name,prompt,transcribe,autoImport,seed}));
  } catch { return []; }
}
const modeTemplates = computed(()=>templates.value.filter(x=>x.transcribe===transcribe.value));
function persist(rows) {
  try {
    localStorage.setItem(templateKey, JSON.stringify(rows));
    templates.value = rows;
    templateName.value = message.value = '';
  } catch { message.value=t('未能保存工作流偏好'); }
}
function saveTemplate() {
  const name = templateName.value.trim();
  if (!name || templates.value.length >= 16 || (!transcribe.value && !prompt.value.trim())) return;
  if (modeTemplates.value.some(x=>x.name===name)) { message.value=t('模板名称已存在'); return; }
  persist([...templates.value,{name,transcribe:transcribe.value,prompt:prompt.value.trim(),
    autoImport:autoImport.value,seed:Math.max(0,Math.min(2147483647,Math.trunc(Number(seed.value)||0)))}]);
}
function applyTemplate(row) {
  confirmed.value = false;
  prompt.value = row.prompt;
  seed.value = row.seed;
  autoImport.value = row.autoImport;
  message.value = '';
}
const info = computed(()=>batchInfo(queue.value));
const heldCount = computed(()=>queue.value.filter(row=>row.bytes).length);
// The assistant survives page changes. A library removal or sync may retire
// a result while the batch is still visible, even with another song of that name.
const libraryIds = computed(()=>new Set(app.songs.map(song=>song.id)));
function songAvailable(row) { return !!row.songId && libraryIds.value.has(row.songId); }
watch(()=>info.value.held, (size,previous)=>{
  if (previous>=HOLD_LIMIT && size<HOLD_LIMIT) message.value='';
});
const canRetry = computed(()=>queue.value.length && queue.value.every(x=>!!x.token===transcribe.value));
const unfinished = computed(()=>canRetry.value && info.value.done<queue.value.length);
const stopping = ref(false), pauseAfter = ref(false), discard = ref(false);
const awaitingCheck = computed(()=>queue.value.filter(hasPendingValidation).length);
const unsaved = computed(()=>info.value.unsaved + awaitingCheck.value);
const hasResults = computed(()=>info.value.held>0 || awaitingCheck.value>0);
let active=true, panelSession=0;
function openFromTasks() {
  if (active && tasks.openAssistant) {
    tasks.openAssistant=false;
    void open();
  }
}
watch(()=>tasks.openAssistant,openFromTasks,{flush:'post'});
watch(()=>tasks.cancelAssistant,id=>{
  if (!id) return;
  tasks.cancelAssistant='';
  if (running.value && queue.value.some(row=>row.taskId===id)) stop();
},{flush:'sync'});
watch(queue,()=>{ tasks.assistant=[]; },{flush:'sync'});
function begin(row) {
  const index=queue.value.indexOf(row);
  tasks.assistant=tasks.assistant.filter(item=>item.id!==row.taskId);
  row.taskId='ai-'+crypto.randomUUID();
  // Keep filenames, prompts, paths, adapter responses and credentials out of
  // the task drawer, notifications and reports.
  tasks.assistant.unshift({
    id:row.taskId,kind:'assistant',title:(row.token?t('AI 替代转录'):t('提示词生成 MIDI'))+
      ' · '+(index+1)+'/'+queue.value.length,
    status:'running',startedAt:Date.now(),endedAt:null,progress:0,cancelable:true,
  });
}
function finish(row) {
  const task=tasks.assistant.find(item=>item.id===row.taskId);
  if (!task) return;
  task.cancelable=false;
  task.endedAt=Date.now();
  task.status=row.phase==='done'?'done':row.phase==='failed'?'error':'canceled';
  task.progress=task.status==='done'?1:0;
  if (row.problem) task.error=row.problem;
}
let validator, stopValidation;
function validate(result) {
  // A worker may silently exit without an error event. On cancellation give
  // an already computed result time to arrive, then retain the original locally.
  let timer;
  return new Promise((resolve,reject)=>{
    const fail = () => reject(new Error('worker-error'));
    stopValidation = () => {
      clearTimeout(timer);
      timer = setTimeout(fail, 1000);
    };
    try {
      validator ??= new Worker(new URL('../core/ai_midi.worker.js', import.meta.url), {type:'module'});
      validator.onerror=validator.onmessageerror=fail;
      validator.onmessage=({data})=>data ? resolve(data) : reject(new Error('invalid-midi'));
      const bytes=result.midi;
      const transfer=bytes instanceof Uint8Array && bytes.byteLength===bytes.buffer.byteLength ? [bytes.buffer] : [];
      timer = setTimeout(fail, stopping.value ? 1000 : 60000);
      validator.postMessage(result,transfer);
    } catch { fail(); }
  }).finally(()=>{
    clearTimeout(timer);
    stopValidation = null;
  });
}
useUpdateGuard(()=>busy.value ? 'WORK_ACTIVE' : unsaved.value ? 'UNSAVED' : null);
watch([transcribe,prompt,title,seed,audio,autoImport],()=>{ confirmed.value=false; });
watch(transcribe,()=>{ prompt.value=''; message.value=''; });
function describeError(code,retryAt) {
  const labels = {
    'connection':t('无法连接平台，请检查地址和网络'),
    'http-402':t('平台拒绝请求，请检查可用额度'),
    'http-404':t('未找到平台接口或模型'),
    'http-405':t('平台接口不支持此请求方式'),
    'http-408':t('平台请求超时'),
    'http-413':t('文件超出平台接收上限'),
    'http-415':t('平台不支持此音频格式'),
    'http-401':t('鉴权失败，请检查平台配置'),
    'http-403':t('平台拒绝访问，请检查权限'),
    'http-429':t('请求过于频繁，请稍后继续'),
    'worker-error':t('校验未完成，可继续本项，无需重新请求平台'),
    'import-error':t('未新增曲目，可另存 MIDI'),
    'no-files':t('每个输入需要返回一个 MIDI'),
    'too-many-files':t('每个输入需要返回一个 MIDI'),
    'endpoint':t('请配置平台地址和模型'),
    'command':t('请检查自备程序路径和参数'),
    'spawn-error':t('请检查自备程序路径和参数'),
    'confirm':t('配置已变更，请重新打开助手'),
    'disabled':t('请在设置 → AI 接入中允许 AI 生成'),
    'key-address':t('请在 AI 接入页更新已绑定的密钥'),
    'key-storage':t('无法读取本机密钥，请重新设置'),
    'not-configured':t('请设置自备程序或平台'),
    'platform-audio':t('对话模型仅接收不超过 12 MiB 的 WAV 或 MP3'),
    'batch-limit':t('每批最多选择 32 个文件'),
    'api-audio':t('每个音频文件上限 64 MiB'),
    'bad-audio':t('音频不可用或超过 512 MiB'),
    'oversize':t('输入或结果超过接口大小限制'),
    'reselect':t('音频已变化，请重新选择'),
    'bad-result':t('接口返回格式无效'),
    'invalid-midi':t('MIDI 无效或没有可用音符'),
    'one-midi':t('每个输入需要返回一个 MIDI'),
    'incomplete':t('模型未完整返回，请缩短任务'),
    'cancelled':t('已取消'),
    'timeout':t('生成超时'),
    'busy':t('已有任务正在运行'),
    'provider-failed':t('自备程序执行失败'),
    'io-error':t('请求失败，请检查文件和接口连接'),
  };
  const label = labels[code] || (/^http-5\d\d$/.test(code)
    ? t('平台服务异常，请稍后重试')+' · '+code.slice(5)
    : String(code || t('任务失败')));
  return Number.isFinite(retryAt) && retryAt > Date.now()
    ? label+' · '+t('建议重试时间')+' '+new Date(retryAt).toLocaleString() : label;
}
async function open() {
  if (!bridge || panel.value?.open) return;
  const session=++panelSession;
  discard.value=false;
  panel.value.showModal();
  if (busy.value) return;
  confirmed.value = false;
  status.value = null;
  templates.value = readTemplates();
  try {
    const pref = JSON.parse(localStorage.getItem(preferenceKey) || '{}');
    autoImport.value = pref.autoImport !== false;
  } catch { autoImport.value = true; }
  try {
    const current = await bridge.status();
    if (session===panelSession) status.value = current;
  } catch { if (session===panelSession) status.value = {ready:false,code:'io-error'}; }
}
function settings() {
  panel.value.close();
  app.ui.settingsTab = 'ai';
  app.ui.settingsOpen = true;
}
async function choose(row=null) {
  if (busy.value || (row ? !row.token || row.phase==='done' : hasResults.value)) return;
  message.value = '';
  picking.value = true;
  try {
    const res = await bridge.pickAudio(row?.token);
    if (!res.ok) message.value = describeError(res.code);
    else if (res.items.length && row) {
      const replacement = res.items[0];
      audio.value = audio.value.map(item => item.token===row.token ? replacement : item);
      tasks.assistant = tasks.assistant.filter(task => task.id!==row.taskId);
      Object.assign(row,{name:replacement.name,token:replacement.token,phase:'pending',taskId:null,seconds:null,problem:''});
      confirmed.value = discard.value = false;
    } else if (res.items.length) { audio.value=res.items; queue.value=[]; }
  } catch { message.value = describeError('io-error'); }
  finally { picking.value = false; }
}
function forget() {
  discard.value=false;
  audio.value = [];
  queue.value = [];
  confirmed.value = false;
  bridge?.forgetAudio().catch(()=>undefined);
}
function importName(row) {
  // Audio inputs have a file extension. Composition titles may end in a
  // movement number or a version, which is part of the title.
  const name = row.name.replace(row.token ? /\.[^.]+$/ : /\.(mid|midi)$/i, '');
  return 'AI - '+(name.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,72) || 'MIDI')+'.mid';
}
async function importResult(row) {
  if (!row.bytes || saving.value) return;
  saving.value = true;
  try {
    const ids = await app.importFiles([{name:importName(row),bytes:row.bytes}],undefined,{
      background:true,checkedMidi:{bytes:row.bytes,tracks:row.tracks,duration:row.duration}
    });
    if (ids?.length) {
      row.songId=ids[0];
      row.bytes=null;
      row.problem='';
      const task=tasks.assistant.find(item=>item.id===row.taskId);
      if (task) delete task.error;
    }
    else row.problem = t('未新增曲目，可另存 MIDI');
  } catch { row.problem = t('未新增曲目，可另存 MIDI'); }
  finally { saving.value = false; }
}
async function importHeld() {
  if (busy.value) return;
  discard.value=false;
  for (const row of queue.value) {
    if (row.bytes) await importResult(row);
  }
}
async function save(row) {
  if (busy.value || !row.bytes) return;
  saving.value = true;
  try {
    const result = await window.fuBridge.saveBinary({name:importName(row),data:row.bytes});
    if (result?.error) row.problem=t('保存失败');
    else if (result?.ok) {
      row.saved=true;
      row.problem='';
      const task=tasks.assistant.find(item=>item.id===row.taskId);
      if (task) delete task.error;
    }
  } catch { row.problem=t('保存失败'); }
  finally { saving.value=false; }
}
function stillOpen(session,row) {
  return active && panel.value?.open && session===panelSession && queue.value.includes(row);
}
async function sendToSinger(row) {
  const session=panelSession;
  if (busy.value || !stillOpen(session,row)) return;
  saving.value=true;
  try {
    const item=row.songId && app.songs.find(x=>x.id===row.songId);
    let bytes=row.bytes || item?.__bytes;
    if (!bytes && item?.__dbBytes) {
      try { bytes=(await window.fuBridge.dbSongGet(item.id))?.bytes; } catch { /* try the mirror */ }
    }
    if (!bytes && item?.meta?.path) bytes=await window.fuBridge.readBinary(item.meta.path);
    if (!stillOpen(session,row)) return;
    if ((item && !app.songs.includes(item)) || !(bytes?.length || bytes?.byteLength)) throw new Error('missing');
    if (!queueProjectImport({kind:'midi',bytes,name:row.name})) throw new Error('missing');
    app.setView('singer');
    panel.value.close();
    app.toast(t('已发送到调教工程'),'ok');
  } catch { row.problem=t('转录结果文件不存在或为空'); }
  finally { saving.value=false; }
}
async function visit(row,view) {
  const session=panelSession;
  if (busy.value || !stillOpen(session,row)) return;
  saving.value=true;
  const id=row.songId;
  const problem=t('无法打开这首曲目，请检查曲库或重新导入');
  try {
    const item=app.songs.find(song=>song.id===id);
    if (!item) { row.problem=problem; return; }
    if (app.currentId!==id && !await app.selectSong(id)) {
      if (stillOpen(session,row)) row.problem=problem;
      return;
    }
    // A second selection, deletion or modal close may have won while the
    // store decoded MIDI. Never send the replacement song to this view.
    if (!stillOpen(session,row) || app.currentId!==id || !app.songs.includes(item)) return;
    row.problem='';
    app.setView(view);
    panel.value.close();
  } catch { if (stillOpen(session,row)) row.problem=problem; }
  finally { saving.value=false; }
}
async function run(retry=false,only=null) {
  // A single retained provider reply can be checked offline, even if the
  // platform was disabled. This path must never submit any other rows.
  const localOnly = retry && only && queue.value.includes(only) && hasPendingValidation(only);
  if (busy.value || props.blocked) return;
  if (!localOnly && (!ready.value || (retry ? !canRetry.value : hasResults.value))) return;
  discard.value=false;
  message.value = '';
  const st = status.value;
  const config = {kind:'midi',workflow:'midi',revision:st?.revision,confirmed:true,
    prompt:prompt.value.trim() || defaultAudio,title:transcribe.value ? '' : title.value,seed:seed.value};
  try { localStorage.setItem(preferenceKey,JSON.stringify({autoImport:autoImport.value})); }
  catch { message.value=t('未能保存工作流偏好'); }
  if (!retry) {
    queue.value = (transcribe.value ? audio.value : [{name:title.value || 'Composition'}])
      .map(item=>({name:item.name,token:item.token,phase:'pending'}));
  }
  stopping.value=pauseAfter.value=false;
  running.value=true;
  try {
    const outcome=await processBatch(queue.value,{
      only,
      request:row=>localOnly ? {ok:false,code:'confirm'} : bridge.generate({...config,audioToken:row.token}),
      begin,finish,validate,describe:describeError,
      store:autoImport.value ? importResult : null,
      shouldStop:()=>stopping.value,
      shouldPause:()=>pauseAfter.value || props.blocked,
    });
    if (!panel.value?.open && queue.value.length) {
      const summary=[t('创作助手'),t('已完成')+' '+info.value.done+'/'+queue.value.length];
      if (info.value.failed) summary.push(t('失败')+' '+info.value.failed);
      if (unsaved.value) summary.push(t('未保存')+' '+unsaved.value);
      if (outcome==='stopped') summary.push(t('已取消'));
      if (outcome==='paused' || outcome==='full' || (outcome==='failed' && info.value.pending)) summary.push(t('已暂停'));
      app.toast(summary.join(' · '),info.value.failed || unsaved.value?'warn':'ok');
    }
    if (outcome==='failed' && info.value.pending) message.value=t('批次已暂停，其他等待项尚未发送');
    if (outcome==='full') message.value=t('请先入库已有结果，再继续剩余任务');
    if (outcome==='paused') message.value=t('已暂停，可继续未完成项');
    if (outcome==='stopped') message.value=t('已取消');
  } finally {
    validator?.terminate();
    validator=null;
    running.value=stopping.value=pauseAfter.value=false;
    confirmed.value=false;
  }
}
function stop() {
  stopping.value=true;
  stopValidation?.();
  for (const task of tasks.assistant) if (task.status==='running') task.cancelable=false;
  bridge?.cancel().catch(()=>undefined);
}
onActivated(()=>{ active=true; openFromTasks(); });
onDeactivated(()=>{ active=false; panel.value?.close(); });
onBeforeUnmount(()=>{ if (running.value) stop(); forget(); });
</script>
<template>
  <button v-if="bridge" class="btn sm" data-guide="ai-studio" @click="open"><DotSprite style="--dot-size:24px" :action="busy?'conduct':'idle'"/>{{ t('创作助手') }}{{ busy?' …':'' }}</button>
  <Teleport to="body">
    <dialog ref="panel" class="ai-studio" data-mcp-sensitive :aria-label="t('创作助手')" @close="confirmed=false">
      <header><b><DotSprite style="--dot-size:56px" :action="running?'conduct':'waiting'"/> Dot · {{ t('创作助手') }} · MIDI</b><button class="btn sm" @click="panel.close()">{{ running?t('后台运行'):t('关闭') }}</button></header>
      <div v-if="!status">{{ t('加载中') }}</div>
      <div v-else-if="!status.ready">
        <p>{{ describeError(status.code) }}</p>
        <button class="btn sm primary" @click="settings">{{ t('打开设置') }}</button>
      </div>
      <template v-else>
        <fieldset v-show="!running" :disabled="busy">
          <div class="ai-row">
            <button class="btn sm" :class="{primary:!transcribe}" @click="transcribe=false">{{ t('提示词生成 MIDI') }}</button>
            <button class="btn sm" :class="{primary:transcribe}" @click="transcribe=true">{{ t('AI 替代转录') }}</button>
            <button class="btn sm ghost" @click="settings">{{ t('设置') }}</button>
          </div>
          <div v-if="transcribe" class="ai-row">
            <button class="btn sm" @click="choose()" :disabled="hasResults">{{ t('选择音频') }} · {{ audio.length }}</button>
            <span v-if="status.route==='platform'">WAV / MP3 ≤ 12 MiB</span><span v-else>≤ {{ status.route==='command'?512:64 }} MiB</span>
            <small>{{ audio.map(x=>x.name).join(' · ') }}</small>
          </div>
          <div v-else class="ai-row">
            <button v-for="([id,text],i) in workflows" :key="id" class="btn sm" @click="prompt=text">{{ [t('钢琴小品'),t('乐队编配'),t('人声旋律')][i] }}</button>
            <input v-model="title" class="text-input" maxlength="80" :placeholder="t('标题')" />
          </div>
          <details>
            <summary>{{ t('本地工作流模板') }} · {{ modeTemplates.length }}</summary>
            <div class="ai-row" v-for="item in modeTemplates" :key="item.name">
              <button class="btn sm" @click="applyTemplate(item)">{{ item.name }}</button>
              <button class="btn sm ghost" @click="persist(templates.filter(x=>x!==item))">{{ t('删除') }}</button>
            </div>
            <small>{{ t('仅在本机保存名称、提示词、种子和入库偏好，请勿填写敏感信息。') }}</small>
            <div class="ai-row">
              <input v-model="templateName" class="text-input" maxlength="40" :placeholder="t('模板名称')" />
              <button class="btn sm" :disabled="!templateName.trim() || templates.length>=16 || (!transcribe && !prompt.trim())"
                @click="saveTemplate">{{ t('保存模板') }} · {{ templates.length }}/16</button>
            </div>
          </details>
          <textarea v-model="prompt" maxlength="2000" rows="3" :placeholder="transcribe?t('留空时自动要求完整转录，保留时值、力度和分轨'):t('描述旋律、风格、拍号和配器')"></textarea>
          <div class="ai-row">
            <label v-if="status.route!=='platform'">{{ t('随机种子') }} <input type="number" v-model.number="seed" min="0" max="2147483647" /></label>
            <label><input type="checkbox" v-model="autoImport" /> {{ t('自动入库') }}</label>
            <small>{{ rules }}</small>
          </div>
          <small>{{ status.route==='command'?t('仅使用可信程序。程序拥有本机权限，可能会联网。'):t('平台将接收提示词和所选音频内容。') }}</small>
          <label class="ai-consent"><input type="checkbox" v-model="confirmed" /> {{ transcribe?t('将提示词与所选音频交给'):t('将提示词交给') }} <strong>{{ destination }}</strong></label>
        </fieldset>
        <div v-if="!running" class="ai-row">
          <button v-if="unfinished" class="btn sm primary" :disabled="!ready || info.held>=HOLD_LIMIT" @click="run(true)">{{ t('继续未完成项') }}</button>
          <button v-if="!hasResults" class="btn sm" :class="{primary:!unfinished}" :disabled="!ready" @click="run(false)">{{ unfinished ? t('重新运行全部') : t('运行工作流') }}</button>
          <span v-if="blocked">{{ t('已有任务正在运行') }}</span>
        </div>
      </template>
      <div v-if="queue.length" class="ai-row ai-progress" :class="{active:running}" role="status">
        <progress :max="queue.length" :value="info.done+info.failed" :aria-label="t('任务进度')" />
        <span>{{ t('已完成') }} {{ info.done }}/{{ queue.length }}</span>
        <span v-if="info.failed">{{ t('失败') }} {{ info.failed }}</span>
        <span v-if="unsaved">{{ t('未保存') }} {{ unsaved }}</span>
        <button v-if="running && info.pending>1" class="btn sm" :disabled="stopping" :aria-pressed="pauseAfter"
          @click="pauseAfter=!pauseAfter">{{ pauseAfter?t('取消暂停'):t('本项完成后暂停') }}</button>
        <button v-if="running" class="btn sm" :disabled="stopping" @click="stop">{{ t('取消') }}</button>
      </div>
      <div v-if="!busy && (audio.length || queue.length)" class="ai-row ai-clear">
        <button v-if="heldCount>1 && !discard" class="btn sm" @click="importHeld">{{ t('全部加入曲库') }} · {{ heldCount }}</button>
        <template v-if="discard && unsaved">
          <span role="alert">{{ t('清空将丢失尚未保存的 MIDI') }}</span>
          <button class="btn sm" @click="discard=false">{{ t('取消') }}</button>
          <button class="btn sm" @click="forget">{{ t('确认清空') }}</button>
        </template>
        <button v-else class="btn sm ghost" @click="unsaved ? discard=true : forget()">{{ t('清空任务与临时结果') }}</button>
      </div>
      <p v-if="message" role="alert">{{ message }}</p>
      <div v-for="(row,i) in queue" :key="i" class="ai-result">
          <b>{{ row.name }} · {{ ({pending:t('等待中'),running:t('运行中'),validating:t('检查 MIDI'),done:t('已完成'),failed:t('失败')})[row.phase] }}</b>
          <button v-if="status?.ready && canRetry && row.token && row.phase!=='done' && !busy" class="btn sm"
            data-guide="ai-replace-audio" @click="choose(row)">{{ t('重选此项音频') }}</button>
          <button v-if="hasPendingValidation(row) && !busy" class="btn sm" data-guide="ai-recheck-midi"
            :disabled="blocked || info.held>=HOLD_LIMIT" @click="run(true,row)">{{ t('检查 MIDI') }}</button>
          <button v-else-if="status?.ready && canRetry && ['failed','pending'].includes(row.phase) && !busy" class="btn sm"
            :disabled="!ready || info.held>=HOLD_LIMIT" @click="run(true,row)">{{ row.phase==='failed'?t('仅重试此项'):t('仅运行此项') }}</button>
          <span v-if="row.songId">{{ songAvailable(row) ? t('已入库') : t('已从曲库移除') }}</span>
          <span v-if="row.saved && !songAvailable(row)">{{ t('已另存') }}</span>
          <span v-if="row.seconds">{{ row.seconds }} s</span>
          <small v-if="row.meta">AI · {{ row.meta.provider }} {{ row.meta.model }} · {{ row.tracks }} {{ t('音轨') }} · {{ row.count }} {{ t('音符') }} · {{ noteName(row.min) }}–{{ noteName(row.max) }}</small>
          <span v-if="row.problem" role="alert">{{ row.problem }}</span>
          <button v-if="row.bytes" class="btn sm" :disabled="busy" @click="importResult(row)">{{ t('加入曲库') }}</button>
          <button v-if="row.saved && row.bytes" class="btn sm" :disabled="busy" @click="row.bytes=null">{{ t('释放已另存的结果') }}</button>
          <button v-if="row.bytes" class="btn sm" :disabled="busy" @click="save(row)">{{ t('另存 MIDI') }}</button>
          <StudioMidiButton v-if="row.phase === 'done' && (row.bytes || songAvailable(row))" :row="row"
            :disabled="busy || blocked" @sent="panel?.close()" />
          <button v-if="row.bytes || songAvailable(row)" class="btn sm" :disabled="busy" @click="sendToSinger(row)">{{ t('作为新轨送到调教') }}</button>
          <template v-if="songAvailable(row)">
            <button class="btn sm" :disabled="busy" @click="visit(row,'convert')">{{ t('转换') }}</button>
            <button class="btn sm" :disabled="busy" @click="visit(row,'edit')">{{ t('编辑') }}</button>
            <button class="btn sm" :disabled="busy" @click="visit(row,'analyze')">{{ t('分析') }}</button>
          </template>
      </div>
    </dialog>
  </Teleport>
</template>
<style scoped>
.ai-studio { width:min(640px,92vw); max-height:82vh; overflow:auto; margin:auto; padding:var(--sp-4); border:1px solid var(--hairline); border-radius:var(--r-lg); background:var(--surface); color:var(--text); font-size:var(--fs-sm); overflow-wrap:anywhere; }
.ai-studio::backdrop { background:color-mix(in srgb,var(--text) 28%,transparent); }
header,.ai-row,.ai-result { display:flex; align-items:center; flex-wrap:wrap; gap:var(--sp-2); }
header { justify-content:space-between; margin-bottom:var(--sp-3); font-size:var(--fs-md); }
fieldset { border:0; padding:0; display:grid; gap:var(--sp-3); margin:0 0 var(--sp-3); min-width:0; }
textarea,input[type=number] { border:1px solid var(--hairline); border-radius:var(--r-sm); background:var(--canvas); color:var(--text); font:inherit; padding:var(--sp-2); }
textarea { resize:vertical; width:100%; }
input[type=number] { width:105px; }
.ai-progress, .ai-clear { margin-top:var(--sp-2); }
.ai-progress.active { position:sticky; top:0; z-index:1; background:var(--surface); padding-block:var(--sp-2); }
.ai-progress progress { flex:1 1 90px; min-width:68px; max-width:100%; accent-color:var(--accent-sapphire); }
.ai-result { margin-top:var(--sp-2); padding:var(--sp-2) 0; border-top:1px solid var(--hairline); }
small { color:var(--text2); font-size:var(--fs-sm); }
.ai-result small { flex-basis:100%; }
.ai-consent { background:var(--surface-soft); border-radius:var(--r-sm); padding:var(--sp-2); }
</style>
