<script setup>
import { computed,nextTick,ref,shallowRef,watch,onBeforeUnmount,onDeactivated } from 'vue';
import { pointerDrag } from '../../core/direct-manipulation.js';
import { canMoveTrack,trackOrder } from './track_order.js';
import { useClipWaves } from './clip_waves.js';
import ClipGain from './ClipGain.vue';
import { audioHandles, audioFades, audioFadePatch, audioLength, movableAudio, crossfadeParts } from '../../core/studio_clip_gesture.js';
import { studioParts, partPlan, commitParts } from '../../core/studio_part_motion.js';
import { studioHistory } from '../../core/studio_history.js';
import { useSingerStore, newNoteId } from '../../stores/singer';
import { useAppStore } from '../../stores/app';
import { t } from '../../core/i18n.js';
import { protectWrite } from '../../core/updateGuard';
import { restrictedVoiceSource } from '../../core/cover_project.js';
import { studioLanes } from '../../core/studio_lanes.js';
import { SingTransport } from '../../core/sing_transport.js';
import { saveWavBlocks, wavSource } from '../../core/wav_export.js';
import Icon from '../Icon.vue';

const props = defineProps({song:Object, zoom:Number, scrollX:Number, head:Number, snap:Boolean, gridTicks:Number, playTick:Number,
  rowHeight:{type:Number,default:56},panelHeight:Number,showWaves:Boolean,showGain:Boolean,canUndo:Boolean,canRedo:Boolean});
const emit=defineEmits(['pan','interacting','wheelTimeline','resizePanel','history']);
const app = useAppStore(), singer = useSingerStore();
const selected = ref(''), group=ref([]), fade = ref(30), draft = shallowRef(null), viewport=ref(null);
const lanes = computed(() => {
  if(singer.studio?.song!==props.song)return [];
  const vocals=singer.tracks.some(tr=>tr.kind==='voice'&&tr.notes.length);
  return singer.tracks.filter(tr=>tr.kind==='audio'||(vocals&&tr.kind==='voice'));
});
const track = computed(() => lanes.value.find(tr=>tr.id === selected.value));
const inspected = computed(() => {
  const a=track.value?.audio;
  return a && {...a,...audioFades(a)};
});
const seconds = beat => props.song.baseSec(beat * props.song.tpb);
const atBeat = sec => props.song.secToTick(sec) / props.song.tpb;
const clock={seconds,atBeat};
const {rendered:waves,pathFor:wavePath,loading:loadingWave}=useClipWaves(lanes,()=>props.showWaves,clock);
const parts=computed(()=>studioParts(lanes.value,clock));
const pickedParts=computed(()=>group.value.map(key=>parts.value.byKey.get(key)).filter(Boolean));
const lockedSelection=computed(()=>pickedParts.value.some(p=>!p.movable));
const activePart=computed(()=>pickedParts.value.find(p=>p.track.id===selected.value));
const pickedLanes=computed(()=>new Set([selected.value,...pickedParts.value.map(p=>p.track.id)]));
const audioPair=computed(()=>pickedParts.value.length===2&&pickedParts.value.every(p=>p.audio));
const crossfade=computed(()=>audioPair.value?crossfadeParts(pickedParts.value.map(p=>p.track),clock):null);
function blendPair(){
  if(!changing.value&&crossfade.value?.changed)singer.editAudioParts(crossfade.value.moves);
}
const px = beat => (beat * props.song.tpb - props.scrollX) * props.zoom;
const freezing=ref(false);
const changing=computed(()=>singer.busy || freezing.value);
const gainActive=ref(false);
function gainInteraction(active){gainActive.value=active;emit('interacting',active);}
function changeGain(tr,gainDb){
  if(!changing.value&&movableAudio(tr)&&lanes.value.includes(tr))singer.patchAudio(tr.id,{gainDb});
}
const laneHeight=computed(()=>Math.max(42,props.rowHeight-14));
const inspector=ref(null),panelPreview=ref(null),available=ref(0),natural=ref(0);
const minHeight=42;
const panelMax=computed(()=>Math.max(minHeight,available.value));
const sized=n=>Math.round(Math.max(minHeight,Math.min(panelMax.value,n)));
const panelSize=computed(()=>sized(panelPreview.value??(props.panelHeight||Math.min(natural.value,lanes.value.length*laneHeight.value))));
watch([viewport,inspector],([el,bar],_,cleanup)=>{
  const desk=el?.closest('.arr-desk');
  if(!desk)return;
  const footer=desk.querySelector('.arr-foot');
  const measure=()=>{
    if(!desk.clientHeight)return;
    available.value=desk.clientHeight-130-(bar?.offsetHeight||0)-(footer?.offsetHeight||0)-12;
    natural.value=window.innerHeight*.23;
  };
  measure();
  const observer=new ResizeObserver(measure);
  for(const node of [desk,footer,bar])if(node)observer.observe(node);
  cleanup(()=>observer.disconnect());
},{flush:'post'});
function clearBoundary(){
  panelPreview.value=null;
  emit('interacting',false);
}
const boundary=pointerDrag({
  threshold:2,
  start(){
    emit('interacting',true);
    return {height:panelSize.value,top:viewport.value.scrollTop};
  },
  move(e,s){panelPreview.value=sized(s.payload.height-s.dy);},
  commit(){emit('resizePanel',panelSize.value);clearBoundary();},
  tap:clearBoundary,
  cancel(reason,s){
    clearBoundary();
    if(reason!=='route')nextTick(()=>{if(viewport.value)viewport.value.scrollTop=s.payload.top;});
  },
});
function resizeKey(e){
  if(!['Home','ArrowUp','ArrowDown'].includes(e.key))return;
  e.preventDefault();e.stopPropagation();
  if(boundary.active)return;
  const step=e.shiftKey?32:8;
  emit('resizePanel',e.key==='Home'?0:sized(panelSize.value+(e.key==='ArrowUp'?step:-step)));
}
const renaming=ref('');
const blocked=()=>app.toast(t('无法放置到此轨道'),'warn');
const {gesture:headGesture,key:headKey,order}=trackOrder({
  tracks:()=>lanes.value,viewport,height:()=>laneHeight.value,
  canMove:(a,b)=>!changing.value&&canMoveTrack(singer.tracks,
    singer.tracks.indexOf(lanes.value[a]),singer.tracks.indexOf(lanes.value[b])),
  invalid:blocked,
  interacting:active=>emit('interacting',active),
  commit:(a,b)=>singer.moveTrack(lanes.value[a].id,lanes.value[b].id),
});
function beginRename(tr) {
  if(changing.value||tr.locked)return app.toast(t(changing.value?'处理中，设置已锁定':'轨道已锁定'),'warn');
  renaming.value=tr.id;
  nextTick(()=>{
    const input=viewport.value?.querySelector('.rename');
    input?.focus();input?.select();
  });
}
function rename(tr,event) {
  if(renaming.value!==tr.id||event.isComposing||event.keyCode===229)return;
  renaming.value='';
  if(event.type==='keydown'){
    event.preventDefault();event.stopPropagation();
    const index=lanes.value.indexOf(tr);
    nextTick(()=>viewport.value?.querySelector('[data-track-order][data-index="'+index+'"]')?.focus({preventScroll:true}));
  }
  const name=event.target.value.trim().slice(0,64);
  if(event.key==='Escape'||!name||tr.name===name||changing.value||tr.locked||!lanes.value.includes(tr))return;
  singer.pushUndo();
  singer.patchTrack(tr.id,{name});
}
function laneKeys(id){
  return parts.value.rows[lanes.value.findIndex(tr=>tr.id===id)]?.map(p=>p.key)||[];
}
function select(id,keys=laneKeys(id)) {
  selected.value=id;
  group.value=keys;
}
function pick(e,id,key) {
  const keys=key?[key]:laneKeys(id);
  if(!keys.length||(!e.shiftKey&&!e.ctrlKey&&!e.metaKey))return select(id,keys);
  const add=keys.some(k=>!group.value.includes(k));
  const rest=group.value.filter(k=>!keys.includes(k));
  if(add)return select(id,[...rest,...keys]);
  select(parts.value.byKey.get(rest.at(-1))?.track.id||'',rest);
}
function position({from,to}) {
  return {left:px(from)+'px',width:Math.max(12,px(to)-px(from))+'px'};
}
function gainPosition({from,to}){
  return {left:(px(from)+12)+'px',width:(px(to)-px(from)-24)+'px'};
}
function caption(part) {
  return part.audio?.fileName||part.notes?.slice(0,16).map(n=>n.lyric).join(' ')||part.track.name;
}
function partTitle(p){
  const label=caption(p)+' · '+seconds(p.from).toFixed(3)+' – '+seconds(p.to).toFixed(3)+' s';
  if(changing.value||!p.movable)return label+' · '+t(changing.value?'处理中，设置已锁定':'已锁定');
  return label+' · '+t('移动')+' ←↑↓→ · Ctrl+Alt '+t('独立复制');
}
const moveButtons=[
  ['ArrowLeft','片段左移','←'],['ArrowRight','片段右移','→'],
  ['ArrowUp','片段上移','↑'],['ArrowDown','片段下移','↓'],['copy','独立复制','⧉'],
];
// A moved audio clip takes its destination lane's key. For A+B → B+C, keeping
// the intersection on undo would leave B selected even though it now holds a
// different source. Tie the two transient selections to the same undo entry.
const moveSelections=new WeakMap();
watch(()=>{
  const history=studioHistory(props.song);
  return [history?.undo.at(-1),history?.redo.at(-1)];
},([undo,redo],[oldUndo,oldRedo])=>{
  const pick=redo&&redo===oldUndo?moveSelections.get(redo)?.before:
    undo&&undo===oldRedo?moveSelections.get(undo)?.after:null;
  if(pick&&pick.keys.every(key=>parts.value.byKey.has(key)))select(pick.id,pick.keys);
});
function apply(plan,anchor,focus=false){
  if(!plan?.changed||changing.value)return;
  const keys=commitParts(singer,parts.value,plan,newNoteId);
  const key=keys[plan.keys.indexOf(anchor)],part=parts.value.byKey.get(key);
  if(!part)return;
  select(part.track.id,keys);
  const entry=studioHistory(props.song)?.undo.at(-1);
  if(entry?.kind==='vocal')moveSelections.set(entry,{
    before:{id:plan.items.get(anchor).source.track.id,keys:[...plan.keys]},
    after:{id:part.track.id,keys},
  });
  if(!focus)return;
  nextTick(()=>{
    const el=viewport.value;
    if(!el)return;
    const button=[...el.querySelectorAll('button.part')].find(b=>b.dataset.key===key);
    if(!button)return;
    const top=button.closest('.lane').offsetTop-el.offsetTop;
    if(top<el.scrollTop)el.scrollTop=top;
    else if(top+laneHeight.value>el.scrollTop+el.clientHeight)el.scrollTop=top+laneHeight.value-el.clientHeight;
    const x=px(part.from),right=el.clientWidth-props.head;
    if(x<0||x>=right)emit('pan',(x-12)/props.zoom);
    button.focus({preventScroll:true});
  });
}
function stepPlan(p,key,fine=false){
  if(!p||changing.value||!p.movable)return null;
  const keys=group.value.includes(p.key)?group.value:[p.key];
  const step=(fine||!props.snap?1:Math.max(1,props.gridTicks))/props.song.tpb;
  let delta=key==='ArrowLeft'?-step:key==='ArrowRight'?step:0;
  const rows=key==='ArrowUp'?-1:key==='ArrowDown'?1:0;
  if(key==='copy'){
    const range=keys.map(k=>parts.value.byKey.get(k));
    if(range.some(x=>!x))return null;
    delta=Math.max(...range.map(x=>x.to))-Math.min(...range.map(x=>x.from));
  }
  return partPlan(parts.value,keys,delta,rows,key==='copy');
}
function movePart(part,key,fine=false,focus=false){
  if(gesture.active||headGesture.active)return;
  if(!part.movable||group.value.includes(part.key)&&lockedSelection.value)
    return app.toast(t('已锁定'),'warn');
  const plan=stepPlan(part,key,fine);
  if(!plan?.changed)return blocked();
  apply(plan,part.key,focus);
}
function partKey(event,part){
  if(event.isComposing||event.defaultPrevented)return;
  const mod=event.ctrlKey||event.metaKey;
  const key=mod&&event.key.toLowerCase()==='d'?'copy':event.key;
  if(key==='Escape'){
    if(!group.value.length)return;
    event.preventDefault();event.stopPropagation();
    return select('');
  }
  if(!moveButtons.some(([id])=>id===key)||(mod&&key!=='copy'))return;
  event.preventDefault();event.stopPropagation();
  if(key==='copy'&&event.repeat)return;
  movePart(part,key,event.altKey,true);
}
function editVoice(field,event){
  const p=activePart.value,n=event.target.valueAsNumber;
  if(!p||p.audio)return;
  const old=field==='from'?p.from:p.to-p.from;
  event.target.value=Number(old.toFixed(4));
  if(!Number.isFinite(n)||changing.value||!p.movable)return;
  const plan=field==='from'?partPlan(parts.value,[p.key],n-p.from):
    partPlan(parts.value,[p.key],p.from+n,0,false,'to');
  if(!plan)return blocked();
  apply(plan,p.key);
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
function clearDrag(rollback) {
  cancelAnimationFrame(animation);
  animation=lastFrame=0;
  draft.value=null;
  if (rollback?.moved && viewport.value && props.song===rollback.payload.song) {
    viewport.value.scrollTop=rollback.payload.top;
    emit('pan',rollback.payload.scroll-props.scrollX);
  }
  emit('interacting',false);
}
function rowsAt(s) {
  const el=viewport.value,box=el.getBoundingClientRect();
  if(s.x<box.left+props.head||s.x>=box.left+el.clientWidth||s.y<box.top||s.y>=box.top+el.clientHeight)return null;
  const row=Math.floor((s.y-box.top+el.scrollTop)/s.payload.height);
  if(!lanes.value[row]||(s.payload.edge&&row!==s.payload.row))return null;
  return row-s.payload.row;
}
function preview(s) {
  const d=s.payload, rows=rowsAt(s), tpb=props.song.tpb;
  const beats=(props.scrollX-d.scroll+s.dx/props.zoom)/tpb, step=props.gridTicks/tpb;
  let target=d.anchor+beats;
  if(props.snap&&!d.free&&step>0&&!d.edge.startsWith('fade')&&Math.abs(beats)>1e-6)
    target=Math.round(target/step)*step;
  const plan=rows===null?null:partPlan(parts.value,d.ids,d.edge?target:target-d.anchor,rows,d.copy,d.edge);
  s.root.style.cursor=!plan?'not-allowed':d.edge?'ew-resize':d.copy?'copy':'grabbing';
  const ghosts=new Map();
  let text=t(d.ids.some(key=>!parts.value.byKey.get(key)?.movable)?'已锁定':'无法放置到此轨道');
  if(plan)for(const [key,item] of plan.items){
    const {source,from,to,audio}=item;
    const id=item.target.id;
    if(!ghosts.has(id))ghosts.set(id,[]);
    ghosts.get(id).push({...item,key,label:caption(source),curve:audio&&envelope(audio)});
    if(key!==d.key)continue;
    const label=d.edge?(audio?fields.find(row=>row[0]===d.edge)[1]:'时长'):d.copy?'独立复制':'移动';
    text=t(label)+' · '+(d.edge&&audio?Math.round(audio[d.edge])+' ms · ':'')+
      seconds(from).toFixed(3)+' – '+seconds(to).toFixed(3)+' s';
    if(plan.items.size>1)text+=' × '+plan.items.size;
  }
  draft.value={ghosts,moves:plan,text,ids:d.ids,copy:d.copy};
}
function scrollEdge(now) {
  animation=0;
  const s=gesture.state, el=viewport.value;
  if (!s?.moved || !el) return;
  const box=el.getBoundingClientRect(), left=box.left+props.head,right=box.left+el.clientWidth,bottom=box.top+el.clientHeight;
  if(s.x<left||s.x>=right||s.y<box.top||s.y>=bottom)return;
  const speed=(v,a,b)=>Math.max(0,1-(b-v)/24)-Math.max(0,1-(v-a)/24);
  const dt=lastFrame?Math.min(36,now-lastFrame):16;
  lastFrame=now;
  let h=speed(s.x,left,right), v=s.payload.edge ? 0 : speed(s.y,box.top,bottom);
  if (!h && !v) return;
  if (h) emit('pan',h*.5*dt/props.zoom);
  if (v) el.scrollTop+=v*.4*dt;
  preview(s);
  animation=requestAnimationFrame(scrollEdge);
}

const gesture=pointerDrag({
  start(e,s) {
    const key=s.root.dataset.key,part=parts.value.byKey.get(key);
    if(changing.value||!part?.movable)return false;
    const {row,track:tr}=part;
    const mod=e.ctrlKey||e.metaKey, copy=mod && e.altKey;
    const edge=copy?'':e.target.dataset.edge||'';
    const handles=tr.audio?audioHandles(tr.audio,clock):{start:part.from,from:part.from,to:part.to};
    const anchor=handles[edge==='skip'?'start':edge==='trim'?'end':edge||'start'];
    const additive=(mod || e.shiftKey) && !copy;
    const ids=edge?[key]:group.value.includes(key)?[...group.value]:additive?[...group.value,key]:[key];
    emit('interacting',true);
    return {key,tr,row,ids,copy,edge,anchor,scroll:props.scrollX,top:viewport.value.scrollTop,song:props.song,revision:singer.histRev,
            height:s.root.closest('.lane').getBoundingClientRect().height,free:!copy&&(mod||e.altKey)};
  },
  move(e,s) {
    if (s.payload.revision!==singer.histRev || changing.value) return gesture.cancel('history');
    preview(s);
    if (!animation) animation=requestAnimationFrame(scrollEdge);
  },
  cancel(reason,s){s.root.style.cursor='';clearDrag(reason==='route'?null:s);},
  tap(e,s){clearDrag();pick(e,s.payload.tr.id,s.payload.key);},
  commit(e,s) {
    const d=s.payload;
    preview(s);
    s.root.style.cursor='';
    const next=draft.value.moves;
    if (!next || d.revision!==singer.histRev || changing.value) return clearDrag(s);
    clearDrag();
    apply(next,d.key);
  },
});
function cancel(){
  gesture.cancel('route');headGesture.cancel('route');boundary.cancel('route');renaming.value='';
}
function wheel(e) {
  if (gesture.active || headGesture.active || gainActive.value || boundary.active) e.preventDefault();
  else if(e.ctrlKey || e.metaKey || e.shiftKey || Math.abs(e.deltaX)>Math.abs(e.deltaY)) emit('wheelTimeline',e);
}
watch(()=>props.song,()=>{cancel();select('');});
watch(()=>[singer.histRev,props.zoom,props.head,props.rowHeight,changing.value],()=>{
  gesture.cancel('history');headGesture.cancel('history');
});
watch(parts,model=>{
  const keys=group.value.filter(k=>model.byKey.has(k));
  if(keys.length!==group.value.length||!model.lanes.some(tr=>tr.id===selected.value))
    select(model.byKey.get(keys.at(-1))?.track.id||'',keys);
});
onBeforeUnmount(cancel);
onDeactivated(cancel);
function patch(field,event) {
  const tr=track.value,a=tr?.audio;
  const x=event.target.valueAsNumber;
  if(!movableAudio(tr) || changing.value || !Number.isFinite(x)) {
    event.target.value=inspected.value?.[field]||0;
    return;
  }
  if (field==='fadeIn' || field==='fadeOut') {
    const patch=audioFadePatch(a,field,x);
    event.target.value=patch[field];
    if (patch[field]!==inspected.value[field]) singer.editAudioParts([{id:tr.id,to:tr.id,patch}]);
    return;
  }
  const max=field==='startBeat' ? 1000000 : field==='gainDb' ? 24 :
    field==='skip' ? a.durationMs-a.trim-1 : a.durationMs-a.skip-1;
  const next=Math.max(field==='gainDb'?-60:0,Math.min(max,x));
  event.target.value=next;
  if (next===(a[field]||0)) return;
  if(field==='gainDb') return singer.patchAudio(tr.id,{gainDb:next});
  const patch={[field]:next};
  if(field==='skip'||field==='trim') Object.assign(patch,audioFades({...a,...patch}));
  singer.editAudioParts([{id:tr.id,to:tr.id,patch}]);
}
function mute(tr) {
  if(changing.value)return;
  if (tr.audio) singer.patchAudio(tr.id,{muted:!(tr.muted || tr.audio.muted)});
  else {singer.pushUndo();singer.patchTrack(tr.id,{muted:!tr.muted});}
}
function limitFade(){
  fade.value=Math.max(0,Math.min(5000,Number(fade.value)||0));
}
function split() {
  const tr=track.value,a=tr?.audio;
  if(changing.value||!movableAudio(tr))return;
  limitFade();
  const beat=props.playTick/props.song.tpb;
  const pos=(seconds(beat)-seconds(a.startBeat||0))*1000,length=audioLength(a);
  if(!Number.isFinite(pos)||pos<10||pos>=length-10)return app.toast(t('请将播放头放在音频片段内部'),'warn');
  // The head retains its fade-in, the tail its fade-out. If either envelope
  // would overlap, the transport would shorten both fades on that clip.
  if(pos<(a.fadeIn||0)-1e-6||pos+Math.min(fade.value,length-pos)>length-(a.fadeOut||0)+1e-6)
    return app.toast(t('切分会覆盖已有淡入或淡出，请移动播放头或缩短交叉淡化。'),'warn');
  const id = singer.splitAudioAt(tr.id,beat,seconds,fade.value);
  if (!id) return app.toast(t('请将播放头放在音频片段内部'),'warn');
  select(id);
}
function open(tr) { singer.selectTrack(tr.id); app.setView('singer'); }
const frozenIds = computed(() => new Set(singer.tracks.map(t=>t.freezeOf).filter(Boolean)));
async function freeze() {
  const tr = track.value, revision = singer.histRev, project = singer.studio;
  if (changing.value || !tr || tr.locked || tr.kind !== 'voice' || !tr.notes.length || frozenIds.value.has(tr.id)) return;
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
  if (!source || changing.value || track.value.locked) return;
  singer.removeTrack(track.value.id);
  select(source);
  singer.selectTrack(source);
}
const fields = [['startBeat','起拍'],['skip','前裁切'],['trim','后裁切'],['fadeIn','淡入'],['fadeOut','淡出'],['gainDb','增益']];
</script>
<template>
  <section v-if="lanes.length" class="card parts" data-guide="studio-parts">
    <output v-if="draft" class="hint" :class="{invalid:!draft.moves}">{{draft.text}}</output>
    <output v-else-if="order" class="hint" :class="{invalid:order.to<0}">
      {{order.to<0?t('无法放置到此轨道'):t('拖动排序')+' · '+(order.from+1)+' → '+(order.to+1)}}
    </output>
    <div class="boundary" role="separator" tabindex="0" aria-orientation="horizontal" aria-controls="arrange-part-lanes"
      :aria-valuenow="panelSize" :aria-valuemin="minHeight" :aria-valuemax="panelMax"
      :aria-label="t('音频轨')+' / '+t('声部')+' · '+t('高度')" :title="t('高度')+' · ↑↓ · Home '+t('恢复默认')"
      @pointerdown="boundary.down" @keydown="resizeKey" @dblclick="emit('resizePanel',0)"></div>
    <div class="lanes" id="arrange-part-lanes" ref="viewport" :style="{height:panelSize+'px'}" @wheel="wheel">
      <div class="lane" v-for="(tr,i) in lanes" :key="tr.id" :style="{height:laneHeight+'px'}"
        :class="{picked:pickedLanes.has(tr.id),quiet:tr.muted||tr.audio?.muted,landing:order?.to===i}">
        <div class="head" :style="{width:head+'px'}">
          <input v-if="renaming===tr.id" class="rename" :aria-label="t('轨道名称')" maxlength="64" :value="tr.name"
            @keydown.enter="rename(tr,$event)" @keydown.esc="rename(tr,$event)" @blur="rename(tr,$event)" />
          <button v-else class="name" data-track-order :data-index="i" @click="pick($event,tr.id)" @dblclick="beginRename(tr)"
            :aria-keyshortcuts="changing||tr.locked?undefined:'F2 Alt+ArrowUp Alt+ArrowDown'" :aria-pressed="pickedLanes.has(tr.id)"
            :title="tr.name+' · '+(changing?t('处理中，设置已锁定'):tr.locked?t('轨道已锁定'):t('拖动排序 · Alt + ↑↓')+' · F2')"
            @keydown.f2.stop.prevent="beginRename(tr)" @keydown="headKey" @pointerdown="headGesture.down">
            <Icon :name="tr.kind==='voice'?'mic':'music'" :size="13"/>{{ tr.name }}
          </button>
          <button class="flag" :title="t('轨道属性')" :aria-label="t('轨道属性')" @click="open(tr)"><Icon name="edit" :size="13"/></button>
          <button class="flag" :disabled="changing" :title="t('静音')" :aria-pressed="!!(tr.muted||tr.audio?.muted)" @click="mute(tr)">M</button>
          <button class="flag" :disabled="changing" :title="t('独奏')" @click="singer.toggleSolo(tr.id)">S</button>
          <button class="flag" :disabled="changing" :aria-pressed="!!tr.locked" :title="t('锁定轨道')" :aria-label="t('锁定轨道')"
            @click="singer.setTrackLocked(tr.id,!tr.locked)"><Icon :name="tr.locked?'lock':'unlock'" :size="12"/></button>
        </div>
        <div class="strip" :style="{'--beat':song.tpb*zoom+'px',backgroundPositionX:-scrollX*zoom+'px'}">
          <button v-if="!parts.rows[i].length" class="btn sm" :class="{away:ghost(tr.id)}" @click="open(tr)">{{ t('空轨') }} · {{ t(tr.kind==='voice'?'调教':'添加音频') }}</button>
          <button v-for="part in parts.rows[i]" :key="part.key" class="part" :data-id="tr.id" :data-key="part.key"
            :class="{vocal:!tr.audio,locked:changing||!part.movable,away:!draft?.copy&&draft?.moves&&draft.ids.includes(part.key)}"
            :style="position(part)" :title="partTitle(part)" :aria-pressed="group.includes(part.key)"
            :aria-keyshortcuts="changing||!part.movable?undefined:'ArrowUp ArrowDown ArrowLeft ArrowRight Control+d Meta+d'"
            @pointerdown="gesture.down" @keydown="partKey($event,part)"
            @click="(changing||!part.movable||!$event.detail) && pick($event,tr.id,part.key)" @dblclick="open(tr)">
            <template v-if="tr.audio">
              <svg v-if="showWaves&&waves.get(tr.id)" class="wave" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path :d="waves.get(tr.id)"/></svg>
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline :points="curves.get(tr.id).points"/></svg>
              <template v-if="part.movable&&!changing">
                <span class="edge left" data-edge="skip" :title="t('前裁切')"></span>
                <span class="edge right" data-edge="trim" :title="t('后裁切')"></span>
                <span v-if="!curves.get(tr.id).short" class="knobs" :style="{'--a':curves.get(tr.id).p1+'%','--b':curves.get(tr.id).p2+'%'}">
                  <span class="fade start" data-edge="fadeIn" :title="t('淡入')"></span>
                  <span class="fade end" data-edge="fadeOut" :title="t('淡出')"></span>
                </span>
              </template>
            </template>
            <template v-else-if="part.movable&&!changing">
              <span class="edge left" data-edge="from" :title="t('起点')+' · '+t('时长')"></span>
              <span class="edge right" data-edge="to" :title="t('终点')+' · '+t('时长')"></span>
            </template>
            <span class="caption">{{caption(part)}}</span>
          </button>
          <ClipGain v-if="showGain&&tr.audio&&parts.rows[i].length&&!curves.get(tr.id).short&&!draft" :value="tr.audio.gainDb||0"
            :disabled="changing||!movableAudio(tr)" :revision="singer.histRev" :style="gainPosition(parts.rows[i][0])" :height="laneHeight"
            @change="changeGain(tr,$event)" @interacting="gainInteraction"/>
          <div v-for="item in ghost(tr.id)" :key="'ghost-'+item.key" class="part ghost" :style="position(item)">
            <svg v-if="showWaves&&item.audio" class="wave" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path :d="wavePath(item.audio)"/></svg>
            <svg v-if="item.curve" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline :points="item.curve.points"/></svg>
            <span class="caption">{{item.label}}</span>
          </div>
          <i :style="{left:(playTick-scrollX)*zoom+'px'}"></i>
        </div>
      </div>
    </div>
    <div class="inspect" v-if="track" ref="inspector">
      <button class="btn sm" @click="open(track)">{{ t('轨道属性') }}</button>
      <span v-if="changing||track.locked||lockedSelection" role="status">{{t(changing?'处理中，设置已锁定':'已锁定')}}</span>
      <button v-if="track.kind==='voice' && track.notes.length && !frozenIds.has(track.id)" class="btn sm" :disabled="changing||track.locked" @click="freeze">{{ t('冻结为音频') }}</button>
      <button v-if="track.freezeOf && lanes.some(src=>src.id===track.freezeOf)" class="btn sm" :disabled="changing||track.locked||lanes.some(src=>src.id===track.freezeOf&&src.locked)" @click="unfreeze">{{ t('解冻声部') }}</button>
      <template v-if="track.audio">
        <span v-if="showWaves&&!waves.get(track.id)" role="status">{{t(loadingWave(track.audio)?'正在读取波形':'暂无波形')}}</span>
        <button class="btn sm" v-if="audioPair" :disabled="changing||!crossfade?.changed"
          :title="t(crossfade?'交叉淡化':'请选择首尾部分重叠且淡化空间足够的两条音频片段')" @click="blendPair">
          {{t('交叉淡化')}} · {{crossfade?Math.round(crossfade.ms)+' ms':'—'}}
        </button>
        <label v-for="[field,label] in fields" :key="field">{{ t(label) }}
          <input type="number" :disabled="changing || !movableAudio(track)" :step="field==='startBeat' ? 0.25 : 1" :value="Number((inspected[field]||0).toFixed(3))" @change="patch(field,$event)" />
          {{ field==='gainDb'?'dB':field==='startBeat'?'': 'ms' }}
        </label>
        <label>{{ t('交叉淡化') }}<input type="number" min="0" max="5000" step="10" :disabled="changing||!movableAudio(track)" v-model.number="fade" @change="limitFade"/> ms</label>
        <button class="btn sm" :disabled="changing || !movableAudio(track)" @click="split">{{ t('在播放头切分') }}</button>
      </template>
      <template v-else-if="activePart&&group.length===1">
        <label>{{t('起拍')}}<input type="number" min="0" step="0.25" :value="Number(activePart.from.toFixed(4))"
          :disabled="changing||!activePart.movable" @change="editVoice('from',$event)"/></label>
        <label>{{t('时长')}}<input type="number" :min="activePart.minLength" step="0.25" :value="Number((activePart.to-activePart.from).toFixed(4))"
          :disabled="changing||!activePart.movable" @change="editVoice('duration',$event)"/></label>
      </template>
      <template v-if="activePart">
        <button v-for="[key,label,icon] in moveButtons" :key="key" class="btn sm" :title="t(label)" :aria-label="t(label)"
          :disabled="!stepPlan(activePart,key)?.changed" @click="movePart(activePart,key)">{{icon}}</button>
      </template>
      <button class="btn sm" :disabled="changing||!canUndo" @click="emit('history','undo')">{{ t('撤销') }}</button>
      <button class="btn sm" :disabled="changing||!canRedo" @click="emit('history','redo')">{{ t('重做') }}</button>
    </div>
  </section>
</template>
<style scoped>
.parts {position:relative;padding:0;flex:none;min-width:0;overflow:hidden}
.hint {position:absolute;top:1px;right:10px;z-index:3;padding:3px 7px;border-radius:var(--r-sm);background:var(--surface);color:var(--text);font-size:var(--fs-xs);pointer-events:none;font-variant-numeric:tabular-nums}
.hint.invalid {color:var(--t-err)}
.lanes {overflow:auto;scrollbar-width:thin}
.boundary {height:9px;cursor:ns-resize;touch-action:none;display:grid;place-items:center}
.boundary::after {content:'';width:54px;height:3px;border-radius:var(--r-pill);background:var(--muted)}
.boundary:hover::after,.boundary:focus-visible::after {background:var(--brand)}
.boundary:focus-visible {outline:2px solid var(--brand);outline-offset:-2px}
.lane,.head,.inspect,.name,.inspect label {display:flex;align-items:center;gap:var(--sp-1)}
.lane {height:42px;box-sizing:border-box;border-bottom:1px solid var(--hairline);gap:0}
.lane.landing {box-shadow:inset 0 0 0 2px var(--accent)}
.rename {width:100%;min-width:0;font:inherit;color:var(--text);background:var(--surface);border:var(--line)}
.name[data-track-order] {touch-action:none}
.name[aria-keyshortcuts] {cursor:grab}
.flag:disabled {opacity:.45;cursor:not-allowed}
.head {flex:none;padding-inline:6px;box-sizing:border-box}
.name,.flag {background:none;color:inherit;font-size:var(--fs-sm);border:0;cursor:pointer;min-width:0}
.name {flex:1;overflow:hidden;white-space:nowrap;height:32px}
.flag {border:1px solid var(--hairline);border-radius:var(--r-sm);width:23px;height:23px}
.picked,.flag:hover {background:color-mix(in srgb,var(--brand) 10%,transparent)}
.flag[aria-pressed=true] {color:var(--brand-coral)}
.strip {height:100%;position:relative;overflow:hidden;flex:1;background-image:linear-gradient(90deg,var(--hairline) 1px,transparent 1px);background-size:var(--beat) 100%}
.strip i {position:absolute;top:0;bottom:0;width:2px;background:var(--brand-coral);pointer-events:none}
.part {position:absolute;top:4px;height:33px;overflow:hidden;white-space:nowrap;text-align:left;border-radius:var(--r-sm);padding:0 8px;cursor:grab;touch-action:none;background:color-mix(in srgb,var(--tone,var(--brand)) 16%,transparent);border:1px solid var(--tone,var(--brand));color:var(--text);font-size:var(--fs-sm)}
.vocal {--tone:var(--brand-coral)}
.part[aria-pressed=true] {box-shadow:inset 0 0 0 1px var(--tone,var(--brand))}
.part.locked {cursor:not-allowed}
.part:focus-visible {outline:2px solid var(--text);outline-offset:-3px}
.quiet .part {opacity:.4}
/* A global button press scales from the centre. On a 1000px clip that displaces
   both trim handles by several grid units while the pointer stays stationary. */
.strip .part {display:flex;align-items:center;box-sizing:border-box;height:calc(100% - 8px);padding:0;user-select:none;min-width:0;
  scale:none !important;transition-property:background-color,color,border-color !important}
.part svg {position:absolute;inset:3px 0 0;width:100%;height:calc(100% - 4px);pointer-events:none}
.wave path {stroke:currentColor;stroke-width:1.5;vector-effect:non-scaling-stroke;opacity:.32;fill:none}
.part polyline {vector-effect:non-scaling-stroke;stroke:var(--brand);stroke-width:1.3px;fill:color-mix(in srgb,var(--brand) 10%,transparent)}
.part .caption {pointer-events:none;position:relative;padding:3px 10px 0;overflow:hidden;text-overflow:ellipsis}
.edge,.fade {position:absolute;z-index:1;cursor:ew-resize;touch-action:none}
.edge {top:30%;height:70%;width:min(8px,24%)}
.edge.left {left:0}
.edge.right {right:0}
.vocal .edge {top:0;height:100%}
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
