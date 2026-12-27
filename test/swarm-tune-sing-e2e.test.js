// swarm-tune sing E2E：环境设置同步 / A-B 传输器 / 撤销后传输器重装与删轨清理。
// 用 scripts/e2e/lib.mjs 的 launchApp（隔离 dataRoot/userData），不接触真实数据根。
// 运行：env -u ELECTRON_RUN_AS_NODE <node> --test test/swarm-tune-sing-e2e.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launchApp, sleep } from '../scripts/e2e/lib.mjs';

delete process.env.ELECTRON_RUN_AS_NODE;

async function openSinger(app) {
  await app.waitFor('document.body && document.body.innerText.length > 50', { timeout: 30000 });
  await app.eval("localStorage.setItem('fufumidi_debug','1')");
  await app.eval('location.reload()');
  await sleep(1500);
  await app.waitFor('!!window.__fufumidiE2E', { timeout: 20000 });
  await app.navigate('#/singer');
  await app.waitFor('!!window.__singDebug && !!window.__singDebug.transport', { timeout: 20000, message: '调教调试桥/传输器' });
  await sleep(400);
}

const WAV_FN = `window.__swarmWav = (secs, freq) => {
  const sr = 8000, n = Math.max(1, Math.round(sr * secs));
  const b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin(2 * Math.PI * freq * i / sr) * 32767 * 0.4), true);
  return Array.from(new Uint8Array(b));
}; true`;

const LANES = "JSON.stringify(window.__singDebug.transport().lanes.map(l => ({ label: l.label, trackId: l.trackId, dur: l.buf.duration, gainDb: l.gainDb, fx: (l.fx || []).length })))";
let app;

test('swarm-tune E2E: 渲染环境同步、A/B 真正换声源、undo/redo 重装传输器与删轨清理', { timeout: 180000 }, async () => {
  app = await launchApp({ args: ['--lang=zh-CN'] });
  try {
    await openSinger(app);
    // A fresh project starts unbound and opens the actual DiffSinger catalog.
    assert.equal(await app.eval("window.__singDebug.singer.activeTrack.engine"), 'diffsinger');
    assert.equal(await app.eval("window.__singDebug.singer.activeTrack.singer"), '');
    await app.waitFor("!!document.querySelector('[data-guide=sing-ds-download]')", { timeout: 10000 });
    await app.eval("document.querySelector('[data-guide=sing-ds-download]').click(); true");
    await app.waitFor("location.hash.includes('/resources?') && location.hash.includes('m=ds') && !!document.querySelector('.ds-cat')",
      { timeout: 15000, message: '从空白调教页打开 DiffSinger 声库资源' });
    await app.navigate('#/singer');
    await app.waitFor("!!document.querySelector('.sing-page [data-guide=sing-ds-download]') && !!window.__singDebug?.transport");
    await app.eval(WAV_FN);
    const ids = await app.eval(`(() => {
      const S = window.__singDebug.singer;
      const first = S.activeTrackId || S.tracks[0].id;
      S.selectTrack(first);
      S.patchTrack(first, { singer: 'fake-vb', singerName: '第一轨', notes: [{id:'n1',startBeat:0,durBeat:0.2,pitch:60,lyric:'a'}] });
      return JSON.stringify({ first });
    })()`);
    const first = JSON.parse(ids).first;

    // ---- 1) 撤销删掉唯一已渲染轨 → 传输器清空旧 lane，不能继续播放已删轨音频 ----
    const other = await app.eval(`(() => {
      const S = window.__singDebug.singer;
      const oid = S.addTrack();
      S.patchTrack(oid, { singer: 'fake-vb', singerName: '将被撤销', name: '将被撤销的轨', notes: [{id:'n2',startBeat:0,durBeat:0.2,pitch:62,lyric:'a'}] });
      S._acceptResult({ ok: true, bytes: new Uint8Array(window.__swarmWav(0.10, 220)) }, 'test', oid);
      return oid;
    })()`);
    await app.waitFor("window.__singDebug.transport().lanes.length === 1", { timeout: 15000, message: '第一轨（被撤销前）进入传输器' });
    const revBefore = await app.eval(`(() => { window.__revoked = []; window.__origRevoke = URL.revokeObjectURL; URL.revokeObjectURL = (u) => { window.__revoked.push(String(u)); return window.__origRevoke.call(URL, u); }; const S = window.__singDebug.singer; return JSON.stringify({ a: S.renderUrlA, b: S.renderUrlB, r: S.renderUrl }); })()`);
    assert.equal(await app.eval(`(() => { window.__singDebug.singer.undo(); return true; })()`), true);
    await app.waitFor("window.__singDebug.transport().lanes.length === 0", { timeout: 15000, message: '撤销删轨后传输器旧 lane 应清空' });
    const afterUndo = JSON.parse(await app.eval(`(() => { const S = window.__singDebug.singer; return JSON.stringify({ r: S.renderUrl, a: S.renderUrlA, b: S.renderUrlB, ab: S.abWhich, exp: S.exportBytes === null, revoked: window.__revoked }); })()`));
    const beforeUrls = JSON.parse(revBefore);
    assert.equal(afterUndo.r, '', '撤销删轨后 renderUrl 应清空');
    assert.equal(afterUndo.a, '', 'renderUrlA 应清空');
    assert.equal(afterUndo.b, '', 'renderUrlB 应清空');
    assert.equal(afterUndo.exp, true, 'exportBytes 应为 null');
    assert.ok(afterUndo.revoked.includes(beforeUrls.b) || afterUndo.revoked.includes(beforeUrls.r), '已删轨的 Blob URL 应被 revoke');
    await app.eval(`(() => { URL.revokeObjectURL = window.__origRevoke; window.__singDebug.singer.redo(); window.__singDebug.singer.selectTrack(${JSON.stringify(first)}); return true; })()`);
    await app.waitFor("window.__singDebug.singer.tracks.some(t => t.id === " + JSON.stringify(other) + ")", { timeout: 5000 });
    assert.equal(await app.eval("window.__singDebug.singer.renderByTrack[" + JSON.stringify(other) + "] === undefined"), true, 'redo 恢复的轨不继承已删渲染');

    // ---- 2) 先读过 staleRenderIds 缓存后：声库页签/外部 localStorage 改动经 onActivated/focus 同步并失效 ----
    await app.eval(`(() => { window.__singDebug.singer._acceptResult({ ok: true, bytes: new Uint8Array(window.__swarmWav(0.10, 220)) }, 'test', ${JSON.stringify(first)}); return true; })()`);
    assert.equal(await app.eval("window.__singDebug.singer.staleRenderIds.length"), 0, '初始签名匹配');
    // The only vocal engine is DiffSinger. A speaker change must invalidate the old take.
    assert.equal(await app.eval("window.__singDebug.singer.activeTrack.engine"), 'diffsinger');
    assert.equal(await app.eval("!!document.querySelector('select.eng,[data-guide=sing-tab-maker]')"), false);
    await app.eval("window.__singDebug.singer.setRenderEnv({dsSpeaker:'preview-change'}); true");
    assert.equal(await app.eval("window.__singDebug.singer.staleRenderIds.includes(" + JSON.stringify(first) + ")"), true);
    // 2b) 跨页（激活）同步 ds_vocoder：在本页渲染签名已缓存的情况下，切到转录页改 localStorage，再回调教页
    await app.eval(`(() => { const S = window.__singDebug.singer; S._acceptResult({ ok: true, bytes: new Uint8Array(window.__swarmWav(0.10, 220)) }, 'test', ${JSON.stringify(first)}); return true; })()`);
    await app.waitFor("window.__singDebug.singer.staleRenderIds.length === 0", { timeout: 5000, message: '重新接受结果后签名匹配' });
    await app.eval("location.hash = '#/transcribe'; true");
    await sleep(600);
    await app.eval("localStorage.setItem('fufumidi_ds_vocoder_v2', 'voc-activate'); true");
    await app.eval("location.hash = '#/singer'; true");
    await app.waitFor("window.__singDebug.singer.renderEnv.dsVocoder === 'voc-activate'", { timeout: 10000, message: 'onActivated 同步 vocoder 设置' });
    assert.equal(await app.eval("window.__singDebug.singer.staleRenderIds.includes(" + JSON.stringify(first) + ")"), true, '跨页改 vocoder 后旧渲染应过期');
    // 2c) 同页直接改 localStorage 后窗口重新聚焦（focus 事件）同步 ds_speaker
    await app.eval(`(() => { const S = window.__singDebug.singer; S._acceptResult({ ok: true, bytes: new Uint8Array(window.__swarmWav(0.10, 220)) }, 'test', ${JSON.stringify(first)}); return true; })()`);
    await app.waitFor("window.__singDebug.singer.staleRenderIds.length === 0", { timeout: 5000 });
    await app.eval("localStorage.setItem('fufumidi_ds_speaker_v2', 'spk-focus'); window.dispatchEvent(new Event('focus')); true");
    await app.waitFor("window.__singDebug.singer.renderEnv.dsSpeaker === 'spk-focus'", { timeout: 5000, message: 'focus 同步 speaker 设置' });
    assert.equal(await app.eval("window.__singDebug.singer.staleRenderIds.includes(" + JSON.stringify(first) + ")"), true, 'focus 同步后旧渲染应过期');

    // ---- 3) A/B 对比：A 必须装载上一版字节进传输器（用 WAV 时长区分两版）----
    await app.eval(`(() => { window.__singDebug.singer.clearRender(); return true; })()`);
    await app.waitFor("window.__singDebug.transport().lanes.length === 0", { timeout: 10000 });
    await app.eval(`(() => { window.__singDebug.singer._acceptResult({ ok: true, bytes: new Uint8Array(window.__swarmWav(0.10, 220)) }, 'test', ${JSON.stringify(first)}); return true; })()`);
    await app.waitFor("window.__singDebug.transport().lanes.length === 1 && Math.abs(window.__singDebug.transport().lanes[0].buf.duration - 0.10) < 0.03", { timeout: 15000, message: 'B1 进入传输器' });
    await app.eval(`(() => { window.__singDebug.singer._acceptResult({ ok: true, bytes: new Uint8Array(window.__swarmWav(0.30, 330)) }, 'test', ${JSON.stringify(first)}); return true; })()`);
    await app.waitFor("window.__singDebug.transport().lanes.length === 1 && Math.abs(window.__singDebug.transport().lanes[0].buf.duration - 0.30) < 0.03", { timeout: 15000, message: 'B2 进入传输器' });
    assert.equal(await app.eval("window.__singDebug.singer.abWhich"), 'B');
    await app.eval("window.__singDebug.singer.toggleAB('A'); true");
    await app.waitFor("window.__singDebug.singer.abWhich === 'A' && window.__singDebug.transport().lanes.length === 1 && Math.abs(window.__singDebug.transport().lanes[0].buf.duration - 0.10) < 0.03", { timeout: 15000, message: 'A 模式传输器应装载上一版 0.10s 字节' });
    await app.eval("window.__singDebug.singer.toggleAB('B'); true");
    await app.waitFor("window.__singDebug.singer.abWhich === 'B' && window.__singDebug.transport().lanes.length === 1 && Math.abs(window.__singDebug.transport().lanes[0].buf.duration - 0.30) < 0.03", { timeout: 15000, message: 'B 模式传输器恢复当前版 0.30s 字节' });

    // ---- 4) undo/redo 后传输器自动重装：增益与 FX 不能滞留在旧值 ----
    await app.eval(`(() => { const S = window.__singDebug.singer; S.pushUndo(); S.patchTrack(${JSON.stringify(first)}, { gainDb: -6 }); return true; })()`);
    await sleep(300);
    assert.equal(JSON.parse(await app.eval(LANES))[0].gainDb, 0, '应用补丁后传输器仍是旧 lane（等待撤销触发重装）');
    await app.eval('window.__singDebug.singer.undo(); true');
    await app.waitFor("window.__singDebug.transport().lanes.length === 1 && window.__singDebug.transport().lanes[0].gainDb === 0", { timeout: 10000, message: 'undo 后传输器重装为旧增益 0' });
    await app.eval('window.__singDebug.singer.redo(); true');
    await app.waitFor("window.__singDebug.transport().lanes[0].gainDb === -6", { timeout: 10000, message: 'redo 后传输器重装为新增益 -6' });
    await app.eval(`(() => { window.__singDebug.singer.addFx(${JSON.stringify(first)}, 'eq3'); return true; })()`);
    await app.eval('window.__singDebug.reloadTransport().then(() => true)');
    await app.waitFor("window.__singDebug.transport().lanes[0].fx.length === 1", { timeout: 10000, message: '加 FX 重装后 lane 带 FX' });
    await app.eval('window.__singDebug.singer.undo(); true');
    await app.waitFor("window.__singDebug.transport().lanes[0].fx.length === 0", { timeout: 10000, message: 'undo 去掉 FX 后传输器重装，不残留旧 EQ' });

    // ---- 5) 多轨 + removeTrack/undo/redo 删除已渲染轨：只保留仍在轨上的声音，旧 URL 被 revoke ----
    await app.eval(`(() => { const S = window.__singDebug.singer; S.selectTrack(${JSON.stringify(other)}); S.patchTrack(${JSON.stringify(other)}, { name: '将被撤销的轨', singerName: '将被撤销' }); S._acceptResult({ ok: true, bytes: new Uint8Array(window.__swarmWav(0.20, 440)) }, 'test', ${JSON.stringify(other)}); return true; })()`);
    await app.waitFor("window.__singDebug.transport().lanes.length === 2", { timeout: 15000, message: '两轨同时进入传输器' });
    const urlsBeforeMulti = JSON.parse(await app.eval(`(() => { const S = window.__singDebug.singer; window.__revoked = []; window.__origRevoke = URL.revokeObjectURL; URL.revokeObjectURL = (u) => { window.__revoked.push(String(u)); return window.__origRevoke.call(URL, u); }; return JSON.stringify({ a: S.renderUrlA, b: S.renderUrlB, r: S.renderUrl }); })()`));
    await app.eval(`window.__singDebug.singer.removeTrack(${JSON.stringify(other)}); true`);
    await app.waitFor("window.__singDebug.transport().lanes.length === 1 && window.__singDebug.transport().lanes[0].trackId === " + JSON.stringify(first), { timeout: 15000, message: 'removeTrack 删掉第二轨后传输器只剩第一轨' });
    const multiAfter = JSON.parse(await app.eval(`(() => { const S = window.__singDebug.singer; return JSON.stringify({ r: S.renderUrl, revoked: window.__revoked, hasOther: !!S.renderByTrack[${JSON.stringify(other)}], expNull: S.exportBytes === null }); })()`));
    assert.equal(multiAfter.hasOther, false, '已删轨字节应清理');
    assert.equal(multiAfter.expNull, false, '仍存在的第一轨仍可导出');
    assert.notEqual(multiAfter.r, urlsBeforeMulti.r, '已删轨的旧 renderUrl 不能继续用');
    assert.ok(urlsBeforeMulti.r && multiAfter.revoked.includes(urlsBeforeMulti.r), '已删轨的旧 URL 应被 revoke');
    // undo 恢复被删轨本体，但不继承已删渲染；传输器仍只装仍存在的第一轨，不把已删轨声音放回来
    await app.eval('window.__singDebug.singer.undo(); true');
    await app.waitFor("window.__singDebug.singer.tracks.length === 2", { timeout: 5000, message: 'undo 恢复被删轨' });
    await sleep(350);
    const afterRestore = JSON.parse(await app.eval(LANES));
    assert.equal(afterRestore.length, 1, 'undo 恢复无渲染轨后仍只有第一轨发声');
    assert.equal(afterRestore[0].trackId, first);
    assert.equal(await app.eval("!!window.__singDebug.singer.renderByTrack[" + JSON.stringify(other) + "]"), false, '恢复轨不继承已删渲染字节');
    // redo 再次删除：传输器重装后仍只剩第一轨
    await app.eval('window.__singDebug.singer.redo(); true');
    await app.waitFor("window.__singDebug.singer.tracks.length === 1", { timeout: 5000, message: 'redo 再次删掉第二轨' });
    await sleep(350);
    const afterRedoDel = JSON.parse(await app.eval(LANES));
    assert.equal(afterRedoDel.length, 1, 'redo 删轨后传输器不应残留已删轨 lane');
    assert.equal(afterRedoDel[0].trackId, first);

    // Long songs use a viewport canvas. Check navigation also retains the scroll position and selection.
    await app.eval(`(() => {
      const s = window.__singDebug.singer;
      s.selectTrack(s.tracks[0].id);
      s.activeTrack.notes.push({id:'ending',pitch:64,startBeat:1250,durBeat:3,lyric:'末'});
      s.selectMany(['ending']);
      document.querySelector('[data-work-mode]').click();
      return true;
    })()`);
    const ready = "!!document.querySelector('[data-guide=voice-switch]') && window.__singDebug.roll().scrollEl.scrollWidth > 65536";
    await app.waitFor(ready);
    await app.eval("window.__singDebug.roll().scrollEl.scrollLeft = 430; true");
    await app.waitFor("window.__singDebug.roll().scrollEl.scrollLeft === 430 && document.querySelector('.pr-canvas').width < innerWidth * devicePixelRatio + 2");
    for (const target of ['analyze','cover','dialogue','arrange','edit']) {
      await app.eval(`(() => {
        const picker = document.querySelector('[data-guide=voice-switch]');
        picker.value = '${target}';
        picker.dispatchEvent(new Event('change',{bubbles:true}));
        return true;
      })()`);
      await app.waitFor(`location.hash.includes('tab=${target}') && !document.querySelector('.sing-page')`);
      await app.eval(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',bubbles:true,cancelable:true}));
        document.querySelector('.studio-host [data-view=singer]').click(); true`);
      await app.waitFor(ready);
      assert.equal(await app.eval("window.__singDebug.singer.selectedId"), 'ending', target);
      assert.equal(await app.eval("window.__singDebug.roll().scrollEl.scrollLeft"), 430, target);
    }
    await app.eval('URL.revokeObjectURL = window.__origRevoke; true');
  } finally {
    if (app) await app.close();
  }
});
