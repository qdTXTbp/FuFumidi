<script setup>
import {computed,watch,ref,reactive,onBeforeUnmount} from 'vue';
import {useCreationStore} from '../../stores/creation.js';
import {arrangedDocument} from '../../core/creation/takes.js';
import {automaticBeats,clock,quantize,retime,setTempo} from '../../core/creation/document.js';
import {arrange,editMarker,PARTS,proposeForm} from '../../core/creation/arrangement.js';
import {CURVES,expressive} from '../../core/creation/expression.js';
import {labels,seconds} from '../../core/creation/labels.js';
import {t} from '../../core/i18n.js';
import Icon from '../Icon.vue';
const emit=defineEmits(['play','seek','stop']);
const c=useCreationStore(),names=computed(labels);
const bpm=ref(120),preserve=ref(true),pickup=ref(0),meter=ref(4),strength=ref(85),detected=ref('');
const time=computed(()=>clock(c.doc));
const cursor=computed(()=>time.value.tick(c.playhead));
const markerKind=ref('chord'),phraseSize=ref(4),part=ref(''),mname=ref(''),page=ref(0);
const marks=computed(()=>c.doc.markers.filter(m=>m.kind===markerKind.value));
const selected=computed(()=>c.doc.markers.find(m=>m.id===part.value));
const parts=ref([...PARTS]),style=ref('chamber'),variant=ref(0),difficulty=ref(2),programs=reactive({});
const amount=ref(85),freq=ref(5.5),kind=ref('velocity'),swing=ref(0),seed=ref(772),channel=ref(0);
const points=ref([{x:0,y:.45},{x:.5,y:.85},{x:1,y:.62}]);
const coords=computed(()=>points.value.map(p=>(p.x*240)+','+(94-p.y*92)).join(' '));
const previewName=ref('');
const presets=computed(()=>[{name:t('渐强'),levels:[.2,.5,.92]},{name:t('渐弱'),levels:[.94,.58,.22]},
  {name:t('起伏'),levels:[.36,.84,.38]},{name:t('平直'),levels:[.5,.5,.5]}]);
const gridSteps=[1,2,3,4,6,8,12,16];
function reset(){
  emit('stop');c.preview=null;previewName.value='';
}
function tryPreview(build,title){
  reset();c.error='';
  try{c.preview={doc:build(),title};previewName.value=title;}
  catch(err){c.error=err.message;}
}
function detect(){
  try{
    const test=automaticBeats(c.doc,c.region);
    detected.value=test.onsets+' · '+test.bpm+' BPM';bpm.value=test.bpm;c.error='';
  }catch(err){c.error=err.message;}
}
function tempoHere(tick){
  const value=bpm.value;
  c.edit(d=>setTempo(d,tick,value,preserve.value),t('速度地图')+' · '+value+' BPM','tempo');
}
function snap(){
  tryPreview(()=>quantize(c.doc,{region:c.region,trackId:c.track,strength:strength.value/100,step:meter.value}),t('吸附节拍'));
}
function arrangeSelection(){
  tryPreview(()=>arrangedDocument(c.doc,{arrangement_strength:strength.value,arrangement_step:meter.value},
    {region:c.region,trackId:c.track}),t('智能编排'));
}
function generate(index){
  variant.value=index;
  const choices={};
  for(const role of parts.value)if(programs[role]!==''&&programs[role]!=null)choices[role]=programs[role];
  tryPreview(()=>arrange(c.doc,{region:c.region,trackId:c.track,style:style.value,variant:index,
    difficulty:difficulty.value,roles:parts.value,programs:choices}),t('编配候选')+' '+String.fromCharCode(65+index));
}
function expression(){
  tryPreview(()=>expressive(c.doc,{region:c.region,kind:kind.value,points:points.value,trackId:c.current?.id,
    channel:channel.value,amount:amount.value/100,frequency:freq.value,swing:swing.value/1000,seed:seed.value}),names.value[kind.value]);
}
function preset(values){
  points.value=values.map((y,i)=>({x:i/(values.length-1),y}));
}
function draw(e){
  if(e.type==='pointerdown'){
    e.currentTarget.setPointerCapture(e.pointerId);
  }else if(!e.currentTarget.hasPointerCapture(e.pointerId))return;
  const box=e.currentTarget.getBoundingClientRect();
  const x=Math.round(Math.min(1,Math.max(0,(e.clientX-box.left)/box.width))*24)/24;
  const y=Math.min(1,Math.max(0,1-(e.clientY-box.top)/box.height));
  points.value=points.value.filter(p=>p.x!==x).concat({x,y}).sort((a,b)=>a.x-b.x);
}
watch(()=>c.doc,doc=>{if(doc){pickup.value=doc.pickup;bpm.value=Math.round(clock(doc).bpm(cursor.value)*100)/100;}},{immediate:true});
watch(()=>c.current,t=>channel.value=t?.ch??0,{immediate:true});
watch([()=>c.panel,()=>c.track,()=>c.startBar,()=>c.endBar],reset);
watch(markerKind,()=>{page.value=0;part.value='';});
watch(selected,v=>{mname.value=v?.name||'';});
onBeforeUnmount(()=>{if(c.preview)reset();});
</script>
<template>
  <section class="cd-panel">
    <h3>{{names[c.panel]}}<small>{{t('小节')}} {{c.region.first}} – {{c.region.last}}</small></h3>
    <div class="cd-box" v-if="c.preview">
      <b>{{t('试听草稿')}} · {{previewName}}</b>
      <div class="cd-row cd-wrap">
        <button @click="emit('play',c.region.from)"><Icon name="play" :size="13"/>{{t('试听')}}</button>
        <button class="cd-primary" data-apply-draft :disabled="c.busy" @click="c.edit(c.preview.doc,previewName,c.panel)">{{t('另存版本')}}</button>
        <button @click="reset">{{t('放弃')}}</button>
      </div>
    </div>
    <template v-if="c.panel==='tempo'">
      <p>{{t('拖动拍点时保留原始发声时间。也可以从播放头插入速度变化。')}}</p>
      <div class="cd-row"><b>{{seconds(c.playhead)}}</b><small class="cd-push">{{cursor}} tick · {{time.bpm(cursor).toFixed(2)}} BPM</small></div>
      <div class="cd-box">
        <label class="cd-row">BPM<input data-creation-bpm type="number" min="10" max="480" step=".1" v-model.number="bpm"><button @click="detect">{{t('自动估速')}}</button></label>
        <small v-if="detected">{{t('起音数')}} {{detected}}</small>
        <label class="cd-row"><input type="checkbox" v-model="preserve">{{t('保持演奏时间')}}</label>
        <div class="cd-row cd-wrap">
          <button @click="tempoHere(0)">{{t('从曲首设置')}}</button>
          <button data-set-tempo class="cd-primary" @click="tempoHere(cursor)">{{t('在此设置')}}</button>
        </div>
      </div>
      <label class="cd-row">{{t('弱起')}} · tick<input type="number" v-model.number="pickup" min="0" :max="c.doc.tpb*16">
        <button @click="c.edit(d=>({...d,pickup:Math.round(Math.min(d.tpb*16,Math.max(0,pickup)))}),t('弱起'),'pickup')">{{t('应用')}}</button>
      </label>
      <div class="cd-box">
        <b>{{t('吸附节拍')}}</b>
        <label class="cd-row">{{t('每拍等分')}}<select v-model.number="meter"><option v-for="val in gridSteps" :key="val" :value="val">{{val}}</option></select></label>
        <label class="cd-row">{{t('强度')}}<input type="range" min="0" max="100" v-model.number="strength">{{strength}}%</label>
        <div class="cd-row">
          <button data-grid-draft @click="snap">{{t('预览量化版本')}}</button>
          <button v-if="[2,3,4,6,8].includes(meter)" data-arrange-draft @click="arrangeSelection">{{t('预览智能编排')}}</button>
        </div>
      </div>
      <h4>{{t('速度变化')}} · {{time.map.length}}</h4>
      <div class="cd-row" v-for="p in time.map.filter(p=>p.tick>=c.region.start&&p.tick<c.region.end).slice(0,160)" :key="p.tick">
        <button class="cd-flex" @click="emit('seek',p.sec);bpm=Number((6e7/p.us).toFixed(2))">{{seconds(p.sec)}} · {{(6e7/p.us).toFixed(2)}} BPM</button>
        <button v-if="p.tick" :aria-label="t('移除速度点')" @click="c.edit(d=>retime(d,d.tempos.filter(e=>e.tick!==p.tick),preserve),t('移除速度点'),'tempo')"><Icon name="trash" :size="13"/></button>
      </div>
    </template>
    <template v-else-if="c.panel==='arrange'">
      <p>{{t('按当前声部分析调性和曲式，手动修正的标记会在下次分析时保留。')}}</p>
      <div class="cd-row">
        <select v-model.number="phraseSize" :aria-label="t('乐句长度')"><option v-for="n in [1,2,4,8]" :key="n" :value="n">{{n}} {{t('小节')}}</option></select>
        <button data-form class="cd-primary" @click="c.edit(d=>proposeForm(d,{trackId:c.track,phraseLength:phraseSize}),t('和声与曲式'),'analysis')">{{t('分析曲式')}}</button>
      </div>
      <template v-if="c.doc.markers.length">
        <div class="cd-row">
          <select v-model="markerKind" :aria-label="t('标记类型')"><option v-for="key in ['key','chord','phrase','section']" :key="key" :value="key">{{names[key]}}</option></select>
          <small>{{marks.length}}</small>
          <button :disabled="!page" @click="page--" :aria-label="t('上一页')"><Icon name="prev" :size="12"/></button>
          <button :disabled="(page+1)*12>=marks.length" @click="page++" :aria-label="t('下一页')"><Icon name="next" :size="12"/></button>
        </div>
        <div class="cd-row cd-wrap">
          <button v-for="m in marks.slice(page*12,(page+1)*12)" :key="m.id" :class="{active:m.id===part}" @click="part=m.id;emit('seek',time.sec(m.tick))">
            <Icon v-if="m.locked" name="lock" :size="11"/>{{m.name}} <Icon v-if="m.repeatOf!=null" name="loop" :size="12"/>
          </button>
        </div>
        <div v-if="selected" class="cd-box">
          <small>{{selected.source==='user'?t('人工标记'):t('算法建议')}} · {{seconds(time.sec(selected.tick))}} – {{seconds(time.sec(selected.end))}}</small>
          <button v-if="selected.repeatOf!=null" @click="emit('seek',time.sec(selected.repeatOf))">{{t('定位重复乐句的首次出现')}}</button>
          <div class="cd-row"><input v-model="mname" :disabled="selected.locked" :aria-label="t('标记名称')">
            <button :disabled="selected.locked" @click="c.edit(d=>editMarker(d,part,{name:mname}),t('人工标记'),'marker')">{{t('修正')}}</button>
            <button :aria-label="selected.locked?t('解锁'):t('锁定')" @click="c.edit(d=>editMarker(d,part,{locked:!selected.locked}),t('标记锁定'),'marker')"><Icon :name="selected.locked?'lock':'unlock'" :size="13"/></button>
          </div>
        </div>
      </template>
      <h4>{{t('编配助手')}}</h4>
      <div class="cd-grid">
        <label>{{t('风格')}}<select v-model="style"><option v-for="s in ['chamber','acoustic','electric']" :value="s" :key="s">{{names[s]}}</option></select></label>
        <label>{{t('难度')}}<select v-model.number="difficulty"><option v-for="n in 3" :key="n" :value="n">{{n}}</option></select></label>
      </div>
      <div v-for="role in PARTS" :key="role" class="cd-row cd-voice-choice">
        <label class="cd-row cd-flex"><input type="checkbox" :value="role" v-model="parts">{{names[role]}}</label>
        <input v-if="role!=='drums'" type="number" min="0" max="127" v-model.number="programs[role]" :placeholder="t('自动音色')" :aria-label="names[role]+' GM'">
        <small v-else>GM · 10</small>
      </div>
      <small>{{t('音色编号采用 GM 0 至 127。局部重算保留原轨音色和锁定音符。')}}</small>
      <div class="cd-row cd-wrap">
        <button v-for="(item,i) in ['A','B','C']" :key="item" :data-take="item" :class="{active:c.preview&&variant===i}" :disabled="!parts.length" @click="generate(i)">{{t('候选')}} {{item}}</button>
      </div>
    </template>
    <template v-else>
      <p>{{t('编辑当前声部在选段内的演奏曲线。控制器会影响同一通道上所有发声的音符。')}}</p>
      <b>{{c.current?.name}}</b>
      <div class="cd-row">
        <select v-model="kind" data-curve-kind :aria-label="t('曲线类型')"><option v-for="k in CURVES" :key="k" :value="k">{{names[k]}}</option></select>
        <select v-model.number="channel" :aria-label="t('通道')"><option v-for="n in 16" :key="n" :value="n-1">CH {{n}}</option></select>
      </div>
      <svg viewBox="0 0 240 96" class="curve" preserveAspectRatio="none" @pointerdown="draw" @pointermove="draw">
        <path d="M0 48H240 M60 0V96 M120 0V96 M180 0V96" stroke="var(--hairline)" fill="none"/>
        <polyline :points="coords" fill="none" stroke="var(--accent)" stroke-width="2"/>
        <circle v-for="p in points" :key="p.x" :cx="p.x*240" :cy="94-p.y*92" r="2.5" fill="var(--accent)"/>
      </svg>
      <div class="cd-row cd-wrap"><button v-for="p in presets" :key="p.name" @click="preset(p.levels)">{{p.name}}</button></div>
      <label class="cd-row">{{t('强度')}}<input type="range" min="0" max="100" v-model.number="amount">{{amount}}%</label>
      <label v-if="kind==='vibrato'" class="cd-row">Hz<input type="number" min="1" max="14" step=".1" v-model.number="freq"></label>
      <div v-if="kind==='humanize'" class="cd-grid">
        <label>{{t('摇摆')}} · ms<input type="number" min="0" max="100" v-model.number="swing"></label>
        <label>{{t('随机种子')}}<input type="number" v-model.number="seed"></label>
      </div>
      <button class="cd-primary" data-curve-draft :disabled="!c.current||c.current.locked" @click="expression">{{t('预览曲线')}}</button>
      <p>{{t('MIDI 可保留控制器、触后和弯音。MusicXML 与纸谱只能表达其中部分信息。')}}</p>
    </template>
  </section>
</template>
<style scoped>
.cd-voice-choice label {flex:1 1 auto;white-space:normal;min-width:7ch}
.cd-voice-choice input[type=number]{flex:0 1 46%;max-width:130px}

.curve{width:100%;height:104px;flex:none;touch-action:none;cursor:crosshair;border:1px solid var(--hairline);border-radius:var(--r-md);background:var(--surface)}
</style>
