// 曲目标签仅保存入口。显式打开的曲目不会因连播或数量增长而被挤掉。
import { defineStore } from 'pinia';
import { ref } from 'vue';

type Tab = { id: string; name: string; pinned?: boolean; preview?: boolean };
type Closed = { tab: Tab; index: number; before?: string };
const KEY = 'fufumidi.song-tabs.v1';
const HISTORY_LIMIT = 20;

function read() {
  const tabs: Tab[] = [];
  const closed: Closed[] = [];
  const seen = new Set<string>();
  let activeId = '';
  let hasPreview = false;
  function valid(raw: any): Tab | null {
    if (!raw || typeof raw.name !== 'string' || !['number', 'string'].includes(typeof raw.id)) return null;
    const id = String(raw.id);
    if (!id || seen.has(id)) return null;
    seen.add(id);
    return { id, name: raw.name || id, pinned: !!raw.pinned };
  }
  try {
    const data = JSON.parse(localStorage.getItem(KEY) || '{}');
    for (const raw of Array.isArray(data?.tabs) ? data.tabs : []) {
      const tab = valid(raw);
      if (!tab) continue;
      if (raw.preview && !tab.pinned && !hasPreview) tab.preview = hasPreview = true;
      tabs.push(tab);
    }
    tabs.sort((a, b) => Number(b.pinned) - Number(a.pinned));
    if (seen.has(String(data?.activeId))) activeId = String(data.activeId);
    for (const item of Array.isArray(data?.closed) ? data.closed : []) {
      if (closed.length >= HISTORY_LIMIT) break;
      const tab = valid(item?.tab);
      if (tab) closed.push({
        tab, index: Number.isInteger(item.index) ? item.index : tabs.length,
        before: typeof item.before === 'string' ? item.before : undefined,
      });
    }
  } catch (_) { /* 启动不依赖浏览器存储可用性 */ }
  return { tabs, closed, activeId };
}

export const useTabsStore = defineStore('songTabs', () => {
  const boot = read();
  const tabs = ref<Tab[]>(boot.tabs);
  const closed = ref<Closed[]>(boot.closed);
  const activeId = ref(boot.activeId);
  function persist() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ tabs: tabs.value, activeId: activeId.value, closed: closed.value }));
    } catch (_) { /* 存储已满时仍可在当前窗口使用 */ }
  }
  function find(id: string) { return tabs.value.find(t => t.id === id); }
  function insert(tab: Tab, index: number) {
    const pins = tabs.value.filter(t => t.pinned).length;
    const at = tab.pinned ? Math.min(pins, Math.max(index, 0)) : Math.max(pins, index);
    tabs.value.splice(at, 0, tab);
  }
  // 从最近关闭列表跳着恢复时，原索引已被之前关闭的标签挤占。
  // 沿右邻找到第一张仍在的标签，旧存档或右邻已移出曲库时才回退到原索引。
  function restoreIndex(item: Closed) {
    let right = item.before;
    const seen = new Set([item.tab.id]);
    while (right && !seen.has(right)) {
      const pos = tabs.value.findIndex(tab => tab.id === right);
      if (pos >= 0) return pos;
      seen.add(right);
      right = closed.value.find(entry => entry.tab.id === right)?.before;
    }
    return item.index;
  }
  function select(raw: string | number, name: string, preview: boolean) {
    const id = String(raw ?? '');
    if (!id) return;
    const hit = find(id);
    if (preview) {
      // 自动播放命中已打开的页时也移除上一首的临时页，不污染关闭历史。
      const old = tabs.value.findIndex(t => t.preview && t.id !== id);
      if (old >= 0) tabs.value.splice(old, 1);
    }
    if (hit) {
      if (name) hit.name = name;
      if (!preview) delete hit.preview;
    } else {
      const prior = closed.value.find(item => item.tab.id === id);
      if (!preview && prior) insert({ ...prior.tab, name: name || prior.tab.name }, restoreIndex(prior));
      else tabs.value.push({ id, name: name || id, preview });
    }
    closed.value = closed.value.filter(item => item.tab.id !== id);
    activeId.value = id;
    persist();
  }
  function open(id: string | number, name: string) { select(id, name, false); }
  function follow(id: string | number, name: string) { select(id, name, true); }
  function restoreCurrent(id: string | number, name: string) {
    const tab = find(String(id));
    if (tab) select(id, name, !!tab.preview);
    else if (closed.value.some(item => item.tab.id === String(id))) {
      activeId.value = '';
      persist();
    } else follow(id, name);
  }
  function deactivate() { activeId.value = ''; persist(); }
  function activate(id: string | number) {
    if (!find(String(id))) return false;
    activeId.value = String(id);
    persist();
    return true;
  }
  function keep(id: string | number) {
    const tab = find(String(id));
    if (!tab?.preview) return;
    delete tab.preview;
    persist();
  }
  function togglePin(raw: string | number) {
    const tab = find(String(raw));
    if (!tab) return false;
    const index = tabs.value.indexOf(tab);
    tabs.value.splice(index, 1);
    delete tab.preview;
    tab.pinned = !tab.pinned;
    insert(tab, tab.pinned ? tabs.value.length : 0);
    persist();
    return true;
  }
  function remove(shouldClose: (tab: Tab, i: number) => boolean, fallback?: string) {
    const removed: Closed[] = [];
    const before = tabs.value;
    const active = before.findIndex(t => t.id === activeId.value);
    const rest = before.filter((tab, index) => {
      if (!shouldClose(tab, index)) return true;
      removed.push({ tab: { id: tab.id, name: tab.name, pinned: tab.pinned }, index, before: before[index + 1]?.id });
      return false;
    });
    if (!removed.length) return 0;
    tabs.value = rest;
    // 批量关闭按原顺序恢复，先恢复的标签不会挤掉后续位置。
    closed.value = removed.concat(closed.value).slice(0, HISTORY_LIMIT);
    if (active >= 0 && !find(activeId.value)) {
      activeId.value = fallback ?? (rest[Math.min(active, rest.length - 1)]?.id || '');
    }
    persist();
    return removed.length;
  }
  function close(id: string | number, preservePlayback = false) {
    return !!remove(t => t.id === String(id), preservePlayback ? '' : undefined);
  }
  function closeSide(id: string | number, side: 'left' | 'right' | 'others', preservePlayback = false) {
    const pos = tabs.value.findIndex(t => t.id === String(id));
    if (pos < 0) return 0;
    return remove((t, i) => !t.pinned && (side === 'left' ? i < pos : side === 'right' ? i > pos : i !== pos),
      preservePlayback ? '' : String(id));
  }
  function closeRight(id: string | number) { return closeSide(id, 'right'); }
  function closeOthers(id: string | number) { return closeSide(id, 'others'); }
  function clear(keepPinned = true) { remove(t => !keepPinned || !t.pinned, ''); }
  function move(from: number, to: number) {
    if (!Number.isInteger(from) || !Number.isInteger(to) || !tabs.value[from] || !tabs.value[to] || from === to) return;
    const [item] = tabs.value.splice(from, 1);
    if (!item) return;
    delete item.preview;
    insert(item, to);
    persist();
  }
  function dropAt(source: string, target: string, after: boolean) {
    const from = tabs.value.findIndex(tab => tab.id === source);
    const at = tabs.value.findIndex(tab => tab.id === target);
    if (from < 0 || at < 0 || from === at) return;
    const item = tabs.value[from];
    const neighbor = tabs.value[at];
    if (!item || !neighbor || !!item.pinned !== !!neighbor.pinned) return;
    move(from, at + Number(after) - Number(from < at));
  }
  function prune(ok: (id: string) => boolean) {
    const before = tabs.value.length;
    tabs.value = tabs.value.filter(t => ok(t.id));
    closed.value = closed.value.filter(item => ok(item.tab.id));
    if (!find(activeId.value)) activeId.value = '';
    persist();
    return before - tabs.value.length;
  }
  function forget(id: string | number) { return prune(key => key !== String(id)); }
  function hydrate(availableIds: Array<string | number> = []) {
    const ok = new Set(availableIds.map(String));
    return prune(id => ok.has(id));
  }
  return { tabs, closed, activeId, open, follow, restoreCurrent, activate, deactivate, keep, close, closeOthers,
    closeRight, closeSide, togglePin, move, dropAt, forget, hydrate, clear };
});
