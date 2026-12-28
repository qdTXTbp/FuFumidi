<script setup>
import { computed, ref, watch } from 'vue';
import Icon from './Icon.vue';
import { t } from '../core/i18n.js';
import { aiPreview, aiIssue, AI_ERRORS } from '../core/ai_setup.js';

const props=defineProps({draft:{type:Object,required:true}});
defineEmits(['launch']);
const d=props.draft;
const result=ref(null),checking=ref(false);
const chat=computed(()=>d.route==='@platform');
const manual=computed(()=>d.route&&d.source==='manual');
const examples={
  chat:'https://example.com/v1/chat/completions',
  midi:'https://example.com/audio-to-midi',
  command:'["python", "D:/Music/my_provider.py"]',
  notes:'{"bpm":120,"tracks":[{"name":"Piano","program":0,"notes":[[0,480,60,90],[480,480,64,85]]}]}'
};
let revision=0;
watch(()=>[d.enabled,d.command,d.source,d.route,d.endpoint,d.model,d.forget,d.key],()=>{
  revision++;checking.value=false;result.value=null;d.error='';
},{flush:'sync'});
// A pending key belongs only to the destination displayed when it was entered.
watch(()=>[d.route,d.source,d.endpoint.trim()],()=>{d.key='';},{flush:'sync'});
async function check(){
  const issue=aiIssue(d);
  if(issue){d.error=AI_ERRORS[issue];return;}
  const id=++revision;
  checking.value=true;result.value=null;d.error='';
  try{
    const res=await window.fuBridge.ai.checkConfig(...aiPreview(d));
    if(id===revision)result.value=res;
  }catch{if(id===revision)result.value={ready:false};}
  finally{if(id===revision)checking.value=false;}
}
const feedback=computed(()=>{
  if(d.error)return t(d.error);
  const item=result.value;
  if(!item)return '';
  if(!item.ready)return t(AI_ERRORS[item.code]||'配置检查失败，请重试');
  return [t('格式有效，尚未测试连接或运行程序'),item.route==='command'?t('自备程序'):item.destination,item.model].filter(Boolean).join(' · ');
});
</script>

<template>
  <section class="ai-provider" data-mcp-sensitive data-setting="ai_mode" data-guide="ai-generate-row">
    <header class="ap-head">
      <div class="ap-mark"><Icon name="spark" :size="20"/></div>
      <div class="ap-intro">
        <strong>{{t('AI 接入')}}</strong>
        <p>{{t('让创作助手根据描述生成 MIDI，或用指定服务把音频转为 MIDI。')}}</p>
      </div>
    </header>
    <div class="ap-line">
      <label class="ov-check"><input type="checkbox" v-model="d.enabled" data-guide="ai-generate-toggle">{{t('允许 AI 生成')}}</label>
      <span class="ap-state">{{d.enabled?t('任务开始前会再次确认'):t('已关闭，可先配置')}}</span>
    </div>
    <label class="ap-field">
      <span>{{t('接入方式')}}</span>
      <select class="ov-input" v-model="d.route" data-guide="ai-route">
        <option value="">{{t('本地程序')}}</option>
        <option value="@platform">{{t('对话兼容接口')}}</option>
        <option value="@midi-api">{{t('专用 MIDI 接口')}}</option>
      </select>
    </label>
    <template v-if="!d.route">
      <label class="ap-field"><span>{{t('本地命令')}}</span>
        <input class="ov-input mono" type="text" v-model="d.command" :placeholder="examples.command" maxlength="4096" spellcheck="false" data-guide="ai-generate-cmd">
      </label>
      <p class="ap-note">{{t('填写你信任的程序或命令。留空时读取启动环境中的 FUFUMIDI_AI_CMD。不要把密钥放进参数。')}}</p>
    </template>
    <template v-else>
      <div class="ap-field">
        <span>{{t('配置来源')}}</span>
        <div class="ap-source">
          <button class="btn sm" :class="{primary:manual}" :aria-pressed="!!manual" @click="d.source='manual'">{{t('在此填写')}}</button>
          <button class="btn sm" :class="{primary:!manual}" :aria-pressed="!manual" @click="d.source='environment'">{{t('启动环境')}}</button>
        </div>
      </div>
      <template v-if="manual">
        <label class="ap-field"><span>{{t('完整接口地址')}}</span>
          <input class="ov-input mono" v-model="d.endpoint" type="url" maxlength="2048" autocomplete="off" spellcheck="false"
            :placeholder="chat?examples.chat:examples.midi" data-guide="ai-endpoint">
        </label>
        <label class="ap-field"><span>{{t('模型名称')}}</span>
          <input class="ov-input mono" v-model="d.model" type="text" maxlength="160" autocomplete="off" spellcheck="false"
            :placeholder="chat?t('必填，使用平台提供的模型 ID'):t('可选，留空使用服务默认值')" data-guide="ai-model">
        </label>
        <label class="ap-field"><span>{{t('API 密钥')}}</span>
          <input class="ov-input mono" v-model="d.key" type="password" maxlength="4096" autocomplete="new-password" spellcheck="false"
            :disabled="!d.available||d.forget" :placeholder="d.stored?t('已保存，留空不替换'):t('无需鉴权时留空')" data-guide="ai-key">
        </label>
        <p class="ap-note">{{d.available?t('只在本机加密保存，绑定此接口。手动配置不会读取环境密钥。'):t('本机凭据保护不可用，请改用启动环境或检查系统密钥服务。')}}</p>
      </template>
      <div v-else class="ap-note">
        <p>{{t('从应用启动环境读取下列变量。修改后请完全退出并重开应用。')}}</p>
        <code>FUFUMIDI_AI_ENDPOINT · FUFUMIDI_AI_MODEL · FUFUMIDI_AI_API_KEY</code>
      </div>
      <p class="ap-note">{{chat?t('音频转录需要模型支持音频输入。仅限 WAV 或 MP3，单个不超过 12 MiB。'):t('通过表单上传音频，单个不超过 64 MiB。服务应返回 MIDI 文件或乐谱 JSON。')}}</p>
    </template>

    <label v-if="d.stored" class="ov-check"><input type="checkbox" v-model="d.forget" @change="d.key=''" data-guide="ai-forget">{{t('保存时移除已存密钥')}}</label>
    <div class="ap-line ap-actions">
      <button type="button" class="btn sm" @click="check" :disabled="checking" data-guide="ai-check">{{t('检查配置')}}</button>
      <p>{{t('仅核对格式，不发送请求。')}}</p>
      <button type="button" class="btn sm primary" :disabled="!d.enabled||checking" @click="$emit('launch')" data-guide="ai-launch">{{t('保存并打开创作助手')}}</button>
    </div>
    <div v-if="feedback" role="status" data-guide="ai-config-result" class="ap-result" :class="{warn:d.error||!result?.ready}">{{feedback}}</div>
    <details data-setting="ai_guide">
      <summary><Icon name="help" :size="14"/> {{t('AI 接入指南')}}</summary>
      <ol>
        <li>{{t('选择已有程序或服务。只想使用内置转录时，可以保持 AI 关闭。')}}</li>
        <li v-if="!d.route">
          {{t('本地程序会收到 --job 和 --outdir 两个参数。脚本必须在输出目录写入一个 MIDI 和 result.json。')}}
          <pre>{{examples.command}}</pre>
          <pre>{"provider":"local","model":"demo","files":[{"name":"take.mid","kind":"midi"}]}</pre>
        </li>
        <li v-else>
          {{t('请提供完整 POST 地址。远程使用 HTTPS，本机可用 http://127.0.0.1。地址中不能包含密钥或查询参数。')}}
          <pre>{{chat?examples.chat:examples.midi}}</pre>
          {{chat?t('对话接口使用 messages，模型应在消息正文中返回乐谱 JSON。'):t('专用服务接收 prompt、seed 和可选的 model、audio 字段。')}}
          <pre>{{examples.notes}}</pre>
          {{t('音符依次填写起始 tick、时长、音高和力度。每四分音符 480 tick。')}}
        </li>
        <li>{{t('点击检查配置，核对目标平台。开启后保存并打开创作助手，从短旋律开始，确认发送范围后再运行。')}}</li>
        <li>{{t('提交后平台可能收费。401 请核对密钥，404 检查路径，返回格式错误时检查模型的输出能力。')}}</li>
      </ol>
    </details>
  </section>
</template>
<style scoped>
.ai-provider {display:grid;gap:var(--sp-3);padding:var(--sp-1) 0 var(--sp-3);font-size:var(--fs-md);overflow-wrap:anywhere;line-height:1.55;}
.ap-head,.ap-line,.ap-source{display:flex;gap:var(--sp-3);align-items:center;flex-wrap:wrap}
.ap-mark{display:grid;place-items:center;color:var(--accent);border-radius:var(--r-md);background:var(--accent-dim);width:40px;height:40px}
.ap-intro{flex:1 1 260px}
.ap-intro strong{font-size:var(--fs-lg)}
.ai-provider p,.ap-note,.ap-state{color:var(--text2);font-size:var(--fs-sm);margin:0}
.ap-line{justify-content:space-between}
.ap-field{display:grid;grid-template-columns:minmax(96px,20%) minmax(0,1fr);align-items:center;gap:var(--sp-2);font-weight:500}
.ap-field .ov-input{width:100%;min-width:0;max-width:100%;font-size:var(--fs-md);font-weight:400}
.ap-source{gap:var(--sp-1)}
.ap-note{padding-inline-start:calc(20% + var(--sp-2))}
.ap-actions,details{padding-top:var(--sp-3);border-top:1px solid var(--hairline)}
.ap-actions p{flex:auto}
.ap-result{color:var(--success-text);font-size:var(--fs-sm)}
.ap-result.warn{color:var(--t-err)}
summary{font-weight:600;cursor:pointer;color:var(--text)}
summary :deep(svg){vertical-align:middle;color:var(--accent)}
ol{margin:var(--sp-2) 0;padding-left:var(--sp-5);font-size:var(--fs-sm)}
li+li{margin-top:var(--sp-2)}
pre{font-family:var(--mono);white-space:pre-wrap;overflow-wrap:anywhere;padding:var(--sp-2);background:var(--surface-soft);border-radius:var(--r-md);user-select:text}
@container settings (max-width:540px){.ap-field{grid-template-columns:1fr}.ap-note{padding-inline-start:0}.ap-mark{display:none}}
</style>
