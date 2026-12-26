<script setup>
import { ref, computed, onBeforeUnmount } from 'vue';
import { t } from '../../core/i18n.js';

const emit=defineEmits(['use']);
const api=window.fuBridge?.rhythm;
const entries=ref([]),region=ref(''),working=ref(''),operation=ref(''),percent=ref(0);
const notice=ref(''),invalid=ref(''),busy=ref(false);
const regions=computed(()=>[...new Set(entries.value.map(row=>row.region))]);
const shown=computed(()=>entries.value.filter(row=>row.region===region.value));
const installed=computed(()=>entries.value.filter(row=>row.installed).length);
const size=n=>n<1024*1024?Math.ceil(n/1024)+' KB':(n/1048576).toFixed(1)+' MB';
let unsubscribe,alive=true;
async function refresh(){
  busy.value=true;
  try{
    const result=await api.scenes();
    if(!result?.ok)throw Error('list');
    entries.value=result.items;
    if(!regions.value.includes(region.value))region.value=regions.value[0]||'';
  }catch{notice.value=t('无法读取本地背景目录');}
  finally{busy.value=false;}
}
function toggle(event){
  if(event.target.open)void refresh();
}
async function act(op,row) {
  if(working.value && op!=='cancel')return;
  if(op==='cancel'){await api.scene('cancel',row.id).catch(()=>undefined);return;}
  working.value=row.id;operation.value=op;notice.value='';percent.value=0;
  try{
    if(op==='install')unsubscribe=api.onProgress?.(p=>{
      if(p.hash==='scene:'+row.id)percent.value=Math.min(100,Math.round(p.received*100/row.size));
    });
    const result=await api.scene(op,row.id);
    if(!alive)return;
    if(!result?.ok){
      if(result?.error==='badHash') {
        invalid.value=row.id;notice.value=t('校验不符，请重新下载。');
      }else if(result?.error==='canceled')notice.value=t('已取消');
      else if(result?.error==='unsafe')notice.value=t('无法读取本地背景目录');
      else if(result?.error==='missing')notice.value=t('背景缓存已清理，请重新下载。');
      else notice.value=t('操作失败，请检查网络或选择本地图片。');
    }else if(op==='open'){
      const blob=new Blob([result.data],{type:'image/jpeg'});
      const bitmap=await createImageBitmap(blob,{resizeWidth:64});
      bitmap.close();
      if(alive)emit('use',{id:row.id,name:t(row.title),blob});
      notice.value=t('已载入背景预览，请选择应用范围');
    }else if(op==='install'||op==='remove'){
      if(invalid.value===row.id)invalid.value='';
      notice.value=op==='install'?t('下载已校验，可离线预览。'):t('已删除下载缓存，已应用的个人背景保留。');
    }
  }catch{notice.value=t('操作失败，请检查网络或选择本地图片。');}
  finally{
    unsubscribe?.();unsubscribe=null;
    if(alive&&['open','install','remove'].includes(op))await refresh();
    working.value='';operation.value='';
  }
}
onBeforeUnmount(()=>{alive=false;unsubscribe?.();});
</script>

<template>
  <details v-if="api?.scenes" class="rh-scenery" @toggle="toggle">
    <summary>{{t('地区风景 · 按需下载')}} <small v-if="entries.length">{{installed}} / {{entries.length}}</small></summary>
    <p>{{t('实景摄影，来自 GoodFreePhotos。只有点击下载才会保存到本机。')}}</p>
    <select v-if="regions.length" v-model="region" :disabled="!!working" :aria-label="t('风景分组')">
      <option v-for="name in regions" :key="name" :value="name">{{t(name)}}</option>
    </select>
    <div v-for="item in shown" class="scenery-pick" :key="item.id" :data-scene="item.id">
      <div class="scenery-meta">
        <strong>{{t(item.title)}}</strong>
        <small>{{item.width}} × {{item.height}} · {{size(item.size)}}</small>
      </div>
      <button type="button" class="scenery-source" :disabled="!!working" :title="t('查看照片来源')" @click="act('source',item)">{{item.by}} ↗</button>
      <div class="scenery-actions">
        <button v-if="operation==='install'&&working===item.id" type="button" class="rh-btn" @click="act('cancel',item)">{{t('取消')}} · {{percent}}%</button>
        <button v-else-if="item.installed&&invalid!==item.id" type="button" class="rh-btn primary" :disabled="!!working||busy" data-scene-op="open" @click="act('open',item)">{{t('载入预览')}}</button>
        <button v-else type="button" class="rh-btn" :disabled="!!working||busy" data-scene-op="install" @click="act('install',item)">{{item.exists?t('重新下载'):t('下载')}}</button>
        <button v-if="item.exists" type="button" class="rh-btn text" :disabled="!!working||busy" data-scene-op="remove" @click="act('remove',item)">{{t('删缓存')}}</button>
      </div>
    </div>
    <button v-if="shown.length" type="button" class="scenery-source" :disabled="!!working" @click="act('license',shown[0])">{{t('公共领域许可')}} ↗</button>
    <div role="status" class="scenery-note" v-if="notice">{{notice}}</div>
  </details>
</template>
<style scoped>
.rh-scenery { width:100%; box-sizing:border-box; padding:var(--sp-2); border:1px solid var(--hairline); border-radius:var(--r-md); min-width:0; font-size:var(--fs-sm); }
summary { cursor:pointer; color:var(--text); font-weight:650; }
summary small {float:right;}
p,small,.scenery-source,.scenery-note {font-size:var(--fs-xs); line-height:1.5; color:var(--text2); white-space:normal; margin:var(--sp-1) 0; }
select { width:100%; max-width:100%; }
.scenery-pick { padding:var(--sp-2) 0; border-bottom:1px solid var(--hairline); }
.scenery-meta,.scenery-actions { display:flex; align-items:center; flex-wrap:wrap; gap:var(--sp-1); }
.scenery-meta { justify-content:space-between; }
.scenery-meta small {margin:0;}
.scenery-actions {margin-top:var(--sp-1);}
.scenery-source {color:var(--accent-sapphire);background:transparent;border:none;text-decoration:underline;text-underline-offset:3px;padding:0;}
.scenery-note {color:var(--text);overflow-wrap:anywhere;}
</style>
