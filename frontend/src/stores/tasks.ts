// C2 TaskCenter 前端 store：任务列表来自主进程（离开页面不丢），事件 10Hz 合并广播。
import { defineStore } from 'pinia';
import { fuApi } from '../api';

import type { TaskItem } from '../types/ipc';
export type { TaskItem } from '../types/ipc';

let bound = false;

export const useTasksStore = defineStore("tasks", {
  state: () => ({
    tasks: [] as TaskItem[],
    loaded: false,
    inspectId: '',
  }),
  getters: {
    running: (s) => s.tasks.filter((t) => t.status === 'running'),
    runningCount(): number { return this.running.length; },
  },
  actions: {
    inspect(id: string) { this.inspectId = id; },
    async refresh() {
      try {
        const list = await fuApi.tasks?.list?.();
        if (Array.isArray(list)) this.tasks = list;
      } catch (e) { /* 主进程不可用时保持空列表 */ }
      this.loaded = true;
      if (!bound) {
        bound = true;
        try {
          fuApi.tasks?.onUpdate?.((ev: any) => { if (ev && Array.isArray(ev.tasks)) this.tasks = ev.tasks; });
        } catch (e) {}
      }
    },
    applyEvent(ev: any) {
      if (ev && Array.isArray(ev.tasks)) this.tasks = ev.tasks;
    },
    async cancel(id: string) {
      try { return await fuApi.tasks?.cancel?.(id); } catch (e) { return { ok: false, error: String(e) }; }
    },
    async clearFinished() {
      try {
        const r = await fuApi.tasks?.clearFinished?.();
        await this.refresh();
        return r || { ok: true, removed: 0 };
      } catch (e) { return { ok: false, error: String(e) }; }
    },
  },
});