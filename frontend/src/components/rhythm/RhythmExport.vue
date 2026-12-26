<script setup>
import { computed, ref, shallowRef, watch } from 'vue';
import { t } from '../../core/i18n.js';
import { rhythm } from './useRhythm.js';
import Icon from '../Icon.vue';
import RhythmDialog from './RhythmDialog.vue';
import { makePack, saveFile } from '../../core/rhythm/package.js';
import { get } from '../../core/rhythm/archive.js';
import { errorText, label, SIZE } from '../../core/rhythm/labels.js';
import { digest } from '../../core/rhythm/score.js';
const p=defineProps({chart:Object,music:Object,assets:Array,id:String});
defineEmits(['close']);
const r=rhythm();
const kind=ref('light'),rights=ref(false),credit=ref(''),busy=ref(false),message=ref(''),saved=ref(false);
const pack=shallowRef(null),written=ref([]);
const parts=computed(()=>{
  if(kind.value!=='deluxe')return [];
  const result=new Map();
  for(const info of p.assets){
    let pos=0;
    for(const part of info.parts){
      result.set(part.hash,{...part,asset:info.hash,pos});
      pos+=part.size;
    }
  }
  return [...result.values()];
});
watch([kind,rights,credit],()=>{pack.value=null;saved.value=false;message.value='';});
async function build(){
  busy.value=true;message.value='';
  try{
    pack.value=await makePack({...p,bytes:r.bytes,kind:kind.value,rights:rights.value,credit:credit.value});
  }catch(e){message.value=errorText(e);}finally{busy.value=false;}
}
async function write(part){
  busy.value=true;message.value='';
  try{
    if(!part){
      await saveFile(p.chart.title+'-v'+p.chart.version+'.fulevel',pack.value.body);
      saved.value=true;return;
    }
    const data=await get('assets',part.asset);
    if(!data)throw Error('missingPart');
    const bytes=data.subarray(part.pos,part.pos+part.size);
    if(await digest(bytes)!==part.hash)throw Error('badHash');
    await saveFile(part.hash+'.fupart',bytes);
    written.value.push(part.hash);
  }catch(e){message.value=errorText(e);}finally{busy.value=false;}
}
function submit(){
  const u=new URL('https://github.com/qdTXTbp/FuFumidi/issues/new');
  u.searchParams.set('title','[Rhythm] '+p.chart.title+' v'+p.chart.version);
  u.searchParams.set('body',[p.chart.author,label(p.chart.mode),label(kind.value),p.chart.description,
    credit.value,pack.value.row.hash,t('请在提交前手动附上关卡和分卷，并确认公开范围。')].join('\n\n'));
  if(window.fuBridge?.openExternal)window.fuBridge.openExternal(u.href);
  else window.open(u.href,'_blank','noopener,noreferrer');
}
</script>
<template>
  <RhythmDialog :title="t('导出与投稿')" @close="!busy&&$emit('close')" wide>
    <div class="rh-seg" v-slide-tabs>
      <button v-for="v in ['light','standard','deluxe']" :key="v" :aria-pressed="kind===v" :disabled="busy||v==='deluxe'&&!assets.length" @click="kind=v">{{label(v)}}</button>
    </div>
    <b>{{chart.title}} · v{{chart.version}} · {{label(chart.mode)}}</b>
    <p>{{kind==='light'?t('只包含谱面、事件和原曲指纹。玩家需自备同一份 MIDI。'):kind==='standard'?t('包含谱面、事件和 MIDI。使用内置舞台。'):t('包含 MIDI，演出素材另存分卷。需一并提供给玩家。')}}</p>
    <div class="rh-strip"><span>{{chart.targets.length}} {{t('个动作')}}</span><span>{{chart.events.length}} {{t('个事件')}}</span><span>{{chart.variants.length}} {{t('专属谱')}}</span></div>
    <p v-if="kind==='deluxe'">{{assets.map(x=>x.name).join(' · ')}}</p>
    <label>{{t('来源与署名')}}<input type="text" v-model="credit" :disabled="busy" maxlength="200" :placeholder="t('曲作者、谱师、素材许可或出处')"></label>
    <label class="rh-check"><input type="checkbox" v-model="rights" :disabled="busy">{{t('我有权分发本次选择的内容')}}</label>
    <button v-if="!pack" class="rh-btn primary" :disabled="busy||!rights||kind!=='light'&&!credit.trim()" @click="build">{{t('检查并预览')}}</button>
    <template v-if="pack">
      <div class="rh-row">
        <span class="rh-mono">.fulevel · {{SIZE(pack.body.length)}} · {{pack.row.hash.slice(0,16)}}</span>
        <button class="rh-btn primary rh-push" :disabled="busy" @click="write()"><Icon :name="saved?'check':'download'"/>{{t('保存关卡')}}</button>
      </div>
      <div class="rh-row" v-for="(part,i) in parts" :key="part.hash">
        <span class="rh-mono">{{i+1}} · {{part.hash.slice(0,12)}}.fupart · {{SIZE(part.size)}}</span>
        <button class="rh-btn rh-push" :disabled="busy" @click="write(part)"><Icon :name="written.includes(part.hash)?'check':'download'"/>{{t('保存分卷')}}</button>
      </div>
      <p>{{t('投稿页将预填标题、作者、说明和来源，需手动添加文件并提交。请勿填写私人信息。')}}</p>
      <button class="rh-btn soft" :disabled="!saved||parts.some(x=>!written.includes(x.hash))" @click="submit">{{t('打开 GitHub 投稿页')}}</button>
    </template>
    <div v-if="message" class="rh-feedback">{{message}}</div>
  </RhythmDialog>
</template>
