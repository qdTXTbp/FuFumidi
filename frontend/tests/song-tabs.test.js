// P1-14 多标签页 store：打开/激活/关闭/与曲库对齐（Pinia 内存态，无需浏览器）
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { useTabsStore } from '../src/stores/tabs.ts';

function fresh() {
  setActivePinia(createPinia());
  return useTabsStore();
}

test('P1-14 标签：打开新标签并激活；重复打开只激活不重复', () => {
  const s = fresh();
  s.open('a', '曲目 A');
  s.open('b', '曲目 B');
  assert.deepEqual(s.tabs.map((x) => x.id), ['a', 'b']);
  assert.equal(s.activeId, 'b');
  s.open('a', '曲目 A');
  assert.equal(s.tabs.length, 2);
  assert.equal(s.activeId, 'a');
});

test('P1-14 标签：activate / close（关当前自动选邻居）', () => {
  const s = fresh();
  s.open('a', 'A'); s.open('b', 'B'); s.open('c', 'C');
  assert.equal(s.activate('b'), true);
  assert.equal(s.activate('zzz'), false);
  s.close('b');
  assert.deepEqual(s.tabs.map((x) => x.id), ['a', 'c']);
  assert.equal(s.activeId, 'c', '关当前标签后选同位置的邻居');
  s.close('c');
  assert.equal(s.activeId, 'a');
  s.close('a');
  assert.equal(s.activeId, '');
});

test('P1-14 标签：closeOthers 只留指定标签', () => {
  const s = fresh();
  s.open('a', 'A'); s.open('b', 'B'); s.open('c', 'C');
  s.closeOthers('b');
  assert.deepEqual(s.tabs.map((x) => x.id), ['b']);
  assert.equal(s.activeId, 'b');
});

test('P1-14 标签：hydrate 清掉曲库里已不存在的标签', () => {
  const s = fresh();
  s.open('a', 'A'); s.open('b', 'B'); s.open('c', 'C');
  const removed = s.hydrate(['a', 'c', 'd']);
  assert.equal(removed, 1);
  assert.deepEqual(s.tabs.map((x) => x.id), ['a', 'c']);
});

test('手动打开第 13 首不会挤掉旧标签，清空可恢复', () => {
  const s = fresh();
  for (let i = 0; i < 15; i++) s.open('id' + i, 'T' + i);
  assert.equal(s.tabs.length, 15);
  assert.equal(s.tabs[0].id, 'id0');
  assert.equal(s.activeId, 'id14');
  s.clear();
  assert.deepEqual(s.tabs, []);
  assert.equal(s.activeId, '');
});

test('连播千首复用一个入口，经过已固定曲目不会创建副本或关闭记录', () => {
  const s = fresh();
  s.open('a', 'A'); s.open('b', 'B'); s.togglePin('b');
  for (let i = 0; i < 1000; i++) s.follow('song-' + i, 'Track');
  assert.deepEqual(s.tabs.map(x => x.id), ['b', 'a', 'song-999']);
  assert.ok(s.tabs[2].preview);
  s.follow('b', 'B');
  assert.equal(s.activeId, 'b');
  assert.ok(s.tabs[0].pinned);
  assert.equal(s.tabs.length, 2);
  assert.equal(s.closed.length, 0);
});

test('临时标签双击、固定、手动选曲和拖拽都能保留，跨分区拖拽不破坏固定顺序', () => {
  const s = fresh();
  s.follow('a', 'A'); s.keep('a');
  s.follow('b', 'B'); s.togglePin('b');
  s.follow('c', 'C'); s.open('c', 'C');
  s.follow('d', 'D'); s.move(3, 0);
  s.follow('e', 'E'); s.follow('f', 'F');
  assert.deepEqual(s.tabs.map(x => x.id), ['b', 'd', 'a', 'c', 'f']);
  assert.deepEqual(s.tabs.filter(x => x.preview).map(x => x.id), ['f']);
});

test('关闭不打断播放，左右批量关闭保护固定页，恢复按原位，移出曲库同步清历史', () => {
  const s = fresh();
  for (const id of ['a','b','c','d','e']) s.open(id, id);
  s.togglePin('d');
  s.closeSide('c','left',true);
  assert.deepEqual(s.tabs.map(x => x.id), ['d','c','e']);
  s.close('e', true);
  assert.equal(s.activeId, '');
  s.restoreCurrent('e','E');
  assert.equal(s.activeId, '');
  s.forget('e');
  assert.deepEqual(s.closed.map(x => x.tab.id), ['a','b']);
  s.open('a', 'A'); s.open('b','B');
  assert.deepEqual(s.tabs.map(x => x.id), ['d','a','b','c']);
  s.clear();
  assert.deepEqual(s.tabs.map(x => x.id), ['d']);
  s.hydrate(['d', 'c']);
  assert.deepEqual(s.closed.map(x => x.tab.id), ['c']);
});

test('老会话去重并整理固定顺序，重启保留临时标识与最近关闭', () => {
  let raw = JSON.stringify({ tabs: [{id:'x',name:'X'}, {id:'x',name:'X'}, {id:'p',name:'P',pinned:true}],activeId:'x' });
  const descriptor = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable:true, value:{getItem:()=>raw,setItem:(_,s)=>{raw=s;}} });
  try {
    const s = fresh();
    s.close('x'); s.follow('a','A');
    const r = fresh();
    r.restoreCurrent('a','A'); r.follow('b','B');
    assert.deepEqual(r.tabs.map(x => x.id), ['p','b']);
    assert.equal(r.closed[0].tab.id,'x');
    assert.ok(r.tabs[1].preview);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  }
});

test('拖放遵循目标左右半区，禁止跨固定边界，过期拖放不误排其他页', () => {
  const s = fresh();
  for (const id of ['p', 'a', 'b', 'c', 'd']) s.open(id, id);
  s.togglePin('p');
  const ids = () => s.tabs.map(tab => tab.id);
  s.dropAt('a', 'c', false);
  assert.deepEqual(ids(), ['p', 'b', 'a', 'c', 'd']);
  s.dropAt('c', 'b', true);
  assert.deepEqual(ids(), ['p', 'b', 'c', 'a', 'd']);
  s.dropAt('d', 'p', false);
  s.dropAt('p', 'd', true);
  s.dropAt('lost', 'd', false);
  s.dropAt('d', 'lost', true);
  s.dropAt('a', 'd', false);
  assert.deepEqual(ids(), ['p', 'b', 'c', 'a', 'd']);
  s.dropAt('b', 'd', true);
  s.dropAt('a', 'c', false);
  assert.deepEqual(ids(), ['p', 'a', 'c', 'd', 'b']);
  assert.equal(s.activeId, 'd');
});

test('批量关闭后从历史中任意顺序恢复，跨重启保留位置和固定项', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let raw;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: { getItem: () => raw, setItem: (_, s) => { raw = s; } },
  });
  try {
    for (const order of ['abc', 'acb', 'bac', 'bca', 'cab', 'cba']) {
      raw = '{}';
      const s = fresh();
      for (const id of 'pabcd') s.open(id, id);
      s.togglePin('p');
      s.closeSide('d', 'left', true);
      for (const id of order) fresh().open(id, id);
      const restored = fresh();
      assert.deepEqual(restored.tabs.map(tab => tab.id), [...'pabcd']);
      assert.equal(restored.tabs[0].pinned, true);
      assert.equal(restored.closed.length, 0);
    }
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  }
});
