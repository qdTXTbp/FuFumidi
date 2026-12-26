<script setup>
import {computed,ref,shallowRef,reactive,onMounted,onBeforeUnmount,onDeactivated,watch} from 'vue';
import {t} from '../../core/i18n.js';
import {openSheets,raster} from '../../core/score-raster.js';
import {pageRange,assembleSheets,checkpoint,sheetKey} from '../../core/score-sheets.js';
import {fromMidi,toMidi,measures,rangeOf} from '../../core/creation/document.js';
import {sha256} from '../../core/creation/repository.js';
import {editNote} from '../../core/creation/review.js';
import {Listening} from '../../core/creation/listening.js';
import {explanation} from '../../core/creation/labels.js';
import Icon from '../Icon.vue';
const props=defineProps({inputs:Array,options:Function,name:String});
const emit=defineEmits(['result','busy','reset','progress','focus']);
const bridge=window.fuBridge;
const book=shallowRef(),expression=ref(''),number=ref(1),running=ref(0),failed=ref(''),small=ref(''),overlay=ref('');
const turn=ref(0),crop=ref(0),cache=ref(true),warning=ref(''),pageResults=shallowRef(new Map());
const status=reactive({}),details=reactive({}),bar=ref(1),showOverlay=ref(false);
const count=computed(()=>book.value?.entries.length||0);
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
const adjacent=computed(()=>{
  const idx=marked.value.indexOf(number.value),prev=pageResults.value.get(marked.value[idx-1]);
  return !!prev&&prev.file===selected.value?.file&&prev.page+1===selected.value?.page;
});
const labels=computed(()=>({ready:t('已完成'),cached:t('已复用'),failed:t('失败'),skip:t('已取消'),edited:t('已校正')}));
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
  }catch{if(seq===token)small.value='';}
}
function queuePreview(){
  clearTimeout(timer);token++;
  timer=setTimeout(preview,140);
}
watch([number,turn,crop],()=>{
  listener.stop();bar.value=1;showOverlay.value=false;queuePreview();
  emit('focus',marked.value.indexOf(number.value));
});
watch(expression,()=>{
  if(range.value.list.length)number.value=range.value.list[0];
  emit('reset');
});
watch([turn,crop],()=>{if(!running.value)warning.value=t('图像参数变更后需重新识别。');});
onMounted(async()=>{
  try{
    const source=await openSheets(props.inputs,bridge);
    if(dead)await source.close();
    else{book.value=source;await preview();}
  }catch(e){failed.value=t('读取谱面失败')+' · '+e.message;}
});
function cancel(single=false){
  if(!running.value)return;
  if(single)skip=true;else stop=true;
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
    const cv=await raster(entry,{turn:turn.value,crop:crop.value});
    base64=cv.toDataURL('image/png').split(',')[1];cv.width=cv.height=1;
    if(!base64)throw Error('tooLarge');
    image=await sha256(new TextEncoder().encode(base64));
  }catch(e){
    if(/\.pdf$/i.test(entry.path)||turn.value||crop.value)throw e;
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
    if(!r?.ok)throw Error(r?.error||t('转换失败'));
    const bytes=r.bytes instanceof Uint8Array?r.bytes:Uint8Array.from(atob(r.bytes),c=>c.charCodeAt(0));
    Object.assign(row,{info:r.info||{},bytes,original:bytes,path:r.pages?.[0],overlay:r.overlays?.[0]});
    status[n]='ready';
  }
  if(!fromMidi(row.bytes).tracks.some(tr=>tr.notes.length))throw Error(t('未识别到音符'));
  pageResults.value=new Map(pageResults.value).set(n,row);
  if(cache.value&&!local)await checkpoint(key,row).catch(()=>{warning.value=t('未能保存断点');});
}
async function start(only=0){
  if(running.value||!range.value.list.length)return;
  listener.stop();
  stop=skip=false;failed.value=warning.value='';
  const opts=props.options(),list=only?[only]:range.value.list;
  emit('busy',true);
  try{
    for(const [index,n] of list.entries()){
      if(dead||stop)break;
      skip=false;running.value=n;details[n]='';
      emit('progress',100*index/list.length,t('第 ')+n+' / '+count.value+t(' 页'));
      try{
        await recognize(n,opts,!!only);
        if(skip||stop)status[n]='skip';
      }catch(e){status[n]='failed';details[n]=explanation(e.message)||e.message;}
    }
    if(!dead){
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
      <button v-else class="btn primary sm" data-read-pages :disabled="!range.list.length" @click="start()">{{t('识别选中页')}}</button>
    </div>
    <p v-if="range.error" role="alert">{{range.error}}</p>
    <p v-if="warning">{{warning}}</p>
    <template v-if="range.list.length">
      <div class="sh-tabs">
        <button :aria-label="t('上一页')" @click="move(-1)">‹</button>
        <button v-for="n in shown" :key="n" :data-source-page="n" :aria-pressed="number===n" :class="status[n]" @click="number=n">{{n}} {{labels[status[n]]}}</button>
        <button :aria-label="t('下一页')" @click="move(1)">›</button>
        <button v-if="range.list.length>12" @click="move(range.list.length)">{{t('末页')}}</button>
      </div>
      <div class="sh-view">
        <div class="sh-left">
          <small>{{active.name}} · {{t('第 ')}}{{active.page}}{{t(' 页')}}</small>
          <div class="sh-paper">
            <img v-if="small" :src="showOverlay&&overlay?overlay:small" :alt="active.name">
            <small v-else>{{t('暂无预览')}}</small>
          </div>
        </div>
        <div class="sh-side">
          <div class="sh-tools">
            <button class="btn sm" data-retry-sheet :disabled="!!running" @click="start(number)">{{t('单页重试')}} · {{number}}</button>
            <button v-if="overlay" class="btn sm" @click="showOverlay=!showOverlay">{{showOverlay?t('原图'):t('识别对照图')}}</button>
          </div>
          <p v-if="details[number]" role="alert">{{details[number]}}</p>
          <p v-if="!selected">{{t('可输入 39-41,61 选取不连续页。重复页会提示，跳页不会自动连接延音。')}}</p>
          <template v-if="doc">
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
                <span>{{t('声部')}} {{n.track+1}}</span>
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
.sh-paper{height:300px;overflow:auto;border-radius:var(--r-sm);background:var(--surface-soft)}
.sh-paper img{width:100%;display:block}
.sh-notes{max-height:185px;overflow-y:auto;display:grid;gap:var(--sp-2)}
.sh-notes>div{padding:4px;border-bottom:1px solid var(--border)}
.sheets small,.sheets p{font-size:var(--fs-sm);color:var(--steel);line-height:1.6;overflow-wrap:anywhere;margin:0}
</style>
