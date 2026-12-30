import {ref,computed} from 'vue';
import {defineStore} from 'pinia';
import {acquireRecording} from '../core/media-library/workflow.js';
import {reorderJobs,splitInputs} from '../core/creation-queue.js';
import {availableTargets,defaultFormats,initialParams,paramsFor,groupOptions,validateQueue} from '../core/format-model.js';

// Jobs live beyond the view cache. Only a running job subscribes to IPC events.
// No path is restored as a grant after a reload.
export const useFormatStore=defineStore('format-jobs',()=>{
  const rows=ref([]), focus=ref(''), folder=ref(null), policy=ref('number'), group=ref('');
  const probing=ref(false), running=ref(''), stopped=ref(false), notice=ref(''), history=ref([]);
  const current=computed(()=>rows.value.find(x=>x.id===focus.value)||rows.value[0]);
  const checked=computed(()=>rows.value.filter(x=>x.checked));
  const options=computed(()=>groupOptions(checked.value));
  const active=computed(()=>group.value?checked.value[0]:current.value);
  const pending=computed(()=>rows.value.filter(x=>['ready','canceled'].includes(x.status)));
  const choosing=ref(false), scan=ref({done:0,total:0}), batch=ref({done:0,total:0});
  const busy=computed(()=>!!running.value || probing.value || choosing.value);
  const canAdd=computed(()=>!probing.value && !choosing.value && !(running.value && group.value));
  const movable=computed(()=>probing.value || choosing.value || (running.value && (group.value||stopped.value))
    ? [] : rows.value.filter(row=>!running.value || row.status==='queued').map(row=>row.id));
  const bridge=()=>window.fuBridge?.formats;
  let tick=0;
  function change(row) {
    if(!row || busy.value)return;
    row.status='ready';
    row.error='';row.detail='';row.failed=[];row.progress=0;
  }
  function resetGroup() {
    group.value='';
    rows.value.forEach(row=>{row.checked=false;});
  }
  function place(from,to,before) {
    if(!reorderJobs(rows.value,movable.value,from,to,before))return;
    if(!running.value)group.value='';
  }
  function move(row,delta) {
    const at=movable.value.indexOf(row?.id);
    if(at>=0)place(row.id,movable.value[at+delta],delta<0);
  }
  function skipQueued(row) {
    if(!running.value || group.value || stopped.value || row?.status!=='queued')return;
    row.status='canceled';batch.value.done++;
  }
  function remove(items) {
    if(busy.value)return;
    const keys=new Set(items.map(f=>f.id));
    rows.value=rows.value.filter(row=>!keys.has(row.id));
    group.value='';
    if(!rows.value.some(row=>row.id===focus.value))focus.value=rows.value[0]?.id||'';
    void bridge()?.release([...keys]);
  }
  async function probe(row, page=1) {
    if (!row) return;
    row.status='scanning';row.error='';row.detail='';
    try {
      const result=await bridge().inspect(row.id,page);
      if (!result?.ok) {
        row.status='error';row.error=result?.error||'unsupported';row.detail=result?.detail||'';
        return;
      }
      row.info=result.info;
      if(!row.formats.length)row.formats=defaultFormats(row.info);
      row.status='ready';
    } catch(e) {row.status='error';row.error='failed';row.detail=String(e.message||e);}
  }
  async function refresh(row) {
    if(busy.value)return;
    probing.value=true;
    try {await probe(row);} finally {probing.value=false;}
  }
  async function add(files=null,recording=null) {
    if(!canAdd.value){notice.value='locked';return;}
    if(files && !files.length){notice.value='unsupported';return;}
    const append=!!running.value;scan.value={done:0,total:0};
    if(!bridge()) {notice.value='missingRuntime';return;}
    notice.value='';probing.value=true;
    try {
      const input=recording?await acquireRecording(bridge(),recording):
        await (files?bridge().drop(Array.from(files)):bridge().choose());
      if(!input.ok||input.canceled) {notice.value=input.error||'';return;}
      const {added,duplicate,release,overflow}=splitInputs(rows.value,input.files || []);
      if(release.length)await bridge().release(release);
      if(overflow){notice.value='tooMany';return;}
      if(duplicate) {
        if(!append&&!group.value)focus.value=duplicate.id;
        if(!notice.value)notice.value='duplicateInput';
      }
      if(!added.length)return;
      const start=rows.value.length;
      for(const file of added)rows.value.push({...file,status:'scanning',info:null,formats:[],params:initialParams(),checked:false,
        progress:0,outputs:[],warnings:[],failed:[],error:'',detail:''});
      if(!append){focus.value=added[0].id;resetGroup();}
      scan.value={done:0,total:added.length};
      for(let i=start;i<start+added.length;i++) {
        const row=rows.value[i];
        await probe(row);
        scan.value.done++;
        if(row.error&&!notice.value)notice.value=row.error;
        if(i>start+12 && i%8===0)await new Promise(resolve=>setTimeout(resolve,0));
      }
    } catch(e) {
      notice.value=({AUDIO_CHANGED:'changed',AUDIO_RELOCATE:'missing'})[e.message]||'failed';
    } finally {probing.value=false;}
  }
  async function destination() {
    if(busy.value)return false;
    choosing.value=true;
    try {
      const choose=await bridge()?.folder();
      if(choose?.ok && choose.folder){folder.value=choose.folder;return true;}
      if(choose?.error)notice.value=choose.error;
    } catch {notice.value='failed';}
    finally {choosing.value=false;}
    return false;
  }
  function targets(row) {
    return group.value?options.value[group.value]||[]:availableTargets(row);
  }
  function mode(key) {
    if (busy.value || key===group.value) return;
    group.value=key;
    const row=active.value;
    if(!row)return;
    if(key) {
      focus.value=row.id;
      row.formats=options.value[key].slice(0,1);
      row.params.copy=false;
    } else if(!row.formats.every(f=>availableTargets(row).includes(f)))row.formats=defaultFormats(row.info);
    change(row);
  }
  function toggleFormat(row,key) {
    if(!row || busy.value)return;
    if (row.formats.includes(key)) {
      if(row.formats.length>1)row.formats=row.formats.filter(f=>f!==key);
    } else row.formats.push(key);
    change(row);
  }
  function clone(row) {
    if(!row || busy.value)return 0;
    let count=0;
    for(const other of rows.value) {
      if(other===row || !row.info || row.info.kind!==other.info?.kind)continue;
      const choices=row.formats.filter(f=>availableTargets(other).includes(f));
      if(!choices.length)continue;
      other.formats=choices;
      other.params=JSON.parse(JSON.stringify(row.params));
      change(other);count++;
    }
    return count;
  }
  function remember(row,data) {
    history.value.unshift({id:++tick,name:row.name,at:Date.now(),...data});
    if(history.value.length>100)history.value.length=100;
  }
  async function convert(item, items, op, retry) {
    const problem=validateQueue(item,op,items.length);
    if(problem){item.error=problem;item.status='error';return;}
    const formats=retry&&item.failed?.length?[...item.failed]:[...item.formats];
    if(!retry||!item.failed?.length)item.outputs=[];
    item.failed=[];item.warnings=[];item.error='';item.detail='';
    item.progress=0;
    item.status='running';
    let skipped=0;
    for (let i=0;i<formats.length;i++) {
      const format=formats[i],id='convert-'+Date.now()+'-'+(++tick);
      if(stopped.value){item.failed.push(...formats.slice(i));break;}
      running.value=id;
      item.executing=format;
      let off;
      try {
        off=bridge().onProgress(message=>{
          if (message.id===id && Number.isFinite(message.progress))
            item.progress=Math.min(1,Math.max(item.progress,(i+message.progress)/formats.length));
        });
        const reply=await bridge().run({id,ids:items.map(x=>x.id),folder:folder.value.id,format,
          policy:policy.value,params:paramsFor(item,format,op)});
        if(reply.canceled) stopped.value=true;
        if(reply.ok) {
          if(reply.skipped)skipped++;
          item.outputs.push(...(reply.files||[]));
          item.warnings.push(...(reply.warnings||[]));
        } else {
          item.error=reply.error||'failed';item.detail=reply.detail||'';item.failed.push(format);
        }
        remember(item,{format,outputs:reply.files||[],error:reply.error,skipped:reply.skipped});
      } catch(e) {
        item.failed.push(format);item.error='failed';item.detail=String(e.message||e);
      } finally {off?.();}
    }
    item.executing='';
    item.status=item.failed.length?(stopped.value?'canceled':'error'):skipped===formats.length&&!item.outputs.length?'skipped':'done';
    if(item.status==='done'||item.status==='skipped') {
      item.progress=1;
      for (const other of items.slice(1))other.status='used';
    }
  }
  async function run(single=null,retry=false) {
    if(busy.value || !rows.value.length)return;
    const op=group.value;
    const jobs=op?[active.value]:single?[single]:pending.value;
    if(!jobs.length || !jobs[0]?.info)return;
    if(!folder.value && !(await destination()))return;
    if(busy.value)return;
    stopped.value=false;notice.value='';
    running.value='preparing';
    const previous=new Map(jobs.map(row=>[row.id,row.status]));
    batch.value={done:0,total:jobs.length};
    for(const row of jobs)row.status='queued';
    try {
      // Re-read the waiting order after each conversion. New inspections go
      // into the next batch. The current multi-file operation is immutable.
      while(!stopped.value) {
        const row=rows.value.find(item=>item.status==='queued'&&previous.has(item.id));
        if(!row)break;
        const resume=retry || previous.get(row.id)==='canceled';
        await convert(row,op?checked.value:[row],op,resume);
        batch.value.done++;
      }
    } finally {
      for(const row of jobs)if(row.status==='queued')row.status=previous.get(row.id);
      running.value='';
    }
  }
  async function cancel() {
    if(!running.value || stopped.value)return;
    stopped.value=true;
    if(running.value!=='preparing'){
      try {await bridge().cancel(running.value);}catch{notice.value='failed';}
    }
  }
  return {rows,focus,folder,policy,group,running,probing,stopped,notice,history,current,checked,active,options,pending,busy,
    canAdd,choosing,scan,batch,movable,place,skipQueued,
    add,move,remove,refresh,destination,change,mode,toggleFormat,targets,clone,resetGroup,run,cancel};
});
