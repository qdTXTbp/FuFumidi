import { defineStore } from 'pinia';
import { ref, computed, reactive, watch, onScopeDispose } from 'vue';
import { bridge } from '../api';
import { studioDefaults, studioRequest, studioBlocker, mayInstallStudio } from '../core/dsStudioRequest.js';

// Session only. The process owns the job, including cancellation from Task Center.
// Moving between pages must never submit a second training request.
export const useStudioTraining = defineStore('diffsinger-studio', () => {
  const api=bridge?.dsStudio;
  const form=reactive(studioDefaults());
  const last=ref(null), progress=ref(null), jobId=ref(''), busy=ref(false), canceling=ref(false);
  const action=ref(''), issue=ref(''), picking=ref(''), hydrated=ref(false);
  const review=ref(null), reviewFilter=ref('all'), offset=ref(0);
  const fingerprint=ref('');
  const setupPlan=ref(null), environment=ref(''), hydrating=ref(false);
  let serial=0, unlisten, starting=null;
  const summary=computed(()=>last.value?.summary || {});
  const idle=computed(()=>!busy.value && !picking.value && !hydrating.value);
  const changed=computed(()=>!!fingerprint.value && fingerprint.value!==JSON.stringify(form));
  const installable=computed(()=>!changed.value && idle.value && mayInstallStudio(last.value,action.value));

  // A recording grant must not silently travel to a different recording or a different base.
  watch(()=>[form.companion,form.language,form.target,form.mode],()=>{form.companionConfirmed=false;},{flush:'sync'});
  watch(()=>[form.source,form.pretrained,form.material,form.origin,form.mode],()=>{form.authorized=false;},{flush:'sync'});
  watch(()=>[environment.value,form.python,form.repo],()=>{setupPlan.value=null;},{flush:'sync'});
  function receive(event) {
    if (event.id!==jobId.value || !busy.value) return;
    progress.value=event;
    if (event.status==='running') return;
    last.value=event.result || {ok:false,code:'JOB_MISSING'};
    busy.value=canceling.value=false;
    if (action.value==='setup' && last.value.ok && summary.value.ready) {
      form.python=summary.value.pythonPath;
      form.repo=summary.value.repo;
      form.device='cpu';
      fingerprint.value=JSON.stringify(form);
    }
    if (!last.value.ok && !last.value.cancelled) issue.value=last.value.code || last.value.error;
  }
  async function hydrate() {
    if (!api || hydrated.value) return;
    if (starting) return starting;
    hydrating.value=true;
    starting=(async()=>{
      try {
        if (!unlisten) unlisten=api.onProgress(receive);
        const initial=await api.defaults();
        if (!initial.ok) throw Error(initial.error);
        for (const key of ['python','vocoder','repo']) if(!form[key]) form[key]=initial[key] || '';
        if (initial.repo && initial.device) form.device=initial.device;
        environment.value=initial.environment || '';
        if (initial.setupIssue) issue.value=initial.setupIssue;
        hydrated.value=true;
      } catch (e) { issue.value=e.message; }
    })();
    try { await starting; } finally { starting=null; hydrating.value=false; }
  }
  onScopeDispose(()=>unlisten?.());
  async function pick(key) {
    if (!idle.value || !api) return;
    issue.value='';picking.value=key;
    try {
      const r=await api.pick(key==='trainingVocoder'?'vocoder':key);
      if(r.ok && key==='environment') environment.value=r.path;
      else if(r.ok) form[key]=r.path;
      else if(!r.canceled) issue.value=r.code || r.error;
    } catch (e) {issue.value=e.message;} finally {picking.value='';}
  }
  async function prepareEnvironment() {
    if (!idle.value || !api?.setupPlan) return;
    setupPlan.value=null; issue.value=''; picking.value='setup';
    const {python,repo}=form;
    try {
      const plan=await api.setupPlan({environment:environment.value,python,repo});
      if(!plan?.ok) issue.value=plan?.code || plan?.error || 'SETUP_BASE_MISSING';
      else setupPlan.value=plan;
    } catch (e) {issue.value=e.message;}
    finally {picking.value='';}
  }
  function why(cmd) {
    return studioBlocker(studioRequest(form,cmd));
  }
  async function start(cmd,name='') {
    if (!api || !idle.value) return;
    const install=cmd==='install', setup=cmd==='setup', plan=setupPlan.value;
    if (setup && (!plan?.id || plan.freeBytes<plan.peakBytes)) return;
    if (install && (!installable.value || !name.trim())) return;
    const request=studioRequest(form,cmd);
    if (!install && !setup && (issue.value=studioBlocker(request))) return;
    busy.value=true;issue.value='';canceling.value=false;progress.value=null;
    try {
      if (setup) setupPlan.value=null;
      const r=await (setup ? api.setup({id:plan.id,confirmed:true}) : install ? api.install({id:jobId.value,name:name.trim()}) : api.start(request));
      if (!r?.ok || !r.id) {
        issue.value=r?.code || r?.error || 'JOB_MISSING';
        busy.value=false;
        return;
      }
      action.value=cmd;jobId.value=r.id;last.value=null;review.value=null;serial++;
      fingerprint.value=JSON.stringify(form);
      // A very short job can finish before start() resolves. A late snapshot
      // cannot overwrite a subsequent event or a different job.
      const latest=await api.result(r.id);
      if (latest?.ok && latest.status!=='running' && jobId.value===r.id) receive(latest);
      else if (latest?.code==='JOB_MISSING' && jobId.value===r.id) receive({...latest,id:r.id,status:'error'});
    } catch(e) {issue.value=e.message;busy.value=false;}
  }
  async function cancel() {
    if (!jobId.value || !busy.value || canceling.value) return;
    canceling.value=true;
    try { const r=await api.cancel(jobId.value);if(!r.ok){issue.value=r.code || r.error;canceling.value=false;} }
    catch (e) {issue.value=e.message;canceling.value=false;}
  }
  async function inspectRows(filter='all',from=0) {
    if (busy.value || !jobId.value || !last.value?.report) return;
    const token=++serial;
    try {
      const r=await api.review(jobId.value,filter,from);
      if(token!==serial)return;
      if(!r.ok){issue.value=r.code || r.error;return;}
      review.value=r;reviewFilter.value=filter;offset.value=from;
    } catch (e) {if(token===serial)issue.value=e.message;}
  }
  return {form,jobId,action,busy,canceling,picking,idle,progress,last,issue,changed,installable,summary,review,reviewFilter,offset,
    hydrate,pick,why,start,cancel,inspectRows,prepareEnvironment,environment,setupPlan};
});
