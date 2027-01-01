<script setup>
// Localized task directory and spotlight steps. The music workshop keeps its own progress.
import { computed, onBeforeUnmount, onMounted, ref, watch, nextTick, defineAsyncComponent } from 'vue';
import { useListening } from '../stores/listening.js';
import { TOUR_CURSOR, findGuideSteps, restoreTourCursor, spotlightBox, placeGuide } from '../core/guide_navigation.js';
import { TOUR_PROGRESS, restoreGuideEntry } from '../core/startup_profile.js';
import { takePractice } from '../core/guide_practice.js';
import Icon from './Icon.vue';
import { useShortcutHints } from '../core/shortcut_hints.js';
import { useAppStore } from '../stores/app';
import LearningCenter from './LearningCenter.vue';
import { getLang, t } from '../core/i18n.js';

import { guideCatalog } from '../core/guide_catalog.js';
import { locateStep } from '../core/guide_navigation.js';
import { GOALS, listenForGuide, routeSuggestion } from '../core/guide_actions.js';
import { useGuidePractice } from '../core/guide_interaction.js';

const GuideExample=defineAsyncComponent(()=>import('./GuideExample.vue'));
const collapsed=ref(false),dockRight=ref(null);
let returnToPractice=false,unlisten;
const props = defineProps({welcome:Boolean});
const state = useAppStore();
const returnFocus=document.activeElement;
const { keys: shortcutKeys } = useShortcutHints();
function guideKeys(text) {
  return text.replaceAll('Ctrl+Shift+T', shortcutKeys.value.tabReopen || t('最近关闭'))
    .replaceAll('F1', shortcutKeys.value.guide || t('帮助'));
}
const SEEN_KEY = 'fufumidi_guide_ui4_seen';
const DONE_KEY = 'fufumidi_guide_done';
const resumeId = ref(takePractice(state));
const chapterIdx = ref(0);
const stepIdx = ref(0);
const targetRect = ref(null);
const targetMissing = ref(false);

const CHAPTERS = computed(() => guideCatalog(t));
const entry = restoreGuideEntry(CHAPTERS.value.map(c => c.id), getLang(), resumeId.value);
const cursor=ref(null);
try { cursor.value=restoreTourCursor(CHAPTERS.value, localStorage.getItem(TOUR_CURSOR)); } catch {}
const mode = ref(resumeId.value ? entry.mode : props.welcome ? 'welcome' : 'catalog');
const suggestion=computed(()=>mode.value==='catalog'?routeSuggestion(CHAPTERS.value,location.hash):null);
const goals=computed(()=>GOALS.flatMap(([c,s])=>{
  const chapter=CHAPTERS.value.findIndex(x=>x.id===c), group=CHAPTERS.value[chapter];
  const at=group?.steps.findIndex(x=>x.id===s);
  return at>=0 ? [{chapter,at,icon:group.icon,key:c+'.'+s,title:group.steps[at].title}] : [];
}));
const query=ref(''), mask=ref(null), lessonCard=ref(null), search=ref(null), cardStyle=ref({});
const matches=computed(()=>findGuideSteps(CHAPTERS.value,query.value,guideKeys));
const resumeLabel=computed(()=>cursor.value && CHAPTERS.value[cursor.value.chapter]?.steps[cursor.value.step]?.title);
const library=useListening();
const usingFallback=ref(false);
const doneChapters = ref(entry.done);
const chapter = computed(() => CHAPTERS.value[chapterIdx.value] || CHAPTERS.value[0]);
const step = computed(() => chapter.value.steps[stepIdx.value] || chapter.value.steps[0]);
const stepKey=computed(()=>chapter.value.id+'.'+step.value.id);
const overallDone = computed(() => doneChapters.value.length);
const overallPct = computed(() => Math.round((overallDone.value / CHAPTERS.value.length) * 100));
const isDone = (id) => doneChapters.value.includes(id);

let measureTimer=0, raf=0, observer, anchor, until=0;
function detach() {
  clearTimeout(measureTimer);
  cancelAnimationFrame(raf);
  observer?.disconnect();
  anchor=null;
}
function layout() {
  const root=mask.value, card=lessonCard.value;
  if(!root||!card||mode.value!=='lesson')return;
  if(dockRight.value!==null||collapsed.value){
    const left=dockRight.value?root.clientWidth-card.offsetWidth-12:12;
    cardStyle.value={left:Math.max(0,left)+'px',top:Math.max(0,root.clientHeight-card.offsetHeight-12)+'px',transform:'none'};
    return;
  }
  if(!anchor)return;
  if(!anchor.isConnected || !anchor.getClientRects().length){
    detach();
    targetRect.value=null;
    until=performance.now()+2300;
    measureTarget();
    return;
  }
  const w=root.clientWidth, h=root.clientHeight;
  const scale=root.getBoundingClientRect().width/w;
  const box=spotlightBox(anchor.getBoundingClientRect(), w, h, scale);
  if(!box && performance.now()<until){
    clearTimeout(measureTimer);
    measureTimer=setTimeout(layout,130);
    return;
  }
  targetRect.value=box;
  targetMissing.value=!box;
  // Do not slide the controls away from a pointer while a slow page finishes
  // mounting or its model counts change. Always move if they cover the target.
  const cur=cardStyle.value, x=parseFloat(cur.left),y=parseFloat(cur.top);
  const cw=card.offsetWidth,ch=Math.ceil(card.getBoundingClientRect().height/(root.getBoundingClientRect().width/w));
  // In the search lesson people immediately click the first result. Reserve
  // the result together with the input, but keep the highlight on the input.
  if(box && handsOn.value && stepKey.value==='resources.models'){
    const result=visible('.vm-card');
    const row=result&&spotlightBox(result.getBoundingClientRect(),w,h,scale);
    if(row){
      const left=Math.min(row.left,box.left), top=Math.min(row.top,box.top);
      const bounds={left,top,width:Math.max(row.left+row.width,box.left+box.width)-left,
        height:Math.max(row.top+row.height,box.top+box.height)-top};
      cardStyle.value=placeGuide(bounds,{width:w,height:h},{width:cw,height:ch});
      return;
    }
  }
  if(box && x>=0 && y>=0 && x+cw<=w && y+ch<=h &&
    (x+cw+8<=box.left || y+ch+8<=box.top || x>=box.left+box.width+8 || y>=box.top+box.height+8))return;
  cardStyle.value=placeGuide(box,{width:w,height:h},{width:cw,height:ch});
}
function queueLayout() {
  cancelAnimationFrame(raf);
  raf=requestAnimationFrame(layout);
}
function visible(selector,match){
  if(!selector)return null;
  return [...document.querySelectorAll(selector)].find(node=>{
    if(match&&!match(node))return false;
    if(!node.getClientRects().length || node.offsetWidth<2 || node.offsetHeight<2 ||
      node.closest('[inert],[hidden],[aria-hidden="true"]') || getComputedStyle(node).visibility!=='visible')return false;
    return !node.checkVisibility || node.checkVisibility({opacityProperty:true,visibilityProperty:true});
  });
}
function retryTarget(){
  detach();
  until=performance.now()+1800;
  targetMissing.value=false;
  if(step.value.route && location.hash!==step.value.route)location.hash=step.value.route;
  nextTick(measureTarget);
}
function lessonTarget(item){
  return resolve(item).target;
}
function followTarget(){
  if(mode.value!=='lesson')return;
  const next=lessonTarget(step.value)||visible(step.value.fallback);
  if(next!==anchor){
    detach();
    // The routed page can still be fading in. Do not declare its target
    // unavailable on the first frame of a transition.
    if(next)until=performance.now()+900;
    measureTarget();
  }
  else if(anchor)queueLayout();
}
function measureTarget() {
  if (mode.value!=='lesson') return;
  clearTimeout(measureTimer);
  const item=step.value;
  const primary=lessonTarget(item);
  if (!primary && performance.now()<until) {
    measureTimer=setTimeout(measureTarget,130);
    return;
  }
  anchor=primary || visible(item.fallback);
  usingFallback.value=!primary;
  if(anchor?.matches(':disabled,[aria-disabled="true"]'))usingFallback.value=true;
  if (!anchor) { targetRect.value=null;targetMissing.value=true;return; }
  anchor.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
  layout();
  if (typeof ResizeObserver==='function' && lessonCard.value) {
    observer ||= new ResizeObserver(queueLayout);
    observer.observe(anchor);
    observer.observe(lessonCard.value);
  }
  // Re-measure after the page transition. Scroll and resize use live bounds.
  measureTimer=setTimeout(layout,350);
}
const activeStep=computed(()=>mode.value==='lesson'?step.value:null);
const {handsOn,minimized,instruction,practiced,completed,record,context,resolve,otherQueue,resetTarget}=useGuidePractice({state,library,stepKey,activeStep,measure:followTarget,find:visible});
watch(()=>activeStep.value?.preview, (preview,_,cleanup)=>{
  if(!preview)return;
  if(preview==='player'){
    const wasOpen=state.playerbarOpen;
    state.playerbarOpen=true;
    cleanup(()=>{if(state.playerbarOpen)state.playerbarOpen=wasOpen;});
    return;
  }
  const before={mode:library.prefs.mode,tab:library.prefs.tab,sidebar:state.sidebarOpen};
  const audio=preview==='audio'||preview==='link';
  // A preview is temporary. Do not start playback, import files or alter queues.
  library.prefs.mode=audio?'audio':'midi';
  if(audio)library.prefs.tab=preview==='link'?'link':'library';
  if(preview==='sidebar')state.sidebarOpen=true;
  cleanup(()=>{
    if(preview==='sidebar'&&state.sidebarOpen)state.sidebarOpen=before.sidebar;
    if(library.prefs.mode!==(audio?'audio':'midi') || (audio && library.prefs.tab!==(preview==='link'?'link':'library')))return;
    library.prefs.mode=before.mode;library.prefs.tab=before.tab;
  });
});
watch(activeStep, s=>{
  detach();
  targetRect.value=null;
  targetMissing.value=usingFallback.value=collapsed.value=false;
  dockRight.value=null;
  cardStyle.value={};
  if(!s)return;
  cursor.value={chapter:chapterIdx.value,step:stepIdx.value};
  try {localStorage.setItem(TOUR_CURSOR,JSON.stringify({chapter:chapter.value.id,step:s.id}));} catch {}
  if(s.route && location.hash!==s.route)location.hash=s.route;
  nextTick(()=>{
    if(activeStep.value!==s || !lessonCard.value)return;
    lessonCard.value.scrollTop=0;
    until=performance.now()+2300;
    measureTarget();
  });
});
function tryStep() {
  dockRight.value=null;collapsed.value=false;
  handsOn.value=!handsOn.value;
  if(handsOn.value && !anchor){
    until=performance.now()+1800;
    targetMissing.value=false;
    nextTick(measureTarget);
  }else nextTick(queueLayout);
  const el=handsOn.value?anchor:lessonCard.value?.querySelector('[data-tour-try]');
  nextTick(()=>{ if(el?.isConnected)el.focus?.({preventScroll:true}); });
}
function goStep(n) {
  const live=handsOn.value;
  stepIdx.value = Math.max(0, Math.min(chapter.value.steps.length - 1, n));
  if(live)handsOn.value=true;
}
function openChapter(i, at=0) {
  query.value='';
  chapterIdx.value = i; stepIdx.value = at; mode.value = 'lesson';
}
function startGoal(key){
  const pair=locateStep(CHAPTERS.value,key);
  if(!pair)return;
  handsOn.value=false;
  resetTarget();
  openChapter(pair.chapter,pair.step);
  handsOn.value=true;
}
function fromAcademy(key){
  resumeId.value=undefined;
  if(key)startGoal(key);
  else mode.value='catalog';
}
function startExample(){
  returnToPractice=handsOn.value;
  mode.value='example';
}
function leaveExample(){
  mode.value='lesson';
  if(returnToPractice)handsOn.value=true;
}
function dock(){
  dockRight.value=dockRight.value===null?
    (lessonCard.value?.getBoundingClientRect().left||0)<window.innerWidth/2:!dockRight.value;
  nextTick(queueLayout);
}
watch(collapsed,()=>nextTick(queueLayout));
function saveProgress() { try { localStorage.setItem(TOUR_PROGRESS, JSON.stringify(doneChapters.value)); } catch (e) {} }
function finishChapter() {
  const id = chapter.value.id;
  cursor.value=null;
  try {localStorage.removeItem(TOUR_CURSOR);} catch {}
  if (!doneChapters.value.includes(id)) { doneChapters.value.push(id); saveProgress(); }
  if (doneChapters.value.length >= CHAPTERS.value.length) { mode.value = 'complete'; targetRect.value = null; return; }
  mode.value = 'catalog'; targetRect.value = null;
}
function nextStep() { if (stepIdx.value >= chapter.value.steps.length - 1) finishChapter(); else goStep(stepIdx.value + 1); }
function prevStep() { if (stepIdx.value === 0) { mode.value = 'catalog'; targetRect.value = null; } else goStep(stepIdx.value - 1); }
function markSeen() {
  try { localStorage.setItem(SEEN_KEY, '1'); localStorage.setItem(DONE_KEY, '1'); } catch (e) {}
  try { window.fuBridge && window.fuBridge.saveSettings && window.fuBridge.saveSettings({ guide_done: true }); } catch (e) {}
}
function close() {
  const restore=mask.value?.contains(document.activeElement);
  markSeen(); state.ui.guideOpen=false;
  if(restore)nextTick(()=>{if(returnFocus?.isConnected) returnFocus.focus?.({preventScroll:true});});
}
function startNext() {
  if (cursor.value) return openChapter(cursor.value.chapter,cursor.value.step);
  const i = CHAPTERS.value.findIndex((c) => !doneChapters.value.includes(c.id)); openChapter(i >= 0 ? i : 0); }
function onKey(e) {
  if(e.isComposing||e.keyCode===229||e.defaultPrevented||document.querySelector('dialog[open],[data-guide-run="true"]'))return;
  if(mode.value==='example'){
    if(e.key==='Escape'&&!document.querySelector('[data-guide-example] [data-dragging="true"]')){
      e.preventDefault();e.stopPropagation();leaveExample();
    }
    return;
  }
  if(handsOn.value){
    if(e.key==='Escape'&&mask.value?.contains(e.target)){
      e.preventDefault();e.stopPropagation();
      if(collapsed.value)collapsed.value=false;
      else tryStep();
    }
    return;
  }
  if(mode.value==='catalog' && e.key==='Escape' && query.value){
    e.preventDefault();e.stopImmediatePropagation();query.value='';search.value?.focus();return;
  }
  if(mode.value==='catalog' && (e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='f'){
    e.preventDefault();e.stopPropagation();search.value?.focus();search.value?.select();return;
  }
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
  if (mode.value === 'academy') return;
  if (mode.value === 'lesson') {
    if (e.key === 'Enter' && e.target?.closest?.('.guide-card button')) return;
    if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'ArrowLeft') prevStep(); else nextStep();
    }
  }
}
onMounted(() => { unlisten=listenForGuide(state,startGoal);window.addEventListener('keydown', onKey, true); window.addEventListener('resize', queueLayout); window.addEventListener('scroll',queueLayout,true); });
onBeforeUnmount(() => { unlisten?.();window.removeEventListener('keydown', onKey, true); window.removeEventListener('resize',queueLayout);window.removeEventListener('scroll',queueLayout,true);detach(); });
</script>

<template>
  <Teleport to="body">
    <div ref="mask" class="guide-mask" :class="{ 'no-target': mode !== 'lesson' || !targetRect, 'hands-on':handsOn, 'guide-aside':handsOn&&minimized }" @click.self="close">
      <div v-if="mode === 'lesson' && targetRect" class="guide-ring" :style="{ left: targetRect.left + 'px', top: targetRect.top + 'px', width: targetRect.width + 'px', height: targetRect.height + 'px' }"></div>

      <section v-if="mode==='welcome'||mode==='goals'" class="guide-card guide-start" v-focus-trap role="dialog" aria-modal="true" aria-labelledby="greeting" data-guide-welcome>
        <div class="guide-top">
          <div><span class="guide-eyebrow">FUFUMIDI</span><h2 id="greeting">{{ mode==='welcome'?t('欢迎使用 FuFumidi'):t('想先做什么？') }}</h2></div>
          <button class="icon-btn" :title="t('跳过')" :aria-label="t('跳过')" @click="close"><Icon name="close" :size="16"/></button>
        </div>
        <template v-if="mode==='welcome'">
          <p>{{t('在音乐里播放和看谱，在工作台编辑，在创作里把录音转成 MIDI。模型和音色可以按需下载。')}}</p>
          <p>{{guideKeys(t('可随时跳过，按 F1 或点问号继续。'))}}</p>
        </template>
        <div v-else class="guide-goals">
          <button v-for="g in goals" :key="g.key" :data-guide-goal="g.key" type="button" @click="startGoal(g.key)">
            <Icon :name="completed.includes(g.key)?'check':g.icon" :size="17"/>{{g.title}}
          </button>
        </div>
        <div class="guide-bottom">
          <button class="btn ghost sm" @click="close">{{t('稍后再说')}}</button>
          <button v-if="mode==='welcome'" class="btn sm" data-tour-skip-intro @click="mode='goals'">{{t('跳过介绍')}}</button>
          <button class="btn primary sm" @click="mode=mode==='welcome'?'goals':'catalog'">{{mode==='welcome'?t('选择目标'):t('所有章节')}}</button>
        </div>
      </section>
      <GuideExample v-else-if="mode==='example'" :playing="!!(state.playing||state.studioPlaying)" @back="leaveExample" @done="record('playedit.roll')" />
      <LearningCenter v-else-if="mode === 'academy'" :resume-id="resumeId" @tour="fromAcademy" @close="close" />
      <section v-else-if="mode === 'catalog'" v-focus-trap class="guide-card guide-catalog" role="dialog" aria-modal="true" aria-labelledby="guide-title" data-guide-directory>
        <div class="guide-top">
          <div><span class="guide-eyebrow">FUFUMIDI GUIDE</span><h2 id="guide-title">{{ t('新手引导') }}</h2></div>
          <button class="icon-btn" :title="t('跳过')" :aria-label="t('跳过')" @click="close"><Icon name="close" :size="16" /></button>
        </div>
        <div class="guide-quick">
          <button type="button" class="btn sm" @click="mode='goals'">{{t('选择目标')}}</button>
          <button v-if="suggestion" type="button" class="btn ghost sm" @click="openChapter(suggestion.chapter,suggestion.step)">{{t('当前页')}} · {{suggestion.title}}</button>
          <span>{{t('实操完成')}} {{completed.length}}</span>
        </div>
        <div class="guide-search">
          <Icon name="search" :size="16"/>
          <input type="text" ref="search" v-model="query" :aria-label="t('搜索引导步骤')" :placeholder="t('搜索操作，例如音频联动、关闭窗口')" data-tour-search
            @keydown.enter.prevent="!$event.isComposing && matches.length && openChapter(matches[0].chapter,matches[0].step)">
          <button v-if="query" type="button" class="icon-btn" :aria-label="t('清除')" @click="query='';search?.focus()"><Icon name="close" :size="15"/></button>
          <kbd v-else>Ctrl F</kbd>
        </div>
        <div class="directory-scroll">
        <div v-if="query.trim()" class="guide-matches">
          <div class="guide-overall-txt" role="status">{{matches.length ? t('匹配的步骤')+' · '+matches.length : t('未找到相关步骤，试试更短的关键词。')}}</div>
          <button type="button" v-for="m in matches" :key="m.key" class="guide-ch" :data-tour-result="m.key" @click="openChapter(m.chapter,m.step)">
            <span class="guide-ch-ic"><Icon :name="CHAPTERS[m.chapter].icon" :size="17"/></span>
            <span class="guide-ch-copy"><b>{{m.title}}</b><small>{{m.group}} · {{m.step+1}} / {{CHAPTERS[m.chapter].steps.length}}</small></span>
            <Icon name="forward" :size="14"/>
          </button>
        </div>
        <template v-else>
        <div class="guide-overall-txt">
          <span>{{ t('已完成') }} {{ overallDone }} / {{ CHAPTERS.length }} {{ t('章') }}</span>
          <div class="guide-overall"><i :style="{ width: overallPct + '%' }"></i></div>
          <span>{{ overallPct }}%</span>
        </div>
        <button type="button" class="guide-resume" data-tour-resume v-if="resumeLabel" @click="startNext">
          <Icon name="play" :size="15"/><strong>{{ t('继续学习') }}</strong><span>{{resumeLabel}}</span>
        </button>
        <div class="guide-chapters">
          <button v-for="(c, i) in CHAPTERS" :key="c.id" :data-tour-chapter="c.id" class="guide-ch" :class="{ done: isDone(c.id) }" @click="openChapter(i)">
            <span class="guide-ch-ic"><Icon :name="c.icon" :size="17" /></span>
            <span class="guide-ch-copy"><b>{{ c.title }}</b><small>{{ c.desc }}</small></span>
            <span class="guide-ch-steps">{{ isDone(c.id) ? t('已完成') : c.steps.length + ' ' + t('步') }}</span>
            <Icon :name="isDone(c.id) ? 'check' : 'forward'" :size="13" />
          </button>
        </div>
        </template>
        </div>
        <div class="guide-bottom directory-footer">
          <button class="btn sm" data-tour-workshop @click="mode = 'academy'">{{ t('音乐工坊 · 中文课程') }}</button>
          <button class="btn ghost sm" @click="close">{{ t('稍后再说') }}</button>
          <button class="btn primary sm" data-tour-start @click="startNext">{{ cursor || overallDone ? t('继续学习') : t('开始学习') }} <Icon name="forward" :size="13" /></button>
        </div>
      </section>

      <section v-else-if="mode === 'lesson'" ref="lessonCard" class="guide-card guide-lesson" :class="{'practice-compact':handsOn&&instruction&&!targetMissing&&!usingFallback,'guide-collapsed':collapsed}" :style="cardStyle" v-focus-trap
        role="dialog" :aria-modal="!handsOn" :aria-label="collapsed?step.title:undefined" :aria-labelledby="collapsed?undefined:'guide-step-title'" :data-tour-step="chapter.id+'-'+step.id">
        <div class="guide-top">
          <button v-if="!collapsed" class="guide-back" @click="mode = 'catalog'; targetRect = null"><Icon name="back" :size="13" /> {{ t('章节') }}</button>
          <div v-if="handsOn" class="guide-actions">
            <button type="button" class="btn ghost sm" data-tour-collapse :aria-expanded="!collapsed" @click="collapsed=!collapsed">{{collapsed?t('展开提示'):t('收起提示')}}</button>
            <button type="button" class="icon-btn" data-tour-move :title="t('移到另一侧')" :aria-label="t('移到另一侧')" @click="dock">↔</button>
          </div>
          <button class="icon-btn" :title="t('跳过')" :aria-label="t('跳过')" @click="close"><Icon name="close" :size="16" /></button>
        </div>
        <div class="guide-ch-line">{{ chapter.title }}<span>{{ stepIdx + 1 }} / {{ chapter.steps.length }}</span></div>
        <div class="guide-progress">
          <button v-for="(s,i) in chapter.steps" type="button" :key="s.id" :aria-label="s.title" :title="s.title"
            :aria-current="i===stepIdx?'step':undefined" @click="goStep(i)"><i :class="{on:i===stepIdx,done:i<stepIdx}"></i></button>
        </div>
        <div class="guide-step" :key="stepIdx">
          <span class="guide-ico"><Icon :name="chapter.icon" :size="20" /></span>
          <div aria-live="polite"><h2 id="guide-step-title">{{ step.title }}</h2><p>{{ guideKeys(step.desc) }}</p></div>
        </div>
        <div v-if="practiced" role="status" class="guide-hint guide-success"><Icon name="check" :size="14"/> {{t('实操完成')}}</div>
        <div v-else-if="instruction && handsOn" class="guide-hint" aria-live="polite">{{t(instruction)}}</div>
        <div v-if="stepKey==='create.engines'" class="guide-hint" data-guide-gpu-help>{{t('显存占用不能证明正在加速。看结果行的实际设备和日志，区分手选 CPU、缺少 GPU 依赖和显存不足后的回退。')}}</div>
        <div v-if="!handsOn && !practiced && completed.includes(stepKey)" class="guide-hint">{{t('已练过')}}</div>
        <button v-if="otherQueue" type="button" class="btn sm" @click="resetTarget">{{t('改用当前队列')}}</button>
        <div v-if="!practiced && !context && (targetMissing || usingFallback)" class="guide-hint">
          <template v-if="stepKey==='create.review'">{{t('还没有可复核的结果。可先用已有 MIDI 练习校对，这不会完成转录任务。')}}</template>
          <template v-else-if="stepKey==='create.run'">{{t('优先选择已就绪的模型并添加待转录的文件。已有结果可直接校对或重试入库。')}}</template>
          <template v-else-if="stepKey==='create.takes'">{{t('当前曲目只有一个版本。请先打开双版本转录结果。')}}</template>
          <template v-else-if="stepKey==='playedit.training'">{{t('请切到桌面版，检查声库制作组件。也可从「歌手与训练」进入本机制库。')}}</template>
          <template v-else-if="stepKey==='create.listen'">{{t('请先在该曲的转录结果中点「校对与编排」。')}}</template>
          <template v-else-if="['library.viz','library.score'].includes(stepKey)&&!state.currentSong">{{t('请先选择一首 MIDI。')}}</template>
          <template v-else-if="['playedit.roll','playedit.inspect'].includes(stepKey)">{{t('请先打开 MIDI 或创建工程。')}}</template>
          <template v-else>{{ t('当前布局未显示这个控件。可先返回普通视图，再从目录重试。') }}</template>
          <button class="btn ghost sm" @click="retryTarget">{{t('重新定位')}}</button>
        </div>
        <button v-if="['playedit.roll','create.queue','create.engines','create.run','create.review','create.listen'].includes(stepKey)" type="button" data-tour-example class="btn sm guide-sample" @click="startExample">
          <Icon name="music" :size="14"/>{{t('用练习 MIDI 校对')}}
        </button>
        <div class="guide-bottom">
          <button type="button" class="btn sm" data-tour-try :aria-pressed="handsOn" @click="tryStep">{{ handsOn?t('回到引导'):t('去操作') }}</button>
          <div class="guide-actions">
            <button class="btn ghost sm" @click="prevStep">{{ stepIdx === 0 ? t('章节') : t('上一步') }}</button>
            <button v-if="stepIdx < chapter.steps.length - 1" class="btn primary sm" data-tour-next @click="nextStep">{{ t('下一步') }} <Icon name="forward" :size="13" /></button>
            <button v-else class="btn primary sm" data-tour-finish @click="finishChapter">{{ t('完成本章') }} <Icon name="check" :size="13" /></button>
          </div>
        </div>
        <div class="guide-foot" v-if="!handsOn">{{ guideKeys(t('← → 切换步骤 · Esc 暂停 · F1 返回引导')) }}</div>
      </section>

      <section v-else class="guide-card guide-catalog" role="dialog" v-focus-trap aria-modal="true" :aria-label="t('全部章节已完成')">
        <div class="guide-done-ico"><Icon name="check" :size="28" /></div>
        <h2>{{ t('全部章节已完成') }}</h2>
        <p class="guide-lead">{{ guideKeys(t('按 F1 可重看任意章节，或进入音乐工坊练习。')) }}</p>
        <div class="guide-bottom"><button class="btn ghost sm" @click="mode = 'catalog'; targetRect = null">{{ t('再看一遍') }}</button><button class="btn primary sm" @click="close">{{ t('开始使用') }}</button></div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.guide-mask { position: fixed; inset: 0; z-index: calc(var(--z-overlay) + 1); background: transparent; }
.guide-mask.no-target { background: color-mix(in srgb, var(--canvas) 58%, transparent); }
.guide-ring { position: fixed; z-index: 1; border: 2px solid var(--accent-sky); border-radius: var(--r-md); pointer-events: none; box-shadow: 0 0 0 9999px color-mix(in srgb, var(--canvas) 58%, transparent), 0 0 0 3px color-mix(in srgb, var(--accent-sky) 16%, transparent), 0 0 30px color-mix(in srgb, var(--accent-sapphire) 28%, transparent); transition: left var(--motion-base) var(--ease-out), top var(--motion-base) var(--ease-out), width var(--motion-base) var(--ease-out), height var(--motion-base) var(--ease-out); }
.guide-card { position: fixed; z-index: 2; left: 50%; top: 50%; transform: translate(-50%, -50%); width: min(560px, calc(100vw - var(--sp-6) * 2)); max-height: 86vh; overflow-y: auto; padding: var(--sp-5); border: 1px solid color-mix(in srgb, var(--ornament) 46%, var(--hairline)); border-radius: var(--r-lg); background-color: color-mix(in srgb, var(--surface) 86%, transparent); backdrop-filter: var(--glass-blur); box-shadow: var(--sh-3); color: var(--text); }
.guide-top { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); }
.guide-eyebrow { color: var(--accent-sky); font: var(--fs-xs) var(--font-num); letter-spacing: .16em; }
.guide-top h2 { margin: var(--sp-1) 0 0; font-size: var(--fs-xl); letter-spacing: -.02em; }
.guide-lead { margin: var(--sp-3) 0 var(--sp-4); color: var(--text2); font-size: var(--fs-sm); line-height: 1.65; }
.guide-overall { height: 5px; border-radius: var(--r-pill); background: var(--surface-soft); overflow: hidden; }
.guide-overall i { display: block; height: 100%; background: linear-gradient(90deg, var(--accent-sapphire), var(--accent-sky)); border-radius: var(--r-pill); }
.guide-overall-txt { margin: var(--sp-2) 0 var(--sp-3); color: var(--text3); font: var(--fs-xs) var(--font-num); }
.guide-chapters { display: flex; flex-direction: column; gap: var(--sp-2); }
.guide-ch { display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-2) var(--sp-3); border: 1px solid var(--hairline); border-radius: var(--r-md); background: color-mix(in srgb, var(--surface) 58%, transparent); color: var(--text); text-align: left; cursor: pointer; }
.guide-ch:hover { border-color: color-mix(in srgb, var(--accent-sky) 35%, var(--hairline)); background: color-mix(in srgb, var(--accent-sapphire) 8%, var(--surface)); }
.guide-ch.done { border-color: color-mix(in srgb, var(--accent-sky) 24%, var(--hairline)); }
.guide-ch-ic { width: 32px; height: 32px; border-radius: var(--r-sm); display: grid; place-items: center; flex: none; color: var(--accent-sky); background: color-mix(in srgb, var(--accent-sapphire) 12%, var(--surface)); }
.guide-ch-copy { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.guide-ch-copy b { font-size: var(--fs-sm); }
.guide-ch-copy small { color: var(--text3); font-size: var(--fs-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.guide-ch-steps { flex: none; color: var(--accent-sky); font: var(--fs-xs) var(--font-num); }
.guide-back { display: inline-flex; align-items: center; gap: var(--sp-1); border: 0; background: transparent; color: var(--text3); font-size: var(--fs-xs); cursor: pointer; padding: 0; }
.guide-ch-line { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); margin-top: var(--sp-2); color: var(--text2); font-size: var(--fs-xs); }
.guide-ch-line span { color: var(--text3); font-family: var(--font-num); }
.guide-progress { display: flex; gap: var(--sp-1); margin: var(--sp-3) 0 var(--sp-4); }
.guide-progress i { height: 2px; flex: 1; border-radius: var(--r-pill); background: color-mix(in srgb, var(--hairline) 80%, transparent); }
.guide-progress i.done { background: color-mix(in srgb, var(--accent-sky) 55%, transparent); }
.guide-progress i.on { background: var(--accent-sky); box-shadow: 0 0 10px color-mix(in srgb, var(--accent-sky) 45%, transparent); }
.guide-step { display: flex; align-items: flex-start; gap: var(--sp-3); }
.guide-ico { width: 40px; height: 40px; border-radius: var(--r-md); display: grid; place-items: center; flex: none; color: var(--accent-sky); background: color-mix(in srgb, var(--accent-sapphire) 16%, var(--surface)); border: 1px solid color-mix(in srgb, var(--accent-sky) 22%, var(--hairline)); }
.guide-step h2 { margin: 0 0 var(--sp-1); font-size: var(--fs-lg); }
.guide-step p { margin: 0; color: var(--text2); font-size: var(--fs-sm); line-height: 1.7; }
.guide-hint { margin-top: var(--sp-3); padding: var(--sp-2) var(--sp-3); border-radius: var(--r-sm); background: color-mix(in srgb, var(--accent-sky) 8%, var(--surface)); color: var(--text3); font-size: var(--fs-xs); }
.guide-bottom { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); margin-top: var(--sp-5); }
.guide-count { color: var(--text3); font: var(--fs-xs) var(--font-num); }
.guide-actions { display: flex; align-items: center; gap: var(--sp-2); }
.guide-foot { margin-top: var(--sp-3); padding-top: var(--sp-3); border-top: 1px solid var(--hairline); color: var(--text3); font-size: var(--fs-xs); text-align: center; }
.guide-done-ico { width: 56px; height: 56px; margin: var(--sp-4) auto var(--sp-2); border-radius: 50%; display: grid; place-items: center; color: var(--accent-sky); background: color-mix(in srgb, var(--accent-sapphire) 16%, var(--surface)); border: 1px solid color-mix(in srgb, var(--accent-sky) 30%, var(--hairline)); }
.guide-catalog h2 { margin: var(--sp-1) 0; font-size: var(--fs-xl); }
@media (max-width: 760px) { .guide-card { width: calc(100vw - var(--sp-4) * 2); max-height: 80vh; padding: var(--sp-4); } }

.guide-card { background:var(--ui-popover,var(--canvas)); color:var(--ink); border:1px solid var(--ui-edge,var(--hairline)); overscroll-behavior:contain; }
.guide-catalog { width:min(676px,calc(100vw - 32px)); padding:var(--sp-4); }
.guide-search,.guide-resume,.guide-overall-txt { display:flex;align-items:center;gap:var(--sp-2); }
.guide-search { margin:var(--sp-3) 0; border:1px solid var(--ui-edge); background:var(--ui-field); padding:0 var(--sp-3); min-height:40px; border-radius:var(--r-md); color:var(--ui-muted); }
.guide-search:focus-within { border-color:var(--accent); }
.guide-search input { flex:1;min-width:0;background:none;color:var(--ink);border:0;outline:none;font:inherit; }
.guide-search kbd {font:var(--fs-xs) var(--font-num);white-space:nowrap;}
.guide-overall {flex:1;}
.guide-overall-txt {color:var(--ui-muted);font-variant-numeric:tabular-nums;}
.guide-chapters { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(264px,100%),1fr)); }
.guide-ch { min-width:0; gap:var(--sp-2);min-height:68px;padding:var(--sp-2);background:var(--ui-inset); }
.guide-ch-copy small,.guide-ch-copy b {white-space:normal;line-height:1.45;overflow-wrap:anywhere;}
.guide-ch-copy small,.guide-ch-steps {color:var(--ui-muted);}
.guide-matches {display:grid;gap:var(--sp-1);}
.guide-catalog[data-guide-directory] {display:flex;flex-direction:column;max-height:min(92vh,calc(100vh - var(--sp-5)));overflow:hidden;}
.guide-catalog[data-guide-directory] > :not(.directory-scroll) {flex:none;}
.directory-scroll {min-height:0;overflow:auto;overscroll-behavior:contain;scroll-padding-block:var(--sp-2);padding:var(--sp-1);}
@media (max-height:435px), (max-width:500px) {
  /* Even at a large text scale, all controls remain part of one scroll flow. */
  .guide-catalog[data-guide-directory] {display:block;overflow:auto;}
  .directory-scroll {overflow:visible;}
}
.guide-matches .guide-ch {min-height:54px;}
.guide-resume {padding:var(--sp-2);width:100%;text-align:start;color:var(--ui-link);background:color-mix(in srgb,var(--accent) 9%,var(--ui-inset));border:1px solid var(--ui-edge);border-radius:var(--r-md);cursor:pointer;margin-bottom:var(--sp-2);}
.guide-resume span {color:var(--ink);overflow-wrap:anywhere;}
.guide-bottom,.guide-actions {flex-wrap:wrap;gap:var(--sp-2);}
.directory-footer {padding:var(--sp-3) 0 0;background:var(--ui-popover,var(--canvas));margin-top:var(--sp-3);border-top:1px solid var(--hairline);}
.directory-footer button:first-child {margin-inline-end:auto;}
.guide-lesson {width:min(422px,calc(100vw - 32px)); padding:var(--sp-4);transition:none;animation:none;}
.guide-lesson .guide-progress { display:flex;height:auto;gap:3px;align-items:center;margin:0 0 var(--sp-2); }
.guide-progress button {padding:0;flex:1;min-width:0;display:flex;align-items:center;height:26px;background:none;border:none;cursor:pointer;}
.guide-progress button i {display:block;height:4px;}
.guide-progress button:hover i {background:var(--accent);}
.guide-step>div {min-width:0;overflow-wrap:anywhere;}
.guide-step h2 {margin-bottom:var(--sp-2);}
.guide-step p {line-height:1.7;}
.guide-foot {text-align:center;}
.guide-back,.guide-card button {cursor:pointer;}
.guide-card :focus-visible {outline:2px solid var(--accent);outline-offset:2px;}
.guide-card input:focus-visible {outline:none;}
.guide-start p {line-height:1.7;color:var(--text2);margin:var(--sp-4) 0;}
.guide-goals {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr));gap:var(--sp-2);margin:var(--sp-4) 0;}
.guide-goals button {display:flex;align-items:center;gap:var(--sp-2);background:var(--surface);border:1px solid var(--hairline);border-radius:var(--r-md);padding:var(--sp-3);text-align:left;color:var(--text);font-size:var(--fs-sm);}
.guide-goals button:hover,.guide-goals button:focus-visible {border-color:var(--accent-sky);color:var(--accent-sky);}
.guide-quick {display:flex;align-items:center;flex-wrap:wrap;gap:var(--sp-2);margin-top:var(--sp-3);font-size:var(--fs-xs);color:var(--text2);}
.guide-quick span {margin-inline-start:auto;}
.guide-mask.hands-on {background:transparent;pointer-events:none;}
.guide-mask.hands-on .guide-card {pointer-events:auto;max-height:min(54vh,450px);}
.guide-mask.hands-on .guide-ring {box-shadow:0 0 0 3px color-mix(in srgb,var(--accent-sky) 25%,transparent);}
.guide-success {color:var(--accent-sky);}
.guide-mask.guide-aside {visibility:hidden;}
/* Leave the workspace available while the user is performing a task. */
.guide-lesson.practice-compact {padding:var(--sp-3);}
.guide-lesson.practice-compact .guide-progress,
.guide-lesson.practice-compact .guide-step p,
.guide-lesson.practice-compact .guide-step .guide-ico {display:none;}
.guide-lesson.practice-compact .guide-step h2 {font-size:var(--fs-md);margin:0;}
.guide-lesson.practice-compact .guide-ch-line {display:none;}
.guide-lesson.practice-compact .guide-step,
.guide-lesson.practice-compact .guide-hint,
.guide-lesson.practice-compact .guide-bottom {margin-block:var(--sp-1);}
.guide-lesson.practice-compact .guide-top {margin-bottom:var(--sp-1);}
.guide-bottom,.guide-actions {flex-wrap:wrap;}
.guide-lesson.guide-collapsed{width:max-content;max-width:calc(100vw - 24px);padding:var(--sp-1);}
.guide-lesson.guide-collapsed>:not(.guide-top){display:none}
.guide-lesson.guide-collapsed .guide-top{margin:0}
.guide-card .guide-top,.guide-card .guide-actions,.guide-bottom{flex-wrap:wrap}
.guide-card .btn,.guide-goals button{height:auto;white-space:normal;overflow-wrap:anywhere}
.guide-sample{margin:var(--sp-1) 0;color:var(--ui-link)}
@media (prefers-reduced-motion:reduce){.guide-card,.guide-ring,.guide-mask,.guide-mask *{animation:none!important;transition:none!important}}
</style>
