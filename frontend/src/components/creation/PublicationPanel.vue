<script setup>
import {computed,ref,reactive,shallowRef,watch,onBeforeUnmount,onDeactivated} from 'vue';
import {useAppStore} from '../../stores/app';
import {useCreationStore} from '../../stores/creation.js';
import {useUpdateGuard} from '../../core/updateGuard';
import {recordExport} from '../../core/export_history.js';
import {t} from '../../core/i18n.js';
import {explanation,seconds} from '../../core/creation/labels.js';
import {defaultOptions,types,estimateWork,presetFormats,captureBank,masterWav,moviePainter,publishWork} from '../../core/creation/production.js';
import {drawWaterfall2} from '../../core/viz/waterfall2.js';
import RecipeEditor from './RecipeEditor.vue';
import Icon from '../Icon.vue';

const props=defineProps({rendered:Object,options:Array,mode:String,rate:Number});
defineEmits(['source','open','route']);
const app=useAppStore(),c=useCreationStore();
const o=reactive({...defaultOptions(),mode:props.mode||'auto',rate:[32000,44100,48000,88200,96000].includes(props.rate)?props.rate:44100});
const groups=computed(()=>[
  [t('继续编辑'),['midi','midi0','musicxml','mxl','daw']],
  [t('乐谱'),['pdf','png']],
  [t('混音与分轨'),['wav','flac','mp3','m4a','aac','ogg','opus','stems']],
  [t('可视化视频'),['mp4','webm']],[t('音游关卡'),['level']],
]);
const profiles=computed(()=>({edit:t('继续编辑'),listen:t('试听与交付'),parts:t('分轨'),score:t('乐谱'),stage:t('分享演奏'),complete:t('完整作品')}));
const themes=computed(()=>({performance:t('默认'),midnight:t('极光'),paper:t('极简')}));
const plans=computed(()=>estimateWork(props.rendered,o)),needs=computed(()=>plans.value.needs);
const support=computed(()=>!!window.fuBridge?.publishWork);
const busy=ref(false),result=shallowRef(),status=ref(''),failure=ref(''),warning=ref(''),free=ref(0),progress=ref(0);
const player=ref(),playing=ref(false),preparing=ref(false),time=ref(0);
const stored=ref(false);
const canvas=ref(),key='fufumidi.production.options.1';
let controller,prelisten,objectUrl,paint,raf;
const recipe=ref();
const recipeMode=computed(()=>c.renderTab==='recipes');
const blocked=computed(()=>!support.value||busy.value||!o.allow||!!plans.value.error||needs.value.level&&!o.credit.trim());
const options=()=>JSON.parse(JSON.stringify(o));
const active=computed(()=>Object.keys(presetFormats).find(k=>presetFormats[k].length===o.formats.length&&presetFormats[k].every(f=>o.formats.includes(f))));
const selectedSource=computed(()=>props.rendered?.source);
const disk=bytes=>bytes>=1024**3?(bytes/1024**3).toFixed(2)+' GiB':Math.max(.01,bytes/1024**2).toFixed(2)+' MiB';
const bank=computed(()=>captureBank(o.mode));
const formatName=key=>key==='level'?t('音游关卡')+' · '+types[key]:key==='stems'?t('分轨')+' · ZIP':types[key];
const labels=computed(()=>Object.fromEntries(Object.keys(types).map(k=>[k,formatName(k)])));
const scene=computed(()=>needs.value.video?o.scene:'performance');
useUpdateGuard(()=>busy.value?'WORK_ACTIVE':null);
function chooseProfile(k){
  o.formats=[...presetFormats[k]];
  if(o.formats.includes('flac')&&o.bits===32)o.bits=24;
}
function store(){
  const {allow,credit,...rest}=options();
  try{localStorage.setItem(key,JSON.stringify(rest));stored.value=true;app.toast(t('预设已保存'),'ok');}
  catch{failure.value=explanation('projectStorage');}
}
function recall(){
  try{
    const data=JSON.parse(localStorage.getItem(key));
    const base=defaultOptions();
    for(const k of Object.keys(base))if(typeof data[k]===typeof base[k]&&k!=='credit'&&k!=='allow'&&k!=='formats')o[k]=data[k];
    o.formats=data.formats.filter(k=>Object.hasOwn(types,k));
    o.allow=false;
  }catch{app.toast(t('无法读取预设'),'warn');}
}
try{stored.value=!!localStorage.getItem(key);}catch{}
function stop(){
  prelisten?.abort();prelisten=null;preparing.value=false;
  cancelAnimationFrame(raf);
  if(player.value){player.value.pause();player.value.removeAttribute('src');player.value.load();}
  if(objectUrl)URL.revokeObjectURL(objectUrl);
  objectUrl=null;playing.value=false;time.value=0;
}
function playEnd(){playing.value=false;cancelAnimationFrame(raf);}
function cue() {
  if(!player.value)return;
  time.value=player.value.currentTime||0;
  paint?.(time.value);
  if(playing.value)raf=requestAnimationFrame(cue);
}
function redraw(){
  if(!canvas.value||!props.rendered)return;
  paint=moviePainter(canvas.value,props.rendered.song,{scene:scene.value,height:360},drawWaterfall2);
  paint(time.value);
}
async function audition(){
  if(preparing.value){stop();return;}
  if(playing.value){player.value.pause();playing.value=false;cancelAnimationFrame(raf);return;}
  const task=prelisten=new AbortController();
  failure.value='';
  try{
    const {song}=props.rendered;
    if(app.playing)await app.togglePlay();
    if(!objectUrl){
      preparing.value=true;
      const wav=await masterWav(song,options(),captureBank(o.mode),task.signal,n=>{if(!task.signal.aborted)progress.value=n;});
      task.signal.throwIfAborted();
      objectUrl=URL.createObjectURL(new Blob([wav],{type:'audio/wav'}));
      player.value.src=objectUrl;
    }
    await player.value.play();
    task.signal.throwIfAborted();
    playing.value=true;cue();
  } catch(e) {if(!task.signal.aborted)failure.value=explanation(e.message);}
  finally{if(prelisten===task)preparing.value=false;}
}
function scrub(e){
  if(!objectUrl)return;
  const next=Number(e.target.value);player.value.currentTime=next;time.value=next;paint?.(next);
}
function report(title,value,available){
  status.value=title;progress.value=value;if(available)free.value=available;
}
function cancel(){controller?.abort();}
async function record(r,src){
  for(const f of r.manifest.files)
    recordExport({kind:types[f.kind],name:f.name,path:r.path+'/'+f.name});
  if(!src.id)return;
  const bytes=new TextEncoder().encode(JSON.stringify(r.manifest,null,2)+'\n');
  const entries=[{name:'manifest.json',kind:'export',version:src.version,bytes,path:r.path+'/manifest.json',
    parents:(src.inputs||[]).map(a=>a.id).filter(Boolean)}];
  for(const f of r.manifest.files)
    entries.push({kind:f.kind==='level'?'chart':'export',name:f.name,path:r.path+'/'+f.name,size:f.size,
      version:src.version,sha256:f.sha256,embedded:false});
  if(!await c.attach(entries,src.id))warning.value=t('成品已保存，未能写入工程记录。请保留清单。');
}
async function run(){
  if(blocked.value||c.producing)return;
  stop();
  controller=new AbortController();
  busy.value=c.producing=true;
  failure.value=warning.value='';free.value=0;result.value=null;progress.value=0;
  const source=selectedSource.value,editor=recipeMode.value?recipe.value:null;
  const prefs=options();
  try {
    const work=editor?await editor.start(prefs,controller.signal):{rendered:props.rendered};
    if(work.paused){status.value=t('已暂停');return;}
    const out=await publishWork(work.rendered.source,prefs,{signal:controller.signal,...work,report});
    result.value=out;
    try{await editor?.finish('done');await record(out,work.rendered.source);}catch{warning.value=t('成品已保存，未能写入工程记录。请保留清单。');}
    app.toast(t('导出完成')+' · '+out.manifest.files.length,'ok');
  } catch(e) {
    await editor?.finish(e.name==='AbortError'?'canceled':'failed');
    if(e.name==='AbortError'){status.value=t('已取消');progress.value=0;}
    else failure.value=[explanation(e.message),e.detail].filter(Boolean).join(' · ');
  } finally {controller=null;c.producing=busy.value=false;}
}
async function reveal(){
  const r=await window.fuBridge.publishWork({op:'reveal',path:result.value.path});
  if(!r.ok)failure.value=explanation(r.error);
}
watch(()=>props.rendered,()=>{o.allow=false;stop();failure.value='';if(!busy.value){result.value=null;status.value='';}});
watch([()=>props.rendered,canvas,scene],redraw,{immediate:true,flush:'post'});
watch(()=>[o.gain,o.rate,o.mode,o.lufs,o.channels,o.bits,o.tail],()=>{stop();redraw();});
watch(()=>[...o.formats],()=>{o.allow=false;});
watch(()=>c.opened,x=>{if(x)stop();});
onDeactivated(stop);
onBeforeUnmount(()=>{stop();cancel();});
</script>

<template>
  <section class="publication" data-publication>
    <div v-if="!rendered" class="card pub-empty">
      <Icon name="layers" :size="30"/>
      <b>{{t('从工程或当前曲目选择一段音乐')}}</b>
      <div><button class="btn" @click="$emit('open')">{{t('打开工程')}}</button>
      <button v-if="app.currentSong?.song" class="btn primary" @click="$emit('source')">{{t('当前曲目')}}</button></div>
    </div>
    <template v-else>
      <RecipeEditor v-if="recipeMode" ref="recipe" :options="o" :rendered="rendered" :busy="busy"
        @changed="o.allow=false" @report="report" @preset="chooseProfile"/>
      <fieldset class="pub-grid" :disabled="busy">
        <section class="card pub-deliver">
          <h3>{{t('输出清单')}} <small>{{o.formats.length}} · manifest.json</small></h3>
          <div class="pub-tags">
            <button v-for="(title,key) in profiles" :key="key" :data-purpose="key" :aria-pressed="active===key" @click="chooseProfile(key)">{{title}}</button>
          </div>
          <div class="pub-row" v-for="[title,formats] in groups" :key="title">
            <strong>{{title}}</strong>
            <div class="pub-cells">
              <label v-for="f in formats" :key="f" :class="{checked:o.formats.includes(f)}">
                <input type="checkbox" :value="f" :data-product="f" v-model="o.formats"/> {{labels[f]}}
              </label>
            </div>
          </div>
          <div class="pub-saved">
            <button class="btn sm" @click="store"><Icon name="save" :size="13"/>{{t('保存预设')}}</button>
            <button v-if="stored" class="btn sm" @click="recall">{{t('使用上次预设')}}</button>
          </div>
        </section>
        <section class="card pub-screen">
          <canvas ref="canvas" :aria-label="t('预览')"></canvas>
          <div class="pub-player">
            <button class="btn sm" data-audition :disabled="!rendered.stems.length||plans.error==='tooLarge'" @click="audition">
              <Icon :name="playing?'pause':'play'" :size="13"/>{{preparing?t('取消'):playing?t('暂停'):t('试听')}}
            </button>
            <audio ref="player" @ended="playEnd" hidden/>
            <input :aria-label="t('播放位置')" type="range" min="0" :max="plans.sec" step="0.01" :value="time" @input="scrub" :disabled="!objectUrl"/>
            <span>{{seconds(time)}} / {{seconds(plans.sec)}}</span>
          </div>
          <div class="pub-readout">
            <b>{{rendered.stems.length}} {{t('声部')}}</b>
            <span v-if="needs.video">{{plans.frames}} {{t('帧')}}</span>
            <span v-if="plans.bytes">{{t('音视频估算')}} ≈ {{disk(plans.bytes)}}</span>
            <span v-if="free">{{t('磁盘可用')}} {{disk(free)}}</span>
          </div>
          <small>{{t('原速渲染，保持同一起点。分轨保留各轨增益，响度与限幅只应用于混音。')}}</small>
        </section>
        <section class="card pub-spec" v-if="needs.sound||needs.level">
          <h3>{{t('成品规格')}} <small v-if="needs.sound">{{bank.name}}</small></h3>
          <div class="pub-fields" v-if="needs.sound">
            <label>{{t('音色风格')}}<select class="select-input" v-model="o.mode"><option v-for="[id,n] in options" :key="id" :value="id">{{t(n)}}</option></select></label>
            <label>{{t('采样率')}}<select class="select-input" v-model.number="o.rate"><option v-for="n in [32000,44100,48000,88200,96000]" :key="n" :value="n">{{n}} Hz</option></select></label>
            <label>{{t('位深')}}<select class="select-input" v-model.number="o.bits"><option v-for="n in [16,24,32]" :key="n" :value="n">{{n}} {{n===32?'float':'bit'}}</option></select></label>
            <label>{{t('声道')}}<select class="select-input" v-model.number="o.channels"><option value="1">{{t('单声道')}}</option><option value="2">{{t('立体声')}}</option></select></label>
            <label>{{t('码率')}}<select class="select-input" v-model.number="o.kbps"><option v-for="n in [96,128,192,256,320]" :key="n" :value="n">{{n}} kbps</option></select></label>
            <label>{{t('尾音')}}<select class="select-input" v-model.number="o.tail"><option v-for="n in [0,.5,1,1.5,2,3,4,6]" :key="n" :value="n">{{n}} s</option></select></label>
            <label>{{t('响度目标')}}<select class="select-input" v-model.number="o.lufs"><option :value="0">{{t('关闭')}}</option><option v-for="n in [-14,-16,-18,-23]" :key="n" :value="n">{{n}} LUFS</option></select></label>
            <label>{{t('增益')}} · {{Math.round(o.gain*100)}}%<input type="range" min="0" max="2" step=".01" v-model.number="o.gain"/></label>
          </div>
          <div class="pub-fields" v-if="needs.video">
            <label>{{t('谱面主题')}}<select v-model="o.scene" class="select-input"><option v-for="(n,k) in themes" :key="k" :value="k">{{n}}</option></select></label>
            <label>{{t('分辨率')}}<select data-movie-size class="select-input" v-model.number="o.height"><option v-for="n in [360,540,720,1080]" :key="n" :value="n">{{n*16/9}} × {{n}}</option></select></label>
            <label>{{t('帧率')}}<select class="select-input" v-model.number="o.fps"><option v-for="n in [24,25,30,50,60]" :key="n" :value="n">{{n}} fps</option></select></label>
            <label>{{t('画质')}}<select class="select-input" v-model.number="o.crf"><option :value="16">{{t('高')}}</option><option :value="20">{{t('标准')}}</option><option :value="24">{{t('小体积')}}</option></select></label>
          </div>
          <div class="pub-fields" v-if="needs.level">
            <label>{{t('键位')}}<select class="select-input" v-model.number="o.lanes"><option :value="4">4K</option><option :value="6">6K</option></select></label>
            <label>{{t('难度')}}<select class="select-input" v-model.number="o.level"><option v-for="n in 15" :key="n" :value="n">Lv.{{n}}</option></select></label>
            <label class="pub-credit">{{t('素材署名')}}<input data-credit class="select-input" maxlength="160" v-model.trim="o.credit"/></label>
          </div>
        </section>
        <section class="card pub-summary">
          <h3>{{t('发布前检查')}}</h3>
          <p>{{t('只在所选目录新建文件夹，不上传。清单包含版本、选段、依赖和文件校验值。')}}</p>
          <p v-if="needs.score">{{t('鼓组按 MIDI 键号保留。弯音与控制器另存 MIDI。')}}</p>
          <p v-if="o.formats.includes('daw')">{{t('DAWproject 仅记录初始速度与拍号，不包含插件。')}}</p>
          <p v-if="needs.level">{{t('关卡会内嵌选段 MIDI 和署名，分享前请核对授权。')}}</p>
          <p v-if="o.formats.includes('opus')||o.formats.includes('webm')">{{t('Opus 使用 48 kHz 编码。')}}</p>
          <p v-if="!o.tail&&needs.sound">{{t('尾音为零会在选段末尾截断声音。')}}</p>
          <div class="pub-list">
            <span v-for="kind in o.formats" :key="kind">{{labels[kind]}}</span><span>manifest.json</span>
          </div>
          <label class="pub-rights" data-mcp-sensitive><input type="checkbox" data-rights v-model="o.allow"/> {{t('已核对清单和素材授权，允许导出所选内容')}}</label>
        </section>
      </fieldset>
      <div class="pub-action">
        <div class="pub-msg" aria-live="polite">
          <strong v-if="failure" role="alert" class="pub-warn">{{failure}}</strong>
          <span v-else-if="!support">{{t('请在桌面版中导出作品')}}</span>
          <span v-else-if="plans.error">{{explanation(plans.error)}}</span>
          <span v-else-if="needs.level&&!o.credit">{{t('请填写关卡素材署名')}}</span>
          <span v-else>{{status||t('准备就绪')}}</span>
          <small v-if="warning">{{warning}}</small>
          <progress v-if="busy||preparing" :value="progress" max="1"/>
        </div>
        <button v-if="busy" class="btn sm" @click="cancel">{{t('取消导出')}}</button>
        <button v-else class="btn primary" data-publish-work :disabled="blocked" @click="run"><Icon name="export" :size="14"/>{{recipeMode?t('运行或继续'):t('导出作品')}} · {{o.formats.length}}</button>
      </div>
      <details v-if="result" class="card pub-result" open>
        <summary>{{t('成品已校验')}} · {{result.manifest.files.length}} · {{result.path}}</summary>
        <button class="btn sm" @click="reveal">{{t('打开输出目录')}}</button>
        <div v-for="f in result.manifest.files" :key="f.name"><b>{{f.name}}</b><span>{{disk(f.size)}}</span><code :title="f.sha256">{{f.sha256}}</code></div>
      </details>
    </template>
  </section>
</template>
<style scoped>
.publication{container:publish / inline-size;--space:var(--sp-3,12px);font-size:var(--fs-sm);color:var(--ink)}
.pub-grid{padding:0;min-inline-size:0;border:0;margin:0;display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:var(--space)}
.publication .card{border:1px solid var(--hairline);background:var(--surface);padding:16px;border-radius:var(--r-lg);min-width:0}
.publication h3{margin:0 0 var(--space);font-size:var(--fs-lg);display:flex;align-items:center;justify-content:space-between;gap:var(--sp-2)}
.publication small,.pub-summary p{color:var(--steel);font-size:var(--fs-sm);font-weight:400;line-height:1.55;overflow-wrap:anywhere}
.publication select,.publication input{accent-color:var(--accent);min-width:0}
.publication button{cursor:pointer}
.publication button:disabled{cursor:default;opacity:.52}
.pub-empty{display:grid;gap:var(--sp-4);justify-items:center;padding-block:48px!important}
.pub-tags,.pub-listed,.pub-saved,.pub-list,.pub-readout,.pub-cells,.pub-player,.pub-rights,.pub-action{display:flex;align-items:center;flex-wrap:wrap;gap:var(--sp-2)}
.pub-tags button,.pub-list span{border:1px solid var(--hairline);font:inherit;background:var(--surface-soft);color:var(--steel);padding:5px 9px;border-radius:var(--r-sm)}
.pub-tags button[aria-pressed=true],.pub-tags button:hover{color:var(--ink);border-color:var(--accent);background:color-mix(in srgb,var(--accent) 14%,var(--surface))}
.pub-row{display:grid;grid-template-columns:minmax(78px,22%) minmax(0,1fr);align-items:start;gap:var(--sp-2);padding:10px 0;border-bottom:1px solid var(--hairline)}
.pub-row strong{font-weight:600;line-height:1.8}
.pub-cells label{display:inline-flex;align-items:center;gap:var(--sp-1);cursor:pointer;min-height:22px;color:var(--steel)}
.pub-cells .checked{font-weight:600;color:var(--ink)}
.pub-saved{margin-top:12px}
.pub-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(126px,1fr));gap:var(--sp-2)}
.pub-fields+.pub-fields{border-top:1px solid var(--hairline);margin-top:13px;padding-top:12px}
.pub-fields label{display:flex;flex-direction:column;gap:var(--sp-1);min-width:0;color:var(--steel)}
.pub-fields label>*{width:100%;min-height:32px;font-size:var(--fs-sm)}
.pub-credit{grid-column:span 2}
.pub-screen canvas{width:100%;display:block;border-radius:var(--r-md);aspect-ratio:16/9}
.pub-player{margin:9px 0;gap:var(--sp-2);font-variant-numeric:tabular-nums}
.pub-player input{flex:1 1 70px}
.pub-readout{justify-content:space-between;gap:var(--sp-1);border-block:1px solid var(--hairline);padding:9px 0;margin:9px 0;font-variant-numeric:tabular-nums}
.pub-summary:only-child,.pub-summary:nth-child(3){grid-column:1/-1}
.pub-summary p{margin:5px 0}
.pub-rights{margin-top:12px;display:flex;align-items:flex-start;flex-wrap:nowrap;cursor:pointer}
.pub-list{margin-top:10px}
.pub-action{position:sticky;bottom:0;padding:12px 14px;gap:var(--sp-3);margin-top:var(--space);border-radius:var(--r-md);background:var(--surface);z-index:1;border:1px solid var(--hairline);box-shadow:var(--shadow-sm)}
.pub-msg{min-width:0;flex:1 1 180px;display:grid;gap:var(--sp-1);overflow-wrap:anywhere}
.pub-msg progress{width:100%;accent-color:var(--accent);height:7px}
.pub-warn{color:var(--danger-text,var(--ink))}
.pub-result{margin-top:var(--space);overflow-wrap:anywhere}
.pub-result summary{margin:0 0 10px;cursor:pointer}
.pub-result div{margin-top:8px;display:grid;grid-template-columns:minmax(116px,1fr) 96px minmax(40px,2fr);gap:var(--sp-1)}
.pub-result code{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--steel)}
@container publish (max-width:780px){.pub-grid{grid-template-columns:minmax(0,1fr)}.pub-fields{grid-template-columns:repeat(2,minmax(0,1fr))}}
</style>
