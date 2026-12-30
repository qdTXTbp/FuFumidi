<script setup>
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAppStore } from '../stores/app';
import { useSingerStore } from '../stores/singer';
import { t } from '../core/i18n.js';
import { protectWrite, useUpdateGuard } from '../core/updateGuard';
import { insertStudioAudio } from '../core/studio_audio_insert.js';
import { defaultSteps, dialogueBatch, dialogueTrackName, languageOf, lineLimit, modelNames, referenceValid, selectionOf,
  splitDialogue, takeFor, textLimit, usesSteps } from '../core/dialogue.js';
import Icon from '../components/Icon.vue';
import NumSlider from '../components/NumSlider.vue';
import DialogueWave from '../components/DialogueWave.vue';
import { dialoguePeaks } from '../core/wave_region.js';
import { peakPath } from '../core/cover_timeline.js';

const app=useAppStore(), route=useRoute(), router=useRouter();
const bridge=window.fuBridge;
const languages=computed(()=>({zh:t('中文'),ja:t('日语'),en:t('英语'),yue:t('粤语'),ko:t('韩语'),auto:t('自动')}));
const runtime=ref(null), voices=ref([]), voice=ref(''), version=ref('v5turbo');
const references=ref([]), reference=ref(''), prompt=ref(''), promptLanguage=ref('zh'), language=ref('zh');
const speed=ref(1), steps=ref(4), seed=ref(0), gap=ref(250), consent=ref(false);
const running=ref(false), canceling=ref(false), scanning=ref(false), picking=ref(false), saving=ref(false);
const message=ref(''), current=ref(''), phase=ref(''), done=ref(0), total=ref(0), editor=ref();
const progressText=computed(()=>{
  if (canceling.value) return t('取消中');
  if (phase.value==='confirming') return t('等待确认本机引擎');
  return phase.value==='loading'?t('加载模型'):t('合成中');
});
const playing=ref(''), audioProgress=ref(0);
const referenceWave=ref(null),takeWave=ref(null),waveLoading=ref(false),starting=ref(false);
let waveTicket=0;
let frame,player,objectURL,playTicket=0,request=0,scanTicket=0,alive=true,active=false,sequence=0,offProgress;
const newRow=(text='',checked=true)=>({id:'r'+(++sequence),checked,text,take:null});
const rows=ref([newRow()]);
const role=computed(()=>voices.value.find(row=>row.key===voice.value));
const versions=computed(()=>runtime.value?.versions||[]);
const model=computed(()=>role.value?.version||version.value);
const clip=computed(()=>references.value.find(item=>item.key===reference.value));
const selection=computed(()=>selectionOf(rows.value,gap.value));
const locked=computed(()=>running.value||saving.value);
const pending=computed(()=>locked.value||scanning.value||picking.value);
const picked=computed(()=>rows.value.filter(row=>row.checked).length);
const count=computed(()=>rows.value.filter(row=>row.text.trim()).length);
const ready=computed(()=>rows.value.filter(takeFor).length);
const reason=computed(()=>{
  if(!bridge?.dialogueRun||(!scanning.value&&!runtime.value?.available))return t('未连接语音引擎');
  if(voice.value ? !role.value?.usable : !versions.value.includes(model.value))return t('模型不可用');
  if(!reference.value)return t('选择参考 WAV');
  if(!referenceValid(clip.value))return t('参考音频需为 3–10 秒');
  if(!prompt.value.trim()||prompt.value.trim().length>textLimit)return t('填写参考台词');
  if(!Number.isInteger(seed.value)||seed.value<0||seed.value>2147483647)return t('种子超出范围');
  if(!consent.value)return t('请确认使用授权');
  return '';
});
const canRun=computed(()=>!pending.value&&!reason.value);
const valid=row=>!!row.text.trim() && row.text.trim().length<=textLimit;
const canBatch=computed(()=>canRun.value && selection.value.selected.length>0 && selection.value.selected.every(valid));
const speaker=computed(()=>role.value?.name || modelNames[model.value] || model.value);
const showTime=ms=>((ms||0)/1000).toFixed(2)+' s';
const modelName=key=>modelNames[key]||key;
const titleOf=(row,i)=>t('台词')+' '+(i+1)+(row.take?' · '+row.take.speaker:'');
const issue=err=>{if(alive)message.value=t(String(err?.message||err||'操作失败'));};
function resources(){router.push({path:'/resources',query:{tab:'model',m:'gpt'}});}
useUpdateGuard(()=>pending.value?'WORK_ACTIVE':null);

// Wave selections only audition the current source. Synthesis always uses the
// full authorised reference WAV and its matching transcript.
function waveOf(key,bytes) {
  const info=dialoguePeaks(bytes);
  return info && {key,columns:info.peaks.length,path:peakPath(info.peaks),duration:info.duration,position:0,range:null};
}
async function updateReference(key) {
  const ticket=++waveTicket;
  referenceWave.value=null;
  waveLoading.value=Boolean(key && active && bridge?.dialogueListen);
  if(!waveLoading.value)return;
  try {
    const result=await bridge.dialogueListen(key);
    if (ticket!==waveTicket || !alive || !active || key!==reference.value) return;
    if (result?.bytes) referenceWave.value=waveOf(key,result.bytes);
  } catch { /* Listening reports file errors, a missing preview must not block synthesis. */ }
  finally { if(ticket===waveTicket)waveLoading.value=false; }
}
watch(reference,key=>updateReference(key));
function waveFor(key) {
  return key && key===reference.value?referenceWave.value:
    key && key===takeWave.value?.key?takeWave.value:null;
}
function previewAt(wave,seconds) {
  if (!wave || pending.value) return;
  wave.position=Math.max(0,Math.min(wave.duration,seconds));
  if (wave.range && (wave.position<wave.range.start || wave.position> wave.range.end)) wave.range=null;
  if(wave.key===playing.value && player)player.currentTime=wave.position;
}
function previewRange(wave,range) {
  if (!wave || pending.value) return;
  wave.range=range;
  if (range) previewAt(wave,range.start);
}
function stop(){
  ++playTicket;
  const wave=waveFor(playing.value);
  if(wave) wave.position=wave.range?.start||0;
  starting.value=false;
  cancelAnimationFrame(frame);
  if(player){
    player.onended=player.onerror=null;
    player.pause();player.removeAttribute('src');player.load();
    player=null;
  }
  if(objectURL)URL.revokeObjectURL(objectURL);
  objectURL='';playing.value='';audioProgress.value=0;
}
async function listen(key){
  const pause=playing.value===key;
  stop();
  if(!key||pause)return;
  const ticket=playTicket;
  playing.value=key;starting.value=true;message.value='';
  try{
    const result=await bridge.dialogueListen(key);
    if(ticket!==playTicket)return;
    if(result?.canceled){stop();return;}
    if(!result?.bytes?.byteLength)throw Error(result?.error||t('读取文件失败'));
    if (key!==reference.value && key!==takeWave.value?.key) takeWave.value=waveOf(key,result.bytes);
    const wave=waveFor(key);
    objectURL=URL.createObjectURL(new Blob([result.bytes],{type:'audio/wav'}));
    player=new Audio(objectURL);
    player.onerror=()=>{if(ticket===playTicket){stop();issue(t('试听失败'));}};
    player.onended=()=>{
      if(ticket!==playTicket)return;
      if(!wave?.range || wave.range.start>=player.duration){stop();return;}
      player.currentTime=wave.range.start;
      player.play().catch(()=>{if(ticket===playTicket)stop();});
    };
    if(wave) {
      if(wave.position>=(wave.range?.end??wave.duration))wave.position=wave.range?.start||0;
      player.currentTime=wave.position;
    }
    await player.play();
    if(ticket!==playTicket)return;
    starting.value=false;
    const tick=()=>{
      if(ticket!==playTicket)return;
      if(wave) {
        if (wave.range && player.currentTime>=wave.range.end) player.currentTime=wave.range.start;
        wave.position=player.currentTime;
      }
      audioProgress.value=player.duration ? player.currentTime/player.duration : 0;
      frame=requestAnimationFrame(tick);
    };
    tick();
  }catch(error){if(ticket===playTicket){stop();issue(error);}}
}

function useReference(item){
  stop();consent.value=false;
  reference.value=item?.key||'';
  prompt.value=item?.text||'';
  promptLanguage.value=languageOf(item?.language||role.value?.language);
}
async function loadReferences(){
  const ticket=++request;
  references.value=[];useReference(null);
  if(!active||!voice.value||!bridge?.dialogueRefs){picking.value=false;return;}
  picking.value=true;
  try{
    const data=await bridge.dialogueRefs(voice.value);
    if(ticket!==request||!alive||data?.canceled)return;
    if(data?.error)throw Error(data.error);
    references.value=data?.items||[];
    useReference(references.value.find(x=>referenceValid(x)&&x.text)||references.value.find(referenceValid)||references.value[0]);
  }catch(err){if(ticket===request)issue(err);}
  finally{if(ticket===request)picking.value=false;}
}
async function scan(choose=false){
  if(!active||!bridge?.gptVoices||pending.value)return;
  const ticket=++scanTicket;
  scanning.value=true;message.value='';
  try{
    const data=await bridge.gptVoices(choose);
    if(ticket!==scanTicket||!alive||data?.canceled)return;
    if(data?.error)throw Error(data.error);
    runtime.value=data?.runtime||null;
    voices.value=data?.voices||[];
    const requested=typeof route.query.voice==='string'?route.query.voice:'';
    const next=requested||voice.value;
    const available=!next||voices.value.some(v=>v.key===next);
    if(!available)issue(t('请刷新角色列表'));
    const previous=voice.value;
    voice.value=available?next:'';
    if(!versions.value.includes(version.value))version.value=versions.value.includes('v5turbo')?'v5turbo':versions.value[0]||'';
    if(previous===voice.value&&voice.value&&(choose||!reference.value))await loadReferences();
  }catch(err){if(ticket===scanTicket)issue(err);}
  finally{if(ticket===scanTicket)scanning.value=false;}
}
async function pickReference(){
  if(!active||!bridge?.dialoguePick||pending.value)return;
  const ticket=++request;
  picking.value=true;message.value='';
  try{
    const data=await bridge.dialoguePick();
    if(ticket!==request||!alive||data?.canceled)return;
    if(!data?.item?.key)throw Error(data?.error||t('读取文件失败'));
    references.value=[data.item,...references.value.filter(x=>x.key!==data.item.key)];
    useReference(data.item);
  }catch(err){if(ticket===request)issue(err);}
  finally{if(ticket===request)picking.value=false;}
}
watch(voice,()=>{if(voice.value)message.value='';loadReferences();},{flush:'sync'});
watch(model,key=>{steps.value=defaultSteps(key);consent.value=false;});
watch([prompt,promptLanguage],()=>{consent.value=false;},{flush:'sync'});
watch(()=>route.query.voice,key=>{if(active&&key&&key!==voice.value&&!pending.value)scan();});

function drop(keys){
  const unused=[...new Set(keys)].filter(key=>key&&!rows.value.some(row=>row.take?.key===key));
  if(unused.length)bridge?.dialogueDrop?.(unused)?.catch(()=>{});
}
async function focus(id){
  await nextTick();
  editor.value?.querySelector('[data-line="'+id+'"]')?.focus();
}
function replaceRows(row,parts){
  if(locked.value)return;
  const i=rows.value.indexOf(row);
  if(i<0||!parts.length)return;
  if(rows.value.length-1+parts.length>lineLimit){issue(t('最多 100 行'));return;}
  stop();message.value='';
  const rest=parts.slice(1).map(x=>newRow(x,row.checked));
  row.text=parts[0];
  rows.value.splice(i+1,0,...rest);
  focus(rest.at(-1)?.id||row.id);
}
function paste(event,row){
  const text=event.clipboardData?.getData('text/plain');
  if(!text)return;
  const el=event.target;
  const merged=row.text.slice(0,el.selectionStart)+text+row.text.slice(el.selectionEnd);
  if(!/[\r\n]/u.test(merged)&&merged.length<=textLimit)return;
  event.preventDefault();
  try{replaceRows(row,splitDialogue(merged));}catch{issue(t('最多 100 行'));}
}
function divide(){
  stop();message.value='';
  try{
    const next=rows.value.flatMap(row=>{
      if(!row.checked||!row.text.trim())return [row];
      const parts=splitDialogue(row.text,true);
      return parts.length<=1?[row]:parts.map(text=>newRow(text));
    });
    if(next.length>lineLimit)throw Error();
    const keys=rows.value.map(r=>r.take?.key);
    rows.value=next;drop(keys);
  }catch{issue(t('最多 100 行'));}
}
function enter(event,row){
  if(event.isComposing||event.keyCode===229)return;
  event.preventDefault();
  if(event.ctrlKey||event.metaKey){if(canRun.value&&valid(row))run([row]);return;}
  const el=event.target;
  replaceRows(row,[row.text.slice(0,el.selectionStart),row.text.slice(el.selectionEnd)]);
}
function add(){
  if(rows.value.length>=lineLimit)return;
  const row=newRow();rows.value.push(row);focus(row.id);
}
function remove(row){
  stop();
  rows.value=rows.value.filter(x=>x!==row);
  if(!rows.value.length)add();
  drop([row.take?.key]);
}
function changeText(row,text){
  if(playing.value===row.take?.key)stop();
  row.text=text;
}
function randomSeed(){seed.value=crypto.getRandomValues(new Uint32Array(1))[0]&0x7fffffff;}

async function run(chosen){
  if(!canRun.value||!chosen.length||!chosen.every(valid))return;
  stop();message.value='';
  const batch=dialogueBatch(chosen,crypto.randomUUID(),speaker.value,language.value);
  running.value=true;canceling.value=false;
  phase.value='loading';done.value=0;total.value=chosen.length;current.value=chosen[0].id;
  function accept(item){
    if(!alive){if(item?.key)drop([item.key]);return;}
    const applied=batch.accept(item);
    if(applied){
      drop([applied.discard]);
      done.value=batch.completed.size;
      current.value=batch.pending.values().next().value?.row.id||'';
    }
  }
  try{
    offProgress=bridge.onDialogueProgress?.(event=>{
      if(!alive||!event||event.total!==batch.lines.length)return;
      if(event.item&&!batch.pending.has(event.item.id))return;
      phase.value=event.phase;
      if(event.item)accept(event.item);
      else if(chosen[event.index])current.value=chosen[event.index].id;
    });
    const result=await protectWrite(()=>bridge.dialogueRun({
      voice:voice.value,version:model.value,reference:reference.value,
      prompt:prompt.value.trim(),promptLanguage:promptLanguage.value,language:language.value,
      speed:speed.value,steps:steps.value,seed:seed.value,consent:consent.value,lines:batch.lines,
    }));
    for(const item of result?.items||[])accept(item);
    if(result?.canceled)return;
    if(result?.error)throw Error(result.error);
    if(batch.pending.size)throw Error(t('部分台词未完成'));
  }catch(error){issue(error);}
  finally{
    offProgress?.();offProgress=null;
    running.value=false;canceling.value=false;current.value='';phase.value='';
  }
}
async function cancel(){
  if(!running.value||canceling.value)return;
  canceling.value=true;
  try{
    const r=await bridge.dialogueCancel();
    if(r?.error)throw Error(r.error);
  }catch(error){canceling.value=false;issue(error);}
}
async function save(insert){
  if(pending.value||!selection.value.canSave)return;
  stop();message.value='';saving.value=true;
  try{
    await protectWrite(async()=>{
      const result=await bridge.dialogueSave({keys:selection.value.keys,gapMs:gap.value,insert});
      if(result?.canceled||!alive)return;
      if(!result?.ok)throw Error(result?.error||t('导出失败'));
      if(insert){
        if(!result.path||!result.durationMs)throw Error(t('读取文件失败'));
        const fileName=dialogueTrackName(t('台词'),selection.value.selected);
        await insertStudioAudio(app,useSingerStore(),{...result,fileName});
        app.setView('arrange');
      }else app.toast(t('导出成功'),'ok');
    });
  }catch(err){issue(err);}
  finally{saving.value=false;}
}

onMounted(()=>{active=true;scan();});
onActivated(()=>{if(!active){active=true;scan();if(reference.value&&!referenceWave.value)updateReference(reference.value);}});
function leaveDialogue(){
  active=false;
  ++request;++scanTicket;++waveTicket;
  picking.value=scanning.value=waveLoading.value=false;
  stop();
}
onDeactivated(leaveDialogue);
onBeforeUnmount(()=>{
  alive=false;leaveDialogue();offProgress?.();offProgress=null;
  if(running.value)cancel();
  const keys=rows.value.map(row=>row.take?.key);
  rows.value=[];drop(keys);
});
</script>

<template>
  <section class="dialogue-page" data-dialogue :aria-label="t('台词合成')">
    <header class="dlg-header">
      <div class="dlg-icon"><Icon name="dialogue" :size="19"/></div>
      <h2>{{t('台词合成')}}</h2>
      <span class="runtime" :class="{online:runtime?.available}">
        GPT-SoVITS · {{scanning?t('读取中'):runtime?.available?runtime.device?.toUpperCase():t('未连接')}}
      </span>
      <div class="push"></div>
      <button class="btn sm" @click="resources"><Icon name="model" :size="14"/>{{t('模型资源')}}</button>
    </header>
    <div class="dlg-body">
      <aside>
        <section class="panel setup">
          <div class="line">
            <b>{{t('角色')}}</b>
            <span class="number">{{voices.length}}</span>
            <div class="push"></div>
            <button class="btn sm ghost" :disabled="pending||!bridge?.gptVoices" data-dlg-directory @click="scan(true)">
              <Icon name="folder" :size="14"/><span>{{t('选择 Fabric 目录')}}</span>
            </button>
            <button class="icon-btn" :disabled="pending||!bridge?.gptVoices" :aria-label="t('刷新')" :title="t('刷新')" @click="scan()">
              <Icon name="refresh" :size="14"/>
            </button>
          </div>
          <div class="voice-picker">
            <div class="avatar">{{speaker?.slice(0,1)||'♪'}}</div>
            <select :aria-label="t('角色')" data-dlg-voice v-model="voice" :disabled="pending">
              <option value="">{{t('基础模型')}}</option>
              <option v-for="v in voices" :key="v.key" :value="v.key">
                {{v.name}} · {{v.source}}{{!v.usable?' · '+t('不可用'):''}}
              </option>
            </select>
          </div>
          <div class="fields">
            <label>{{t('模型版本')}}
              <select v-if="!role" data-dlg-version v-model="version" :disabled="pending||!versions.length">
                <option v-if="!versions.length" value="">{{t('未安装')}}</option>
                <option v-for="v in versions" :key="v" :value="v">{{modelName(v)}}</option>
              </select>
              <output v-else :title="role.version">{{modelName(model)||'—'}}</output>
            </label>
            <label>{{t('台词语言')}}
              <select v-model="language" data-dlg-language :disabled="locked">
                <option v-for="(name,key) in languages" :key="key" :value="key">{{name}}</option>
              </select>
            </label>
          </div>
          <small v-if="role?.missing?.length" class="error">{{t('缺失')}} · {{role.missing.join(' / ')}}</small>
          <div class="divider"></div>
          <div class="line">
            <b>{{t('参考音频')}}</b>
            <span class="number">{{clip?showTime(clip.durationMs):'3–10 s'}}</span>
            <div class="push"></div>
            <button class="btn sm ghost" data-dlg-pick :disabled="pending||!bridge?.dialoguePick" @click="pickReference">
              <Icon name="import" :size="14"/>{{t('导入 WAV')}}
            </button>
          </div>
          <div class="ref-select">
            <button class="btn listen" :class="{audition:reference&&playing===reference}" data-dlg-listen-ref
              :disabled="pending||!clip||waveLoading" @click="listen(reference)" :aria-label="t('试听参考音频')" :title="t('试听参考音频')"
              :aria-busy="waveLoading || (starting&&playing===reference)">
              <Icon :name="reference&&playing===reference?'stop':'play'" :size="13"/>
            </button>
            <select :aria-label="t('参考音频')" data-dlg-ref :value="reference" :disabled="pending||!references.length"
              @change="useReference(references.find(item=>item.key===$event.target.value))">
              <option v-if="!references.length" value="">{{picking?t('读取中'):t('选择参考 WAV')}}</option>
              <option v-for="r in references" :key="r.key" :value="r.key">{{r.name}}</option>
            </select>
          </div>
          <small v-if="waveLoading" role="status">{{t('正在读取波形')}}</small>
          <DialogueWave v-else-if="referenceWave" :wave="referenceWave" :key="referenceWave.key" :disabled="pending"
            @seek="previewAt(referenceWave,$event)" @range="previewRange(referenceWave,$event)" />
          <div class="line">
            <label for="dlg-prompt">{{t('参考台词')}}</label>
            <div class="push"></div>
            <select class="mini" :aria-label="t('参考语言')" v-model="promptLanguage" :disabled="locked">
              <option v-for="(name,key) in languages" :key="key" :value="key">{{name}}</option>
            </select>
          </div>
          <textarea id="dlg-prompt" data-dlg-prompt v-model="prompt" rows="3" :disabled="pending" :maxlength="textLimit"
            :placeholder="t('输入参考音频中的原话')" />
          <small v-if="prompt.length>textLimit" class="error">{{t('每行最多 300 字')}}</small>
          <div class="range-row">
            <label for="dlg-speed">{{t('语速')}}</label>
            <NumSlider input-id="dlg-speed" v-model="speed" :min="0.6" :max="1.6" :step="0.05" :disabled="locked" :default-value="1" :aria-label="t('语速')" no-input />
            <output>{{speed.toFixed(2)}}×</output>
          </div>
          <details>
            <summary><Icon name="sliders" :size="13"/>{{t('高级参数')}}<Icon name="chevron" :size="12"/></summary>
            <div v-if="usesSteps(model)" class="range-row">
              <label for="dlg-steps">{{t('采样步数')}}</label>
              <NumSlider input-id="dlg-steps" data-dlg-steps :min="4" :max="32" :step="1" v-model="steps" :disabled="locked" :default-value="defaultSteps(model)" :aria-label="t('采样步数')" no-input />
              <output>{{steps}}</output>
            </div>
            <div class="line param">
              <label for="dlg-seed">{{t('随机种子')}}</label>
              <input id="dlg-seed" v-model.number="seed" type="number" min="0" max="2147483647" step="1" :disabled="locked">
              <button class="icon-btn" @click="randomSeed" :disabled="locked" :aria-label="t('随机')" :title="t('随机')"><Icon name="shuffle" :size="14"/></button>
            </div>
          </details>
          <div class="divider"></div>
          <small v-if="role" class="license">{{role.license||t('请核对角色包授权')}}</small>
          <label class="authorization" data-mcp-sensitive><input type="checkbox" data-dlg-consent v-model="consent" :disabled="pending||!referenceValid(clip)">
            {{t('确认有权使用该模型与参考声音')}}</label>
        </section>
      </aside>
      <section class="panel script">
        <div class="line toolbar">
          <b>{{t('台词')}}</b><span class="number">{{count}} / {{lineLimit}}</span>
          <div class="push"></div>
          <button class="btn sm ghost" data-dlg-split @click="divide" :disabled="locked||!selection.selected.length">
            <Icon name="cut" :size="14"/>{{t('自动分句')}}
          </button>
          <button class="btn sm" data-dlg-add @click="add" :disabled="locked||rows.length>=lineLimit"><Icon name="plus" :size="14"/>{{t('添加一行')}}</button>
        </div>
        <div class="line line-tools">
          <label><input type="checkbox" data-dlg-all :checked="picked===rows.length" :indeterminate="picked>0&&picked<rows.length"
            :disabled="locked" @change="rows.forEach(r=>r.checked=$event.target.checked)">{{t('全选')}}</label>
          <button class="only-ready" @click="rows.forEach(r=>r.checked=!!takeFor(r))" :disabled="locked||!ready" data-dlg-ready>
            <Icon name="check" :size="13"/>{{t('已合成')}} {{ready}}
          </button>
          <div class="push"></div>
          <span class="shortcut">Ctrl + Enter · {{t('合成此句')}}</span>
        </div>
        <div ref="editor" class="rows">
          <div v-for="(row,i) in rows" :key="row.id" class="dlg-row" :class="{active:current===row.id,done:!!takeFor(row)}" data-dlg-row>
            <label class="line-no">
              <input v-model="row.checked" type="checkbox" :aria-label="t('选择')+' '+(i+1)" :disabled="locked">
              <span>{{String(i+1).padStart(2,'0')}}</span>
            </label>
            <div class="writing">
              <textarea :data-line="row.id" :rows="row.text.length>80?4:2" :aria-label="titleOf(row,i)" :value="row.text"
                :disabled="locked" :maxlength="textLimit" @input="changeText(row,$event.target.value)"
                @paste="paste($event,row)" @keydown.enter="enter($event,row)"
                :placeholder="i===0?t('输入台词，或粘贴多行文本'):t('输入台词')" />
              <div class="meta">
                <span v-if="current===row.id" class="live">{{progressText}}</span>
                <span v-else-if="takeFor(row)" class="rendered">
                  <i></i>{{row.take.speaker}} · {{languages[row.take.language]}} · {{showTime(row.take.durationMs)}}
                </span>
                <span v-else-if="row.take" class="dirty">{{t('已修改')}}</span>
                <span v-else>{{speaker}} · {{languages[language]}}</span>
                <span class="number">{{row.text.length}} / {{textLimit}}</span>
              </div>
              <DialogueWave v-if="takeWave && row.take?.key===takeWave.key && takeFor(row)" :wave="takeWave"
                :key="takeWave.key" :disabled="pending" @seek="previewAt(takeWave,$event)" @range="previewRange(takeWave,$event)" />
            </div>
            <div class="row-actions">
              <button class="icon-btn" data-dlg-play :disabled="pending||!takeFor(row)" :title="t('试听')" :aria-label="t('试听')"
                :class="{audition:playing===row.take?.key}" :aria-busy="starting && playing===row.take?.key" @click="listen(row.take.key)">
                <Icon :name="playing===row.take?.key?'stop':'play'" :size="15"/>
              </button>
              <button class="icon-btn" data-dlg-redo :disabled="!canRun||!valid(row)" @click="run([row])"
                :title="row.take?t('重做此句'):t('合成此句')" :aria-label="row.take?t('重做此句'):t('合成此句')">
                <Icon :name="row.take?'refresh':'spark'" :size="16"/>
              </button>
              <button class="icon-btn" data-dlg-remove :disabled="locked" :title="t('删除')" :aria-label="t('删除')" @click="remove(row)">
                <Icon name="trash" :size="14"/>
              </button>
            </div>
            <i v-if="playing===row.take?.key" class="play-progress" :style="{transform:'scaleX('+audioProgress+')'}"></i>
          </div>
        </div>
        <footer>
          <div v-if="message" role="alert" class="alert">
            <Icon name="warn" :size="14"/><span>{{message}}</span>
            <button class="icon-btn" @click="message=''" :aria-label="t('关闭')"><Icon name="close" :size="12"/></button>
          </div>
          <div class="line action">
            <template v-if="running">
              <span role="status">{{progressText}} · {{done}} / {{total}}</span>
              <progress :value="done" :max="total"></progress>
              <button class="btn sm" :disabled="canceling" @click="cancel" data-dlg-cancel><Icon name="stop" :size="13"/>{{t('取消')}}</button>
            </template>
            <template v-else>
              <span class="hint" role="status">{{reason||t('已选')}}<template v-if="!reason"> · {{selection.selected.length}}</template></span>
              <button class="btn primary" data-dlg-run :disabled="!canBatch" @click="run(selection.selected)">
                <Icon name="spark" :size="15"/>{{t('合成选中')}} · {{selection.selected.length}}
              </button>
            </template>
          </div>
          <div class="line export">
            <label>{{t('句间停顿')}}<input type="number" min="0" max="5000" step="10" data-dlg-gap v-model.number="gap" :disabled="locked">ms</label>
            <span class="number" v-if="selection.canSave">{{showTime(selection.durationMs)}}</span>
            <div class="push"></div>
            <button class="btn sm" :disabled="pending||!selection.canSave" @click="save(false)" data-dlg-save>
              <Icon name="download" :size="14"/>{{selection.keys.length>1?t('合并 WAV'):t('导出 WAV')}}
            </button>
            <button class="btn sm" :disabled="pending||!selection.canSave" @click="save(true)" data-dlg-insert>
              <Icon name="arrange" :size="14"/>{{t('插入编排')}}
            </button>
          </div>
        </footer>
      </section>
    </div>
  </section>
</template>

<style scoped>
.dialogue-page {
  container:dialogue / inline-size;
  display:flex;flex:1 1 0;min-height:0;min-width:0;width:100%;flex-direction:column;
  padding:var(--sp-3);gap:var(--sp-3);color:var(--text);font-size:var(--fs-md);overflow:auto;
}
.dlg-header,.line,.line-tools label,.only-ready,.authorization,.line-no,.row-actions,.alert,
summary,.meta,.rendered,.export label {display:flex;align-items:center;gap:var(--sp-2);min-width:0}
.dlg-header,.line {flex-wrap:wrap}
.dlg-header {padding-inline:var(--sp-1)}
h2 {margin:0;font-family:var(--font-display);font-size:var(--fs-xl);font-weight:700}
.dlg-icon,.avatar {display:grid;place-items:center;flex:none;width:34px;height:34px;border-radius:var(--r-sm);color:var(--accent);background:color-mix(in srgb,var(--accent) 12%,var(--surface))}
.avatar {font-weight:var(--fw-strong);font-size:var(--fs-lg);border-radius:var(--r-pill)}
.runtime,.number,.shortcut,small,.hint,.meta,.export label {font-size:var(--fs-sm);color:var(--text2)}
.runtime {display:flex;align-items:center;gap:var(--sp-1);padding:var(--sp-1) var(--sp-2);border:1px solid var(--hairline);border-radius:var(--r-pill);background:var(--surface)}
.runtime::before,.rendered i {content:"";display:block;width:6px;height:6px;flex:none;background:var(--muted);border-radius:var(--r-pill)}
.runtime.online::before,.rendered i {background:var(--t-ok)}
.push {flex:1}
.dlg-body {display:grid;grid-template-columns:clamp(298px,29%,368px) minmax(0,1fr);gap:var(--sp-3);min-height:0;flex:1}
aside {min-width:0;overflow:auto;scrollbar-width:thin;scrollbar-color:var(--border-strong) transparent}
.panel {min-width:0;background:var(--surface);border:1px solid var(--hairline);border-radius:var(--r-lg)}
.setup {display:grid;grid-template-columns:minmax(0,1fr);gap:var(--sp-2);padding:var(--sp-3) var(--sp-4)}
b {font-size:var(--fs-lg);font-weight:var(--fw-strong)}
.number,.line-no span,.range-row output {font-family:var(--font-num);font-variant-numeric:tabular-nums;white-space:nowrap}
.voice-picker,.ref-select,.fields,.range-row {display:grid;align-items:center;gap:var(--sp-2);min-width:0;grid-template-columns:auto minmax(0,1fr)}
.fields {grid-template-columns:repeat(2,minmax(0,1fr))}
.fields label {display:grid;gap:var(--sp-1);min-width:0;font-size:var(--fs-sm);color:var(--text2)}
select,input[type=number],textarea,.fields output {
  background:var(--surface-soft);color:var(--text);border:1px solid var(--hairline);border-radius:var(--r-sm);
  font:inherit;font-size:var(--fs-md);padding:var(--sp-2);width:100%;min-width:0;max-width:100%;
}
.fields output,select {overflow:hidden;white-space:nowrap;text-overflow:ellipsis;height:36px}
select.mini {width:auto;max-width:58%;height:29px;font-size:var(--fs-sm);padding-block:var(--sp-1)}
textarea {line-height:var(--lh-base);resize:vertical;display:block;overflow-wrap:anywhere;min-height:46px}
select:focus-visible,textarea:focus-visible,input[type=number]:focus-visible {outline:2px solid var(--accent);outline-offset:1px}
input[type=checkbox],input[type=range],progress {accent-color:var(--accent);margin:0}
input[type=range] {min-width:0;width:100%}
input[type=checkbox] {flex:none;width:15px;height:15px;cursor:pointer}
.line-no,.authorization,.line-tools label {cursor:pointer}
.authorization {align-items:flex-start;padding-block:var(--sp-2);line-height:var(--lh-base);background:var(--surface);position:sticky;bottom:0}
.authorization input {margin-top:2px}
.license,.alert span {overflow-wrap:anywhere;max-height:6em;overflow:auto}
.divider {height:1px;background:var(--hairline);margin-block:var(--sp-1)}
.range-row {grid-template-columns:auto minmax(48px,1fr) 6ch;min-height:32px}
.range-row output {text-align:right;color:var(--t-info);font-size:var(--fs-sm)}
.param input {flex:1;width:auto}
summary {cursor:pointer;list-style:none;min-height:24px;color:var(--text2);font-size:var(--fs-sm);font-weight:var(--fw-strong)}
summary::-webkit-details-marker {display:none}
summary :last-child {margin-left:auto}
details[open] summary :last-child {transform:rotate(90deg)}
details[open] summary {margin-bottom:var(--sp-2)}
.script {display:flex;flex-direction:column;min-height:0;overflow:hidden;container:lines / inline-size}
.toolbar,.line-tools,footer {padding:var(--sp-3) var(--sp-4);flex:none}
.toolbar {border-bottom:1px solid var(--hairline)}
.line-tools {padding-block:var(--sp-2);color:var(--text2);font-size:var(--fs-sm)}
.only-ready {gap:var(--sp-1);border:0;background:none;color:inherit;cursor:pointer;padding:var(--sp-1) var(--sp-2)}
.only-ready:hover:enabled {color:var(--accent)}
.rows {flex:1;overflow:auto;padding:var(--sp-1) var(--sp-3) var(--sp-4);scrollbar-color:var(--border-strong) transparent;scrollbar-width:thin}
.dlg-row {
  display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:var(--sp-2);padding:var(--sp-2) var(--sp-3);
  border:1px solid var(--hairline);background:var(--surface-soft);border-radius:var(--r-md);position:relative;
}
.dlg-row + .dlg-row {margin-top:var(--sp-2)}
.dlg-row:focus-within,.dlg-row.active {border-color:var(--accent);background:color-mix(in srgb,var(--accent) 4%,var(--surface))}
.line-no {align-self:start;padding-top:var(--sp-1);font-size:var(--fs-sm);color:var(--text2)}
.writing {min-width:0}
.writing textarea {font-size:var(--fs-lg);padding:0 var(--sp-1);background:transparent;border:none;outline:none}
.row-actions {gap:var(--sp-1);align-self:center}
.meta {justify-content:space-between;gap:var(--sp-1);margin:var(--sp-1);font-size:var(--fs-xs)}
.meta span {min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.meta .number {flex:none;font-size:var(--fs-xs)}
.rendered {gap:var(--sp-1)}
.dlg-row.done .line-no span,.live,.audition {color:var(--t-info)}
.dirty {color:var(--t-warn)}
.play-progress {position:absolute;bottom:0;left:var(--sp-3);right:var(--sp-3);height:2px;transform-origin:left;background:var(--accent)}
footer {border-top:1px solid var(--hairline);display:grid;gap:var(--sp-2);background:var(--surface)}
.action {justify-content:space-between}
.action progress {flex:1;min-width:64px;height:6px}
.alert,.error {color:var(--t-err);font-size:var(--fs-sm)}
.alert button {margin-left:auto}
.export input {width:72px;height:31px}
.export label {gap:var(--sp-1)}
.dialogue-page button:disabled {cursor:default;opacity:.45}
@container lines (max-width:580px) {
  .shortcut,.export .number {display:none}
  .dlg-row {grid-template-columns:auto minmax(0,1fr)}
  .row-actions {grid-column:2;justify-content:flex-end}
  .line-no {flex-direction:column}
  .toolbar,.line-tools,footer,.dlg-row {padding:var(--sp-2)}
  .rows {padding-inline:var(--sp-2)}
  .action .hint {max-width:48%}
}
@container dialogue (max-width:830px) {
  .dlg-body {grid-template-columns:clamp(222px,35%,280px) minmax(0,1fr);gap:var(--sp-2)}
  .setup {gap:var(--sp-1);padding:var(--sp-2)}
  .fields output,select {height:30px;padding-block:var(--sp-1)}
  .line,.line-tools,footer,.ref-select,.voice-picker {gap:var(--sp-1)}
  .toolbar,.line-tools,footer {padding-block:var(--sp-1)}
  .btn {padding-inline:var(--sp-2);font-size:var(--fs-sm)}
  .export input {width:62px}
  .authorization {padding-block:var(--sp-1)}
  .setup b {font-size:var(--fs-md)}
  .setup .number {font-size:var(--fs-xs)}
  .setup .btn {padding-inline:var(--sp-1)}
  [data-dlg-directory] span {position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
}
@container lines (min-width:380px) and (max-width:580px) {
  .dlg-row {grid-template-columns:auto minmax(0,1fr) auto}
  .row-actions {grid-column:auto}
}
@container dialogue (max-width:606px) {
  .dlg-body {display:flex;flex-direction:column;flex:none;min-height:auto}
  aside {max-height:min(35vh,250px)}
  .script {min-height:400px;max-height:88vh}
}
@media (max-height:740px) {
  .dialogue-page {gap:var(--sp-2);padding:var(--sp-2)}
  .toolbar,.line-tools,footer {padding-block:var(--sp-1)}
  .alert span {max-height:3em}
}
@container dialogue (max-width:430px) {
  .dlg-header .runtime {order:3}
  .toolbar,.export {gap:var(--sp-1)}
  .shortcut {display:none}
}
@media(max-height:520px) {
  .dlg-body {min-height:390px}
}
</style>
