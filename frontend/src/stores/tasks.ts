// C2 TaskCenter 前端 store：任务列表来自主进程（离开页面不丢），事件 10Hz 合并广播。
import { defineStore } from 'pinia';
import { fuApi } from '../api';

import type { TaskItem } from '../types/ipc';
export type { TaskItem } from '../types/ipc';

// A refresh and an IPC event may cross. Keep only the newest observation for each store.
const observing = new WeakSet<object>();
const revisions = new WeakMap<object, number>();
function advance(store: object) {
  const next = (revisions.get(store) || 0) + 1;
  revisions.set(store, next);
  return next;
}

export const useTasksStore = defineStore("tasks", {
  state: () => ({
    mainTasks: [] as TaskItem[],
    // Assistant results are validated in this window and must not be marked
    // complete by the provider process alone. Keep this session's rows local.
    assistant: [] as TaskItem[],
    openAssistant: false,
    cancelAssistant: '',
    loaded: false,
    inspectId: '',
  }),
  getters: {
    tasks: (s): TaskItem[] => s.assistant.length
      ? [...s.assistant, ...s.mainTasks].sort((a,b) => b.startedAt-a.startedAt)
      : s.mainTasks,
    running(): TaskItem[] { return this.tasks.filter((t) => t.status === 'running'); },
    runningCount(): number { return this.running.length; },
  },
  actions: {
    inspect(id: string) { this.inspectId = id; },
    async refresh() {
      if (!observing.has(this)) {
        try {
          if (fuApi.tasks?.onUpdate) {
            fuApi.tasks.onUpdate((ev: any) => this.applyEvent(ev));
            observing.add(this);
          }
        } catch (e) { /* A later refresh can retry the subscription. */ }
      }
      const request = advance(this);
      try {
        const list = await fuApi.tasks?.list?.();
        if (revisions.get(this) === request && Array.isArray(list)) this.mainTasks = list;
      } catch (e) { /* Preserve the last successful snapshot. */ }
      this.loaded = true;
    },
    applyEvent(ev: any) {
      if (ev && Array.isArray(ev.tasks)) {
        advance(this);
        this.mainTasks = ev.tasks;
      }
    },
    async cancel(id: string) {
      const local = this.assistant.find(item => item.id === id);
      if (local) {
        if (local.status !== 'running' || !local.cancelable) return {ok:false};
        this.cancelAssistant = id;
        return {ok:true};
      }
      try { return await fuApi.tasks?.cancel?.(id); } catch (e) { return { ok: false, error: String(e) }; }
    },
    async clearFinished() {
      this.assistant = this.assistant.filter(item => item.status === 'running');
      try {
        const r = await fuApi.tasks?.clearFinished?.();
        await this.refresh();
        return r || { ok: true, removed: 0 };
      } catch (e) { return { ok: false, error: String(e) }; }
    },
  },
});