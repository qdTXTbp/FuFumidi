<script setup>
import { computed,ref,shallowRef,watch,onBeforeUnmount,onDeactivated } from 'vue';
import { pointerDrag } from '../../core/direct-manipulation.js';
import { audioLength, audioBounds, audioHandles, audioFades, audioEdge, audioMoves, audioPlan, movableAudio } from '../../core/studio_clip_gesture.js';
import { useSingerStore } from '../../stores/singer';
import { useAppStore } from '../../stores/app';
import { t } from '../../core/i18n.js';
import { protectWrite } from '../../core/updateGuard';
import { restrictedVoiceSource } from '../../core/cover_project.js';
import { studioLanes } from '../../core/studio_lanes.js';
import { SingTransport } from '../../core/sing_transport.js';
import { saveWavBlocks, wavSource } from '../../core/wav_export.js';
import Icon from '../Icon.vue';

const props = defineProps({song:Object, zoom:Number, scrollX:Number, head:Number, snap:Boolean, gridTicks:Number, playTick:Number});
const emit=defineEmits(['pan','interacting','wheelTimeline']);
const app = useAppStore(), singer = useSingerStore();
const selected = ref(''), group=ref([]), fade = ref(30), draft = shallowRef(null), viewport=ref(null);
const lanes = computed(() => singer.studio?.song !== props.song ? [] :
  singer.tracks.filter(tr=>tr.kind === 'audio' || tr.notes.length));
const track = computed(() => lanes.value.find(tr=>tr.id === selected.value));
const seconds = beat => props.song.baseSec(beat * props.song.tpb);
const atBeat = sec => props.song.secToTick(sec) / props.song.tpb;
const clock={seconds,atBeat};
const px = beat => (beat * props.song.tpb - props.scrollX) * props.zoom;
const freezing=ref(false);
const changing=computed(()=>singer.busy || freezing.value);
function select(id,ids=[id]) {
  selected.value=id;
  group.value=ids.filter(Boolean);
}
function pick(e,id) {
  if (!e.shiftKey && !e.ctrlKey && !e.metaKey) return select(id);
  const ids=group.value.includes(id)?group.value.filter(x=>x!==id):[...group.value,id];
  select(ids.at(-1)||'',ids);
}
function span(tr) {
  if (tr.audio) return audioBounds(tr.audio,clock);
  let first = Infinity, last = 0;
  for (const n of tr.notes) { first = Math.min(first,n.startBeat); last = Math.max(last,n.startBeat+n.durBeat); }
  return [Number.isFinite(first) ? first : 0,last];
}
function position(tr) {
  const [a,b] = span(tr);
  return {left:px(a)+'px',width:Math.max(12,px(b)-px(a))+'px'};
}
function envelope(a) {
  const h=audioHandles(a,clock);
  const percent=b=>100*(b-h.start)/(h.end-h.start||1);
  const p1=percent(h.fadeIn),p2=percent(h.fadeOut);
  // A linear audio fade is piecewise-linear on a tempo-changing beat grid.
  const points=['0,100'];
  const bends=props.song.tempoMap || [];
  const ramp=(a,b,reverse)=>{
    if (b<=a) return;
    const start=seconds(a),length=seconds(b)-start;
    if (!length) return;
    for (const point of bends) {
      if (point.sec<=start) continue;
      if (point.sec>=start+length) break;
      const level=100*(point.sec-start)/length;
      points.push(percent(point.tick/props.song.tpb)+','+(reverse?level:100-level));
    }
  };
  ramp(h.start,h.fadeIn,false);
  points.push(p1+',0',p2+',0');
  ramp(h.fadeOut,h.end,true);
  points.push('100,100');
  return {p1,p2,points:points.join(' '),short:(px(h.end)-px(h.start))<38};
}
const curves=computed(()=>new Map(lanes.value.filter(tr=>tr.audio).map(tr=>[tr.id,envelope(tr.audio)])));
const ghost=id=>draft.value?.ghosts.get(id);
let animation=0, lastFrame=0;
function clearDrag() {
  cancelAnimationFrame(animation);
  animation=lastFrame=0;
  draft.value=null;
  emit('interacting',false);
}
function rowsAt(s) {
  const box=viewport.value.getBoundingClientRect();
  if(s.x<box.left+props.head || s.x>=box.right || s.y<box.top || s.y>=box.bottom)return null;
  const row= Math.floor((s.y-box.top+viewport.value.scrollTop)/s.payload.height);
  return row-s.payload.row;
}
function preview(s) {
  const d=s.payload, a=d.tr.audio, zoom=props.zoom, tpb=props.song.tpb;
  const rows=d.edge?0:rowsAt(s);
  const beats=(props.scrollX-d.scroll+s.dx/zoom)/tpb;
  const step=props.gridTicks/tpb;
  let target=d.anchor+beats;
  if (props.snap && !d.free && step>0 && !d.edge.startsWith('fade') && Math.abs(beats)>1e-6)
    target=Math.round(target/step)*step;
  const moves=d.edge ? [{id:d.id,to:d.id,patch:audioEdge(a,d.edge,target,clock)}] :
    rows===null ? null : audioMoves(lanes.value,d.ids,target-d.anchor,rows);
  const plan=audioPlan(lanes.value,moves,d.copy);
  const ghosts=new Map();
  let text=t('无法放置到此轨道');
  if (plan) for(const {source,target,audio} of plan) {
    ghosts.set((target||source).id,{audio,curve:envelope(audio)});
    if(source.id!==d.id) continue;
    const [start,end]=audioBounds(audio,clock);
    const label=d.edge?fields.find(row=>row[0]===d.edge)[1]:d.copy?'独立复制':'移动';
    text=t(label)+' · '+(d.edge? Math.round(audio[d.edge])+' ms · ':'')+
      seconds(start).toFixed(3)+' – '+seconds(end).toFixed(3)+' s';
  }
  draft.value={ghosts,moves:plan?moves:null,text,ids:d.ids,copy:d.copy};
}
function scrollEdge(now) {
  animation=0;
  const s=gesture.state, el=viewport.value;
  if (!s?.moved || !el) return;
  const box=el.getBoundingClientRect(), left=box.left+props.head;
  if(s.x<left || s.x>box.right || s.y<box.top || s.y>box.bottom) return;
  const speed=(v,a,b)=>Math.max(0,1-(b-v)/24)-Math.max(0,1-(v-a)/24);
  const dt=lastFrame?Math.min(36,now-lastFrame):16;
  lastFrame=now;
  let h=speed(s.x,left,box.right), v=s.payload.edge ? 0 : speed(s.y,box.top,box.bottom);
  if (!h && !v) return;
  if (h) emit('pan',h*.5*dt/props.zoom);
  if (v) el.scrollTop+=v*.4*dt;
  preview(s);
  animation=requestAnimationFrame(scrollEdge);
}

const gesture=pointerDrag({
  start(e,s) {
    const id=s.root.dataset.id, row=lanes.value.findIndex(tr=>tr.id===id), tr=lanes.value[row];
    if(changing.value || !movableAudio(tr)) return false;
    const mod=e.ctrlKey||e.metaKey, copy=mod && e.altKey;
    const edge=copy?'':e.target.dataset.edge||'';
    const handles=audioHandles(tr.audio,clock);
    const anchor=handles[edge==='skip'?'start':edge==='trim'?'end':edge||'start'];
    const additive=(mod || e.shiftKey) && !copy;
    const ids=edge?[id]:group.value.includes(id)?[...group.value]:additive?[...group.value,id]:[id];
    emit('interacting',true);
    return {id,tr,row,ids,copy,edge,anchor,scroll:props.scrollX,revision:singer.histRev,
            height:s.root.closest('.lane').getBoundingClientRect().height,free:!copy&&(mod||e.altKey)};
  },
  move(e,s) {
    if (s.payload.revision!==singer.histRev || changing.value) return gesture.cancel('history');
    preview(s);
    if (!animation) animation=requestAnimationFrame(scrollEdge);
  },
  cancel(){clearDrag();},
  tap(e,s){clearDrag();pick(e,s.payload.id);},
  commit(e,s) {
    const d=s.payload;
    preview(s);
    const next=draft.value.moves;
    clearDrag();
    if (!next || d.revision!==singer.histRev || changing.value) return;
    const ids=singer.editAudioParts(next,d.copy);
    if (ids.length) select(ids[d.ids.indexOf(d.id)],ids);
  },
});
function cancel(){gesture.cancel('route');}
function wheel(e) {
  if (gesture.active) e.preventDefault();
  else if(e.ctrlKey || e.metaKey || e.shiftKey || Math.abs(e.deltaX)>Math.abs(e.deltaY)) emit('wheelTimeline',e);
}
watch(()=>props.song,()=>{cancel();select('');});
watch(()=>[singer.histRev,props.zoom,props.head,changing.value],cancel);
watch(lanes,list=>{
  const live=new Set(list.map(tr=>tr.id));
  if(!live.has(selected.value)) select('');
  else group.value=group.value.filter(id=>live.has(id));
});
onBeforeUnmount(cancel);
onDeactivated(cancel);
function patch(field,event) {
  const tr=track.value,a=tr?.audio;
  const x=event.target.valueAsNumber;
  if(!movableAudio(tr) || changing.value || !Number.isFinite(x)) {
    event.target.value=a?.[field]||0;
    return;
  }
  const max=field==='startBeat' ? 1000000 : field==='gainDb' ? 24 :
    field==='skip' ? a.durationMs-a.trim-1 : field==='trim' ? a.durationMs-a.skip-1 :
    audioLength(a)-(field==='fadeIn'?a.fadeOut:a.fadeIn);
  const next=Math.max(field==='gainDb'?-60:0,Math.min(max,x));
  event.target.value=next;
  if (next===(a[field]||0)) return;
  if(field==='gainDb') return singer.patchAudio(tr.id,{gainDb:next});
  const patch={[field]:next};
  if(field==='skip'||field==='trim') Object.assign(patch,audioFades({...a,...patch}));
  singer.editAudioParts([{id:tr.id,to:tr.id,patch}]);
}
function mute(tr) {
  if (tr.audio) singer.patchAudio(tr.id,{muted:!(tr.muted || tr.audio.muted)});
  else singer.patchTrack(tr.id,{muted:!tr.muted});
}
function split() {
  const id = singer.splitAudioAt(selected.value, props.playTick/props.song.tpb, seconds, Number(fade.value)||0);
  if (!id) return app.toast(t('请将播放头放在音频片段内部'),'warn');
  select(id);
}
function open(tr) { singer.selectTrack(tr.id); app.setView('singer'); }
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
      select(singer.freezeVoice(tr.id,result.path,rendered.duration*1000,restrictedVoiceSource(tr)) || tr.id);
    });
  } catch (error) { app.toast(error.message,'warn'); }
  finally { transport.clear(); freezing.value=false; }
}
function unfreeze() {
  const source = track.value?.freezeOf;
  if (!source) return;
  singer.removeTrack(track.value.id);
  select(source);
  singer.selectTrack(source);
}
const fields = [['startBeat','起拍'],['skip','前裁切'],['trim','后裁切'],['fadeIn','淡入'],['fadeOut','淡出'],['gainDb','增益']];
</script>
<template>
  <section v-if="lanes.length" class="card parts" data-guide="studio-parts">
    <output v-if="draft" class="hint" :class="{invalid:!draft.moves}">{{draft.text}}</output>
    <div class="lanes" ref="viewport" @wheel="wheel">
      <div class="lane" v-for="tr in lanes" :key="tr.id" :class="{picked:group.includes(tr.id),quiet:tr.muted||tr.audio?.muted}">
        <div class="head" :style="{width:head+'px'}">
          <button class="name" @click="pick($event,tr.id)" @dblclick="open(tr)" :title="tr.name">
            <Icon :name="tr.kind==='voice'?'mic':'music'" :size="13"/>{{ tr.name }}
          </button>
          <button class="flag" :title="t('静音')" :aria-pressed="!!(tr.muted||tr.audio?.muted)" @click="mute(tr)">M</button>
          <button class="flag" :title="t('独奏')" @click="singer.toggleSolo(tr.id)">S</button>
        </div>
        <div class="strip" :style="{'--beat':song.tpb*zoom+'px',backgroundPositionX:-scrollX*zoom+'px'}">
          <button v-if="tr.emptyAudio" class="btn sm" :class="{away:ghost(tr.id)}" @click="open(tr)">{{ t('空轨') }} · {{ t('添加音频') }}</button>
          <button v-else class="part" :data-id="tr.id" :class="{vocal:!tr.audio,away:!draft?.copy&&draft?.moves&&draft.ids.includes(tr.id)}"
            :style="position(tr)" :title="movableAudio(tr)?tr.name+' · Ctrl+Alt '+t('独立复制'):tr.name"
            @pointerdown="gesture.down" @click="(!movableAudio(tr)||!$event.detail) && pick($event,tr.id)" @dblclick="open(tr)">
            <template v-if="tr.audio">
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline :points="curves.get(tr.id).points"/></svg>
              <template v-if="movableAudio(tr)">
                <span class="edge left" data-edge="skip" :title="t('前裁切')"></span>
                <span class="edge right" data-edge="trim" :title="t('后裁切')"></span>
                <span v-if="!curves.get(tr.id).short" class="knobs" :style="{'--a':curves.get(tr.id).p1+'%','--b':curves.get(tr.id).p2+'%'}">
                  <span class="fade start" data-edge="fadeIn" :title="t('淡入')"></span>
                  <span class="fade end" data-edge="fadeOut" :title="t('淡出')"></span>
                </span>
              </template>
            </template>
            <span class="caption">{{ tr.audio?.fileName || tr.notes.slice(0,16).map(n=>n.lyric).join(' ') || tr.name }}</span>
          </button>
          <div v-if="ghost(tr.id)" class="part ghost" :style="position(ghost(tr.id))">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline :points="ghost(tr.id).curve.points"/></svg>
            <span class="caption">{{ghost(tr.id).audio.fileName}}</span>
          </div>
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
          <input type="number" :disabled="changing || !movableAudio(track)" :step="field==='startBeat' ? 0.25 : 1" :value="Number((track.audio[field]||0).toFixed(3))" @change="patch(field,$event)" />
          {{ field==='gainDb'?'dB':field==='startBeat'?'': 'ms' }}
        </label>
        <label>{{ t('交叉淡化') }}<input type="number" min="0" max="5000" step="10" v-model.number="fade"/> ms</label>
        <button class="btn sm" :disabled="changing || !movableAudio(track)" @click="split">{{ t('在播放头切分') }}</button>
      </template>
      <button class="btn sm" :disabled="!singer.canUndo" @click="singer.undo()">{{ t('撤销') }}</button>
      <button class="btn sm" :disabled="!singer.canRedo" @click="singer.redo()">{{ t('重做') }}</button>
    </div>
  </section>
</template>
<style scoped>
.parts {position:relative;padding:0;flex:none;min-width:0;overflow:hidden}
.hint {position:absolute;top:1px;right:10px;z-index:3;padding:3px 7px;border-radius:var(--r-sm);background:var(--surface);color:var(--text);font-size:var(--fs-xs);pointer-events:none;font-variant-numeric:tabular-nums}
.hint.invalid {color:var(--t-err)}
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
/* A global button press scales from the centre. On a 1000px clip that displaces
   both trim handles by several grid units while the pointer stays stationary. */
.strip .part {display:flex;align-items:center;box-sizing:border-box;padding:0;user-select:none;min-width:0;
  scale:none !important;transition-property:background-color,color,border-color !important}
.part svg {position:absolute;inset:3px 0 0;width:100%;height:calc(100% - 4px);pointer-events:none}
.part polyline {vector-effect:non-scaling-stroke;stroke:var(--brand);stroke-width:1.3px;fill:color-mix(in srgb,var(--brand) 10%,transparent)}
.part .caption {pointer-events:none;position:relative;padding:3px 10px 0;overflow:hidden;text-overflow:ellipsis}
.edge,.fade {position:absolute;z-index:1;cursor:ew-resize;touch-action:none}
.edge {top:30%;height:70%;width:min(8px,24%)}
.edge.left {left:0}
.edge.right {right:0}
.fade {top:0;width:12px;height:11px;border-radius:0 0 var(--r-sm) var(--r-sm);background:var(--brand);opacity:.74}
.knobs {position:absolute;inset:0;pointer-events:none;--knob:clamp(0px,calc(var(--a) - 6px),calc(100% - 24px))}
.fade.start {pointer-events:auto;left:var(--knob)}
.fade.end {pointer-events:auto;left:max(calc(var(--knob) + 12px),min(calc(var(--b) - 6px),calc(100% - 12px)))}
.edge:hover,.fade:hover {background:var(--text);opacity:1}
.part.ghost {pointer-events:none;color:var(--on-brand,#fff);background:var(--brand);border-color:var(--brand);opacity:.9}
.part.ghost polyline {stroke:currentColor;fill:rgba(255,255,255,.1)}
.strip .away {opacity:.13}
.inspect {padding:6px;flex-wrap:wrap;font-size:var(--fs-xs);gap:var(--sp-2)}
.inspect input {width:66px;background:var(--surface);color:var(--text);border:1px solid var(--hairline);border-radius:var(--r-sm);padding:4px}
</style>
