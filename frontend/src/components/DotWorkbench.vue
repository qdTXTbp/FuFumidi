<script setup>
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { useAppStore } from '../stores/app';
import { t } from '../core/i18n.js';
import { noteName } from '../core/util.js';
import { dotIntent } from '../core/dot-intent.js';
import { editorForDot } from '../core/dot-editor.js';
import {
  actionLimits, commitPlan, defaultScope, describeNotes, planNotes, quantizeGrids, undoDot,
} from '../core/dot-notes.js';

const emit = defineEmits(['go', 'activate', 'changed']);
const app = useAppStore();
const song = computed(() => app.isAudio ? null : app.currentSong?.song);
const editor = computed(() => editorForDot(song.value));
const chosen = ref('');
const scope = computed(() => chosen.value || defaultScope(editor.value));
const tracks = computed(() => song.value?.tracks || []);
const report = computed(() => {
  // Most parsed MIDI note arrays are raw. The canvas version tracks committed edits.
  void song.value?.studioRev;
  return describeNotes(song.value, editor.value, scope.value);
});
const tempo = computed(() => {
  const map = song.value?.tempoMap;
  return map?.[0]?.us > 0 ? Math.round(60000000 / map[0].us * 10) / 10 : null;
});
const meter = computed(() => song.value?.sigMap?.[0]);
const presets = {
  transpose: {action:'transpose', amount:1},
  velocity: {action:'velocity', amount:8},
  'velocity-set': {action:'velocity-set', amount:90},
  duration: {action:'duration', amount:90},
  quantize: {action:'quantize', grid:16, strength:70},
};
const actions = computed(() => ({
  transpose:t('移调'), velocity:t('力度增减'), 'velocity-set':t('固定力度'),
  duration:t('时值比例'), quantize:t('量化'),
}));
const rule = ref({...presets.transpose});
const bounds = computed(() => actionLimits[rule.value.action]);
const suggestion = computed(() => {
  const info = report.value;
  switch (info.advice) {
    case 'timing': return {
      text:t('{n} 个音符略偏离 1/16 网格。可用 70% 强度保留部分律动。').replace('{n}',info.earlyLate),
      rule:presets.quantize,
    };
    case 'loud': return {
      text:t('{n} 个音符力度超过 112。可降低 8，留出重音空间。').replace('{n}',info.highVel),
      rule:{action:'velocity',amount:-8},
    };
    case 'quiet': return {
      text:t('{n} 个音符力度低于 32。可提高 8，让弱音更清晰。').replace('{n}',info.lowVel),
      rule:presets.velocity,
    };
    case 'low': return {
      text:t('最高音低于 C3。可升一个八度，让旋律更突出。'), rule:{action:'transpose',amount:12},
    };
    case 'high': return {
      text:t('最低音高于 C6。可降一个八度，缓和高音。'), rule:{action:'transpose',amount:-12},
    };
    default: return info.pitched ? {
      text:t('力度范围 {min}–{max}。可保留原有强弱，先预览移调。').replace('{min}',info.minVel).replace('{max}',info.maxVel),
      rule:presets.transpose,
    } : {text:t('此范围只有打击乐，可调整节奏和力度。'), rule:presets.velocity};
  }
});

const collapsed = ref(false);
const requestText = ref('');
const message = ref('');
const plan = shallowRef(null);
const receipt = shallowRef(null);
const previewButtons = ref(null);
watch(plan, draft => {
  if (draft) nextTick(() => previewButtons.value?.scrollIntoView({block:'nearest'}));
}, {flush:'post'});
const messageText = computed(() => {
  switch (message.value || report.value.error) {
    case 'no_selection': return t('请先在钢琴卷帘中选中音符。');
    case 'no_track': return t('请指定有效轨道。');
    case 'no_change': return t('音符已符合设置，无需修改。');
    case 'not_applicable': return rule.value.action === 'transpose'
      ? t('此范围没有可移调的音符，鼓音和越界音已跳过。') : t('此范围没有可编辑的音符。');
    case 'stale': return t('工程或选区已变化，请重新预览。');
    case 'invalid_rule': return t('参数超出范围，请调整后预览。');
    case 'editor_required': return t('打开编辑器并复核');
    case 'editor_busy': return t('请先停止播放、录音或其他编辑。');
    case 'no_undo': return t('暂无可撤销的助手编辑。');
    case 'undone': return t('已撤销本次修改。');
    case 'failed': return t('无法修改音符，请在编辑器中检查。');
    case 'clarify': return t('请只指定一种操作和一个范围。');
    default: return report.value.count ? '' : t('此范围没有可编辑的音符。');
  }
});

function discard() {
  plan.value = null;
  message.value = '';
  requestText.value = '';
}
function reset() {
  discard();
  receipt.value = null;
  chosen.value = '';
  collapsed.value = false;
  rule.value = {...presets.transpose};
}
function collapse() {
  discard();
  collapsed.value = true;
}
watch(song, reset);
watch(() => editor.value?.canvas, canvas => {
  // Entering Edit may create a different selection. Regenerate for the exact
  // reviewed scope only. Navigation must never apply or broaden an edit.
  if (canvas && plan.value && !plan.value.canvas) preview();
});
function changeScope(value) {
  discard();
  chosen.value = value;
}
function changeAction(value) {
  discard();
  rule.value = {...presets[value]};
}
function preview(nextRule = rule.value) {
  rule.value = {...nextRule};
  chosen.value = scope.value;
  const draft = planNotes(song.value, editor.value, scope.value, rule.value);
  message.value = draft.error || '';
  plan.value = draft.error ? null : draft;
}
function request(text) {
  const intent = dotIntent(text);
  if (!intent) return false;
  collapsed.value = false;
  discard();
  requestText.value = text;
  if (intent.scope) chosen.value = intent.scope;
  if (intent.kind === 'clarify') message.value = 'clarify';
  if (intent.kind === 'undo' && !receipt.value) message.value = 'no_undo';
  if (intent.kind === 'edit' && song.value) preview(intent.rule);
  return true;
}
function confirm() {
  const draft = plan.value;
  if (!draft) return;
  try {
    const result = commitPlan(draft,song.value,editorForDot(song.value),'Dot · '+actions.value[draft.rule.action]);
    discard();
    if (result.error) {message.value=result.error;return;}
    receipt.value = {...result,count:draft.changes.length};
    emit('changed');
  } catch {
    discard();
    message.value = 'failed';
  }
}
function undo() {
  discard();
  try {
    message.value = undoDot(receipt.value,song.value,editorForDot(song.value)) ? 'undone' : 'no_undo';
    if (message.value === 'undone') emit('changed');
  } catch {
    message.value = 'failed';
  }
  receipt.value = null;
}
function displayValue(note) {
  switch (plan.value?.rule.action) {
    case 'duration': return (note.end - note.start)+' ticks';
    case 'quantize': return note.start+' ticks';
    case 'transpose': return noteName(note.midi);
    default: return note.vel;
  }
}
defineExpose({request,reset,collapse});
</script>

<template>
  <button v-if="collapsed && song" type="button" class="btn sm ghost back" @click="collapsed=false">{{t('回到曲目分析')}}</button>
  <section v-else-if="!collapsed" class="workbench" :aria-label="t('本地助手')">
    <p v-if="requestText" class="request">{{requestText}}</p>
    <template v-if="!song">
      <strong v-if="app.isAudio" class="name" :title="app.currentSong?.name">{{app.currentSong?.name}}</strong>
      <p>{{app.isAudio?t('音频需要先转录为 MIDI 才能编辑音符。'):t('导入 MIDI 或打开工作台，就能查看音域、节奏和力度。')}}</p>
      <div class="row">
        <button v-if="app.isAudio" type="button" class="btn sm primary" @click="emit('go','transcribe')">{{t('转录')}}</button>
        <button type="button" class="btn sm" :class="{primary:!app.isAudio}" @click="emit('go','import')">{{t('导入 MIDI')}}</button>
        <button v-if="!app.isAudio" type="button" class="btn sm" @click="emit('go','edit')">{{t('工作台')}}</button>
      </div>
    </template>
    <template v-else>
      <div class="summary">
        <div>
          <strong class="name" :title="app.currentSong.name">{{app.currentSong.name}}</strong>
          <small>
            <span v-if="tempo" :title="t('起始速度')">{{tempo}} BPM · </span>
            <span v-if="meter" :title="t('拍号')">{{meter.num}}/{{meter.den}} · </span>
            {{tracks.length}} {{t('轨')}}
          </small>
        </div>
        <select :aria-label="t('编辑范围')" :value="scope" @change="changeScope($event.target.value)">
          <option v-if="editor || scope==='selection'" value="selection" :disabled="!editor?.notes.length">{{t('选区')}} ({{editor?.notes.length||0}})</option>
          <option v-if="editor || scope==='track'" value="track" :disabled="!editor">{{t('当前轨道')}} {{editor?editor.trackIndex+1:''}}</option>
          <option value="song">{{t('全曲')}}</option>
          <option v-for="(track,index) in tracks" :key="index" :value="'track:'+index">{{index+1}} · {{track.name || t('轨道')}}</option>
          <option v-if="report.error==='no_track' && scope.startsWith('track:')" disabled :value="scope">—</option>
        </select>
      </div>

      <template v-if="report.count">
        <dl>
          <div><dt>{{t('音符数')}}</dt><dd>{{report.count}}</dd></div>
          <div><dt>{{t('音域')}}</dt><dd>{{report.pitched ? noteName(report.minPitch)+'–'+noteName(report.maxPitch) : '—'}}</dd></div>
          <div><dt>{{t('平均力度')}}</dt><dd>{{report.meanVel}}</dd></div>
        </dl>
        <div v-if="!plan" class="hint">
          <p>{{suggestion.text}}</p>
          <button type="button" @click="preview(suggestion.rule)">{{t('预览建议')}}</button>
        </div>

        <form class="rule" @submit.prevent="preview()">
          <select :value="rule.action" :aria-label="t('编辑方式')" @change="changeAction($event.target.value)">
            <option v-for="(label,key) in actions" :key="key" :value="key">{{label}}</option>
          </select>
          <template v-if="rule.action==='quantize'">
            <select v-model.number="rule.grid" :aria-label="t('网格')" @change="discard">
              <option v-for="grid in quantizeGrids" :key="grid" :value="grid">1/{{grid}}</option>
            </select>
            <label><input v-model.number="rule.strength" :aria-label="t('强度')" type="number" min="1" max="100" required @input="discard">%</label>
          </template>
          <label v-else>
            <input v-model.number="rule.amount" :aria-label="actions[rule.action]" type="number" :min="bounds[0]" :max="bounds[1]" required @input="discard">
            <span v-if="rule.action==='duration'">%</span>
            <span v-if="rule.action==='transpose'">{{t('半音')}}</span>
          </label>
          <button type="submit" class="btn sm">{{t('预览修改')}}</button>
        </form>
      </template>

      <div role="status" aria-live="polite" aria-atomic="true">
        <p v-if="messageText" class="notice">{{messageText}}</p>
        <section v-if="plan" class="preview" :aria-label="t('更改前后对照')">
          <strong>{{t('预览将修改 {n} 个音符，涉及 {k} 条轨道。').replace('{n}',plan.changes.length).replace('{k}',plan.tracks.length)}}</strong>
          <div v-for="(change,index) in plan.changes.slice(0,3)" :key="index" class="diff">
            <span>{{t('轨道')}} {{change.index + 1}} · {{plan.rule.action==='transpose' ? change.before.start+' ticks' : noteName(change.before.midi)}}</span>
            <span>{{displayValue(change.before)}}</span>→<b>{{displayValue(change.after)}}</b>
          </div>
          <small v-if="plan.skipped">{{(plan.rule.action==='transpose' ? t('已跳过 {n} 个静音、无效、鼓音或越界音符。') : t('已跳过 {n} 个静音或无效音符。')).replace('{n}',plan.skipped)}}</small>
          <small v-if="plan.clipped">{{t('{n} 个音符的力度将限制在 1–127。').replace('{n}',plan.clipped)}}</small>
          <small v-if="editor?.busy">{{t('请先停止播放、录音或其他编辑。')}}</small>
          <div ref="previewButtons" class="row">
            <button v-if="!editor" type="button" class="btn primary sm" @click="emit('activate')">{{t('打开编辑器并复核')}}</button>
            <button v-else type="button" class="btn primary sm" :disabled="editor.busy" @click="confirm">{{t('确认修改')}}</button>
            <button type="button" class="btn sm ghost" @click="discard">{{t('取消')}}</button>
          </div>
        </section>
        <div v-else-if="receipt" class="row">
          <span>{{t('已修改 {n} 个音符。').replace('{n}',receipt.count)}}</span>
          <button type="button" class="btn sm" :disabled="editor?.busy" @click="undo">{{t('撤销这次编辑')}}</button>
        </div>
        <button v-else-if="!editor && !report.count" type="button" class="btn sm" @click="emit('go','edit')">{{t('打开编辑器')}}</button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.workbench,.back {margin-bottom:var(--sp-3)}
.workbench {
  display:grid;gap:var(--sp-2);min-width:0;grid-template-columns:minmax(0,1fr);padding:var(--sp-3);
  background:var(--canvas);border:1px solid var(--hairline);border-radius:var(--r-md);
  font-variant-numeric:tabular-nums;
}
.workbench p,.workbench dl,.workbench dd {margin:0}
.workbench p,dt,small,.rule label {color:var(--text2);font-size:var(--fs-xs)}
.summary {display:grid;grid-template-columns:minmax(0,1fr) minmax(0,45%);gap:var(--sp-2);align-items:center}
.name {display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.workbench .request {max-height:4.6em;overflow:auto;color:var(--text);white-space:pre-wrap}
dl {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--sp-2)}
dd {font-size:var(--fs-md);font-weight:650}
.hint,.rule,.row,.rule label {display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap}
.hint p {flex:1 1 180px}
.hint button {padding:var(--sp-1) 0;background:transparent;color:var(--accent-sapphire);font-weight:600}
.rule {padding-top:var(--sp-2);border-top:1px solid var(--hairline)}
.rule label {gap:var(--sp-1)}
.rule select:first-child {flex:1 1 6em}
.workbench input,.workbench select {
  min-width:0;max-width:100%;min-height:30px;box-sizing:border-box;
  border-radius:var(--r-sm);border:1px solid var(--hairline);background:var(--surface);
  color:var(--text);font-size:var(--fs-sm);padding:var(--sp-1) var(--sp-2);text-overflow:ellipsis;
}
.workbench input {width:5.1em}
.workbench :focus-visible {outline:2px solid var(--accent-sapphire);outline-offset:2px}
.workbench button {max-width:100%;white-space:normal;line-height:1.5}
.workbench .notice {color:var(--text);margin-bottom:var(--sp-1)}
.preview {
  display:grid;gap:var(--sp-1);border-inline-start:3px solid var(--accent-sapphire);
  border-radius:var(--r-sm);padding:var(--sp-2) var(--sp-3);background:var(--surface);
}
.diff {display:grid;grid-template-columns:1fr 1fr auto 1fr;gap:var(--sp-1);font-size:var(--fs-xs);color:var(--text2)}
.diff span+span {text-align:right}
.diff b {color:var(--text)}
.preview .row {margin-top:var(--sp-1);scroll-margin-block-end:var(--sp-3)}
.workbench [role=status]:empty {display:none}
@media(max-width:420px) {
  .workbench {padding:var(--sp-2)}
  .summary {grid-template-columns:minmax(0,1fr)}
  .rule button {flex:1 0 100%}
}
</style>
