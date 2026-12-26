<script setup>
import {computed,ref,reactive,watch} from 'vue';
import {useCreationStore} from '../../stores/creation.js';
import {t} from '../../core/i18n.js';
import {ensure} from '../../core/creation/document.js';
import {recipePlan,presets,settingsForRecipe} from '../../core/creation/recipes.js';
import {prepareRecipe} from '../../core/creation/recipe-work.js';
import {captureBank,requirements} from '../../core/creation/production.js';
import Icon from '../Icon.vue';
const props=defineProps({rendered:Object,options:Object,busy:Boolean});
const emit=defineEmits(['changed','report','preset']);
const c=useCreationStore();
const project=computed(()=>c.project?.id===props.rendered.source.id?c.project:null);
const assets=computed(()=>project.value?.assets.filter(a=>['audio','video'].includes(a.kind))||[]);
const config=reactive(settingsForRecipe()),rerun=ref(''),phase=ref(''),active=ref(''),pause=ref(false);
const states=ref({}),saving=ref(false);
const labels=computed(()=>({extract:t('提取音频'),transcribe:t('转录'),correct:t('节奏校正'),arrange:t('编配'),
  chart:t('制谱'),render:t('渲染'),deliver:t('转换与交付')}));
const choices=computed(()=>({light:t('柔和'),strict:t('严格'),off:t('关闭'),chamber:t('室内乐'),acoustic:t('原声'),electric:t('电子')}));
const stateText=computed(()=>({cached:t('已复用'),done:t('已完成'),running:t('处理中'),failed:t('失败'),
  paused:t('已暂停'),canceled:t('已取消'),ready:t('已保存')}));
const input=computed(()=>assets.value.find(a=>a.id===config.asset));
const plan=computed(()=>recipePlan(config,props.options,requirements(props.options.formats),captureBank(props.options.mode),input.value));
const canPause=computed(()=>props.busy&&active.value!=='deliver');
let runId='';
function reset(){
  const p=project.value,s=p?.recipes?.find(x=>x.name==='workbench'),job=p?.jobs?.find(x=>x.type==='recipe');
  Object.assign(config,settingsForRecipe(s));
  if(!input.value)config.asset='';
  states.value={};phase.value='';active.value='';pause.value=false;rerun.value='';
  if(job?.version===props.rendered.source.version&&job.first===props.rendered.source.region.first&&job.last===props.rendered.source.region.last){
    phase.value=job.phase==='running'?'paused':job.phase;
    states.value=Object.fromEntries(Object.entries(job.states||{}).map(([k,v])=>[k,v==='running'?'paused':v]));
  }
}
watch(()=>props.rendered,reset,{immediate:true});
function change(){
  phase.value='';states.value={};rerun.value='';
  emit('changed');
}
function choose(name){
  config.correct=name==='edit'?'light':'strict';
  config.arrange=name==='edit'?'off':name==='stage'?'electric':'chamber';
  config.asset='';change();emit('preset',name);
}
async function save(){
  const p=project.value;
  if(!p)return true;
  saving.value=true;
  try{
    const {source}=props.rendered;
    const recipe={name:'workbench',...config,steps:['model','correct','arrange'].map(type=>({type,preset:config[type]}))};
    const job={type:'recipe',version:source.version,first:source.region.first,last:source.region.last,
      states:{...states.value},phase:phase.value||'ready',updated:Date.now()};
    const ok=await c.update({recipes:[recipe,...(p.recipes||[]).filter(x=>x.name!=='workbench')],
      jobs:[job,...(p.jobs||[]).filter(x=>x.type!=='recipe')]});
    if(!phase.value)phase.value=ok?'ready':'failed';
    return ok;
  }finally{saving.value=false;}
}
async function start(options,signal){
  const {source}=props.rendered;
  runId=source.id;
  ensure(!source.id||project.value,'projectChanged');
  const cfg={...config},asset=input.value;
  ensure(!cfg.asset||asset,'missing');
  phase.value='running';states.value={};pause.value=false;
  active.value=plan.value[0].type;
  let fraction=0;
  const notify=async(step,state)=>{
    active.value=step.type;
    states.value[step.type]=state;
    fraction=plan.value.findIndex(s=>s.type===step.type);
    emit('report',labels.value[step.type],fraction/plan.value.length);
    ensure(!runId||project.value?.id===runId&&await save(),c.error||'projectChanged');
    if(state==='running')await new Promise(resolve=>setTimeout(resolve,0));
  };
  const progress=n=>emit('report',labels.value[active.value],(fraction+n)/plan.value.length);
  const selected=rerun.value;rerun.value='';
  const result=await prepareRecipe(props.rendered,options,cfg,{asset,signal,notify,progress,pause:()=>pause.value,rerun:selected});
  if(result.paused)await finish('paused');
  return result;
}
async function finish(state){
  if(active.value&&states.value[active.value]==='running')states.value[active.value]=state;
  phase.value=state;pause.value=false;active.value='';
  if(runId&&project.value?.id===runId)await save();
}
defineExpose({start,finish});
</script>
<template>
  <section class="card recipe" data-recipe>
    <div class="rp-head">
      <h3><Icon name="task" :size="16"/>{{t('批处理配方')}}</h3>
      <span v-if="phase" role="status">{{stateText[phase]}}</span>
      <div class="rp-fill"></div>
      <button class="btn sm" :disabled="busy" @click="choose('edit')">{{t('校正后制谱')}}</button>
      <button class="btn sm" :disabled="busy" @click="choose('listen')">{{t('编配与试听')}}</button>
      <button class="btn sm" :disabled="busy" @click="choose('stage')">{{t('演奏与视频')}}</button>
      <button v-if="project" class="btn sm" :disabled="busy||saving" @click="save"><Icon name="save" :size="13"/>{{t('保存配方')}}</button>
    </div>
    <fieldset :disabled="busy||saving" class="rp-fields" @change="change">
      <label>{{t('素材')}}<select v-model="config.asset" data-rp-input><option value="">{{t('当前选段')}} · MIDI</option>
        <option v-for="a in assets" :key="a.id" :value="a.id">{{a.name}}</option></select></label>
      <label v-if="input">{{t('转录')}}<select v-model="config.model"><option v-for="m in presets.model" :key="m">{{m}}</option></select></label>
      <label v-for="k in ['correct','arrange']" :key="k">{{labels[k]}}<select v-model="config[k]" :data-step-setting="k">
        <option v-for="m in presets[k]" :key="m" :value="m">{{choices[m]}}</option></select></label>
      <label>{{t('单步产物上限')}}<select v-model.number="config.budget"><option v-for="m in [64,128,256]" :key="m" :value="m">{{m}} MiB</option></select></label>
    </fieldset>
    <div class="rp-steps">
      <button v-for="(step,i) in plan" :key="step.type" :data-step="step.type" :data-state="states[step.type]"
        :aria-pressed="rerun===step.type" :disabled="busy||saving" @click="rerun=rerun===step.type?'':step.type">
        <b>{{i+1}}　{{labels[step.type]}}</b>
        <small>{{step.inlet}} → {{step.outlet}}</small>
        <strong>{{stateText[states[step.type]]||choices[step.preset]||step.preset}}</strong>
      </button>
    </div>
    <div class="rp-tail">
      <small>{{rerun?t('从此步骤重跑')+' · '+labels[rerun]:t('点选步骤可从该步重跑。自动复用未变的中间产物，每次交付均另建目录。')}}</small>
      <small v-if="input">{{t('音频选段最长 180 秒')}}</small>
      <button v-if="canPause" class="btn sm" data-recipe-pause :disabled="pause" @click="pause=true">{{pause?t('正在完成当前步骤'):t('本步后暂停')}}</button>
    </div>
  </section>
</template>
<style scoped>
.recipe{display:grid;gap:var(--sp-3);margin-bottom:var(--space);padding:16px;min-width:0}
.rp-head,.rp-tail,.rp-head h3{display:flex;flex-wrap:wrap;align-items:center;gap:var(--sp-2);margin:0}
.rp-head h3{font-size:var(--fs-md)}.rp-head span{color:var(--accent)}.rp-fill{flex:1}
.rp-fields,.rp-steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(136px,1fr));gap:var(--sp-2);border:0;padding:0;margin:0;min-width:0}
.rp-fields label{display:grid;min-width:0;gap:var(--sp-1);color:var(--steel)}
.rp-fields select{min-width:0;width:100%;height:32px;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--surface);color:var(--ink)}
.rp-steps button{display:grid;align-content:start;gap:var(--sp-1);min-width:0;min-height:85px;overflow-wrap:anywhere;text-align:left;border-radius:var(--r-sm);padding:12px;
  color:var(--ink);background:color-mix(in srgb,var(--accent) 5%,transparent);border:1px solid var(--border)}
.rp-steps button:not(:disabled):hover,.rp-steps [aria-pressed=true],.rp-steps [data-state=running]{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 14%,transparent)}
.rp-steps button:disabled{opacity:1}.rp-steps strong{color:var(--accent);font-size:var(--fs-sm)}
.rp-steps small,.rp-tail small{font-size:var(--fs-sm);color:var(--steel);line-height:1.5}
.rp-tail .btn{margin-left:auto}
</style>
