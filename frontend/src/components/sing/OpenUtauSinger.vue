<script setup>
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import { t } from '../../core/i18n.js';
import { bridge } from '../../api';
import { useAppStore } from '../../stores/app';
import { useSingerStore, LANGUAGES } from '../../stores/singer';
import { useDiffsingerStore } from '../../stores/diffsinger';
import Icon from '../Icon.vue';

defineProps({ busy:Boolean, playing:String });
const emit=defineEmits(['use','try','manage']);
const app=useAppStore(), store=useSingerStore(), ds=useDiffsingerStore();
const source=ref(null), selected=ref(-1), dependency=ref(-1), importing=ref(false);
const picked=computed(()=>source.value?.items[selected.value]);
const match=computed(()=>picked.value?.vocoders[dependency.value]);
const banks=computed(()=>store.banks.filter(x=>x.engine==='diffsinger'));
const voice=ref(''), language=ref('zh'), device=ref('auto'), info=ref(null), issue=ref(''), checking=ref(false);
const current=computed(()=>banks.value.find(v=>v.dir===voice.value));
const chosen=computed(()=>current.value && ({...current.value,name:info.value?.name||current.value.name}));
const languages=computed(()=>LANGUAGES.filter(x=>!info.value?.languages?.length || info.value.languages.includes(x.code)));
const ready=computed(()=>current.value && info.value?.hasAcoustic && info.value?.hasDur && info.value?.vocoder && ds.depsOk && !checking.value);
let epoch=0;
onBeforeUnmount(()=>epoch++);
async function check() {
  const ticket=++epoch;
  info.value=null;issue.value='';
  checking.value=!!current.value;
  if(!current.value)return;
  try {
    const r=await bridge.diffsingerInspectVoicebank({voicebank:current.value.dir,vocoder:ds.vocoderPick});
    if(ticket!==epoch)return;
    if(!r?.ok)throw Error(r?.error||t('声库检查失败，请刷新重试'));
    info.value=r;
    language.value=languages.value.find(x=>x.code==='zh')?.code||languages.value[0]?.code||'zh';
  } catch(e){if(ticket===epoch)issue.value=t(e.message);}
  finally{if(ticket===epoch)checking.value=false;}
}
watch([()=>current.value?.dir,()=>ds.vocoderPick,()=>ds.depsOk],check);
watch(picked,entry=>{
  const linked=entry?.vocoders.findIndex(row=>row.matched);
  dependency.value=linked>=0?linked:-1;
});
function close(){source.value=null;selected.value=-1;dependency.value=-1;}
async function browse() {
  if(!bridge?.diffsingerChooseOpenUtau){issue.value=t('桌面版不可用');return;}
  issue.value='';importing.value=true;
  try {
    const result=await bridge.diffsingerChooseOpenUtau();
    if(result?.canceled)return;
    if(!result?.ok)throw Error(result?.error||t('导入失败'));
    close();
    if(!result.items?.length)throw Error(t('未找到 Singers 下的 DiffSinger 声库'));
    source.value=result;
  } catch(error) {issue.value=t(error.message);}
  finally {importing.value=false;}
}
async function install() {
  if(!match.value||!picked.value?.acoustic||!picked.value.duration||importing.value)return;
  importing.value=true;issue.value='';
  try {
    const row=picked.value;
    if(!await app.confirmDialog({title:t('导入声库'),msg:row.name+'\n'+match.value.name+'\n'+(row.license || t('授权条款'))}))return;
    const result=await bridge.diffsingerImportOpenUtau({token:source.value.token,singer:selected.value,vocoder:dependency.value});
    if(!result?.ok)throw Error(result?.error||t('导入失败'));
    close();
    await ds.refreshImport(result);
    await store.loadBanks();
    voice.value=result.dir;
    if(!current.value)throw Error(t('声库检查失败，请刷新重试'));
  } catch(error) {issue.value=t(error.message);}
  finally {importing.value=false;}
}
</script>
<template>
  <article class="ou" data-guide="sing-openutau">
    <header><Icon name="folder" :size="18"/><b>{{t('自己的声库')}}</b><small>DiffSinger · {{banks.length}}</small></header>
    <div class="row">
      <button class="btn sm" :disabled="importing" data-guide="ou-pick" @click="browse">{{t('选择 OpenUtau 目录')}}</button>
      <button class="btn sm" @click="emit('manage')">{{t('声库管理')}}</button>
    </div>
    <template v-if="source">
      <select class="select-input" v-model.number="selected" :disabled="importing" :aria-label="t('选择歌手')" data-guide="ou-source">
        <option :value="-1" disabled>{{t('选择歌手')}}</option>
        <option v-for="(row,i) in source.items" :key="row.name" :value="i">{{row.name}}</option>
      </select>
      <template v-if="picked">
        <small v-if="!picked.acoustic||!picked.duration">{{t('配置或模型权重缺失，请修复后再使用。')}}</small>
        <small v-else-if="!picked.vocoders.length">{{t('缺少匹配声码器')}} · {{picked.required}}</small>
        <select v-else class="select-input" v-model.number="dependency" :disabled="importing" :aria-label="t('声码器')" data-guide="ou-dependency">
          <option :value="-1" disabled>{{t('声码器')}}</option>
          <option v-for="(row,i) in picked.vocoders" :key="i" :value="i">{{row.matched?'✓ ':''}}{{row.name}} · {{row.rate}} Hz</option>
        </select>
        <small v-if="picked.license">{{t('授权条款')}} · {{picked.license}}</small>
      </template>
      <div class="row">
        <button class="btn sm primary" :disabled="importing||!match||!picked?.duration||!picked?.acoustic" @click="install" data-guide="ou-install">{{importing?t('导入中…'):t('导入声库')}}</button>
        <button class="btn sm" :disabled="importing" @click="close">{{t('取消')}}</button>
      </div>
    </template>
    <template v-else-if="banks.length">
      <select class="select-input" v-model="voice" :title="current?.name" :aria-label="t('选择歌手')" data-guide="ou-bank">
        <option disabled value="">{{t('选择歌手')}}</option>
        <option v-for="v in banks" :value="v.dir" :key="v.dir">{{voice===v.dir&&info?.name?info.name:v.name}}</option>
      </select>
      <template v-if="current">
        <div class="row">
          <select class="select-input" v-model="language" :aria-label="t('音素器')" data-guide="ou-language">
            <option v-for="l in languages" :key="l.code" :value="l.code">{{l.code==='zh'?'DIFFS ZH · ':''}}{{l.label}}</option>
          </select>
          <select class="select-input" v-model="device" :aria-label="t('推理设备')">
            <option value="auto">{{t('自动')}}</option><option value="cpu">CPU</option><option value="dml">DirectML</option><option value="cuda">CUDA</option>
          </select>
        </div>
        <small v-if="checking">{{t('检测中')}}</small>
        <small v-else-if="info">{{t('声码器')}} · {{info.vocoder||t('缺失')}} · {{ready?t('可试听'):t('缺少依赖')}}</small>
        <div class="row">
          <button class="btn sm" :disabled="!ready||busy" @click="emit('try',current,language,device)">{{playing===voice?t('停止'):t('试唱')}}</button>
          <button class="btn sm" data-guide="ou-template" :disabled="!ready||busy||store.busy" @click="emit('use',chosen,language,device,true)">{{t('起手工程')}}</button>
          <button class="btn sm primary" :disabled="!ready||busy||store.busy" @click="emit('use',chosen,language,device,false)">{{t('选用')}}</button>
          <button class="btn sm ghost" :disabled="checking" @click="check">{{t('刷新')}}</button>
        </div>
      </template>
    </template>
    <small v-if="issue" class="issue" role="alert">{{issue}}</small>
  </article>
</template>
<style scoped>
.ou{display:flex;flex-direction:column;gap:var(--sp-3);padding:var(--sp-4);border:1px solid var(--hairline);border-radius:var(--r-lg);background:var(--surface);min-width:0}
header,.row{display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap}
header{color:var(--ink)}
header svg{color:var(--accent)}
small{color:var(--text2);overflow-wrap:anywhere;font-size:var(--fs-xs)}
.ou select{min-width:0;max-width:100%;width:100%;text-overflow:ellipsis}
.row select{width:auto;flex:1}
.issue{color:var(--danger)}
</style>
