<script setup>
import {computed,ref,shallowRef,reactive,onMounted,onBeforeUnmount,onDeactivated,watch} from 'vue';
import {t} from '../../core/i18n.js';
import {noteName} from '../../core/util.js';
import {openSheets,raster} from '../../core/score-raster.js';
import {pageRange,assembleSheets,checkpoint,sheetKey} from '../../core/score-sheets.js';
import {fromMidi,toMidi,measures,rangeOf} from '../../core/creation/document.js';
import {sha256} from '../../core/creation/repository.js';
import {editNote} from '../../core/creation/review.js';
import {Listening} from '../../core/creation/listening.js';
import {explanation} from '../../core/creation/labels.js';
import {createScoreQueue} from '../../core/score-queue.js';
import ScoreTaskQueue from './ScoreTaskQueue.vue';
import Icon from '../Icon.vue';
const props=defineProps({inputs:Array,options:Function,name:String,blocked:Boolean});
const emit=defineEmits(['result','busy','reset','progress','focus']);
const bridge=window.fuBridge;
const book=shallowRef(),expression=ref(''),number=ref(1),running=ref(0),failed=ref(''),small=ref(''),overlay=ref('');
const turn=ref(0),crop=ref(0),cache=ref(true),warning=ref(''),pageResults=shallowRef(new Map());
const status=reactive({}),details=reactive({}),bar=ref(1),showOverlay=ref(false);
const count=computed(()=>book.value?.entries.length||0);
const tasks=createScoreQueue();
function taskName(row){
  const entry=book.value?.entries[row.id-1];
  return entry?row.id+' · '+entry.name+' · '+t('第 ')+entry.page+t(' 页'):String(row.id);
}
function skipWaiting(row){
  tasks.skip(row);
  if(row.status==='canceled'){
    status[row.id]='skip';
    details[row.id]=pageResults.value.has(row.id)?t('已保留上次结果'):'';
  }
}
const range=computed(()=>{
  if(!count.value)return {list:[]};
  try{return {list:pageRange(expression.value,count.value)};}
  catch(e){return {list:[],error:e.message==='duplicatePage'?t('页码重复'):t('页码范围无效')};}
});
const shown=computed(()=>{
  const a=range.value.list,at=Math.max(0,a.indexOf(number.value));
  return a.slice(Math.max(0,at-4),at+8);
});
const selected=computed(()=>pageResults.value.get(number.value));
const marked=computed(()=>range.value.list.filter(n=>pageResults.value.get(n)?.bytes));
const doc=computed(()=>selected.value?.bytes?fromMidi(selected.value.bytes):null);
const bars=computed(()=>doc.value?measures(doc.value).count:0);
const notes=computed(()=>{
  if(!doc.value)return [];
  const area=rangeOf(doc.value,bar.value,bar.value);
  return doc.value.tracks.flatMap((tr,i)=>tr.notes.filter(n=>n.start>=area.start&&n.start<area.end).map(n=>({...n,track:i})))
    .sort((a,b)=>a.start-b.start||a.midi-b.midi);
});
const active=computed(()=>book.value?.entries[number.value-1]);
const areas=reactive({}),cutting=ref(false),drag=ref(),zoom=ref(100),paper=ref();
const activeLine=ref();
const focusBox=computed(()=>drag.value||areas[number.value]);
const cutStyle=computed(()=>{
  const p=focusBox.value;
  if(!p)return {};
  return {left:100*Math.min(p.x,p.x2)+'%',top:100*Math.min(p.y,p.y2)+'%',
    width:100*Math.abs(p.x-p.x2)+'%',height:100*Math.abs(p.y-p.y2)+'%'};
});
function point(event){
  const bounds=paper.value.getBoundingClientRect();
  return {x:Math.min(1,Math.max(0,(event.clientX-bounds.left)/bounds.width)),
          y:Math.min(1,Math.max(0,(event.clientY-bounds.top)/bounds.height))};
}
function beginCrop(e){
  if(!cutting.value||running.value||e.button!==0||drag.value)return;
  const {x,y}=point(e);
  drag.value={x,y,x2:x,y2:y,id:e.pointerId};
  paper.value.setPointerCapture(e.pointerId);
}
function updateCrop(e){
  if(drag.value?.id!==e.pointerId)return;
  const {x,y}=point(e);drag.value.x2=x;drag.value.y2=y;
}
function finishCrop(e){
  if(drag.value?.id!==e.pointerId)return;
  updateCrop(e);
  const {x,y,x2,y2}=drag.value;
  drag.value=null;
  if(Math.abs(x-x2)<.02||Math.abs(y-y2)<.01)return;
  areas[number.value]={x,y,x2,y2};cutting.value=false;
  if(selected.value)warning.value=t('图像参数变更后需重新识别。');
}
function clearCrop(){
  cutting.value=false;drag.value=null;delete areas[number.value];
  if(selected.value)warning.value=t('图像参数变更后需重新识别。');
}
function toggleCrop(){
  cutting.value=!cutting.value;drag.value=null;showOverlay.value=false;
}
function jumpLine(row){
  if(!doc.value)return;
  bar.value=Math.min(bars.value,measures(doc.value).indexAt(row.start)+1);
  activeLine.value=row.line;
  const image=paper.value, frame=image?.parentElement;
  if(!frame||!row.box||!row.height)return;
  let y=(row.box[1]+row.box[3])/(2*row.height);
  const area=areas[number.value];
  if(area&&!(showOverlay.value&&overlay.value))y=Math.min(area.y,area.y2)+y*Math.abs(area.y2-area.y);
  frame.scrollTop=Math.max(0,image.offsetHeight*y-frame.clientHeight/2);
}
const adjacent=computed(()=>{
  const idx=marked.value.indexOf(number.value),prev=pageResults.value.get(marked.value[idx-1]);
  return !!prev&&prev.file===selected.value?.file&&prev.page+1===selected.value?.page;
});
const labels=computed(()=>({ready:t('已完成'),cached:t('已复用'),failed:t('失败'),blank:t('已跳过'),skip:t('已取消'),edited:t('已校正')}));
const listener=new Listening(()=>{},()=>{});
let stop=false,skip=false,dead=false,token=0,timer;
async function preview(){
  const entry=active.value,seq=++token;
  small.value=overlay.value='';
  if(!entry)return;
  try{
    const cv=await raster(entry,{turn:turn.value,crop:crop.value},950);
    if(seq===token&&!dead)small.value=cv.toDataURL('image/jpeg',.84);
    cv.width=cv.height=1;
    const path=selected.value?.overlay;
    if(path){
      const bytes=await bridge.readBinary(path);
      if(bytes&&seq===token&&!dead){
        const image=await createImageBitmap(new Blob([bytes]));
        const scale=Math.min(1,950/image.width);
        cv.width=image.width*scale;cv.height=image.height*scale;
        cv.getContext('2d').drawImage(image,0,0,cv.width,cv.height);
        overlay.value=cv.toDataURL('image/jpeg',.86);image.close();
      }
    }
  }catch{if(seq===token)overlay.value='';}
}
function queuePreview(){
  clearTimeout(timer);token++;
  timer=setTimeout(preview,140);
}
watch([number,turn,crop],()=>{
  listener.stop();bar.value=1;activeLine.value=null;showOverlay.value=false;drag.value=null;cutting.value=false;queuePreview();
  emit('focus',marked.value.indexOf(number.value));
});
watch(expression,()=>{
  tasks.reset();
  if(range.value.list.length)number.value=range.value.list[0];
  emit('reset');
});
watch([turn,crop],()=>{
  for(const id of Object.keys(areas))delete areas[id];
  if(!running.value&&pageResults.value.size)warning.value=t('图像参数变更后需重新识别。');
});
onMounted(async()=>{
  try{
    const source=await openSheets(props.inputs,bridge);
    if(dead)await source.close();
    else{book.value=source;await preview();}
  }catch(e){failed.value=t('读取谱面失败')+' · '+e.message;}
});
function cancel(single=false){
  if(!running.value)return;
  if(single){
    if(skip||stop)return;
    skip=true;
    if(tasks.current)tasks.current.cancelRequested=true;
  }else{
    stop=true;
    tasks.stop();
  }
  void bridge.scoreCancel().catch(()=>{});
}
function rebuild(){
  if(!marked.value.length){emit('reset');return;}
  const result=assembleSheets(pageResults.value,range.value.list,props.name);
  if(result.info.dupes.length)warning.value=t('疑似重复页')+' · '+result.info.dupes.join(', ');
  emit('result',result,Math.max(0,marked.value.indexOf(number.value)));
}
async function recognize(n,opts,retry){
  const entry=book.value.entries[n-1];
  let base64,image;
  try{
    const cv=await raster(entry,{turn:turn.value,crop:crop.value,area:areas[n]});
    base64=cv.toDataURL('image/png').split(',')[1];cv.width=cv.height=1;
    if(!base64)throw Error('tooLarge');
    image=await sha256(new TextEncoder().encode(base64));
  }catch(e){
    if(/\.pdf$/i.test(entry.path)||turn.value||crop.value||areas[n])throw e;
    const raw=await bridge.readBinary(entry.path);
    if(!raw)throw Error('missing');
    image=await sha256(raw);
  }
  if(skip||stop)return;
  const key=await sheetKey(image,opts);
  const local=cache.value&&!retry?await checkpoint(key).catch(()=>null):null;
  const row={key,image,page:entry.page,file:entry.file,tie:false,exact:false};
  if(local){
    Object.assign(row,local);
    status[n]='cached';
  }else{
    if(skip||stop)return;
    const r=await bridge.scoreToMidi({...opts,name:entry.name,inputs:[base64?{pages:[base64]}:{path:entry.path}]});
    if(skip||stop||r?.canceled)return;
    if(!r?.ok&&r?.errorCode==='empty-page'&&!pageResults.value.has(n)){
      status[n]='blank';details[n]=t('检测到空白页');
      return;
    }
    if(!r?.ok)throw Error(r?.error||t('转换失败'));
    const bytes=r.bytes instanceof Uint8Array?r.bytes:Uint8Array.from(atob(r.bytes),c=>c.charCodeAt(0));
    Object.assign(row,{info:r.info||{},bytes,original:bytes,path:r.pages?.[0],overlay:r.overlays?.[0]});
    status[n]='ready';
  }
  if(!fromMidi(row.bytes).tracks.some(tr=>tr.notes.length))throw Error(t('未识别到音符'));
  pageResults.value=new Map(pageResults.value).set(n,row);
  if(cache.value&&!local)await checkpoint(key,row).catch(()=>{warning.value=t('未能保存断点');});
}
async function start(only=0,retryTask=null){
  if(running.value||props.blocked||!range.value.list.length)return;
  cutting.value=false;drag.value=null;activeLine.value=null;
  listener.stop();
  stop=skip=false;failed.value=warning.value='';
  const opts=props.options(),list=only?[only]:range.value.list;
  // Only the worker order changes. rebuild() always reads range.list, so a
  // reprioritized PDF retains its original page numbers and musical order.
  if(retryTask){
    if(!tasks.retry(retryTask))return;
  }else tasks.reset(list);
  emit('busy',true);
  try{
    while(!dead&&!stop){
      const task=tasks.next();
      if(!task)break;
      const n=task.id;
      skip=false;running.value=n;details[n]='';
      emit('progress',100*tasks.finished/tasks.rows.length,t('第 ')+n+' / '+count.value+t(' 页'));
      try{
        await recognize(n,opts,!!only);
      }catch(e){
        status[n]='failed';
        details[n]=(explanation(e.message)||e.message)+(pageResults.value.has(n)?' · '+t('已保留上次结果'):'');
      }
      if(skip||stop){
        status[n]='skip';
        details[n]=pageResults.value.has(n)?t('已保留上次结果'):'';
      }
      task.error=details[n];
      tasks.finish(task,({skip:'canceled',failed:'error',blank:'skipped',cached:'cached'})[status[n]]||'done');
    }
    if(!dead){
      if(stop)for(const row of tasks.rows)if(row.status==='canceled'){
        status[row.id]='skip';
        details[row.id]=pageResults.value.has(row.id)?t('已保留上次结果'):'';
      }
      number.value=list.find(n=>status[n]==='failed')||list.find(n=>pageResults.value.get(n))||list[0];
      rebuild();queuePreview();
    }
  }catch(e){failed.value=explanation(e.message);}
  finally{running.value=0;emit('busy',false);}
}
function move(delta){
  const a=range.value.list;
  number.value=a[Math.max(0,Math.min(a.length-1,a.indexOf(number.value)+delta))]||1;
}
async function revise(bytes,patch={}){
  listener.stop();
  const old=selected.value;
  if(!old||running.value)return;
  const next={...old,...patch,bytes};
  pageResults.value=new Map(pageResults.value).set(number.value,next);
  status[number.value]=bytes===old.original?'ready':'edited';
  if(bar.value>bars.value)bar.value=1;
  rebuild();
  if(cache.value)await checkpoint(old.key,next).catch(()=>{warning.value=t('未能保存断点');});
}
function change(n,patch){
  try{void revise(toMidi(editNote(doc.value,n.id,patch),{format:1}));}
  catch(e){failed.value=explanation(e.message);}
}
async function play(){
  try{await listener.play(doc.value,{region:rangeOf(doc.value,bar.value,bar.value)});}
  catch(e){failed.value=explanation(e.message);}
}
onDeactivated(()=>listener.stop());
onBeforeUnmount(()=>{dead=true;token++;clearTimeout(timer);listener.stop();cancel();void book.value?.close();});
defineExpose({cancel});
</script>

<template>
<section class="sheets" data-sheets>
  <p v-if="failed" role="alert">{{failed}}</p>
  <small v-else-if="!count">{{t('读取文件…')}}</small>
  <template v-if="count">
    <div class="sh-tools">
      <label>{{t('页码范围')}} <input data-pages v-model="expression" :disabled="!!running" :placeholder="'1–'+count+' · 39-41,61'"></label>
      <span>{{range.list.length}} / {{count}} {{t('页')}}</span>
      <button class="btn sm" :disabled="!!running" @click="turn=(turn+90)%360"><Icon name="refresh" :size="12"/> {{turn}}°</button>
      <label>{{t('裁边')}} <input type="number" :disabled="!!running" v-model.number="crop" min="0" max="20"> %</label>
      <label><input type="checkbox" :disabled="!!running" v-model="cache">{{t('保存并复用断点')}}</label>
      <button v-if="running" class="btn sm" @click="cancel(true)">{{t('跳过当前页')}} · {{running}}</button>
      <button v-else class="btn primary sm" data-read-pages :disabled="blocked||!range.list.length" @click="start()">{{t('识别选中页')}}</button>
    </div>
    <p v-if="range.error" role="alert">{{range.error}}</p>
    <p v-if="warning">{{warning}}</p>
    <ScoreTaskQueue v-if="tasks.rows.length>1" :queue="tasks" :name="taskName" pages
      :busy="!!running" :blocked="blocked" @select="number=$event.id" @skip="skipWaiting"
      @cancel="cancel(true)" @retry="start($event.id,$event)" @invalid="warning=$event"/>
    <template v-if="range.list.length">
      <div class="sh-tabs">
        <button :aria-label="t('上一页')" @click="move(-1)">‹</button>
        <button v-for="n in shown" :key="n" :data-source-page="n" :aria-pressed="number===n" :class="status[n]" @click="number=n">{{n}} {{labels[status[n]]}}</button>
        <button :aria-label="t('下一页')" @click="move(1)">›</button>
        <button v-if="range.list.length>12" @click="move(range.list.length)">{{t('末页')}}</button>
      </div>
      <div class="sh-view">
        <div class="sh-left">
          <div class="sh-tools">
            <small>{{t('第 ')}}{{active.page}}{{t(' 页')}}</small>
            <button class="btn sm" data-sheet-crop :aria-pressed="cutting" :disabled="!!running||!small" @click="toggleCrop">{{cutting?t('取消框选'):t('框选谱行')}}</button>
            <button class="btn sm" v-if="areas[number]" :disabled="!!running" @click="clearCrop">{{t('清除裁剪')}}</button>
            <button class="btn sm" :aria-label="t('缩小')" :disabled="zoom<=75" @click="zoom-=25">−</button>
            <button class="btn sm" @click="zoom=100">{{zoom}}%</button>
            <button class="btn sm" :aria-label="t('放大')" :disabled="zoom>=300" @click="zoom+=25">+</button>
          </div>
          <div class="sh-paper">
            <div v-if="small" class="sh-image" ref="paper" :class="{cutting}" :style="{width:zoom+'%'}" @pointerdown="beginCrop"
              @pointermove="updateCrop" @pointerup="finishCrop" @pointercancel="drag=null" @lostpointercapture="drag=null">
              <img draggable="false" :src="showOverlay&&overlay?overlay:small" :alt="active.name">
              <i v-if="focusBox&&!showOverlay" :style="cutStyle"></i>
            </div>
            <small v-else>{{t('暂无预览')}}</small>
          </div>
        </div>
        <div class="sh-side">
          <div class="sh-tools">
            <button class="btn sm" data-retry-sheet :disabled="blocked||!!running" @click="start(number)">{{t('单页重试')}} · {{number}}</button>
            <button v-if="overlay" class="btn sm" @click="cutting=false;showOverlay=!showOverlay">{{showOverlay?t('原图'):t('识别对照图')}}</button>
          </div>
          <p v-if="details[number]" :role="status[number]==='blank'?'status':'alert'">{{details[number]}}</p>
          <small v-if="cutting">{{t('保留谱号和上下留白')}}</small>
          <small class="sh-name">{{active.name}}</small>
          <template v-if="doc">
            <div class="sh-tools">
              <b>{{selected.info?.backend||'MIDI'}}</b>
              <span>{{selected.info?.notes||doc.tracks.reduce((sum,tr)=>sum+tr.notes.length,0)}} {{t('音符')}}</span>
              <button class="btn sm" v-for="line in selected.info?.lines||[]" :key="line.line" @click="jumpLine(line)"
                 :aria-pressed="line.line===activeLine" :class="{weak:line.weak||!line.notes}" :title="t('待复核符号')+' '+line.weak">
                {{t('谱行')}} {{line.line}} · {{line.notes}}<span v-if="line.weak"> △ {{line.weak}}</span>
              </button>
            </div>
            <div class="sh-tools" v-if="selected.info?.irregularBars?.length">
              <small>{{t('非完整小节')}}</small>
              <button v-for="n in selected.info.irregularBars.slice(0,48)" :key="n" class="btn sm" @click="bar=Math.min(n,bars)">{{n}}</button>
            </div>
            <div class="sh-tools">
              <label v-if="adjacent"><input type="checkbox" :checked="selected.tie" :disabled="!!running" @change="revise(selected.bytes,{tie:$event.target.checked})">{{t('连接上页同音延音')}}</label>
              <label><input type="checkbox" :checked="selected.exact" :disabled="!!running" @change="revise(selected.bytes,{exact:$event.target.checked})">{{t('保留不完整末小节')}}</label>
            </div>
            <div class="sh-tools">
              <label>{{t('小节')}} <input type="number" min="1" :max="bars" v-model.number="bar" @change="bar=Math.max(1,Math.min(bars,bar||1))"> / {{bars}}</label>
              <button class="btn sm" @click="play">{{t('试听')}}</button>
              <button class="btn sm" :disabled="!!running" @click="revise(selected.original,{tie:false,exact:false})">{{t('还原识别结果')}}</button>
            </div>
            <div class="sh-notes">
              <div v-for="n in notes" :key="n.id">
                <span :title="t('声部')+' '+(n.track+1)">{{n.track+1}} · {{noteName(n.midi)}}</span>
                <label>{{t('音高')}} <input :disabled="!!running" type="number" :value="n.midi" min="0" max="127" @change="change(n,{midi:Number($event.target.value)})"></label>
                <label>{{t('起拍')}} <input :disabled="!!running" type="number" :value="n.start" min="0" @change="change(n,{start:Number($event.target.value)})"></label>
                <label>{{t('时值')}} <input :disabled="!!running" type="number" :value="n.end-n.start" min="1" @change="change(n,{end:n.start+Number($event.target.value)})"></label>
              </div>
            </div>
          </template>
        </div>
      </div>
    </template>
  </template>
</section>
</template>
<style scoped>
.sheets{margin-block:12px;display:grid;gap:var(--sp-2);min-width:0;color:var(--ink);font-size:var(--fs-sm)}
.sh-tools,.sh-tabs,.sh-notes>div{display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap;min-width:0}
.sheets input:not([type=checkbox]){border:1px solid var(--border-strong);color:var(--ink);background:var(--surface-soft);border-radius:var(--r-sm);min-width:0;padding:5px;width:158px}
.sheets input[type=number]:not([type=checkbox]){width:68px}
.sh-tabs button{border:1px solid var(--border);border-radius:var(--r-sm);padding:5px 9px;background:var(--surface-soft);color:inherit}
.sh-tabs [aria-pressed=true]{color:var(--accent);border-color:currentColor}
.sh-tabs .failed,.sheets [role=alert]{color:var(--t-err)}
.sh-view{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(285px,100%),1fr));gap:var(--sp-4)}
.sh-side,.sh-left{min-width:0;display:flex;flex-direction:column;gap:var(--sp-2)}
.sh-paper{height:clamp(260px,42vh,490px);overflow:auto;border-radius:var(--r-sm);background:var(--surface-soft)}
.sh-paper img{width:100%;display:block;pointer-events:none}
.sh-image{position:relative;margin:auto;overflow:hidden}
.sh-image.cutting{touch-action:none;cursor:crosshair;user-select:none}
.sh-image i{position:absolute;box-sizing:border-box;pointer-events:none;border:2px solid var(--accent);box-shadow:0 0 0 3000px color-mix(in srgb,var(--ink) 45%,transparent)}
.sh-tools [aria-pressed=true]{color:var(--ink);border-color:var(--accent);background:color-mix(in srgb,var(--accent) 14%,var(--surface))}
.sh-tools .weak{color:var(--t-warn)}
.sh-name{overflow-wrap:anywhere}
.sh-tools button{font-variant-numeric:tabular-nums}
.sh-tools label{display:flex;gap:var(--sp-1);align-items:center;min-width:0}
.sh-notes label{display:flex;align-items:center;gap:3px;min-width:0;flex:1}
.sh-notes input[type=number]:not([type=checkbox]){width:8.5ch;font-variant-numeric:tabular-nums;padding:4px}
.sh-notes input[type=number]::-webkit-inner-spin-button{appearance:none}
.sh-notes>div>span{min-width:6ch;color:color-mix(in srgb,var(--ink) 65%,var(--accent));font-weight:600}
.sh-notes>div{display:grid;grid-template-columns:repeat(auto-fit,minmax(99px,1fr))}
.sh-tabs button{cursor:pointer}
.sh-tabs .ready,.sh-tabs .edited,.sh-tabs .cached{color:var(--t-ok)}
.sh-tabs [aria-pressed=true]{font-weight:650;background:color-mix(in srgb,var(--accent) 12%,var(--surface))}
.sh-view{grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr))}
.sh-side:has(.sh-notes) .sh-notes{max-height:260px}
.sh-notes{max-height:185px;overflow-y:auto;display:grid;gap:var(--sp-2)}
.sh-notes>div{padding:4px;border-bottom:1px solid var(--border)}
.sheets small,.sheets p{font-size:var(--fs-sm);color:var(--steel);line-height:1.6;overflow-wrap:anywhere;margin:0}
</style>
