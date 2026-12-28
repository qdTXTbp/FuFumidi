<script setup>
import { computed, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { getLang, t } from '../../core/i18n.js';
import { uid, LEVELS } from '../../core/rhythm/score.js';
import { draftForm, submission, saveStatus, saveDraft, validHost, isLevel, licenses, sizes } from '../../core/rhythm/submission.js';
import { label, errorText, SIZE } from '../../core/rhythm/labels.js';
import { get } from '../../core/rhythm/archive.js';
import { rhythm } from './useRhythm.js';
import RhythmDialog from './RhythmDialog.vue';
const {source}=defineProps({source:{type:Object,required:true}});
const emit=defineEmits(['close']);
const r=rhythm(),api=window.fuBridge?.rhythm;
const song=r.music,bytes=r.bytes,theme=source.theme,chart=source.chart;
const key=source.sourceKey||((theme?.id||source.id||song?.key||'local')+'-'+source.kind);
const form=reactive({level:LEVELS.includes(r.o.level)?r.o.level:'custom',kind:source.kind,id:theme?.id||source.id||uid(),version:theme?.version||chart?.version||1,rights:false,
  author:theme?.author||chart?.author||'',title:theme?.name||chart?.title||song?.title||'',
  description:chart?.description||'',credit:source.credit||theme?.parent||'',repo:'',platform:'github',license:theme?.license||'',allowMirror:false});
const choices=theme?['theme']:chart?['light','standard','deluxe']:['midi','sfx','background'];
const kinds=computed(()=>({theme:t('谱面外观'),midi:t('原创 MIDI'),background:t('舞台背景'),sfx:t('按键音效')}));
const pack=shallowRef(null),saved=shallowRef(null),media=shallowRef(null),message=ref(''),busy=ref(false),manual=ref(false);
const mediaKind=computed(()=>['sfx','background'].includes(form.kind));
const tag=computed(()=>'fu-'+form.id+'-v'+form.version);
const help=computed(()=>({
  noCli:t('未安装 GitHub CLI，请使用手动投稿。'),signIn:t('请先在终端执行 gh auth login，再回来提交。'),
  ownerOnly:t('请选择你拥有的公开仓库。'),versionConflict:t('这个版本已经存在，请提高作品版本号。'),
  invalidHost:t('请填写作者仓库名，例如 user/my-music。'),rights:t('请先确认素材授权。'),badCatalog:t('投稿资料不完整，请核对版本、署名及文件。'),
  hostingFailed:t('托管失败，请检查网络、仓库和登录状态。')
}));
const receipt=computed(()=>!pack.value?'':'FuFumidi Community · v2\n\n~~~json\n'+JSON.stringify(pack.value.entry).replaceAll('~','\\u007e').replaceAll('@','\\u0040')+'\n~~~');
function windowBridge(){void window.fuBridge.openExternal('https://github.com/qdTXTbp/FuFumidi/issues/new');}
function clear(){pack.value=null;message.value='';manual.value=false;}
watch(form,clear,{deep:true,flush:'sync'});
watch(()=>form.kind,()=>{media.value=null;form.rights=false;});
function restore(){
  const v=saved.value;
  if(!v||!choices.includes(v.kind))return;
  Object.assign(form,theme?{repo:v.repo,platform:v.platform,credit:v.credit,description:v.description}:draftForm(v),{rights:false});
  saved.value=null;
}
function pick(e){
  clear();media.value=null;form.rights=false;
  const file=e.target.files?.[0];e.target.value='';
  if(!file)return;
  if(file.size>sizes[form.kind]){message.value=errorText(Error('tooBig'));return;}
  media.value=file;
}
async function run(action){
  if(busy.value)return;
  busy.value=true;message.value='';
  try{
    await saveDraft(form,key);
    if(action==='save'){
      await saveStatus(form,{state:'draft',sourceKey:key});
      message.value=t('已保存草稿');return;
    }
    if(action==='preview'){
      pack.value=await submission(form,{bytes,music:song,chart,assets:source.assets||[],theme,media:media.value});
      return;
    }
    if(!pack.value)return;
    const {entry,files}=pack.value,payload={entry,files:files.map(f=>f.data)};
    if(action==='publish')await saveStatus(form,{state:'uploading',hash:entry.hash,sourceKey:key});
    const result=action==='bundle'?await api.bundle(payload):await api.publish({...payload,language:getLang(),confirmed:true});
    if(!result.ok)await saveStatus(form,{state:result.published?'hosted':'draft',hash:entry.hash,sourceKey:key});
    if(result.canceled||result.error==='canceled')return;
    if(!result.ok){
      if(result.published)manual.value=true;
      message.value=(result.published?t('资源已公开，请手动提交清单。')+' ':'')+(help.value[result.error]||errorText(Error(result.error)));
      return;
    }
    manual.value=action==='bundle';
    message.value=manual.value?t('投稿包已导出，请按下方步骤发布。'):t('已提交审核')+' #'+result.issue;
    await saveStatus(form,{hash:entry.hash,sourceKey:key,repo:form.repo,platform:form.platform,state:result.state||'manual',issue:result.issue||null});
  }catch(e){message.value=help.value[e.message]||errorText(e);}
  finally{busy.value=false;}
}
onMounted(async()=>{
  saved.value=await get('profile','submissionDraft:'+key);
  if(source.sourceKey&&saved.value)restore();
});
</script>
<template>
  <RhythmDialog :title="t('上传到社区')" wide :locked="busy" @close="emit('close')">
    <div class="rh-row">
      <span class="rh-pill">{{t('作者托管')}}</span><span>{{t('文件存入你的公开仓库，社区只收录清单。')}}</span>
      <button class="rh-btn text rh-push" v-if="saved" :disabled="busy" @click="restore" data-mcp-sensitive>{{t('恢复草稿')}}</button>
    </div>
    <fieldset :disabled="busy" class="sub-fields" data-mcp-sensitive>
      <div class="rh-seg sub-all">
        <button v-for="k in choices" :key="k" :disabled="k==='deluxe'&&!source.assets?.length" :aria-pressed="k===form.kind" @click="form.kind=k">{{kinds[k]||label(k)}}</button>
      </div>
      <label>{{t('作品名称')}}<input type="text" maxlength="120" :disabled="!!theme" v-model.trim="form.title"></label>
      <label>{{t('作者')}}<input type="text" maxlength="64" :disabled="!!theme" v-model.trim="form.author"></label>
      <label>{{t('作品版本')}}<input type="number" min="1" max="1000000" :disabled="!!theme" v-model.number="form.version"></label>
      <label v-if="chart">{{t('难度')}}<select v-model="form.level">
        <option value="custom">{{t('自定义')}}</option><option v-for="v in LEVELS" :key="v" :value="v">Lv.{{v}}</option>
      </select></label>
      <label>{{t('许可协议')}}<select v-model="form.license" :disabled="!!theme"><option value="" disabled>{{t('请选择')}}</option><option v-for="item in licenses" :key="item" :value="item">{{item==='permission'?t('已获单独授权'):item}}</option></select></label>
      <label class="sub-all">{{t('来源与署名')}}<input type="text" v-model="form.credit" maxlength="200" :placeholder="t('曲作者、谱师、素材许可或出处')"></label>
      <label class="sub-all">{{t('作品简介')}}<input type="text" v-model="form.description" maxlength="240"></label>
      <label>{{t('托管平台')}}<select v-model="form.platform"><option value="github">GitHub</option><option value="cnb">CNB</option></select></label>
      <label>{{t('作者仓库')}}<input type="text" v-model.trim="form.repo" placeholder="user/my-music" maxlength="160" :aria-invalid="!!form.repo&&!validHost(form.repo)"></label>
      <label class="sub-all" v-if="mediaKind">{{media?.name||t('选择文件')}} · ≤ {{SIZE(sizes[form.kind])}}
        <input :key="form.kind" type="file" :accept="form.kind==='sfx'?'.wav,.mp3':'.png,.jpg,.jpeg,.webp,.mp4,.webm'" @change="pick">
      </label>
      <p class="sub-all" v-if="form.kind==='light'">{{t('只包含谱面、事件和原曲指纹。玩家需自备同一份 MIDI。')}}</p>
      <p class="sub-all" v-else-if="isLevel(form.kind)||form.kind==='midi'">{{t('会公开原始 MIDI 及其内嵌信息，请先检查作者、歌词和备注。')}}</p>
      <label class="sub-all sub-check"><input type="checkbox" v-model="form.allowMirror">{{t('允许入选后由官方镜像分发')}}</label>
      <label class="sub-all sub-check"><input type="checkbox" v-model="form.rights">{{t('我拥有这些文件的公开分发权，已核对许可与署名。')}}</label>
    </fieldset>
    <div class="rh-row">
      <button class="rh-btn text" :disabled="busy" @click="run('save')" data-mcp-sensitive>{{t('保存草稿')}}</button>
      <button class="rh-btn main rh-push" :disabled="busy||!form.rights||mediaKind&&!media" @click="run('preview')" data-mcp-sensitive>{{t('预览投稿')}}</button>
    </div>
    <div v-if="pack" class="sub-preview" data-mcp-sensitive>
      <b>{{form.repo}} / {{tag}} · {{pack.files.length}} {{t('个文件')}} · {{SIZE(pack.total)}}</b>
      <small>SHA-256 · {{pack.entry.hash}}</small>
      <details><summary>{{t('检查公开清单')}}</summary><pre>{{JSON.stringify(pack.entry,null,2)}}</pre></details>
      <p>{{t('本地导出不会上传。GitHub 直接发布使用本机 gh 登录，确认后新建公开版本和审核议题。')}}</p>
      <div class="rh-row">
        <button class="rh-btn" :disabled="busy" @click="run('bundle')">{{t('导出投稿包')}}</button>
        <button class="rh-btn text" @click="manual=!manual">{{t('手动投稿')}}</button>
        <button v-if="form.platform==='github'" class="rh-btn main rh-push" :disabled="busy" @click="run('publish')">{{t('发布到 GitHub 并投稿')}}</button>
      </div>
      <template v-if="manual">
        <p>{{t('在作者仓库创建上方标签的公开发行版。将 ZIP 解压后逐个上传哈希文件，保留原名。把下方清单粘贴到社区议题。')}}</p>
        <textarea readonly rows="4" :value="receipt" @focus="$event.target.select()" :aria-label="t('投稿清单')"></textarea>
        <button class="rh-btn" @click="windowBridge()">{{t('打开社区投稿页')}}</button>
      </template>
    </div>
    <p role="status" v-if="busy||message">{{busy?t('处理中…'):message}}</p>
  </RhythmDialog>
</template>
<style scoped>
.sub-fields {border:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--sp-3);}
.sub-fields label:not(.sub-check) {display:grid;gap:var(--sp-1);min-width:0;}
.sub-all {grid-column:1/-1;}
.sub-fields input:not([type=checkbox]),.sub-fields select,.sub-preview textarea {width:100%;min-width:0;}
.sub-preview {display:grid;gap:var(--sp-3);border-top:1px solid var(--hairline);padding-top:var(--sp-3);}
.sub-preview pre,.sub-preview small {white-space:pre-wrap;overflow-wrap:anywhere;max-height:170px;overflow:auto;user-select:text;}
</style>
