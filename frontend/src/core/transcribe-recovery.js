// The queue is the sole retry owner for managed conversions. Only an explicit
// user action starts a new cycle after the initial attempt and one GPU retry.
export const CPU_DECISION='fufumidi_single_cpu_recovery_v1';
export function readCpuChoice(store){
  try{const choice=store.getItem(CPU_DECISION);return ['cpu','skip'].includes(choice)?choice:'';}catch{return '';}
}
export function saveCpuChoice(store, choice){
  try {
    if(choice==='cpu'||choice==='skip')store.setItem(CPU_DECISION,choice);
    else store.removeItem(CPU_DECISION);
  }catch{}
}
export function classifyRecovery(result){
  if(!result || result.ok || result.canceled || result.cancelled || result.aborted)return '';
  if(['INVALID_INPUT','NO_SPACE','MODEL_MISSING','IMPORT_FAILED','OUTPUT_INVALID'].includes(result.issue))return '';
  if(['GPU_MEMORY','GPU_RUNTIME','RUNTIME_MISSING'].includes(result.issue))return result.issue;
  return '';
}

export async function convertRecoverable(config, hooks) {
  const {run, ask, repair, cancel, batch, notify=()=>{}, store}=hooks;
  const canceled={ok:false,canceled:true};
  const cpuOnly=config.device==='cpu';
  // Native Vulkan is a separate process with its own driver. A CUDA repair
  // cannot fix it and must not mutate an unrelated Python installation.
  const vulkan=config.model==='dettato'&&String(config.dettato_native||'').startsWith('vulkan');
  const attempt=async (kind)=>{
    if(cancel())return canceled;
    const next={...config,gpu_attempt:kind};
    if(kind!=='first')next.forceSpawn=true;
    if(kind==='compact'){next.muscriptor_batch=1;next.miros_batch=1;}
    if(kind==='cpu'){next.device='cpu'; if(vulkan)next.dettato_native='cpu';}
    return run(next);
  };
  if(cpuOnly)return attempt('cpu');
  let result=await attempt('first');
  let issue=classifyRecovery(result);
  if(!issue||cancel())return cancel()?canceled:result;
  if(issue==='GPU_MEMORY'||issue==='GPU_RUNTIME'){
    if(issue==='GPU_RUNTIME'&&!vulkan){
      notify('probe');
      await repair('probe',result).catch(()=>false);
    }
    if(cancel())return canceled;
    notify('retry');
    result=await attempt('compact');
    if(result?.ok)return {...result,recovery:{reason:issue,attempt:'compact'}};
    issue=classifyRecovery(result);
  }
  while(issue && !cancel()){
    const canCpu=vulkan||issue!=='RUNTIME_MISSING';
    let choice=batch ? (issue==='GPU_MEMORY'?'cpu':'') : (canCpu?readCpuChoice(store):'');
    if(!choice){
      const answer=await ask({issue,...(vulkan?{vulkan:true}:{}),detail:String(result?.error||'').slice(-360),canCpu,batch});
      choice=answer?.choice;
      if(!batch&&canCpu&&answer?.remember)saveCpuChoice(store,choice);
    }
    if(cancel()||choice==='cancel')return canceled;
    if(choice==='skip')return {...canceled,skipped:true,issue,error:result?.error};
    if(choice==='cpu'&&canCpu){
      notify('cpu');
      const fallback=await attempt('cpu');
      if(!fallback?.ok)return fallback;
      const execution=fallback.execution||{};
      return {...fallback,execution:{...execution,fallback:issue},recovery:{reason:issue,attempt:'cpu'}};
    }
    if(choice==='repair'&&!vulkan){
      notify('repair');
      const fixed=await repair('install',result).catch(()=>false);
      if(!fixed){notify('repairFailed');continue;}
    }else if(choice!=='retry')return result;
    result=await attempt('compact');
    issue=classifyRecovery(result);
  }
  return cancel()?canceled:result;
}

// Serialize prompts and coalesce simultaneous rechecks of the same accelerator.
export function recoveryInbox(show){
  const waiters=new Map(), operations=new Map();
  function update(){show(waiters.values().next().value?.item||null);}
  function reply(id,answer){
    const entry=waiters.get(id);if(!entry)return;
    waiters.delete(id);update();entry.resolve(answer);
  }
  return {
    ask(item){
      if(waiters.has(item.id))return waiters.get(item.id).promise;
      let resolve;
      const promise=new Promise(r=>{resolve=r;});
      waiters.set(item.id,{item,promise,resolve});update();return promise;
    },
    reply,
    cancel(id){reply(id,{choice:'cancel'});},
    close(){for(const id of waiters.keys())reply(id,{choice:'cancel'});},
    once(key,run){
      if(!operations.has(key))operations.set(key,Promise.resolve().then(run).finally(()=>operations.delete(key)));
      return operations.get(key);
    }
  };
}
