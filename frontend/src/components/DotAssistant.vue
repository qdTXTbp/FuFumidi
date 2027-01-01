<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { useAppStore } from '../stores/app';
import { useTasksStore } from '../stores/tasks';
import { t } from '../core/i18n.js';
import { requestGuide } from '../core/guide_actions.js';
import { TOPICS, dotGuideStep, dotSearch, dotAction, dotError, dotSuggestions } from '../core/dot-guide.js';
import DotSprite from './DotSprite.vue';
import DotWorkbench from './DotWorkbench.vue';
import Icon from './Icon.vue';

const app=useAppStore(),tasks=useTasksStore(),route=useRoute(),ai=window.fuBridge?.ai;
const modal=ref(),editor=ref(),thread=ref(),picker=ref(),workbench=ref();
const status=ref(null),online=ref(false),loading=ref(false);
const pose=ref('wave'),importing=ref(false);
// Switching modes must not hand an unsent local request to the online provider.
const localDraft=ref(''),onlineDraft=ref(''),localReplies=ref([]),onlineReplies=ref([]);
const question=computed({
  get:()=>online.value?onlineDraft.value:localDraft.value,
  set:value=>{(online.value?onlineDraft:localDraft).value=value;},
});
const replies=computed({
  get:()=>online.value?onlineReplies.value:localReplies.value,
  set:value=>{(online.value?onlineReplies:localReplies).value=value;},
});
const available=computed(()=>!!(ai?.help && status.value?.ready && status.value.route==='platform'));
const topics=computed(()=>dotSuggestions(app.view,route.query.tab,!!app.currentSong&&!app.isAudio,app.isAudio));
const firstTask=computed(()=>tasks.running[0] || tasks.tasks.find(job=>job.status==='error'));
const summary=computed(()=>{
  const current=app.currentSong;
  if(!current)return '';
  const song=current.song;
  const rows=[app.isAudio?t('音频'):'MIDI'];
  if(song?.tracks?.length)rows.push(song.tracks.length+' '+t('轨'));
  const duration=Number(song?.totalSec||app.totalSec||0);
  if(Number.isFinite(duration)&&duration>0)rows.push(Math.floor(duration/60)+':'+String(Math.floor(duration%60)).padStart(2,'0'));
  return rows.join(' · ');
});
const inputOk=computed(()=>question.value.trim().length>0 && (!online.value||available.value) && !loading.value);
let timer,live=true,generation=0;
function react(name,duration=1060) {
  clearTimeout(timer);
  pose.value=name;
  timer=setTimeout(()=>{pose.value='idle';},duration);
}
async function refresh(){
  try{status.value=await ai?.status?.()||null;}catch{status.value=null;}
}
function stop(){
  ++generation;
  if(loading.value) {
    loading.value=false;
    void ai?.cancelHelp?.().catch(()=>{});
  }
  react('idle');
}
function close(){
  stop();modal.value?.close();app.ui.dotOpen=false;
}
function clear(){
  stop();replies.value=[];question.value='';
  if (!online.value) workbench.value?.reset();
  editor.value?.focus();
}
function go(id){
  if(id==='import'){picker.value?.click();return;}
  close();
  nextTick(()=>dotAction(id,app,tasks));
}
function showStep(key){
  if(online.value||loading.value||importing.value)return;
  close();
  nextTick(()=>requestGuide(app,key));
}
function inspect(){
  const job=firstTask.value;
  if(job){close();tasks.inspect(job.id);}
}
function append(row){
  replies.value=[...replies.value.slice(-11),row];
  nextTick(()=>{if(thread.value)thread.value.scrollTop=thread.value.scrollHeight;});
}
function local(id,label,links=[]) {
  workbench.value?.collapse();
  const topic=TOPICS[id];
  const related=topic?[id,...links,...topic.related]:topics.value;
  append({label,guide:dotGuideStep(id,label),text:topic?t(topic.hint):t('我还没找到对应操作。试试输入“识谱”“音色”或“清理缓存”。'),
    links:[...new Set(related)].filter(v=>Object.hasOwn(TOPICS,v)||v==='music').slice(0,3)});
  react(topic?'jump':'review',topic?650:1200);
}
function insertSummary(){
  if(!summary.value)return;
  const line='['+summary.value+'] ';
  if(!question.value.includes(line))question.value=(line+question.value).slice(0,1600);
  editor.value?.focus();
}
async function ask(){
  const text=question.value.trim();
  if(!inputOk.value)return;
  if(!online.value){
    if(workbench.value?.request(text)){
      question.value='';react('review');
      nextTick(()=>{if(thread.value)thread.value.scrollTop=0;});
      return;
    }
    const [topic,...links]=dotSearch(text);
    local(topic,text,links);question.value='';return;
  }
  const id=++generation;
  const {revision,destination,model}=status.value;
  loading.value=true;
  let answer;
  try{answer=await ai.help({text,revision,confirmed:true});}catch{answer={code:'connection'};}
  if(!live||id!==generation)return;
  loading.value=false;
  if(answer?.ok){
    append({label:text,text:answer.text,source:destination+' · '+model,cut:answer.truncated});
    question.value='';react('wave');
  }else{
    const code=answer?.code;
    append({label:text,text:t(dotError(code)),links:['ai'],error:true});
    react('failed',765);
    if(['confirm','bad-kind','disabled'].includes(code))await refresh();
  }
  nextTick(()=>editor.value?.focus());
}
async function imported(e){
  const files=Array.from(e.target.files||[]);
  e.target.value='';
  if(!files.length||importing.value)return;
  importing.value=true;
  try{
    if(files.length>100 || files.some(f=>!/\.(mid|midi)$/i.test(f.name)) || files.reduce((s,f)=>s+f.size,0)>128*1024*1024)
      throw Error('limit');
    const items=[];
    for(const f of files) {
      const bytes=new Uint8Array(await f.arrayBuffer());
      if(!live)return;
      items.push({name:f.name,bytes});
    }
    if(live){close();app.importWithPicker(items);}
  }catch{
    if(live)append({label:t('导入 MIDI'),text:t('请检查 MIDI 文件，单次最多 100 个，合计不超过 128 MB。'),links:['import']});
  }finally{importing.value=false;}
}
onMounted(()=>{
  modal.value.showModal();editor.value.focus();react('wave');
});
onBeforeUnmount(()=>{
  live=false;stop();clearTimeout(timer);
});
</script>

<template>
  <Teleport to="body">
    <dialog ref="modal" class="dot-dialog" :aria-label="t('Dot 智能助手')" @cancel.prevent="close" @keydown.stop @click.self="close">
      <section class="dot-interior">
        <header class="dot-top">
          <DotSprite :action="loading||importing?'conduct':pose"/>
          <div class="dot-identity">
            <h2>{{t('Dot 智能助手')}}</h2>
            <small>{{summary || t('随时帮你找到下一步')}}</small>
          </div>
          <button class="btn sm ghost" type="button" :title="t('清空对话')" :aria-label="t('清空对话')" @click="clear" v-if="!online||replies.length||question">
            <Icon name="trash" :size="15"/>
          </button>
          <button class="btn sm ghost" type="button" :aria-label="t('关闭')" @click="close"><Icon name="close" :size="16"/></button>
        </header>
        <div class="dot-mode" role="group" :aria-label="t('提问方式')">
          <button type="button" :aria-pressed="!online" :disabled="loading" @click="online=false">{{t('本地助手')}}</button>
          <button type="button" :aria-pressed="online" :disabled="loading" @click="online=true;refresh()">{{t('AI 问答')}}</button>
        </div>
        <div ref="thread" class="dot-thread">
          <div v-show="!online">
            <DotWorkbench ref="workbench" @go="go" @activate="dotAction('edit',app,tasks)" @changed="react('jump',650)"/>
          </div>
          <div v-if="!replies.length" class="dot-start">
            <div v-if="!online">
              <b>{{t('操作指南')}}</b>
              <div class="dot-topics">
                <button v-for="id in topics" type="button" :key="id" :data-topic="id" :aria-label="t('操作指南')+' · '+t(TOPICS[id].title)"
                  @click="local(id,t(TOPICS[id].title))">{{t(TOPICS[id].title)}}</button>
              </div>
              <button v-if="firstTask" type="button" class="dot-task" @click="inspect">{{firstTask.status==='error'?t('查看失败任务'):t('查看进行中的任务')}} →</button>
            </div>
            <div v-else>
              <b>{{available?t('向已配置的模型提问'):t('先连接对话服务')}}</b>
              <p>{{t('对话服务适合咨询操作和编曲。需要生成 MIDI 或转录音频时，请使用创作助手。')}}</p>
            </div>
            <div class="dot-shortcuts">
              <button type="button" class="btn sm" @click="go('generate')"><Icon name="spark" :size="15"/>{{t('AI 创作助手')}}</button>
              <button v-if="!online" type="button" class="btn sm ghost" @click="go('guide')">{{t('学习课程')}}</button>
            </div>
          </div>
          <div role="log" aria-live="polite" aria-relevant="additions" class="dot-log">
            <article v-for="(row,i) in replies" :key="i">
              <p class="dot-question">{{row.label}}</p>
              <small>{{row.source || (row.error?t('连接提示'):t('离线帮助'))}}</small>
              <p class="dot-answer">{{row.text}}</p>
              <small v-if="row.cut">{{t('回复已截断')}}</small>
              <div v-if="row.links" class="dot-shortcuts">
                <button v-if="!online&&row.guide" type="button" class="btn sm" :disabled="loading||importing" :data-guide-topic="row.guide" @click="showStep(row.guide)">{{t('界面导览')}}</button>
            <button v-for="(id,k) in row.links" :key="id" type="button" class="btn sm" :class="{primary:k===0}"
                  :disabled="loading||importing" :data-action="id" @click="go(id)">{{k===0?t('打开')+' ':''}}{{id==='music'?t('音乐'):t(TOPICS[id].title)}}</button>
              </div>
            </article>
          </div>
        </div>
        <footer>
          <div class="dot-note" v-if="online">
            <div class="dot-provider">
              <strong>{{available?status.destination+' · '+status.model:t('请先配置对话兼容接口和模型。')}}</strong>
              <button type="button" :disabled="loading" @click="go('ai')">{{t('AI 接入')}}</button>
            </div>
            <small>{{t('仅发送本次输入和内置使用说明。不会自动附带文件、曲名或聊天历史。服务商可能收费。')}}</small>
          </div>
          <small v-else>{{t('本地分析，确认后才修改音符。')}}</small>
          <form class="dot-input" :class="{local:!online}" @submit.prevent="ask">
            <textarea ref="editor" rows="2" maxlength="1600" v-model="question" :disabled="loading" :aria-label="t('向 Dot 提问')"
              :placeholder="online?t('输入问题，请勿填写密钥'):t('试试“选区升两个半音”或“力度设为 90”')"
              @keydown.enter.exact="e=>{if(!e.isComposing&&e.keyCode!==229){e.preventDefault();ask()}}"/>
            <div class="dot-controls">
              <button v-if="online&&summary" type="button" class="btn sm ghost" :disabled="loading" @click="insertSummary">{{t('插入曲目概况')}}</button>
              <small v-if="question.length">{{question.length}} / 1600</small>
              <button v-if="loading" type="button" class="btn sm" @click="stop">{{t('停止回答')}}</button>
              <button v-else type="submit" class="btn primary sm" :disabled="!inputOk">{{online?t('发送给 AI'):t('查看建议')}}</button>
            </div>
          </form>
        </footer>
        <input ref="picker" type="file" hidden accept=".mid,.midi" multiple @change="imported" />
      </section>
    </dialog>
  </Teleport>
</template>

<style scoped>
.dot-dialog {
  width:min(510px,calc(100vw - 24px)); height:min(718px,calc(100dvh - 54px)); padding:0;
  margin:auto auto var(--sp-4) clamp(12px, 5vw, 68px); border:1px solid var(--hairline);
  color:var(--text); background:var(--surface); font-size:var(--fs-sm); line-height:1.55;
  border-radius:var(--r-lg); box-shadow:var(--sh-3); overflow:hidden;
}
.dot-dialog::backdrop { background:color-mix(in srgb,var(--canvas) 52%, transparent); }
.dot-interior { display:flex; flex-direction:column; height:100%; overflow:hidden; }
.dot-top {
  display:flex; align-items:center; padding:var(--sp-2) var(--sp-4) var(--sp-2) var(--sp-3); gap:var(--sp-2);
  background:radial-gradient(ellipse at 11% 20%,color-mix(in srgb,var(--accent) 20%,transparent),transparent 75%);
}
.dot-top h2 {font-size:var(--fs-lg);font-weight:650;line-height:1.4;margin:0}
.dot-top .dot-sprite {--dot-size:58px; flex-shrink:0;}
.dot-identity { flex:1; min-width:0; }
.dot-mode { background:var(--canvas); display:flex; border:1px solid var(--hairline); border-radius:var(--r-md); margin:0 var(--sp-4); padding:var(--sp-1); }
.dot-mode button { flex:1; text-align:center; padding:var(--sp-1); color:var(--text2); border-radius:var(--r-sm); background:transparent; }
.dot-mode button[aria-pressed=true] { background:var(--surface); color:var(--text); font-weight:650; box-shadow:var(--sh-1); }
.dot-thread { overflow:auto; flex:1; min-height:0; overscroll-behavior:contain; padding:var(--sp-4); overflow-wrap:anywhere; }
.dot-start b { font-size:var(--fs-md); }
.dot-start p {color:var(--text2);margin:var(--sp-1) 0 var(--sp-3);}
.dot-topics { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:var(--sp-2); margin-top:var(--sp-2); }
.dot-topics button { text-align:left; background:var(--canvas); border:1px solid var(--hairline); color:inherit; border-radius:var(--r-sm); padding:var(--sp-2); line-height:1.4; }
.dot-topics button:hover { color:var(--accent-sapphire);border-color:currentColor; }
.dot-shortcuts,.dot-controls,.dot-provider { display:flex; flex-wrap:wrap; gap:var(--sp-2); align-items:center; }
.dot-shortcuts { margin-top:var(--sp-3); }
.dot-task { margin-top:var(--sp-3); }
.dot-provider button,.dot-task { color:var(--accent-sapphire); background:transparent; }
.dot-provider { justify-content:space-between; }
.dot-provider strong { max-width:76%; text-overflow:ellipsis; overflow:hidden; white-space:nowrap; }
.dot-log article + article {margin-top:var(--sp-4);}
.dot-question,.dot-answer {white-space:pre-wrap;margin:0 0 var(--sp-2);}
.dot-question { background:color-mix(in srgb,var(--accent) 14%,var(--canvas)); border-radius:var(--r-md); padding:var(--sp-2) var(--sp-3); max-width:92%; margin-left:auto; width:fit-content; }
.dot-answer {line-height:1.7;color:var(--text);}
.dot-dialog small { color:var(--text2);font-size:var(--fs-xs); }
footer { padding:var(--sp-3) var(--sp-4) var(--sp-4); border-top:1px solid var(--hairline); }
.dot-input { background:var(--canvas);border-radius:var(--r-md);border:1px solid var(--hairline);margin-top:var(--sp-2);padding:var(--sp-2); }
.dot-input:focus-within {border-color:var(--accent-sapphire);}
.dot-input textarea:focus-visible { outline:0!important; box-shadow:none!important; }
.dot-input textarea { color:var(--text); font:inherit; background:none; border:0; outline:none; width:100%; padding:var(--sp-1); resize:none; }
.dot-controls {justify-content:flex-end;}
.dot-controls button:first-child:not(:last-child) {margin-right:auto;}
@media(max-width:570px) { .dot-dialog {margin:auto;} .dot-thread,footer {padding:var(--sp-2);} }
@media(max-height:730px) {
  .dot-top {padding-block:var(--sp-1)}
  .dot-top .dot-sprite {--dot-size:42px}
  .dot-thread,footer {padding:var(--sp-2) var(--sp-3)}
  .dot-input.local {display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:var(--sp-2);margin-top:var(--sp-1)}
  .dot-input.local textarea {height:44px}
  .dot-input.local .dot-controls small {display:none}
  .dot-input.local .dot-controls button {max-width:12em;white-space:normal}
}
@media(max-height:570px) { .dot-input textarea {height:40px;} }
</style>
