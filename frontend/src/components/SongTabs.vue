<script setup>
// 多标签页：已打开曲目的浏览器式标签栏（切换 / 关闭 / 关闭全部 / 拖拽排序 / 键盘）。
// 标签只是曲目入口，不复制 song 数据；关闭标签不会删除曲目。
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import {pointerDrag} from '../core/direct-manipulation.js';
import Icon from './Icon.vue';
import { useAppStore } from '../stores/app';
import { useTabsStore } from '../stores/tabs';
import { matchShortcut } from '../core/app_shortcuts.js';
import { t } from '../core/i18n.js';

const app = useAppStore();
const store = useTabsStore();
import { useShortcutHints } from '../core/shortcut_hints.js';
const { keys: shortcuts } = useShortcutHints();
const dragId = ref('');
const dragOver = ref('');
const dragAfter = ref(false);
const pane = ref('');
const filter = ref('');
const filterEl = ref(null);
const overflow = ref(false);
const buttonPoint = ref({ x: 0, y: 0 });
const tabMenu = ref(null);
const tabMenuEl = ref(null);
const allMenuEl = ref(null);
const allBtnEl = ref(null);
// 关闭菜单后焦点回到打开它的控件（标签 / 「全部标签」按钮）：否则焦点掉回 body
const menuReturnEl = ref(null);
const scrollEl = ref(null);
const canLeft = ref(false);
const canRight = ref(false);
function menuPoint(el) {
  try { const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.bottom + 2) }; }
  catch (err) { return { x: 12, y: 12 }; }
}
/** 右键与 Shift+F10 共用：给菜单一个落点，并记住来源控件 */
function openTabMenu(e, tb) {
  const pt = (e.clientX || e.clientY) ? { x: e.clientX, y: e.clientY } : menuPoint(e.currentTarget);
  menuReturnEl.value = e.currentTarget || null;
  tabMenu.value = { x: pt.x, y: pt.y, tab: tb };
  focusMenu(tabMenuEl);
}
function closeTabMenu() { tabMenu.value = null; restoreMenuFocus(); }
async function focusMenu(elRef) {
  await nextTick();
  const el = elRef && elRef.value;
  if (!el) return;
  const r = el.getBoundingClientRect();
  const point = tabMenu.value || buttonPoint.value;
  point.x = Math.max(6, Math.min(point.x, window.innerWidth - r.width - 8));
  point.y = Math.max(6, Math.min(point.y, window.innerHeight - r.height - 8));
  const first = el.querySelector('input,button:not([disabled])');
  if (first) first.focus();
}
function restoreMenuFocus() {
  const el = menuReturnEl.value;
  menuReturnEl.value = null;
  try { if (el && el.isConnected && typeof el.focus === 'function') el.focus(); } catch (e) {}
}
/** 菜单内方向键 / Home / End；Esc 关闭并还焦点；Tab 离开即收起（非模态菜单的约定） */
function onMenuKey(e, elRef, close) {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
  if (e.key === 'Tab') { e.preventDefault(); close(); return; }
  if (e.target === filterEl.value) {
    if (e.key === 'Enter') {
      e.preventDefault();
      allMenuEl.value?.querySelector('.st-result')?.click();
    }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault(); e.stopPropagation();
  // 模板里 ref 会被解包成 DOM 元素，脚本里是 ref 对象 —— 两种都认
  const root = elRef && elRef.value ? elRef.value : (elRef && elRef.querySelector ? elRef : null);
  if (!root) return;
  const items = Array.from(root.querySelectorAll('input,button:not([disabled])'));
  if (!items.length) return;
  const i = items.indexOf(document.activeElement);
  let n = 0;
  if (e.key === 'ArrowUp') n = i <= 0 ? items.length - 1 : i - 1;
  else if (e.key === 'ArrowDown') n = (i < 0 || i === items.length - 1) ? 0 : i + 1;
  else if (e.key === 'End') n = items.length - 1;
  items[n].focus();
}
/** 标签栏的键盘模型：tablist 用左右方向键在标签间移动并切换，Home/End 到首尾，Delete 关闭 */
function onTabKey(e, tb, i) {
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
  const list = store.tabs;
  if (!list.length) return;
  if (e.key === 'F10' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); openTabMenu(e, tb); return; }
  if(e.altKey && ['ArrowLeft','ArrowRight'].includes(e.key)){
    e.preventDefault();e.stopPropagation();
    shiftTab(tb,e.key==='ArrowLeft'?-1:1);
    return;
  }
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault(); e.stopPropagation();
    if (!e.repeat) void pick(tb.id);
    return;
  }
  let next = -1;
  if (e.key === 'ArrowRight') next = (i + 1) % list.length;
  else if (e.key === 'ArrowLeft') next = (i - 1 + list.length) % list.length;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = list.length - 1;
  if (next >= 0) {
    e.preventDefault(); e.stopPropagation();
    const target = list[next];
    if (!target) return;
    void pick(target.id);
    // 切换后焦点跟到新标签（tabindex 只在激活项上，不然焦点会留在 -1 的节点上）
    nextTick(() => {
      const root = scrollEl.value;
      const el = root && root.querySelectorAll('.song-tab')[next];
      if (el && el.focus) el.focus();
    });
    return;
  }
  if (e.key === 'Delete') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) closeTab(e, tb.id); }
}
function menuAction(action) {
  const id = tabMenu.value?.tab.id;
  closeTabMenu();
  const tb = store.tabs.find(x => x.id === id);
  if (!tb) return;
  if(action==='prev'||action==='next')shiftTab(tb,action==='prev'?-1:1);
  else if (action === 'pin') store.togglePin(id);
  else if (action === 'keep') store.keep(id);
  else if (action === 'group') void editGroup(tb);
  else if (action === 'ungroup') setGroup(id, '');
  else if (action === 'close') closeTab(null, id);
  else if (action === 'all') store.clear();
  else {
    const previous = store.activeId;
    store.closeSide(id, action, app.playing);
    syncAfterClose(previous);
  }
}
const GROUP_KEY = 'fufumidi_tab_groups_v1';
const groups = ref((() => { try { const j = JSON.parse(localStorage.getItem(GROUP_KEY) || '{}'); return j && typeof j === 'object' ? j : {}; } catch (e) { return {}; } })());
function groupOf(id) {
  const value = groups.value[id];
  return typeof value === 'string' ? value : '';
}
function setGroup(id, value) {
  if (value) {
    store.keep(id);
    groups.value[id] = value;
  } else delete groups.value[id];
  try { localStorage.setItem(GROUP_KEY, JSON.stringify(groups.value)); } catch (_) {}
}
async function editGroup(tb) {
  const cur = groupOf(tb.id);
  const name = await app.promptDialog({ title: t('标签分组'), msg: t('给这个标签设置分组名；留空取消分组'), value: cur });
  if (name === null) return;
  if (store.tabs.some(tab => tab.id === tb.id)) setGroup(tb.id, String(name).trim());
}
// 所有标签都渲染在可滚动条里，不再折叠成「更多」；溢出用左右箭头和全部标签菜单。
function groupColor(id) {
  const name = groupOf(id);
  if (!name) return 'transparent';
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return 'hsl(' + h + ' 64% 58%)';
}
function updateArrows() {
  const el = scrollEl.value; if (!el) return;
  // 箭头占用的宽度也计入可用宽度，避免刚好卡在显示阈值时反复闪烁。
  const arrows = el.parentElement.querySelectorAll('.st-arrow');
  const width = Array.from(arrows).reduce((w, item) => w + item.offsetWidth + 2, el.clientWidth);
  overflow.value = el.scrollWidth > width + 2;
  canLeft.value = el.scrollLeft > 2;
  canRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
}
function scrollTabs(dir) {
  const el = scrollEl.value;
  if (!el) return;
  const reduced = document.documentElement.classList.contains('reduce-motion') ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  el.scrollBy({ left: dir * Math.max(180, el.clientWidth * 0.55), behavior: reduced ? 'instant' : 'smooth' });
}
function onWheel(e) { const el = scrollEl.value; if (!el) return; if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { el.scrollLeft += e.deltaY; e.preventDefault(); } }
function ensureActiveVisible() {
  const el = scrollEl.value; if (!el) return;
  const node = el.querySelector('.song-tab.on');
  if (node) {
    const rect = node.getBoundingClientRect();
    const viewport = el.getBoundingClientRect();
    if (rect.right > viewport.right) el.scrollLeft += Math.ceil(rect.right - viewport.right);
    else if (rect.left < viewport.left) el.scrollLeft -= Math.ceil(viewport.left - rect.left);
  }
  updateArrows();
}
const pageSize = 60;
const limit = ref(pageSize);
const normalized = text => String(text ?? '').normalize('NFKC').toLowerCase();
const query = computed(() => normalized(filter.value).trim());
watch([query, pane], () => {
  limit.value = pageSize;
  if (allMenuEl.value) allMenuEl.value.scrollTop = 0;
});
function matchesTab(tb) {
  return !query.value || normalized(tb.name).includes(query.value) || normalized(groupOf(tb.id)).includes(query.value);
}
// Search across playlists without changing the playlist's playing queue or search field.
const catalog = computed(() => {
  if (pane.value !== 'new') return [];
  const q = query.value;
  const hits = [];
  const tags = q ? app.tagsMap() : null;
  for (const song of app.songs) {
    if (song.studioOnly) continue;
    if (!matchesTab(song)) {
      const meta = tags[song.id];
      if (!meta || ![meta.artist,meta.album,meta.genre,...(Array.isArray(meta.tags) ? meta.tags : [])]
        .some(value => normalized(value).includes(q))) continue;
    }
    hits.push(song);
    if (hits.length > limit.value) break;
  }
  return hits;
});
const results = computed(() => pane.value === 'new'
  ? catalog.value.slice(0,limit.value) : pane.value ? store.tabs.filter(matchesTab) : []);
const recent = computed(() => store.closed.map(item => item.tab).filter(matchesTab));
async function loadMore() {
  const old = limit.value;
  limit.value += pageSize;
  await nextTick();
  allMenuEl.value?.querySelectorAll('.st-result')[old]?.focus();
}
function showPane(kind, source = allBtnEl.value) {
  if (pane.value === kind) { closeAllMenu(); return; }
  tabMenu.value = null;
  filter.value = '';
  pane.value = kind;
  menuReturnEl.value = source;
  buttonPoint.value = menuPoint(source);
  focusMenu(allMenuEl);
}
function closeAllMenu() { pane.value = ''; restoreMenuFocus(); }
async function openSong(id) {
  closeAllMenu();
  const song = app.songs.find(s => s.id === id);
  if (!song) { store.forget(id); return; }
  if (app.currentId === id) store.open(id, song.name);
  else await app.selectSong(id);
}
async function pick(id) {
  if (!store.tabs.some(tb => tb.id === id)) return;
  closeAllMenu();
  // 重选正在播放的曲目不重置进度。选择失败或过期时保留真实的激活页。
  if (id === app.currentId) { store.activate(id); return; }
  await app.selectSong(id, 'tab');
}
async function syncAfterClose(previous) {
  const target = store.activeId;
  if (previous === target || !target || app.playing) return;
  await pick(target);
  if (store.activeId === target && app.currentId !== target) store.deactivate();
}
function closeTab(e, id) {
  e?.stopPropagation();
  if (store.tabs.find(t => t.id === id)?.pinned) return;
  const previous = store.activeId;
  store.close(id, app.playing);
  void syncAfterClose(previous);
}
function nextTab(tb,delta) {
  const i=store.tabs.findIndex(x=>x.id===tb.id);
  const other=store.tabs[i+delta];
  return i>=0&&other&&!!other.pinned===!!tb.pinned?other:null;
}
function shiftTab(tb,delta) {
  const to=nextTab(tb,delta);
  if(to)store.dropAt(tb.id,to.id,delta>0);
}
const tabGhost=ref(null);
let edgeFrame=0, pairTarget=null, lastMove=0;
function targetAt(s) {
  const hit=document.elementFromPoint(s.x,s.y);
  const row=hit?.closest('.song-tab[data-song-id]');
  if(row && scrollEl.value?.contains(row)) {
    const other=store.tabs.find(x=>x.id===row.dataset.songId);
    if(!other||other.id===s.payload.id||!!other.pinned!==s.payload.pinned)return null;
    const rect=row.getBoundingClientRect();
    return {id:other.id,after:s.x>rect.left+rect.width/2};
  }
  const pair=hit?.closest('[data-pair-target]');
  if(pair&&app.midiSongs.some(x=>x.id===s.payload.id))return {pair};
  return null;
}
function showDrop(s) {
  const target=targetAt(s);
  if(pairTarget!==target?.pair){
    pairTarget?.classList.remove('midi-tab-target');
    pairTarget=target?.pair;
    pairTarget?.classList.add('midi-tab-target');
  }
  dragOver.value=target?.id||'';
  dragAfter.value=!!target?.after;
  tabGhost.value={name:s.payload.name,valid:!!target,pair:!!target?.pair,
    style:{transform:'translate3d('+(s.payload.left+s.dx)+'px,'+(s.payload.top+s.dy)+'px,0)',width:s.payload.width+'px'}};
}
function slide(now){
  const s=tabDrag.state;
  if(!s||!s.moved||!scrollEl.value)return;
  const b=scrollEl.value.getBoundingClientRect(),margin=Math.min(36,b.width*.25);
  const amount=(s.y>=b.top&&s.y<=b.bottom&&s.x>=b.left&&s.x<=b.right)?
    Math.max(0,s.x-b.right+margin)-Math.max(0,b.left+margin-s.x):0;
  if(amount){scrollEl.value.scrollLeft+=amount/margin*Math.min(32,now-lastMove)*.7;showDrop(s);}
  lastMove=now;edgeFrame=requestAnimationFrame(slide);
}
function onDragEnd() {
  cancelAnimationFrame(edgeFrame);edgeFrame=0;
  pairTarget?.classList.remove('midi-tab-target');pairTarget=null;
  dragId.value=dragOver.value='';tabGhost.value=null;
}
const tabDrag=pointerDrag({
  capture:false,
  start(e){
    if(e.target.closest('button'))return false;
    const item=store.tabs.find(x=>x.id===e.currentTarget.dataset.songId);
    if(!item)return false;
    const {left,top,width}=e.currentTarget.getBoundingClientRect();
    return {id:item.id,pinned:!!item.pinned,name:item.name,left,top,width};
  },
  move(e,s){
    dragId.value=s.payload.id;
    showDrop(s);
    if(!edgeFrame){lastMove=performance.now();edgeFrame=requestAnimationFrame(slide);}
  },
  commit(e,s){
    const to=targetAt(s),id=s.payload.id;
    onDragEnd();
    if(to?.pair)to.pair.dispatchEvent(new CustomEvent('fufu-pair-midi',{bubbles:true,detail:{midiId:id}}));
    else if(to)store.dropAt(id,to.id,to.after);
  },
  cancel:onDragEnd,
});
function cycle(dir) {
  const list = store.tabs;
  const i = list.findIndex(t => t.id === store.activeId);
  const next = list[i < 0 ? (dir === 1 ? 0 : list.length - 1) : (i + dir + list.length) % list.length];
  if (next) void pick(next.id);
}
function onKeydown(e) {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Escape' && !e.isComposing && (tabMenu.value || pane.value)) {
    e.preventDefault(); e.stopPropagation();
    if (tabMenu.value) closeTabMenu(); else closeAllMenu();
    return;
  }
  const action = matchShortcut(e);
  if (!action.startsWith('tab')) return;
  e.preventDefault(); e.stopPropagation();
  if (tabMenu.value) closeTabMenu();
  if (action === 'tabNew') showPane('new');
  else if (action === 'tabReopen') { if (store.closed.length) void openSong(store.closed[0].tab.id); }
  else if (action === 'tabClose') closeTab(e, store.activeId);
  else cycle(action === 'tabPrev' ? -1 : 1);
}
let ro = null;
onMounted(() => {
  window.addEventListener('keydown', onKeydown, true);
  nextTick(updateArrows);
  try { ro = new ResizeObserver(ensureActiveVisible); if (scrollEl.value) ro.observe(scrollEl.value); } catch (e) {}
});
onBeforeUnmount(() => { tabDrag.cancel('unmount');onDragEnd(); window.removeEventListener('keydown', onKeydown, true); try { ro && ro.disconnect(); } catch (e) {} });
watch(() => store.tabs.map(tab => [tab.id, tab.name, tab.pinned, tab.preview, groupOf(tab.id)]), () => {
  if (dragId.value && !store.tabs.some(tb => tb.id === dragId.value)) tabDrag.cancel('deleted');
  if (tabMenu.value && !store.tabs.includes(tabMenu.value.tab)) closeTabMenu();
  nextTick(() => { updateArrows(); ensureActiveVisible(); });
});
// 仅在焦点原本位于标签栏时跟随切换或关闭，不抢走其他控件的焦点。
// ★ 不要依赖 overflow.value：updateArrows() 会改它，而回调里又调用 ensureActiveVisible→updateArrows，
//   会变成 watch→nextTick→改 overflow→watch 的无限自激（启动时把渲染进程卡死）。
watch(() => [store.activeId, store.tabs.length], () => {
  const source = document.activeElement;
  const inside = scrollEl.value?.contains(source);
  nextTick(() => {
    if (inside && (document.activeElement === source || document.activeElement === document.body)) {
      const target = scrollEl.value?.querySelector('.song-tab[tabindex="0"]') || allBtnEl.value;
      target?.focus({ preventScroll: true });
    }
    ensureActiveVisible();
  });
});
</script>

<template>
  <Teleport to="body">
    <div v-if="tabGhost" class="st-floating" :class="{invalid:!tabGhost.valid}" :style="tabGhost.style" aria-hidden="true">
      {{tabGhost.pair?t('关联 MIDI'):tabGhost.name}}
    </div>
  </Teleport>
  <div class="song-tabs" data-guide="song-tabs">
    <button v-if="overflow" class="st-arrow" :disabled="!canLeft" :title="t('向左滚动标签')" :aria-label="t('向左滚动标签')" @click="scrollTabs(-1)"><Icon name="back" :size="16" /></button>
    <div ref="scrollEl" class="st-scroll" role="tablist" :aria-label="t('已打开曲目')" @scroll="updateArrows" @wheel="onWheel" v-slide-tabs="'tab'"
         >
      <div v-for="(tb, i) in store.tabs" :key="tb.id" class="song-tab" :class="{ on: store.activeId === tb.id, dragging: dragId === tb.id, over: dragOver === tb.id, after: dragOver === tb.id && dragAfter, pinned: tb.pinned, preview: tb.preview }"
           :style="{ '--tab-group': groupColor(tb.id) }"
           role="tab" :aria-selected="store.activeId === tb.id" :tabindex="store.activeId === tb.id || (!store.activeId && i === 0) ? 0 : -1" :data-song-id="tb.id" :title="tb.name + (tb.preview ? ' · ' + t('连播临时标签，双击保留') : '') + (groupOf(tb.id) ? ' · ' + groupOf(tb.id) : '')"
           @pointerdown="tabDrag.down" @click="pick(tb.id)" @dblclick="store.keep(tb.id)"
           @keydown="onTabKey($event, tb, i)"
           @auxclick="$event.button === 1 && closeTab($event, tb.id)"
           @contextmenu.prevent="openTabMenu($event, tb)" >
        <Icon v-if="tb.pinned" name="pin" :size="13" class="st-pin" />
        <Icon v-else-if="tb.preview" name="loop" :size="13" class="st-pin" />
        <Icon v-else name="music" :size="13" />
        <Icon v-if="app.playing && app.currentId === tb.id" name="volume" :size="13" class="st-playing" />
        <span v-if="groupOf(tb.id)" class="st-group" :title="t('分组：') + groupOf(tb.id)">{{ groupOf(tb.id).slice(0, 4) }}</span>
        <span class="st-name">{{ tb.name }}</span>
        <button v-if="!tb.pinned" tabindex="-1" @keydown.stop class="st-close" data-guide="song-tab-close" :title="t('关闭此标签')" :aria-label="t('关闭此标签')" @click="closeTab($event, tb.id)">
          <Icon name="close" :size="16" />
        </button>
      </div>
    </div>
    <button v-if="overflow" class="st-arrow" :disabled="!canRight" :title="t('向右滚动标签')" :aria-label="t('向右滚动标签')" @click="scrollTabs(1)"><Icon name="forward" :size="16" /></button>
    <button class="st-tool st-new" :aria-label="t('新建曲目标签')" :title="[t('新建曲目标签'), shortcuts.tabNew].filter(Boolean).join(' · ')"
            aria-haspopup="dialog" :aria-expanded="pane === 'new'" @click="showPane('new', $event.currentTarget)">
      <Icon name="plus" :size="17" />
    </button>
    <button v-if="store.tabs.length || store.closed.length" ref="allBtnEl" class="st-tool st-all" :title="t('全部标签')" :aria-label="t('全部标签')" aria-haspopup="dialog"
            :aria-expanded="pane === 'all'" @click="showPane('all')">
      <span v-if="store.tabs.length">{{ store.tabs.length }}</span><Icon name="chevron" :size="14" />
    </button>
  </div>

  <Teleport to="body">
    <div v-if="tabMenu" class="st-menu-mask" @click="closeTabMenu" @contextmenu.prevent="closeTabMenu"></div>
    <Transition name="mnu">
    <div v-if="tabMenu" ref="tabMenuEl" class="st-menu" role="menu" :aria-label="t('操作')" :style="{ left: tabMenu.x + 'px', top: tabMenu.y + 'px' }"
         @keydown="onMenuKey($event, tabMenuEl, closeTabMenu)">
      <button v-if="tabMenu.tab.preview" class="st-menu-item" @click="menuAction('keep')"><Icon name="music" :size="14" />{{ t('保留此标签') }}</button>
      <button class="st-menu-item" @click="menuAction('pin')"><Icon name="pin" :size="14" />{{ tabMenu.tab.pinned ? t('取消固定') : t('固定标签') }}</button>
      <button class="st-menu-item" @click="menuAction('group')"><Icon name="folder" :size="14" />{{ t('设置分组') }}</button>
      <button v-if="groupOf(tabMenu.tab.id)" class="st-menu-item" @click="menuAction('ungroup')"><Icon name="minus" :size="14" />{{ t('取消分组') }}</button>
      <span class="st-menu-sep"></span>
      <button class="st-menu-item" :disabled="tabMenu.tab.pinned" @click="menuAction('close')">{{ t('关闭标签') }}<kbd>{{ shortcuts.tabClose }}</kbd></button>
      <button class="st-menu-item" :disabled="!nextTab(tabMenu.tab,-1)" @click="menuAction('prev')">{{t('向左移动')}} · Alt ←</button>
      <button class="st-menu-item" :disabled="!nextTab(tabMenu.tab,1)" @click="menuAction('next')">{{t('向右移动')}} · Alt →</button>
      <button class="st-menu-item" @click="menuAction('others')">{{ t('关闭其他标签') }}</button>
      <button class="st-menu-item" @click="menuAction('left')">{{ t('关闭左侧标签') }}</button>
      <button class="st-menu-item" @click="menuAction('right')">{{ t('关闭右侧标签') }}</button>
      <button class="st-menu-item" @click="menuAction('all')">{{ t('关闭全部标签（保留固定）') }}</button>
      <button class="st-menu-item" :disabled="!store.closed.length" @click="closeTabMenu(); openSong(store.closed[0].tab.id)">{{ t('恢复关闭的标签') }}<kbd>{{ shortcuts.tabReopen }}</kbd></button>
    </div>
    </Transition>
    <div v-if="pane" class="st-menu-mask" @click="closeAllMenu" @contextmenu.prevent="closeAllMenu"></div>
    <Transition name="mnu">
    <div v-if="pane" ref="allMenuEl" class="st-menu st-all-menu" role="dialog"
         :aria-label="pane === 'new' ? t('新建曲目标签') : t('全部标签')"
         :style="{ left: buttonPoint.x + 'px', top: buttonPoint.y + 'px' }"
         @keydown="onMenuKey($event, allMenuEl, closeAllMenu)">
      <label class="st-search"><Icon name="search" :size="15" />
        <input ref="filterEl" v-model="filter" type="search" :placeholder="pane === 'new' ? t('搜索曲目') : t('搜索标签或分组')"
               :aria-label="pane === 'new' ? t('搜索曲目') : t('搜索标签或分组')" />
      </label>
      <div class="st-menu-title">{{ pane === 'new' ? t('曲库') : t('全部标签') }}</div>
      <button v-for="tb in results" :key="tb.id" class="st-menu-item st-result" :class="{ on: store.activeId === tb.id }"
              :title="tb.name" @click="pane === 'new' ? openSong(tb.id) : pick(tb.id)">
        <Icon :name="tb.pinned ? 'pin' : tb.preview ? 'loop' : 'music'" :size="14" />
        <span class="st-all-name">{{ tb.name }}</span>
        <span v-if="groupOf(tb.id)" class="st-all-group">{{ groupOf(tb.id) }}</span>
        <Icon v-if="store.activeId === tb.id" name="check" :size="14" />
      </button>
      <button v-if="catalog.length > limit" class="st-menu-item st-more" @click="loadMore">{{ t('显示更多结果') }}</button>
      <div v-if="!results.length" class="st-menu-title">{{ t('没有匹配的曲目') }}</div>
      <button v-if="pane === 'new'" class="st-menu-item" @click="closeAllMenu(); app.setView('music')"><Icon name="folder" :size="14" />{{ t('打开曲库') }}</button>
      <template v-else>
        <button v-if="store.tabs.some(tb => !tb.pinned)" class="st-menu-item" @click="closeAllMenu(); store.clear()">{{ t('关闭全部标签（保留固定）') }}</button>
        <div v-if="recent.length" class="st-menu-title">{{ t('最近关闭') }}<kbd>{{ shortcuts.tabReopen }}</kbd></div>
        <button v-for="tb in recent" :key="'closed:' + tb.id" class="st-menu-item st-result" :title="tb.name" @click="openSong(tb.id)">
          <Icon name="undo" :size="14" /><span class="st-all-name">{{ tb.name }}</span>
          <span v-if="groupOf(tb.id)" class="st-all-group">{{ groupOf(tb.id) }}</span>
        </button>
      </template>
    </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.song-tabs { display: flex; align-items: center; width: 100%; min-width: 0; gap: 2px; }
.st-scroll { display: flex; min-width: 0; overflow-x: auto; scrollbar-width: none; gap: 2px; padding: 2px 0; }
.st-scroll::-webkit-scrollbar { display: none; }
.song-tab { position: relative; display: flex; align-items: center; gap: var(--sp-1); flex: 1 1 196px; min-width: 116px; max-width: 236px; height: 34px; padding: 0 6px 0 10px; border: 1px solid transparent; border-radius: var(--r-md); color: var(--text2); font-size: var(--fs-sm); cursor: pointer; }
.song-tab:not(.on)::after { content: ''; width: 1px; position: absolute; right: -2px; top: 7px; bottom: 7px; background: var(--hairline); }
.song-tab:hover, .st-tool:hover:not(:disabled), .st-arrow:hover:not(:disabled), .st-menu-item:hover:not(:disabled) { background: var(--surface-soft); color: var(--text); }
.song-tab.on, .st-result.on { background: color-mix(in srgb, var(--accent-sapphire) 13%, var(--surface)); border-color: color-mix(in srgb, var(--accent-sky) 35%, var(--hairline)); color: var(--text); }
.song-tab.on { box-shadow: inset 0 -2px 0 var(--accent-sky); }
.song-tab.on:not(.pinned) { min-width: min(158px, 45vw); }
.song-tab.preview .st-name { font-style: italic; }
.song-tab.pinned { flex: 0 1 136px; min-width: 96px; padding-right: 10px; }
/* 组名最多四字，列表溢出时仍给曲名和固定图标留出空间。 */
.song-tab:has(.st-group) { min-width: 160px; }
.song-tab.pinned:has(.st-group) { min-width: 138px; }
.song-tab:focus-visible, .st-menu-item:focus-visible { outline: 2px solid var(--ink); outline-offset: -3px; }
.song-tab.dragging { opacity: .45; }
.song-tab.over::before { content: ''; position: absolute; inset-block: 2px; inset-inline-start: -1px; width: 3px; border-radius: var(--r-sm); background: var(--accent-sky); }
.song-tab.over.after::before { inset-inline-start: auto; inset-inline-end: -1px; }
.st-group { color: var(--text2); font-size: var(--fs-xs); max-width: 44px; padding-left: 4px; border-left: 3px solid var(--tab-group); }
.st-group, .st-name, .st-all-name, .st-all-group { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-name, .st-all-name { flex: 1; }
.st-pin, .st-playing { flex: none; color: var(--text2); }
.st-tool, .st-arrow, .st-close { flex: none; display: inline-flex; align-items: center; justify-content: center; height: 30px; width: 30px; padding: 0; border: none; background: transparent; color: var(--text2); cursor: pointer; border-radius: var(--r-sm); }
.st-arrow, .st-close { width: 26px; height: 26px; }
.st-close:hover { background: color-mix(in srgb, var(--accent-red) 17%, var(--surface)); color: var(--text); }
.st-all { margin-left: auto; gap: var(--sp-1); width: auto; min-width: 30px; padding-inline: 6px; font-size: var(--fs-xs); font-family: var(--font-num); }
.st-menu-mask { position: fixed; inset: 0; z-index: calc(var(--z-overlay) - 1); }
.st-menu { position: fixed; z-index: var(--z-overlay); max-height: min(460px, 80vh); max-width: calc(100vw - 16px); overflow-y: auto; min-width: min(230px, 85vw); padding: 5px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface); box-shadow: var(--shadow-lg); }
.st-all-menu { width: min(340px, 90vw); }
.st-search { display: flex; align-items: center; position: sticky; top: -5px; z-index: 1; padding: 6px; gap: var(--sp-1); background: var(--surface); color: var(--text2); }
.st-search input { min-width: 0; flex: 1; padding: 6px 8px; background: var(--canvas); color: var(--text); border-radius: var(--r-sm); border: 1px solid var(--hairline); }
.st-search input:focus { outline: 2px solid var(--accent-sky); outline-offset: 1px; }
.st-menu-title, .st-menu-item { display: flex; width: 100%; align-items: center; gap: var(--sp-2); border: 0; background: transparent; color: var(--text2); padding: 8px; border-radius: var(--r-sm); font-size: var(--fs-sm); text-align: left; cursor: pointer; }
.st-menu-title { font-size: var(--fs-xs); color: var(--text3); cursor: default; }
.st-menu-sep { display: block; height: 1px; background: var(--hairline); margin: 3px 4px; }
.st-menu-item:disabled, .st-arrow:disabled { opacity: .45; cursor: default; }
.st-all-group { max-width: 90px; font-size: var(--fs-xs); }
kbd { margin-left: auto; color: var(--text3); font-size: var(--fs-xs); }
@media (max-width: 760px) { .st-arrow { display: none; } .song-tab { max-width: 165px; } }
.song-tab{touch-action:pan-y;cursor:grab;}
.st-floating{position:fixed;z-index:13000;pointer-events:none;left:0;top:0;height:32px;line-height:32px;white-space:nowrap;
  overflow:hidden;text-overflow:ellipsis;border:1px solid var(--accent);color:var(--ink);background:var(--surface);
  padding:0 var(--sp-2);font-size:var(--fs-sm);border-radius:var(--r-sm);box-sizing:border-box;box-shadow:0 5px 16px var(--shade);}
.st-floating.invalid{border-color:var(--hairline);opacity:.8;}
:global(.midi-tab-target){outline:2px solid var(--accent);outline-offset:-2px;}
</style>
