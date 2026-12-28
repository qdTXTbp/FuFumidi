// P1-14 B3 导航历史 / 深链接 / 会话恢复
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createNavHistory, parseDeepLink, buildDeepLink, normalizePath,
  normalizeSession, NAV_LIMIT, SESSION_TTL_MS,
} from '../src/core/nav_history.js';

test('P1-14 历史栈：push/back/forward 与 can* 状态', () => {
  const h = createNavHistory();
  h.push('/home'); h.push('/views?tab=arrange'); h.push('/resources');
  assert.equal(h.current(), '/resources');
  assert.equal(h.canBack(), true);
  assert.equal(h.forward(), null);
  assert.equal(h.back(), '/views?tab=arrange');
  assert.equal(h.back(), '/home');
  assert.equal(h.canBack(), false);
  assert.equal(h.forward(), '/views?tab=arrange');
});

test('P1-14 历史栈：连续重复不入栈；新导航丢弃前进栈', () => {
  const h = createNavHistory();
  h.push('/a'); h.push('/a'); h.push('/b');
  assert.equal(h.snapshot().stack.length, 2);
  h.back();
  assert.equal(h.canForward(), true);
  h.push('/c');
  assert.equal(h.canForward(), false);
  assert.deepEqual(h.snapshot().stack, ['/a', '/c']);
});

test('P1-14 历史栈：limit 丢最旧，onChange 可订阅', () => {
  const h = createNavHistory({ limit: 3 });
  for (let i = 0; i < 6; i++) h.push('/p' + i);
  assert.equal(h.snapshot().stack.length, 3);
  assert.equal(h.snapshot().stack[0], '/p3');
  let calls = 0;
  const off = h.onChange(() => calls++);
  h.push('/x'); assert.equal(calls, 1); off(); h.push('/y'); assert.equal(calls, 1);
  assert.equal(NAV_LIMIT, 50);
});

test('P1-14 normalizePath：hash / 纯路径统一', () => {
  assert.equal(normalizePath('#/views?tab=arrange'), '/views?tab=arrange');
  assert.equal(normalizePath('/music'), '/music');
  assert.equal(normalizePath('music'), '/music');
  assert.equal(normalizePath('#'), '/');
});

test('P1-14 深链接解析：视图 + 合法页签 + 查询参数', () => {
  const r = parseDeepLink('#/views?tab=edit&panel=arrange&x=1');
  assert.equal(r.valid, true);
  assert.equal(r.view, 'views');
  assert.equal(r.tab, 'edit');
  assert.deepEqual(r.query, { tab: 'edit', panel: 'arrange', x: '1' });
  // 非法页签被丢弃（allowed 表拦截），不崩
  assert.equal(parseDeepLink('#/resources?tab=nope').tab, '');
  assert.equal(parseDeepLink('#/nope/x').valid, false);
  assert.equal(parseDeepLink('').view, 'home');
  assert.equal(parseDeepLink('#/music?name=a%20b').query.name, 'a b');
});

test('P1-14 深链接生成：合法 tab 保留、非法 tab 丢弃、query 编码', () => {
  assert.equal(buildDeepLink('views', { tab: 'edit', query: { panel: 'arrange' } }), '#/views?tab=edit&panel=arrange');
  assert.equal(buildDeepLink('resources', { tab: 'nope' }), '#/resources');
  assert.equal(buildDeepLink('music', { query: { name: 'a b' } }), '#/music?name=a%20b');
  assert.equal(buildDeepLink('home'), '#/home');
});

test('编排旧链接打开编辑内的编排步骤，保留曲目并生成统一地址', () => {
  for (const old of ['#/arrange?song=a%20b', '#/views?tab=arrange&song=a%20b', '#/edit?tab=arrange&song=a%20b']) {
    const route = parseDeepLink(old);
    assert.equal(route.valid, true);
    assert.equal(route.path, '/views');
    assert.equal(route.tab, 'edit');
    assert.deepEqual(route.query, { tab: 'edit', panel: 'arrange', song: 'a b' });
    const roundTrip = parseDeepLink(buildDeepLink(route.view, { query: route.query }));
    assert.deepEqual(roundTrip, route);
  }
  for (const link of [buildDeepLink('views', { tab: 'arrange' }), buildDeepLink('arrange'), buildDeepLink('edit', { tab: 'arrange' })]) {
    assert.equal(link, '#/views?tab=edit&panel=arrange');
  }
  assert.equal(buildDeepLink('edit'), '#/views?tab=edit');
  assert.deepEqual(parseDeepLink('#/edit').query, { tab: 'edit' });
  assert.deepEqual(parseDeepLink('#/edit?tab=lyrics').query, { tab: 'edit', panel: 'lyrics' });
  assert.equal(parseDeepLink('#/music?tab=arrange').view, 'music');
});

test('调教链接只保留现有工作区，旧入口不会误打开训练器', () => {
  assert.equal(parseDeepLink('#/voicebank').valid, false);
  assert.equal(parseDeepLink('#/singer?tab=maker').tab, '');
  const restored = parseDeepLink('#/transcode?tab=singer&singTab=maker&song=1');
  assert.deepEqual(restored.query, { tab:'singer', song:'1' });
  assert.equal(buildDeepLink('views', {tab:'singer', query:{singTab:'maker'}}), '#/views?tab=singer');
  for (const tab of ['banks', 'training', 'editor']) {
    assert.equal(parseDeepLink('#/singer?tab=' + tab).tab, tab);
    assert.equal(buildDeepLink('views', {tab:'singer', query:{singTab:tab}}), '#/views?tab=singer&singTab=' + tab);
  }
});

test('P1-14 会话快照清洗：过期/未来/损坏都返回 null', () => {
  const now = Date.now();
  const ok = normalizeSession({ hash: '#/views?tab=arrange', songId: 's1', at: now - 1000 }, now);
  assert.equal(ok.hash, '/views?tab=arrange');
  assert.equal(ok.songId, 's1');
  assert.equal(normalizeSession({ hash: '#/x', at: now - SESSION_TTL_MS - 1 }, now), null);
  assert.equal(normalizeSession({ hash: '#/x', at: now + 120000 }, now), null, '未来时间视为坏数据');
  assert.equal(normalizeSession(null, now), null);
  assert.equal(normalizeSession({ at: now }, now), null);
});

test('7.6.0 旧创作链接在恢复和复制时保留调教分区、曲目与翻唱目标', () => {
  for (const tab of ['singer','cover']) {
    const old = '#/transcode?tab=' + tab + '&song=two%20notes' + (tab==='singer'?'&singTab=training':'');
    const parsed = parseDeepLink(old);
    assert.equal(parsed.view,'views');
    assert.equal(parsed.path,'/views');
    assert.equal(parsed.tab,tab);
    assert.equal(parsed.query.song,'two notes');
    assert.equal(buildDeepLink('transcode',{query:parsed.query}),old.replace('transcode','views'));
    assert.equal(buildDeepLink('transcode',{tab}),'#/views?tab='+tab);
  }
  assert.equal(parseDeepLink('#/transcode?tab=score').view,'transcode');
  assert.equal(parseDeepLink('#/views?tab=score').view,'music');
  assert.equal(parseDeepLink('#/music?tab=lyrics').view,'views');
  assert.equal(parseDeepLink('#/views?tab=singer&name=abc%').query.name,'abc%');
});
