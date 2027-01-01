<script setup>
import {computed,onBeforeUnmount,onMounted,ref,shallowRef,watch} from 'vue';
import {useAppStore} from '../../stores/app';
import {useCreationStore,cleanTitle} from '../../stores/creation.js';
import {clock,lastTick,measures,toMidi} from '../../core/creation/document.js';
import {snapshot} from '../../core/creation/render.js';
import {lockTrack} from '../../core/creation/arrangement.js';
import {decodeAsset,wavePeaks,gapIssues,Listening} from '../../core/creation/listening.js';
import {addNote,noteIssues} from '../../core/creation/review.js';
import {explanation,labels,seconds} from '../../core/creation/labels.js';
import {encodeMidi} from '../../core/midi.js';
import {t} from '../../core/i18n.js';
import {guideActions} from '../../core/guide_actions.js';
import {pointerDrag} from '../../core/direct-manipulation.js';
import Icon from '../Icon.vue';
import CreationRoll from './CreationRoll.vue';
import ReviewInspector from './ReviewInspector.vue';
import MusicInspector from './MusicInspector.vue';
import VersionsPanel from './VersionsPanel.vue';
import AssetsPanel from './AssetsPanel.vue';
import './desk.css';
const emit=defineEmits(['route']);
const c=useCreationStore(),app=useAppStore(),names=computed(labels);
const root=ref(),file=ref(),audio=shallowRef(null),peaks=shallowRef(null),threshold=ref(.65);
const loadingAudio=ref(false),playing=ref(false),preparing=ref(false),mode=ref('midi'),loop=ref(false);
const tabs=[['review','target'],['tempo','metro'],['arrange','arrange'],['expression','cclane'],['versions','clock'],['assets','layers'],['publish','export'],['recipes','task']];
const notes=computed(()=>c.doc?noteIssues(c.doc,{threshold:threshold.value}):[]);
const gaps=computed(()=>gapIssues(peaks.value,audio.value?.duration,notes.value));
const duration=computed(()=>c.doc?clock(c.timeline).sec(lastTick(c.timeline)):0);
const nVersion=computed(()=>c.project?c.project.versions.indexOf(c.version)+1:0);
const running=computed(()=>preparing.value||playing.value);
const viewWidth=ref(1200),blend=ref(50),solo=ref(null),popup=ref(false);
const inspector=computed(()=>viewWidth.value<680?popup.value:c.right);
function setInspector(open){
  if(viewWidth.value<680)popup.value=open;
  else c.right=open;
}
watch([()=>c.project?.id,()=>viewWidth.value<680],()=>{popup.value=false;});
function soloTrack(id){
  if(!id)return;
  const original=solo.value?.muted||c.muted;
  if(solo.value?.id===id){
    c.muted=original;solo.value=null;
  }else{
    solo.value={id,muted:original};
    c.muted=c.available.filter(t=>t.id!==id).map(t=>t.id);
  }
  if(running.value)play();
}
watch(()=>c.project?.id,()=>{solo.value=null;});
let waveTicket=0,transport=0,observer,layoutTimer;
let onAudition=null;
const listen=new Listening(sec=>{c.playhead=sec;onAudition?.(sec);},(end,more)=>{
  onAudition=null;
  c.playhead=end;playing.value=false;
  if(more)play(end);
});
function stop(){
  onAudition=null;transport++;playing.value=false;preparing.value=false;listen.stop();
}
async function play(at=c.playhead){
  if(!c.doc)return;
  const ticket=++transport,project=c.project?.id,report=guideActions.observe('create.listen');
  onAudition=null;
  if(app.playing)await app.togglePlay();
  preparing.value=true;playing.value=false;
  try{
    const region=c.region;
    const from=at>=region.from&&at<region.to-.001?at:region.from;
    await listen.play(c.preview?.doc||c.doc,{region,muted:c.muted,audio:audio.value,mode:mode.value,from,loop:loop.value,blend:blend.value/100});
    if(ticket!==transport)return;
    playing.value=true;
    if(report){
      const heard=new Set();
      onAudition=sec=>{
        const side=mode.value;
        // A selected option, suspended clock or missing stream is not an audition.
        if(transport!==ticket||project!==c.project?.id||heard.has(side)||sec<from+.04||
          (side!=='source'&&side!=='midi')||listen.ctx?.state!=='running'||
          !listen.gains[side==='source'?0:1]||side==='source'&&!(sec<audio.value?.duration))return;
        heard.add(side);
        if(report(project,{from:region.from,to:region.to,mode:side}))onAudition=null;
      };
    }
  }catch(e){if(ticket===transport&&e.message!=='canceled')c.error=e.message;}
  finally{if(ticket===transport)preparing.value=false;}
}
function seek(sec){
  const resume=running.value;
  stop();
  c.playhead=Math.max(0,Math.min(duration.value,sec));
  if(c.playhead<c.region.from||c.playhead>c.region.to){c.startBar=1;c.endBar=0;}
  if(resume)play();
}
function choose(id){
  const i=notes.value.find(n=>n.id===id);
  if(!i)return;
  if(c.track&&c.track!==i.track)c.track=i.track;
  c.focus=id;seek(i.sec);c.panel='review';setInspector(true);
}
async function insert({start,midi}={}){
  if(!c.current)return;
  const onset=start??clock(c.doc).tick(c.playhead),track=c.current.id;
  const next=await c.edit(d=>addNote(d,track,{start:onset,end:onset+Math.max(1,Math.round(d.tpb/2)),vel:84,midi:midi??60}),t('添加音符'),'add');
  if(next){
    const found=c.doc.tracks.find(tr=>tr.id===track).notes.findLast(n=>n.start===onset&&n.manual);
    if(found)choose(found.id);
  }
}
function bars(first,last){
  stop();c.setBars(first,last);
}
function focusBar(){
  const map=measures(c.doc);
  const n=map.indexAt(clock(c.doc).tick(c.playhead))+1;
  bars(n,Math.min(c.nBars,n+3));
}
function toggle(){
  if(running.value)stop();else play();
}
function mute(id){
  if(solo.value)c.muted=solo.value.muted;
  solo.value=null;
  c.muted=c.muted.includes(id)?c.muted.filter(k=>k!==id):[...c.muted,id];
  if(running.value)play();
}
function switchPane(key){
  if(key==='publish'||key==='recipes'){render(key);return;}
  c.panel=key;setInspector(true);
}
const grips={
  left:{prop:'sideWidth',min:150,max:340,initial:198,sign:1,ratio:.24},
  right:{prop:'width',min:228,max:486,initial:286,sign:-1,ratio:.35},
};
const sizeMax=g=>Math.min(g.max,Math.floor(viewWidth.value*g.ratio));
const sizeNow=g=>Math.min(c[g.prop],sizeMax(g));
function setSize(g,n){c[g.prop]=Math.max(g.min,Math.min(sizeMax(g),n));}
function gripKey(e,g){
  if(resize.active)return;
  const step=e.shiftKey?32:8;
  if(e.key==='ArrowLeft'||e.key==='ArrowRight')setSize(g,sizeNow(g)+(e.key==='ArrowLeft'?-step:step)*g.sign);
  else if(e.key==='Home'||e.key==='End')setSize(g,e.key==='Home'?g.min:g.max);
  else if(e.key==='Enter')setSize(g,g.initial);
  else return;
  e.preventDefault();e.stopPropagation();
}
const resize=pointerDrag({
  start(e){
    const g=grips[e.currentTarget.dataset.grip];
    return {g,size:sizeNow(g),original:c[g.prop]};
  },
  move(e,{payload:{g,size},dx}){setSize(g,size+dx*g.sign);},
  cancel(reason,{payload:{g,original}}){c[g.prop]=original;},
  commit(){c.saveLayout();},
});
async function loadAudio(){
  const ticket=++waveTicket;
  stop();c.sourceSeconds=0;audio.value=null;peaks.value=null;mode.value='midi';
  const asset=c.audio;
  if(!asset){loadingAudio.value=false;return;}
  loadingAudio.value=true;
  try{
    const buffer=await decodeAsset(asset,undefined,c.project?.versions.find(v=>v.report?.sampleRate)?.report.sampleRate);
    if(ticket!==waveTicket)return;
    c.sourceSeconds=buffer.duration;audio.value=buffer;peaks.value=wavePeaks(buffer,Math.min(256000,Math.max(4096,Math.ceil(buffer.duration*75))));
  }catch(e){if(ticket===waveTicket)c.error=e.name==='EncodingError'?'invalidClip':e.message;}
  finally{if(ticket===waveTicket)loadingAudio.value=false;}
}
function fromCurrent(){stop();c.fromCurrent(app.currentSong);}
async function sample(){
  const tracks=[{name:'MIDI',ch:0,program:0,events:[],ccs:[],
    notes:Array.from({length:16},(_,i)=>({start:i*480+(i===7?52:0),end:i*480+300,midi:60+i%4*2,vel:40+i%4*20,ch:0}))}];
  await c.create({bytes:encodeMidi(tracks,{division:480}),name:t('力度练习')+'.mid',engine:'MIDI'});
}
async function openFile(e){
  const value=e.target.files[0];e.target.value='';
  if(!value)return;
  if(/\.fuflow$/i.test(value.name))return c.openPack(value);
  if(value.size>64*1024**2){c.error='tooLarge';return;}
  try{
    const bytes=new Uint8Array(await value.arrayBuffer());
    await c.create({name:value.name,bytes,path:window.fuBridge?.pathForFile?.(value)||'',engine:'MIDI'});
  }catch(e){c.error=e.message;}
}
async function send(){
  stop();
  const bytes=toMidi(c.doc);
  const title=cleanTitle(c.project.name)+'-v'+nVersion.value;
  try{
    const ok=await app.importFiles([{name:title+'.mid',bytes}]);
    if(ok===false)return;
    await c.saveLayout();app.setView('edit');
  }catch(e){c.error=e.message;}
}
function render(tab='single'){
  stop();
  if(c.producing){emit('route','convert');return;}
  c.renderTab=tab;
  c.renderSelection=snapshot(c.project,c.doc,c.region,c.muted);
  emit('route','convert');
}
function shortcut(e){
  if(resize.active||root.value?.querySelector('[data-dragging="true"]'))return;
  if(e.defaultPrevented||e.altKey||e.isComposing||e.target.closest?.('input,select,textarea,[contenteditable="true"]'))return;
  const key=e.key.toLowerCase(),command=e.metaKey||e.ctrlKey;
  if(!command&&e.key==='Escape'){if(popup.value)popup.value=false;else if(running.value)stop();else if(c.preview)c.preview=null;else c.opened=false;}
  else if(command&&key==='s'&&c.project)c.savePack();
  else if(command&&['z','y'].includes(key)&&c.project){
    const undo=key==='z'&&!e.shiftKey;
    if(undo?c.version?.parent:c.project.redo.length)c.history(undo?'undo':'redo');
  }else if(!command&&e.code==='Space'&&!e.target.closest?.('button')&&c.doc)toggle();
  else return;
  e.preventDefault();e.stopPropagation();
}
watch([()=>c.audio?.id,()=>c.audio?.sha256,()=>c.audio?.embedded],loadAudio,{immediate:true});
watch([()=>c.doc,()=>c.preview],()=>{if(running.value)stop();},{flush:'sync'});
watch([()=>c.project?.id,()=>c.doc],()=>{if(c.doc&&c.playhead>duration.value)c.playhead=c.region.from;});
watch([mode,blend],([value,amount])=>listen.mix(value,amount/100));
watch(loop,()=>{if(running.value)play();});
watch([()=>c.left,()=>c.right,()=>c.width,()=>c.sideWidth,()=>c.track,()=>c.startBar,()=>c.endBar,()=>c.density,()=>c.muted,()=>c.zoom],()=>{
  clearTimeout(layoutTimer);
  layoutTimer=setTimeout(()=>{if(!resize.active)c.saveLayout();},550);
});
onMounted(()=>{
  c.ready();
  observer=new ResizeObserver(entries=>viewWidth.value=entries[0].contentRect.width);
  observer.observe(root.value);
  window.addEventListener('keydown',shortcut,true);
});
onBeforeUnmount(()=>{
  resize.cancel('unmount');waveTicket++;stop();observer?.disconnect();clearTimeout(layoutTimer);c.preview=null;c.saveLayout();
  window.removeEventListener('keydown',shortcut,true);
});
</script>
<template>
  <div class="cd" data-creation-desk ref="root" :data-guide-project="c.project?.id" :data-guide-audio="loadingAudio?'loading':audio?'ready':'none'" :class="{dense:c.density,narrow:viewWidth<940,tiny:viewWidth<680}"
       :style="{'--cd-left':c.sideWidth+'px','--cd-right':c.width+'px'}">
    <input ref="file" type="file" hidden accept=".fuflow,.mid,.midi" @change="openFile">
    <header class="cd-row cd-top">
      <Icon name="layers" :size="17"/>
      <select v-if="c.project||c.projects.length" data-creation-picker :value="c.project?.id||''" :aria-label="t('切换工程')" @change="c.select($event.target.value)" :disabled="c.busy">
        <option v-if="!c.project" value="" disabled>{{t('切换工程')}}</option>
        <option v-for="item in c.projects" :key="item.id" :value="item.id">{{item.name}}</option>
      </select>
      <b v-else>{{t('创作工程')}}</b>
      <small v-if="c.project" class="cd-status" role="status">v{{nVersion}} · {{c.busy?t('处理中…'):t('已保存')}}</small>
      <button @click="file.click()" :disabled="c.busy" :title="t('打开 MIDI 或工程备份')"><Icon name="folder" :size="15"/><span>{{t('打开')}}</span></button>
      <button data-current-create @click="fromCurrent" :disabled="c.busy||!app.currentSong?.song" :title="t('从当前 MIDI 新建工程')"><Icon name="plus" :size="15"/><span>{{t('当前曲目')}}</span></button>
      <template v-if="c.project">
        <i class="cd-divider"/>
        <button data-project-undo :disabled="!c.version?.parent||c.busy" @click="c.history('undo')" :title="t('撤销')+' · Ctrl+Z'" :aria-label="t('撤销')"><Icon name="undo" :size="15"/></button>
        <button data-project-redo :disabled="!c.project.redo.length||c.busy" @click="c.history('redo')" :title="t('重做')+' · Ctrl+Y'" :aria-label="t('重做')"><Icon name="redo" :size="15"/></button>
        <button class="cd-push" @click="switchPane('versions')" :title="t('版本对照')"><Icon name="clock" :size="15"/><span>{{t('版本')}}</span></button>
        <button @click="send" :disabled="c.busy" :title="t('送到工作台')"><Icon name="workbench" :size="15"/><span>{{t('工作台')}}</span></button>
        <button data-create-export @click="c.exportMidi(1)" :disabled="c.busy" :title="t('导出 MIDI')"><Icon name="download" :size="15"/> MIDI</button>
        <button data-create-render class="cd-primary" @click="render()"><Icon name="render" :size="15"/>{{t('渲染选段')}}</button>
      </template>
    </header>
    <div v-if="c.error" role="alert" class="cd-row cd-alert"><Icon name="warn" :size="15"/><div>{{explanation(c.error)}}</div>
      <button class="cd-push" @click="c.error=''" :aria-label="t('关闭')"><Icon name="close" :size="15"/></button>
    </div>
    <div v-if="!c.doc" class="cd-blank">
      <div class="cd-example" aria-hidden="true"><i v-for="i in 16" :key="i" :style="{'--step':i%4}"/></div>
      <h2>{{t('从一份 MIDI 开始')}}</h2>
      <p>{{t('对照原声校正音符，保留不同版本，再把选段送去渲染。')}}</p>
      <div class="cd-row cd-wrap">
        <button class="cd-primary" @click="file.click()"><Icon name="folder" :size="16"/>{{t('打开 MIDI 或工程备份')}}</button>
        <button data-example @click="sample" :disabled="c.busy"><Icon name="music" :size="16"/>{{t('试用力度练习')}}</button>
      </div>
    </div>
    <template v-else>
      <div class="cd-main">
        <aside class="cd-nav" :class="{mini:!c.left||viewWidth<940}">
          <nav>
            <button v-for="[key,icon] in tabs" :data-tool="key" :key="key" :aria-label="names[key]" :title="names[key]" :class="{active:c.panel===key&&inspector}" @click="switchPane(key)">
              <Icon :name="icon" :size="16"/><span>{{names[key]}}</span>
            </button>
          </nav>
          <section v-if="c.left&&viewWidth>=940" class="cd-tracks">
            <h4>{{t('声部')}} · {{c.available.length}}</h4>
            <button @click="c.track=''" :class="{active:!c.track}">{{t('全部声部')}}</button>
            <div class="cd-row" v-for="tr in c.available" :key="tr.id">
              <button class="cd-flex" :class="{active:c.track===tr.id}" @click="c.track=tr.id" :title="tr.name"><span class="cd-ellipsis">{{tr.role?names[tr.role]:tr.name}}</span></button>
              <button :class="{active:c.muted.includes(tr.id)}" :aria-label="t('静音')+' '+tr.name" :title="t('静音')" @click="mute(tr.id)"><Icon :name="c.muted.includes(tr.id)?'minus':'volume'" :size="13"/></button>
              <button :aria-label="t('锁定')+' '+tr.name" :title="tr.locked?t('解锁'):t('锁定')" @click="c.edit(d=>lockTrack(d,tr.id,!tr.locked),t('轨道锁定'),'lock')"><Icon :name="tr.locked?'lock':'unlock'" :size="13"/></button>
            </div>
          </section>
          <div class="cd-row"><button v-if="viewWidth>=940" data-desk-nav @click="c.left=!c.left" :aria-expanded="c.left" :title="c.left?t('折叠侧栏'):t('展开侧栏')" :aria-label="c.left?t('折叠侧栏'):t('展开侧栏')"><Icon name="panel" :size="15"/></button>
            <button v-if="c.left&&viewWidth>=940" @click="c.density=!c.density"><Icon name="compact" :size="15"/>{{t('紧凑')}}</button></div>
        </aside>
        <div v-if="c.left&&viewWidth>=940" class="cd-grip" role="separator" tabindex="0" aria-orientation="vertical" data-grip="left"
            :aria-label="t('声部栏宽度')" :aria-valuemin="grips.left.min" :aria-valuemax="sizeMax(grips.left)" :aria-valuenow="sizeNow(grips.left)"
            @pointerdown="resize.down" @keydown="gripKey($event,grips.left)" @dblclick="setSize(grips.left,grips.left.initial)"/>
        <main class="cd-center">
          <div class="cd-row cd-tools">
            <strong class="cd-desk-title">{{t('校对与编排')}}</strong>
            <button v-if="c.track" :class="{active:solo?.id===c.track}" :aria-label="t('独奏')" :title="t('独奏')" @click="soloTrack(c.track)">S</button>
            <select v-model="c.track" data-track :aria-label="t('筛选声部')"><option value="">{{t('全部声部')}}</option><option v-for="tr in c.available" :value="tr.id" :key="tr.id">{{tr.role?names[tr.role]:tr.name}}</option></select>
            <button v-if="c.track" :class="{active:c.muted.includes(c.track)}" @click="mute(c.track)" :aria-label="t('静音')" :title="t('静音')"><Icon name="volume" :size="14"/></button>
            <small>{{c.track?c.current?.notes.length:notes.length}} {{t('个音符')}}</small>
            <b v-if="c.preview" class="cd-ellipsis cd-draft">{{t('试听草稿')}} · {{c.preview.title}}</b>
            <button class="cd-push" data-properties :aria-expanded="inspector" @click="setInspector(!inspector)" :title="t('属性面板')" :aria-label="t('属性面板')"><Icon name="sliders" :size="16"/></button>
          </div>
          <CreationRoll :threshold="threshold" :peaks="peaks" :duration="audio?.duration" :playing="running" @stop="stop" @insert="insert" @choose="choose" @seek="seek" @bars="bars"/>
        </main>
        <template v-if="inspector">
          <div v-if="viewWidth>=940" class="cd-grip" role="separator" tabindex="0" aria-orientation="vertical" data-grip="right"
            :aria-label="t('属性面板宽度')" :aria-valuemin="grips.right.min" :aria-valuemax="sizeMax(grips.right)" :aria-valuenow="sizeNow(grips.right)"
            @pointerdown="resize.down" @keydown="gripKey($event,grips.right)" @dblclick="setSize(grips.right,grips.right.initial)"/>
          <aside class="cd-right">
            <button v-if="viewWidth<680" class="cd-hide" @click="setInspector(false)">{{t('收起')}}</button>
            <ReviewInspector v-if="c.panel==='review'" :audio="audio" :threshold="threshold" :notes="notes" :gaps="gaps" @threshold="v=>threshold=v" @stop="stop" @play="play" @choose="choose" @seek="seek" @insert="insert"/>
            <MusicInspector v-else-if="['tempo','arrange','expression'].includes(c.panel)" @stop="stop" @play="play" @seek="seek"/>
            <VersionsPanel v-else-if="c.panel==='versions'" @stop="stop" @play="play" @seek="seek"/>
            <AssetsPanel v-else/>
          </aside>
        </template>
      </div>
      <footer class="cd-row cd-footer">
        <button @click="seek(c.region.from)" :aria-label="t('回到选段开头')"><Icon name="prev" :size="14"/></button>
        <button data-listen class="cd-primary" @click="toggle" :aria-label="running?t('停止'):t('播放')"><Icon :name="running?'stop':'play'" :size="16"/></button>
        <output>{{seconds(c.playhead)}} <small> / {{seconds(duration)}}</small></output>
        <button :class="{active:loop}" @click="loop=!loop" :title="t('循环选段')" :aria-label="t('循环选段')"><Icon name="loop" :size="15"/></button>
        <input v-if="audio&&mode==='both'" v-model.number="blend" data-balance type="range" min="0" max="100" :aria-label="t('原声与 MIDI 平衡')" :title="t('原声')+' '+(100-blend)+'% · MIDI '+blend+'%'" style="width:80px">
        <select data-listen-mode v-model="mode" :aria-label="t('试听模式')">
          <option value="midi">MIDI</option>
          <option value="source" :disabled="!audio">{{t('原声')}}</option>
          <option value="both" :disabled="!audio">{{t('叠合')}}</option>
        </select>
        <span v-if="preparing||loadingAudio" role="status" class="cd-ellipsis">{{t('正在准备试听…')}}</span>
        <span class="cd-push">{{t('小节')}}</span>
        <input type="number" min="1" data-bars-start :max="c.nBars" :value="c.region.first" :aria-label="t('起始小节')" @change="bars($event.target.value,c.endBar)">
        <span>–</span><input type="number" :min="c.region.first" data-bars-end :max="c.nBars" :value="c.region.last" :aria-label="t('结束小节')" @change="bars(c.startBar,$event.target.value)">
        <button @click="focusBar" :title="t('从播放头选择四小节')"><Icon name="target" :size="14"/>4</button>
        <button @click="bars(1)">{{t('整曲')}}</button>
      </footer>
    </template>
  </div>
</template>
