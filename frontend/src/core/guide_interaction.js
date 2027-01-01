import { computed, ref, shallowReactive, watch, nextTick } from 'vue';
import { matchShortcut } from './app_shortcuts.js';
import { ACTION_PROGRESS, ACTIONS, changedForStep, readActions, guideActions } from './guide_actions.js';
import { guidedControl, guideProof, resetGuideJob } from './guide_evidence.js';

// One visible task at a time. Closing the guide never cancels the user's work.
export function useGuidePractice({state,library,stepKey,activeStep,measure,find}) {
  const handsOn=ref(false), completed=ref([]), minimized=ref(false);
  const practiced=ref(false),notice=ref(''),context=ref(''),otherQueue=ref(false);
  const instruction=computed(()=>context.value||notice.value||ACTIONS[stepKey.value]||'');
  const job=shallowReactive({});
  const resolve=step=>guidedControl(stepKey.value,step,job,find,state.currentSong?.id);
  function resetTarget(){
    resetGuideJob(job);
    otherQueue.value=false;
    notice.value=context.value='';
    if(handsOn.value){
      handsOn.value=false;
      handsOn.value=true;
    }
    measure();
  }
  try { completed.value=readActions(localStorage.getItem(ACTION_PROGRESS)); } catch {}
  function record(key){
    if(!Object.hasOwn(ACTIONS,key)||completed.value.includes(key))return;
    completed.value=[...completed.value,key];
    try{localStorage.setItem(ACTION_PROGRESS,JSON.stringify(completed.value));}catch{}
  }
  watch(activeStep,()=>{
    handsOn.value=false;
    practiced.value=minimized.value=otherQueue.value=false;
    notice.value=context.value='';
  },{flush:'sync'});
  watch([handsOn,activeStep],([live,step],_,cleanup)=>{
    if(!live||!step)return;
    const key=stepKey.value;
    let active=true,frame=0;
    const proof=guideProof(key,job);
    function accept(){
      if(!active||!handsOn.value||key!==stepKey.value)return;
      practiced.value=true;
      record(key);
    }
    notice.value='';
    const leave=guideActions.enter(key,accept,message=>{notice.value=message;},proof);
    const evidence={
      'start.dot':()=>!!state.ui.dotOpen,
      'library.source':()=>library.prefs.mode,
      'appearance.tasks':()=>!!find('[data-guide="task-center-btn"][aria-expanded="true"]'),
      'appearance.look':()=>!!state.ui.appearanceOpen,
      'appearance.shortcuts':()=>!!state.ui.settingsOpen,
      'rhythm.show':()=>!!find('[data-guide-options="true"]'),
      'playedit.training':()=>!!find('[data-guide="ds-maker"]'),
      'playedit.arrange':()=>!!find('[data-editor-panel="arrange"][aria-pressed="true"]'),
      'create.delivery':()=>Array.from(find('[data-guide="review-output"]')?.querySelectorAll('select')||[],el=>el.value).join('|'),
      'resources.models':()=>{
        const input=find('[data-guide="model-search"]');
        return Number(input?.dataset.guideMatches)>0 ? input.value.trim() : '';
      }
    }[key];
    let previous=evidence?.(),intent=false;
    let playingId=null,requested=null;
    const check=()=>{
      if(!active)return;
      if(find('[data-guide-run="true"]')){state.ui.guideOpen=false;return;}
      // Let modal tools, the native close prompt and user confirmations own focus.
      minimized.value=!!find('dialog[open],[aria-modal="true"]:not(.guide-card)')||
        !!(state.ui.settingsOpen||state.ui.appearanceOpen||state.ui.dotOpen||state.dialog);
      const result=resolve(step);
      context.value=result.hint||'';
      otherQueue.value=!!result.other;
      if(key==='library.views'){
        const id=state.currentSong?.id;
        if(playingId!==id)playingId=null;
        if(requested?.id===id&&state.playing!==requested.wasPlaying){
          if(state.playing)playingId=id;
          else if(playingId&&playingId===id)accept();
          requested=null;
        }
        if(playingId&&state.playing)context.value='曲目正在播放。用相同按钮或快捷键暂停。';
        if(!id)context.value='还没有选中曲目。先用曲库列表选一首，或导入文件。';
      }
      if(evidence){
        const current=evidence();
        if(intent&&changedForStep(key,previous,current))accept();
        previous=current;
      }
      if(!minimized.value)measure();
    };
    const schedule=()=>{if(active&&!frame)frame=requestAnimationFrame(()=>{frame=0;check();});};
    const interact=ev=>{
      if(ev.isComposing||ev.keyCode===229||ev.target?.closest?.('.guide-mask'))return;
      if(ev.type==='transitionend'||ev.type==='animationend'){schedule();return;}
      const target=ev.target;
      if(key==='library.views'&&state.currentSong&&!state.studioPlaying&&
        (ev.type==='click'&&target?.closest?.('.tp-play')||ev.type==='keydown'&&matchShortcut(ev)==='toggle')){
        requested={id:state.currentSong?.id,wasPlaying:state.playing};
      }
      if(ev.type==='click'&&key==='create.engines'&&target?.closest?.('[data-guide="model-options"] button')){
        // The button may already be selected. Require both the user's choice and
        // the live model list's ready state; disabled/missing engines never pass.
        const button=target.closest('button');
        nextTick(()=>{
          if(!active||!button.isConnected||!button.matches('[aria-pressed="true"]:enabled'))return;
          const mode=find('[data-guide-mode]')?.dataset;
          if(mode?.guideReady==='true'&&mode.guideMissing!=='true'&&mode.guideRepair!=='true')accept();
        });
      }
      const tapped=target?.closest?.(step.selector)||target?.closest?.(step.fallback);
      if(tapped||ev.type==='keydown'&&['appearance.shortcuts','start.dot'].includes(key))intent=true;
      schedule();
    };
    const changes=new MutationObserver(records=>{
      if(records.some(r=>!r.target.closest?.('.guide-mask')))schedule();
    });
    changes.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:[
      'aria-expanded','aria-pressed','aria-modal','hidden','open','disabled','data-job-status','data-guide-options',
      'data-guide-run','data-guide-matches','data-guide-mode','data-guide-ready','data-guide-missing','data-guide-paused',
      'data-guide-project','data-guide-audio','data-guide-repair','data-guide-installing','data-guide-pending',
    ]});
    const events=['click','keydown','input','change','drop','compositionend','transitionend','animationend'];
    events.forEach(e=>document.addEventListener(e,interact,true));
    window.addEventListener('focus',schedule);
    const unwatch=watch(()=>[state.ui.settingsOpen,state.ui.appearanceOpen,state.ui.dotOpen,library.prefs.mode,state.currentSong?.id,
      state.dialog,state.playing,job.id,job.project,job.midi],schedule);
    nextTick(()=>{if(active)check();});
    cleanup(()=>{
      active=false;leave();changes.disconnect();unwatch();cancelAnimationFrame(frame);
      events.forEach(e=>document.removeEventListener(e,interact,true));
      window.removeEventListener('focus',schedule);
      minimized.value=false;
      context.value='';
    });
  },{flush:'sync'});
  return {handsOn,minimized,instruction,practiced,completed,record,resolve,context,otherQueue,resetTarget};
}
