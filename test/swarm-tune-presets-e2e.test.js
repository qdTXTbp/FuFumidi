// swarm-tune E2E：调教参数预设（L73）。
// 用 scripts/e2e/lib.mjs 的 launchApp（隔离 dataRoot/userData），不接触真实数据根。
// 运行：env -u ELECTRON_RUN_AS_NODE <node> --test test/swarm-tune-presets-e2e.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launchApp, sleep } from '../scripts/e2e/lib.mjs';

delete process.env.ELECTRON_RUN_AS_NODE;

const PRESET_KEY = 'fufumidi_sing_presets_v2';
async function openSinger(app) {
  await app.waitFor('document.body && document.body.innerText.length > 50', { timeout: 30000 });
  await app.eval(`(() => {
    localStorage.setItem('fufumidi_debug','1');
    const retired = JSON.stringify([{id:'retired', name:'OldEngine', engine:'utau'}]);
    localStorage.setItem('fufumidi_sing_presets_v1', retired);
    localStorage.setItem(${JSON.stringify(PRESET_KEY)}, retired);
  })()`);
  await app.eval('location.reload()');
  await sleep(1500);
  await app.waitFor('!!window.__fufumidiE2E', { timeout: 20000 });
  await app.navigate('#/singer');
  await app.waitFor('!!window.__singDebug', { timeout: 20000, message: '调教调试桥' });
  await sleep(400);
}
async function clickButton(app, text) {
  const r = await app.eval(`(() => {
    const b = Array.from(document.querySelectorAll('.sing-page [data-guide=sing-track-props], .sing-page .tprops button')).find(x => (x.innerText || '').trim() === ${JSON.stringify(text)});
    if (!b) return null;
    if (b.disabled) return 'disabled';
    b.click(); return 'clicked';
  })()`);
  assert.equal(r, 'clicked', '按钮可点击: ' + text);
  await sleep(250);
}
async function selectPreset(app, name) {
  const r = await app.eval(`(() => {
    const s = Array.from(document.querySelectorAll('.sing-page .tprops select')).find(x => (x.closest('label')?.innerText || '').includes('参数预设'));
    if (!s) return 'no-select';
    if (!Array.from(s.options).some(o => o.value === ${JSON.stringify(name)})) return 'no-option';
    s.value = ${JSON.stringify(name)};
    s.dispatchEvent(new Event('change', { bubbles: true }));
    return 'ok';
  })()`);
  assert.equal(r, 'ok', '选中预设 ' + name);
  await sleep(150);
}
async function track(app, id) {
  return await app.eval(`(() => { const t = window.__singDebug.singer.tracks.find(x => x.id === ${JSON.stringify(id)}); return t ? JSON.parse(JSON.stringify(t)) : null; })()`);
}
let app;

test('swarm-tune L73: DiffSinger 预设保存/应用/删除/跨声部/旧引擎隔离/配额失败', { timeout: 180000 }, async (t) => {
  app = await launchApp({ args: ['--lang=zh-CN'] });
  try {
    await openSinger(app);
    const id = await app.eval(`(() => {
      const S = window.__singDebug.singer;
      const id = S.activeTrackId || S.tracks[0].id;
      if (S.activeTrack?.engine !== 'diffsinger') throw Error('需要 DiffSinger 默认声部');
      S.patchTrack(id, { singer: '/tmp/swarm-voice-a', singerName: '声库A', language: 'ja', gainDb: -3, depth: 0.7, steps: 24 });
      S.addFx(id, 'eq3');
      const fx = S.tracks.find(t => t.id === id).fx[0];
      S.pushUndo(); S.patchFx(id, fx.id, { params: { low: 2, mid: -1 } });
      S.addNote(0, 60); S.addNote(1, 62);
      S.setCurve(id, 'PIT', [{ beat: 0, value: 100 }]);
      S.setCurve(id, 'VOL', [{ beat: 0, value: 80 }]);
      return id;
    })()`);
    // 打开轨道属性面板
    await clickButton(app, '轨道属性');
    await app.waitFor("!!Array.from(document.querySelectorAll('.sing-page .tprops select')).find(x => (x.closest('label')?.innerText || '').includes('参数预设'))", { timeout: 10000, message: '参数预设下拉' });
    assert.equal(await app.eval("!!document.querySelector('.sing-page .tprops option[value=OldEngine]')"), false, '不显示已移除引擎的预设');
    const initial = await track(app, id);
    const noteIds = initial.notes.map(n => n.id);
    const savedExpect = {
      engine: 'diffsinger', singer: '/tmp/swarm-voice-a', singerName: '声库A', language: 'ja',
      depth: 0.7, steps: 24, gainDb: -3,
    };
    for (const [k, v] of Object.entries(savedExpect)) assert.equal(initial[k], v, '前置轨道 ' + k);

    // 1) 保存预设：字段齐全、不含音符
    await app.eval("window.prompt = () => 'SwarmPresetA'");
    await clickButton(app, '保存预设');
    let stored = JSON.parse(await app.eval(`localStorage.getItem(${JSON.stringify(PRESET_KEY)}) || '[]'`));
    assert.equal(stored.length, 1, '保存了 1 个预设');
    const p = stored[0];
    assert.equal(p.name, 'SwarmPresetA');
    assert.equal('resampler' in p || 'wavtool' in p || 'curves' in p, false, '只保存当前引擎参数，不保存轨道曲线');
    assert.equal(await app.eval("JSON.parse(localStorage.getItem('fufumidi_sing_presets_v1'))[0].name"), 'OldEngine', '不覆盖旧存储');
    for (const [k, v] of Object.entries(savedExpect)) assert.equal(p[k], v, '预设字段 ' + k);
    assert.equal(Array.isArray(p.fx) && p.fx.length, 1, '预设含 FX');
    assert.equal(p.fx[0].type, 'eq3'); assert.equal(p.fx[0].params.low, 2); assert.equal(p.fx[0].params.mid, -1);
    assert.equal(Object.prototype.hasOwnProperty.call(p, 'notes'), false, '预设不含 notes 字段');
    assert.equal(JSON.stringify(p).includes('"lyric"'), false, '预设不含歌词/音符内容');
    const afterSave = await track(app, id);
    assert.deepEqual(afterSave.notes.map(n => n.id), noteIds, '保存预设不改动音符');
    assert.equal(afterSave.singer, '/tmp/swarm-voice-a', '保存预设不改动当前轨参数');
    // select 应出现选项
    assert.equal(await app.eval(`Array.from(document.querySelectorAll('.sing-page .tprops select')).some(s => (s.closest('label')?.innerText || '').includes('参数预设') && Array.from(s.options).some(o => o.value === 'SwarmPresetA'))`), true, '保存后下拉含新预设');

    // 2) 同引擎应用：把当前轨改乱后套用，字段与 FX 恢复，旧曲线保留（预设不含曲线），音符不动
    await app.eval(`(() => {
      const S = window.__singDebug.singer; const id = ${JSON.stringify(id)};
      S.patchTrack(id, { singer: '/tmp/other-voice', singerName: '别的', language: 'en', gainDb: 1, depth: 0.2, steps: 8 });
      const t = S.tracks.find(x => x.id === id);
      S.removeFx(id, t.fx[0].id);
      S.addFx(id, 'gain');
      S.setCurve(id, 'PAN', [{ beat: 0, value: 30 }]);
    })()`);
    const preApply = await track(app, id);
    assert.equal(preApply.singer, '/tmp/other-voice');
    await selectPreset(app, 'SwarmPresetA');
    await clickButton(app, '应用');
    let applied = await track(app, id);
    for (const [k, v] of Object.entries(savedExpect)) assert.equal(applied[k], v, '应用后恢复 ' + k);
    assert.equal(applied.fx.length, 1); assert.equal(applied.fx[0].type, 'eq3');
    assert.equal(applied.fx[0].params.low, 2); assert.equal(applied.fx[0].params.mid, -1);
    assert.deepEqual(applied.notes.map(n => n.id), noteIds, '应用预设不覆盖音符');
    assert.equal(applied.curves.some(c => c.abbr === 'PAN'), true, '同引擎应用保留当前轨既有曲线');
    assert.equal(applied.curves.some(c => c.abbr === 'VOL'), true);
    assert.equal(applied.curves.some(c => c.abbr === 'PIT'), true);
    // undo 一步完整回到应用前（配置 + FX + 曲线 + 音符）
    await app.eval('window.__singDebug.singer.undo()'); await sleep(100);
    const undone = await track(app, id);
    assert.equal(undone.engine, 'diffsinger'); assert.equal(undone.singer, '/tmp/other-voice');
    assert.equal(undone.language, 'en'); assert.equal(undone.singerName, '别的');
    assert.equal(undone.gainDb, 1); assert.equal(undone.depth, 0.2); assert.equal(undone.steps, 8);
    assert.deepEqual(undone.fx.map(f => f.type), ['gain'], 'undo 回退 FX');
    assert.deepEqual(undone.curves.map(c => c.abbr).sort(), preApply.curves.map(c => c.abbr).sort(), 'undo 回退曲线');
    assert.deepEqual(undone.notes.map(n => n.id), noteIds);
    await app.eval('window.__singDebug.singer.redo()'); await sleep(100);
    applied = await track(app, id);
    assert.equal(applied.singer, '/tmp/swarm-voice-a', 'redo 回到应用后的预设值');

    // 3) 跨声部应用只复制合成参数和 FX，保留目标声部的音符和自动化。
    const targetId = await app.eval(`(() => {
      const S = window.__singDebug.singer;
      const nid = S.addTrack('diffsinger');
      S.addNote(3, 65);
      S.setCurve(nid, 'PIT', [{ beat: 3, value: -40 }]);
      return nid;
    })()`);
    const dsBefore = await track(app, targetId);
    assert.equal(dsBefore.engine, 'diffsinger');
    assert.equal(dsBefore.singer, '');
    assert.equal(dsBefore.notes.length, 1);
    assert.equal(dsBefore.curves.some(c => c.abbr === 'PIT'), true);
    await selectPreset(app, 'SwarmPresetA');
    await clickButton(app, '应用');
    const crossApplied = await track(app, targetId);
    for (const [k, v] of Object.entries(savedExpect)) assert.equal(crossApplied[k], v, '跨声部应用恢复 ' + k);
    assert.deepEqual(crossApplied.notes, dsBefore.notes, '目标声部音符独立');
    assert.deepEqual(crossApplied.curves, dsBefore.curves, '目标声部曲线独立');
    assert.deepEqual(crossApplied.fx, p.fx, '跨声部应用效果链');
    await app.eval('window.__singDebug.singer.undo()'); await sleep(100);
    const crossUndone = await track(app, targetId);
    assert.equal(crossUndone.singer, '');
    assert.deepEqual(crossUndone.curves, dsBefore.curves);
    assert.deepEqual(crossUndone.fx, dsBefore.fx);
    await app.eval(`window.__singDebug.singer.selectTrack(${JSON.stringify(id)})`);

    // 4) 再存一个预设并删除 A，验证持久化删除
    await app.eval(`(() => { const S = window.__singDebug.singer; S.patchTrack(${JSON.stringify(id)}, { gainDb: 2 }); })()`);
    await app.eval("window.prompt = () => 'SwarmPresetB'");
    await clickButton(app, '保存预设');
    stored = JSON.parse(await app.eval(`localStorage.getItem(${JSON.stringify(PRESET_KEY)}) || '[]'`));
    assert.deepEqual(stored.map(x => x.name).sort(), ['SwarmPresetA', 'SwarmPresetB']);
    await selectPreset(app, 'SwarmPresetA');
    await clickButton(app, '删除预设');
    stored = JSON.parse(await app.eval(`localStorage.getItem(${JSON.stringify(PRESET_KEY)}) || '[]'`));
    assert.deepEqual(stored.map(x => x.name), ['SwarmPresetB'], '删除 A 后只剩 B');
    assert.equal(await app.eval(`Array.from(document.querySelectorAll('.sing-page .tprops select')).some(s => (s.closest('label')?.innerText || '').includes('参数预设') && Array.from(s.options).some(o => o.value === 'SwarmPresetA'))`), false, '删除后选项移除');

    // 4b) DiffSinger 轨未设 depth/steps 的预设应用后必须显式清除目标轨遗留的 depth/steps
    const noDepthTrack = await app.eval(`(() => {
      const S = window.__singDebug.singer;
      const nid = S.addTrack('diffsinger');
      S.patchTrack(nid, { singer: '/tmp/no-depth-voice', singerName: '无声码', language: 'ja', depth: undefined, steps: undefined, gainDb: 0 });
      return nid;
    })()`);
    await sleep(200);
    await app.eval("window.prompt = () => 'SwarmPresetNoDepth'");
    await clickButton(app, '保存预设');
    stored = JSON.parse(await app.eval(`localStorage.getItem(${JSON.stringify(PRESET_KEY)}) || '[]'`));
    const noDepth = stored.find(x => x.name === 'SwarmPresetNoDepth');
    assert.ok(noDepth, '保存了无 depth/steps 的 DiffSinger 预设');
    assert.equal(Object.prototype.hasOwnProperty.call(noDepth, 'depth'), false, '源轨 depth 未设时预设不带 depth');
    assert.equal(Object.prototype.hasOwnProperty.call(noDepth, 'steps'), false, '源轨 steps 未设时预设不带 steps');
    await app.eval(`(() => {
      const S = window.__singDebug.singer;
      S.selectTrack(${JSON.stringify(id)});
      S.patchTrack(${JSON.stringify(id)}, { engine: 'diffsinger', depth: 0.55, steps: 18, singer: '/tmp/swarm-voice-a', singerName: '声库A', language: 'ja', gainDb: -3 });
    })()`);
    await sleep(200);
    await selectPreset(app, 'SwarmPresetNoDepth');
    await clickButton(app, '应用');
    const cleared = await track(app, id);
    assert.equal(cleared.engine, 'diffsinger');
    assert.equal(cleared.depth, undefined, '应用无 depth 的 DiffSinger 预设后应清除遗留 depth');
    assert.equal(cleared.steps, undefined, '应用无 steps 的 DiffSinger 预设后应清除遗留 steps');
    assert.equal(cleared.singer, '/tmp/no-depth-voice', '其它预设施加正常');
    await app.eval('window.__singDebug.singer.undo()'); await sleep(100);
    const clearedUndo = await track(app, id);
    assert.equal(clearedUndo.depth, 0.55, 'undo 恢复应用前 depth');
    assert.equal(clearedUndo.steps, 18, 'undo 恢复应用前 steps');
    // 删除无 depth 预设，保持后续断言里的预设集合不含它
    await selectPreset(app, 'SwarmPresetNoDepth');
    await clickButton(app, '删除预设');
    stored = JSON.parse(await app.eval(`localStorage.getItem(${JSON.stringify(PRESET_KEY)}) || '[]'`));
    assert.deepEqual(stored.map(x => x.name), ['SwarmPresetB'], '删除无 depth 预设后只剩 B');
    // 清理新增的辅助轨并回到原轨
    await app.eval(`(() => { const S = window.__singDebug.singer; const t = S.tracks.find(x => x.id === ${JSON.stringify(id)}); if (t) S.selectTrack(t.id); })()`);
    await sleep(100);

    // 5) localStorage 配额异常：保存失败不破坏现有参数，也不破坏已存预设
    await app.eval(`(() => { const S = window.__singDebug.singer; S.patchTrack(${JSON.stringify(id)}, { gainDb: -5, singerName: '保持我', steps: 21 }); })()`);
    const keepBefore = await track(app, id);
    const storageBefore = await app.eval(`localStorage.getItem(${JSON.stringify(PRESET_KEY)})`);
    await app.eval(`(() => { window.__origSetItem = Storage.prototype.setItem; Storage.prototype.setItem = function(k, v) { if (String(k) === ${JSON.stringify(PRESET_KEY)}) throw new DOMException('QuotaExceededError','QuotaExceededError'); return window.__origSetItem.call(this, k, v); }; window.prompt = () => 'QuotaPreset'; })()`);
    await clickButton(app, '保存预设');
    const keepAfter = await track(app, id);
    assert.equal(keepAfter.gainDb, keepBefore.gainDb, '配额失败不改 track.gainDb');
    assert.equal(keepAfter.singerName, '保持我', '配额失败不改 track.singerName');
    assert.equal(keepAfter.steps, 21, '配额失败不改 track.steps');
    assert.equal(await app.eval(`localStorage.getItem(${JSON.stringify(PRESET_KEY)})`), storageBefore, '配额失败不破坏已存预设');
    // 删除在当前存储失败时也不应改当前轨参数
    await app.eval(`(() => { Storage.prototype.setItem = window.__origSetItem; })()`);
    // 恢复存储后删除内存/磁盘中可能多出的 QuotaPreset（若实现把它放进了列表）
    const hasQuota = await app.eval(`Array.from(document.querySelectorAll('.sing-page .tprops select')).some(s => (s.closest('label')?.innerText || '').includes('参数预设') && Array.from(s.options).some(o => o.value === 'QuotaPreset'))`);
    if (hasQuota) { await selectPreset(app, 'QuotaPreset'); await clickButton(app, '删除预设'); }
    // 6) 损坏 localStorage：重新载入不崩溃，预设列表清空但应用仍可用
    await app.eval(`localStorage.setItem(${JSON.stringify(PRESET_KEY)}, '{bad-json')`);
    await app.eval('location.reload()');
    await sleep(1500);
    await app.waitFor('!!window.__singDebug', { timeout: 20000, message: '损坏预设后页面仍可加载' });
    await sleep(300);
    await clickButton(app, '轨道属性');
    const afterCorrupt = await app.eval(`(() => ({
      options: Array.from(document.querySelectorAll('.sing-page .tprops select')).filter(s => (s.closest('label')?.innerText || '').includes('参数预设')).flatMap(s => Array.from(s.options).map(o => o.textContent.trim())),
      tracks: window.__singDebug.singer.tracks.length
    }))()`);
    assert.equal(afterCorrupt.tracks >= 1, true, '损坏 JSON 后 store 仍可用');
    assert.deepEqual(afterCorrupt.options, ['选择已保存预设'], '损坏 JSON 后下拉仅保留占位符');

    // 预设操作不应再产生 toast is not defined 的控制台错误
    await t.test('预设操作不应产生 toast is not defined 控制台错误', () => {
      const bad = app.consoleErrors.filter(e => !/DevTools|Autofill|GPU stall/i.test(e.text || ''));
      assert.deepEqual(bad.map(e => String(e.text).split('\n')[0]), [], '控制台不应有 toast is not defined');
    });
  } finally {
    if (app) await app.close();
  }
});
