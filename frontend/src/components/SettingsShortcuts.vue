<script setup>
import { computed } from 'vue';
import { SHORTCUTS } from '../core/app_shortcuts.js';
import { t } from '../core/i18n.js';

const props = defineProps({
  draft: Object, issues: Object, recording: String, group: String,
});
const emit = defineEmits(['record', 'set', 'reset', 'group']);
const groups = [...new Set(SHORTCUTS.map(a => a.group))];
const rows = computed(() => SHORTCUTS.filter(a => a.group === props.group));
const hasError = group => SHORTCUTS.some(a => a.group === group && props.issues[a.id]);
const isChanged = a => props.draft[a.id] !== a.defaultKey;
</script>

<template>
  <section data-setting="hotkeys" class="app-keys">
    <header>
      <b>{{ t('应用内快捷键') }}</b>
      <button class="btn sm" data-guide="shortcut-reset-all" :disabled="!SHORTCUTS.some(isChanged)" @click="emit('reset')">
        {{ t('恢复默认快捷键') }}
      </button>
    </header>
    <p class="ov-note">{{ t('仅在应用窗口内生效。录制时按 Esc 取消，保存后应用修改。') }}</p>
    <nav :aria-label="t('应用内快捷键')">
      <button v-for="g in groups" :key="g" :data-key-group="g" class="btn sm" :aria-pressed="group === g"
        :class="{ marked: hasError(g) }" @click="emit('group', g)">
        {{ t(g) }}<span v-if="hasError(g)">!</span>
      </button>
    </nav>
    <div v-for="a in rows" :key="a.id" :data-setting="'shortcut_' + a.id" :data-shortcut="a.id" class="key-row"
      :class="{ marked: issues[a.id], listening: recording === a.id }">
      <div class="key-command">
        <b :id="'shortcut-name-' + a.id">{{ t(a.label) }}{{ a.index ? ' ' + a.index : '' }}</b>
        <small v-if="isChanged(a)">{{ t('默认') }} · {{ a.defaultKey || t('未设置') }}</small>
      </div>
      <div class="binding" aria-live="polite">
        <span v-if="recording === a.id">{{ t('请按组合键…') }}</span>
        <kbd v-else-if="draft[a.id]" class="kbd-key">{{ draft[a.id] }}</kbd>
        <small v-else>{{ t('未设置') }}</small>
      </div>
      <div class="key-controls" role="group" :aria-labelledby="'shortcut-name-' + a.id">
        <button class="btn sm" data-action="record" :aria-pressed="recording === a.id" @click="emit('record', a.id)">
          {{ recording === a.id ? t('取消') : t('录制') }}
        </button>
        <button class="btn sm ghost" data-action="clear" :disabled="!draft[a.id]" @click="emit('set', a.id, '')">{{ t('清除') }}</button>
        <button class="btn sm ghost" data-action="reset" :disabled="!isChanged(a)" @click="emit('set', a.id, a.defaultKey)">{{ t('恢复默认') }}</button>
      </div>
      <div v-if="issues[a.id]" class="key-error" role="alert">{{ issues[a.id] }}</div>
    </div>
  </section>
</template>

<style scoped>
.app-keys { min-width: 0; }
header, nav, .key-controls { display: flex; gap: var(--sp-2); flex-wrap: wrap; align-items: center; }
header { justify-content: space-between; margin-top: var(--sp-2); }
header b { font-size: var(--fs-md); }
nav { padding: var(--sp-1) 0 var(--sp-3); }
[aria-pressed="true"], .listening { background: color-mix(in srgb, var(--accent) 12%, var(--surface)); border-color: var(--accent); }
.key-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(94px, .7fr) auto; gap: var(--sp-2); align-items: center; padding: var(--sp-2); border-top: 1px solid var(--hairline); font-size: var(--fs-sm); overflow-wrap: anywhere; }
.key-command { display: grid; gap: var(--sp-1); }
.key-command b { font-weight: 600; }
.key-controls { justify-content: flex-end; gap: var(--sp-1); }
.binding .kbd-key { white-space: normal; max-width: 100%; }
small { font-size: var(--fs-xs); color: var(--text3); }
.key-error { grid-column: 1 / -1; }
.marked { color: var(--t-err); }
@container settings (max-width: 570px) {
  .key-row { grid-template-columns: minmax(0,1fr) minmax(0,1fr); }
  .binding { text-align: right; }
  .key-controls { grid-column: 1 / -1; }
}
</style>
