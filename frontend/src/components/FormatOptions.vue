<script setup>
import {computed} from 'vue';
import {t} from '../core/i18n.js';
import {AUDIO_TYPES,VIDEO_TYPES,ARCHIVE_TYPES,PRESETS,EXT_LABELS,MESSAGES,validateQueue} from '../core/format-model.js';
import {useFormatStore} from '../stores/format.js';
import Icon from './Icon.vue';
import NumSlider from './NumSlider.vue';

const q=useFormatStore();
const row=computed(()=>q.active);
const info=computed(()=>row.value.info||{});
const formats=computed(()=>row.value.formats), p=computed(()=>row.value.params);
const type=computed(()=>info.value.kind);
const av=computed(()=>['video','audio'].includes(type.value));
const withVideo=computed(()=>type.value==='video'&&formats.value.some(f=>VIDEO_TYPES.includes(f)));
const withGif=computed(()=>type.value==='video'&&formats.value.includes('gif'));
const audio=computed(()=>av.value&&(formats.value.some(f=>AUDIO_TYPES.includes(f))||
  withVideo.value&&!p.value.mute&&(info.value.audio?.length||q.group==='mux')));
const transcode=computed(()=>!p.value.copy||formats.value.some(f=>AUDIO_TYPES.includes(f)||f==='gif'));
const image=computed(()=>type.value==='image'||type.value==='pdf');
const document=computed(()=>image.value&&formats.value.includes('pdf'));
const pack=computed(()=>formats.value.some(f=>ARCHIVE_TYPES.includes(f)));
const transform=computed(()=>formats.value.some(f=>!ARCHIVE_TYPES.includes(f)));
const rotations=[0,90,180,270];
const presets={small:'小体积',normal:'均衡',high:'高质量'};
const message=computed(()=>validateQueue(row.value,q.group,q.checked.length));
function preset(key) {
  if(q.busy)return;
  Object.assign(p.value,PRESETS[key],{preset:key});
  q.change(row.value);
}
function custom() {
  if(q.busy)return;
  p.value.preset='';
  q.change(row.value);
}
function title(fmt) {return EXT_LABELS[fmt]?t(EXT_LABELS[fmt]):fmt.toUpperCase();}
</script>
<template>
  <fieldset class="fc-options" :disabled="q.busy" :title="q.busy?t('处理中，设置已锁定'):''">
    <div class="fc-split"><b>{{t('输出设置')}}</b>
      <button v-if="!q.group && q.rows.length>1" class="fc-link" @click="$emit('apply',row)">{{t('应用到同类文件')}}</button>
    </div>
    <div class="fc-group">
      <div class="fc-split"><span>{{t('目标格式')}}</span><small>{{t('可多选')}}</small></div>
      <div class="fc-chips">
        <button v-for="fmt in q.targets(row)" :key="fmt" :data-format="fmt" :aria-pressed="formats.includes(fmt)" @click="q.toggleFormat(row,fmt)">{{title(fmt)}}</button>
      </div>
      <p v-if="audio && formats.some(f=>['mp3','m4a','ogg','aac','opus'].includes(f))">{{t('有损压缩，反复编码会降低音质。')}}</p>
      <p v-else-if="audio && formats.some(f=>['wav','flac'].includes(f))">{{t('无损封装无法恢复源文件中已丢失的细节。')}}</p>
      <p v-if="info.cover && !p.metadata">{{t('关闭元数据后，标题与封面将被移除。')}}</p>
      <p v-if="info.alpha && formats.some(f=>['jpg','bmp','pdf','gif'].includes(f))">{{t('透明区域会铺底，GIF 仅支持全透明或不透明。')}}</p>
      <p v-if="info.animated && transform">{{t(MESSAGES.firstFrame)}}</p>
      <p v-if="info.metadata && transform">{{t('图片导出时会清除定位和拍摄信息。')}}</p>
      <p v-if="type==='pdf'&&document">{{t(MESSAGES.pdfStatic)}}</p>
      <p v-if="withGif">{{t('GIF 不含音频，每段最长 90 秒。')}}</p>
      <p v-for="note in info.warnings" :key="note">{{t(MESSAGES[note]||note)}}</p>
    </div>
    <div class="fc-group" v-if="(av || image) && transform && transcode">
      <strong>{{t('质量预设')}}</strong>
      <div class="fc-chips quality">
        <button v-for="(label,key) in presets" :key="key" :aria-pressed="p.preset===key" @click="preset(key)">{{t(label)}}</button>
      </div>
    </div>
    <div class="fc-fields" @change="custom">
      <template v-if="av && transform">
        <label v-if="withVideo && !q.group" class="fc-tick"><input v-model="p.copy" type="checkbox">{{t('仅转封装，保留原编码')}}</label>
        <p v-if="p.copy">{{t('仅适用于编码兼容的视频容器。封装输出不应用裁切和滤镜。')}}</p>
        <div v-if="q.group!=='join' && transcode" class="fc-group">
          <strong>{{t('截取与分割')}} <small> / {{t('秒')}}</small></strong>
          <div class="fc-pair">
            <label>{{t('起点')}}<input v-model.number="p.start" data-fc-start type="number" min="0" step=".1"></label>
            <label>{{t('终点')}}<input v-model.number="p.end" data-fc-end type="number" min="0" step=".1" :max="info.duration||undefined"></label>
          </div>
          <label>{{t('每段时长')}}<input v-model.number="p.split" type="number" min="0" step=".2"></label>
          <p>{{t('终点为 0 时保留到结尾，每段时长为 0 时不分割。')}}</p>
        </div>
        <div class="fc-group" v-if="withVideo || withGif || audio">
          <strong>{{t('轨道与字幕')}}</strong>
          <label v-if="(withVideo||withGif)&&info.video.length">{{t('视频轨')}}
            <select v-model.number="p.videoTrack"><option v-for="(track,i) in info.video" :key="i" :value="i">{{i+1}} · {{track.codec}} · {{track.width}}×{{track.height}}</option></select>
          </label>
          <label v-if="audio && q.group!=='mux'">{{t('音频轨')}}
            <select v-model.number="p.audioTrack"><option v-for="(track,i) in info.audio" :key="i" :value="i">{{i+1}} · {{track.codec}} · {{track.channels}}</option></select>
          </label>
          <label v-if="withVideo && !['subtitle','join'].includes(q.group) && info.subs?.length">{{t('字幕轨')}}
            <select v-model.number="p.subtitleTrack"><option :value="-1">{{t('不保留')}}</option><option v-for="(track,i) in info.subs" :key="i" :value="i">{{i+1}} · {{track.codec}}</option></select>
          </label>
          <label class="fc-tick" v-if="withVideo && q.group!=='mux'"><input type="checkbox" v-model="p.mute">{{t('移除视频声音')}}</label>
          <label class="fc-tick"><input type="checkbox" v-model="p.metadata">{{t('尽量保留标签和封面')}}</label>
        </div>
        <details v-if="audio && transcode" class="fc-group" :open="type==='audio'">
          <summary>{{t('音频参数')}}</summary>
          <div class="fc-pair">
            <label>{{t('采样率')}}<select v-model.number="p.rate"><option :value="0">{{t('跟随源文件')}}</option>
              <option v-for="rate in [8000,16000,22050,24000,32000,44100,48000,88200,96000,192000]" :key="rate" :value="rate">{{rate}} Hz</option>
            </select></label>
            <label>{{t('声道')}}<select v-model.number="p.channels"><option :value="0">{{t('跟随源文件')}}</option><option :value="1">{{t('单声道')}}</option><option :value="2">{{t('立体声')}}</option></select></label>
            <label v-if="formats.some(f=>['wav','flac'].includes(f))">{{t('位深')}}<select v-model.number="p.depth"><option v-for="n in formats.includes('flac')?[16,24]:[16,24,32]" :key="n" :value="n">{{n}} bit</option></select></label>
            <label v-if="formats.some(f=>!['wav','flac'].includes(f))">{{t('音频码率')}}<select v-model.number="p.bitrate"><option v-for="n in [64,96,128,160,192,256,320]" :key="n" :value="n">{{n}} kbps</option></select></label>
            <label>{{t('响度归一')}}<select v-model.number="p.loudness"><option :value="0">{{t('关闭')}}</option><option v-for="n in [-14,-16,-18,-23]" :key="n" :value="n">{{n}} LUFS</option></select></label>
          </div>
          <label class="fc-tick" v-if="q.group!=='join'"><input v-model="p.denoise" type="checkbox">{{t('轻度降噪')}}</label>
        </details>
      </template>
      <div v-if="type==='pdf' && transform" class="fc-group">
        <label>{{t('页码与顺序')}}<input v-model="p.pages" data-fc-pages type="text" :placeholder="t('留空为全部，如 3,1-2')"></label>
        <label v-if="formats.some(f=>['png','jpg','webp'].includes(f))">{{t('栅格分辨率')}}<select v-model.number="p.dpi"><option v-for="dpi in [72,96,120,150,180,200,240,300,400,600]" :key="dpi" :value="dpi">{{dpi}} DPI</option></select></label>
        <label v-if="document && !q.group" class="fc-tick"><input type="checkbox" v-model="p.splitPages">{{t('每页单独保存为 PDF')}}</label>
        <p v-if="q.group==='merge'">{{t('该范围对每个 PDF 分别生效。')}}</p>
      </div>
      <div class="fc-group" v-if="(image && transform)||(withVideo&&!p.copy)||withGif">
        <strong>{{t('画面设置')}}</strong>
        <div class="fc-pair" v-if="type!=='pdf'">
          <label>{{t('最大宽度')}}<input v-model.number="p.width" type="number" min="0" :max="av?7680:32000"></label>
          <label>{{t('最大高度')}}<input v-model.number="p.height" type="number" min="0" :max="av?4320:32000"></label>
        </div>
        <p v-if="type!=='pdf'">{{t('尺寸填 0 时自动保持比例。')}}</p>
        <label>{{t('顺时针旋转')}}<select v-model.number="p.rotate"><option v-for="angle in rotations" :key="angle" :value="angle">{{angle}}°</option></select></label>
        <label v-if="type==='image' && document">{{t('纸张边距')}} · mm<input v-model.number="p.margin" type="number" min="0" max="40"></label>
        <div class="fc-range" v-if="image && formats.some(f=>['jpg','webp'].includes(f))"><span>{{t('图片质量')}}</span>
          <NumSlider v-model="p.quality" :min="1" :max="100" :step="1" :default-value="PRESETS.normal.quality"
            :aria-label="t('图片质量')" :disabled="q.busy" @update:model-value="custom"/>
        </div>
        <label v-if="image && formats.includes('webp')" class="fc-tick"><input type="checkbox" v-model="p.lossless">{{t('无损 WebP')}}</label>
        <label v-if="info.alpha && formats.some(f=>['jpg','bmp'].includes(f))">{{t('背景填充')}}<select v-model="p.background"><option value="white">{{t('白色')}}</option><option value="black">{{t('黑色')}}</option></select></label>
        <template v-if="av">
          <label>{{t('帧率')}}<input v-model.number="p.fps" type="number" min="0" :max="withGif?50:120"></label>
          <label class="fc-tick"><input v-model="p.cropEnabled" type="checkbox">{{t('旋转后裁剪')}}</label>
          <div class="fc-pair" v-if="p.cropEnabled">
            <label v-for="(name,i) in ['X','Y',t('宽度'),t('高度')]" :key="i">{{name}}<input type="number" v-model.number="p.crop[i]" min="0" max="16384"></label>
          </div>
        </template>
      </div>
      <details v-if="withVideo&&!p.copy" class="fc-group">
        <summary>{{t('视频编码')}}</summary>
        <label>{{t('目标体积')}} · MiB<input type="number" min="0" step=".1" v-model.number="p.targetMB"></label>
        <div class="fc-range" v-if="!p.targetMB"><span>{{t('压缩强度')}}</span>
          <NumSlider v-model="p.crf" :min="14" :max="40" :step="1" :default-value="PRESETS.normal.crf"
            :aria-label="t('压缩强度')" :disabled="q.busy" @update:model-value="custom"/>
        </div>
        <p v-else>{{t('按时长估算码率，实际体积可能变化。')}}</p>
        <label v-if="formats.some(f=>['mp4','mkv','mov'].includes(f))">{{t('编码设备')}}<select v-model="p.hardware">
          <option value="cpu">CPU</option><option v-for="hw in info.hardware" :key="hw" :value="hw">{{hw}}</option></select>
        </label>
        <p v-if="p.hardware!=='cpu'">{{t('设备不可用时自动改用 CPU。')}}</p>
      </details>
      <div v-if="pack" class="fc-group">
        <div class="fc-range"><span>{{t('压缩等级')}}</span>
          <NumSlider v-model="p.level" :min="0" :max="formats.includes('7z')?6:9" :step="1" :default-value="PRESETS.normal.level"
            :aria-label="t('压缩等级')" :disabled="q.busy" @update:model-value="custom"/>
        </div>
        <label>{{t('分卷大小')}} · MiB<input type="number" v-model.number="p.volumeMB" min="0" max="2048"></label>
        <p>{{t('填 0 保存单个压缩包。分卷解压时请选齐全部文件。')}}</p>
      </div>
      <p v-if="formats.includes('unpack')">{{t(MESSAGES.unpackLimit)}}</p>
    </div>
    <div v-if="message" class="fc-bad" role="alert"><Icon name="warn"/>{{t(MESSAGES[message])}}</div>
  </fieldset>
</template>

<style scoped>
.fc-options{margin:0;min-width:0;padding:0;border:0}
.fc-group{margin:14px 0 0;padding-top:13px;border-top:1px solid var(--hairline)}
.fc-range,.fc-fields label{display:flex;flex-direction:column;gap:var(--sp-1);min-width:0;font-size:var(--fs-sm);font-weight:500;color:var(--slate);margin-top:10px}
.fc-fields strong,.fc-fields summary{font-weight:650}
.fc-fields summary{cursor:pointer}
.fc-fields .fc-tick{flex-direction:row;align-items:center;cursor:pointer;color:var(--ink)}
.fc-fields input:not([type=checkbox],[type=range]),.fc-fields select{
  width:100%;min-width:0;padding:6px 8px;font-size:var(--fs-sm);font-weight:500;color:var(--ink);border:1px solid var(--hairline);
  background:var(--canvas);border-radius:var(--r-sm);height:33px}
.fc-fields input{accent-color:var(--accent)}
.fc-fields input[type=range]{width:100%;padding:0}
.fc-fields input[type=checkbox]{width:15px;height:15px;margin:0}
.fc-options p{font-size:var(--fs-sm);line-height:1.55;color:var(--steel);margin:8px 0 0}
.fc-options small{color:var(--steel);font-weight:500}
.fc-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:var(--sp-2)}
.fc-chips{display:flex;flex-wrap:wrap;gap:var(--sp-1);margin-top:8px}
.fc-chips button{padding:5px 9px;border-radius:var(--r-sm);border:1px solid var(--hairline);font-size:var(--fs-sm);background:transparent;color:var(--slate);font-weight:600}
.fc-chips button[aria-pressed=true]{background:color-mix(in srgb,var(--accent) 10%,var(--canvas));color:var(--ink);border-color:var(--accent)}
.quality button{flex:1}
.fc-options button:not(:disabled):hover{border-color:var(--accent);color:var(--ink)}
.fc-options:disabled{opacity:.7}
</style>
