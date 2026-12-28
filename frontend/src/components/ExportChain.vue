<script setup>
import { computed, ref } from 'vue';
import { t, getLang } from '../core/i18n.js';
import { normalizePluginNode, PLUGIN_TYPES } from '../core/plugin_node.js';
import { MAX_EXPORT_NODES, validVstParams } from '../core/export_chain.js';

const props = defineProps({ modelValue:Array, disabled:Boolean, sampleRate:Number });
const emit = defineEmits(['update:modelValue']);
const labels = {
  '导出效果链':['Export effects','書き出しエフェクト'],
  '按顺序处理总线或每条分轨，之后处理响度和限幅。取消勾选即可旁路。':['Applied in order to the mix or each stem before loudness and limiting. Uncheck to bypass.','ミックスまたは各ステムを順番に処理し、その後でラウドネスとリミッターを適用します。チェックを外すとバイパスします。'],
  '增益':['Gain','ゲイン'],'均衡（单段）':['EQ (one band)','EQ（1 バンド）'],'压缩':['Compressor','コンプレッサー'],'饱和':['Saturation','サチュレーション'],
  '添加效果':['Add effect','追加'],'选择宿主':['Choose Python host','Python ホストを選択'],
  '扫描目录':['Scan folder','フォルダーをスキャン'],'检查宿主并重新扫描':['Check host & rescan','ホスト確認・再スキャン'],
  '选择 VST3 文件':['Choose VST3 file','VST3 ファイルを選択'],
  '已发现的效果器':['Discovered plug-ins','検出したプラグイン'],
  '添加 VST3':['Add VST3','VST3 を追加'],
  '仅加载可信文件。宿主需要 Python、pedalboard、numpy 和 soundfile。':['Load only trusted files. Requires Python, pedalboard, numpy and soundfile.','信頼できるファイルのみ読み込んでください。Python、pedalboard、numpy、soundfile が必要です。'],
  '宿主就绪':['Host ready','ホスト準備完了'],'上移':['Move up','上へ'],'下移':['Move down','下へ'],'移除':['Remove','削除'],
  '参数名':['Parameter name','パラメーター名'],'添加参数':['Add parameter','パラメーターを追加'],
  '参数使用宿主中的名称，数值范围 0 到 1。不填写则使用插件默认值。':['Use host parameter names and normalized values from 0 to 1. Leave empty for plug-in defaults.','ホストのパラメーター名と 0～1 の値を使用します。空欄なら初期値です。'],
  '参数名无效或重复':['Invalid or duplicate parameter','無効または重複したパラメーターです'],
  '已旁路':['Bypassed','バイパス中'],'未找到 VST3 文件':['No VST3 files found','VST3 ファイルがありません'],
};
function tr(text) {
  const lang = getLang(), pair = labels[text];
  return pair && lang==='en' ? pair[0] : pair && lang==='ja' ? pair[1] : t(text);
}
const paramNames = {
  type:'Filter',freq:'Hz',q:'Q',gainDb:'Gain (dB)',thresholdDb:'Threshold (dB)',ratio:'Ratio',
  attackMs:'Attack (ms)',releaseMs:'Release (ms)',kneeDb:'Knee (dB)',makeupDb:'Makeup (dB)',drive:'Drive',mix:'Mix',
};
const plugin = window.fuBridge?.plugin;
const chosen = ref('gain');
const pending = ref(false);
const notice = ref('');
const files = ref([]);
const selected = ref('');
const full = computed(() => props.modelValue.length >= MAX_EXPORT_NODES);
const title = n => n.type === 'vst3' ? n.path.split(/[\\/]/).pop() : tr(PLUGIN_TYPES[n.type].label);

function append(path) {
  if (full.value) return;
  const node = { id:crypto.randomUUID(),enabled:true };
  const next = path ? {...node,type:'vst3',path,params:{}} : normalizePluginNode({...node,type:chosen.value});
  emit('update:modelValue',[...props.modelValue,next]);
}
function modify(i,patch) {
  const items = props.modelValue.slice();
  if (patch) items[i] = {...items[i],...patch};
  else items.splice(i,1);
  emit('update:modelValue',items);
}
function move(i,offset) {
  const items = props.modelValue.slice();
  items.splice(i+offset,0,...items.splice(i,1));
  emit('update:modelValue',items);
}
function parameter(i,key,value) {
  const node = props.modelValue[i];
  const params = {...node.params};
  if (value == null) delete params[key];
  else params[key] = value;
  if (node.type === 'vst3') {
    if (validVstParams(params)) modify(i,{params});
  } else modify(i,normalizePluginNode({...node,params}));
}
function addParam(i,input) {
  const key = input.value.trim();
  if (!key || ['__proto__','constructor','prototype'].includes(key) ||
      Object.hasOwn(props.modelValue[i].params,key) || key.length > 96) {
    notice.value = tr('参数名无效或重复'); return;
  }
  parameter(i,key,.5);
  input.value = '';
  notice.value = '';
}
async function scan(action) {
  if (pending.value || !plugin) return;
  pending.value = true;
  notice.value = '';
  try {
    if (action) {
      const pick = await plugin[action]();
      if (pick?.canceled) return;
      if (!pick?.ok) throw new Error(pick?.error || 'VST3');
      if (action === 'pickFile') { append(pick.file); return; }
    }
    const result = await plugin.status();
    files.value = result.plugins || [];
    selected.value = files.value[0]?.path || '';
    notice.value = [result.ok ? tr('宿主就绪') : result.error,result.hostPython,
      files.value.length || tr('未找到 VST3 文件')].filter(Boolean).join(' · ');
  } catch (e) { notice.value = String(e.message || e); }
  finally { pending.value = false; }
}
</script>

<template>
  <details class="chain" :open="modelValue.length>0">
    <summary>{{ tr('导出效果链') }} · {{ modelValue.length }} · {{ sampleRate / 1000 }} kHz</summary>
    <fieldset :disabled="disabled || pending">
      <small>{{ tr('按顺序处理总线或每条分轨，之后处理响度和限幅。取消勾选即可旁路。') }}</small>
      <div class="row">
        <select v-model="chosen" class="select-input" :aria-label="tr('添加效果')">
          <option v-for="(info,key) in PLUGIN_TYPES" :key="key" :value="key">{{ tr(info.label) }}</option>
        </select>
        <button class="btn sm" :disabled="full" @click="append()">{{ tr('添加效果') }}</button>
        <button v-if="plugin" class="btn sm" data-mcp-sensitive :disabled="full" @click="scan('pickFile')">{{ tr('选择 VST3 文件') }}</button>
      </div>
      <details v-if="plugin" data-mcp-sensitive>
        <summary>VST3 · {{ tr('扫描目录') }}</summary>
        <small>{{ tr('仅加载可信文件。宿主需要 Python、pedalboard、numpy 和 soundfile。') }}</small>
        <div class="row">
          <button class="btn sm" @click="scan('pickPython')">{{ tr('选择宿主') }}</button>
          <button class="btn sm" @click="scan('pickDir')">{{ tr('扫描目录') }}</button>
          <button class="btn sm" @click="scan()">{{ tr('检查宿主并重新扫描') }}</button>
        </div>
        <div v-if="files.length" class="row">
          <select class="select-input" v-model="selected" :aria-label="tr('已发现的效果器')" :title="selected">
            <option v-for="item in files" :key="item.path" :value="item.path">{{ item.name }} · {{ item.path }}</option>
          </select>
          <button class="btn sm" :disabled="full || !selected" @click="append(selected)">{{ tr('添加 VST3') }}</button>
        </div>
      </details>
      <small role="status" v-if="notice">{{ notice }}</small>
      <article v-for="(node,i) in modelValue" :data-mcp-sensitive="node.type==='vst3' ? '' : null" :key="node.id+'-'+i">
        <div class="row">
          <label class="node" :title="node.path">
            <input type="checkbox" :checked="node.enabled" @change="modify(i,{enabled:!node.enabled})" />
            {{ i+1 }} · {{ title(node) }}
          </label>
          <small v-if="!node.enabled">{{ tr('已旁路') }}</small>
          <button class="btn sm" :aria-label="tr('上移')" :disabled="!i" @click="move(i,-1)">↑</button>
          <button class="btn sm" :aria-label="tr('下移')" :disabled="i+1===modelValue.length" @click="move(i,1)">↓</button>
          <button class="btn sm" @click="modify(i,null)">{{ tr('移除') }}</button>
        </div>
        <div v-if="node.type==='vst3'">
          <small>{{ tr('参数使用宿主中的名称，数值范围 0 到 1。不填写则使用插件默认值。') }}</small>
          <div class="row">
            <input maxlength="96" class="select-input" :placeholder="tr('参数名')" @keydown.enter.prevent="addParam(i,$event.target)" />
            <button class="btn sm" :disabled="Object.keys(node.params).length>=64"
                    @click="addParam(i,$event.currentTarget.previousElementSibling)">{{ tr('添加参数') }}</button>
          </div>
          <div v-for="(value,key) in node.params" :key="key" class="row">
            <label>{{ key }}<input class="num-input" type="number" min="0" max="1" step=".01" :value="value"
                     @change="parameter(i,key,Math.min(1,Math.max(0,+$event.target.value))); $event.target.value=Math.min(1,Math.max(0,+$event.target.value))" /></label>
            <button class="btn sm" @click="parameter(i,key,null)">{{ tr('移除') }}</button>
          </div>
        </div>
        <div v-else class="row">
          <label v-for="(def,key) in PLUGIN_TYPES[node.type].params" :key="key">
            {{ paramNames[key] || key }}
            <select v-if="def.enum" class="select-input" :value="node.params[key]" @change="parameter(i,key,$event.target.value)">
              <option v-for="option in def.enum" :key="option">{{ option }}</option>
            </select>
            <input v-else type="number" class="num-input" step="any" :min="def.min" :max="def.max" :value="node.params[key]"
                   @change="parameter(i,key,+$event.target.value);$event.target.value=Math.max(def.min,Math.min(def.max,+$event.target.value))" />
          </label>
        </div>
      </article>
    </fieldset>
  </details>
</template>

<style scoped>
.chain { margin:var(--sp-3) 0; padding:var(--sp-3); border-radius:var(--r-md); border:1px solid var(--hairline); font-size:var(--fs-sm); }
summary { cursor:pointer; font-weight:600; }
fieldset { padding:0; margin:var(--sp-2) 0 0; border:0; min-width:0; display:grid; gap:var(--sp-2); }
article { background:var(--surface); padding:var(--sp-2); border-radius:var(--r-md); }
.row,label { display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-2); }
.row { margin:var(--sp-1) 0; }
.node { flex:1; min-width:110px; overflow-wrap:anywhere; }
small { color:var(--muted); overflow-wrap:anywhere; }
.num-input { width:7em; }
.select-input { width:auto; max-width:100%; }
</style>
