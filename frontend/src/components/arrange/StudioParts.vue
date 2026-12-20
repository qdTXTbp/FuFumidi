<script setup>
import { computed,ref } from 'vue';
import { useSingerStore } from '../../stores/singer';
import { useAppStore } from '../../stores/app';
import { t } from '../../core/i18n.js';
import { protectWrite } from '../../core/updateGuard';
import { restrictedVoiceSource } from '../../core/cover_project.js';
import { studioLanes } from '../../core/studio_lanes.js';
import { SingTransport } from '../../core/sing_transport.js';
import { saveWavBlocks, wavSource } from '../../core/wav_export.js';
import Icon from '../Icon.vue';

const props = defineProps({song:Object, zoom:Number, scrollX:Number, head:Number, snap:Boolean, playTick:Number});
const app = useAppStore(), singer = useSingerStore();
const selected = ref(''), fade = ref(30), drag = ref(null);
const lanes = computed(() => singer.studio?.song !== props.song ? [] :
  singer.tracks.filter(tr=>tr.kind === 'audio' || tr.notes.length));
const track = computed(() => lanes.value.find(tr=>tr.id === selected.value));
const seconds = beat => props.song.baseSec(beat * props.song.tpb);
const atBeat = sec => props.song.secToTick(sec) / props.song.tpb;
const px = beat => (beat * props.song.tpb - props.scrollX) * props.zoom;
const audioLength = a => Math.max(0,a.durationMs - a.skip - a.trim);
function span(tr) {
  if (tr.audio) {
    const start = drag.value?.id === tr.id ? drag.value.beat : tr.audio.startBeat || 0;
    return [start, atBeat(seconds(start) + audioLength(tr.audio)/1000)];
  }
  let first = Infinity, last = 0;
  for (const n of tr.notes) { first = Math.min(first,n.startBeat); last = Math.max(last,n.startBeat+n.durBeat); }
  return [Number.isFinite(first) ? first : 0,last];
}
function position(tr) {
  const [a,b] = span(tr);
  return {left:px(a)+'px',width:Math.max(12,px(b)-px(a))+'px'};
}
function begin(e,tr) {
  selected.value = tr.id;
  if (!tr.audio || e.button !== 0 || singer.busy) return;
  e.currentTarget.setPointerCapture(e.pointerId);
  drag.value = {id:tr.id,x:e.clientX,offset:tr.audio.startBeat || 0,beat:tr.audio.startBeat || 0};
}
function move(e,tr) {
  const d = drag.value;
  if (d?.id !== tr.id) return;
  const start = Math.max(0,d.offset + (e.clientX-d.x)/props.zoom/props.song.tpb);
  d.beat = props.snap && !e.altKey ? Math.round(start*2)/2 : start;
}
function end(tr) {
  const d = drag.value;
  drag.value = null;
  if (d?.id === tr.id && d.offset !== d.beat) singer.patchAudio(tr.id,{startBeat:d.beat});
}
function patch(field,event) {
  const a = track.value?.audio;
  const x = event.target.valueAsNumber;
  if (!a || !Number.isFinite(x)) return;
  const max = field === 'startBeat' ? 1000000 : field === 'gainDb' ? 24 :
    field === 'skip' ? a.durationMs-a.trim-1 : field === 'trim' ? a.durationMs-a.skip-1 : audioLength(a);
  const next = Math.max(field === 'gainDb' ? -60 : 0,Math.min(max,x));
  event.target.value = next;
  if (next !== a[field]) singer.patchAudio(track.value.id,{[field]:next});
}
function mute(tr) {
  if (tr.audio) singer.patchAudio(tr.id,{muted:!(tr.muted || tr.audio.muted)});
  else singer.patchTrack(tr.id,{muted:!tr.muted});
}
function split() {
  const id = singer.splitAudioAt(selected.value, props.playTick/props.song.tpb, seconds, Number(fade.value)||0);
  if (!id) return app.toast(t('请将播放头放在音频片段内部'),'warn');
  selected.value = id;
}
function open(tr) { singer.selectTrack(tr.id); app.setView('singer'); }
const freezing = ref(false);
const frozenIds = computed(() => new Set(singer.tracks.map(t=>t.freezeOf).filter(Boolean)));
async function freeze() {
  const tr = track.value, revision = singer.histRev, project = singer.studio;
  if (freezing.value || !tr || tr.kind !== 'voice' || frozenIds.value.has(tr.id)) return;
  const lane = studioLanes(singer).find(item=>item.trackId===tr.id);
  if (!lane || lane.muted) return app.toast(t('请先在调教页渲染并取消静音'),'warn');
  const transport = new SingTransport();
  freezing.value = true;
  try {
    await protectWrite(async () => {
      const settings = {sampleRate:singer.sampleRate};
      if (!await transport.load([lane],settings)) throw Error(t('混音失败'));
      const rendered = await transport.renderOffline(settings);
      if (!rendered) throw Error(t('混音失败'));
      const result = await saveWavBlocks(window.fuBridge.saveWavBlock,'Freeze-'+Date.now()+'.wav',wavSource(rendered));
      if (result?.canceled) return;
      if (!result?.ok || !result.path) throw Error(result?.error || t('保存失败'));
      if (project !== singer.studio || singer.histRev !== revision || !singer.tracks.includes(tr)) {
        app.toast(t('录音已另存，原轨道已更改。'),'warn');
        return;
      }
      selected.value = singer.freezeVoice(tr.id,result.path,rendered.duration*1000,restrictedVoiceSource(tr)) || tr.id;
    });
  } catch (error) { app.toast(error.message,'warn'); }
  finally { transport.clear(); freezing.value=false; }
}
function unfreeze() {
  const source = track.value?.freezeOf;
  if (!source) return;
  singer.removeTrack(track.value.id);
  selected.value = source;
  singer.selectTrack(source);
}
const fields = [['startBeat','起拍'],['skip','前裁切'],['trim','后裁切'],['fadeIn','淡入'],['fadeOut','淡出'],['gainDb','增益']];
</script>
<template>
  <section v-if="lanes.length" class="card parts" data-guide="studio-parts">
    <div class="lanes">
      <div class="lane" v-for="tr in lanes" :key="tr.id" :class="{picked:selected===tr.id,quiet:tr.muted||tr.audio?.muted}">
        <div class="head" :style="{width:head+'px'}">
          <button class="name" @click="selected=tr.id" @dblclick="open(tr)" :title="tr.name">
            <Icon :name="tr.kind==='voice'?'mic':'music'" :size="13"/>{{ tr.name }}
          </button>
          <button class="flag" :title="t('静音')" :aria-pressed="!!(tr.muted||tr.audio?.muted)" @click="mute(tr)">M</button>
          <button class="flag" :title="t('独奏')" @click="singer.toggleSolo(tr.id)">S</button>
        </div>
        <div class="strip" :style="{'--beat':song.tpb*zoom+'px',backgroundPositionX:-scrollX*zoom+'px'}">
          <button v-if="tr.emptyAudio" class="btn sm" @click="open(tr)">{{ t('空轨') }} · {{ t('添加音频') }}</button>
          <button v-else class="part" :class="{vocal:!tr.audio}" :style="position(tr)" :title="tr.name"
            @pointerdown="begin($event,tr)" @pointermove="move($event,tr)" @pointerup="end(tr)" @pointercancel="drag=null"
            @keydown.enter="selected=tr.id" @dblclick="open(tr)">
            {{ tr.audio?.fileName || tr.notes.slice(0,16).map(n=>n.lyric).join(' ') || tr.name }}
          </button>
          <i :style="{left:(playTick-scrollX)*zoom+'px'}"></i>
        </div>
      </div>
    </div>
    <div class="inspect" v-if="track">
      <button class="btn sm" @click="open(track)">{{ t('轨道属性') }}</button>
      <button v-if="track.kind==='voice' && !frozenIds.has(track.id)" class="btn sm" :disabled="freezing || singer.busy" @click="freeze">{{ t('冻结为音频') }}</button>
      <button v-if="track.freezeOf && lanes.some(src=>src.id===track.freezeOf)" class="btn sm" @click="unfreeze">{{ t('解冻声部') }}</button>
      <template v-if="track.audio">
        <label v-for="[field,label] in fields" :key="field">{{ t(label) }}
          <input type="number" :step="field==='startBeat' ? 0.25 : 1" :value="Number((track.audio[field]||0).toFixed(3))" @change="patch(field,$event)" />
          {{ field==='gainDb'?'dB':field==='startBeat'?'': 'ms' }}
        </label>
        <label>{{ t('交叉淡化') }}<input type="number" min="0" max="5000" step="10" v-model.number="fade"/> ms</label>
        <button class="btn sm" @click="split">{{ t('在播放头切分') }}</button>
      </template>
      <button class="btn sm" :disabled="!singer.canUndo" @click="singer.undo()">{{ t('撤销') }}</button>
      <button class="btn sm" :disabled="!singer.canRedo" @click="singer.redo()">{{ t('重做') }}</button>
    </div>
  </section>
</template>
<style scoped>
.parts {padding:0;flex:none;min-width:0;overflow:hidden}
.lanes {max-height:23vh;overflow:auto}
.lane,.head,.inspect,.name,.inspect label {display:flex;align-items:center;gap:var(--sp-1)}
.lane {height:42px;border-bottom:1px solid var(--hairline);gap:0}
.head {flex:none;padding-inline:6px;box-sizing:border-box}
.name,.flag {background:none;color:inherit;font-size:var(--fs-sm);border:0;cursor:pointer;min-width:0}
.name {flex:1;overflow:hidden;white-space:nowrap;height:32px}
.flag {border:1px solid var(--hairline);border-radius:var(--r-sm);width:23px;height:23px}
.picked,.flag:hover {background:color-mix(in srgb,var(--brand) 10%,transparent)}
.flag[aria-pressed=true] {color:var(--brand-coral)}
.strip {height:100%;position:relative;overflow:hidden;flex:1;background-image:linear-gradient(90deg,var(--hairline) 1px,transparent 1px);background-size:var(--beat) 100%}
.strip i {position:absolute;top:0;bottom:0;width:2px;background:var(--brand-coral);pointer-events:none}
.part {position:absolute;top:4px;height:33px;overflow:hidden;white-space:nowrap;text-align:left;border-radius:var(--r-sm);padding:0 8px;cursor:grab;touch-action:none;background:color-mix(in srgb,var(--tone,var(--brand)) 16%,transparent);border:1px solid var(--tone,var(--brand));color:var(--text);font-size:var(--fs-sm)}
.vocal {--tone:var(--brand-coral);cursor:pointer}
.quiet .part {opacity:.4}
.inspect {padding:6px;flex-wrap:wrap;font-size:var(--fs-xs);gap:var(--sp-2)}
.inspect input {width:66px;background:var(--surface);color:var(--text);border:1px solid var(--hairline);border-radius:var(--r-sm);padding:4px}
</style>
