<script setup>
import { ref, computed, watch, onMounted } from 'vue';
import { t } from '../../core/i18n.js';
import { studioStages, studioIssues } from '../../core/dsStudioRequest.js';
import { useStudioTraining } from '../../stores/dsStudio.js';
import { useTasksStore } from '../../stores/tasks';
import { useDiffsingerStore } from '../../stores/diffsinger';
import { useSingerStore } from '../../stores/singer';
import Icon from '../Icon.vue';
import ListeningTrial from './ListeningTrial.vue';

defineProps({visible:{type:Boolean,default:true}});
const emit=defineEmits(['installed']);
const studio=useStudioTraining(), f=studio.form;
const tasks=useTasksStore(), ds=useDiffsingerStore(), singer=useSingerStore();
const advanced=ref(false), bankName=ref(''), validPaths=ref(false);
defineExpose({openCreate(){ if(studio.idle) validPaths.value=false; }});
const labels={
  python:'训练 Python',repo:'DiffSinger 仓库',source:'录音目录',workspace:'工作目录',bank:'待验证声库',
  vocoder:'声码器',pretrained:'训练权重',config:'训练配置',peCheckpoint:'RMVPE 权重',
  trainingVocoder:'参考声码器（可选）',companion:'配套导出目录（可选）',
  sofaModel:'SOFA 对齐模型',dictionary:'音素字典',vocoderRepo:'SingingVocoders 仓库',
};
const types={singing:'歌唱干声',speech:'说话',mixed:'含伴奏',choir:'合唱',reverb:'明显混响',unknown:'待判断'};
const filters=computed(()=>({all:'全部',accepted:'通过',review:'待复核',rejected:'已剔除',
  ...(summary.value.reserved?{reserved:'盲听留出'}:{})}));
const targets={acoustic:'声学模型',duration:'时长模型',variance:'方差模型'};
const modes={scratch:'从零训练',finetune:'底模微调',vocoder:'声码器微调'};
const flows={probe:'检查环境',inspect:'录音质检',estimate:'预估训练空间',prepare:'预处理',export:'导出声库'};
const plan=computed(()=>studio.setupPlan);
const stages=key=>studioStages[key] ? t(studioStages[key]) : String(key || '').split('-').map(k=>t(studioStages[k] || k)).join(' · ');
const describe=issue=>issue?t(studioIssues[issue] || issue):'';
const fileName=value=>value?.split(/[\\/]/).filter(Boolean).pop();
const bytes=n=>n>=2**30?(n/2**30).toFixed(2)+' GiB':Math.ceil(n/2**20)+' MiB';
const summary=computed(()=>studio.summary);
const extraPaths=computed(()=>f.mode==='vocoder'?['config','vocoderRepo','pretrained','trainingVocoder']:[
  'config','dictionary',
  ...(f.mode==='scratch'?[]:['pretrained']),...(f.pe==='rmvpe'?['peCheckpoint']:[]),
  ...(f.autoAlign?['sofaModel']:[]),...(f.target==='acoustic'?['companion']:[])
]);
const basicPaths=computed(()=>validPaths.value?['bank','workspace','vocoder','python']:[
  'source','workspace','repo','python',...(f.mode!=='vocoder' && f.target==='acoustic'?['vocoder']:[])
]);
const action=computed(()=>validPaths.value?'validate':'train');
const missing=computed(()=>studio.why(action.value));
const canTest=computed(()=>!validPaths.value && f.mode==='scratch' && f.target==='acoustic');
const metricRows=computed(()=>{
  const s=summary.value;
  return [
    ['训练 / 验证',s.trainCount!=null?s.trainCount+' / '+s.validationCount:null],
    ['训练 / 验证时长',s.trainSeconds!=null?s.trainSeconds+' s / '+s.validationSeconds+' s':null],
    ['训练副本与缓存估算',s.recordingBytes?bytes(s.recordingBytes):null],
    ['录音缓存用量 / 上限',s.takeCacheLimit!=null?bytes(s.takeCacheBytes || 0)+' / '+bytes(s.takeCacheLimit):null],
    ['已回收录音缓存',s.takeCacheFreed?bytes(s.takeCacheFreed):null],
    ['跳过缓存写入',s.takeCacheSkipped],
    ['中间数据估算',s.featureBytes?bytes(s.featureBytes):null],
    ['训练与检查点预留',s.modelBytes?bytes(s.modelBytes):null],
    ['配套模型',s.companionRoles?.join(' · ')],
    ['配套模型副本',s.companionBytes?bytes(s.companionBytes):null],
    ['音高预测帧数',s.pitchFrames],
    ['自动对齐 / 音符',s.autoAligned!=null?s.autoAligned+' / '+(s.autoNotes || 0):null],
    ['音素覆盖',s.phones?.length],['基频范围',s.f0Max?s.f0Min+' – '+s.f0Max+' Hz':null],
    ['采样率',s.sampleRate?s.sampleRate+' Hz':null],['帧移',s.hopSize],['Mel 通道',s.melBins],['训练步数',s.steps],
    ['推理耗时',s.inferenceMs!=null?s.inferenceMs+' ms':null],
    ['输出采样点',s.samples],['当前可用显存',s.gpuFreeBytes!=null?bytes(s.gpuFreeBytes):null],
    ['可用空间',s.freeBytes!=null?bytes(s.freeBytes):null],
    [s.modelBytes?'预计新增峰值':'最低空间估算',s.requiredBytes?bytes(s.requiredBytes):null],['Python',s.python]
  ].filter(([,value])=>value!=null);
});
const header=computed(()=>{
  const s=summary.value;
  if(studio.busy)return stages(studio.progress?.stage || studio.action) || t('准备中');
  if(studio.last?.cancelled)return t('已取消');
  if(studio.last && !studio.last.ok)return t('失败');
  if(s.installed)return t('已安装');
  if(s.verified)return studio.installable?t('推理验证通过'):t('已验证，未安装');
  if(studio.action==='probe' || studio.action==='setup')return s.ready?t('训练环境就绪'):t('训练环境缺少依赖');
  if(['inspect','estimate'].includes(studio.action) && !s.ready)return t('待复核');
  return studio.last ? stages(studio.action)+' · '+t('已完成') : t('质检与进度');
});
watch(()=>studio.last, async result=>{
  if (!result?.ok || !result.summary?.installed || !result.output) return;
  try {
    await ds.refreshImport({kind:'voicebank',dir:result.output});
    await singer.loadBanks();
    emit('installed',{dir:result.output,name:fileName(result.output)});
  } catch(e){ studio.issue=e.message; }
});
onMounted(()=>studio.hydrate());
</script>

<template>
  <div class="ds-maker" data-guide="ds-maker">
    <div class="ds-columns">
      <div class="ds-inputs">
        <div class="ds-flow" role="group" :aria-label="t('制作声库')">
          <button v-for="(label,i) of ['制作声库','验证已有声库']" :key="label" type="button" :disabled="!studio.idle"
            :aria-pressed="validPaths===!!i" @click="validPaths=!!i">{{ t(label) }}</button>
        </div>
        <ListeningTrial :visible="visible"/>
        <fieldset :disabled="!studio.idle || singer.busy">
          <details v-if="!validPaths" class="ds-setup">
            <summary><Icon name="download" :size="14"/>{{t('准备训练环境')}}<small>Windows · CPU</small><Icon name="chevron" :size="13"/></summary>
            <div class="ds-file">
              <span>{{t('安装目录')}}</span>
              <button type="button" data-pick="environment" :title="studio.environment" @click="studio.pick('environment')">
                <Icon name="folder" :size="14"/><span>{{studio.environment || t('选择')}}</span></button>
            </div>
            <button v-if="!plan" class="btn sm" type="button" data-ds-action="plan" @click="studio.prepareEnvironment()">
              {{t('检查安装清单')}}
            </button>
            <template v-else>
              <div class="ds-budget"><b>{{t(plan.reusable?'复用现有环境':'新建独立环境')}}</b>
                <span>{{t('下载')}} {{bytes(plan.downloadBytes)}}</span>
                <span>{{t('预计峰值')}} {{bytes(plan.peakBytes)}}</span>
                <span>{{t('可用空间')}} {{bytes(plan.freeBytes)}}</span>
              </div>
              <details>
                <summary>{{t('安装清单')}} · {{plan.packages.length}}</summary>
                <div class="ds-package-list">
                  <code>{{plan.python}}</code>
                  <code>{{plan.repo}} · {{plan.revision}}</code>
                  <div v-for="item of plan.packages" :key="item.name">
                    <b>{{item.name}} {{item.version}}</b><span>{{bytes(item.bytes)}}</span>
                    <small>{{item.source}}</small>
                  </div>
                </div>
              </details>
              <p class="ds-alert" v-if="plan.freeBytes < plan.peakBytes">{{t('目标盘空间不足')}}</p>
              <div class="ds-actions">
                <button class="btn sm" type="button" @click="studio.setupPlan=null">{{t('取消')}}</button>
                <button class="btn sm primary" type="button" data-ds-action="setup" :disabled="plan.freeBytes < plan.peakBytes"
                  @click="studio.start('setup')">{{t(plan.reusable?'验证并使用':'确认下载并安装')}}</button>
              </div>
            </template>
          </details>
          <div class="ds-file" v-for="key in basicPaths" :key="key">
            <span>{{t(labels[key])}}</span>
            <button type="button" :data-pick="key" :title="f[key] || t(labels[key])" :aria-label="t(labels[key])"
              @click="studio.pick(key)"><Icon :name="key==='python'?'gear':'folder'" :size="15"/>
              <span>{{fileName(f[key]) || t('选择')}}</span><Icon name="forward" :size="14"/></button>
            <button v-if="validPaths && key==='vocoder' && f[key]" type="button" class="ds-clear"
              :aria-label="t('清除')+' '+t(labels[key])" @click="f[key]=''"><Icon name="close" :size="12"/></button>
          </div>
          <div class="ds-grid">
            <label>{{t('语言代码')}}<input v-model.trim="f.language" aria-label="Language" data-ds="language" placeholder="zh / en / ja" maxlength="32"/></label>
            <label v-if="!validPaths">{{t('录音类型')}}<select v-model="f.material" data-ds="material">
              <option v-for="(name,id) in types" :value="id" :key="id">{{t(name)}}</option>
            </select></label>
            <label v-if="!validPaths">{{t('计算设备')}}<select v-model="f.device" data-ds="device">
              <option value="cuda">GPU · CUDA</option><option value="cpu">CPU</option>
            </select></label>
          </div>
          <template v-if="!validPaths">
            <label class="ds-origin">{{t('录音与底模来源')}}<input v-model="f.origin" data-ds="origin" maxlength="4096" :placeholder="t('来源、作者和许可')"/></label>
            <label class="ds-check"><input v-model="f.authorized" type="checkbox" data-ds="authorized"/>{{t('我已获准使用所选录音和底模进行训练')}}</label>
            <details class="ds-split">
              <summary>{{t('如何留出盲听素材？')}}</summary>
              <p>{{t('在录音目录放置 recordings.csv。来自同一次录音的片段使用相同的 groupId，留作盲听的组填写 test。')}}</p>
              <pre dir="ltr">name,groupId,split
take1_01,take1,train
take2_01,take2,valid
take3_01,take3,test</pre>
              <p>{{t('名称不带扩展名。留空时按组自动分配训练和验证数据。盲听组及其重复录音不会用于训练或验证。')}}</p>
            </details>
            <div class="ds-rule"></div>
            <div class="ds-flow" role="group" :aria-label="t('训练模式')">
              <button v-for="(name,id) of modes" :key="id" type="button" :data-ds-mode="id" :aria-pressed="f.mode===id"
                @click="f.mode=id;advanced=advanced||id!=='scratch'">{{t(name)}}</button>
            </div>
            <button type="button" class="ds-more" :aria-expanded="advanced" aria-controls="ds-advanced" @click="advanced=!advanced">
              <Icon name="sliders" :size="15"/>{{t('高级参数')}}<span>{{f.mode==='vocoder'?t('声码器'):t(targets[f.target])}} · {{f.steps}} {{ t('步') }}</span>
              <Icon name="chevron" :size="14"/>
            </button>
            <div v-show="advanced" class="ds-advanced" id="ds-advanced">
              <div class="ds-grid">
                <label v-if="f.mode!=='vocoder'">{{t('训练目标')}}<select v-model="f.target" data-ds="target">
                  <option v-for="(name,id) in targets" :value="id" :key="id">{{t(name)}}</option>
                </select></label>
                <label>{{t('基频提取')}}
                  <select v-if="f.mode==='vocoder'" v-model="f.vocoderPe" data-ds="vocoder-pe">
                    <option value="parselmouth">Parselmouth</option><option value="harvest">Harvest</option>
                  </select>
                  <select v-else v-model="f.pe" data-ds="pe">
                    <option value="parselmouth">Parselmouth</option><option value="rmvpe">RMVPE</option><option value="harvest">Harvest</option>
                  </select>
                </label>
                <label>{{t('总步数')}}<input v-model.number="f.steps" type="number" min="1" max="10000000" step="1" data-ds="steps"/></label>
                <label>{{t('保存间隔')}}<input v-model.number="f.interval" type="number" min="1" max="10000000" step="1"/></label>
                <label>{{t('录音缓存上限')}} · GiB<input v-model.number="f.takeCacheGiB" type="number" min="0" max="64" step="1" data-ds="take-cache" aria-describedby="ds-take-help"/></label>
              </div>
              <small id="ds-take-help">{{t('设为 0 可停用录音缓存。达到上限时直接处理，数据集和检查点独立保留。')}}</small>
              <div class="ds-file" v-for="key in extraPaths" :key="key">
                <span>{{t(labels[key])}}</span>
                <button type="button" :data-pick="key" :title="f[key] || t(labels[key])" :aria-label="t(labels[key])" @click="studio.pick(key)">
                  <Icon name="folder" :size="14"/><span>{{fileName(f[key]) || t('选择')}}</span>
                </button>
                <button v-if="f[key]" type="button" class="ds-clear" :aria-label="t('清除')+' '+t(labels[key])" @click="f[key]=''"><Icon name="close" :size="12"/></button>
              </div>
              <div class="ds-checks">
                <template v-if="f.mode!=='vocoder' && f.target==='acoustic' && f.companion">
                  <small>{{t('自动导出或单独导出时合并所选模型。若要使用包内时长模型，请取消配套训练。')}}</small>
                  <label><input v-model="f.companionConfirmed" type="checkbox" data-ds-companion-consent/>{{t('我确认已获准使用所选配套模型')}}</label>
                </template>
                <label v-if="f.mode!=='vocoder'"><input type="checkbox" v-model="f.autoAlign"/>{{t('自动对齐')}}</label>
                <label v-if="f.mode!=='vocoder' && f.target==='acoustic'"><input type="checkbox" v-model="f.autoDuration" :disabled="!f.autoExport"/>{{t('配套训练时长模型')}}</label>
                <label><input type="checkbox" v-model="f.autoExport"/>{{t('自动导出')}}</label>
                <label><input type="checkbox" v-model="f.resume" data-ds="resume"/>{{t('断点续训')}}</label>
              </div>
            </div>
          </template>
        </fieldset>
        <div class="ds-actions" v-if="!validPaths">
          <button type="button" v-for="(name,id) in flows" :key="id" class="btn sm" :data-ds-action="id"
            :disabled="!studio.idle || singer.busy || !!studio.why(id)" :title="t(studio.why(id)||name)" @click="studio.start(id)">{{t(name)}}</button>
        </div>
        <small v-if="!validPaths && !studio.why('estimate')" class="ds-muted">
          {{t('预估会质检所选录音，不启动训练。正式运行时会重新检查空间。')}}
        </small>
        <div class="ds-actions ds-run">
          <button v-if="canTest" type="button" class="btn" data-ds-action="diagnostic" :disabled="!studio.idle || singer.busy || !!studio.why('diagnostic')"
            :title="t(studio.why('diagnostic') || '仅用于诊断，不可安装')" @click="studio.start('diagnostic')">{{t('诊断小样')}} · CPU · 2 {{t('步')}}</button>
          <button type="button" class="btn primary" :data-ds-action="action" :disabled="!studio.idle || singer.busy || !!missing"
            @click="studio.start(action)"><Icon name="play" :size="13"/>{{t(validPaths?'验证推理':f.resume?'断点续训':'一键训练')}}</button>
        </div>
        <small v-if="missing" class="ds-muted">{{t(missing)}}</small>
      </div>
      <section class="ds-summary" data-ds="report">
        <div class="ds-state">
          <Icon name="spark" :size="16"/><b role="status">{{header}}</b>
          <button class="btn sm ghost" v-if="studio.jobId" @click="tasks.inspect(studio.jobId)">{{t('任务中心')}}</button>
        </div>
        <div v-if="studio.busy" class="ds-row">
          <progress v-if="studio.progress?.total && studio.progress.done>0" :value="studio.progress.done" :max="studio.progress.total"></progress>
          <progress v-else></progress>
          <button type="button" class="btn sm" data-ds-action="cancel" :disabled="studio.canceling || !studio.jobId" @click="studio.cancel()">{{t(studio.canceling?'正在取消':'取消')}}</button>
        </div>
        <div v-if="studio.issue" role="alert" class="ds-alert">
          {{describe(studio.issue)}}<details v-if="studio.last?.error && studio.last.error!==studio.issue">
            <summary>{{t('错误详情')}}</summary>{{studio.last.error}}
          </details>
        </div>
        <p v-if="studio.changed" class="ds-muted">{{t('参数已变更，以下为上次结果')}}</p>
        <p v-if="summary.missing?.length" class="ds-alert">{{summary.missing.join(' · ')}}</p>
        <div v-if="!studio.last && !studio.busy && !studio.issue" class="ds-intro">
          <Icon name="mic" :size="25"/>
          <b>{{t(validPaths?'验证已有声库':'歌唱干声')}}</b>
          <span>{{validPaths?'DiffSinger · ONNX':'WAV · CSV / TextGrid / LAB / TXT'}}</span>
          <small>{{t('仅本机处理，保留原始文件')}}</small>
        </div>
        <div v-if="summary.count!=null" class="ds-stats">
          <button v-for="(label,id) in filters" :key="id" type="button" @click="studio.inspectRows(id)" :data-review="id"
            :aria-pressed="!!studio.review && studio.reviewFilter===id">
            {{t(label)}}<b>{{summary[id==='all'?'count':id]||0}}</b>
          </button>
        </div>
        <p v-if="summary.seconds!=null" class="ds-audited">{{t('有效时长')}} <b>{{summary.seconds}} s</b></p>
        <div class="ds-review" v-if="studio.review">
          <div class="ds-row"><b>{{t(filters[studio.reviewFilter])}} · {{studio.review.total}}</b>
            <button type="button" class="btn sm ghost" @click="studio.review=null">{{t('收起')}}</button>
          </div>
          <div class="ds-records">
            <div class="ds-record" v-for="(item,i) in studio.review.items" :key="i">
              <span :title="item.source">{{item.source || item.name}}</span>
              <b>{{t(filters[item.status]||item.status)}}</b>
              <small v-if="item.reason || item.reasons?.length">{{(item.reasons?.length?item.reasons:[item.reason]).map(describe).join(' · ')}}</small>
              <small v-else>{{Number(item.seconds).toFixed(3)}} s · {{item.sampleRate}} Hz · {{item.split==='valid'?t('验证集'):t('训练集')}}</small>
            </div>
          </div>
          <div class="ds-row" v-if="studio.review.total>50">
            <button class="btn sm" :disabled="studio.offset===0" @click="studio.inspectRows(studio.reviewFilter,studio.offset-50)">{{t('上一页')}}</button>
            {{1+studio.offset/50}} / {{Math.ceil(studio.review.total/50)}}
            <button class="btn sm" :disabled="studio.offset+50>=studio.review.total" @click="studio.inspectRows(studio.reviewFilter,studio.offset+50)">{{t('下一页')}}</button>
          </div>
        </div>
        <div v-if="studio.action==='estimate' && !studio.busy && !studio.changed && summary.modelBytes"
             class="ds-budget" role="status">
          <b>{{t('工作目录')}} · {{f.workspace}}</b>
          <span>{{t('预计新增峰值')}} {{bytes(summary.requiredBytes)}}</span>
          <span>{{t('可用空间')}} {{bytes(summary.freeBytes)}}</span>
          <span v-if="summary.freeBytes>summary.requiredBytes">
            {{t('预计剩余')}} {{bytes(summary.freeBytes-summary.requiredBytes)}}
          </span>
          <span v-else class="ds-alert">{{t('目标盘空间不足')}}</span>
          <small>{{t('含工作副本、特征、检查点和安全预留。仅估算通过质检的录音。')}}</small>
        </div>
        <dl v-if="metricRows.length">
          <template v-for="([name,value]) in metricRows" :key="name"><dt>{{t(name)}}</dt><dd>{{value}}</dd></template>
        </dl>
        <details v-if="summary.phones?.length">
          <summary>{{t('音素表')}}</summary><small>{{summary.phones.join(' · ')}}</small>
        </details>
        <p class="ds-warn" v-if="summary.missingPhones?.length">{{t('验证集含未训练的音素')}} · {{summary.missingPhones.join(' ')}}</p>
        <p v-if="summary.warnings?.length" class="ds-warn">{{summary.warnings.map(describe).join(' · ')}}</p>
        <p v-if="summary.installIssue && !summary.warnings?.map(describe).includes(describe(summary.installIssue))" class="ds-warn">{{describe(summary.installIssue)}}</p>
        <div v-if="studio.installable" class="ds-row">
          <input v-model="bankName" maxlength="72" :placeholder="t('声库名')" :aria-label="t('声库名')"/>
          <button type="button" class="btn primary" data-ds-action="install" :disabled="!bankName.trim()" @click="studio.start('install',bankName)">{{t('安装声库')}}</button>
        </div>
        <details v-if="studio.last?.report || studio.last?.output" class="ds-out">
          <summary>{{t('文件位置')}}</summary>
          <template v-for="[name,path] of [['输出',studio.last.output],['检查点',summary.checkpoint],['报告',studio.last.report]]" :key="name">
            <p v-if="path">{{t(name)}}<br/><code>{{path}}</code></p>
          </template>
        </details>
      </section>
    </div>
  </div>
</template>

<style scoped>
.ds-maker{min-width:0;padding:var(--sp-3);container:train/inline-size;font-size:var(--fs-sm);color:var(--ink)}
.ds-columns{display:grid;grid-template-columns:minmax(0,1.24fr) minmax(0,1fr);align-items:start;gap:var(--sp-4);max-width:1220px;margin-inline:auto}
.ds-summary,.ds-inputs,fieldset,.ds-advanced{display:flex;flex-direction:column;gap:var(--sp-3);min-width:0}
.ds-summary,.ds-advanced{background:var(--ui-inset);border-radius:var(--r-md);padding:var(--sp-3);border:1px solid var(--hairline);overflow-wrap:anywhere}
.ds-summary{position:sticky;top:var(--sp-2)}
.ds-summary p,.ds-summary dl,fieldset{margin:0}
fieldset{padding:0;border:none}
.ds-flow,.ds-row,.ds-actions,.ds-file,.ds-state,.ds-more,.ds-check,.ds-checks,.ds-checks label,.ds-file button{display:flex;align-items:center;gap:var(--sp-2);min-width:0}
.ds-flow{background:var(--ui-inset);border-radius:var(--r-md);padding:var(--sp-1);gap:var(--sp-1)}
.ds-flow button,.ds-more,.ds-stats button,.ds-file button{
  background:transparent;color:var(--ui-muted);border:1px solid transparent;font:inherit;cursor:pointer;
  border-radius:var(--r-sm);padding:6px var(--sp-2);min-width:0
}
.ds-flow button{flex:1;font-weight:600}
.ds-flow button:hover,.ds-file button:hover,.ds-stats button:hover{color:var(--ink);background:var(--ui-hover)}
.ds-flow [aria-pressed=true]{color:var(--ui-link);background:var(--ui-popover);box-shadow:var(--sh-1)}
.ds-stats [aria-pressed=true]{color:var(--ui-link);border-color:var(--accent)}
.ds-grid,.ds-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(112px,100%),1fr));gap:var(--sp-2)}
.ds-stats{grid-template-columns:repeat(auto-fit,minmax(min(18%,74px),1fr))}
.ds-split{font-size:var(--fs-xs);line-height:1.65;color:var(--ui-muted)}
.ds-split summary{cursor:pointer;color:var(--ui-link)}
.ds-split pre{overflow:auto;padding:var(--sp-2);background:var(--ui-inset);border-radius:var(--r-sm);color:var(--ink)}
.ds-file>span{flex:0 0 min(38%,10em);font-weight:550}
.ds-file button:not(.ds-clear),.ds-maker input:not([type=checkbox]),.ds-maker select{
  background:var(--ui-field);border:1px solid var(--ui-edge);border-radius:var(--r-sm);min-width:0;
  padding:6px var(--sp-2);line-height:1.4;color:var(--ink);font:inherit;width:100%;min-height:32px
}
.ds-file button:not(.ds-clear){flex:1;text-align:start}
.ds-file button:not(.ds-clear):hover{border-color:var(--accent)}
.ds-file span,.ds-summary code{user-select:text}
.ds-file button span,.ds-record span{flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.ds-file button svg,.ds-more svg,.ds-state svg{color:var(--ui-link);flex:none}
.ds-grid label,.ds-origin{display:grid;gap:var(--sp-1);min-width:0;color:var(--ui-muted)}
.ds-rule{height:1px;background:var(--ui-edge)}
.ds-more{padding:0;color:var(--ink);font-weight:600}
.ds-more span,.ds-state button,.ds-record b{margin-inline-start:auto}
.ds-more span,.ds-muted,.ds-record small,dt{font-size:var(--fs-xs);color:var(--ui-muted)}
.ds-more[aria-expanded=true] svg:last-child{transform:rotate(180deg)}
.ds-run .primary,.ds-actions .btn,.ds-row progress{flex:1 1 auto}
.ds-row progress{min-width:0;accent-color:var(--accent);height:7px}
.ds-actions,.ds-checks,.ds-record{flex-wrap:wrap}
.ds-checks input,.ds-check input{accent-color:var(--accent)}
.ds-state{min-height:28px}
.ds-intro{display:grid;justify-items:center;gap:var(--sp-2);text-align:center;padding:var(--sp-5) var(--sp-1);color:var(--ui-muted)}
.ds-intro svg{color:var(--ui-link)}
.ds-stats button{display:grid;gap:var(--sp-1);padding-inline:2px;background:var(--ui-inset);font-size:var(--fs-xs)}
.ds-stats b{font-size:var(--fs-lg);color:var(--ink)}
.ds-summary dl{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:var(--sp-2);font-variant-numeric:tabular-nums}
.ds-summary dd{margin:0;text-align:right;font-weight:550}
.ds-summary summary{color:var(--ui-link);cursor:pointer}
.ds-alert,.ds-warn{padding:var(--sp-2);border-radius:var(--r-sm);background:var(--ui-inset);line-height:1.6}
.ds-alert{color:var(--t-err)}
.ds-out code{font-size:var(--fs-xs);white-space:pre-wrap;word-break:break-all}
.ds-row{justify-content:space-between}
.ds-row .btn{flex:none}
.ds-records{max-height:205px;overflow:auto;overscroll-behavior:contain}
.ds-record{display:flex;align-items:center;padding-block:var(--sp-2);gap:var(--sp-1);border-block-start:1px solid var(--hairline)}
.ds-record small{flex-basis:100%}
.ds-record b{color:var(--ui-link)}
@container train (max-width:720px){.ds-columns{grid-template-columns:minmax(0,1fr)}.ds-summary{position:static}}
@container train (max-width:400px){.ds-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.ds-file>span{font-size:var(--fs-xs)}}
.ds-setup{background:var(--ui-inset);padding:var(--sp-2);border-radius:var(--r-sm)}
.ds-setup>summary,.ds-budget,.ds-package-list div{display:flex;align-items:center;flex-wrap:wrap;gap:var(--sp-2)}
.ds-setup>summary{font-weight:600;color:var(--ui-link);cursor:pointer}
.ds-setup[open]>summary svg:last-child{transform:rotate(180deg)}
.ds-setup>summary small{margin-inline-start:auto;font-weight:500;color:var(--ui-muted)}
.ds-setup>*+*{margin-top:var(--sp-2)}
.ds-budget {overflow-wrap:anywhere}
.ds-budget span,.ds-package-list{font-size:var(--fs-xs);color:var(--ui-muted)}
.ds-package-list{max-height:150px;overflow:auto;overscroll-behavior:contain;overflow-wrap:anywhere}
.ds-package-list code,.ds-package-list div{display:block;margin-top:var(--sp-2)}
.ds-package-list div{display:flex;justify-content:space-between;gap:2px}
.ds-package-list small{flex:1 1 100%;font-size:inherit}
.ds-setup details summary{cursor:pointer}
</style>
