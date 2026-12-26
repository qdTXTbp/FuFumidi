<script setup>
import { computed, ref } from 'vue';
import { t } from '../../core/i18n.js';
import Icon from '../Icon.vue';
import RhythmDialog from './RhythmDialog.vue';
import { rhythm } from './useRhythm.js';
import { label } from '../../core/rhythm/labels.js';
import { MODES, DEVICES } from '../../core/rhythm/score.js';
import { get, dropReplay, leaderboard } from '../../core/rhythm/archive.js';
const r=rhythm();
const display=ref('records'),ask=ref(null),category=ref(''),device=ref(''),mode=ref(''),file=ref(null),q=ref(''),limit=ref(30),key=ref('');
const categories=['ranked','free','voyage','practice','assisted','external'];
const filtered=computed(()=>r.records.filter(x=>(!mode.value||mode.value===x.mode)&&(!device.value||device.value===x.device)
  &&(!q.value||x.title.toLowerCase().includes(q.value.toLowerCase()))));
const boards=computed(()=>Array.from(new Map(filtered.value.filter(x=>x.category==='ranked').map(x=>[x.board,x])).values()));
const current=computed(()=>boards.value.find(x=>x.board===key.value)||boards.value[0]);
const leaders=computed(()=>leaderboard(filtered.value,current.value?.board));
const shown=computed(()=>display.value==='ranks'?leaders.value:filtered.value.filter(x=>!category.value||x.category===category.value));
function ranking(row){
  key.value=row.board;category.value='';display.value='ranks';
}
function load(e){
  const f=e.target.files?.[0];e.target.value='';
  if(f){q.value=mode.value=device.value='';display.value='records';category.value='external';r.addReplay(f);}
}
const erase=r.safe(async()=>{
  const item=ask.value;ask.value=null;
  await dropReplay(item.id);r.records=r.records.filter(x=>x.id!==item.id);
});
const save=r.safe(async row=>r.exportReplay(await get('replays',row.id)));
</script>
<template>
  <section class="rh-flow">
    <div class="rh-row">
      <div class="rh-seg" v-slide-tabs>
        <button :aria-pressed="display==='records'" @click="display='records'">{{t('演奏记录')}}</button>
        <button :aria-pressed="display==='ranks'" @click="display='ranks'">{{t('本机排行榜')}}</button>
      </div>
      <input hidden type="file" ref="file" accept=".fureplay,.json" @change="load">
      <button class="rh-btn soft rh-push" @click="file.click()"><Icon name="import"/>{{t('导入回放')}}</button>
    </div>
    <p class="rh-hint">{{display==='records'?t('回放只分享演奏操作，需要匹配的原曲和谱面。朋友的成绩不计入个人最佳。'):t('仅比较操作、难度、速度和判定相同的本机竞技成绩。')}}</p>
    <div class="rh-row">
      <input type="search" v-model="q" :placeholder="t('搜索曲名')" :aria-label="t('搜索曲名')">
      <select v-model="category" v-if="display==='records'" :aria-label="t('记录类型')">
        <option value="">{{t('全部记录')}}</option><option v-for="v in categories" :key="v" :value="v">{{label(v)}}</option>
      </select>
      <select v-model="mode" :aria-label="t('玩法')">
        <option value="">{{t('全部玩法')}}</option><option v-for="v in MODES" :key="v" :value="v">{{label(v)}}</option>
      </select>
      <select v-model="device" :aria-label="t('输入设备')">
        <option value="">{{t('全部设备')}}</option><option v-for="v in DEVICES" :key="v" :value="v">{{label(v)}}</option>
      </select>
    </div>
    <div class="rh-row" v-if="display==='ranks'&&current">
      <select class="rh-board-select" :value="current.board" @change="key=$event.target.value" :aria-label="t('选择榜单')">
        <option v-for="b in boards" :key="b.board" :value="b.board">{{b.title}} · {{label(b.mode)}} · {{label(b.level)}} · {{label(b.rule)}} · {{b.board.split('/')[3]}}× · {{b.board.slice(0,6)}}</option>
      </select>
      <b class="rh-push">{{t('个人最佳')}} {{leaders[0]?.score.toLocaleString()}}</b>
    </div>
    <div class="rh-empty" v-if="!shown.length">{{display==='ranks'?t('完成一次竞技挑战，这里就会出现你的榜单。'):t('还没有匹配的记录。')}}
      <button class="rh-btn soft" @click="r.setTab('library');r.setEntry(display==='ranks'?'ranked':'free')">{{t('去选曲')}}</button>
    </div>
    <div class="rh-table" v-else>
      <div class="rh-record" v-for="(row,index) in shown.slice(0,limit)" :key="row.id">
        <span class="rh-mono" v-if="display==='ranks'">{{String(index+1).padStart(2,'0')}}</span>
        <div class="rh-trunc rh-name">
          <strong>{{row.official?t(row.title):row.title}}</strong>
          <small>{{label(row.category)}} · {{label(row.mode)}} · {{label(row.level)}} · {{label(row.device)}} · {{label(row.rule)}}</small>
          <small>{{new Date(row.at).toLocaleString()}} · v{{row.version}} · {{row.board.slice(0,8)}}</small>
        </div>
        <div class="rh-trunc" v-if="row.score!=null">
          <strong class="rh-mono">{{row.score.toLocaleString()}}</strong><small>{{row.accuracy}}% · {{row.best}} ×</small>
        </div>
        <span class="rh-hint" v-else>{{t('待匹配')}} · {{row.musicKey.slice(0,8)}}</span>
        <div class="rh-row">
          <button class="rh-btn text" v-if="display==='records'&&row.category==='ranked'" @click="ranking(row)">{{t('同榜')}}</button>
          <button class="rh-btn soft" @click="r.watchPlay(row)"><Icon name="play2" :size="15"/>{{t('回放')}}</button>
          <button class="rh-btn" @click="r.watchPlay(row,true)">{{t('幽灵挑战')}}</button>
          <button class="rh-btn icon text" :title="t('导出回放')" @click="save(row)"><Icon name="export"/></button>
          <button class="rh-btn icon text" :title="t('删除记录')" @click="ask=row"><Icon name="trash"/></button>
        </div>
      </div>
    </div>
    <button class="rh-btn" v-if="limit<shown.length" @click="limit+=50">{{t('显示更多')}}</button>
    <RhythmDialog v-if="ask&&r.active" :title="t('删除记录')" @close="ask=null">
      <b>{{ask.title}}</b><p>{{t('将同时移除这次成绩与回放，海图进度会保留。')}}</p>
      <div class="rh-row"><button class="rh-btn" @click="ask=null">{{t('取消')}}</button><button class="rh-btn primary rh-push" @click="erase">{{t('删除')}}</button></div>
    </RhythmDialog>
  </section>
</template>
