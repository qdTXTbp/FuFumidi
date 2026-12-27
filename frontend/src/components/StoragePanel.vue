<script setup>
import { ref, computed, onMounted } from 'vue';
import Icon from './Icon.vue';
import { t } from '../core/i18n.js';
import { useAppStore } from '../stores/app';
import { useSettingsStore } from '../stores/settings';
import { protectWrite, updateBlocker } from '../core/updateGuard';
const app=useAppStore(),prefs=useSettingsStore(),storage=window.fuBridge?.storage;
const pending=ref(false),loading=ref(false),report=ref(null),selected=ref([]),result=ref(null),status=ref('');
const busy=computed(()=>pending.value||loading.value);
const rows=computed(()=>report.value?.areas||[]);
const bySize=ref(false);
const displayRows=computed(()=>bySize.value ? [...rows.value].sort((a,b)=>b.bytes-a.bytes) : rows.value);
const breakdown=computed(()=>{
  const groups=[
    {id:'protected', label:t('重要数据')},
    {id:'asset', label:t('资源文件')},
    {id:'cache', label:t('可重建')},
  ].map(g=>({...g,bytes:0}));
  for(const a of rows.value)groups[a.protected?0:a.kind==='asset'?1:2].bytes+=a.bytes;
  return groups;
});
const selectedBytes=computed(()=>rows.value.filter(x=>selected.value.includes(x.id)).reduce((n,v)=>n+v.bytes,0));
const label=id=>t(rows.value.find(x=>x.id===id)?.label||id);
function size(bytes) {
  if(!bytes)return '0 B';
  const index=Math.min(4,Math.floor(Math.log2(bytes)/10));
  return (bytes/1024**index).toFixed(index>2?2:index===2?1:0)+' '+['B','KB','MB','GB','TB'][index];
}
function message(code){
  switch(code){
    case 'BUSY':return t('请先保存当前工程，等待运行中的任务完成后重试。');
    case 'CANCEL':return t('已取消，未清理任何文件。');
    case 'LOCATION':return t('数据目录已更改或含链接，请先检查数据根目录。');
    case 'MANY':return t('清单过大，请分开选择分类。');
    case 'STALE':case 'CHANGED':return t('文件或位置已变化，请刷新后再选。');
    case 'TRASH':return t('无法移到回收站，已撤回文件移动。');
    case 'RESTORE':return t('部分文件未能自动移回，请保留下方恢复目录。');
    case 'INDEX':return t('文件已移到回收站，曲库索引更新失败，请检查曲库。');
    default:return t('清理失败，请确认文件未被占用。');
  }
}
async function refresh(){
  if(!storage||loading.value)return;
  loading.value=true;
  try{
    report.value=await storage.report();
    selected.value=selected.value.filter(id=>rows.value.some(a=>a.id===id&&a.files));
  }catch{status.value=t('无法读取存储报告');}
  finally{loading.value=false;}
}
function consequences(row){
  if(row.id==='midi')return t('删除应用曲库内的 MIDI 和对应的本地歌单、收藏引用。原始导入目录不受影响。');
  if(row.id==='autosave')return t('未另存的工程草稿和历史版本可能无法找回。');
  if(row.id==='gpuEnhancements')return t('卸载加速包后，相关引擎将回到可用设备或 CPU。');
  if(row.id==='logs')return t('删除已轮转的日志，保留正在写入的日志。');
  if(row.id==='cache')return t('清理磁盘缓存，下一次加载可能较慢。账号和曲库索引保留。');
  if(row.id==='temp')return t('移走临时输出。保留草稿和更新器文件。');
  return t('使用这些资源的工程可能需要重新下载或导入。');
}
async function run(ids){
  if(busy.value||!storage)return;
  const quick=!ids;
  pending.value=true;status.value='';result.value=null;
  try{
    if(updateBlocker()||app.gpuInstall?.active)throw Error('BUSY');
    status.value=t('正在检查文件…');
    const plan=await storage.review(quick?{quick:true}:{quick:false,ids:[...ids]});
    if(!plan.ok)throw Error(plan.code);
    if(!plan.files&&!plan.web){status.value=t('没有可清理的文件');return;}
    if(!quick){
      const info=plan.rows.filter(r=>r.files||r.id==='cache').map(row=>[
        label(row.id)+' · '+row.files+' '+t('个文件')+' · '+size(row.bytes),
        consequences(row),
        ...row.sample.slice(0,2).map(s=>'    '+s),
        row.skipped?t('跳过')+' '+row.skipped:'',
      ].filter(Boolean).join('\n'));
      if(plan.confirm)info.push(t('请先备份重要文件。下一步会显示系统确认框，移到回收站后需清空回收站才会释放空间。'));
      const ok=await app.confirmDialog({title:t('确认清理')+' · '+size(plan.totalBytes),msg:info.join('\n\n')});
      if(!ok){status.value=t('已取消，未清理任何文件。');return;}
    }
    if(updateBlocker()||app.gpuInstall?.active)throw Error('BUSY');
    status.value=t('正在清理…');
    await protectWrite(async()=>{
      const done=await storage.applySelection({token:plan.token,quick,confirmed:!quick});
      result.value=done;
      const removed=done.removed.map(x=>x.id);
      if(done.midiPaths?.length)await app.forgetRecycledSongs(done.midiPaths,done.songIds||[]);
      if(removed.includes('soundfonts')){
        const active=prefs.settings.active_soundfont;
        const dir=rows.value.find(a=>a.id==='soundfonts')?.path;
        const path=s=>String(s).replace(/\\/g,'/').toLowerCase();
        if(active&&dir&&path(active).startsWith(path(dir)+'/'))await prefs.save({active_soundfont:'internal'});
      }
      selected.value=selected.value.filter(id=>!removed.includes(id));
      status.value=done.code?message(done.code):done.skipped?t('清理期间跳过或未能删除的文件')+' · '+done.skipped:t('清理完成');
    });
    await refresh();
  }catch(e){status.value=message(e.message);}
  finally{pending.value=false;}
}
onMounted(refresh);
</script>
<template>
  <section class="card storage-panel" data-guide="storage-panel">
    <div class="st-head">
      <Icon name="storage" :size="19"/><b>{{t('存储治理')}}</b>
      <span class="st-total">{{ t('总计') }} {{ size(report?.totalBytes) }}</span>
      <span class="grow"></span>
      <button class="btn sm" :disabled="busy" @click="refresh">{{ t('刷新') }}</button>
      <button class="btn sm primary" data-quick-cache :disabled="busy||!report" @click="run(null)">{{t('一键清理缓存')}}</button>
    </div>
    <div v-if="report" class="st-summary">
      <div class="st-graph" aria-hidden="true"><i v-for="g of breakdown" :key="g.id" :class="g.id" :style="{flexGrow:g.bytes}"></i></div>
      <span v-for="g of breakdown" :key="g.id"><i :class="g.id"></i>{{g.label}} <b>{{size(g.bytes)}}</b></span>
      <button class="btn sm ghost" :aria-pressed="bySize" @click="bySize=!bySize">
        <Icon name="list" :size="14"/>{{bySize?t('默认排序'):t('容量从大到小')}}
      </button>
    </div>
    <p class="st-note">{{t('一键清理仅移除可重建的应用缓存、过期临时文件和旧日志，保留模型、声库、草稿和曲库。')}}</p>
    <div class="st-list">
      <div class="st-row st-th"><span>{{t('分类')}}</span><span>{{t('占用')}}</span><span>{{t('文件数')}}</span><span>{{t('说明')}}</span><span>{{t('操作')}}</span></div>
      <div class="st-row" v-for="a in displayRows" :key="a.id" :data-area="a.id" :class="{picked:selected.includes(a.id)}">
        <label :title="a.path"><input type="checkbox" v-model="selected" :value="a.id" :disabled="busy||!a.files">{{t(a.label)}}</label>
        <span class="st-num">{{size(a.bytes)}}<i :style="{width:(100*a.bytes/Math.max(1,report.totalBytes))+'%'}"></i></span>
        <span class="st-num">{{a.files}}<small v-if="a.skipped"> · {{t('跳过')}} {{a.skipped}}</small></span>
        <span class="st-kind" :class="'k-'+a.kind" :title="consequences(a)">{{a.protected?t('重要数据'):a.kind==='asset'?t('资源文件'):t('可重建')}}</span>
        <button class="btn sm st-clean" :aria-label="t('清理')+' · '+t(a.label)" :disabled="busy||!a.files" @click="run([a.id])">{{t('清理')}}</button>
      </div>
      <div v-if="!report" class="st-empty">{{loading?t('读取中…'):t('无法读取存储报告')}}</div>
    </div>
    <div class="st-actions">
      <span class="st-note">{{t('已选')}} {{selected.length}} · {{size(selectedBytes)}}</span>
      <span class="grow"></span>
      <button class="btn sm" @click="selected=[]" :disabled="!selected.length||busy">{{t('取消选择')}}</button>
      <button class="btn sm primary" :disabled="!selected.length||busy" @click="run(selected)">{{t('清理所选')}}</button>
    </div>
    <div role="status" v-if="status||result" class="st-result">
      <b>{{status}}</b>
      <template v-if="result&&!['CANCEL','STALE','BUSY'].includes(result.code)">
        <span>{{t('已释放：')}}{{size(result.freedBytes)}}</span>
        <span v-if="result.trashedBytes">{{t('已移到回收站')}} · {{size(result.trashedBytes)}}</span>
        <span v-if="result.recovery" class="st-recovery">{{result.recovery}}</span>
      </template>
    </div>
  </section>
</template>
<style scoped>
.storage-panel {display:grid;gap:var(--sp-3);padding:var(--sp-4);min-width:0;container-type:inline-size;}
.st-head,.st-actions,.st-result {display:flex;align-items:center;flex-wrap:wrap;gap:var(--sp-2);}
.st-note,.st-total {font-size:var(--fs-sm);color:var(--text2);margin:0;}
.grow {flex:1;}
.st-row {display:grid;grid-template-columns:minmax(120px,1.9fr) minmax(66px,1fr) minmax(50px,.75fr) minmax(70px,.9fr) 60px;gap:var(--sp-3);align-items:center;padding:6px 9px;border-top:1px solid var(--hairline);}
.st-row label {display:flex;gap:var(--sp-2);align-items:center;cursor:pointer;overflow-wrap:anywhere;}
.st-row input {accent-color:var(--accent);}
.st-row.picked {background:color-mix(in srgb,var(--accent) 7%,transparent);}
.st-th,.st-empty {color:var(--text2);font-size:var(--fs-sm);border:none;}
.st-clean {justify-self:start;}
.st-num {font-variant-numeric:tabular-nums;position:relative;}
.st-num i {display:block;height:2px;background:var(--accent);margin-top:var(--sp-1);border-radius:var(--r-sm);}
.st-kind {font-size:var(--fs-sm);color:var(--text2);}
.st-kind.k-protected {color:var(--brand-coral);font-weight:650;}
.st-kind.k-safe {color:var(--accent);}
.st-result {border:1px solid var(--hairline);border-radius:var(--r-md);padding:var(--sp-3);overflow-wrap:anywhere;}
.st-recovery {user-select:text;overflow-wrap:anywhere;}
@container (width<550px) {.st-row {grid-template-columns:minmax(0,1fr) 80px 54px;gap:var(--sp-1);}.st-row>:nth-child(3),.st-row>:nth-child(4){display:none;}}
.st-summary { display:flex; align-items:center; gap:var(--sp-3); flex-wrap:wrap; padding:var(--sp-3); border-radius:var(--r-md); background:var(--surface-soft); font-size:var(--fs-sm); }
.st-summary span { display:inline-flex; align-items:center; gap:var(--sp-1); color:var(--text2); }
.st-summary b { color:var(--text); font-weight:550; font-variant-numeric:tabular-nums; }
.st-summary button { margin-left:auto; }
.st-graph { flex:0 0 100%; display:flex; background:var(--hairline); height:10px; overflow:hidden; border-radius:var(--r-sm); }
.st-summary i { background:var(--accent); }
.st-summary .asset { background:var(--data-4); }
.st-summary .cache { background:var(--t-ok); }
.st-summary span i { height:8px; width:8px; border-radius:50%; }
</style>
