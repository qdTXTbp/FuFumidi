<script setup>
import { VIDEO_BLACK } from '../../core/palette.js';
import { ref, computed, watch, onBeforeUnmount } from 'vue';
import { videoAt, videoTimeline, exportSampleMovie } from '../../core/sample_video.js';
import { protectWrite } from '../../core/updateGuard';
import { recordExport } from '../../core/export_history.js';
import { sampleText as tr } from './sample_words.js';

const props = defineProps({ buffer:Object, plan:Object, pad:Number, playing:Boolean, busy:Boolean });
const emit = defineEmits(['change','start','finish']);
const picker = ref(null);
const display = ref(null);
const filename = ref('');
const objectUrl = ref('');
const status = ref('');
const sourceReady = ref(false);
const visible = ref(false);
const exporting = ref(false);
const percent = ref(0);
const fps = ref(30), height = ref(720);
const bridge = window.fuBridge;
const pattern = computed(() => props.plan.pattern);
const locate = computed(() => videoTimeline(props.plan));
const settings = computed(() => pattern.value.video || {offsetMs:0,pads:[]});
const current = computed(() => settings.value.pads[props.pad] || {});
const boundaries = computed(() => [pattern.value.fromMs,...pattern.value.cuts,pattern.value.toMs]);
let controller = null;

function release() {
  controller?.abort();
  const video = display.value;
  if (video && objectUrl.value) {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(objectUrl.value);
  }
  objectUrl.value = filename.value = '';
  sourceReady.value = visible.value = false;
}
function choose(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file || exporting.value) return;
  release();
  status.value = '';
  if (!/\.(mp4|webm|mov|m4v)$/i.test(file.name) || !file.size) {
    status.value = '请选择可解码的本地视频'; return;
  }
  filename.value = file.name;
  objectUrl.value = URL.createObjectURL(file);
  display.value.src = objectUrl.value;
}
function ready() {
  const video = display.value;
  if (!objectUrl.value || !video?.videoWidth || !Number.isFinite(video.duration) || video.duration <= 0) return;
  sourceReady.value = true;
  showPad();
}
function failed() {
  if (objectUrl.value) {
    status.value = '请选择可解码的本地视频';
    sourceReady.value = false;
  }
}
function align(key, value) {
  const next = {...settings.value};
  if (key === 'offsetMs') next.offsetMs = value;
  else {
    next.pads = next.pads.slice();
    next.pads[props.pad] = {...current.value,[key]:value};
  }
  emit('change',next);
}
function displayAt(event,elapsed,p,force = false) {
  const video = display.value;
  if (!sourceReady.value || exporting.value || !video) return;
  const position = videoAt(event,elapsed,p,video.duration);
  visible.value = position != null;
  if (position == null || (!force && video.seeking)) return;
  if (Math.abs(position-video.currentTime) >= .001) video.currentTime = position;
}
function showPad(elapsed = 0) {
  const offset = boundaries.value[props.pad] / 1000;
  const source = boundaries.value[props.pad+1] / 1000 - offset;
  const speed = 2 ** (pattern.value.pitch/12);
  displayAt({pad:props.pad,offset,source,length:source/speed,speed},elapsed,pattern.value,elapsed === 0);
}
function sync(seconds) {
  const event = locate.value(seconds);
  displayAt(event,seconds - (event?.start || 0),pattern.value);
}
watch([() => props.pad,pattern],() => showPad());
watch(() => props.playing,playing => { if (!playing) showPad(); });
defineExpose({sync,showPad});

async function saveMovie() {
  if (props.busy || !sourceReady.value || exporting.value || !bridge?.videoExportBegin) return;
  exporting.value = true;
  percent.value = 0;
  status.value = '';
  emit('start');
  controller = new AbortController();
  const {signal} = controller;
  const name = filename.value.replace(/\.[^.]*$/,'') + '-sample';
  try {
    const saved = await protectWrite(() => exportSampleMovie({
      bridge,video:display.value,plan:props.plan,buffer:props.buffer,name,
      fps:fps.value,height:height.value,signal,progress:p => { percent.value = Math.floor(p); },
    }));
    if (saved?.ok) {
      recordExport({kind:'Video',name:name+'.mp4',path:saved.path || ''});
      status.value = '音 MAD 视频已导出';
    } else if (saved?.canceled) status.value = '已取消';
    else if (saved?.code === 'FILE_EXISTS') status.value = '请换一个新文件名';
    else status.value = '视频导出失败，请检查源文件和编码器';
  } catch (err) {
    status.value = signal.aborted ? '已取消' : err.message === 'sample-size'
      ? '采样过长，请缩短选区、起始拍或重复次数' : '视频导出失败，请检查源文件和编码器';
  } finally {
    controller = null;
    exporting.value = false;
    emit('finish');
    showPad();
  }
}
function cancel() { controller?.abort(); }
onBeforeUnmount(() => { if (exporting.value) emit('finish'); release(); });
</script>

<template>
  <section class="video-link">
    <div class="row">
      <strong>{{ tr('视频联动') }}</strong>
      <input ref="picker" hidden type="file" accept=".mp4,.webm,.mov,.m4v" @change="choose" />
      <button class="btn sm" :disabled="busy || exporting" @click="picker.click()">{{ tr('选择本地视频') }}</button>
      <span class="name">{{ filename }}</span>
      <button v-if="filename" class="btn sm" :disabled="exporting" @click="release(); status=''">{{ tr('解除链接') }}</button>
      <small v-if="!filename">{{ tr('仅保存对齐参数，重新打开需再次选择视频。') }}</small>
    </div>
    <div v-show="filename" class="layout">
      <div class="monitor">
        <video ref="display" muted playsinline preload="auto" :style="{opacity:visible || exporting?1:0}"
               @loadeddata="ready" @error="failed"></video>
      </div>
      <fieldset :disabled="!sourceReady || busy || exporting">
        <div class="row">
          <label>{{ tr('全局偏移') }} ms
            <input type="number" class="num-input" min="-86400000" max="86400000" :value="settings.offsetMs"
                   @change="align('offsetMs',+$event.target.value)" />
          </label>
          <label>#{{ pad+1 }} {{ tr('视频起点') }} ms
            <input type="number" class="num-input" min="0" max="86400000" :value="current.startMs ?? ''"
                   :placeholder="String(Math.round(boundaries[pad]))"
                   @change="align('startMs',$event.target.value===''?null:+$event.target.value)" />
          </label>
          <button class="btn sm" @click="align('startMs',null)">{{ tr('跟随切片') }}</button>
        </div>
        <div class="row">
          <label>{{ tr('画面倍率') }}
            <input class="num-input" type="number" min=".125" max="8" step=".125" :value="current.speed ?? 1"
                   @change="align('speed',+$event.target.value)" />
          </label>
          <label><input type="checkbox" :checked="current.freeze" @change="align('freeze',$event.target.checked)" />{{ tr('定格') }}</label>
          <select class="select-input" v-model="height" aria-label="MP4">
            <option :value="720">720p</option><option :value="1080">1080p</option>
          </select>
          <select class="select-input" v-model="fps" aria-label="FPS">
            <option v-for="n in [24,25,30,60]" :key="n" :value="n">{{ n }} fps</option>
          </select>
          <button class="btn sm primary" :disabled="!plan.events.length || !bridge?.videoExportBegin" @click="saveMovie">
            {{ tr('导出音 MAD 视频') }} · MP4
          </button>
        </div>
        <small>{{ tr('按打击垫或试听查看联动。导出使用编排采样音频，休止处为黑场。') }}</small>
      </fieldset>
    </div>
    <div class="row" v-if="exporting">
      <progress max="100" :value="percent"></progress>
      {{ percent }}%
      <button class="btn sm" :disabled="percent>=98" @click="cancel">{{ tr('取消') }}</button>
    </div>
    <small v-if="status" role="status">{{ tr(status) }}</small>
  </section>
</template>

<style scoped>
.video-link { display:grid; gap:var(--sp-2); border-top:1px solid var(--hairline); padding-top:var(--sp-2); }
.row,label { display:flex; align-items:center; flex-wrap:wrap; gap:var(--sp-2); }
.layout { display:flex; gap:var(--sp-3); flex-wrap:wrap; }
.monitor { flex:0 1 225px; aspect-ratio:16/9; background:v-bind(VIDEO_BLACK); border-radius:var(--r-sm); overflow:hidden; align-self:flex-start; }
.monitor video { display:block; width:100%; height:100%; object-fit:contain; }
fieldset { border:0; padding:0; margin:0; flex:1 1 340px; min-width:0; display:grid; gap:var(--sp-2); }
small,.name { color:var(--muted); overflow-wrap:anywhere; }
.num-input { width:8em; }
.select-input { width:auto; }
</style>
