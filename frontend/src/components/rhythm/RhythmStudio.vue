<script setup>
import { computed, ref } from 'vue';
import { t } from '../../core/i18n.js';
import { label } from '../../core/rhythm/labels.js';
import { rhythm } from './useRhythm.js';
import Icon from '../Icon.vue';
import RhythmEditor from './RhythmEditor.vue';
import RhythmVista from './RhythmVista.vue';
import RhythmDialog from './RhythmDialog.vue';
const r=rhythm();
const asking=ref(null);
const selected=computed(()=>r.music?.key===r.selectedDraft?.chart.musicKey?r.selectedDraft:null);
function close(){
  r.selectedDraft=null;
}
</script>
<template>
  <div class="rh-flow">
    <div class="rh-row">
      <button v-if="selected" class="rh-btn text" @click="close"><Icon name="back"/>{{t('草稿箱')}}</button>
      <h3 v-else>{{t('谱面工坊')}}</h3>
      <span class="rh-hint">{{t('原曲')}} · {{r.official?t(r.music?.title):r.music?.title}}</span>
      <button class="rh-btn text rh-push" @click="r.setTab('library')">{{t('换曲')}}</button>
      <button class="rh-btn" @click="r.setTab('community')"><Icon name="import"/>{{t('导入关卡')}}</button>
    </div>
    <RhythmEditor :key="selected.id" v-if="selected" :draft="selected"/>
    <template v-else>
      <div class="rh-new">
        <button v-for="[id,icon,name,desc] in [['blank','plus','空白谱面','保留原曲，在时间线上手写或敲击录入。'],['auto','spark','自动起稿','按当前玩法智能制谱，再细调每一个动作。'],['copy','copy','复制当前谱','从选曲页的谱面和演出开始，原版不变。']]"
          :key="id" class="rh-box" :disabled="!r.music||r.loading||r.preparing||id==='copy'&&!r.base" @click="r.draft(id)">
          <Icon :name="icon" :size="24"/><b>{{t(name)}}</b><span class="rh-hint">{{t(desc)}}</span>
        </button>
      </div>
      <div class="rh-row"><h3>{{t('草稿箱')}}</h3><span class="rh-hint">{{r.drafts.length}}</span></div>
      <div v-if="!r.drafts.length" class="rh-empty">{{t('选择原曲后在此起稿，修改会自动保存在本机。')}}</div>
      <div v-else class="rh-table">
        <article v-for="row in r.drafts" :key="row.id" class="rh-record">
          <div class="rh-cover"><RhythmVista :scene="row.chart.scene"/></div>
          <div class="rh-name rh-trunc"><strong>{{row.chart.title}} · v{{row.chart.version}}</strong>
            <small>{{label(row.chart.mode)}} · {{row.chart.targets.length}} {{t('个动作')}} · {{new Date(row.at).toLocaleString()}}</small>
          </div>
          <div class="rh-row">
            <button class="rh-btn soft" @click="r.editDraft(row)"><Icon name="pencil" :size="15"/>{{t('编辑')}}</button>
            <button class="rh-btn" :disabled="!row.chart.targets.length" @click="r.openItem(row)">{{t('去演奏')}}</button>
            <button class="rh-btn icon text" :title="t('删除草稿')" @click="asking=row"><Icon name="trash"/></button>
          </div>
        </article>
      </div>
      <RhythmDialog v-if="asking&&r.active" :title="t('删除草稿')" @close="asking=null">
        <p>{{asking.chart.title}} · {{t('将同时删除此草稿的版本历史，原曲会保留。')}}</p>
        <div class="rh-row"><button class="rh-btn" @click="asking=null">{{t('取消')}}</button>
          <button class="rh-btn primary rh-push" @click="r.deleteDraft(asking.id);asking=null">{{t('删除')}}</button>
        </div>
      </RhythmDialog>
    </template>
  </div>
</template>
