// Watch the active local player itself. The user may never open a visualizer.
// A lifecycle event only prompts a health check, never an unconditional play().
export function watchOutputRecovery({ctx,devices,media,active,recover,notify,
  page=globalThis.document,host=globalThis.window,delay=1200}) {
  const events=[[ctx,'statechange'],[devices,'devicechange'],[media,'play'],
    [page,'resume'],[page,'visibilitychange'],[host,'pageshow'],[host,'focus']];
  let timer=null,disposed=false,busy=false,resumed=false;
  const needed=()=>!disposed&&ctx.state!=='running'&&active();
  function clear() {
    if(timer!==null)clearTimeout(timer);
    timer=null;
  }
  async function check() {
    timer=null;
    if(!needed()||busy)return;
    busy=true;resumed=false;
    try {await recover();}
    catch {resumed=false;if(needed())notify?.();}
    finally {
      busy=false;
      // An actual running → interrupted transition while the old health
      // check was settling needs its own check. Repeated wake events alone
      // must never create a retry loop.
      if(resumed && needed())signal();
    }
  }
  function signal() {
    if(busy && ctx.state==='running')resumed=true;
    if(!needed()){clear();return;}
    if(timer===null&&!busy)timer=setTimeout(check,delay);
  }
  for(const [target,type] of events)target?.addEventListener?.(type,signal);
  signal();
  return ()=>{
    disposed=true;
    clear();
    for(const [target,type] of events)target?.removeEventListener?.(type,signal);
  };
}
