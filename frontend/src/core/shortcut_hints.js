// 只负责展示。事件判定与保存由 app_shortcuts 统一处理。
import { onScopeDispose, shallowRef } from 'vue';
import { getShortcuts, onShortcutsChange } from './app_shortcuts.js';

export function useShortcutHints() {
  const keys = shallowRef(getShortcuts());
  onScopeDispose(onShortcutsChange(next => { keys.value = next; }));
  const hint = (label, id) => keys.value[id] ? label + ' · ' + keys.value[id] : label;
  return { keys, hint };
}
