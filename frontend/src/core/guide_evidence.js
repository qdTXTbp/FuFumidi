// These hints are translated at display time. All IDs are local to this open guide.
export const GUIDE_HINTS = {
  source:'已听原声，请用相同选区试听 MIDI。',
  midi:'已听 MIDI，请用相同选区试听原声。',
  probe:'未能读取时长。检查文件能否播放，换一段录音重试。',
  missing:'换用已就绪的模型，或在核对大小和使用条件后点下载。',
  repair:'当前模型需要修复。进入资源中心查看缺失的文件，修复后再试。',
  process:'当前是音频处理模式。切换到通用识别或钢琴专用，再添加录音。',
  memory:'显存不足。查看原因，可只让本曲改用 CPU，或跳过本曲。',
  runtime:'GPU 增强包需要检查。可修复后重试，或只让本曲改用 CPU。',
  waiting:'队列等待处理。请先查看暂停原因，再选择继续、跳过或修复。',
  paused:'队列已暂停。检查任务后点「继续」。',
  pending:'已生成 MIDI，但尚未入库。点该行「重试入库」，不用重跑模型。',
  failed:'该任务未完成。查看该行的原因，排除问题后再重试。',
  queue:'请回到刚才的转录队列。也可以改用当前队列继续。',
  desk:'已经打开校对页。点右上角「返回页面」可找到原来的转录队列。',
  loading:'正在读取原声，请稍候。',
  noAudio:'这个工程缺少原声。请在素材关系中重新定位录音，或先单独听 MIDI。',
  review:'请先在该曲的转录结果中点「校对与编排」。',
  single:'这次只生成了一个版本。可以直接试听，或返回转录页检查输出设置与编排结果。',
  takes:'在 MIDI 曲库中打开刚入库的那首曲目，然后切换 A 或 B。',
  maker:'请切到桌面版，检查声库制作组件。也可从「歌手与训练」进入本机制库。',
  done:'这是已完成的任务。点下一步定位该行的「校对与编排」。',
  downloading:'模型正在下载，完成校验后再继续。',
};
const same=(a,b)=>a!=null&&b!=null&&String(a)===String(b);
export function resetGuideJob(job, id=null){
  Object.assign(job,{id,midi:null,project:null,dual:null});
}
export function guideProof(key,job){
  let audition;
  return {
    matches(id){
      if(key==='create.run'||key==='create.review')return job.id==null||same(job.id,id);
      if(key==='create.takes')return job.dual!==false&&(job.midi==null||same(job.midi,id));
      if(key==='create.listen')return job.project==null||same(job.project,id);
      return true;
    },
    bound(id){
      if(key==='create.run' && job.id==null)resetGuideJob(job,id);
    },
    verify(id,data,notify){
      if(key==='create.queue'){
        if(!Number.isFinite(data?.seconds)||data.seconds<=0){notify(GUIDE_HINTS.probe);return false;}
        resetGuideJob(job,id);
      }
      if(key==='create.engines')return data?.ready===true;
      if(key==='create.run'||key==='create.review'){
        if(key==='create.run'&&(!data?.midiId||data.pending))return false;
        if(key==='create.review'&&!data?.project)return false;
        job.id=id;
        job.midi=data.midiId??null;
        job.project=data.project??null;
        job.dual=data.dual??null;
      }
      if(key==='create.listen'){
        if(!['source','midi'].includes(data?.mode)||!Number.isFinite(data.from)||!Number.isFinite(data.to)||data.from>=data.to)return false;
        if(audition&&same(audition.id,id)&&audition.from===data.from&&audition.to===data.to&&audition.mode!==data.mode)return true;
        audition={id,mode:data.mode,from:data.from,to:data.to};
        notify(GUIDE_HINTS[data.mode]);
        return false;
      }
      if(key==='rhythm.keys')return id==='six-keys'&&data?.pressed===3;
      return true;
    }
  };
}

const rowFor=(find,job)=>job.id==null?null:find('.tr-batch-item[data-job-id]',row=>same(job.id,row.dataset.jobId));
// Resolve by local data attributes instead of matching translated button text or file names.
export function guidedControl(key,step,job,find,song){
  const fallback=()=>find(step.selector);
  if(key==='library.views'&&song!=null)return {target:find('.tp-play')||fallback()};
  const desk=find('[data-creation-desk]');
  if(key==='create.takes'){
    if(job.dual===false)return {hint:GUIDE_HINTS.single};
    if(job.midi!=null&&!same(job.midi,song))return {hint:GUIDE_HINTS.takes};
  }
  if(key==='create.listen'){
    if(!desk||job.project!=null&&!same(job.project,desk.dataset.guideProject))
      return {target:rowFor(find,job)?.querySelector('[data-review-result]')||find('[data-creation-open]'),hint:GUIDE_HINTS.review};
    const source=desk.dataset.guideAudio;
    return {target:fallback(),hint:source==='ready'?'':source==='loading'?GUIDE_HINTS.loading:GUIDE_HINTS.noAudio};
  }
  if(!['create.queue','create.engines','create.delivery','create.run','create.review'].includes(key))return {target:fallback()};
  if(desk)return {target:find('[data-creation-open]'),hint:GUIDE_HINTS.desk};
  const modes=find('[data-guide-mode]'),data=modes?.dataset||{};
  if(data.guideMode==='separate')return {target:modes,hint:GUIDE_HINTS.process};
  if(key==='create.queue'||key==='create.delivery')return {target:fallback()};
  const row=rowFor(find,job);
  if(key==='create.run'){
    // A batch may be blocked by a different row. Do not rebind its completion.
    const recovery=find('[data-guide="gpu-recovery"]');
    if(recovery){
      const {recoveryKind:kind,recoveryCanCpu}=recovery.dataset;
      const hint=recoveryCanCpu!=='true'?GUIDE_HINTS.repair:
        kind==='GPU_MEMORY'?GUIDE_HINTS.memory:kind==='GPU_RUNTIME'?GUIDE_HINTS.runtime:GUIDE_HINTS.waiting;
      return {target:recovery,hint};
    }
    if(data.guidePaused==='true')return {target:find('[data-guide-resume]'),hint:GUIDE_HINTS.paused};
  }
  if(key!=='create.engines'){
    if(job.id!=null&&!row&&modes)return {target:find('[data-guide-mode]'),hint:GUIDE_HINTS.queue,other:true};
    const selected=row||find('.tr-batch-item[data-guide-pending="true"]');
    if(selected?.dataset.guidePending==='true')
      return {target:selected.querySelector('[data-guide-retry]')||selected,hint:GUIDE_HINTS.pending};
    if(row&&['canceled','error'].includes(row.dataset.jobStatus))
      return {target:row.querySelector('[data-guide-retry]')||row,hint:GUIDE_HINTS.failed};
    if(row?.dataset.jobStatus==='running')return {target:row};
    if(key==='create.review')return {target:row?row.querySelector('[data-review-result]'):fallback()};
    if(row?.dataset.jobStatus==='done')return {target:row.querySelector('[data-review-result]')||row,hint:GUIDE_HINTS.done};
  }
  if(data.guideInstalling==='true'||data.guideMissing==='true'||data.guideRepair==='true'){
    const hint=data.guideInstalling==='true'?GUIDE_HINTS.downloading:
      data.guideRepair==='true'?GUIDE_HINTS.repair:GUIDE_HINTS.missing;
    return {target:find('.tm-install')||find('[data-guide="model-options"]')||modes,hint};
  }
  if(key==='create.engines')return {target:find('[data-guide="model-options"]')||modes};
  return {target:find(step.selector+':enabled')||find('.tr-batch-item[data-job-status="running"]')||
    find('[data-guide-retry]:enabled')||find('[data-review-result]:enabled')};
}
