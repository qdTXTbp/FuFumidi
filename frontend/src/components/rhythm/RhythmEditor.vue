<script setup>
import { computed, ref, shallowRef, triggerRef, watch, onBeforeUnmount, onDeactivated } from 'vue';
import ChartTimeline from './ChartTimeline.vue';
import ChartTake from './ChartTake.vue';
import RhythmDialog from './RhythmDialog.vue';
import RhythmDevices from './RhythmDevices.vue';
import RhythmExport from './RhythmExport.vue';
import Icon from '../Icon.vue';
import { t } from '../../core/i18n.js';
import { rhythm } from './useRhythm.js';
import { MODES, LEVELS, DEVICES, clamp, noteName, barAt, clock } from '../../core/rhythm/score.js';
import { ACTIONS, CONDITIONS, CAMERA, ACTORS, SCENES, EFFECTS, adapt, settings } from '../../core/rhythm/chart.js';
import { laneCount, analyzeChart } from '../../core/rhythm/six.js';
import { ChartBook, review, inRange, STAGE, LOGIC, bindNote, moveItems, newAction, newCue, routes, traceBranch } from '../../core/rhythm/edit.js';
import { keyPreview } from '../../core/rhythm/key-preview.js';
import { levelOf } from '../../core/rhythm/difficulty.js';
import { save } from '../../core/rhythm/archive.js';
import { label, errorText } from '../../core/rhythm/labels.js';
import { describeMedia, checkParts } from '../../core/rhythm/package.js';

const r=rhythm();
const props=defineProps({draft:{type:Object,required:true}});
const original=props.draft;
const music=r.music;
const book=new ChartBook(original.chart);
const state=shallowRef(book);
const chart=computed(()=>state.value.chart),part=computed(()=>state.value.part);
const count=computed(()=>laneCount(chart.value));
const descriptions=computed(()=>({collision:t('同键重叠'),occupied:t('长按占键'),range:t('超出键位'),impossible:t('同时按键过多'),crossing:t('快速反向跨指')}));
function locate(v){gotoBar(v.bar);select([v.target]);}
function repair(v){locate(v);patch([{...v.target,lane:v.suggested}]);}
const report=computed(()=>analyzeChart({...chart.value,targets:part.value.targets},music));
const versionList=shallowRef(original.history||[]),assets=shallowRef(original.assets||[]);
const page=ref(clamp(original.bar||0,0,music.bars.length-1));
const length=ref(2),zoom=ref(1),grid=ref(2),cursor=ref(music.bars[page.value].at),scope=ref('');
const action=ref('tap'),stage=ref('scene'),logic=ref('branch'),track=ref(-1);
const selected=shallowRef([]),clip=shallowRef([]),taking=ref(false),deviceBox=ref(false);
const override=ref(''),newDevice=ref(''),newLevel=ref(''),variantOpen=ref(false),saving=ref(''),error=ref('');
const loop=ref(false),showExport=ref(false),start=ref(0),end=ref(0),mediaFile=ref(null);
const previewLayer=ref('all'),newEmpty=ref(false),previewSkin=ref(''),listIndex=ref(0);
const last=computed(()=>Math.min(page.value+length.value-1,music.bars.length-1));
const from=computed(()=>music.bars[page.value].at);
const to=computed(()=>Math.min(music.length,music.bars[last.value].end));
const firstItem=computed(()=>selected.value[0]);
const paths=computed(()=>routes(part.value));
const activeVariant=computed(()=>part.value!==chart.value?part.value:null);
const check=computed(()=>review(chart.value,music,r.o));
const onPage=computed(()=>[...inRange(part.value.targets,from.value,to.value),...inRange(part.value.events,from.value,to.value+1)].sort((a,b)=>a.at-b.at));
const forks=computed(()=>part.value.events.filter(e=>e.type==='branch'));
const propsFor=computed(()=>({
  mode:MODES,camera:CAMERA,effect:EFFECTS,actor:ACTORS,scene:SCENES,ensemble:['all',...music.stems.map(s=>String(s.track))],
  backdrop:['',...assets.value.filter(a=>a.role!=='sample').map(a=>a.hash)]
}));
function caption(id){
  if(id==='')return t('内置舞台');
  return assets.value.find(a=>a.hash===id)?.name||label(id);
}
function variantName(x){return [x.device&&label(x.device),x.level&&label(x.level)].filter(Boolean).join(' · ');}
function gotoBar(i,span=length.value){
  page.value=clamp(i,0,music.bars.length-1);
  length.value=clamp(span,1,8);
  cursor.value=from.value;selected.value=[];start.value=end.value=0;listIndex.value=0;
  persist();
}
const sounds=keyPreview(r,e=>{error.value=errorText(e);});
let pending=0,serial=0;
if(r.unsaved.has(original.id))saving.value=t('尚未保存');
function persist(immediate=false){
  const revision=++serial;
  clearTimeout(pending);pending=0;
  const snapshot=()=>({...original,chart:book.chart,assets:assets.value,history:versionList.value,bar:page.value,at:Date.now()});
  if(!immediate&&!r.performance.autoSave){
    r.updateDraft(snapshot());
    saving.value=t('尚未保存');
    return;
  }
  saving.value=t('正在保存');
  const write=()=>r.updateDraft(snapshot(),true).then(()=>{
    if(serial===revision)saving.value=t('已保存到本机');
  }).catch(e=>{
    error.value=errorText(e);
    if(serial===revision)saving.value=t('保存失败');
  });
  if(immediate)return write();
  pending=setTimeout(()=>{pending=0;write();},380);
}
watch(()=>r.performance.autoSave,()=>{
  if(pending||r.unsaved.has(original.id))persist();
});
watch(()=>r.performance.editorSound,enabled=>{if(!enabled)sounds.stop();});
function sync(items=[]){
  triggerRef(state);selected.value=items;error.value='';persist();
}
function editRoot(field,value){
  book.commit({...chart.value,[field]:value});sync(selected.value);
}
function select(items){selected.value=items;if(items.length)cursor.value=items[0].at;}
function patch(items,before=selected.value){book.replace(before,items);sync(items);}
function change(field,value){
  const first=firstItem.value;
  if(!first)return;
  patch(selected.value.map(v=>{
    if(field!=='route'&&!!first.type!==!!v.type)return v;
    if(first.type&&field!=='at'&&field!=='route'&&first.type!==v.type)return v;
    const x={...v,[field]:value};
    if(field==='condition')x.threshold=({miss:0,combo:4,lane:0})[value]??75;
    if(field==='lane')x.lane=clamp(Math.round(value),0,count.value-1);
    if(field==='pitch')x.pitch=clamp(Math.round(value),0,127);
    if(field==='end')x.end=clamp(Math.round(value),v.at+1,music.length);
    if(field==='kind')x.end=value==='hold'?newAction(music,v.at,v.lane,'hold',track.value).end:v.at;
    if(field==='at'){
      return moveItems([v],music,value-first.at,0,track.value,count.value)[0];
    }
    if(field==='ref'){
      delete x.ref;
      if(value<0){x.refs=[];x.extra=true;}
      else if(music.notes[value]){x.refs=[value];x.pitch=music.notes[value].pitch;x.extra=false;}
    }
    return x;
  }));
}
function insert(at,lane){
  const item=lane<count.value?newAction(music,at,lane,action.value,track.value):
    newCue(lane===count.value?stage.value:logic.value,at,{caption:t('下一乐句')});
  item.route=scope.value;cursor.value=at;patch([item],[]);
  if(r.performance.editorSound&&lane<count.value)sounds.play(lane);
}
function paste(){
  if(!clip.value.length)return;
  const origin=clip.value.reduce((v,x)=>Math.min(v,x.at),Infinity);
  patch(moveItems(clip.value,music,cursor.value-origin,0,track.value,count.value),[]);
}
function travel(back){book.travel(back);scope.value='';sync();}
function span(a,b){start.value=a;end.value=Math.min(music.length,Math.max(b,a+1));}
function version(){
  versionList.value=[{at:Date.now(),chart:chart.value,assets:assets.value},...versionList.value].slice(0,12);
  editRoot('version',chart.value.version+1);persist(true);
}
function recover(v){
  book.commit({...v.chart,version:chart.value.version+1},'');scope.value='';
  versionList.value=[{at:Date.now(),chart:book.undo.at(-1).chart,assets:assets.value},...versionList.value].slice(0,12);
  assets.value=v.assets;sync();persist(true);
}
function useTrialLevel(level){
  if(!level)return;
  // Legacy variant tags are retained on the chart for replay compatibility.
  r.o.level=String(levelOf(level));
  r.o.rawNotes=level==='original';
  r.o.adaptive=level==='adaptive'&&r.o.entry!=='ranked';
}
function variant(){
  try{
    book.variant(newDevice.value,newLevel.value,newEmpty.value);variantOpen.value=false;
    if(newDevice.value)r.o.device=newDevice.value;
    useTrialLevel(newLevel.value);
    sync();
  }catch{error.value=t('请选择设备或难度，且不要重复已有组合。');}
}
function switchVariant(id){
  book.id=id;scope.value='';selected.value=[];triggerRef(state);
  if(book.part.device)r.o.device=book.part.device;
  useTrialLevel(book.part.level);
}
function key(e){
  if(r.run||r.settingsPage||taking.value||e.isComposing)return;
  const meta=e.ctrlKey||e.metaKey;
  const field=['INPUT','SELECT','TEXTAREA'].includes(e.target.tagName);
  if(meta&&e.code==='KeyS'){
    e.preventDefault();
    // The title and numeric fields commit on change, which precedes blur.
    if(field){e.target.blur();e.target.focus({preventScroll:true});}
    persist(true);return;
  }
  if(field)return;
  if(meta&&e.code==='KeyZ')travel(!e.shiftKey);
  else if(meta&&e.code==='KeyY')travel(false);
  else if(meta&&e.code==='KeyC')clip.value=selected.value;
  else if(meta&&e.code==='KeyV')paste();
  else if(meta&&e.code==='KeyA')select(onPage.value);
  else if(['Delete','Backspace'].includes(e.code)&&selected.value.length)patch([]);
  else if(e.code==='Escape')select([]);
  else return;
  e.preventDefault();
}

async function addMedia(e){
  try{
    const files=Array.from(e.target.files||[]);e.target.value='';
    for(const file of files){
      const {info,data}=await describeMedia(file);
      if(assets.value.some(x=>x.hash===info.hash))continue;
      if(info.role==='sample'&&assets.value.some(a=>a.role==='sample')){
        error.value=t('每关使用一个采样。请先移除原采样再添加。');continue;
      }
      const all=checkParts([...assets.value,info]);
      await save('assets',info.hash,data);
      assets.value=all;persist();
    }
  }catch(e){error.value=errorText(e);}
}
function removeAsset(id){
  assets.value=assets.value.filter(x=>x.hash!==id);
  persist();
}
async function preview(auto=false,whole=false,fork=null,side=null){
  error.value='';
  const options=settings({...r.o,mode:chart.value.mode,entry:'free',hidden:false,auto,guide:true,loop:whole?false:loop.value,
    from:whole?0:end.value?start.value:from.value,to:whole?0:end.value||to.value});
  try{
    let play=chart.value;
    const decisions=fork?traceBranch(part.value.events,fork,side):override.value;
    if(fork||previewSkin.value==='raw'){
      options.level='original';
      play={...play,variants:[],targets:part.value.targets,events:part.value.events};
    }
    if(previewLayer.value!=='all'){
      const v=adapt(play,options);
      // Preserve route decisions even when hiding the other cue layers.
      const events=v.events.filter(e=>e.type==='branch'||(previewLayer.value==='stage'?STAGE.includes(e.type):previewLayer.value==='logic'&&LOGIC.includes(e.type)));
      play={...v,variants:[],events};
      options.level='original';
    }
    sounds.stop();
    if(r.performance.autoSave)await persist(true);
    await r.launch({preview:true,options,chart:play,assets:assets.value,override:decisions});
  }catch(e){error.value=errorText(e);}
}
function completed(notes){
  taking.value=false;
  if(notes.length)patch(notes,[]);
}
watch(()=>r.active,value=>{if(!value)taking.value=false;});
function flush(){taking.value=false;sounds.stop();if(pending)persist(r.performance.autoSave);}
onBeforeUnmount(flush);onDeactivated(flush);
</script>
<template>
  <section class="rh-editor rh-flow" @keydown.stop="key" tabindex="0">
    <div class="rh-row">
      <input :value="chart.title" class="re-title" maxlength="120" :aria-label="t('关卡名')" @change="editRoot('title',$event.target.value.trim())">
      <span class="rh-mono">v{{chart.version}}</span><small class="rh-hint">{{saving}}</small>
      <button class="rh-btn text rh-push" @click="r.settingsPage='editor'" :title="t('作谱设置')" :aria-label="t('作谱设置')" :disabled="taking"><Icon name="gear"/></button>
      <button class="rh-btn text" @click="persist(true)" :disabled="taking"><Icon name="save"/>{{t('保存')}}</button>
      <button class="rh-btn" @click="version" :disabled="taking">{{t('保存版本')}}</button>
      <button class="rh-btn soft" @click="showExport=true" :disabled="taking||check.issues.length>0"><Icon name="export"/>{{t('导出与投稿')}}</button>
    </div>
    <div v-if="error" role="alert" class="rh-feedback">{{error}}<button class="rh-btn text rh-push" @click="error=''">×</button></div>
    <details class="re-audit">
      <summary>{{t('制谱分析')}} · {{count}}K · {{t('最密一秒')}} {{report.peak}} · {{t('同时按键')}} {{report.chord}} · {{report.violations}} {{t('处建议')}}</summary>
      <div class="rh-row">
        <span v-for="(n,i) in report.load" :key="i" class="rh-hint">{{i<count/2?t('左手'):t('右手')}} {{i+1}} · {{n}}</span>
        <span>{{t('自动伴奏')}} {{report.backing}}%</span>
      </div>
      <div v-for="(v,i) in report.issues" :key="i" class="rh-row">
        <button class="rh-btn text" @click="locate(v)" :disabled="taking">{{t('小节')}} {{v.bar+1}} · {{clock(v.at)}} · {{descriptions[v.code]}}</button>
        <button v-if="v.suggested>=0&&!v.target.lock" class="rh-btn" @click="repair(v)" :disabled="taking">{{t('改到轨道')}} {{v.suggested+1}}</button>
      </div>
    </details>
    <div class="rh-row re-transport">
      <button class="rh-btn icon" :title="t('上一段')" :disabled="!page||taking" @click="gotoBar(page-length)"><Icon name="back"/></button>
      <label>{{t('小节')}} <input class="rh-num" type="number" :min="1" :max="music.bars.length" :value="page+1" :disabled="taking" @change="gotoBar((+$event.target.value||1)-1)"> / {{music.bars.length}}</label>
      <button class="rh-btn icon" :title="t('下一段')" :disabled="last>=music.bars.length-1||taking" @click="gotoBar(last+1)"><Icon name="forward"/></button>
      <label>{{t('显示')}} <select :value="length" :disabled="taking" @change="gotoBar(page,+$event.target.value)"><option v-for="v in [1,2,4,8]" :key="v">{{v}}</option></select></label>
      <label>{{t('吸附')}} <select v-model.number="grid"><option value="0">{{t('自由')}}</option><option v-for="v in [1,2,3,4,6,8,12,16]" :key="v" :value="v">1/{{v}} {{t('拍')}}</option></select></label>
      <label>{{t('缩放')}} <input type="range" min=".5" max="4" step=".25" v-model.number="zoom"></label>
      <button class="rh-btn text icon rh-push" :title="t('撤销')" :disabled="!state.undo.length||taking" @click="travel(true)"><Icon name="undo"/></button>
      <button class="rh-btn text icon" :title="t('重做')" :disabled="!state.redo.length||taking" @click="travel(false)"><Icon name="redo"/></button>
    </div>
    <div class="rh-row">
      <select :value="state.id" @change="switchVariant($event.target.value)" :aria-label="t('谱面版本')" :disabled="taking">
        <option value="">{{t('作者原版')}}</option><option v-for="v in chart.variants" :key="v.id" :value="v.id">{{variantName(v)}}</option>
      </select>
      <button class="rh-btn text" @click="variantOpen=true" :disabled="taking"><Icon name="plus" :size="13"/>{{t('专属谱')}}</button>
      <button class="rh-btn text" v-if="activeVariant" @click="book.removeVariant();sync()" :disabled="taking">{{t('移除此版')}}</button>
      <select class="rh-push" v-model="scope" :aria-label="t('显示路线')"><option value="">{{t('全部路线')}}</option><option v-for="s in paths" :key="s" :value="s">{{label(s)}}</option></select>
      <select v-model="track" :aria-label="t('对齐声部')"><option :value="-1">{{t('全部声部')}}</option><option v-for="s in music.stems" :key="s.track" :value="s.track">{{s.name||s.track+1}}</option></select>
    </div>
    <div class="rh-row">
      <label>{{t('动作')}} <select v-model="action"><option v-for="id in ACTIONS" :key="id" :value="id">{{label(id)}}</option></select></label>
      <label>{{t('演出')}} <select v-model="stage"><option v-for="id in STAGE" :key="id" :value="id">{{label(id)}}</option></select></label>
      <label>{{t('事件')}} <select v-model="logic"><option v-for="id in LOGIC" :key="id" :value="id">{{label(id)}}</option></select></label>
      <button class="rh-btn rh-push" @click="taking=true" :disabled="taking||!r.active"><Icon name="record" :size="14"/>{{t('敲击录入')}}</button>
    </div>
    <ChartTake v-if="taking&&r.active" :from="end?start:from" :to="end||to" :track="track" :grid="grid" :device="r.o.device" :chart="chart" @finish="completed" @cursor="cursor=$event"/>
    <ChartTimeline :count="count" :music="music" :part="part" :first="page" :last="last" :grid="grid" :zoom="zoom" :cursor="cursor" :selected="selected"
      :track="track" :recording="taking" :visibleRoute="scope" @insert="insert" @select="select" @move="patch" @span="span" @cursor="cursor=$event"/>
    <div class="rh-row rh-hint">
      <span class="rh-mono">{{clock(cursor)}} · {{cursor}} ms</span>
      <button v-if="end" class="rh-btn text" @click="start=end=0">{{start}}–{{end}} ms ×</button>
      <span>{{t('点击空格写入，拖动框选或移动，Shift 多选。')}}</span>
      <button class="rh-btn text rh-push" :disabled="!selected.length||taking" @click="patch(selected.map(x=>x.type?x:{...x,lane:count-1-x.lane}))">{{t('镜像')}}</button>
      <button class="rh-btn text icon" :title="t('复制')" :disabled="!selected.length" @click="clip=selected"><Icon name="copy"/></button>
      <button class="rh-btn text icon" :title="t('粘贴')" :disabled="!clip.length" @click="paste"><Icon name="paste"/></button>
      <button class="rh-btn text icon" :title="t('删除选中')" :disabled="!selected.length" @click="patch([])"><Icon name="trash"/></button>
    </div>

    <section class="rh-box re-inspector">
      <div class="rh-row">
        <b>{{t('属性')}} · {{selected.length}}</b>
        <select :aria-label="t('定位动作或事件')" :value="onPage.indexOf(firstItem)" @change="select(onPage[$event.target.value]?[onPage[$event.target.value]]:[])">
          <option :value="-1">{{t('定位动作或事件')}}</option>
          <option v-for="(v,k) in onPage.slice(0,1500)" :key="k" :value="k">{{v.at}} ms · {{label(v.kind||v.type)}} {{v.type?caption(v.value||v.yes):noteName(v.pitch)}} {{label(v.route)}}</option>
        </select>
        <template v-if="firstItem">
          <label>{{t('时间')}} <input class="rh-num time" type="number" min="0" :value="firstItem.at" @change="change('at',+$event.target.value)"> ms</label>
          <label>{{t('所属路线')}} <select :value="firstItem.route||''" @change="change('route',$event.target.value)">
            <option value="">{{t('公共')}}</option><option v-for="s in paths" :key="s" :value="s">{{label(s)}}</option>
          </select></label>
        </template>
      </div>
      <div class="rh-row" v-if="firstItem?.kind">
        <select :aria-label="t('动作')" :value="firstItem.kind" @change="change('kind',$event.target.value)"><option v-for="x in ACTIONS" :key="x" :value="x">{{label(x)}}</option></select>
        <label>{{t('轨道')}} <input type="number" min="1" :max="count" class="rh-num" :value="firstItem.lane+1" @change="change('lane',+$event.target.value-1)"></label>
        <label v-if="firstItem.kind==='hold'">{{t('结束时间')}} <input type="number" class="rh-num time" :value="firstItem.end" @change="change('end',+$event.target.value)"> ms</label>
        <label>{{t('音高')}} <input type="number" min="0" max="127" class="rh-num" :value="firstItem.pitch" @change="change('pitch',+$event.target.value)"> {{noteName(firstItem.pitch)}}</label>
        <label class="rh-check"><input type="checkbox" :checked="firstItem.lock" @change="change('lock',$event.target.checked)">{{t('锁定动作')}}</label>
        <label class="rh-check"><input type="checkbox" :checked="firstItem.optional" @change="change('optional',$event.target.checked)">{{t('允许简化')}}</label>
        <select v-if="selected.length===1" :value="firstItem.refs[0]??-1" :aria-label="t('关联原音')" @change="change('ref',+$event.target.value)">
          <option :value="-1">{{t('纯动作')}}</option>
          <option v-for="note in inRange(music.notes,Math.max(0,firstItem.at-350),firstItem.at+351).slice(0,128)" :key="music.notes.indexOf(note)" :value="music.notes.indexOf(note)">
            {{noteName(note.pitch)}} · {{note.at}} ms · {{note.track+1}}
          </option>
        </select>
        <button class="rh-btn text" @click="patch(selected.map(x=>x.type?x:bindNote(music,x,track)))">{{t('匹配附近原音')}}</button>
      </div>
      <div class="rh-row" v-else-if="firstItem?.type==='branch'">
        <label>{{t('条件')}} <select :value="firstItem.condition" @change="change('condition',$event.target.value)">
          <option v-for="x in CONDITIONS" :key="x" :value="x">{{label(x)}}</option></select>
        </label>
        <span>{{firstItem.condition==='lane'?'=':firstItem.condition==='miss'?'≤':'≥'}}</span>
        <input class="rh-num" type="number" :min="firstItem.condition==='lane'?1:0" :max="firstItem.condition==='lane'?count:['accuracy','last'].includes(firstItem.condition)?100:undefined" :value="firstItem.threshold+(firstItem.condition==='lane'?1:0)" :aria-label="t('阈值')"
          @change="change('threshold',+$event.target.value-(firstItem.condition==='lane'?1:0))">
        <span v-if="['accuracy','last'].includes(firstItem.condition)">%</span>
        <label>{{t('达成')}} → <input type="text" maxlength="48" :value="firstItem.yes" @change="change('yes',$event.target.value.trim())"></label>
        <label>{{t('否则')}} → <input type="text" maxlength="48" :value="firstItem.no" @change="change('no',$event.target.value.trim())"></label>
      </div>
      <div class="rh-row" v-else-if="firstItem?.type">
        <b>{{label(firstItem.type)}}</b>
        <select v-if="propsFor[firstItem.type]" :value="firstItem.value" @change="change('value',$event.target.value)">
          <option v-for="v in propsFor[firstItem.type]" :key="v" :value="v">{{firstItem.type==='ensemble'&&v!=='all'?(music.stems.find(s=>String(s.track)===v)?.name||v):caption(v)}}</option>
        </select>
        <input v-else type="text" maxlength="240" :value="firstItem.value" @change="change('value',$event.target.value)">
      </div>
      <p v-else class="rh-hint">{{t('从上方选择动作、演出或事件，再点对应轨道写入。点击 MIDI 行可设置粘贴位置。')}}</p>
    </section>
    <details class="rh-fold" v-if="forks.length">
      <summary>{{t('分支路线')}} <span>{{forks.length}}</span></summary>
      <div class="rh-flow">
        <div v-for="(fork,k) in forks" :key="k" class="rh-row">
          <button class="rh-btn text" @click="gotoBar(barAt(music,fork.at).i);select([fork])">{{clock(fork.at)}} · {{label(fork.route)||t('公共')}} → {{label(fork.condition)}} {{fork.threshold+(fork.condition==='lane'?1:0)}}</button>
          <button v-for="v in ['yes','no']" :key="v" class="rh-btn" @click="gotoBar(Math.max(0,barAt(music,fork.at).i-1),4);preview(true,false,fork,v)">
            {{v==='yes'?t('达成'):t('否则')}} → {{label(fork[v])}}
          </button>
        </div>
      </div>
    </details>
    <details class="rh-fold">
      <summary>{{t('关卡设置与演出素材')}} <span>{{label(chart.mode)}} · {{chart.goal}}% · {{assets.length}}</span></summary>
      <div class="rh-flow">
        <div class="rh-row">
          <label>{{t('玩法')}} <select :value="chart.mode" @change="editRoot('mode',$event.target.value)"><option v-for="id in MODES" :key="id" :value="id">{{label(id)}}</option></select></label>
          <label>{{t('舞台')}} <select :value="chart.scene" @change="editRoot('scene',$event.target.value)"><option v-for="id in SCENES" :key="id" :value="id">{{label(id)}}</option></select></label>
          <label>{{t('过关准确率')}} <input class="rh-num" type="number" min="1" max="100" :value="chart.goal" @change="editRoot('goal',+$event.target.value)"> %</label>
          <label>{{t('谱师')}} <input type="text" maxlength="96" :value="chart.author" @change="editRoot('author',$event.target.value)"></label>
        </div>
        <label class="rh-field">{{t('目标说明')}} <input type="text" maxlength="240" :value="chart.description" @change="editRoot('description',$event.target.value)"></label>
        <input ref="mediaFile" type="file" hidden multiple accept=".png,.webp,.jpg,.jpeg,.mp4,.webm,.wav,.mp3" @change="addMedia">
        <div class="rh-row">
          <button class="rh-btn" @click="mediaFile.click()"><Icon name="plus"/>{{t('添加背景、视频或采样')}}</button>
          <span class="rh-hint">{{t('背景按事件切换。真实演奏使用一个采样，基准音为 C4。')}}</span>
        </div>
        <div class="rh-row" v-for="a in assets" :key="a.hash"><span>{{label(a.role)}} · {{a.name}}</span>
          <button class="rh-btn text rh-push" @click="removeAsset(a.hash)">{{t('移除')}}</button>
        </div>
      </div>
    </details>

    <div v-if="versionList.length" class="rh-row">
      <label>{{t('版本历史')}} <select v-model="listIndex"><option v-for="(v,i) in versionList" :key="i" :value="i">v{{v.chart.version}} · {{new Date(v.at).toLocaleString()}}</option></select></label>
      <button class="rh-btn" @click="recover(versionList[listIndex])">{{t('恢复为新版')}}</button>
    </div>
    <div class="rh-feedback" role="status" v-if="check.issues.length||check.failures.length">
      <span v-for="code in check.issues" :key="code">{{label(code)}}</span>
      <span v-for="v in check.failures" :key="v.code">{{t('小节')}} {{v.bar}} · {{label(v.code)}}</span>
    </div>
    <div class="rh-row re-transport">
      <select v-model="previewLayer" :aria-label="t('预览轨道')">
        <option value="all">{{t('全部轨道')}}</option><option value="notes">{{t('动作')}}</option>
        <option value="stage">{{t('演出')}}</option><option value="logic">{{t('事件')}}</option>
      </select>
      <select v-model="previewSkin" :aria-label="t('试玩谱面')">
        <option value="">{{t('按设备适配')}}</option><option value="raw">{{t('当前编辑版')}}</option>
      </select>
      <button class="rh-btn" @click="deviceBox=true">{{label(r.o.device)}}</button>
      <select :value="r.o.level" @change="useTrialLevel($event.target.value)" :disabled="previewSkin==='raw'" :aria-label="t('试玩难度')">
        <option v-for="d in LEVELS" :key="d" :value="d">{{label(d)}}</option>
      </select>
      <select v-if="forks.length" v-model="override" :aria-label="t('路线预览')">
        <option value="">{{t('按表现分支')}}</option><option value="yes">{{t('强制达成')}}</option><option value="no">{{t('强制未达成')}}</option>
      </select>
      <label class="rh-check"><input type="checkbox" v-model="loop">{{t('循环')}}</label>
      <button class="rh-btn text rh-push" :disabled="taking" @click="preview(true)"><Icon name="eye"/>{{t('演示')}}</button>
      <button class="rh-btn primary" :disabled="taking" @click="preview()"><Icon name="play"/>{{end?t('选区试玩'):t('本段试玩')}}</button>
      <button class="rh-btn" :disabled="taking" @click="preview(false,true)">{{t('全曲试玩')}}</button>
    </div>
    <RhythmDevices v-if="deviceBox&&r.active" @close="deviceBox=false"/>
    <RhythmDialog :title="t('新建设备或难度专属谱')" v-if="variantOpen&&r.active" @close="variantOpen=false">
      <label class="rh-field">{{t('输入设备')}}<select v-model="newDevice"><option value="">{{t('全部设备')}}</option><option v-for="v in DEVICES" :key="v" :value="v">{{label(v)}}</option></select></label>
      <label class="rh-field">{{t('难度')}}<select v-model="newLevel"><option value="">{{t('全部难度')}}</option><option v-for="v in LEVELS" :key="v" :value="v">{{label(v)}}</option></select></label>
      <label class="rh-check"><input type="checkbox" v-model="newEmpty">{{t('从空白开始')}}</label>
      <p v-if="error">{{error}}</p>
      <button class="rh-btn primary" @click="variant">{{t('创建专属谱')}}</button>
    </RhythmDialog>
    <RhythmExport v-if="showExport&&r.active" :chart="chart" :music="music" :assets="assets" :id="original.id" @close="showExport=false"/>
  </section>
</template>
