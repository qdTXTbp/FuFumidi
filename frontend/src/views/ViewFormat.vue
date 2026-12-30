<script setup>
import {computed,onDeactivated,ref,watch} from 'vue';
import {useRouter} from 'vue-router';
import {useFormatStore} from '../stores/format.js';
import {useAppStore} from '../stores/app';
import {fileSize,seconds,transferTypes,validateQueue,TYPE_LABELS,STATUS_LABELS,STATUS_ICONS,GROUPS,MESSAGES,EXT_LABELS} from '../core/format-model.js';
import {stageBlob,sendConversion} from '../core/format-handoff.js';
import {queueProjectImport} from '../core/project_import_queue.js';
import {t} from '../core/i18n.js';
import Icon from '../components/Icon.vue';
import CreationHeading from '../components/creation/CreationHeading.vue';
import FormatOptions from '../components/FormatOptions.vue';
import QueueOrder from '../components/creation/QueueOrder.vue';
import {jobPositions} from '../core/creation-queue.js';
import { isFileDrag, leftDropZone, watchFileOffer } from '../core/creation/file-drop.js';

const q=useFormatStore(),app=useAppStore(),router=useRouter();
const bridge=window.fuBridge?.formats;
const dragging=ref(false),history=ref(false),sending=ref(false),page=ref(1),poster=ref(''),changing=ref(false);
const more=ref(8),compact=ref('queue');
const zones={queue:'队列',detail:'预览',settings:'设置'};
const item=computed(()=>q.active);
const info=computed(()=>item.value?.info);
const completed=computed(()=>q.rows.filter(x=>['used','done','skipped'].includes(x.status)));
const transferNames={score:'送到识谱',transcribe:'送到转录',rhythm:'设为舞台背景',workbench:'送到工作台'};
const fileIcon=f=>STATUS_ICONS[f?.info?.kind]||'box';
const label=x=>EXT_LABELS[x]?t(EXT_LABELS[x]):x.toUpperCase();
const positions=computed(()=>jobPositions(q.movable));
const lockText=computed(()=>q.probing?t('正在识别文件'):q.choosing?t('正在选择输出文件夹'):q.running?t('处理中，设置已锁定'):'');
const formatsHint=()=>t('请拖入音频、视频、MIDI、图片、字幕、PDF、办公文档或压缩包');
const describe=code=>code==='duplicateInput'?t('已跳过队列中的重复文件')
  :code==='locked'?lockText.value:code==='unsupported'?t(MESSAGES.unsupported)+' · '+formatsHint():t(MESSAGES[code]||MESSAGES.failed);
function invalidDrop(message){app.toast(message,'warn');}
const countBytes=computed(()=>fileSize(q.rows.reduce((sum,file)=>sum+file.size,0)));
const facts=computed(()=>{
  const s=info.value;
  if(!s)return [];
  const video=s.video?.[item.value.params.videoTrack], audio=s.audio?.[item.value.params.audioTrack];
  return [
    [t('文件类型'),[t(TYPE_LABELS[s.kind]),s.codec?.toUpperCase()].filter(Boolean).join(' · ')],
    [t('文件大小'),fileSize(item.value.size)],
    [t('时长'),s.duration&&seconds(s.duration)],
    [t('画面'),video?.width?video.width+' × '+video.height: s.width?s.width+' × '+s.height+(s.kind==='pdf'?' pt':' px'):''],
    [t('视频编码'),video?.codec && video.codec.toUpperCase()+(video.fps?' · '+video.fps+' fps':'')],
    [t('音频编码'),audio?.codec && audio.codec.toUpperCase()+(audio.rate?' · '+audio.rate+' Hz':'')],
    [t('声道'),audio?.channels],
    [t('页数'),s.pages],
    [t('文件数量'),s.items],
    [t('解压后'),s.uncompressed&&fileSize(s.uncompressed)],
    [t('图片'),s.images],
    [t('透明通道'),s.alpha?t('有'):''],
    [t('多帧图片'),s.animated?t('是'):''],
  ].filter(x=>x[1]);
});
let generation=0;
watch(item,()=>{
  generation++;page.value=1;poster.value='';more.value=8;changing.value=false;
});
function over(e){
  // A locked queue still explains the lock when a file is held over it.
  dragging.value=isFileDrag(e.dataTransfer);
  if(dragging.value)watchFileOffer(e,()=>{dragging.value=false;});
  if(e.dataTransfer)e.dataTransfer.dropEffect=dragging.value&&q.canAdd?'copy':'none';
}
function leave(e){
  if(leftDropZone(e))dragging.value=false;
}
onDeactivated(()=>{dragging.value=false;});
function drop(e){
  dragging.value=false;
  if(!q.canAdd){q.notice='locked';return;}
  if(!e.dataTransfer?.files?.length){q.notice='unsupported';return;}
  compact.value='queue';history.value=false;
  void q.add(e.dataTransfer.files);
}
function select(row){
  history.value=false;
  if(!q.busy&&q.group)q.mode('');
  q.focus=row.id;compact.value="detail";
}
function copyProfile(row){
  const count=q.clone(row);
  app.toast(count?t('已应用到同类文件')+' × '+count:t('没有其他同类文件'),count?'ok':'info');
}
async function viewPage(number) {
  const ticket=++generation;
  const target=Math.min(info.value.pages,Math.max(1,Math.floor(Number(number)||1)));
  changing.value=true;
  try {
    const result=await bridge.inspect(item.value.id,target);
    if(ticket!==generation)return;
    if(result.ok){page.value=target;poster.value=result.info.preview;}
    else q.notice=result.error;
  } finally {if(ticket===generation)changing.value=false;}
}
async function reveal(file){
  const result=await bridge.show(file.id);
  if(!result.ok)app.toast(describe(result.error),'warn');
}
async function deliver(kind,files){
  if(sending.value||!files.length)return;
  sending.value=true;
  try {
    const f=files[0];
    if(kind==='rhythm') {
      const blob=await stageBlob(bridge,f);
      sendConversion(kind,blob);
      app.setView('rhythm');
    } else if(kind==='workbench') {
      if (/\.(mid|midi)$/i.test(f.name)) {
        const bytes=await window.fuBridge.readBinary(f.path);
        if(!bytes)throw Error('missing');
        await app.importFiles([{bytes,name:f.name,path:f.path}]);
        app.setView('edit');
      } else {
        queueProjectImport({kind:'audio',path:f.path,fileName:f.name,durationMs:0});
        app.setView('singer');
      }
    } else {
      sendConversion(kind,files.map(({path,name})=>({path,name})));
      await router.push({path:'/transcode',query:{tab:kind}});
    }
  } catch(e) {app.toast(describe(e.message),'warn');}
  finally {sending.value=false;}
}
const sheetImages=computed(()=>item.value?.outputs.filter(f=>/\.(png|jpg|webp|bmp)$/i.test(f.name))||[]);
const disableRun=computed(()=>!item.value || !info.value || q.busy || !!validateQueue(item.value,q.group,q.checked.length));
function checkAll(e){
  q.mode('');
  for(const f of q.rows)f.checked=e.target.checked;
}
function action(row) {
  compact.value='detail';
  return row.status==='error' && !row.info?q.refresh(row):q.run(row,['error','canceled'].includes(row.status));
}
</script>

<template>
  <section class="fc-root" data-format-view @dragover.prevent.stop="over" @dragleave="leave" @drop.stop.prevent="drop">
    <div class="fc-area" :class="{dragging}">
      <CreationHeading tab="format" :detail="t('本地处理，保留原文件')">
        <button class="btn" data-format-history @click="history=!history" :aria-pressed="history"><Icon :name="history?'back':'clock'" :size="15"/>{{history?t('返回队列'):t('本次记录')}} <small v-if="q.history.length">{{q.history.length}}</small></button>
        <button class="btn primary" data-fc-choose @click="history=false;q.add()" :disabled="!q.canAdd" :title="q.canAdd?(q.running?t('加入下一批'):t('添加文件')):lockText"><Icon name="plus" :size="16"/>{{q.running?t('加入下一批'):t('添加文件')}}</button>
      </CreationHeading>
      <div v-if="q.notice" class="fc-bad" role="status"><Icon name="warn"/>{{describe(q.notice)}}<button @click="q.notice=''" :aria-label="t('关闭')"><Icon name="close"/></button></div>
      <div v-if="history" class="fc-card fc-log">
        <h3>{{t('本次记录')}}</h3>
        <div v-if="!q.history.length" class="fc-muted">{{t('转换结束后会在这里保留最近 100 条记录。')}}</div>
        <article v-for="record in q.history" :key="record.id">
          <div class="fc-split"><strong>{{record.name}} → {{label(record.format)}}</strong><span>{{new Date(record.at).toLocaleTimeString()}}</span></div>
          <p v-if="record.error" class="fc-error">{{describe(record.error)}}</p>
          <p v-else-if="!record.outputs.length">{{record.skipped?t('已跳过'):t('完整性校验通过')}}</p>
          <button class="fc-link" v-for="file in record.outputs" :key="file.id" @click="reveal(file)"><Icon name="folder" :size="15"/>{{file.name}} · {{fileSize(file.size)}}</button>
        </article>
      </div>
      <div v-else-if="!q.rows.length" class="fc-start">
        <button class="fc-drop" @click="q.add()" data-fc-drop :disabled="!q.canAdd" :title="lockText">
          <svg aria-hidden="true" class="fc-art" viewBox="0 0 290 110" fill="none">
            <defs><linearGradient id="fc-fill" x2="0.7" y2="1"><stop stop-color="var(--accent)" stop-opacity=".15"/><stop offset="1" stop-color="var(--accent)" stop-opacity=".03"/></linearGradient></defs>
            <path d="M3 58 C47 58 50 27 82 27 S222 95 283 50 M3 58 C50 58 54 83 85 83 S201 2 283 50" stroke="currentColor" stroke-dasharray="2 4" opacity=".4"/>
            <g v-for="(x,i) in [98,192]" :key="x" :transform="'translate('+x+' 56) rotate('+(i?12:-12)+')'">
              <rect x="-33" y="-41" width="66" height="82" rx="12" fill="var(--canvas)" stroke="var(--hairline)"/>
              <rect x="-33" y="-41" width="66" height="82" rx="12" fill="url(#fc-fill)"/>
              <path v-if="i" d="M-16 13 L-5 0 L3 7 L10 -2 L17 13 Z M7 -14 a4 4 0 1 1 -.1 0" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/>
              <g v-else><path v-for="(v,j) in [4,8,16,5,11,14,5]" :key="j" :d="'M'+(j*5-15)+' '+(-v)+'v'+(v*2)" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></g>
            </g>
            <circle cx="145" cy="56" r="18" fill="var(--accent)"/>
            <path d="M137 53h16l-4 -4 M153 59h-16l4 4" stroke="var(--btn-fg)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
          </svg>
          <strong>{{t('拖入文件，或点击选择')}}</strong>
          <span>{{t('可以混合添加音频、视频、图片、文档与压缩包。')}}</span>
        </button>
        <div class="fc-samples">
          <div v-for="sample in [['audioFile',t('音频与视频'),'WAV · FLAC · MP4 · WebM'],['scan',t('图片与谱页'),'PNG · JPG · WebP · PDF'],['box',t('文档与压缩'),'DOCX · XLSX · PPTX · ZIP · 7z']]" :key="sample[0]">
            <Icon :name="sample[0]" :size="19"/><div><b>{{sample[1]}}</b><small>{{sample[2]}}</small></div>
          </div>
        </div>
      </div>
      <template v-else>
      <nav class="fc-zones">
        <button v-for="(title,zone) in zones" :key="zone" :aria-pressed="compact===zone"
          :data-fc-zone="zone" @click="compact=zone">{{t(title)}} {{zone==='queue'?q.rows.length:''}}</button>
      </nav>
      <div class="fc-grid" :data-zone="compact">
        <section class="fc-card fc-queue">
          <header class="fc-split" :title="lockText">
            <label><input type="checkbox" :disabled="q.busy" @change="checkAll" :checked="q.checked.length===q.rows.length" :indeterminate="q.checked.length>0&&q.checked.length<q.rows.length" :aria-label="t('全选')">
              <b>{{t('任务队列')}}</b> <small>{{q.rows.length}}</small></label>
            <button class="fc-link" :disabled="q.busy" @click="q.remove(completed.length?completed:q.rows)">{{completed.length?t('移除已完成'):t('清空')}}</button>
          </header>
          <div v-if="q.busy" class="fc-work">
            <span role="status">{{lockText}}</span>
            <small v-if="q.probing&&q.scan.total">{{q.scan.done}} / {{q.scan.total}}</small>
            <small v-else-if="q.running">{{q.batch.done}} / {{q.batch.total}}</small>
          </div>
          <div class="fc-scroll">
            <div v-for="row in q.rows" :key="row.id" class="fc-row" :class="{active:item===row}" data-fc-row :data-job-id="row.id" :title="lockText">
              <QueueOrder v-if="q.rows.length>1" :row-id="row.id" :name="row.name" :positions="positions" :reason="lockText" @move="q.place" @invalid="invalidDrop"/>
              <span v-else aria-hidden="true"/>
              <input type="checkbox" :aria-label="t('选择')+' '+row.name" v-model="row.checked" :disabled="q.busy" @change="q.mode('')">
              <button class="fc-entry" data-grab :disabled="!!(q.busy&&q.group&&item!==row)" @click="select(row)" :title="row.path" :aria-pressed="item===row">
                <Icon :name="fileIcon(row)" :size="17"/>
                <span><b>{{row.name}}</b><small :class="{ 'fc-error': row.status==='error','fc-ok':row.status==='done'}">{{t(STATUS_LABELS[row.status])}} · {{row.status==='running'?Math.floor(row.progress*100)+'%':row.formats.map(label).join(' + ')||fileSize(row.size)}}</small></span>
              </button>
              <button v-if="row.status==='queued'&&!q.group" class="fc-icon" data-fc-skip :aria-label="t('取消排队')+' '+row.name" :title="t('取消排队')" @click="q.skipQueued(row)" :disabled="q.stopped"><Icon name="stop" :size="14"/></button>
              <button v-else class="fc-icon" :aria-label="t('移除')+' '+row.name" @click="q.remove([row])" :disabled="q.busy"><Icon name="close" :size="13"/></button>
              <progress v-if="row.status==='running'" :value="row.progress" :aria-label="row.name" max="1"/>
            </div>
          </div>
          <div class="fc-queue-end">
            <small>{{t('已选')}} {{q.checked.length}} · {{countBytes}}</small>
            <select v-if="q.checked.length>1" :aria-label="t('组合方式')" data-fc-group :disabled="q.busy" :value="q.group" @change="q.mode($event.target.value)">
              <option value="">{{t('分别转换')}}</option>
              <option v-for="(_,key) in q.options" :key="key" :value="key">{{t(GROUPS[key])}}</option>
            </select>
            <p v-else-if="q.rows.length>1">{{t('勾选多个文件即可拼接、合并或打包。')}}</p>
            <p v-else>{{t('可继续拖入文件')}}</p>
          </div>
        </section>
        <section class="fc-card fc-detail" v-if="item" :class="{complete:item.outputs.length}">
          <div class="fc-split"><b>{{t('素材预览')}}</b><small>{{q.group?t(GROUPS[q.group]):t(STATUS_LABELS[item.status])}}</small></div>
          <h3 :title="item.path">{{item.name}}</h3>
          <div v-if="item.error" class="fc-bad" role="alert">
            {{describe(item.error)}}<details v-if="item.detail"><summary>{{t('技术详情')}}</summary><p>{{item.detail}}</p></details>
          </div>
          <button v-if="item.status==='error'&&!info" class="btn" :disabled="q.busy" :title="lockText" @click="q.refresh(item)">{{t('重新识别')}}</button>
          <template v-if="info">
            <div v-if="info.preview" class="fc-poster" :class="info.kind">
              <img :src="'data:image/jpeg;base64,'+(poster||info.preview)" :alt="item.name">
              <div class="fc-range" v-if="info.kind==='audio' && info.duration && (item.params.start||item.params.end)"
                :style="{left:Math.min(1,item.params.start/info.duration)*100+'%',right:(1-Math.min(1,(item.params.end||info.duration)/info.duration))*100+'%'}"/>
            </div>
            <div v-else-if="info.sample" class="fc-text"><div v-for="(text,i) in info.sample" :key="i">{{text}}</div></div>
            <div v-else class="fc-placeholder"><Icon :name="fileIcon(item)" :size="46"/></div>
            <div v-if="info.pages" class="fc-pages">
              <button class="fc-icon" @click="viewPage(page-1)" :disabled="page<=1||changing||q.busy" :aria-label="t('上一页')"><Icon name="back"/></button>
              <input type="number" min="1" :max="info.pages" :value="page" :aria-label="t('页码')" @change="viewPage($event.target.value)" :disabled="changing||q.busy"> / {{info.pages}}
              <button class="fc-icon" @click="viewPage(page+1)" :disabled="page>=info.pages||changing||q.busy" :aria-label="t('下一页')"><Icon name="forward"/></button>
            </div>
            <div v-if="item.status==='running'" class="fc-split"><progress :value="item.progress" max="1" :aria-label="item.name+' · '+item.executing.toUpperCase()"/>{{item.executing.toUpperCase()}} {{Math.floor(item.progress*100)}}%</div>
            <div v-if="item.outputs.length" class="fc-results">
              <div class="fc-split"><b>{{t('已校验文件')}} · {{item.outputs.length}}</b>
                <button v-if="sheetImages.length>1" class="fc-link" :disabled="sending" @click="deliver('score',sheetImages)">{{t('整组送到识谱')}}</button>
              </div>
              <div v-for="file in item.outputs.slice(0,more)" :key="file.id" class="fc-result">
                <button class="fc-link" @click="reveal(file)" :title="file.path"><Icon name="folder"/><span>{{file.name}}</span></button>
                <small>{{fileSize(file.size)}} <span v-if="file.sha256" :title="file.sha256">· SHA256 {{file.sha256.slice(0,8)}}</span></small>
                <div class="fc-actions">
                  <button v-for="dest in transferTypes(file)" :key="dest" class="btn" :data-send="dest" @click="deliver(dest,[file])" :disabled="sending||q.busy">{{t(transferNames[dest])}}</button>
                </div>
              </div>
              <button v-if="item.outputs.length>more" class="fc-link" @click="more+=24">{{t('显示更多')}}</button>
            </div>
            <div v-if="item.status==='done' && !item.outputs.length" class="fc-ok">{{t('完整性校验通过')}}</div>
            <p v-for="warning in [...new Set(item.warnings)]" :key="warning" class="fc-notes">{{describe(warning)}}</p>
            <dl class="fc-facts"><div v-for="pair in facts" :key="pair[0]"><dt>{{pair[0]}}</dt><dd>{{pair[1]}}</dd></div></dl>
            <button v-if="info.kind==='midi'" class="btn" @click="deliver('workbench',[item])">{{t('送到工作台')}}</button>
            <p v-if="info.kind==='volume'" class="fc-notes">{{t(MESSAGES.volumeOrder)}}</p>
          </template>
          <div v-else-if="item.status==='scanning'" class="fc-placeholder">{{t('正在识别')}}</div>
        </section>
        <div class="fc-card fc-settings">
          <FormatOptions v-if="info" :key="item.id" @apply="copyProfile"/>
          <span class="fc-muted" v-else>{{t('识别文件后显示可用格式')}}</span>
        </div>
      </div>
      </template>
      <footer v-if="!history&&q.rows.length" class="fc-bottom">
        <button class="btn fc-folder" data-fc-folder :disabled="q.busy" @click="q.destination" :title="q.folder?.path||t('选择输出文件夹')">
          <Icon name="folder" :size="15"/><span>{{q.folder?.path||t('选择输出文件夹')}}</span>
        </button>
        <select v-model="q.policy" :disabled="q.busy" :aria-label="t('重名处理')">
          <option value="number">{{t('重名自动编号')}}</option><option value="skip">{{t('跳过重名文件')}}</option>
        </select>
        <div class="fc-actions">
          <button v-if="q.running" class="btn" data-fc-stop :disabled="q.stopped" @click="q.cancel"><Icon name="stop" :size="14"/>{{t('取消任务')}}</button>
          <template v-else>
            <button class="btn" v-if="!q.group && q.rows.length>1" data-fc-run-all :disabled="!q.pending.length||q.busy" @click="q.run()">{{t('处理队列')}} · {{q.pending.length}}</button>
            <button class="btn primary" data-fc-run :disabled="disableRun" @click="action(item)">
              <Icon :name="item?.status==='error'?'refresh':'play'" :size="14"/>{{item?.status==='error'?t('重试失败项'):item?.status==='canceled'?t('重试'):q.group?t('处理所选'):t('开始转换')}}
            </button>
          </template>
        </div>
      </footer>
      <div class="fc-overlay" v-if="dragging"><Icon :name="q.canAdd?'import':'warn'" :size="40"/>{{q.canAdd?(q.running?t('加入下一批'):t('松开添加文件')):lockText}}<small v-if="q.canAdd">{{formatsHint()}}</small></div>
    </div>
  </section>
</template>

<style scoped>
.fc-root{container:formats / inline-size;height:100%;min-height:0;display:flex;flex-direction:column;color:var(--ink)}
.fc-area{position:relative;display:flex;flex:1 1 auto;flex-direction:column;gap:var(--sp-3);min-height:0;margin:0 auto;padding:14px var(--page-pad-x) 18px;width:100%;font-size:var(--fs-md)}
.fc-root button:not(:disabled){cursor:pointer}
.fc-area > .creation-heading{margin-bottom:0}
.fc-root button:disabled,.fc-root select:disabled{opacity:.5;cursor:default}
.fc-area h3,.fc-area p,.fc-area dl,.fc-area dd{margin:0}
.fc-area h3{font-size:var(--fs-lg);font-weight:650;margin:10px 0 13px;overflow-wrap:anywhere}
.fc-area small,.fc-muted,.fc-area p{color:var(--steel);font-size:var(--fs-sm);line-height:1.5}
.fc-actions{flex-wrap:wrap}
.fc-actions,.fc-bottom,.fc-area :deep(.fc-split),.fc-pages{display:flex;align-items:center;gap:var(--sp-2)}
.fc-area :deep(.fc-split){justify-content:space-between}
.fc-area .btn{min-height:34px;padding:7px 13px;display:inline-flex;align-items:center;justify-content:center;gap:var(--sp-1);white-space:nowrap;font-size:var(--fs-md)}
.fc-area .btn[aria-pressed=true]{border-color:var(--accent)}
.fc-zones{display:none}
.fc-start{flex:1;margin:0 auto;width:min(100%,1024px);display:flex;flex-direction:column;gap:var(--sp-4);justify-content:center;min-height:0;overflow:auto;padding:4px 0 5%}
.fc-drop{width:100%;flex:1;max-height:406px;min-height:204px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:var(--sp-2);
  background:linear-gradient(165deg,color-mix(in srgb,var(--accent) 4%,var(--canvas)),color-mix(in srgb,var(--canvas) 63%,transparent));
  border:1.5px dashed color-mix(in srgb,var(--steel) 48%,var(--canvas));border-radius:var(--r-xl,20px);color:var(--ink);padding:26px 18px}
.fc-drop:hover{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 5%,var(--canvas))}
.fc-art{width:min(85%,292px);height:124px;min-height:52px;flex-shrink:1;color:var(--accent);margin-bottom:10px}
.fc-drop strong{font-size:var(--fs-xl);font-weight:650}
.fc-drop span{color:var(--steel);line-height:1.6;font-size:var(--fs-md)}
.fc-samples{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--sp-3)}
.fc-samples>div{border:1px solid var(--hairline);border-radius:var(--r-lg);display:flex;gap:var(--sp-3);align-items:center;padding:18px;color:var(--slate);background:color-mix(in srgb,var(--canvas) 76%,transparent)}
.fc-samples small,.fc-samples b{display:block}
.fc-samples small{margin-top:4px}
.fc-samples svg,.fc-queue svg,.fc-actions svg{flex-shrink:0}
.fc-grid{min-height:0;flex:1;display:grid;grid-template-columns:minmax(228px,25fr) minmax(240px,45fr) minmax(284px,30fr);gap:var(--sp-3)}
.fc-card{background:color-mix(in srgb,var(--canvas) 90%,transparent);border:1px solid var(--hairline);border-radius:var(--r-lg);padding:17px;min-width:0;min-height:0;overflow:auto;overscroll-behavior:contain}
.fc-area :deep(.fc-link),.fc-icon{border:0;padding:0;display:inline-flex;align-items:center;gap:var(--sp-1);background:transparent;color:var(--steel);font-size:var(--fs-sm);font-weight:600}
.fc-area :deep(.fc-link:hover){color:var(--accent);text-decoration:underline;text-underline-offset:3px}
.fc-icon{width:23px;height:23px;justify-content:center;border-radius:var(--r-sm);flex:none}
.fc-icon:hover{background:var(--surface-soft);color:var(--ink)}
.fc-log{flex:1}
.fc-log article{padding:12px 0;border-top:1px solid var(--hairline);overflow-wrap:anywhere}
.fc-log .fc-link{display:flex;max-width:100%;margin-top:6px}
.fc-queue{display:flex;flex-direction:column;padding:0;overflow:hidden}
.fc-queue header,.fc-queue-end{flex-shrink:0;padding:13px 14px}
.fc-queue header{border-bottom:1px solid var(--hairline-soft)}
.fc-queue header label{display:inline-flex;align-items:center;gap:var(--sp-1)}
.fc-queue input{accent-color:var(--accent);margin:0;cursor:pointer;width:14px;height:14px}
.fc-scroll{flex:1;overflow:auto;min-height:0;padding:7px}
.fc-row{border:1px solid transparent;display:grid;grid-template-columns:auto 14px minmax(0,1fr) 28px;align-items:center;border-radius:var(--r-md);column-gap:var(--sp-1);padding:0 6px;position:relative}
.fc-entry{border:0;background:none;min-width:0;text-align:left;padding:12px 0;display:flex;align-items:center;gap:var(--sp-2);color:var(--slate)}
.fc-entry span,.fc-entry b,.fc-entry small,.fc-result button span,.fc-folder span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block}
.fc-entry b{line-height:1.5;font-weight:600;color:var(--ink);font-size:var(--fs-md)}
.fc-entry small{margin-top:3px}
.fc-row:hover{background:var(--surface)}
.fc-row.active{background:color-mix(in srgb,var(--accent) 7%,transparent);border-color:color-mix(in srgb,var(--accent) 23%,transparent)}
.fc-row.active .fc-entry>svg{color:var(--accent)}
.fc-row progress{position:absolute;bottom:1px;left:5px;width:calc(100% - 10px)}
.fc-row[data-sorting]{opacity:.6}
.fc-row .fc-icon{min-width:28px;min-height:28px;justify-content:center}
.fc-work{padding:6px 12px;display:flex;align-items:center;justify-content:space-between;color:var(--ui-muted);font-size:var(--fs-xs)}
.fc-area :is(button,input,select):disabled{cursor:not-allowed;opacity:.55}
.fc-area :is(button,input,select):focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.fc-queue-end{border-top:1px solid var(--hairline-soft)}
.fc-queue-end select{width:100%;margin-top:9px}
.fc-area select,.fc-pages input{border-radius:var(--r-sm);padding:6px 9px;color:var(--ink);background:var(--canvas);font-size:var(--fs-sm);min-width:0;height:34px;border:1px solid var(--hairline)}
.fc-poster,.fc-text,.fc-placeholder{display:flex;justify-content:center;align-items:center;overflow:hidden;border:1px solid var(--hairline);border-radius:var(--r-md);background:var(--surface);position:relative}
.fc-poster{min-height:100px;max-height:clamp(120px,32vh,428px)}
.fc-detail.complete .fc-poster{max-height:clamp(96px,15vh,164px)}
.fc-detail.complete .fc-text{max-height:100px}
.fc-poster img{width:100%;max-height:inherit;object-fit:contain;display:block}
.fc-poster.video,.fc-poster.audio{background:var(--ink-strong)}
.fc-range{position:absolute;top:0;bottom:0;background:color-mix(in srgb,var(--accent) 20%,transparent);border-inline:2px solid var(--accent)}
.fc-text{display:block;padding:15px;max-height:230px;overflow:auto;overflow-wrap:anywhere}
.fc-text div{line-height:1.55;font-size:var(--fs-sm);padding:4px 0}
.fc-text div:first-child{font-size:var(--fs-md);font-weight:650}
.fc-placeholder{height:120px;color:var(--muted)}
.fc-pages{justify-content:center;margin-top:10px;font-size:var(--fs-sm)}
.fc-pages input{width:74px;height:28px}
.fc-area .fc-facts{margin-top:13px}
.fc-facts>div{display:flex;align-items:baseline;justify-content:space-between;gap:var(--sp-2);border-bottom:1px solid var(--hairline-soft);font-size:var(--fs-sm);padding:9px 0;overflow-wrap:anywhere}
.fc-facts dt{color:var(--steel)}
.fc-facts dd{font-variant-numeric:tabular-nums;text-align:right;font-weight:550}
.fc-area progress{height:5px;accent-color:var(--accent);margin-top:9px}
.fc-area :deep(.fc-bad),.fc-area .fc-error{color:var(--error)}
.fc-area :deep(.fc-bad){border:1px solid color-mix(in srgb,var(--error) 22%,transparent);background:color-mix(in srgb,var(--error) 6%,var(--canvas));display:flex;flex-wrap:wrap;align-items:center;gap:var(--sp-2);padding:9px 12px;border-radius:var(--r-md);overflow-wrap:anywhere}
.fc-bad button{margin-left:auto;background:none;border:none;color:inherit}
.fc-bad details{font-size:var(--fs-sm);width:100%}
.fc-area .fc-notes,.fc-area .fc-ok{margin-top:9px}
.fc-area .fc-ok{color:var(--success-text)}
.fc-results{padding-top:15px;font-size:var(--fs-sm)}
.fc-result{border-bottom:1px solid var(--hairline);padding:9px 0}
.fc-result{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:var(--sp-1) 8px;align-items:center}
.fc-result .fc-actions{grid-column:1 / -1}
.fc-result .fc-link{max-width:100%;color:var(--ink)}
.fc-result .fc-link svg{flex-shrink:0}
.fc-result small{display:block;margin-top:3px;font-variant-numeric:tabular-nums}
.fc-result .fc-actions{gap:var(--sp-1)}
.fc-result .btn{font-size:var(--fs-sm);margin-top:7px;padding:5px 9px;min-height:29px}
.fc-bottom{justify-content:flex-start;flex-wrap:wrap;gap:var(--sp-2)}
.fc-bottom .fc-actions{margin-left:auto}
.fc-folder{max-width:38%;min-width:0}
.fc-folder svg{flex:none}
.fc-overlay{position:absolute;inset:8px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:var(--sp-2);z-index:3;background:color-mix(in srgb,var(--canvas) 95%,transparent);color:var(--ink);font-size:var(--fs-lg);border:2px dashed var(--accent);border-radius:var(--r-lg)}
.fc-overlay,.fc-overlay>*{pointer-events:none}
@container formats (max-width:900px){
  .fc-area{padding:12px 14px;gap:var(--sp-2)}
  .fc-grid{grid-template-columns:minmax(184px,26fr) minmax(195px,38fr) minmax(230px,36fr);gap:var(--sp-2)}
  .fc-card:not(.fc-queue){padding:12px}
  .fc-queue header,.fc-queue-end{padding:10px}
  .fc-entry>svg{display:none}
  .fc-samples>div{padding:12px;gap:var(--sp-2)}
  .fc-area .btn{padding:6px 9px}
}
@container formats (max-width:720px){
  .fc-area{gap:var(--sp-2)}
  .fc-grid{display:flex;min-height:0}
  .fc-card{flex:1}
  .fc-grid:not([data-zone="queue"]) .fc-queue,.fc-grid:not([data-zone="detail"]) .fc-detail,.fc-grid:not([data-zone="settings"]) .fc-settings{display:none}
  .fc-zones{display:flex;gap:var(--sp-1);padding:3px;border-radius:var(--r-md);background:var(--surface-soft)}
  .fc-zones button{border:0;background:transparent;padding:5px 9px;color:var(--steel);font-weight:600;border-radius:var(--r-sm);flex:1}
  .fc-zones button[aria-pressed=true]{color:var(--ink);background:var(--canvas);box-shadow:0 1px 3px color-mix(in srgb,var(--ink) 12%,transparent)}
  .fc-samples{grid-template-columns:1fr;gap:var(--sp-1)}
  .fc-start{justify-content:flex-start}
  .fc-samples>div{padding:8px}
  .fc-bottom{gap:var(--sp-1);display:grid;grid-template-columns:minmax(60px,1fr) auto auto}
  .fc-folder{max-width:100%}
  .fc-area .btn{font-size:var(--fs-sm)}
  .fc-queue-end{display:flex;align-items:center;justify-content:space-between;gap:var(--sp-1)}
  .fc-queue-end select{max-width:56%;margin-top:0}
}
@container formats (max-width:510px){
  .fc-area{overflow:auto}
  .fc-grid{min-height:175px}
  .fc-bottom{display:flex}
  .fc-folder{max-width:50%}
  .fc-actions{gap:var(--sp-1)}
  .fc-result{display:block}
}
</style>
