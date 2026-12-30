<script setup>
import {computed,ref,watch} from 'vue';
import {jobPositions} from '../../core/creation-queue.js';
import {t} from '../../core/i18n.js';
import QueueOrder from './QueueOrder.vue';

const props=defineProps({
  queue:{type:Object,required:true}, name:{type:Function,required:true},
  pages:Boolean, busy:Boolean, blocked:Boolean, progress:{type:Number,default:0},
});
const emit=defineEmits(['select','skip','cancel','retry','invalid']);
const labels=computed(()=>({
  pending:t('等待中'),running:t('处理中'),done:t('已完成'),error:t('失败'),
  canceled:t('已取消'),skipped:t('已跳过'),cached:t('已复用'),
}));
// Keep a long PDF bounded. Promote works across display pages, while drag
// and keyboard arrows only address the visible, still-waiting jobs.
const page=ref(1),size=24;
const count=computed(()=>props.queue.rows.length);
const last=computed(()=>Math.ceil(count.value/size));
const visible=computed(()=>props.queue.rows.slice((page.value-1)*size,page.value*size));
const positions=computed(()=>jobPositions(visible.value.filter(row=>row.status==='pending').map(row=>row.id)));
const firstWaiting=computed(()=>props.queue.firstWaiting);
const completed=computed(()=>props.queue.finished+Math.min(1,Math.max(0,props.progress/100)));
watch(()=>props.queue.rows,()=>{page.value=1;});
function jump(n){page.value=Math.min(last.value,Math.max(1,Math.trunc(Number(n))||1));}
function promote(row){
  const index=props.queue.promote(row);
  if(index>=0)jump(1+Math.floor(index/size));
}
</script>

<template>
  <section class="score-tasks" data-score-queue :aria-label="t('队列')">
    <div class="sq-head">
      <span role="status">{{t('队列进度')}} · {{queue.finished}} / {{count}}</span>
      <progress :max="count" :value="completed" :aria-label="t('队列进度')"/>
      <template v-if="last>1">
        <button type="button" class="btn sm" :disabled="page<=1" :aria-label="t('上一页')" @click="jump(page-1)">‹</button>
        <input type="number" :aria-label="t('页码')" min="1" :max="last" :value="page" @change="jump($event.target.value); $event.target.value=page">
        <span>/ {{last}}</span>
        <button type="button" class="btn sm" :disabled="page>=last" :aria-label="t('下一页')" @click="jump(page+1)">›</button>
      </template>
    </div>
    <small v-if="pages&&count>1">{{t('调整识别优先级不会改变合并页序')}}</small>
    <ol :start="(page-1)*size+1" :aria-label="t('队列')">
      <li v-for="row in visible" :key="row.id" :data-job-id="row.id" :data-score-status="row.status">
        <QueueOrder v-if="count>1" :row-id="row.id" :name="name(row)" :positions="positions"
          :reason="row.status==='running'?t('处理中，设置已锁定'):''"
          @move="queue.move" @invalid="emit('invalid',$event)"/>
        <button v-if="pages||row.status==='done'&&!busy" type="button" class="sq-name" data-grab
          :title="row.path||name(row)" @click="emit('select',row)">{{name(row)}}</button>
        <span v-else class="sq-name" :title="row.path||name(row)">{{name(row)}}</span>
        <span class="sq-state">{{labels[row.status]}}</span>
        <template v-if="row.status==='pending'">
          <button type="button" class="btn sm" :aria-label="t('优先处理')+' · '+name(row)"
            :disabled="firstWaiting===row" @click="promote(row)">{{t('优先处理')}}</button>
          <button type="button" class="btn sm ghost" :aria-label="t('取消排队')+' · '+name(row)" @click="emit('skip',row)">{{t('取消排队')}}</button>
        </template>
        <button v-else-if="row.status==='running'" type="button" class="btn sm ghost"
          :disabled="queue.stopping||row.cancelRequested" :aria-label="t('取消')+' · '+name(row)" @click="emit('cancel',row)">{{t('取消')}}</button>
        <button v-else-if="['error','canceled','skipped'].includes(row.status)" type="button" class="btn sm"
          :disabled="busy||blocked" :aria-label="t('重试')+' · '+name(row)" @click="emit('retry',row)">{{t('重试')}}</button>
        <small v-if="row.error" :role="row.status==='error'?'alert':'status'">{{row.error}}</small>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.score-tasks{display:grid;gap:var(--sp-2);min-width:0;font-size:var(--fs-sm);color:var(--ink)}
.sq-head,li{display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap;min-width:0}
progress{flex:1 1 72px;min-width:48px;height:6px;accent-color:var(--accent)}
input{width:66px;border:1px solid var(--border);border-radius:var(--r-sm);color:inherit;background:var(--surface);padding:4px}
ol{list-style:none;margin:0;padding:0 3px;max-height:192px;overflow:auto;overscroll-behavior:contain}
li{padding:var(--sp-1) 0;border-bottom:1px solid var(--border)}
li[data-sorting],li[data-score-status="running"]{background:var(--surface-soft)}
.sq-name{flex:1 1 115px;min-width:0;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;text-align:start;font:inherit}
button.sq-name{cursor:pointer;color:var(--accent);border:0;background:transparent;padding:4px 0}
button:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.sq-state,small{color:var(--steel);font-size:var(--fs-xs)}
li small{flex-basis:100%;overflow-wrap:anywhere}
li[data-score-status="error"] :is(.sq-state,small){color:var(--t-warn)}
</style>
