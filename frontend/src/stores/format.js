import {ref,computed} from 'vue';
import {defineStore} from 'pinia';
import {acquireRecording} from '../core/media-library/workflow.js';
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
  const busy=computed(()=>!!running.value || probing.value);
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
  function move(row,delta) {
    if(busy.value)return;
    const i=rows.value.indexOf(row);
    if(i>=0 && i+delta>=0 && i+delta<rows.value.length) {
      rows.value.splice(i,1);rows.value.splice(i+delta,0,row);
      group.value='';
    }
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
    if(busy.value)return;
    if(!bridge()) {notice.value='missingRuntime';return;}
    notice.value='';probing.value=true;
    try {
      const input=recording?await acquireRecording(bridge(),recording):
        await (files?bridge().drop(Array.from(files)):bridge().choose());
      if(!input.ok||input.canceled) {notice.value=input.error||'';return;}
      if(input.ignored?.length)notice.value=input.ignored[0].error;
      if(input.files.length+rows.value.length>4096) {
        notice.value='tooMany';
        await bridge().release(input.files.map(f=>f.id));
        return;
      }
      const start=rows.value.length;
      for(const file of input.files) {
        if(rows.value.some(x=>x.path===file.path)) {
          focus.value=rows.value.find(x=>x.path===file.path).id;
          void bridge().release([file.id]);continue;
        }
        rows.value.push({...file,status:'scanning',info:null,formats:[],params:initialParams(),checked:false,
          progress:0,outputs:[],warnings:[],failed:[],error:'',detail:''});
      }
      if(rows.value[start])focus.value=rows.value[start].id;
      resetGroup();
      for(let i=start;i<rows.value.length;i++) {
        const row=rows.value[i];
        await probe(row);
        if(i>start+12 && i%8===0)await new Promise(resolve=>setTimeout(resolve,0));
      }
    } catch(e) {
      notice.value=({AUDIO_CHANGED:'changed',AUDIO_RELOCATE:'missing'})[e.message]||'failed';
    } finally {probing.value=false;}
  }
  async function destination() {
    const choose=await bridge()?.folder();
    if(choose?.ok && choose.folder)folder.value=choose.folder;
    else if(choose?.error)notice.value=choose.error;
    return !!choose?.folder;
  }
  function targets(row) {
    return group.value?options.value[group.value]||[]:availableTargets(row);
  }
  function mode(key) {
    if (key===group.value) return;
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
    if (row.formats.includes(key)) {
      if(row.formats.length>1)row.formats=row.formats.filter(f=>f!==key);
    } else row.formats.push(key);
    change(row);
  }
  function clone(row) {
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
      const off=bridge().onProgress(message=>{
        if (message.id===id)item.progress=(i+message.progress)/formats.length;
      });
      try {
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
      } finally {off();}
    }
    item.executing='';
    item.status=stopped.value?'canceled':item.failed.length?'error':skipped===formats.length?'skipped':'done';
    if(item.status==='done'||item.status==='skipped') {
      item.progress=1;
      for (const other of items.slice(1))other.status='used';
    }
  }
  async function run(single=null,retry=false) {
    if (busy.value || !rows.value.length)return;
    if(!folder.value && !(await destination()))return;
    if (busy.value)return;
    stopped.value=false;notice.value='';
    const op=group.value;
    const batch=op?[active.value]:single?[single]:pending.value;
    if(!batch.length)return;
    running.value='preparing';
    const previous=batch.map(row=>row.status);
    for(const row of batch)row.status='queued';
    try {
      for(const row of batch) {
        if(stopped.value)break;
        await convert(row,op?checked.value:[row],op,retry);
      }
    } finally {
      batch.forEach((row,i)=>{if(row.status==='queued')row.status=previous[i];});
      running.value='';
    }
  }
  async function cancel() {
    stopped.value=true;
    if(running.value)await bridge().cancel(running.value);
  }
  return {rows,focus,folder,policy,group,running,probing,stopped,notice,history,current,checked,active,options,pending,busy,
    add,move,remove,refresh,destination,change,mode,toggleFormat,targets,clone,resetGroup,run,cancel};
});
