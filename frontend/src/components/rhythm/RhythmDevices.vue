<script setup>
import { ref, computed, onBeforeUnmount, onMounted, watch } from 'vue';
import Icon from '../Icon.vue';
import { rhythm } from './useRhythm.js';
import RhythmDialog from './RhythmDialog.vue';
import { t } from '../../core/i18n.js';
import { listMidiInputs, watchMidiInputs } from '../../core/midiin.js';
import { tapStats, FEEL } from '../../core/rhythm/feel.js';
import { MusicClock } from '../../core/rhythm/audio.js';
import { openControls } from '../../core/rhythm/controls.js';
import { keyName, estimateOffset, SIX_KEYS, DEFAULT_KEYS, canBind, remapKeys } from '../../core/rhythm/input.js';
import { DEVICES, noteName } from '../../core/rhythm/score.js';
import { label, errorText } from '../../core/rhythm/labels.js';
defineEmits(['close']);
const r=rhythm(),o=r.o;
const rollover=ref(false),pressed=ref([]),peak=ref(0);
function measureKeys(e){
  if(!rollover.value||binding.value>=0||e.repeat||e.metaKey||e.ctrlKey||e.altKey)return;
  if(![...r.keys,...(o.duet?r.partnerKeys:[])].includes(e.code))return;
  e.stopPropagation();e.preventDefault();
  if(e.type==='keyup')pressed.value=pressed.value.filter(k=>k!==e.code);
  else if(!pressed.value.includes(e.code))pressed.value.push(e.code);
  peak.value=Math.max(peak.value,pressed.value.length);
}
function stopTest(){rollover.value=false;pressed.value=[];}
const jitter=computed(()=>tapStats(taps.value));
let preview;
async function tryFx(preset) {
  const [key,hit,wrong]=FEEL[preset];
  Object.assign(r.feel,{preset,key,hit,wrong});
  preview?.close();
  const test=new MusicClock({notes:[]},{targets:[],extras:[]},{volume:o.volume,speed:1,offset:0},{output:r.output,feedback:r.feel,tapSfx:r.tapSfx?.bytes});
  preview=test;
  try{
    await test.prepare();
    if(preview!==test)return;
    const now=test.ctx.currentTime;
    for(const [delay,kind] of [[0,'key'],[0,'hit'],[.4,'key'],[.4,'hold'],[.78,'tail'],[1.15,'wrong']])test.fx.trigger(kind,2,now+delay);
    setTimeout(()=>{if(preview===test){preview=null;test.close();}},1450);
  }catch(e){test.close();error.value=errorText(e);}
}
const inputs=ref([]),outputs=ref([]),status=ref(''),error=ref(''),binding=ref(-1);
const active=ref(false),lit=ref(false),taps=ref([]),latest=ref(''),beat=ref(0);
const sinks=typeof AudioContext!=='undefined'&&'setSinkId' in AudioContext.prototype;
let ctrl,sound,unwatch,frame,session=0,prev=-1;
async function refresh(){
  if(o.device==='midi'){
    inputs.value=await listMidiInputs();
    if(!inputs.value.some(i=>i.id===r.midiId))r.midiId=inputs.value[0]?.id||'';
  }
  if(o.device==='pad'){
    r.offset();
    status.value=Array.from(navigator.getGamepads?.()||[]).find(Boolean)?.id||t('请连接手柄并按任意键');
  }
}
async function speakers(){
  if(!sinks)return;
  const list=await navigator.mediaDevices?.enumerateDevices().catch(()=>[]);
  outputs.value=(list||[]).filter(v=>v.kind==='audiooutput'&&v.deviceId&&v.deviceId!=='default');
}
function end(){
  session++;active.value=lit.value=false;cancelAnimationFrame(frame);
  ctrl?.close();sound?.close();ctrl=null;sound=null;r.restoreMain();
}
function done(){
  end();
  try{
    if(jitter.value.jitter>115){error.value=t('击键波动较大，请重新跟拍');return;}
    r.calibrate(estimateOffset(taps.value));
    status.value=t('已按设备保存补偿')+' · '+o.offset+' ms';
  }catch(e){error.value=errorText(e);}
}
async function start(){
  stopTest();end();preview?.close();preview=null;binding.value=-1;error.value=status.value=latest.value='';taps.value=[];beat.value=0;prev=-1;
  r.stopListening();r.silenceMain();
  const id=session;active.value=true;
  try{
    sound=new MusicClock({notes:[]},{targets:[],extras:[]},{volume:o.volume,speed:1,offset:0},{output:r.output,feedback:{lowLatency:r.feel.lowLatency}});
    ctrl=openControls({device:o.device,keys:r.keys,octave:o.octave,midiId:r.midiId,
      action:(item,stamp)=>{
        if(item.kind!=='down'||!sound||!sound.enabled||sound.muted)return;
        const at=sound.stamp(stamp),b=Math.round(at/600);
        if(b<1||b>10||b<=prev)return;
        prev=b;
        const delta=at-b*600;
        taps.value.push(delta);
        latest.value=(delta>0?'+':'')+delta+' ms';
      },
      lost:()=>{end();error.value=label('noDevice');},pause:end
    });
    await Promise.all([sound.prepare(),ctrl.connect()]);if(id!==session)return;
    sound.seek(0);
    for(let i=1;i<=10;i++)sound.click(true,i*600);
    function update(){
      if(id!==session)return;
      ctrl.poll();if(!sound)return;
      const pos=sound.position;
      beat.value=Math.min(10,Math.floor(pos/600));
      lit.value=beat.value>0&&pos%600<130;
      if(pos>=6360)done();else frame=requestAnimationFrame(update);
    }
    update();
  }catch(e){if(id===session){error.value=errorText(e);end();}}
}
function bind(e){
  if(binding.value<0)return;
  e.preventDefault();e.stopPropagation();
  if(e.code==='Escape'){binding.value=-1;return;}
  if(e.ctrlKey||e.altKey||e.metaKey||!canBind(e.code)){
    error.value=t('使用字母、数字、方向键或常用标点');return;
  }
  const partner=binding.value>=6,slot=binding.value%6;
  const keys=remapKeys(partner?r.partnerKeys:r.keys,slot,e.code);
  if(!keys){binding.value=-1;return;}
  if(o.duet&&(partner?r.keys:r.partnerKeys).includes(e.code)){
    error.value=t('键位与另一位玩家重复');return;
  }
  if(partner)r.partnerKeys=keys;else r.keys=keys;binding.value=-1;error.value='';
}
watch(()=>[o.device,r.output,r.midiId],()=>{end();error.value=status.value='';refresh();});
onMounted(()=>{
  refresh();speakers();unwatch=watchMidiInputs(refresh);
  window.addEventListener('keydown',bind,true);
  for(const k of ['keyup','keydown'])window.addEventListener(k,measureKeys,true);
  window.addEventListener('blur',stopTest);
  window.addEventListener('gamepadconnected',refresh);window.addEventListener('gamepaddisconnected',refresh);
});
onBeforeUnmount(()=>{
  preview?.close();preview=null;
  for(const k of ['keyup','keydown'])window.removeEventListener(k,measureKeys,true);
  window.removeEventListener('blur',stopTest);
  end();unwatch?.();window.removeEventListener('keydown',bind,true);
  window.removeEventListener('gamepadconnected',refresh);window.removeEventListener('gamepaddisconnected',refresh);
});
</script>
<template>
  <RhythmDialog :title="t('按键与校准')" @close="$emit('close')">
    <div data-rhythm-stage class="rh-flow">
      <label class="rh-field">{{t('输入设备')}}<select v-model="o.device" :disabled="active">
        <option v-for="x in DEVICES" :key="x" :value="x">{{label(x)}}</option></select>
      </label>
      <template v-if="o.device==='keyboard'">
        <div class="rh-row">
          <button v-for="(key,i) in r.keys" :key="i" class="rh-btn" :disabled="active" @click="binding=i" :aria-pressed="binding===i">{{binding===i?'…':keyName(key)}}</button>
          <button class="rh-btn text rh-push" @click="r.keys=(r.keys.length===6?SIX_KEYS:DEFAULT_KEYS).slice();binding=-1" :disabled="active">{{t('恢复默认')}}</button>
        </div>
        <div v-if="o.duet" class="rh-row"><strong>P2</strong>
          <button v-for="(key,i) in r.partnerKeys" :key="i" class="rh-btn" :aria-pressed="binding===6+i" @click="binding=i+6">{{binding===6+i?'…':keyName(key)}}</button>
        </div>
        <div class="rh-row">
          <button :disabled="active" class="rh-btn" :aria-pressed="rollover" @click="rollover?stopTest():(rollover=true,peak=0)">{{t('多键检测')}}</button>
          <span v-if="rollover">{{t('同时按住演奏键')}} · {{pressed.map(keyName).join(' ')}} · {{t('峰值')}} {{peak}}</span>
        </div>
        <p>{{t('点击一个按键重新绑定。沉浸演奏使用半音键盘，Z 起下排，Q 起上排，[ 和 ] 移动八度。')}}</p>
        <label class="rh-field">{{t('起始音')}} {{noteName(Math.max(0,48+o.octave*12))}}<input type="range" min="-4" max="5" v-model.number="o.octave" step="1"></label>
      </template>
      <div class="rh-row" v-if="o.device==='midi'">
        <select v-model="r.midiId" :aria-label="t('MIDI 输入')" :disabled="active">
          <option v-if="!inputs.length" value="">{{label('noDevice')}}</option>
          <option v-for="i in inputs" :key="i.id" :value="i.id">{{i.name}}</option>
        </select>
        <button class="rh-btn icon text" :aria-label="t('刷新')" @click="refresh"><Icon name="refresh"/></button>
        <p v-if="r.keys.length===6">{{t('六键跟拍使用 C、D、E、F♯、G♯、A♯，相邻高半音同键，踏板使用 CC64。')}}</p>
        <p v-else>{{t('跟拍用任意八度的 C、D、E、F，沉浸演奏按实际音高。踏板使用 CC64。')}}</p>
      </div>
      <p v-if="o.device==='pad'&&r.keys.length===6">{{t('六键使用 ←、↓、LB、X、A、B。按住 LT 切换后六个半音，RB 踩踏板。')}}</p>
      <p v-else-if="o.device==='pad'">{{t('方向左、方向下、A、B，开始键暂停')}} · {{t('手柄演奏时用 ←、↓、A、B 弹前四个半音，按住 LT 弹中间四个，RT 弹后四个。↑ 降八度，→ 升八度，RB 踩踏板。')}}</p>
      <label v-if="sinks" class="rh-field">{{t('音游输出')}}<select v-model="r.output" :disabled="active">
        <option value="">{{t('系统默认')}}</option><option v-for="(item,i) in outputs" :key="item.deviceId" :value="item.deviceId">{{item.label||t('输出设备')+' '+(i+1)}}</option>
      </select></label>
      <div class="rh-separator"></div>
      <label v-if="o.duet&&o.device==='midi'" class="rh-field">P2 · MIDI<select v-model="r.partnerId">
        <option value="">{{t('选择设备')}}</option><option v-for="i in inputs" :key="i.id" :disabled="r.midiId===i.id" :value="i.id">{{i.name}}</option></select></label>
      <label v-if="o.duet" class="rh-field">P2 · {{t('延迟补偿')}}<input type="number" min="-500" max="500" class="rh-num" v-model.number="r.partnerLag"></label>
      <label class="rh-field">{{t('延迟补偿')}} <span><input type="number" min="-500" max="500" :value="o.offset" class="rh-num" @change="r.calibrate($event.target.value)"> ms</span></label>
      <p>{{t('听到节拍就按一下。正值用于抵消偏晚的输入，不影响工作台录音。')}}</p>
      <div v-if="active" class="rh-row">
        <button class="rh-btn rh-calibrate" :class="{primary:lit}" @pointerdown="ctrl?.pointerDown($event,0)">{{t('跟拍')}} {{beat}} / 10 · {{latest}}</button>
        <span class="rh-hint">{{t('已采集')}} {{taps.length}}</span>
        <button class="rh-btn text rh-push" @click="end">{{t('取消')}}</button>
      </div>
      <button v-else class="rh-btn soft" @click="start"><Icon name="metro" :size="16"/>{{t('开始校准')}}</button>
      <p v-if="taps.length>=3">{{t('中位偏差')}} {{jitter.median}} ms · {{t('波动')}} {{jitter.jitter}} ms</p>
      <p v-if="!Object.hasOwn(r.offsets,r.offsetKey)" class="rh-hint">{{t('当前设备组合尚未校准')}}</p>
      <p v-if="status">{{status}}</p><div class="rh-feedback" role="alert" v-if="error">{{error}}</div>
      <label class="rh-field">{{t('音量')}}<input type="range" min="0" max="1" step=".01" v-model.number="o.volume"></label>
      <details class="rh-write">
        <summary>{{t('击键与混音')}}</summary>
        <div class="rh-row">
          <button v-for="(name,k) in {clear:t('清透'),beat:t('节奏'),minimal:t('极简')}" :key="k" class="rh-btn"
            :aria-pressed="r.feel.preset===k" :disabled="active" @click="tryFx(k)">{{name}} · {{t('试听')}}</button>
        </div>
        <label class="rh-field" v-for="(name,k) in {key:t('按键音'),hit:t('命中音'),wrong:t('失误提示'),backing:t('伴奏'),player:t('演奏乐器'),sample:t('采样音量'),click:t('节拍器')}" :key="k">
          {{name}} {{Math.round(r.feel[k]*100)}}%<input type="range" min="0" max="1" step=".01" v-model.number="r.feel[k]">
        </label>
      </details>
      <details class="rh-write">
        <summary>{{t('演奏画面')}}</summary>
        <label class="rh-field">{{t('画面偏移')}} {{r.feel.visual}} ms<input type="range" min="-300" max="300" v-model.number="r.feel.visual"></label>
        <label class="rh-field">{{t('下落速度')}} {{r.feel.speed}}×<input type="range" min=".5" max="2.6" step=".05" v-model.number="r.feel.speed"></label>
        <label class="rh-field">{{t('轨道宽度')}} {{Math.round(r.feel.width*100)}}%<input type="range" min=".62" max="1" step=".01" v-model.number="r.feel.width"></label>
        <label class="rh-field">{{t('轨道透明度')}} <input type="range" min="0" max="1" step=".01" v-model.number="r.feel.opacity"></label>
        <label class="rh-field">{{t('判定线高度')}} {{r.feel.line}} px<input type="range" min="0" max="100" v-model.number="r.feel.line"></label>
        <div class="rh-row"><label v-for="(name,k) in {flash:t('闪光'),delta:t('显示偏差'),contrast:t('高对比')}" class="rh-check" :key="k"><input type="checkbox" v-model="r.feel[k]">{{name}}</label></div>
      </details>
      <div class="rh-row"><label class="rh-check"><input type="checkbox" v-model="o.reduceMotion">{{t('减弱动效')}}</label>
        <button class="rh-btn primary rh-push" @click="$emit('close')">{{t('完成')}}</button>
      </div>
    </div>
  </RhythmDialog>
</template>
