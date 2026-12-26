<script setup>
// 命令面板（Ctrl+K）：搜索过滤命令列表，回车执行
import { ref, computed, watch, nextTick, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import Icon from './Icon.vue';
import { useShortcutHints } from '../core/shortcut_hints.js';
const { keys: shortcutKeys } = useShortcutHints();
import { useAppStore, VIEWS } from '../stores/app';
import { useSettingsStore } from '../stores/settings';
import { visibleViews } from '../core/expert.js';
import { t } from '../core/i18n.js';

const app = useAppStore();
const state = app;
const router = useRouter();
const settingsStore = useSettingsStore();
const setView = (v) => app.setView(v);
const importFiles = (items) => app.importFiles(items);
const importWithPicker = (items) => app.importWithPicker(items);
const togglePlay = () => app.togglePlay();
const toggleLoop = () => app.toggleLoop();
const toggleMetro = () => app.toggleMetro();
const toast = (m, t) => app.toast(m, t);

const query = ref('');
const idx = ref(0);
const inputEl = ref(null);
const fileInput = ref(null);

function close() { state.ui.paletteOpen = false; }

/* ---------------- 命令定义 ---------------- */
function buildCommands() {
  return [
    ...pluginCommands.value,
    ...[
      ['transcribe',t('转录 · 从音频生成 MIDI'),'transcribe','audio transcription 採譜'],
      ['convert',t('渲染 · 从 MIDI 或工程导出作品'),'render','转换 convert render 変換'],
      ['score',t('识谱 · 从乐谱生成 MIDI'),'scan','变谱 读谱 OMR score recognition 楽譜認識'],
      ['format',t('格式转换 · 更改已有文件的格式'),'convert','转换 convert files 変換 ffmpeg PDF ZIP 7z'],
    ].map(([tab,label,icon,aliases])=>({
      group:t('创作'),label,icon,aliases,
      run:()=>{close();router.push({path:'/transcode',query:{tab}});}
    })),
    {group:t('系统'),label:t('Dot 智能助手'),icon:'spark',run:()=>{close();state.ui.dotOpen=true;}},
    ...visibleViews(VIEWS, settingsStore.settings).map(v => ({
      group: t('视图'),
      label: t(v.label),
      icon: v.ic,
      run: () => { setView(v.id); close(); },
    })),
    {
      group: t('文件'),
      label: t('导入 MIDI'),
      icon: 'import',
      run: () => { close(); nextTick(() => fileInput.value && fileInput.value.click()); },
    },
    {
      group: t('系统'),
      label: t('打开设置'),
      icon: 'gear',
      run: () => { close(); state.ui.settingsOpen = true; },
    },
    {
      group: t('系统'),
      label: t('主题库'),
      icon: 'palette',
      run: () => { close(); state.ui.themesOpen = true; },
    },
    {
      group: t('系统'),
      label: t('新手引导'),
      icon: 'info',
      run: () => { close(); state.ui.guideOpen = true; },
    },
    {
      group: t('播放控制'),
      label: t('播放 / 暂停'),
      icon: 'play',
      run: () => { togglePlay(); close(); },
    },
    {
      group: t('播放控制'),
      label: t('切换循环'),
      icon: 'loop',
      run: () => { toggleLoop(); close(); },
    },
    {
      group: t('播放控制'),
      label: t('切换节拍器'),
      icon: 'metro',
      run: () => { toggleMetro(); close(); },
    },
  ];
}
const pluginCommands = ref([]);
async function loadPluginCommands() {
  try {
    const bridge = window.fuBridge;
    if (!bridge || !bridge.plugins || !bridge.plugins.list) return;
    const list = await bridge.plugins.list();
    const out = [];
    for (const p of (list || [])) {
      if (!p || !p.enabled) continue;
      for (const cmd of (p.commands || [])) {
        out.push({
          group: t('插件'),
          label: p.name + ' · ' + cmd,
          icon: 'extension',
          hint: t('运行'),
          run: async () => {
            close();
            try {
              const r = await window.fuBridge.plugins.invoke(p.id, cmd, {});
              const ok = r && r.ok !== false;
              toast(ok ? t('插件命令完成') : ((r && r.error) || t('插件命令失败')), ok ? 'ok' : 'error');
            } catch (e) {
              toast(String((e && e.message) || e), 'error');
            }
          },
        });
      }
    }
    pluginCommands.value = out;
  } catch (e) { pluginCommands.value = []; }
}
const commands = ref(buildCommands());

/* ---------------- 过滤与分组 ---------------- */
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return commands.value;
  return commands.value.filter(c => (c.label + ' ' + c.group + ' ' + (c.aliases||'')).toLowerCase().includes(q));
});
const groups = computed(() => {
  const map = {};
  for (const c of filtered.value) (map[c.group] = map[c.group] || []).push(c);
  return Object.entries(map);
});
watch(filtered, () => { idx.value = 0; });
// 语言切换时命令文案需要重建（label 来自 t()）
watch(() => state.ui.paletteOpen, async (open) => {
  if (!open) return;
  commands.value = buildCommands();
  await loadPluginCommands();
  commands.value = buildCommands();
});

function runAt(i) {
  const c = filtered.value[i];
  if (c) { try { c.run(); } catch (e) { toast(String(e.message || e), 'error'); } }
}

/* ---------------- 键盘导航 ---------------- */
function onKey(e) {
  if (e.key === 'ArrowDown') { e.preventDefault(); idx.value = Math.min(idx.value + 1, filtered.value.length - 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); idx.value = Math.max(idx.value - 1, 0); }
  else if (e.key === 'Enter') { e.preventDefault(); runAt(idx.value); }
  else if (e.key === 'Escape') { e.preventDefault(); close(); }
}

onMounted(async () => {
  await nextTick();
  inputEl.value && inputEl.value.focus();
  await loadPluginCommands();
  commands.value = buildCommands();
});

/* ---------------- 导入 MIDI（命令面板内隐藏文件选择） ---------------- */
function onFileChange(e) {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;
  Promise.all(files.map(f => f.arrayBuffer())).then(bufs => {
    importWithPicker(files.map((f, i) => ({ name: f.name, bytes: new Uint8Array(bufs[i]) })));
  }).catch(() => {});
  e.target.value = '';
}
</script>

<template>
  <div class="overlay top-aligned" v-focus-trap role="dialog" aria-modal="true" :aria-label="t('命令面板')" @click.self="close" @keydown.esc="close">
    <div class="cmd-palette" role="dialog" :aria-label="t('命令面板')">
      <input ref="inputEl" v-model="query" class="cmd-input" :placeholder="t('输入命令或搜索…')" @keydown="onKey" />
      <div class="cmd-list">
        <template v-for="(g, gi) in groups" :key="g[0]">
          <div class="cmd-group">{{ g[0] }}</div>
          <button class="cmd-item" v-for="c in g[1]" :key="c.label" :class="{ on: filtered.indexOf(c) === idx }" @click="runAt(filtered.indexOf(c))">
            <span class="cmd-ic"><Icon :name="c.icon" :size="14" /></span>
            <span>{{ c.label }}</span>
            <span class="cmd-hint" v-if="c.hint">{{ c.hint }}</span>
          </button>
        </template>
        <div class="cmd-empty" v-if="!filtered.length">{{ t('无') }} — {{ query }}</div>
      </div>
      <div class="cmd-foot">
        <span>↑↓ {{ t('选择') }} · Enter {{ t('执行') }} · Esc {{ t('关闭') }}</span>
        <span v-if="shortcutKeys.palette" style="margin-left:auto"><Icon name="kbd" :size="12" /> {{ shortcutKeys.palette }}</span>
      </div>
      <input ref="fileInput" type="file" accept=".mid,.midi,.kar,.rmi" hidden multiple @change="onFileChange" />
    </div>
  </div>
</template>
