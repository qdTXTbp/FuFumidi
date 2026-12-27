<script setup>
import {computed,ref,watch,onBeforeUnmount} from 'vue';
import {useCreationStore} from '../../stores/creation.js';
import {t} from '../../core/i18n.js';
import {noteName} from '../../core/util.js';
import {labels,seconds} from '../../core/creation/labels.js';
import {clock,keyId} from '../../core/creation/document.js';
import {editNote,reconcile} from '../../core/creation/review.js';
import {reviewAudio} from '../../core/creation/listening.js';
import {makeAsset} from '../../core/creation/repository.js';
import Icon from '../Icon.vue';
const c=useCreationStore(),props=defineProps({notes:Array,gaps:Array,audio:Object,threshold:Number});
const emit=defineEmits(['seek','choose','threshold','play','insert','stop']);
const names=computed(labels);
const filter=ref('issues'),pg=ref(0),limit=ref(false),engine=ref('basic'),policy=ref('review'),candidate=ref('');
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
const options=computed(()=>retry.value?retry.value.proposal.tracks.filter(t=>t.notes.length):[]);
function update(){
  if(!retry.value)return;
  try{
    result.value=reconcile(c.doc,retry.value.proposal,{...retry.value.align,policy:policy.value,candidateTrack:candidate.value});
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
    const check=await reviewAudio(props.audio,c.doc,{region,model:engine.value,trackId,id});
    if(task.value!==id)return;
    retry.value=check;
    policy.value='review';candidate.value='';
    update();
  }catch(e){if(task.value===id&&e.message!=='canceled')c.error=e.message;}
  finally{if(task.value===id)task.value='';}
}
async function apply(){
  if(!result.value||policy.value==='review')return;
  const next=result.value,entry=retry.value;
  const report={...entry.report,policy:policy.value,updated:next.updated,removed:next.removed,added:next.added};
  const parents=c.audio?[c.audio.id]:[];
  try{
    const file=await makeAsset({name:entry.report.model+'-'+entry.align.region.first+'.mid',kind:'midi',bytes:entry.bytes,
      parents,version:c.project.head});
    if(await c.edit(next.doc,t('局部复核')+' · '+engine.value,'recheck',report,[file]))reset();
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
    <div class="cd-box">
      <div class="cd-row"><span class="cd-ellipsis">{{c.doc.source?.engine||'MIDI'}} {{c.doc.source?.model}}</span><small class="cd-push">{{known}} / {{subset.length}}</small></div>
      <p v-if="!known">{{t('此引擎未提供音符置信度。仍可按节奏和重叠情况复核。')}}</p>
      <template v-else>
        <p>{{t('Basic Pitch 显示音符区间的平均帧激活值，仅供筛查。')}}</p>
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
    <details class="cd-box">
      <summary>{{t('局部多模型复核')}}</summary>
      <p>{{t('仅处理选中小节，与当前声部对照。手动锁定的音符会保留。')}}</p>
      <p>{{regionText}} · {{c.current?.name}}</p>
      <p v-if="!audio">{{t('请在素材关系中添加原音频，或从转录结果打开工程。')}}</p>
      <div class="cd-row">
        <select :disabled="!!task" v-model="engine" :aria-label="t('复核模型')">
          <option value="basic">Basic Pitch</option><option value="piano_pt">Piano PT</option>
          <option value="miros">MIROS</option><option value="dettato">Dettato</option>
          <option value="piano_onnx">Piano CRNN · ONNX</option><option value="muscriptor">MuScriptor S</option>
          <option value="yourmt3">YourMT3+</option><option value="aria">Aria</option>
          <option value="hft">hFT</option><option value="transkun">TransKun</option>
        </select>
        <button v-if="task" @click="reset">{{t('取消')}}</button>
        <button v-else data-local-review class="cd-primary" :disabled="!audio||!c.current||c.busy" @click="run">{{t('复核选段')}}</button>
      </div>
      <p v-if="task">{{t('正在复核选段…')}}</p>
      <template v-if="retry">
        <p>{{retry.report.model}} · {{retry.report.elapsed}} ms · {{t('与当前版本一致度')}} {{(retry.report.agreement.f1*100).toFixed(1)}}%</p>
        <select v-model="candidate" :aria-label="t('复核声部')"><option value="">{{t('自动匹配声部')}}</option><option v-for="tr in options" :key="tr.id" :value="tr.id">{{tr.name}}</option></select>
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
