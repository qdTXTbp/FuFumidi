<script setup>
import { computed, onActivated, onBeforeUnmount, onDeactivated, ref, shallowRef, watch } from 'vue';
import { useSingerStore } from '../../stores/singer';
import { useAppStore } from '../../stores/app';
import { midiSamplePlan, sampleMidiOptions } from '../../core/sample_midi.js';
import { ensureAudio, getCtx } from '../../audio.js';
import { protectWrite } from '../../core/updateGuard';
import { readTrackAudio } from '../../core/sing_transport.js';
import {
  MAX_SLICES, MAX_STEPS, STEP_SIZES, normalizeSamplePattern, samplePeaks,
  samplePlan, slicePoints, splitSample,
} from '../../core/sample_pattern.js';
import { playSamplePad, renderSamplePattern, sampleWav } from '../../core/sample_render.js';
import { sampleText as tr } from './sample_words.js';
import SampleVideo from './SampleVideo.vue';

const singer = useSingerStore();
const keys = 'ASDFGHJKZXCVBNM,';
const sources = computed(() => singer.tracks.filter(t => t.kind === 'audio' && t.audio?.path));
const selected = ref(singer.activeTrackId);
const source = computed(() => sources.value.find(t => t.id === selected.value) || sources.value[0]);
const audio = computed(() => source.value?.audio);
const rate = computed(() => singer.sampleRate || 48000);
const decoded = shallowRef(null);
const enabled = ref(true);
const loading = ref(false);
const busy = ref(false);
const playing = ref(false);
const movie = ref(null);
const notice = ref('');
const overview = computed(() => decoded.value ? samplePeaks(decoded.value) : '');
const duration = computed(() => (decoded.value?.duration || 0) * 1000);
const pattern = computed(() => {
  const a = audio.value;
  const fromMs = a?.skip || 0;
  return normalizeSamplePattern(a?.samplePattern || {
    fromMs, toMs:Math.min(duration.value - (a?.trim || 0), fromMs + 2000),
  }, duration.value);
});
const app = useAppStore();
const song = computed(() => app.currentSong?.song || null);
const midiTracks = computed(() => {
  void song.value?.midiLaneRevision;
  return song.value?.tracks || [];
});
const midi = computed(() => pattern.value.midi || sampleMidiOptions({},pattern.value.cuts.length+1));
const midiIndex = computed(() => {
  if (!midi.value.enabled) return -1;
  const index = midi.value.uid ? midiTracks.value.findIndex(t => t.uid===midi.value.uid) : midi.value.index;
  return midiTracks.value[index] ? index : -2;
});
function editMidi(patch) {
  change({midi:{...midi.value,...patch}});
}
function setMidiTrack(index) {
  const tr = midiTracks.value[index];
  editMidi(tr ? {enabled:true,index,uid:tr.uid || ''} : {enabled:false});
}
const envelopes = [
  ['attack','起音',3000],['decay','衰减',3000],['sustain','延持',100],['release','释放',5000],
];
const plan = computed(() => {
  if (!midi.value.enabled) return samplePlan(pattern.value,duration.value,singer.bpm,singer.tempoMap);
  void song.value?.midiLaneRevision;
  void song.value?.studioRev;
  return midiSamplePlan(pattern.value,song.value);
});
const planHint = computed(() => ({
  missing:'请重新选择 MIDI 轨',
  size:'音符过多，请先拆分 MIDI 轨',
  silent:'没有可触发的音符，请检查音域和力度门限',
}[plan.value.reason] || '按 MIDI 音高和节奏触发，试听略过开头静音。'));
const edges = computed(() => [pattern.value.fromMs, ...pattern.value.cuts, pattern.value.toMs]);
const pads = computed(() => edges.value.slice(0, -1));
const pad = ref(0);
const step = ref(0);
const activeStep = ref(-1);
const count = ref(4);
const click = ref(false);
const drag = ref(null);
const selection = computed(() => drag.value
  ? [Math.min(...drag.value), Math.max(...drag.value)]
  : [pattern.value.fromMs, pattern.value.toMs]);
const x = ms => ms * 640 / duration.value;
const msLabel = ms => Math.round(ms * 100) / 100;

let seek = 0, session = 0, player = null, frame = 0, stamp;
function stop() {
  session++;
  cancelAnimationFrame(frame);
  if (player) {
    player.onended = null;
    try { player.stop(); } catch {}
    player.disconnect();
    player = null;
  }
  playing.value = false;
  activeStep.value = -1;
}

async function probe(path) {
  return (await window.fuBridge?.readAudioBlock?.(path, 0, undefined, true))?.stamp;
}
async function load() {
  const token = ++seek;
  const current = () => token === seek;
  stop();
  decoded.value = null;
  drag.value = null;
  pad.value = step.value = 0;
  notice.value = '';
  loading.value = false;
  const path = audio.value?.path;
  if (!enabled.value || !path) return;
  loading.value = true;
  try {
    const bridge = window.fuBridge;
    const version = await probe(path);
    if (!current()) return;
    if (bridge?.readAudioBlock && !version) throw new Error();
    const bytes = await readTrackAudio(bridge, path, current, version);
    if (!current()) return;
    if (!bytes?.byteLength) throw new Error();
    const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const data = raw.byteOffset === 0 && raw.byteLength === raw.buffer.byteLength
      ? raw.buffer : raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const result = await new OfflineAudioContext(1, 1, rate.value).decodeAudioData(data);
    if (current()) {
      stamp = version;
      decoded.value = result;
    }
  } catch {
    if (current()) notice.value = '无法读取素材，请检查音频轨的文件链接';
  } finally {
    if (current()) loading.value = false;
  }
}
watch([enabled, () => source.value?.id, () => audio.value?.path, rate], load, { immediate:true });
watch(plan, () => {
  stop();
  step.value = Math.min(step.value, pattern.value.steps.length - 1);
  pad.value = Math.min(pad.value, pads.value.length - 1);
});
onBeforeUnmount(() => { seek++; stop(); });
onDeactivated(() => { enabled.value = false; stop(); });
onActivated(() => { enabled.value = true; });

function change(patch) {
  if (!decoded.value || busy.value) return;
  notice.value = '';
  const next = normalizeSamplePattern({ ...pattern.value, ...patch }, duration.value);
  if (audio.value.samplePattern && JSON.stringify(next) === JSON.stringify(pattern.value)) return;
  singer.patchAudio(source.value.id, { samplePattern:next, durationMs:duration.value });
}
function number(key, event, offset = 0) {
  const input = event.target;
  if (Number.isFinite(input.valueAsNumber)) change({ [key]:input.valueAsNumber - offset });
  input.value = msLabel(pattern.value[key] + offset);
}
function setCuts(cuts) {
  change({ cuts, video:pattern.value.video ? { offsetMs:pattern.value.video.offsetMs } : null, steps:Array.from({length:Math.max(4, cuts.length + 1)}, (_, i) =>
    ({ pad:i % (cuts.length + 1), pitch:0 })) });
  pad.value = step.value = 0;
}
function slice(auto) {
  const p = pattern.value;
  const cuts = slicePoints(decoded.value, p.fromMs, p.toMs, count.value, auto);
  if (auto && !cuts.length) { notice.value = '未发现明显的起音，请尝试等分'; return; }
  setCuts(cuts);
}
function coordinate(e) {
  const rect = e.currentTarget.getBoundingClientRect();
  return Math.round(Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) * duration.value);
}
function pick(e) {
  if (busy.value || !e.isPrimary || e.button !== 0) return;
  e.currentTarget.setPointerCapture(e.pointerId);
  drag.value = [coordinate(e), coordinate(e)];
}
function release(e) {
  if (!drag.value || !e.isPrimary || busy.value) return;
  const a = drag.value[0], b = coordinate(e);
  drag.value = null;
  if (Math.abs(b - a) > Math.max(1, duration.value * 3 / e.currentTarget.getBoundingClientRect().width)) {
    change({ fromMs:Math.min(a,b), toMs:Math.max(a,b), cuts:[], steps:null, video:pattern.value.video ? { offsetMs:pattern.value.video.offsetMs } : null });
    pad.value = step.value = 0;
  } else {
    const patch = splitSample(pattern.value, b);
    if (patch) change(patch);
    else notice.value = '请在选区内切分，最多 16 片';
  }
}
function editStep(index, value) {
  step.value = index;
  change({ steps:pattern.value.steps.map((s,i) => i === index ? { ...s, ...value } : s) });
}
function size(event) {
  const n = Math.trunc(event.target.valueAsNumber);
  if (n > 0 && n <= MAX_STEPS)
    change({ steps:Array.from({length:n}, (_, i) => pattern.value.steps[i] || { pad:-1, pitch:0 }) });
  event.target.value = pattern.value.steps.length;
}
function report(err) {
  notice.value = err?.message === 'sample-size'
    ? '采样过长，请缩短选区、起始拍或重复次数' : '无法完成采样，请检查音频文件或输出设备';
}
function listen(node) {
  player = node;
  playing.value = true;
  node.onended = stop;
}
async function hit(i) {
  if (busy.value || !decoded.value || i < 0 || i >= pads.value.length) return;
  stop();
  pad.value = i;
  const token = session;
  try {
    ensureAudio();
    const ctx = getCtx();
    await ctx.resume();
    if (session === token) {
      const start = ctx.currentTime;
      listen(playSamplePad(ctx, decoded.value, pattern.value, i));
      const pulse = () => {
        movie.value?.showPad(ctx.currentTime - start);
        frame = requestAnimationFrame(pulse);
      };
      pulse();
    }
  } catch (err) { if (session === token) report(err); }
}
function keydown(e) {
  if (e.isComposing || e.altKey || e.target.closest('input,select,textarea,[contenteditable=true]')) return;
  const k = e.key.toUpperCase();
  if (e.ctrlKey || e.metaKey) {
    if (k !== 'Z' && k !== 'Y') return;
    e.preventDefault();
    if (!busy.value) {
      if (k === 'Y' || e.shiftKey) singer.redo();
      else singer.undo();
    }
    return;
  }
  if (k === 'ESCAPE') { stop(); return; }
  const i = keys.indexOf(k);
  if (i < 0 || i >= pads.value.length) return;
  e.preventDefault();
  if (!e.repeat) hit(i);
}

async function render(save) {
  if (!decoded.value || busy.value || !plan.value.events.length) return;
  stop();
  notice.value = '';
  busy.value = true;
  const token = session, current = () => token === session;
  const track = source.value;
  const { path, fileName } = track.audio;
  const sequence = plan.value;
  try {
    if (stamp && (await probe(path)) !== stamp) {
      if (current()) notice.value = '源文件已改变，请重新载入';
      return;
    }
    if (!current()) return;
    if (!save) { ensureAudio(); await getCtx().resume(); }
    if (!current()) return;
    const result = await renderSamplePattern(decoded.value, sequence, { preview:!save, click:click.value });
    if (!current()) return;
    if (save) {
      const name = (fileName || 'sample').replace(/\.[^.]+$/, '') + '-sample.wav';
      const saved = await protectWrite(() => window.fuBridge.saveBinary({
        name, data:sampleWav(result), sourcePath:path, saveCopy:true,
      }));
      if (saved?.canceled) return;
      if (!saved?.ok || !saved.path) {
        if (current()) notice.value = saved?.code === 'FILE_EXISTS' ? '请换一个新文件名' : '采样保存失败';
        return;
      }
      if (!current() || source.value !== track || audio.value?.path !== path) {
        notice.value = 'WAV 已保存，工程已改变，未添加音轨';
        return;
      }
      selected.value = track.id;
      singer.addAudioTrack(saved.path, saved.path.split(/[\\/]/).pop(), result.duration * 1000);
      notice.value = '已加入新音频轨，原素材保持不变';
    } else {
      const ctx = getCtx();
      const node = ctx.createBufferSource();
      node.buffer = result;
      node.connect(ctx.destination);
      const at = ctx.currentTime;
      node.start(at);
      listen(node);
      let i = 0;
      const pulse = () => {
        while (sequence.ticks[i + 1] <= ctx.currentTime - at + sequence.start) i++;
        activeStep.value = sequence.midi ? i : i % sequence.pattern.steps.length;
        movie.value?.sync(ctx.currentTime - at + sequence.start);
        frame = requestAnimationFrame(pulse);
      };
      pulse();
    }
  } catch (err) { if (current()) report(err); }
  finally { busy.value = false; }
}
</script>

<template>
  <section class="card sampler" tabindex="0" :aria-label="tr('音 MAD 采样')" @keydown.stop="keydown">
    <header class="line">
      <strong>{{ tr('音 MAD 采样') }}</strong>
      <select v-if="source" class="source" :aria-label="tr('音频轨')" :value="source.id"
              :disabled="busy" @change="selected=$event.target.value">
        <option v-for="item in sources" :key="item.id" :value="item.id">
          {{ item.name }} · {{ item.audio.fileName }}
        </option>
      </select>
      <button v-if="source" class="btn sm" :disabled="busy || loading" @click="load">{{ tr('重新载入') }}</button>
      <span class="hint" v-if="!source">{{ tr('请先在工程里添加带素材的音频轨或伴奏轨') }}</span>
      <span v-else-if="loading" class="hint">{{ tr('正在载入波形…') }}</span>
      <template v-if="decoded">
        <span class="hint">{{ singer.bpm }} BPM · {{ rate / 1000 }} kHz · {{ (plan.end - plan.start).toFixed(2) }} s</span>
        <div class="fill"></div>
        <button class="btn sm" :disabled="busy || !singer.canUndo" @click="singer.undo()">{{ tr('撤销') }}</button>
        <button class="btn sm" :disabled="busy || !singer.canRedo" @click="singer.redo()">{{ tr('重做') }}</button>
      </template>
    </header>
    <fieldset v-if="decoded" :disabled="busy">
      <div class="line">
        <label>{{ tr('起点') }} ms
          <input type="number" min="0" :max="duration-1" :value="msLabel(pattern.fromMs)" @change="number('fromMs',$event)" />
        </label>
        <label>{{ tr('终点') }} ms
          <input type="number" :min="pattern.fromMs+1" :max="duration" :value="msLabel(pattern.toMs)" @change="number('toMs',$event)" />
        </label>
        <span class="hint">{{ tr('拖选范围，单击选区切分。重新拖选或自动切分将重排步进。') }}</span>
      </div>
      <svg class="wave" viewBox="0 0 640 80" preserveAspectRatio="none" role="img"
           :aria-label="tr('素材波形')" @pointerdown="pick"
           @pointermove="drag && $event.isPrimary && (drag[1]=coordinate($event))"
           @pointerup="release" @pointercancel="drag=null">
        <path :d="overview" stroke="currentColor" fill="none" />
        <rect :x="x(selection[0])" :width="x(selection[1]-selection[0])" height="80" fill="currentColor" opacity=".14" />
        <g v-if="!drag">
          <rect :x="x(edges[pad])" :width="x(edges[pad+1]-edges[pad])" height="80" fill="currentColor" opacity=".28" />
          <line v-for="cut in edges" :key="cut" :x1="x(cut)" :x2="x(cut)" y1="0" y2="80" stroke="currentColor" />
        </g>
      </svg>
      <div class="line">
        <label>{{ tr('切片数') }}
          <select v-model="count"><option v-for="n in MAX_SLICES-1" :key="n" :value="n+1">{{ n+1 }}</option></select>
        </label>
        <button class="btn sm" @click="slice(false)">{{ tr('等分') }}</button>
        <button class="btn sm" @click="slice(true)">{{ tr('按起音切分') }}</button>
        <button class="btn sm" @click="setCuts([])">{{ tr('合并切片') }}</button>
        <span class="hint">{{ tr('打击垫') }} {{ pad+1 }} · {{ msLabel(edges[pad]) }} – {{ msLabel(edges[pad+1]) }} ms</span>
        <span v-if="!midi.enabled" class="hint">{{ tr('点按打击垫或按字母键试听，再点步进填入，再点留空。') }}</span>
      </div>
      <div class="pads">
        <button v-for="(start, i) in pads" :key="i" class="btn sm cell" :aria-pressed="pad===i"
                :title="msLabel(start)+' – '+msLabel(edges[i+1])+' ms'" @click="hit(i)">
          {{ i+1 }} <kbd>{{ keys[i] }}</kbd>
        </button>
      </div>
      <div class="line">
        <label>{{ tr('触发来源') }}
          <select :value="midiIndex" class="source" @change="setMidiTrack(+$event.target.value)">
            <option :value="-1">{{ tr('步进序列') }}</option>
            <option v-if="midiIndex===-2" :value="-2" disabled>{{ tr('请重新选择 MIDI 轨') }}</option>
            <option v-for="(track,i) in midiTracks" :key="track.uid || i" :value="i" :disabled="!track.notes?.length">
              MIDI {{ i+1 }} · {{ track.name }} ({{ track.notes?.length || 0 }})
            </option>
          </select>
        </label>
        <small v-if="!midiTracks.some(track=>track.notes?.length)" class="hint">{{ tr('先在编辑器中写入音符即可驱动采样') }}</small>
        <small v-else-if="midi.enabled" class="hint">{{ plan.events.length }} · {{ tr(planHint) }}</small>
      </div>
      <template v-if="midi.enabled">
        <div class="line">
          <label>{{ tr('切片触发') }}
            <select :value="midi.trigger" @change="editMidi({trigger:$event.target.value})">
              <option value="pitch">{{ tr('单片跟随音高') }}</option>
              <option value="keys">{{ tr('从根音逐键映射') }}</option>
              <option value="cycle">{{ tr('逐音轮换切片') }}</option>
            </select>
          </label>
          <label v-if="midi.trigger==='pitch'">{{ tr('打击垫') }}
            <select :value="midi.pad" @change="editMidi({pad:+$event.target.value})">
              <option v-for="(_,i) in pads" :key="i" :value="i">{{ i+1 }} · {{ keys[i] }}</option>
            </select>
          </label>
          <label>{{ tr('根音') }}<input type="number" min="0" max="127" :value="midi.root" @change="editMidi({root:+$event.target.value})" /></label>
          <label>{{ tr('力度响应') }} %<input type="number" min="0" max="100" :value="midi.sensitivity" @change="editMidi({sensitivity:+$event.target.value})" /></label>
          <label>{{ tr('力度门限') }}<input type="number" min="1" max="127" :value="midi.threshold" @change="editMidi({threshold:+$event.target.value})" /></label>
          <label>{{ tr('门长') }} %<input type="number" min="1" max="200" :value="midi.gate" @change="editMidi({gate:+$event.target.value})" /></label>
        </div>
        <div class="line">
          <label v-for="[k,name,max] in envelopes" :key="k">
            {{ tr(name) }} {{ k==='sustain'?'%':'ms' }}
            <input type="number" min="0" :max="max" :value="midi[k]" @change="editMidi({[k]:+$event.target.value})" />
          </label>
          <label>{{ tr('连奏滑音') }} ms<input type="number" min="0" max="2000" :value="midi.glide" @change="editMidi({glide:+$event.target.value})" /></label>
          <label><input type="checkbox" :checked="midi.loop" @change="editMidi({loop:!midi.loop})" />{{ tr('按住循环') }}</label>
          <label><input type="checkbox" :checked="midi.granular" @change="editMidi({granular:!midi.granular})" />{{ tr('颗粒变调') }}</label>
        </div>
      </template>
      <div v-else class="line">
        <label>{{ tr('起始拍') }}<input type="number" min="1" max="100001" step=".25" :value="pattern.startBeat+1" @change="number('startBeat',$event,1)" /></label>
        <label>{{ tr('步长（拍）') }}
          <select :value="pattern.stepBeats" @change="change({ stepBeats:Number($event.target.value) })">
            <option v-for="n in STEP_SIZES" :key="n" :value="n">{{ n===1/3?'⅓':n }}</option>
          </select>
        </label>
        <label>{{ tr('步数') }}<input type="number" min="1" :max="MAX_STEPS" :value="pattern.steps.length" @change="size" /></label>
        <label>{{ tr('重复') }}<input type="number" min="1" max="32" :value="pattern.repeats" @change="number('repeats',$event)" /></label>
        <label>#{{ step+1 }} {{ tr('半音') }}
          <input type="number" min="-24" max="24" :disabled="pattern.steps[step]?.pad<0"
                 :value="pattern.steps[step]?.pitch" @change="editStep(step,{ pitch:$event.target.valueAsNumber })" />
        </label>
      </div>
      <div v-if="!midi.enabled" class="steps">
        <button v-for="(s,i) in pattern.steps" :key="i" class="btn sm cell"
                :class="{ filled:s.pad>=0, current:i===activeStep }"
                :aria-pressed="step===i" @click="editStep(i,{ pad:s.pad===pad?-1:pad })"
                @contextmenu.prevent="step=i">
          <small>{{ i+1 }}</small>
          {{ s.pad<0?'·':s.pad+1 }}<sup v-if="s.pad>=0 && s.pitch">{{ s.pitch>0?'+':'' }}{{ s.pitch }}</sup>
        </button>
      </div>
      <div class="line">
        <label>{{ tr('整体变调') }}<input type="number" min="-24" max="24" :value="pattern.pitch" @change="number('pitch',$event)" /></label>
        <label>{{ tr('增益') }} dB<input type="number" min="-48" max="6" step=".5" :value="pattern.gainDb" @change="number('gainDb',$event)" /></label>
        <label v-if="!midi.enabled">{{ tr('淡入') }} ms<input type="number" min="0" max="500" :value="pattern.fadeIn" @change="number('fadeIn',$event)" /></label>
        <label v-if="!midi.enabled">{{ tr('淡出') }} ms<input type="number" min="0" max="500" :value="pattern.fadeOut" @change="number('fadeOut',$event)" /></label>
        <label><input type="checkbox" :checked="pattern.reverse" @change="change({reverse:!pattern.reverse})" />{{ tr('反向') }}</label>
        <label v-if="!midi.enabled"><input type="checkbox" :checked="pattern.fit" @change="change({fit:!pattern.fit})" />{{ tr('颗粒拉伸至步长') }}</label>
      </div>
      <div class="line">
        <button class="btn sm" :disabled="!plan.events.length" @click="playing?stop():render(false)">
          {{ playing?tr('停止'):tr('按工程节拍试听') }}
        </button>
        <label><input type="checkbox" v-model="click" @change="stop" />{{ tr(midi.enabled?'音符提示音（仅试听）':'步进提示音（仅试听）') }}</label>
        <span v-if="!midi.enabled" class="hint">{{ tr('试听跳过前导静音，写入时对齐起始拍。右键选步调音。') }}</span>
        <div class="fill"></div>
        <button class="btn sm primary" :disabled="!plan.events.length" @click="render(true)">
          {{ busy?tr('处理中…'):tr('另存 WAV 并加入新轨') }}
        </button>
      </div>
    </fieldset>
    <SampleVideo v-if="decoded" ref="movie" :buffer="decoded" :plan="plan" :pad="pad" :playing="playing"
                 :busy="busy" @change="change({video:$event})" @start="stop();busy=true" @finish="busy=false" />
    <div v-if="notice" class="hint" role="status">{{ tr(notice) }}</div>
  </section>
</template>

<style scoped>
.sampler { flex:none; display:grid; gap:var(--sp-2); padding:var(--sp-3); min-width:0; font-size:var(--fs-sm); }
.line,.sampler label { display:flex; align-items:center; gap:var(--sp-2); flex-wrap:wrap; }
.sampler label { gap:var(--sp-1); }
.sampler fieldset { border:0; padding:0; margin:0; display:grid; gap:var(--sp-2); min-width:0; }
.fill { flex:1; }
.hint,small,kbd { color:var(--muted); font-size:var(--fs-xs); }
.sampler select,.sampler input[type=number] {
  font:inherit; color:var(--text); background:var(--surface); border:1px solid var(--hairline);
  border-radius:var(--r-sm); min-height:26px; padding:2px 5px;
}
.sampler input[type=number] { width:7em; }
.source { max-width:min(100%, 26em); }
.wave { width:100%; height:70px; background:color-mix(in srgb,var(--accent-sapphire) 4%,var(--surface));
  color:var(--accent-sapphire); border-radius:var(--r-sm); touch-action:none; cursor:crosshair; }
.pads,.steps { display:grid; gap:var(--sp-1); grid-template-columns:repeat(auto-fill,minmax(54px,1fr)); }
.cell { min-height:34px; padding:2px; gap:3px; font-variant-numeric:tabular-nums; }
.filled,.pads .cell { background:color-mix(in srgb,var(--accent-sapphire) 10%,var(--surface)); }
.cell[aria-pressed=true] { border-color:var(--accent-sapphire); box-shadow:inset 0 0 0 1px var(--accent-sapphire); }
.cell.current { background:var(--accent-sapphire); color:white; }
.cell.current small { color:inherit; }
</style>
