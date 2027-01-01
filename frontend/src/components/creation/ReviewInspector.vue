<script setup>
import {computed,ref,shallowRef,watch,nextTick,onBeforeUnmount} from 'vue';
import {useCreationStore} from '../../stores/creation.js';
import {t} from '../../core/i18n.js';
import {noteName} from '../../core/util.js';
import {labels,seconds} from '../../core/creation/labels.js';
import {clock,keyId} from '../../core/creation/document.js';
import {gmDisplayName} from '../../core/gmInstruments.js';
import {editNote,reconcile,reviewScores,voiceDifference,adoptVoice} from '../../core/creation/review.js';
import {inspectionModels} from '../../core/creation/inspection.js';
import {allowedPart,limitsFor} from '../../core/creation/instruments.js';
import {reviewAudio,prepareReview} from '../../core/creation/listening.js';
import {makeAsset,cacheInspection} from '../../core/creation/repository.js';
import Icon from '../Icon.vue';
const c=useCreationStore(),props=defineProps({notes:Array,gaps:Array,audio:Object,threshold:Number});
const emit=defineEmits(['seek','choose','threshold','play','insert','stop']);
const names=computed(labels);
const harmony=computed(()=>c.version?.report?.sourceHarmony);
const harmonyView=ref('chords'), harmonyPage=ref(0);
const harmonyRows=computed(()=>{
  const list=harmony.value?.[harmonyView.value];
  if(!Array.isArray(list))return [];
  return list.slice(harmonyPage.value*16,harmonyPage.value*16+16).map((x,i)=>
    Array.isArray(x)?{at:x[0],name:x[2],until:x[1]}:{at:x,name:'#'+(harmonyPage.value*16+i+1)});
});
watch([harmony,harmonyView],()=>{harmonyPage.value=0;});
const filter=ref('issues'),pg=ref(0),limit=ref(false),engine=ref('dettato'),policy=ref('review'),candidate=ref('');
const form=ref({}),task=ref(''),retry=ref(null),result=ref(null);
const focused=computed(()=>props.notes.find(n=>n.id===c.focus));
const subset=computed(()=>props.notes.filter(i=>(!c.track||c.track===i.track)&&
  (!limit.value||i.bar>=c.region.first&&i.bar<=c.region.last)));
const list=computed(()=>{
  const key=filter.value;
  if(key==='gap')return props.gaps.filter(sec=>!limit.value||sec>=c.region.from&&sec<c.region.to).map(sec=>({id:'gap'+sec,sec,reasons:['gap']}));
  const matched=subset.value.filter(n=>key==='all'||(key==='issues'?n.reasons.length:key==='unknown'?n.confidence==null:
    key==='locked'?n.locked:n.reasons.includes(key)));
  if(['low','issues'].includes(key))matched.sort((a,b)=>(a.confidence??1)-(b.confidence??1)||a.sec-b.sec);
  return matched;
});
const known=computed(()=>subset.value.filter(n=>n.confidence!=null).length);
const regionText=computed(()=>c.region.first+' – '+c.region.last+' · '+(c.region.to-c.region.from).toFixed(2)+' s');
const span=14;
watch(list,()=>{pg.value=0;});
watch(focused,n=>{form.value=n?{midi:n.note.midi,start:n.note.start,end:n.note.end,vel:n.note.vel,staff:n.note.staff||0}:{};},{immediate:true});
const patch=p=>c.edit(d=>editNote(d,c.focus,p),t('人工校对'),'review');
async function remove(){
  if(await patch({remove:true}))c.focus='';
}
const original=computed(()=>c.project?.versions.find(v=>v.operation==='transcribe')?.report || c.project?.versions[0]?.report);
const instruments=computed(()=>original.value?.settings?.muscriptor_instruments||'');
const options=computed(()=>retry.value?retry.value.proposal.tracks.filter(t=>t.notes.length&&allowedPart(t,limitsFor(instruments.value))):[]);
const stored=shallowRef([]),gone=ref(false);
watch(()=>original.value?.inspection?.key,async(key,_,onCleanup)=>{
  stored.value=[];gone.value=false;
  if(!key||!original.value?.inspection?.count)return;
  let stale=false;onCleanup(()=>{stale=true;});
  const rows=await cacheInspection(key).catch(()=>null);
  if(stale)return;
  stored.value=rows||[];gone.value=!stored.value.length;
},{immediate:true});
async function loadReview(row){
  if(task.value||c.busy)return;
  const origin=c.project.id,report=row.report;
  reset();emit('stop');
  if(report.trackId)c.track=report.trackId;
  c.setBars(report.region.first,report.region.last);
  await nextTick();
  if(c.project?.id!==origin)return;
  try{
    const trackId=report.trackId||c.current?.id;
    retry.value=prepareReview(c.doc,{bytes:row.bytes,note_evidence:row.evidence,execution:{device:report.device}},{...report,trackId});
    policy.value='review';candidate.value='';update();
    emit('seek',report.region.from);
  }catch(e){c.error=e.message;reset();}
}
function update(){
  if(!retry.value)return;
  try{
    result.value=reconcile(c.doc,retry.value.proposal,{...retry.value.align,policy:policy.value,candidateTrack:candidate.value});
    Object.assign(retry.value.report,reviewScores(c.doc,retry.value.proposal,result.value.doc,
      retry.value.align,result.value.candidateId));
    if(policy.value==='review')c.preview=null;
    else c.preview={doc:result.value.doc,title:t('局部复核')};
  }catch(e){c.error=e.message;result.value=null;c.preview=null;}
}
watch([policy,candidate],update);
async function run(){
  if(!props.audio||task.value)return;
  c.error='';reset();emit('stop');
  const id='review-'+keyId();task.value=id;
  const region=c.region,trackId=c.current?.id;
  try{
    const selected=inspectionModels.find(m=>m.key===engine.value);
    const check=await reviewAudio(props.audio,c.doc,{region,model:selected.id,modelSize:selected.size,instruments:instruments.value,context:1.25,trackId,id});
    if(task.value!==id)return;
    retry.value=check;
    policy.value='review';candidate.value='';
    update();
  }catch(e){if(task.value===id&&e.message!=='canceled')c.error=e.message;}
  finally{if(task.value===id)task.value='';}
}
const soundChange=computed(()=>{
  const entry=retry.value,match=result.value;
  return entry&&match?voiceDifference(c.doc,entry.proposal,entry.align,match.candidateId,entry.report.agreement):null;
});
async function useSound(){
  const entry=retry.value,diff=soundChange.value;
  if(!diff?.editable||c.busy)return;
  try{
    const doc=adoptVoice(c.doc,entry.proposal,entry.align,result.value.candidateId);
    emit('stop');c.preview=null;
    const label=gmDisplayName(diff.from)+' → '+gmDisplayName(diff.to);
    if(await c.edit(doc,label,'recheck',{...entry.report,policy:'instrument',instrument:diff}))reset();
  }catch(e){c.error=e.message;}
}
async function apply(){
  if(!result.value||policy.value==='review')return;
  const next=result.value,entry=retry.value;
  const report={...entry.report,policy:policy.value,updated:next.updated,removed:next.removed,added:next.added};
  const parents=c.audio?[c.audio.id]:[];
  try{
    const file=await makeAsset({name:entry.report.model+'-'+entry.align.region.first+'.mid',kind:'midi',bytes:entry.bytes,
      parents,version:c.project.head});
    if(await c.edit(next.doc,t('局部复核')+' · '+entry.report.model,'recheck',report,[file]))reset();
  }catch(e){c.error=e.message;}
}
function reset(){
  if(task.value){window.fuBridge.cancel(task.value);task.value='';}
  if(retry.value)c.preview=null;
  retry.value=null;result.value=null;
}
watch([()=>c.doc,()=>c.track,()=>c.region.first,()=>c.region.last],reset);
onBeforeUnmount(reset);
</script>
<template>
  <section class="cd-panel cd-review">
    <h3>{{t('音符复核')}} <small>{{subset.length}} {{t('个音符')}}</small></h3>
    <details v-if="harmony?.version===1" class="cd-box" data-source-harmony>
      <summary>{{t('原音和弦分析')}} · Tsumugi-Chords</summary>
      <p>{{t('来自原音，仅供参考。点击时间定位，不会改写音符。')}}</p>
      <div class="cd-row">
        <select v-model="harmonyView" :aria-label="t('原音和弦分析')">
          <option value="chords">{{t('和弦')}}</option><option value="keys">{{t('调性')}}</option>
          <option value="beats">{{t('节拍')}}</option><option value="downbeats">{{t('小节首拍')}}</option>
        </select>
        <button :disabled="!harmonyPage" :aria-label="t('上一页')" @click="harmonyPage--">‹</button>
        <small>{{harmonyPage+1}} / {{Math.max(1,Math.ceil((harmony[harmonyView]?.length||0)/16))}}</small>
        <button :disabled="(harmonyPage+1)*16>=(harmony[harmonyView]?.length||0)" :aria-label="t('下一页')" @click="harmonyPage++">›</button>
      </div>
      <div v-for="(row,i) in harmonyRows" :key="i" class="cd-row">
        <button @click="emit('seek',row.at)">{{seconds(row.at)}}<template v-if="row.until">–{{seconds(row.until)}}</template></button><b>{{row.name}}</b>
      </div>
      <small v-if="harmony.truncated">{{t('长曲仅显示前 8192 项')}}</small>
    </details>
    <p v-if="c.version?.report?.harmonyError">{{t('和弦分析未完成，MIDI 已保留')}} · {{c.version.report.harmonyError}}</p>
    <div class="cd-box">
      <div class="cd-row"><span class="cd-ellipsis">{{c.doc.source?.engine||'MIDI'}} {{c.doc.source?.model}}</span><small class="cd-push">{{known}} / {{subset.length}}</small></div>
      <p v-if="!known">{{t('此引擎未提供音符置信度。仍可按节奏和重叠情况复核。')}}</p>
      <template v-else>
        <p>{{t('置信度来自当前音符的识别结果，仅供筛查。')}}</p>
        <label class="cd-row">{{t('阈值')}} <input type="range" min="0" max="1" step=".01" :value="threshold" @input="emit('threshold',Number($event.target.value))"><b>{{threshold.toFixed(2)}}</b></label>
      </template>
    </div>
    <div class="cd-row">
      <button class="cd-flex" @click="emit('insert',{})"><Icon name="plus" :size="14"/>{{t('添加音符')}}</button>
      <button v-if="focused" @click="emit('play',Math.max(0,focused.sec-.25))">{{t('从此处听')}}</button>
    </div>
    <div v-if="focused" class="cd-box">
      <div class="cd-row"><b>{{noteName(focused.note.midi)}} · {{seconds(focused.sec)}}</b>
        <button class="cd-push" :disabled="c.doc.tracks.find(t=>t.id===focused.track)?.locked" @click="patch({locked:!focused.locked})">
          <Icon :name="focused.locked?'lock':'unlock'" :size="13"/>{{focused.locked?t('解锁'):t('锁定')}}</button>
      </div>
      <small>{{focused.name}} · {{t('置信度')}} {{focused.confidence?.toFixed(3)??t('未提供')}}</small>
      <div class="cd-grid">
        <label v-for="key in ['midi','vel','start','end']" :key="key">{{names[key]}} {{['start','end'].includes(key)?'· tick':''}}
          <input type="number" v-model.number="form[key]" :min="key==='vel'?1:0" :max="['midi','vel'].includes(key)?127:2147483647" :disabled="focused.locked">
        </label>
      </div>
      <div class="cd-row">
        <select v-model.number="form.staff" :disabled="focused.locked" :aria-label="t('谱表')">
          <option :value="0">{{t('原谱表')}}</option><option :value="1">{{t('右手')}}</option><option :value="2">{{t('左手')}}</option>
        </select>
        <button data-edit-note class="cd-primary" :disabled="c.busy||focused.locked||form.end<=form.start" @click="patch({...form})">{{t('应用并锁定')}}</button>
        <button :aria-label="t('删除音符')" :disabled="focused.locked||c.busy" @click="remove"><Icon name="trash" :size="14"/></button>
      </div>
    </div>
    <details class="cd-box" :open="stored.length>0||gone" data-review-candidates>
      <summary>{{t('局部多模型复核')}} <span v-if="stored.length">· {{stored.length}}</span></summary>
      <p v-if="gone">{{t('候选缓存已过期，可重新复核选段。')}}</p>
      <div v-if="stored.length" class="cd-list short">
        <button v-for="row in stored" :key="row.report.pass" @click="loadReview(row)">
          {{seconds(row.report.region.from)}} – {{seconds(row.report.region.to)}} · {{row.report.model}} · {{t('差异')}} {{row.report.conflicts}}
        </button>
      </div>
      <p v-if="limitsFor(instruments)">{{t('限定乐器')}} · {{instruments}}</p>
      <p>{{t('仅处理选中小节，与当前声部对照。手动锁定的音符会保留。')}}</p>
      <p>{{regionText}} · {{c.current?.name}}</p>
      <p v-if="!audio">{{t('请在素材关系中添加原音频，或从转录结果打开工程。')}}</p>
      <div class="cd-row">
        <select :disabled="!!task" v-model="engine" :aria-label="t('复核模型')">
          <option v-for="m in inspectionModels" :key="m.key" :value="m.key">{{m.name}}</option>
        </select>
        <button v-if="task" @click="reset">{{t('取消')}}</button>
        <button v-else data-local-review class="cd-primary" :disabled="!audio||!c.current||c.busy" @click="run">{{t('复核选段')}}</button>
      </div>
      <p v-if="task">{{t('正在复核选段…')}}</p>
      <template v-if="retry">
        <p>{{retry.report.model}} {{retry.report.model==='muscriptor'?retry.report.modelSize:''}} · {{retry.report.device}} · {{retry.report.sampleRate}} Hz · {{retry.report.elapsed}} ms · {{t('与当前版本一致度')}} {{(retry.report.agreement.f1*100).toFixed(1)}}%</p>
      <p>{{t('乐器一致度')}} {{(retry.report.agreement.instrument.f1*100).toFixed(1)}}% · {{t('通道一致度')}} {{(retry.report.agreement.channel.f1*100).toFixed(1)}}%</p>
      <p v-if="policy!=='review'">{{t('合并后与原版一致度')}} {{(retry.report.mergedAgreement.f1*100).toFixed(1)}}%</p>
      <p>{{t('一致度用于比较两个结果，准确率需要人工标注的参考谱。')}}</p>
        <select v-model="candidate" :aria-label="t('复核声部')"><option value="">{{t('自动匹配声部')}}</option><option v-for="tr in options" :key="tr.id" :value="tr.id">{{tr.name}}</option></select>
        <div v-if="soundChange" data-voice-difference class="cd-box">
          <strong>{{t('音符相近，乐器判断不同')}}</strong>
          <p>{{gmDisplayName(soundChange.from)}} → {{gmDisplayName(soundChange.to)}}</p>
          <p>{{t('请对照原音。仅更改整轨音色，保留原有音符。')}}</p>
          <button v-if="soundChange.editable" :disabled="c.busy||!!task" @click="useSound">{{t('换音色并另存版本')}}</button>
          <small v-else-if="soundChange.ambiguous">{{t('声部对应不明确，仅供试听对照。')}}</small>
          <small v-else-if="soundChange.partial">{{t('选区未覆盖整轨，已保留原音色。')}}</small>
          <small v-else-if="soundChange.specialBank">{{t('包含自定义音色库编号，已保留原音色。')}}</small>
          <small v-else>{{t('存在锁定内容或共享通道，已保护原音色。')}}</small>
        </div>
        <select v-model="policy" :aria-label="t('合并方式')">
          <option value="review">{{t('仅对照')}}</option><option value="higher">{{t('只接受更高可信度')}}</option>
          <option value="add">{{t('只补入新增音符')}}</option><option value="replace">{{t('替换未锁定的选段')}}</option>
        </select>
        <template v-if="result">
          <p>{{t('差异')}} {{result.conflicts.length}} · {{t('保留')}} {{result.protectedCount}} · +{{result.added}} / −{{result.removed}} / Δ{{result.updated}}</p>
          <div class="cd-list short">
            <button v-for="(d,i) in result.conflicts.slice(0,100)" :key="i" @click="emit('seek',clock(c.doc).sec((d.current||d.old).start))">
              {{names[d.type]}} {{noteName((d.current||d.old).midi)}} · {{seconds(clock(c.doc).sec((d.current||d.old).start))}}
            </button>
          </div>
          <div class="cd-row"><button class="cd-primary" :disabled="policy==='review'||c.busy" @click="apply">{{t('合并为新版本')}}</button><button @click="reset">{{t('放弃')}}</button></div>
        </template>
      </template>
    </details>
    <div class="cd-row">
      <select data-review-filter v-model="filter" :aria-label="t('筛选音符')">
        <option value="issues">{{t('所有疑点')}}</option><option value="all">{{t('全部音符')}}</option>
        <option v-for="type in ['low','unknown','overlap','repeat','short','offGrid','gap','locked']" :key="type" :value="type">{{names[type]}}</option>
      </select>
      <label class="cd-row"><input type="checkbox" v-model="limit">{{t('仅选段')}}</label>
    </div>
    <div class="cd-row"><small>{{list.length}} {{t('项')}}</small><span class="cd-push"/><button :disabled="!pg" @click="pg--" :aria-label="t('上一页')"><Icon name="prev" :size="12"/></button>
      <small>{{pg+1}} / {{Math.max(1,Math.ceil(list.length/span))}}</small><button :disabled="(pg+1)*span>=list.length" @click="pg++" :aria-label="t('下一页')"><Icon name="next" :size="12"/></button></div>
    <div class="cd-list">
      <button v-for="n in list.slice(pg*span,(pg+1)*span)" :key="n.id" :class="{active:c.focus===n.id}" @click="n.note?emit('choose',n.id):emit('seek',n.sec)">
        <b>{{n.note?noteName(n.note.midi):'…'}}</b><span>{{seconds(n.sec)}}</span><small class="cd-ellipsis">{{n.reasons.map(r=>names[r]).join(' · ')}}</small>
        <small v-if="n.confidence!=null" class="cd-push">{{n.confidence.toFixed(2)}}</small>
      </button>
      <p v-if="!list.length">{{t('没有符合条件的音符。')}}</p>
    </div>
  </section>
</template>
<style scoped>
.short{max-height:126px;overflow:auto}
</style>
