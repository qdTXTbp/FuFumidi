<script setup>
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { t } from '../../core/i18n.js';
import { fmtSize, fmtTime } from '../../core/util.js';
import { audioLabelPatch, audioLyricIndex, parseAudioLyrics, vAudioCover } from '../../core/media-library/metadata.js';
import Icon from '../Icon.vue';

const props = defineProps({
  row: {type:Object, required:true},
  at: {type:Number, default:-1},
  playing: Boolean,
  editable: Boolean,
});
const emit = defineEmits(['seek','updated','close','error']);
const editing = ref(false), panel = ref('info'), draft = ref({}), busy = ref(false);
const labels = computed(() => ({
  title:t('曲名'), artist:t('艺术家'), album:t('专辑'), trackNumber:t('曲目编号'),
  year:t('年份'), genre:t('流派'), tags:t('标签'),
}));
const title = computed(() => props.row.title || props.row.displayName || t('未命名'));
const duration = computed(() => props.row.duration || props.row.dur);
const stream = computed(() => {
  const r = props.row;
  const codec = r.codec?.startsWith('pcm_') ? 'PCM' : r.codec?.toUpperCase();
  const encoding = [...new Set([r.container?.toUpperCase(),codec].filter(Boolean))].join(' / ');
  return [
    [t('格式'), encoding],
    [t('采样率'), r.sampleRate > 0 && r.sampleRate / 1000 + ' kHz'],
    [t('位深'), r.bits > 0 && r.bits + ' bit'],
    [t('声道'), r.channels > 0 && (r.channels === 1 ? t('单声道') : r.channels === 2 ? t('立体声') : r.channels)],
    [t('码率'), r.bitrate > 0 && r.bitrate + ' kbps'],
    [t('文件大小'), r.size > 0 && fmtSize(r.size)],
  ].filter(([,value]) => value);
});

const lines = shallowRef([]), timed = ref(false), loading = ref(false), unavailable = ref(false);
const follow = ref(true), offset = ref(0), lyricsBox = ref(null), retry = ref(0);
const pageSize = 80;
const active = computed(() => audioLyricIndex(lines.value, props.at));
const page = computed(() => lines.value.slice(offset.value,offset.value+pageSize));
const hasLyrics = computed(() => lines.value.some(line => line.text));
const patch = computed(() => audioLabelPatch(props.row, draft.value));

const tagDialog = ref(null), review = shallowRef(null), checked = ref([]), tagResult = ref('');
watch(() => props.row.id, () => {
  editing.value = false;
  tagResult.value='';
  tagDialog.value?.close();
  panel.value = props.playing || props.row.hasLyrics ? 'lyrics' : 'info';
}, {immediate:true});
watch([() => props.row.id, () => props.row.path, () => props.row.mtimeMs, () => props.row.fp,
  () => props.row.startSec, () => props.row.endSec, () => props.row.duration, retry], async (_values, _previous, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  lines.value = [];
  timed.value = false;
  loading.value = true;
  unavailable.value = false;
  offset.value = 0;
  follow.value = true;
  try {
    if (props.row.legacy) { panel.value='info'; return; }
    // A sibling LRC may exist even when there is no embedded-lyrics flag.
    const result = await window.fuBridge?.localAudio?.detail(props.row.id, 'lyrics');
    if (!current) return;
    if (result?.error) { unavailable.value = true; return; }
    const parsed = parseAudioLyrics(result?.data, props.row);
    timed.value = parsed.timed;
    lines.value = parsed.lines;
    if(!hasLyrics.value && !editing.value) panel.value='info';
  } catch {
    if (current) unavailable.value = true;
  } finally {
    if (current) loading.value = false;
  }
}, {immediate:true});

watch([active, follow, panel, lines, editing], async () => {
  if (!follow.value || panel.value !== 'lyrics' || editing.value || !timed.value) return;
  const index = active.value;
  if (index < 0) {
    if (props.at < (lines.value[0]?.sec ?? 0)) {
      offset.value = 0;
      if (lyricsBox.value) lyricsBox.value.scrollTop = 0;
    }
    return;
  }
  if (index < offset.value || index >= offset.value + pageSize) offset.value = Math.floor(index / pageSize) * pageSize;
  await nextTick();
  const box = lyricsBox.value, target = box?.querySelector('[aria-current="true"]');
  if (target && follow.value) box.scrollTop = target.offsetTop - (box.clientHeight-target.offsetHeight)/2;
}, {flush:'post'});

async function browse(dir) {
  follow.value = false;
  offset.value = Math.max(0, offset.value + pageSize * dir);
  await nextTick();
  if (lyricsBox.value) lyricsBox.value.scrollTop = 0;
}
function seek(sec) {
  if (Number.isFinite(sec)) {
    follow.value = true;
    emit('seek',sec);
  }
}
function edit() {
  draft.value = Object.fromEntries(Object.keys(labels.value).map(key => [key,props.row[key] || '']));
  editing.value = true;
}
function dismiss() {
  if (editing.value) editing.value = false;
  else emit('close');
}
async function openReview(undo=false) {
  const row=props.row;
  if(busy.value||!row.tagRevision||!props.editable)return;
  checked.value=[];
  tagResult.value='';
  review.value={row,undo};
  await nextTick();
  if(review.value?.row.id===props.row.id)tagDialog.value?.showModal();
}
async function writeTags(){
  const {row,undo}=review.value;
  if(!props.editable||busy.value||(!undo&&!checked.value.length))return;
  const targets=undo?['undo']:[...checked.value];
  busy.value=true;
  try{
    if(row.id!==props.row.id||row.tagRevision!==props.row.tagRevision)throw Error('AUDIO_CHANGED');
    const result=await window.fuBridge?.localAudio?.writeTags(row.id,row.tagRevision,targets);
    if(!result||result.id!==row.id||result.error)throw Error(result?.error||'AUDIO_SAVE');
    emit('updated',result);
    if(row.id===props.row.id)tagResult.value=undo?t('已撤销写回，曲库编辑保留'):t('文件已更新，音频帧校验通过');
  }catch(e){
    if(row.id!==props.row.id)return;
    if(e.message==='AUDIO_RECOVERY')tagResult.value=t('恢复失败，请保留同目录的 .orig 备份');
    else if(e.message==='AUDIO_BUSY')tagResult.value=t('请先切换曲目或等待播放任务结束');
    else if(e.message==='AUDIO_TAGS')tagResult.value=t('文件含特殊标签或有多个来源，仅保存到曲库');
    else if(e.message==='AUDIO_DUPLICATE')tagResult.value=t('写入后与其他曲目重复，已取消');
    else if(e.message==='AUDIO_CHANGED')tagResult.value=t('文件或曲库已变化，已取消写回');
    else if(e.message==='AUDIO_SPACE'||e.message==='ENOSPC')tagResult.value=t('可用磁盘空间不足');
    else tagResult.value=t('写回失败，请检查文件状态和权限');
  }finally{
    busy.value=false;
    tagDialog.value?.close();
  }
}
async function save(mode) {
  if (!props.editable || busy.value) return;
  const id = props.row.id;
  tagResult.value='';
  busy.value = true;
  try {
    const api = window.fuBridge?.localAudio;
    const row = mode === 'labels' ? await api?.labels(id, patch.value) : await api?.cover(id, mode === 'reset');
    if (row?.cancelled) return;
    if (!row || row.error || row.id !== id) throw Error(row?.error || 'AUDIO_SAVE');
    if (id === props.row.id) editing.value = false;
    emit('updated',row);
  } catch (error) {
    emit('error',error?.message || 'AUDIO_SAVE');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="audio-inspector" data-audio-inspector :aria-label="t('曲目信息')" @keydown.esc.stop.prevent="dismiss">
    <header class="ai-head">
      <div class="ai-art" aria-hidden="true">
        <Icon name="music" :size="28" />
        <img v-audio-cover="row" alt="" decoding="async">
      </div>
      <div class="ai-name">
        <strong :title="title">{{ title }}</strong>
        <span v-if="row.artist" :title="row.artist">{{ row.artist }}</span>
        <small>
          <Icon v-if="playing" name="volume" :size="13" />
          <span v-if="duration > 0">{{ fmtTime(duration) }}</span>
          <b v-if="row.codec">{{ row.codec.startsWith('pcm_') ? 'PCM' : row.codec.toUpperCase() }}</b>
        </small>
      </div>
      <button class="btn sm ghost ai-close" type="button" :title="t('关闭')" :aria-label="t('关闭')" @click="dismiss">
        <Icon name="close" :size="16" />
      </button>
    </header>
    <form v-if="editing && editable" class="ai-form" @submit.prevent="save('labels')">
      <div class="ai-fields">
        <label v-for="(label,key) in labels" :key="key" :class="{wide:!['year','trackNumber'].includes(key)}">
          <span>{{ label }}</span>
          <input v-model="draft[key]" :name="key" :type="key==='trackNumber'?'number':'text'"
            :min="key==='trackNumber'?1:undefined" :max="key==='trackNumber'?99999:undefined"
            :maxlength="key==='year'?4:300" :required="key==='title'" autocomplete="off">
        </label>
      </div>
      <footer class="ai-actions">
        <button type="button" class="btn sm" :disabled="busy" @click="editing=false">{{ t('取消') }}</button>
        <button type="submit" class="btn sm primary" :disabled="busy || !Object.keys(patch).length || !draft.title.trim()">
          <Icon name="save" :size="14" />{{ t('保存到曲库') }}
        </button>
      </footer>
    </form>
    <template v-else>
      <nav class="ai-nav">
        <button type="button" :aria-pressed="panel==='info'" @click="panel='info'"><Icon name="info" :size="14" />{{ t('信息') }}</button>
        <button type="button" :aria-pressed="panel==='lyrics'" @click="panel='lyrics'"><Icon name="lyrics" :size="14" />{{ t('歌词') }}</button>
        <button v-if="editable" type="button" class="ai-edit" :disabled="busy" @click="edit"><Icon name="pencil" :size="14" />{{ t('编辑') }}</button>
      </nav>
      <div v-if="panel==='info'" class="ai-info">
        <dl class="ai-labels">
          <template v-for="(label,key) in labels" :key="key">
            <template v-if="row[key] && key!=='title' && key!=='artist'"><dt>{{ label }}</dt><dd>{{ row[key] }}</dd></template>
          </template>
        </dl>
        <div v-if="editable" class="ai-cover-actions">
          <button type="button" class="btn sm" :disabled="busy" @click="save('cover')">
            <Icon name="wallpaper" :size="14" />{{ t('更换封面') }}
          </button>
          <button v-if="row.coverVersion" type="button" class="btn sm ghost" :disabled="busy" @click="save('reset')">
            {{ t('恢复原封面') }}
          </button>
        </div>
        <div v-if="editable && row.tagRevision" class="ai-cover-actions">
          <button v-if="row.tagChanges?.length" type="button" class="btn sm" :disabled="busy" @click="openReview()">
            <Icon name="save" :size="14"/>{{t('写入 FLAC 原件')}}
          </button>
          <button v-if="row.tagUndo" type="button" class="btn sm ghost" :disabled="busy" @click="openReview(true)">
            <Icon name="undo" :size="14"/>{{t('撤销写回')}}
          </button>
        </div>
        <small v-if="tagResult" role="status" class="ai-tag-status">{{tagResult}}</small>
        <dl v-if="stream.length" class="ai-stream">
          <div v-for="[label,value] in stream" :key="label"><dt>{{ label }}</dt><dd>{{ value }}</dd></div>
        </dl>
        <div class="ai-location" v-if="row.path">
          <Icon name="folder" :size="14" />
          <span :title="row.path">{{ row.path }}</span>
        </div>
      </div>
      <div v-else-if="loading || !hasLyrics" class="ai-empty">
        <Icon name="lyrics" :size="24" />
        <span>{{ loading ? t('加载中') : unavailable ? t('无法读取歌词') : t('暂无歌词') }}</span>
        <button v-if="unavailable" class="btn sm" type="button" @click="retry++">{{ t('重试') }}</button>
      </div>
      <template v-else>
        <div ref="lyricsBox" class="ai-lines" @wheel="follow=false" @touchstart="follow=false"
          @keydown.up="follow=false" @keydown.down="follow=false" @keydown.page-up="follow=false" @keydown.page-down="follow=false">
          <template v-for="(line,i) in page" :key="offset+i">
            <button v-if="timed && line.text" type="button" class="ai-line" :aria-current="offset+i===active?'true':undefined" @click="seek(line.sec)">
              <span>{{ fmtTime(line.sec) }}</span>
              <b>{{ line.text }}</b>
            </button>
            <p v-else-if="line.text">{{ line.text }}</p>
            <span v-else class="ai-rest" aria-hidden="true">···</span>
          </template>
        </div>
        <footer v-if="lines.length>pageSize || (timed && !follow && active>=0)" class="ai-actions">
          <button v-if="offset>0" type="button" class="btn sm" @click="browse(-1)">{{ t('上一页') }}</button>
          <button v-if="timed && !follow && active>=0" type="button" class="btn sm" @click="follow=true">
            <Icon name="target" :size="14" />{{ t('跟随播放') }}
          </button>
          <button v-if="offset+pageSize<lines.length" type="button" class="btn sm" @click="browse(1)">{{ t('下一页') }}</button>
        </footer>
      </template>
    </template>
  </section>
  <Teleport to="body">
    <dialog ref="tagDialog" class="ai-tag-review" aria-labelledby="review-title" @cancel="busy&&$event.preventDefault()" @keydown.stop @close="review=null">
      <form v-if="review" @submit.prevent="writeTags">
        <strong id="review-title">{{review.undo?t('撤销写回'):t('写入 FLAC 原件')}}</strong>
        <small>{{review.row.path}}</small>
        <p>{{review.undo?t('恢复上次写入前的文件，保留曲库编辑。'):t('仅写入勾选的项目，可撤销最近一次写回。')}}</p>
        <template v-if="!review.undo">
          <label v-for="key of review.row.tagChanges" :key="key">
            <input type="checkbox" v-model="checked" :value="key" :disabled="busy">
            <b>{{key==='cover'?t('封面'):labels[key]}}</b>
            <img v-if="key==='cover'" v-audio-cover="review.row" alt="">
            <span v-else>{{review.row[key]}}</span>
          </label>
        </template>
        <footer>
          <button type="button" class="btn" autofocus :disabled="busy" @click="tagDialog.close()">{{t('取消')}}</button>
          <button type="submit" class="btn primary" :disabled="busy||(!review.undo&&!checked.length)">
            {{busy?t('校验中'):review.undo?t('确认撤销'):t('确认写入')}}
          </button>
        </footer>
      </form>
    </dialog>
  </Teleport>
</template>

<style scoped>
.audio-inspector {
  display:flex;
  flex-direction:column;
  gap:var(--sp-3);
  min-width:0;
  min-height:0;
  max-height:100%;
  padding:var(--sp-3);
  overflow:auto;
  container:audio-details / inline-size;
  font-size:var(--fs-md);
  color:var(--ink);
  background:var(--surface);
  border:1px solid var(--hairline);
  border-radius:var(--r-md);
}
.ai-head {display:grid;grid-template-columns:76px minmax(0,1fr) auto;gap:var(--sp-3);align-items:center}
.ai-art {
  position:relative;display:grid;place-items:center;aspect-ratio:1;overflow:hidden;
  color:var(--accent);border-radius:var(--r-sm);
  background:linear-gradient(145deg,var(--accent-dim),var(--surface-soft));
}
.ai-art img {position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.ai-name {min-width:0;display:grid;gap:var(--sp-1)}
.ai-name strong,.ai-name>span,.ai-location span {white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ai-name strong {font-size:var(--fs-lg);line-height:var(--lh-tight)}
.ai-name>span {color:var(--steel)}
.ai-name small {display:flex;align-items:center;gap:var(--sp-2);font-size:var(--fs-xs);color:var(--steel);font-variant-numeric:tabular-nums}
.ai-name small svg {color:var(--accent)}
.ai-name b {font-weight:var(--fw-medium);letter-spacing:.02em}
.btn.ai-close {padding:var(--sp-1);align-self:start}
.ai-nav,.ai-cover-actions,.ai-actions {display:flex;gap:var(--sp-1);align-items:center;flex-wrap:wrap}
.ai-nav {border-bottom:1px solid var(--hairline);padding-bottom:var(--sp-2)}
.ai-nav button {
  display:inline-flex;align-items:center;gap:var(--sp-1);
  padding:var(--sp-2);border:0;border-radius:var(--r-sm);
  color:var(--steel);background:transparent;font-weight:var(--fw-medium);
  font-size:var(--fs-sm);cursor:pointer;
}
.ai-nav .ai-edit {margin-left:auto}
.ai-nav button:hover,.ai-line:hover {background:var(--surface-soft);color:var(--ink)}
.ai-nav button[aria-pressed=true],.ai-lines .ai-line[aria-current] {background:var(--accent-dim);color:var(--accent)}
.ai-info,.ai-fields,.ai-lines {min-height:120px;overflow:auto;overscroll-behavior:contain}
.ai-info dl,.ai-info dd {margin:0}
.ai-info dt,.ai-fields label,.ai-location {color:var(--steel);font-size:var(--fs-sm)}
.ai-info dd,.ai-fields label {overflow-wrap:anywhere}
.ai-labels {display:grid;grid-template-columns:auto minmax(0,1fr);gap:var(--sp-2) var(--sp-3);align-items:baseline}
.ai-labels:empty {display:none}
.ai-info>*+* {margin-top:var(--sp-3)}
.ai-info .ai-stream {
  display:grid;gap:var(--sp-3);grid-template-columns:repeat(auto-fit,minmax(min(94px,100%),1fr));
  background:var(--surface-soft);margin-top:var(--sp-3);border-radius:var(--r-sm);padding:var(--sp-3);
}
.ai-stream dd {font-variant-numeric:tabular-nums;font-weight:var(--fw-medium)}
.ai-info .ai-labels:empty+*,.ai-info .ai-stream:first-child {margin-top:0}
.ai-location {display:flex;align-items:center;gap:var(--sp-2);user-select:text}
.ai-location svg {flex:none}
.ai-form,.ai-fields label {display:flex;flex-direction:column;gap:var(--sp-2);min-width:0}
.ai-form {min-height:160px}
.ai-fields {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--sp-3);padding:var(--sp-1)}
.ai-fields .wide {grid-column:1/-1}
.ai-fields input {
  height:32px;min-width:0;padding:0 var(--sp-2);
  color:var(--ink);background:var(--canvas);font-size:var(--fs-md);
  border:1px solid var(--hairline);border-radius:var(--r-sm);
}
.ai-actions {justify-content:flex-end}
.ai-lines {position:relative;max-height:60vh;overscroll-behavior:contain}
.ai-line {
  display:grid;grid-template-columns:auto minmax(0,1fr);width:100%;
  align-items:baseline;gap:var(--sp-3);padding:var(--sp-2);
  color:var(--steel);background:transparent;cursor:pointer;text-align:left;
  border:0;border-radius:var(--r-sm);font-size:var(--fs-md);line-height:var(--lh-base);
  transition:color var(--motion-fast),background var(--motion-fast);
}
.ai-line span {font:var(--fs-xs) var(--font-num)}
.ai-line b,.ai-lines p {font-weight:var(--fw-medium);white-space:pre-line;overflow-wrap:anywhere}
.ai-lines p {user-select:text}
.ai-line[aria-current] b {font-weight:var(--fw-strong)}
.ai-empty,.ai-rest {display:grid;place-items:center;color:var(--steel);padding:var(--sp-2)}
.ai-empty {gap:var(--sp-3);min-height:120px;align-content:center}
.ai-rest {letter-spacing:.2em}
.audio-inspector :focus-visible {outline:2px solid var(--accent);outline-offset:-2px}
@container audio-details (max-width:272px) {
  .ai-head {grid-template-columns:52px minmax(0,1fr) auto;gap:var(--sp-2)}
  .ai-name small,.ai-line {gap:var(--sp-1)}
  .ai-nav button {padding-inline:var(--sp-1)}
}
@container audio-details (max-width:190px) {
  .ai-head {grid-template-columns:minmax(0,1fr) auto}
  .ai-art,.ai-nav svg {display:none}
  .ai-nav .ai-edit {margin-left:0}
  .ai-fields,.ai-labels {grid-template-columns:minmax(0,1fr)}
}
.ai-tag-status{display:block;margin:var(--sp-2) 0;color:var(--ink);overflow-wrap:anywhere}
.ai-tag-review{width:min(440px,92vw);max-height:90vh;overflow:auto;margin:auto;background:var(--canvas);color:var(--ink);border:1px solid var(--hairline);border-radius:var(--r-lg);padding:var(--sp-5);font-size:var(--fs-sm)}
.ai-tag-review::backdrop{background:rgb(0 0 0/.46)}
.ai-tag-review form{display:grid;gap:var(--sp-2)}
.ai-tag-review small,.ai-tag-review span{overflow-wrap:anywhere;color:var(--steel)}
.ai-tag-review label,.ai-tag-review footer{display:flex;gap:var(--sp-2);align-items:center;min-width:0}
.ai-tag-review label{cursor:pointer;min-height:32px}
.ai-tag-review b{font-weight:500;flex-shrink:0}
.ai-tag-review p{margin:0}
.ai-tag-review img{width:42px;height:42px;object-fit:contain}
.ai-tag-review footer{justify-content:flex-end;border-top:1px solid var(--hairline);padding-top:var(--sp-3)}
</style>
