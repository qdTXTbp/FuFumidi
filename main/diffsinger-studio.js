'use strict';
const {randomUUID}=require('node:crypto');
const {createPaths,check}=require('./diffsinger-studio-paths');
const {runStudio}=require('./diffsinger-studio-run');
const {allowReport,reviewPage}=require('./diffsinger-studio-review');

// TaskCenter is visible to other windows. Publish only stage identifiers and
// counters, never a file path, a training source, a lyric or an exception.
// One unit per planned phase, plus the final commit. This is work completed,
// not a duration estimate. Finishing a single phase cannot show 100%.
function phaseProgress(center,request) {
  const {action,smoke,autoDuration,autoExport,vocoder}=request;
  const target=request.target || (request.mode==='vocoder'?'vocoder':'acoustic');
  const phases=action==='install'?['install','validate']:[action];
  if(action==='setup') {
    phases.splice(0,1,'setup-check');
    if(!request.reusable)phases.push('setup-download','setup-install');
    phases.push('setup-verify');
  }
  if(action==='estimate')phases.unshift('inspect');
  if(['prepare','train','export'].includes(action)) {
    phases.splice(0,1,'inspect','prepare','binarize-'+target);
    if(action==='train')phases.push('train-'+target);
    if(action==='export'||(action==='train'&&(smoke||autoExport))) {
      phases.push('export-'+target);
      if(target==='acoustic'&&(smoke||autoDuration)) {
        phases.push('binarize-duration');
        if(action==='train')phases.push('train-duration');
        phases.push('export-duration');
        if(vocoder)phases.push('validate');
      } else if(target==='acoustic' && request.companion && vocoder) phases.push('validate');
      else if(target==='vocoder')phases.push('validate-vocoder');
    }
  }
  let progress=0,previous='';
  return ({stage,done,total,message})=>{
    const unit=stage==='binary-cache'?'binarize-'+message:stage;
    const index=phases.indexOf(unit);
    const fraction=Number.isFinite(total) && total>0 ? Math.min(1,Math.max(0,done/total)) : 0;
    const prior=progress;
    if(index>=0)progress=Math.max(progress,(index+fraction)/(phases.length+1));
    const token=[...phases,action,'queued','binary-cache','verify-weights','export-generator'].includes(stage) ? stage :
      /^restore-(acoustic|duration|variance|vocoder)$/.test(stage)?stage:'working';
    const label=token+(total>1?' '+done+'/'+total:'');
    if(label!==previous)center?.progress(progress,label);
    else if(progress!==prior)center?.progress(progress);
    previous=label;
  };
}

function failure(e) {
  return {ok:false,code:e.code || 'STUDIO_ERROR',error:String(e.message || e).slice(0,800)};
}

function registerDiffsingerStudio(services) {
  const {ipcMain,app,taskCenter}=services;
  const paths=createPaths(services);
  let bootstrap;
  const setup=()=>bootstrap ||= require('./diffsinger-studio-setup').createSetup(services,paths);
  const sessions=new WeakMap();
  let active,closing=false;
  function cancel(task) {
    if(task && task.status==='running' && !task.committing) task.control.abort();
  }
  app?.on('before-quit',event=>{
    closing=true;
    if(!active)return;
    cancel(active);
    // main.js already defers the first quit for the DB. If it retries while
    // the trainer is flushing a checkpoint, wait for shutdown and cleanup.
    if(event && !event.defaultPrevented) {
      event.preventDefault();
      active.finished.then(()=>app.quit());
    }
  });
  function bind(fn) {
    return async(event,value)=>{
      try {
        const owner=event.sender;
        const frame=event.senderFrame;
        check(owner && !owner.isDestroyed?.() && !frame?.parent &&
          (!frame?.url || frame.url.startsWith('file:///')), 'STUDIO_OWNER');
        let session=sessions.get(owner);
        if(!session) {
          session={owner,grants:new Map(),tasks:new Map()};
          sessions.set(owner,session);
          const end=()=>{
            session.closed=true;
            for(const task of session.tasks.values()) cancel(task);
            session.grants.clear();
            sessions.delete(owner);
            owner.removeListener?.('destroyed',end);
            owner.removeListener?.('did-navigate',end);
          };
          owner.once?.('destroyed',end);
          owner.once?.('did-navigate',end);
        }
        return await fn(session,value);
      } catch(e) {return failure(e);}
    };
  }
  function lookup(session,id) {
    const task=session.tasks.get(id);
    check(task,'JOB_MISSING');
    return task;
  }
  function submit(session,request,work) {
    const {action}=request;
    check(!closing,'STUDIO_CLOSING');
    check(!active,'STUDIO_BUSY');
    check(!session.closed && !session.owner.isDestroyed?.(),'STUDIO_OWNER');
    const id=randomUUID(),control=new AbortController();
    const task={id,action,control,status:'running',stage:action};
    const center=taskCenter?.register({id,kind:'dsStudio',title:'DiffSinger · '+action,
      cancelable:true,onCancel:()=>cancel(task)});
    const track=phaseProgress(center,request);
    let finish;
    task.finished=new Promise(resolve=>{finish=resolve;});
    active=task;
    while(session.tasks.size>=24) session.tasks.delete(session.tasks.keys().next().value);
    session.tasks.set(id,task);
    function notify({stage,done=0,total=1,message=stage}) {
      task.stage=stage;
      if(task.status==='running')track({stage,done,total,message});
      const webContents=session.owner;
      if(session.closed || webContents.isDestroyed?.())return;
      try {
        webContents.send('ds-studio:progress',{id,action,status:task.status,
          stage,done,total,message,...(task.result ? {result:task.result} : {})});
      } catch { cancel(task); }
    }
    setImmediate(async()=>{
      notify({stage:action});
      let result,slot;
      try {
        control.signal.throwIfAborted();
        if(request.device==='cuda' && ['train','prepare','export'].includes(action)) {
          slot=taskCenter?.requestInference?.('dsStudio',center);
          if(slot) {
            control.signal.addEventListener('abort',slot.cancelWaiting,{once:true});
            if(slot.queued)notify({stage:'queued'});
            await slot.ready;
            control.signal.throwIfAborted();
          }
        }
        result=await work(task,notify);
      } catch(e) {result=failure(e);}
      finally {
        if(slot) {
          control.signal.removeEventListener('abort',slot.cancelWaiting);
          slot.release();
        }
      }
      if(control.signal.aborted || result.cancelled) {
        result={...result,ok:false,code:'CANCELLED',cancelled:true,error:'CANCELLED'};
      }
      task.result=result;
      task.status=result.ok?'done':result.cancelled?'canceled':'error';
      active=null;
      finish();
      if(result.ok)center?.done({action});
      else if(result.cancelled)taskCenter?.markCanceled(id);
      else center?.fail(/^[A-Z_]{2,60}$/.test(result.code)?result.code:'STUDIO_ERROR');
      notify({stage:result.stage || task.stage,done:result.ok?1:0,message:result.error || task.status});
    });
    return {ok:true,id};
  }
  ipcMain.handle('ds-studio:defaults',bind(session=>setup().defaults(session)));
  ipcMain.handle('ds-studio:setup-plan',bind((session,options)=>setup().plan(session,options)));
  ipcMain.handle('ds-studio:setup',bind((session,options)=>{
    check(!active,'STUDIO_BUSY');
    const {request,work}=setup().execute(session,options);
    return submit(session,request,work);
  }));
  ipcMain.handle('ds-studio:pick',bind(paths.pick));
  ipcMain.handle('ds-studio:start',bind(async(session,options)=>{
    check(!active,'STUDIO_BUSY');
    const config=await paths.prepare(session,options);
    return submit(session,config.request,async(task,progress)=>{
      const {workspace,bank,vocoder}=config.request;
      // The CUDA queue may have kept the task waiting for a long time.
      if(config.request.device==='cuda')await paths.prepare(session,{...config.request,python:config.python});
      const result=await runStudio(services,config,task.control.signal,progress);
      if(result.report && workspace && result.summary?.count>0) {
        try {task.report=await allowReport(workspace,result.report);}
        catch(e) {task.reportError=e.code || 'BAD_REPORT';}
      }
      if(result.ok && result.summary?.verified && result.output) {
        const {reviewStudioBank}=require('./diffsinger-studio-install');
        try {
          task.receipt=await reviewStudioBank(config,result);
          task.config={python:config.python,request:{workspace,bank,vocoder}};
          result.summary.installable=true;
        } catch(e) {
          result.summary.installable=false;
          result.summary.installIssue=e.code || 'INVALID_BANK';
        }
      }
      return result;
    });
  }));
  ipcMain.handle('ds-studio:result',bind((session,id)=>{
    const {status,action,stage,result}=lookup(session,id);
    return {ok:true,id,status,action,stage,result};
  }));
  ipcMain.handle('ds-studio:review',bind((session,options)=>{
    check(options && Object.keys(options).every(k=>['id','offset','filter'].includes(k)),'BAD_REVIEW');
    return reviewPage(lookup(session,options.id),options);
  }));
  ipcMain.handle('ds-studio:cancel',bind((session,id)=>{
    const task=lookup(session,id);
    check(!task.committing,'INSTALL_COMMITTING');
    cancel(task);
    return {ok:true};
  }));
  ipcMain.handle('ds-studio:install',bind(async(session,options)=>{
    check(options && Object.keys(options).every(k=>k==='id'||k==='name'),'BAD_REQUEST');
    const prior=lookup(session,options.id);
    check(prior.status==='done' && prior.receipt && prior.result?.summary?.installable,'NOT_INSTALLABLE');
    const {python,request}=prior.config;
    for(const [kind,value] of Object.entries({python,workspace:request.workspace,bank:request.bank,vocoder:request.vocoder})) {
      if(value)await paths.authorize(session,kind,value);
    }
    await paths.checkWorkspace(request);
    const {installStudioBank}=require('./diffsinger-studio-install');
    return submit(session,{action:'install'},(task,notify)=>installStudioBank(services,prior,options.name,task,notify));
  }));
}
module.exports={registerDiffsingerStudio};
