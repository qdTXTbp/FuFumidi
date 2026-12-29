<script setup>
import { productionNames, projectionNames, qualityNames, enhanced } from '../../core/rhythm/show-clock.js';
import { ref,computed,watch,nextTick,onMounted,onBeforeUnmount } from 'vue';
import Icon from '../Icon.vue';
import RhythmDevices from './RhythmDevices.vue';
import RhythmTapSound from './RhythmTapSound.vue';
import RhythmDialog from './RhythmDialog.vue';
import RhythmOption from './RhythmOption.vue';
import RhythmModifier from './RhythmModifier.vue';
import { RHYTHM_SETTINGS } from '../../core/palette.js';
import { t } from '../../core/i18n.js';
import { errorText } from '../../core/rhythm/labels.js';
import { keyName, canBind, remapKeys, KEY_PRESETS } from '../../core/rhythm/input.js';
import { keyPreview } from '../../core/rhythm/key-preview.js';
import { feedbackLevel } from '../../core/rhythm/feedback.js';
import { modifiers, modifierFlags, applyModifiers, NOTE_WINDOWS } from '../../core/rhythm/performance-options.js';

const props=defineProps({r:{type:Object,required:true}});
const emit=defineEmits(['close']);
const r=props.r;
const ink=Object.fromEntries(Object.entries(RHYTHM_SETTINGS).map(([k,v])=>['--co-'+k,v]));
const tabs=computed(()=>({basic:t('基础'),mods:t('特化'),keys:t('按键'),editor:t('作谱')}));
const positions=computed(()=>[t('一号键位'),t('二号键位'),t('三号键位'),t('四号键位'),t('五号键位'),t('六号键位')]);
const instruments=computed(()=>({song:t('基于乐曲'),piano:t('钢琴'),musicbox:t('八音盒'),guitar:t('吉他'),strings:t('弦乐'),flute:t('长笛')}));
const sheet=ref(null),content=ref(null);
const tabIcons={basic:'sliders',mods:'spark',keys:'kbd',editor:'edit'};
const compactNavigation=window.matchMedia('(max-width:735px)');
const horizontal=ref(compactNavigation.matches);
function orientTabs(event){horizontal.value=event.matches;}
const page=computed(()=>Object.hasOwn(tabs.value,r.settingsPage)?r.settingsPage:'basic');
const devices=ref(false),help=ref(false),sfx=ref(false),pendingExit=ref(''),warning=ref('');
const auxiliary=computed(()=>!!(devices.value||help.value||sfx.value||pendingExit.value));
const sounds=keyPreview(r,e=>{warning.value=errorText(e);});
const effectNames=computed(()=>({
  hit:t('命中音'),hold:t('长按音'),tail:t('松键音'),combo:t('连击提示'),wrong:t('失误提示'),break:t('断连提示')
}));
const quiet=ref(false);
function previewCue(kind){
  quiet.value=!r.o.volume||!feedbackLevel(r.feel,kind);
  if(quiet.value){sounds.stop();return;}
  sounds.play(0,kind);
}
watch(()=>[r.feel.fxEnabled,r.o.volume,r.feel.key,...Object.keys(effectNames.value).map(k=>r.feel[k])],
  ()=>{quiet.value=false;sounds.stop();},{flush:'sync'});
const pending=ref(modifiers(r.o)),saved=ref(false);
const changed=computed(()=>modifierFlags(r.o).join('/')!==modifierFlags(pending.value).join('/'));
const lanes=6;
const pressed=ref(new Set()),binding=ref(-1);
const bindings=computed(()=>r.sixKeys);
const presets=computed(()=>KEY_PRESETS[lanes]);
const matches=keys=>keys.every((k,i)=>k===bindings.value[i]);
function setKeys(keys){
  if(r.o.duet&&keys.some(k=>r.partnerKeys.includes(k))){
    warning.value=t('键位与另一位玩家重复');return;
  }
  r.sixKeys=keys.slice();
  cancelBinding();
}
function cancelBinding(){
  pressed.value.clear();binding.value=-1;warning.value='';
}
function keyHandler(e){
  if(page.value!=='keys'||auxiliary.value||e.isComposing)return;
  const down=e.type==='keydown',code=e.code;
  if(binding.value>=0&&down){
    if(code==='Tab'){cancelBinding();return;}
    e.preventDefault();e.stopPropagation();
    if(code==='Escape'){cancelBinding();return;}
    if(e.repeat)return;
    if(e.ctrlKey||e.altKey||e.metaKey||!canBind(code)){
      warning.value=t('使用字母、数字、方向键或常用标点');return;
    }
    const slot=binding.value,next=remapKeys(bindings.value,slot,code);
    if(next)setKeys(next);
    if(binding.value<0)sounds.play(slot);
    return;
  }
  if(!down){pressed.value.delete(code);return;}
  if(e.ctrlKey||e.altKey||e.metaKey||!bindings.value.includes(code))return;
  // An arrow bound to a lane must not trap keyboard navigation in the tabs.
  if(code.startsWith('Arrow')&&e.target.closest?.('[role="tablist"]'))return;
  e.stopPropagation();e.preventDefault();
  if(e.repeat)return;
  pressed.value.add(code);
  sounds.play(bindings.value.indexOf(code));
}
function bind(i){
  const prior=binding.value;
  cancelBinding();
  if(prior!==i)binding.value=i;
}
function setMode(mode){
  pending.value.noteMode=pending.value.noteMode===mode?'':mode;
  saved.value=false;
}
function toggle(k){
  pending.value[k]=!pending.value[k];
  saved.value=false;
}
function commit(){
  applyModifiers(r.o,pending.value);
  r.remember();
  saved.value=true;
}
// Chromium can group stacked native dialogs opened without an intervening
// pointer gesture. Let Esc close only the focused leaf, even for keyboard users.
function escape(e){
  if(e.key!=='Escape'||e.defaultPrevented||e.isComposing)return;
  // Upload and preview buttons may briefly lose focus while decoding.
  const top=e.target.closest?.('dialog[open]')||
    (auxiliary.value?document.querySelector('dialog.rh-dialog[open]'):sheet.value);
  if(!top||top!==sheet.value&&!auxiliary.value)return;
  e.preventDefault();e.stopPropagation();
  if(top===sheet.value)cancel();
  else top.requestClose();
}
function cancel(){
  // An Esc inside an auxiliary dialog must not also dismiss the sheet.
  if(auxiliary.value)return;
  if(binding.value>=0){cancelBinding();return;}
  exit();
}
function exit(next='close'){
  if(changed.value){pendingExit.value=next;return;}
  finish(next);
}
function finish(next){
  pendingExit.value='';
  emit('close');
  if(next!=='close')r.setTab(next);
}
function navigate(e){
  const keys=Object.keys(tabs.value),i=keys.indexOf(page.value);
  const selection={ArrowUp:(i+3)%4,ArrowDown:(i+1)%4,ArrowLeft:(i+3)%4,ArrowRight:(i+1)%4,Home:0,End:3}[e.key];
  if(selection==null)return;
  e.preventDefault();r.settingsPage=keys[selection];
}
function focusPage(){
  nextTick(()=>sheet.value?.querySelector('[aria-selected="true"]')?.focus({preventScroll:true}));
}
watch(page,()=>{
  cancelBinding();sounds.stop();focusPage();
  if(content.value)content.value.scrollTop=0;
  help.value=false;
});

watch(auxiliary,open=>{if(open){cancelBinding();sounds.stop();}});
onMounted(()=>{
  r.stopListening();
  sheet.value.showModal();
  focusPage();
  compactNavigation.addEventListener('change',orientTabs);
  document.addEventListener('keydown',escape);
  window.addEventListener('blur',cancelBinding);
  for(const kind of ['keydown','keyup'])window.addEventListener(kind,keyHandler,true);
});
onBeforeUnmount(()=>{
  compactNavigation.removeEventListener('change',orientTabs);
  document.removeEventListener('keydown',escape);
  window.removeEventListener('blur',cancelBinding);
  for(const kind of ['keydown','keyup'])window.removeEventListener(kind,keyHandler,true);
  sheet.value?.close();sounds.stop();
});
</script>
<template>
  <Teleport to="body">
    <dialog ref="sheet" data-rhythm-stage :aria-label="t('演奏设置')" :style="ink"
      class="co-sheet" :class="{quiet:r.o.reduceMotion}" @cancel.prevent="cancel">
      <header>
        <h1><Icon name="gear" :size="24"/>{{t('设置')}}</h1>
        <button v-if="page==='mods'" class="co-help" @click="help=true" :aria-label="t('特化说明')">?</button>
        <button class="co-close" @click="exit()" :aria-label="t('关闭')" data-settings-close>
          <Icon name="close" :size="20"/>
        </button>
      </header>
      <div class="co-body">
        <nav role="tablist" :aria-label="t('设置')" :aria-orientation="horizontal?'horizontal':'vertical'" @keydown="navigate">
          <button v-for="(name,id) in tabs" :key="id" role="tab"
            :aria-selected="page===id" :id="'co-tab-'+id" :tabindex="page===id?0:-1"
            aria-controls="co-page" @click="r.settingsPage=id">
            <Icon class="co-tab-icon" :name="tabIcons[id]"/><span class="co-title">{{name}}</span>
            <i v-if="id==='mods'&&changed"></i>
            <svg v-if="page===id" aria-hidden="true" class="co-meter" viewBox="0 0 32 24" stroke="currentColor" stroke-width="2.8" stroke-linecap="round">
              <path v-for="(v,n) in [3,7,4,10,6,2]" :key="n" :d="'M'+(3+5*n)+' '+(12-v)+'v'+(v*2)" :style="{'--co-delay':n*30+'ms'}"/>
            </svg>
          </button>
        </nav>
        <div id="co-page" class="co-page" :data-page="page" role="tabpanel" :aria-labelledby="'co-tab-'+page">
          <div class="co-scroll" ref="content">
            <section v-if="page==='basic'" class="co-basic">
              <h2><Icon name="palette"/>{{t('演奏界面')}}</h2>
              <RhythmOption :title="t('界面样式')" :text="t('前往设置')" data-setting="themes" @action="exit('themes')"/>
              <RhythmOption :title="t('基于乐曲自动推荐谱面主题')" type="toggle" data-setting="recommend" v-model="r.performance.recommend"/>
              <p>{{t('单曲主题优先。开启后，未指定主题的乐曲将使用推荐样式。')}}</p>
              <h2 class="co-sound-title"><Icon name="volume"/>{{t('音乐设置')}}
                <button class="co-sfx" data-setting="tapSfx" @click="sfx=true"><Icon name="music"/>{{t('本地音效')}} <Icon name="forward"/></button>
              </h2>
              <RhythmOption :title="t('音乐音量')" type="range" data-setting="backing" v-model="r.feel.backing"/>
              <h2><Icon name="music"/>{{t('乐器设置')}}</h2>
              <RhythmOption :title="t('使用乐器')" type="choice" data-setting="instrument"
                v-model="r.feel.instrument" :choices="instruments" @preview="sounds.play()"/>
              <RhythmOption :title="t('演奏乐器')" type="range" data-setting="player" v-model="r.feel.player"/>
              <RhythmOption :title="t('按键与判定音效')" type="toggle" data-setting="fxEnabled" v-model="r.feel.fxEnabled"/>
              <RhythmOption :title="t('按键音量')" type="range" data-setting="key" v-model="r.feel.key" @preview="previewCue('key')"/>
              <details class="co-feedback" data-fx-mixer @toggle="quiet=false">
                <summary>{{t('判定混音')}}</summary>
                <div v-for="(name,kind) in effectNames" :key="kind" class="co-bus" :class="{trim: !['hit','wrong'].includes(kind)}">
                  <RhythmOption :title="name" type="range" :data-setting="kind" v-model="r.feel[kind]" @preview="previewCue(kind)"/>
                  <button class="co-sfx" :data-preview-cue="kind" :aria-label="t('试听')+' · '+name"
                    :title="t('试听')+' · '+name" @click="previewCue(kind)"><Icon name="play" :size="16"/></button>
                </div>
              </details>
              <p role="status" v-if="quiet">{{t('已静音，调整音量后可试听。')}}</p>
              <h2><Icon name="metro"/>{{t('曲谱校准')}}</h2>
              <RhythmOption :title="t('校准值')" type="step" data-setting="offset" :modelValue="r.o.offset" :min="-500" :max="500" unit="ms" @update:model-value="r.calibrate"/>
              <RhythmOption :title="t('延迟校准')" :text="t('前往校准')" data-setting="calibration" @action="devices=true"/>
              <RhythmOption :title="t('低延迟模式')" type="toggle" data-setting="lowLatency" v-model="r.feel.lowLatency"/>
              <p>{{t('声音断续时可关闭低延迟模式。每种模式分别保存校准值。')}}</p>
              <h2><Icon name="viz"/>{{t('舞台演出')}}</h2>
              <RhythmOption :title="t('演出风格')" type="choice" data-setting="production" v-model="r.feel.production" :choices="productionNames(t)"/>
              <template v-if="enhanced(r.feel)">
                <RhythmOption :title="t('轨道布局')" type="choice" data-setting="projection" v-model="r.feel.projection" :choices="projectionNames(t)"/>
                <RhythmOption :title="t('演出画质')" type="choice" data-setting="quality" v-model="r.feel.quality" :choices="qualityNames(t)"/>
                <RhythmOption :title="t('轨道间距')" type="step" data-setting="gap" :model-value="Math.round(100*r.feel.gap)" @update:model-value="r.feel.gap=$event/100" :min="2" :max="32" :step="1" unit="%"/>
                <RhythmOption :title="t('减少闪烁')" type="toggle" :model-value="!r.feel.flash" @update:model-value="r.feel.flash=!$event"/>
                <RhythmOption :title="t('高对比')" type="toggle" v-model="r.feel.contrast"/>
              </template>
              <RhythmOption :title="t('显示帧率与帧耗时')" type="toggle" data-setting="diagnostics" v-model="r.feel.diagnostics"/>
              <h2><Icon name="viz"/>{{t('音符下落速度')}}</h2>
              <RhythmOption :title="t('速度设置')" type="step" data-setting="speed" v-model="r.feel.speed" :min=".5" :max="2.6" :step=".05" unit="×"/>
              <h2><Icon name="sliders"/>{{t('更多设置')}}</h2>
              <RhythmOption :title="t('输入设备与混音')" :text="t('前往设置')" data-setting="devices" @action="devices=true"/>
            </section>
            <section v-else-if="page==='mods'" class="co-modifiers">
              <h2>{{t('降低难度')}}</h2>
              <div class="co-grid">
                <RhythmModifier kind="easy" :name="t('简易音符')" :detail="t('音符尺寸变大，判定时间更宽松。')"
                  :selected="pending.noteMode==='easy'" :alternative="pending.noteMode==='hard'" @select="setMode('easy')"/>
              </div>
              <h2>{{t('提升难度')}}</h2>
              <div class="co-grid">
                <RhythmModifier kind="hard" :name="t('困难音符')" :detail="t('音符变小，判定更严格，长按需准时松开。')"
                  :selected="pending.noteMode==='hard'" :alternative="pending.noteMode==='easy'" @select="setMode('hard')"/>
                <RhythmModifier kind="noMiss" :name="t('不容差错')" :detail="t('错过任意音符，演奏立即结束。')"
                  :selected="pending.noMiss" @select="toggle('noMiss')"/>
                <RhythmModifier kind="veil" :name="t('谱面干扰')" :detail="t('部分下落音轨将被遮挡。')"
                  :selected="pending.veil" @select="toggle('veil')"/>
              </div>
            </section>
            <section v-else-if="page==='keys'" class="co-controls">
              <div class="co-monitor" :aria-label="t('按键预览')" role="group">
                <div class="co-string"></div>
                <div class="co-keybed">
                  <button v-for="(key,i) in bindings" :key="i" class="co-tone" @click="bind(i)"
                    :class="{lit:pressed.has(key),picking:binding===i}" :aria-label="positions[i]+' '+keyName(key)">
                    <span class="co-pearl"></span>
                    <kbd>{{binding===i?'…':keyName(key)}}</kbd>
                  </button>
                </div>
                <span role="status" class="co-prompt">{{warning||(binding>=0?t('请按新键，按 Esc 取消'):'')}}</span>
              </div>
              <div class="co-access">
                <h2>{{t('键位设置')}}</h2>
                <div class="co-presets" role="group" :aria-label="t('键位预设')">
                  <button v-for="(keys,i) in presets" :key="i" :aria-pressed="matches(keys)" :data-key-preset="i" @click="setKeys(keys)">
                    {{keys.slice(0,lanes/2).map(keyName).join('')}} {{keys.slice(lanes/2).map(keyName).join('')}}
                  </button>
                </div>
              </div>
              <RhythmOption v-for="(key,i) in bindings" :key="i" type="key" :title="positions[i]" :text="keyName(key)"
                :lit="pressed.has(key)" :active="binding===i" :data-bind="i" @action="bind(i)"/>
              <div class="co-keytools">
                <p>{{t('点击键位后按新键，重复的按键会自动交换。')}}</p>
                <button class="co-link" data-setting="rollover" @click="devices=true">{{t('设备与多键检测')}} <Icon name="forward"/></button>
              </div>
            </section>
            <section v-else class="co-creation">
              <RhythmOption :title="t('自动保存开关')" type="toggle" data-setting="autoSave" v-model="r.performance.autoSave"/>
              <p v-if="!r.performance.autoSave">{{t('修改只保留到本次运行结束。请按 Ctrl+S 保存。')}}</p>
              <RhythmOption :title="t('创作曲谱时可听见按键音')" type="toggle" data-setting="editorSound"
                v-model="r.performance.editorSound" @action="r.performance.editorSound&&sounds.play()"/>
            </section>
            <p class="co-warning" v-if="warning&&page!=='keys'" role="alert">{{warning}}</p>
          </div>
          <footer v-if="page==='mods'">
            <button data-mod-reset @click="pending={};saved=false"><i><Icon name="refresh"/></i>{{t('恢复默认')}}</button>
            <button data-mod-save @click="commit" :disabled="!changed"><i><Icon v-if="saved&&!changed" name="check"/><span v-else></span></i>
              <span aria-live="polite">{{saved&&!changed?t('已保存'):t('保存')}}</span>
            </button>
          </footer>
        </div>
      </div>
    </dialog>
  </Teleport>
  <RhythmDevices v-if="devices" @close="devices=false"/>
  <RhythmTapSound v-if="sfx" :r="r" @close="sfx=false"/>
  <RhythmDialog v-if="pendingExit" :title="t('特化设置尚未保存')" @close="pendingExit=''">
    <p>{{t('离开前要保存这些特化设置吗？')}}</p>
    <div class="rh-row">
      <button class="rh-btn text" @click="finish(pendingExit)">{{t('放弃更改')}}</button>
      <button class="rh-btn rh-push" @click="pendingExit=''">{{t('继续编辑')}}</button>
      <button class="rh-btn primary" @click="commit();finish(pendingExit)">{{t('保存并离开')}}</button>
    </div>
  </RhythmDialog>
  <RhythmDialog v-if="help" :title="t('特化说明')" @close="help=false">
    <p>{{t('简易与困难只能开启一种。再次点击已选项即可恢复标准判定。')}}</p>
    <table class="co-table">
      <thead><tr>
        <th>{{t('判定范围')}}</th><th>{{t('完美')}}</th><th>{{t('良好')}}</th><th>{{t('错失')}}</th>
      </tr></thead>
      <tbody>
        <tr v-for="(name,mode) in {easy:t('简易音符'),standard:t('标准'),hard:t('困难音符')}" :key="mode">
          <th>{{name}}</th>
          <td>≤ {{NOTE_WINDOWS[mode][0]}} ms</td>
          <td>{{NOTE_WINDOWS[mode][0]+1}}–{{NOTE_WINDOWS[mode][2]}} ms</td>
          <td>&gt; {{NOTE_WINDOWS[mode][2]}} ms</td>
        </tr>
      </tbody>
    </table>
    <p>{{t('困难长按取按下与松开中较低的判定。每组特化设置的成绩分别记录。')}}</p>
    <p>{{t('开启不容差错后，首次错过会结束本次演奏，成绩计入练习。')}}</p>
  </RhythmDialog>
</template>
<style scoped>
.co-sheet {
  --co-header:clamp(64px,8.2dvh,88px);
  --co-muted:color-mix(in srgb,var(--co-paper) 76%,transparent);
  --co-dim:color-mix(in srgb,var(--co-snow) 12%,transparent);
  --co-shadow:color-mix(in srgb,var(--co-black) 34%,transparent);
  --co-halo:color-mix(in srgb,var(--co-snow) 48%,transparent);
  position:fixed;inset:0;isolation:isolate;margin:0;width:100vw;height:100dvh;max-width:none;max-height:none;
  padding:0;border:none;overflow:hidden;user-select:none;color-scheme:light;
  font:540 clamp(var(--fs-md),min(1.1vw,1.95dvh),var(--fs-xl))/1.35 var(--font-ui);
  color:var(--co-snow);background:
    radial-gradient(ellipse at 3% 10%,color-mix(in srgb,var(--co-night) 32%,transparent),transparent 40%),
    radial-gradient(ellipse at 60% 77%,color-mix(in srgb,var(--co-ink) 16%,transparent),transparent 46%),
    linear-gradient(178deg,var(--co-night),color-mix(in srgb,var(--co-night) 74%,var(--co-sky)) 29%,var(--co-sky) 96%);
  font-variant-numeric:tabular-nums;
}
.co-sheet[open]{display:grid;grid-template-rows:var(--co-header) minmax(0,1fr);}
.co-sheet::backdrop {background:var(--co-night);}
.co-sheet :deep(*){box-sizing:border-box;corner-shape:round;}
.co-sheet :deep(button),.co-sheet :deep(input),.co-sheet :deep(select) {-webkit-app-region:no-drag;}
.co-sheet :is(h1,h2,p){margin:0;}
.co-sheet :where(header,nav,footer,.co-presets,.co-monitor,.co-keytools) button{
  font:inherit;color:inherit;padding:0;cursor:pointer;background:none;border:0;
}
.co-sheet button:focus-visible{outline:.12em solid var(--co-paper);outline-offset:.1em;}
.co-sheet header,.co-sheet h1,.co-basic h2 {display:flex;align-items:center;}
.co-sheet header {padding-inline:clamp(18px,3.5vw,82px);background:var(--hall-glass);border-bottom:1px solid var(--hairline);-webkit-app-region:drag;}
.co-sheet h1 {font-size:1.25em;color:var(--ink);margin-inline-end:auto;gap:var(--sp-3);}
.co-sheet h1 svg,.co-basic h2>svg {color:var(--hall-link);}
.co-sheet header .co-close,.co-sheet header .co-help {
  width:2.35em;height:2.35em;min-width:34px;min-height:34px;display:grid;place-items:center;
  transition:background-color .15s,transform .15s;
}
.co-sheet header .co-help {margin-inline-end:var(--sp-3);}
.co-sheet header button:is(.co-close,.co-help):active {transform:scale(.95);}
.co-body {
  display:grid;grid-template-columns:clamp(195px,21vw,360px) minmax(0,1fr);
  padding:clamp(18px,3.4vh,46px) clamp(24px,4vw,120px) var(--sp-4) clamp(18px,3.5vw,82px);
  column-gap:clamp(20px,3.2vw,80px);min-width:0;min-height:0;
}
.co-sheet nav {min-width:0;overflow:auto;scrollbar-width:thin;padding:var(--sp-1) var(--sp-4) var(--sp-1) var(--sp-1);border-inline-end:1px solid var(--hairline);}
.co-sheet nav button {
  display:flex;position:relative;align-items:center;text-align:left;width:100%;min-height:3.3em;
  color:var(--hall-muted);padding:var(--sp-2) var(--sp-4);gap:var(--sp-3);overflow-wrap:anywhere;
  border-radius:var(--r-md);transition:background-color .18s,box-shadow .18s;
}
.co-sheet nav button+button {margin-top:var(--sp-2);}
.co-sheet nav button:hover {background:var(--surface-soft);}
.co-sheet nav button[aria-selected=true] {box-shadow:inset 0 0 0 1px var(--hall-rim);background:var(--hall-wash);}
.co-sheet nav button[aria-selected=true]::before {content:'';position:absolute;left:0;top:25%;height:50%;width:3px;background:var(--accent);border-radius:var(--r-pill);}
.co-title {font-size:1.1em;line-height:1.3;font-weight:630;}
.co-tab-icon {flex:none;width:1.38em;height:1.38em;}
.co-sheet nav i {position:absolute;top:.52em;right:.5em;width:.34em;height:.34em;border-radius:50%;background:var(--accent);}
.co-meter {flex:none;width:1.85em;margin-inline-start:auto;color:var(--hall-link);}
.co-meter path {transform-origin:center;}
.co-page {display:flex;flex-direction:column;min-height:0;min-width:0;}
.co-scroll {flex:1;padding:var(--sp-1) var(--sp-4) var(--sp-3) var(--sp-1);overflow:auto;overscroll-behavior:contain;min-width:0;scrollbar-color:var(--border-strong) transparent;scrollbar-width:thin;}
.co-sheet h2 {font-size:1.12em;line-height:1.35;margin:0 0 .6em;letter-spacing:.012em;gap:var(--sp-2);}
.co-basic h2>svg {width:1.1em;height:1.1em;}
.co-sheet h2:not(:first-child) {margin-top:1.28em;}
.co-sheet p {font-size:.91em;line-height:1.52;color:var(--hall-muted);overflow-wrap:anywhere;}
.co-sheet p:not(:first-child) {margin-top:.56em;}
.co-sheet section>.co-row:not(:first-child)+.co-row,.co-creation>.co-row+.co-row,.co-creation p+.co-row {margin-top:.46em;}
.co-sheet .co-warning {color:var(--co-yellow);}
.co-sound-title .co-sfx {margin-inline-start:auto;min-height:32px;}
.co-sfx {display:flex;align-items:center;gap:.35em;background:var(--co-dim);color:var(--co-snow);
  border:1px solid var(--co-halo);border-radius:var(--r-pill);padding:.14em .66em;
  font:inherit;font-size:.75em;line-height:1.28;cursor:pointer;}
.co-sfx svg{width:1em;height:1em;}
.co-sfx:hover{color:var(--co-ink);background:var(--co-paper);}
.co-feedback{margin-block:.55em;color:var(--ink);}
.co-feedback summary{cursor:pointer;color:var(--hall-link);font-weight:650;padding:.44em .7em;}
.co-bus{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:var(--sp-2);margin-block:.42em;}
.co-bus.trim{border-inline-start:2px solid var(--hall-rim);padding-inline-start:.72em;margin-inline-start:.7em;}
.co-bus button.co-sfx{display:grid;place-items:center;padding:0;aspect-ratio:1;width:2.5em;}
.co-grid {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.4em;}
.co-sheet footer {
  display:flex;align-items:center;justify-content:flex-end;margin:0 1vw 0 0;
  padding:.62em .21em .04em;gap:1.6em;
}
.co-sheet footer button {position:relative;display:flex;align-items:center;justify-content:center;cursor:pointer;
  width:max(24%,11em);min-height:2.36em;padding:.36em 1.36em .36em 2.6em;border-radius:var(--r-pill);
  font-size:1.1em;line-height:1.3;background:var(--co-paper);color:var(--co-slate);box-shadow:0 .06em .24em var(--co-shadow);
  transition:transform .16s,background-color .16s;}
.co-sheet footer button:not(:disabled):hover{background:var(--co-snow);transform:translateY(-.06em);}
.co-sheet footer button:disabled{color:var(--hall-muted);cursor:default;opacity:.7;box-shadow:none;background:var(--surface-soft);}
.co-sheet footer i {position:absolute;left:.4em;display:grid;place-items:center;border-radius:50%;
  background-color:var(--hall-wash);color:var(--hall-link);width:1.56em;height:1.56em;}
.co-sheet[data-rhythm-stage] footer button[data-mod-save]:enabled {background:var(--accent);color:var(--on-accent);}
.co-sheet footer svg {width:.9em;height:.9em;stroke-width:2.5;}
.co-sheet footer i span {display:block;width:.75em;height:.75em;border:.1em solid var(--co-yellow);border-radius:50%;}
.co-sheet .co-monitor {
  position:relative;display:flex;align-items:center;justify-content:center;
  width:100%;height:max(8.72em,17.4dvh);margin:.2em 0 1.15em;
  background:linear-gradient(100deg,var(--surface),var(--hall-wash),var(--surface));
  border-radius:var(--r-md);border:1px solid var(--hall-rim);overflow:hidden;
}
.co-string {position:absolute;top:41%;height:2px;width:100%;
  background:linear-gradient(90deg,transparent,var(--hall-link) 28% 72%,transparent);}
.co-keybed {position:absolute;inset:0 24%;display:flex;}
.co-sheet .co-tone {position:relative;display:flex;align-items:center;flex-direction:column;justify-content:center;flex:1;}
.co-tone kbd,.co-tone .co-pearl {position:absolute;top:41%;display:grid;place-items:center;}
.co-tone kbd {
  top:67%;transform:translateY(-50%);font:700 1.12em/1.35 var(--mono);
  min-width:1.85em;padding:.12em .25em;background-color:var(--surface);color:var(--ink);
  box-shadow:inset 0 -2px 0 var(--hairline);border:1px solid var(--hall-rim);
  border-radius:var(--r-sm);transition:transform .12s,background-color .12s;
}
.co-tone .co-pearl {
  transform:translateY(-50%);width:1.04em;height:1.04em;border:2px solid var(--accent);
  border-radius:50%;background:var(--surface);
  box-shadow:0 0 0 .28em var(--hall-wash),0 0 0 .34em var(--hall-rim);
  transition:transform .15s,background-color .12s;
}
.co-tone:is(:hover,.lit,.picking) .co-pearl {
  transform:translateY(-50%) scale(1.28);
  background:var(--accent);box-shadow:0 0 .65em var(--hall-rim),0 0 0 .26em var(--hall-rim);
}
.co-tone:is(.lit,.picking) kbd {background-color:var(--accent);color:var(--on-accent);transform:translateY(-42%);}
.co-sheet .co-tone:focus-visible {outline-offset:-3px;}
.co-tone.lit :is(kbd,.co-pearl) {transition:none;}
.co-prompt {position:absolute;top:8%;left:1em;right:1em;line-height:1.2;color:var(--ink);font-size:.86em;
  font-weight:550;pointer-events:none;text-align:center;}
.co-sheet .co-access,.co-presets,.co-keytools{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:.44em;}
.co-sheet .co-access {margin-bottom:.45em;}
.co-sheet .co-access h2 {margin:0;}
.co-sheet .co-presets button{
  min-height:34px;min-width:3.4em;border-radius:var(--r-md);font-size:.88em;background:var(--co-dim);
  padding:.28em .82em;line-height:1.25;
}
.co-presets i{width:1px;height:1em;background:var(--co-dim);}
.co-sheet .co-presets button:hover {box-shadow:0 0 0 .1em var(--co-gold);}
.co-sheet .co-presets button[aria-pressed=true]{background:var(--hall-wash);color:var(--hall-link);box-shadow:inset 0 0 0 1px var(--hall-rim);}
.co-keytools{margin-top:.79em;}
.co-sheet .co-keytools button {
  display:flex;align-items:center;gap:.17em;color:var(--hall-link);min-height:36px;
  font-size:.89em;padding:.28em .36em;line-height:1.25;border-radius:var(--r-sm);
}
.co-sheet .co-keytools button:hover {background-color:var(--co-dim);}
.co-keytools svg{width:1.12em;height:1.12em;}
.co-table {font-variant-numeric:tabular-nums;text-align:center;border-collapse:collapse;}
.co-table :is(th,td){padding:.4em .2em;border-bottom:1px solid var(--hairline);}
@media(max-width:980px){
  .co-body {grid-template-columns:172px minmax(0,1fr);padding-inline:var(--sp-4);column-gap:var(--sp-4);}
  .co-sheet nav button {gap:var(--sp-2);padding-inline:var(--sp-3);}
  .co-title {font-size:1.04em;}
  .co-keybed{inset:0 19%;}
}
@media(max-width:860px){.co-grid {grid-template-columns:1fr;}.co-sheet footer {gap:.62em;}}
@media(max-width:735px){
  .co-sheet {--co-header:4em;}
  .co-sheet header{padding-inline:4vw;}
  .co-body {display:flex;flex-direction:column;min-height:0;padding:var(--sp-3) 3vw;}
  .co-page {flex:auto;}
  .co-sheet nav {display:flex;flex:none;padding:var(--sp-1) var(--sp-1) var(--sp-3);border-inline:0;}
  .co-sheet nav button {padding:var(--sp-1);flex:1;justify-content:center;min-height:2.8em;gap:var(--sp-1);}
  .co-sheet nav button+button {margin:0;}
  .co-sheet nav button[aria-selected=true]::before,.co-meter {display:none;}
  .co-tab-icon {width:1.1em;height:1.1em;}
  .co-scroll {padding-inline:var(--sp-1) var(--sp-2);}
  .co-sheet footer button {width:46%;min-height:2.65em;font-size:1em;}
  .co-keybed{inset:0 9%;}
  .co-sheet .co-presets button{padding-inline:.48em;min-width:2.6em;}
}
@media (prefers-reduced-motion:no-preference){
  .co-sheet:not(.quiet)[open]{animation:co-in .2s ease-out;}
  .co-sheet:not(.quiet) .co-meter path {animation:co-eq .42s ease-out var(--co-delay) both;}
  .co-sheet:not(.quiet) section{animation:co-enter .19s ease-out;}
}
@media (prefers-reduced-motion:reduce){.co-sheet :deep(*){transition:none !important;animation:none !important;}}
.co-sheet.quiet :deep(*) {transition:none !important;animation:none !important;}
@keyframes co-in {from{opacity:0;}to{opacity:1;}}
@keyframes co-enter {from{opacity:.24;transform:translateX(.4em);}to{opacity:1;transform:none;}}
@keyframes co-eq {from{transform:scaleY(.15);}55%{transform:scaleY(1.12);}to{transform:scaleY(1);}}
</style>
