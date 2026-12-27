'use strict';
// L59 / L57(P11) · Electron E2E（launchApp 隔离 userData/dataRoot）
// 运行：env -u ELECTRON_RUN_AS_NODE node --test test/swarm-project-e2e.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitForStartup(app) {
  await app.waitFor('!!window.__fufumidiE2E && !!document.querySelector(".app-main > *") && document.readyState === "complete" && location.hash.length > 2',
    { timeout: 60000, message: '等待启动路由就绪' });
  await app.waitFor('document.getAnimations().every(a => !a.effect?.target?.parentElement?.classList?.contains("app-main") || a.playState !== "running" || !Number.isFinite(a.effect?.getTiming?.().iterations))',
    { timeout: 5000, message: '等待首屏过渡完成' });
}

async function openSinger(app) {
  await waitForStartup(app);
  let lastErr = null;
  // 冷启动时偶尔路由监听/懒加载还没就绪，首次设置 hash 会被随后的初始导航覆盖。
  // 这不是产品故障，重试导航即可；最终仍失败则保留原错误。
  for (let i = 0; i < 3; i++) {
    await app.eval("location.hash = '#/singer'; true");
    try {
      await app.waitFor("!!document.querySelector('[data-guide=sing-project-state]')", { timeout: 20000, message: '调教页工程条出现' });
      lastErr = null;
      break;
    } catch (error) {
      lastErr = error;
      await sleep(500);
    }
  }
  if (lastErr) throw lastErr;
  await sleep(400);
}
const STATE_OF = "JSON.stringify({ text: document.querySelector('[data-guide=sing-project-state]').innerText, cls: document.querySelector('[data-guide=sing-project-state]').className, trks: document.querySelectorAll('.trk-item').length, title: document.querySelector('.ptitle').value })";

test('E2E P11：工程标题修改 → dirty；「新建」确认取消保留当前工程/轨道/dirty；确认后重置', async () => {
  const lib = await import(pathToFileURL(path.join(ROOT, 'scripts/e2e/lib.mjs')).href);
  const app = await lib.launchApp({ args: ['--lang=zh-CN'] });
  try {
    await openSinger(app);
    const init = JSON.parse(await app.eval(STATE_OF));
    assert.equal(init.trks, 1, '新工程默认 1 条轨：' + JSON.stringify(init));
    assert.equal(init.cls.includes('dirty'), false, '初始不应 dirty：' + init.cls);

    await app.eval("(() => { const i = document.querySelector('.ptitle'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, 'E2E 未保存标题'); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
    await app.waitFor("document.querySelector('[data-guide=sing-project-state]').classList.contains('dirty')", { timeout: 10000, message: '修改标题后 dirty 徽标出现' });
    const dirtyText = await app.eval("document.querySelector('[data-guide=sing-project-state]').innerText");
    assert.ok(dirtyText.includes('有未保存改动'), 'dirty 徽标文案应含未保存改动：' + dirtyText);

    const clickNew = "(() => { const b = [...document.querySelectorAll('.studio-host .studio-controls button')].find(x => (x.innerText || '').trim() === '新建工程'); if (!b || b.disabled) return false; b.click(); return true; })()";
    assert.equal(await app.eval(clickNew), true, '找到新建按钮');
    await app.waitFor("!!document.querySelector('.ed-modal')", { timeout: 10000, message: '新建确认弹窗出现' });
    const dlgText = await app.eval("document.querySelector('.ed-modal').innerText");
    assert.ok(dlgText.includes('未保存'), '确认弹窗提示未保存修改：' + dlgText.slice(0, 120));
    await app.eval("(() => { const b = [...document.querySelectorAll('.ed-modal-foot button')].find(x => (x.innerText || '').trim() === '取消'); if (b) b.click(); return true; })()");
    await app.waitFor("!document.querySelector('.ed-modal')", { timeout: 5000, message: '取消后弹窗关闭' });
    await sleep(200);
    const afterCancel = JSON.parse(await app.eval(STATE_OF));
    assert.equal(afterCancel.title, 'E2E 未保存标题', '取消后当前工程标题保留');
    assert.equal(afterCancel.trks, init.trks, '取消后轨道不变');
    assert.equal(afterCancel.cls.includes('dirty'), true, '取消后未保存标记保留');

    assert.equal(await app.eval(clickNew), true);
    await app.waitFor("!!document.querySelector('.ed-modal')", { timeout: 10000 });
    await app.eval("document.querySelector('.ed-modal-foot button.btn.primary').click(); true");
    await app.waitFor("!document.querySelector('.ed-modal')", { timeout: 5000 });
    await sleep(300);
    const afterNew = JSON.parse(await app.eval(STATE_OF));
    assert.equal(afterNew.title, '', '确认新建后标题清空');
    assert.equal(afterNew.trks, 1, '确认新建后回到 1 条空轨');
    assert.equal(afterNew.cls.includes('dirty'), false, '新建后 dirty 清除：' + JSON.stringify(afterNew));
    await app.screenshot('swarm-p11-dirty-new');
    const badExc = app.exceptions.filter(e => !/DevTools|Autofill|GPU stall|WebGL/i.test(String(e.text || '')));
    assert.equal(badExc.length, 0, '无页面异常：' + JSON.stringify(badExc).slice(0, 300));
  } finally { await app.close(); }
});

test('E2E L59：转录队列 done 条目「作为新轨送到调教」→ 调教页新增 MIDI 声部轨、dirty、单次撤销回退/重做恢复', async () => {
  const lib = await import(pathToFileURL(path.join(ROOT, 'scripts/e2e/lib.mjs')).href);
  const midi = await import(pathToFileURL(path.join(ROOT, 'frontend/src/core/midi.js')).href);
  const app = await lib.launchApp({ args: ['--lang=zh-CN'] });
  try {
    await waitForStartup(app);
    const outMidi = path.join(app.dataRoot, 'swarm-transcribe-out.mid');
    const bytes = Array.from(midi.encodeMidi([{
      name: 'E2E 转录声部', ch: 0, program: 0,
      notes: [{ start: 0, end: 480, midi: 60, vel: 80, ch: 0 }, { start: 480, end: 960, midi: 64, vel: 80, ch: 0 }],
      ccs: [], events: [],
    }], { division: 480 }));
    fs.writeFileSync(outMidi, Buffer.from(bytes));
    const queuePayload = {
      v: 1, active: 1, nextId: 2,
      queues: [{ id: 1, name: 'E2E 队列', mode: 'universal', perf: 'quality', playlistTarget: '', items: [{
        id: 1, path: path.join(app.dataRoot, 'fake-input.wav'), name: 'fake-input.wav', duration: 1,
        status: 'done', out: outMidi, note_count: 2, error: '', progress: 100, realPct: 0,
      }] }],
    };
    await app.eval("localStorage.setItem('fufumidi_queues_v1', " + JSON.stringify(JSON.stringify(queuePayload)) + "); true");
    await app.eval("location.hash = '#/transcribe'; true");
    await app.waitFor("!!document.querySelector('.tr-batch-item')", { timeout: 30000, message: '转录队列条目渲染' });
    await sleep(500);
    const item = await app.eval("document.querySelector('.tr-batch-item').innerText");
    assert.ok(item.includes('fake-input') && item.includes('作为新轨送到调教'), 'done+out 条目应显示「作为新轨送到调教」：' + item.slice(0, 200));
    const clicked = await app.eval("(() => { const b = [...document.querySelectorAll('.tr-batch-item button')].find(x => (x.innerText || '').includes('作为新轨送到调教')); if (!b) return false; b.click(); return true; })()");
    assert.equal(clicked, true);
    for (let i = 0; i < 30; i++) { if (await app.eval("location.hash.indexOf('singer') >= 0")) break; await sleep(150); }
    const hash = await app.eval('location.hash');
    if (!String(hash).includes('singer')) {
      const toasts = await app.eval("JSON.stringify([...document.querySelectorAll('[class*=toast]')].map(e => e.innerText).filter(Boolean))");
      assert.fail('点击「作为新轨送到调教」后没有切到调教页（hash=' + hash + '，toast=' + String(toasts).slice(0, 300) + '）');
    }
    await app.waitFor("document.querySelectorAll('.trk-item').length === 2", { timeout: 20000, message: '作为新轨送到调教后出现第 2 条轨' });
    await sleep(400);
    const afterHandoff = JSON.parse(await app.eval("JSON.stringify({ trks: document.querySelectorAll('.trk-item').length, names: [...document.querySelectorAll('.trk-item .nm')].map(i => i.value), cls: document.querySelector('[data-guide=sing-project-state]').className, text: document.querySelector('[data-guide=sing-project-state]').innerText })"));
    assert.equal(afterHandoff.trks, 2, '新声部轨加入当前工程');
    assert.ok(afterHandoff.names.includes('E2E 转录声部'), '新轨名称来自转录结果 MIDI 轨：' + JSON.stringify(afterHandoff.names));
    assert.equal(afterHandoff.cls.includes('dirty'), true, '作为新轨送到调教后 dirty 徽标显示：' + JSON.stringify(afterHandoff));
    assert.ok(afterHandoff.text.includes('有未保存改动'), 'dirty 文案：' + afterHandoff.text);

    const undoDisabled = await app.eval("document.querySelector('button[title=\"撤销 Ctrl+Z\"]').disabled");
    assert.equal(undoDisabled, false, '作为新轨送到调教后撤销按钮可用');
    await app.eval("document.querySelector('button[title=\"撤销 Ctrl+Z\"]').click(); true");
    await app.waitFor("document.querySelectorAll('.trk-item').length === 1", { timeout: 10000, message: '一次撤销回退单轨' });
    await app.eval("document.querySelector('button[title=\"重做 Ctrl+Shift+Z\"]').click(); true");
    await app.waitFor("document.querySelectorAll('.trk-item').length === 2", { timeout: 10000, message: '重做恢复新轨' });
    const namesAfterRedo = JSON.parse(await app.eval("JSON.stringify([...document.querySelectorAll('.trk-item .nm')].map(i => i.value))"));
    assert.ok(namesAfterRedo.includes('E2E 转录声部'), '重做后轨名恢复');
    await app.screenshot('swarm-l59-handoff');
  } finally { await app.close(); }
});
