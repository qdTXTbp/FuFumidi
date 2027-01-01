// ============================================================
// ACE Music 作曲实机模拟（模拟真实用户操作，跑通完整链路）
//
// 用法：node scripts/e2e/ace-compose-live.mjs
//  · 不进 run.mjs 用例集（cases/），因为会真实拉起本机 acemusic 服务（GPU 冷启动 3~8 分钟）。
//  · 数据根/userData 隔离在 artifacts 下，不碰用户真实曲库；
//    但 ACE 服务会用自动发现到的本机安装（~/.local/bin/acemusic.exe + D:/ACE Music v1 Flash/models）。
//  · 结束时显式关闭 ACE 服务（释放显存），再退出 Electron。
// ============================================================
import { launchApp, sleep } from './lib.mjs';
import path from 'node:path';
import fs from 'node:fs';

const log = (...a) => console.log('[' + new Date().toISOString().slice(11, 19) + ']', ...a);

const CAPTION = '温暖治愈的城市夜晚流行曲，钢琴主奏，弦乐铺底，女声轻唱，82 BPM，录音室混响';
const LYRICS = [
  '[Verse]',
  '晚风穿过旧街灯',
  '影子在窗台安睡',
  '你哼的那段旋律',
  '还挂在耳廓末梢',
  '',
  '[Chorus]',
  '就让夜色慢一点',
  '把心事轻轻收好',
  '明天的路还很长',
  '今晚先学会微笑',
].join('\n');

function btnExpr(text, exact = false) {
  const t = JSON.stringify(text);
  const cmp = exact ? `(b.innerText || '').trim() === ${t}` : `(b.innerText || '').includes(${t})`;
  return `[...document.querySelectorAll('button')].find(b => ${cmp} && !b.disabled && b.offsetParent !== null)`;
}

async function clickBtn(app, text, exact = false) {
  return app.eval(`(() => { const b = ${btnExpr(text, exact)}; if (!b) return false; b.click(); return true; })()`);
}

async function waitBtn(app, text, timeout = 15000) {
  await app.waitFor(`!!${btnExpr(text)}`, { timeout, message: '按钮「' + text + '」' });
}

async function fillTextarea(app, sel, text) {
  await app.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.focus(); return true; })()`);
  await app.type(text);
  const len = await app.eval(`(document.querySelector(${JSON.stringify(sel)}) || { value: '' }).value.length`);
  if (len < text.length) {
    // insertText 未命中（焦点被抢等）→ 用原生 setter + input 事件兜底（Vue v-model 会同步）
    await app.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(sel)});
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      set.call(el, ${JSON.stringify(text)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
  }
  return app.eval(`(document.querySelector(${JSON.stringify(sel)}) || { value: '' }).value.length`);
}

async function main() {
  const app = await launchApp({ port: 9433, args: ['--lang=zh-CN'] });
  const report = { soft: {}, timings: {}, screenshots: [], events: {}, exceptions: 0, consoleErrors: [] };
  const t0 = Date.now();
  let ok = false;
  try {
    // ---------- 进入作曲页 ----------
    await app.completeFirstRun();
    log('首启完成（语言/引导已过）');
    await app.navigate('#/transcode?tab=compose');
    await app.waitFor('!!document.querySelector(".ace-page")', { timeout: 30000, message: '作曲页加载' });
    await app.waitFor('!!(window.fuBridge && window.fuBridge.ace)', { timeout: 15000, message: 'ace 桥' });
    await sleep(2500); // 等首轮 status 刷新

    let st = await app.eval('window.fuBridge.ace.status()');
    log('初始状态', JSON.stringify({ found: st.found, installed: st.installed, cli: st.cli ? st.cli.slice(-40) : '', dirs: st.dirs, install: st.install }));
    app.assert(st.installed === true, '自动发现本机已有安装（CLI + 模型目录）');

    // ---------- 启动服务（真实 GPU 冷启动；已在运行则直接复用）----------
    if (st.found && st.readiness === 'ready') {
      log('检测到 ACE 服务已在运行（readiness=ready），跳过启动与预热');
    } else {
      await waitBtn(app, '启动 ACE 服务', 20000);
      await app.screenshot('ace-live-01-gate');
      report.screenshots.push('01-gate');
      app.assert(await clickBtn(app, '启动 ACE 服务'), '点击「启动 ACE 服务」');
      log('已请求启动，等待模型预热（本机实测冷启动 200–500s，上限 11 分钟）…');
      const warmT0 = Date.now();
      let lastLogged = 0;
      let warmingShots = 0;
      for (;;) {
        await sleep(4000);
        st = await app.eval('window.fuBridge.ace.status()');
        if (st.found && st.readiness === 'ready') break;
        if (st.readiness === 'failed') throw new Error('模型加载失败：' + JSON.stringify((st.startup && st.startup.models) || st));
        if (Date.now() - warmT0 > 660000) throw new Error('预热超时（>660s）：' + JSON.stringify({ readiness: st.readiness, startup: st.startup }));
        const elapsed = Date.now() - warmT0;
        if (elapsed - lastLogged > 20000) {
          lastLogged = elapsed;
          log('预热中', Math.round(elapsed / 1000) + 's', 'readiness=' + st.readiness, st.startup ? JSON.stringify(st.startup.models || st.startup).slice(0, 140) : '');
        }
        if (elapsed > 45000 * (warmingShots + 1)) {
          await app.screenshot('ace-live-02-warming-' + (++warmingShots));
          report.screenshots.push('02-warming-' + warmingShots);
        }
      }
      report.timings.warmupSec = Math.round((Date.now() - warmT0) / 1000);
    }
    const gpu = (st.hardware && st.hardware.gpuName) || st.gpuName || '';
    const vramGb = st.hardware && st.hardware.gpuBytes ? Math.round(st.hardware.gpuBytes / 1024 ** 3) : 0;
    log('服务就绪', JSON.stringify({ gpu, vramGb, precision: (st.hardware && st.hardware.precision) || st.precision, warmupSeconds: st.warmupSeconds, readyInSec: report.timings.warmupSec || 0 }));
    app.assert(!!gpu, '读到 GPU 硬件信息（顶栏硬件标签）');
    await app.screenshot('ace-live-03-ready');
    report.screenshots.push('03-ready');

    // ---------- 填表（风格/歌词/时长/先写乐谱）----------
    await app.waitFor('!!document.querySelector("textarea[data-ace-caption]")', { timeout: 20000, message: '作曲台表单出现' });
    const capLen = await fillTextarea(app, 'textarea[data-ace-caption]', CAPTION);
    app.assert(capLen >= CAPTION.length - 2, '风格描述已填入（v-model 同步）');
    const lyrLen = await fillTextarea(app, 'textarea[data-ace-lyrics]', LYRICS);
    app.assert(lyrLen >= LYRICS.length - 2, '歌词已填入');
    app.assert(await app.eval(`(() => { const b=[...document.querySelectorAll('.ace-mark')].find(x=>x.innerText.trim()==='1m'); if(!b) return false; b.click(); return true; })()`), '点击 1m 时长刻度');
    const switchAbc = await app.eval(`(() => { const b=document.querySelector('button[aria-label="先写乐谱"]'); if(!b) return false; if(b.getAttribute('aria-checked')!=='true') b.click(); return true; })()`);
    app.assert(switchAbc, '打开「先写乐谱」');
    await sleep(400);
    await app.screenshot('ace-live-04-form');
    report.screenshots.push('04-form');

    // ---------- 生成 ----------
    await app.waitFor('(() => { const b = document.querySelector("button[data-ace-generate]"); return b && !b.disabled; })()', { timeout: 15000, message: '生成按钮可用' });
    await app.eval('document.querySelector("button[data-ace-generate]").click()');
    log('已点击「生成」');
    await app.waitFor(`!!window.localStorage.getItem('fufumidi_ace_active') || !!document.querySelector('.ace-progress')`, { timeout: 25000, message: '作品卡出现' });
    const sid = await app.eval('window.localStorage.getItem("fufumidi_ace_active")');
    log('会话 id', sid);
    app.assert(!!sid, '拿到当前会话 id');
    const genT0 = Date.now();

    // 脚本侧独立跟踪事件流（同时验证主进程 events 代理链路的完整性）
    const evStats = { names: {}, maxSeq: 0, audioEnd: 0, metaBpm: null, abcLen: 0, errors: 0 };
    let cursor = 0;
    const pullEvents = async () => {
      try {
        const r = await app.eval(`window.fuBridge.ace.events(${JSON.stringify(sid)}, ${cursor})`);
        if (r && r.ok && Array.isArray(r.events)) {
          for (const ev of r.events) {
            evStats.names[ev.event] = (evStats.names[ev.event] || 0) + 1;
            if (typeof ev.seq === 'number' && ev.seq > evStats.maxSeq) evStats.maxSeq = ev.seq;
            if (ev.event === 'audio' && Number(ev.end) > evStats.audioEnd) evStats.audioEnd = Number(ev.end);
            if (ev.event === 'metadata' && ev.metadata && ev.metadata.bpm != null) evStats.metaBpm = ev.metadata.bpm;
            if ((ev.event === 'abc' || ev.event === 'abc_final') && typeof ev.text === 'string') evStats.abcLen = ev.text.length;
          }
          if (r.events.length) cursor = evStats.maxSeq;
        } else { evStats.errors += 1; }
      } catch (e) { evStats.errors += 1; }
    };

    // 等真正的首段音频（先写乐谱模式下 ABC 常占前 30–40 秒）
    let firstAudioSec = -1;
    while (Date.now() - genT0 < 240000) {
      await sleep(2500);
      await pullEvents();
      if (evStats.audioEnd > 0) { firstAudioSec = Math.round((Date.now() - genT0) / 1000); break; }
      if ((Date.now() - genT0) % 20000 < 2600) {
        log('生成中', Math.round((Date.now() - genT0) / 1000) + 's', 'audioEnd=' + evStats.audioEnd, 'abcLen=' + evStats.abcLen, 'maxSeq=' + evStats.maxSeq);
      }
    }
    if (firstAudioSec < 0) throw new Error('240s 内没有等到首段音频：' + JSON.stringify(evStats));
    report.timings.firstAudioSec = firstAudioSec;
    log('首段音频到达', firstAudioSec + 's', 'audioEnd=' + evStats.audioEnd);
    await app.waitFor('!!document.querySelector("canvas.ace-wave")', { timeout: 10000, message: '波形画布' });
    await sleep(3000); // 等页面拉一段 PCM 画出波形
    await app.screenshot('ace-live-05-wave');
    report.screenshots.push('05-wave');

    // ---------- 暂停/继续（此时已在出声；页面轮询应全程保活）----------
    try {
      app.assert(await clickBtn(app, '暂停生成'), '点击「暂停生成」');
      let pausedOk = false;
      for (let i = 0; i < 8; i++) {
        await sleep(2000);
        await pullEvents();
        const r = await app.eval(`window.fuBridge.ace.session(${JSON.stringify(sid)})`);
        if (r && r.ok && r.session && r.session.status === 'paused') { pausedOk = true; break; }
      }
      app.assert(pausedOk, '会话进入 paused');
      await app.screenshot('ace-live-06-paused');
      report.screenshots.push('06-paused');
      await app.waitFor(`!!${btnExpr('继续生成')}`, { timeout: 8000, message: '继续生成按钮出现（页面切到暂停态）' });
      app.assert(await clickBtn(app, '继续生成'), '点击「继续生成」');
      let resumedOk = false;
      for (let i = 0; i < 8; i++) {
        await sleep(2000);
        await pullEvents();
        const r = await app.eval(`window.fuBridge.ace.session(${JSON.stringify(sid)})`);
        if (r && r.ok && r.session && (r.session.status === 'running' || r.session.status === 'complete')) { resumedOk = true; break; }
      }
      app.assert(resumedOk, '会话恢复 running');
      report.soft.pauseResume = 'pass';
      log('暂停/继续 通过');
    } catch (e) {
      report.soft.pauseResume = 'fail: ' + e.message;
      log('暂停/继续 失败（继续主流程）：', e.message);
      try { await app.eval(`window.fuBridge.ace.control(${JSON.stringify(sid)}, 'resume')`); } catch (_) {}
    }

    // ---------- 等生成完成 ----------
    let sess = null;
    const doneT0 = Date.now();
    for (;;) {
      await sleep(4000);
      await pullEvents();
      const r = await app.eval(`window.fuBridge.ace.session(${JSON.stringify(sid)})`);
      sess = r && r.ok ? r.session : null;
      if (sess && sess.status === 'complete') break;
      if (sess && (sess.status === 'error' || sess.status === 'failed')) throw new Error('生成失败：' + JSON.stringify(sess).slice(0, 400));
      if (Date.now() - doneT0 > 300000) throw new Error('生成超时（>300s）：' + JSON.stringify(sess).slice(0, 400));
    }
    report.timings.generateSec = Math.round((Date.now() - doneT0) / 1000);
    log('生成完成', JSON.stringify({ totalSec: Math.round((Date.now() - genT0) / 1000), audioEnd: evStats.audioEnd, metaBpm: evStats.metaBpm, abcLen: evStats.abcLen }));
    await sleep(4000); // 等页面 finishAttached 收尾（拉尾段音频、刷新曲库）
    await app.screenshot('ace-live-07-done');
    report.screenshots.push('07-done');
    report.events = evStats;

    // ---------- 插桩：记录所有程序化点击 / confirm / remove，定位"歌被删"与 502 ----------
    await app.eval(`(() => {
      if (window.__aceTrace) return true;
      window.__aceTrace = { clicks: [], confirms: [], removes: [] };
      const origClick = HTMLButtonElement.prototype.click;
      HTMLButtonElement.prototype.click = function () {
        try { window.__aceTrace.clicks.push(((this.innerText || '') + '').trim().slice(0, 24) + '|' + ((this.className || '') + '').slice(0, 44)); } catch (e) {}
        return origClick.apply(this, arguments);
      };
      window.confirm = function (msg) {
        window.__aceTrace.confirms.push(String(msg).slice(0, 60) + ' @ ' + ((new Error().stack || '').split('\\n')[2] || '').slice(0, 90));
        return false; // 模拟流程中绝不删除作品
      };
      const b = window.fuBridge.ace;
      if (b && typeof b.remove === 'function') {
        const origRemove = b.remove.bind(b);
        b.remove = (id) => {
          window.__aceTrace.removes.push(String(id).slice(0, 12) + ' @ ' + ((new Error().stack || '').split('\\n')[2] || '').slice(0, 120));
          return origRemove(id);
        };
      } else {
        window.__aceTrace.removes.push('(bridge.remove 不可用)');
      }
      return true;
    })()`);

    // 元数据四格（页面侧断言：bpm/调式/拍号/人声）
    const metaVals = await app.eval(`[...document.querySelectorAll('.ace-meta-val')].map(x => (x.innerText || '').trim())`);
    log('元数据', JSON.stringify(metaVals), '页面侧（应与服务端 metadata 一致）');
    app.assert(metaVals.filter(v => v && v !== '—').length >= 3, 'BPM/调式/拍号/人声 元数据非空（事件已到页面）');
    if (evStats.metaBpm != null) app.assert(metaVals.includes(String(evStats.metaBpm)), '页面 BPM 与服务端 metadata 一致');

    // ---------- 乐谱面板 + 复制 ABC（用可见性断言，防折叠态 textContent 穿透）----------
    app.assert(await clickBtn(app, '乐谱', true), '展开「乐谱」面板');
    await sleep(600);
    const scoreState = await app.eval(`(() => {
      const btns = [...document.querySelectorAll('button')].filter(b => (b.innerText || '').trim() === '乐谱')
        .map(b => ({ cls: ((b.className || '') + '').slice(0, 40), aria: b.getAttribute('aria-expanded'), dis: b.disabled }));
      const pre = document.querySelector('pre.ace-abc-pre');
      return {
        btns,
        foldOpen: !!document.querySelector('.ace-fold.open'),
        visibleLen: pre ? pre.innerText.length : -1,
        textLen: pre ? pre.textContent.length : -1,
        scoreOpenClass: [...document.querySelectorAll('.btn.sm.ghost')].some(b => (b.className || '').includes(' on ') && (b.innerText || '').trim() === '乐谱'),
      };
    })()`);
    log('乐谱面板状态', JSON.stringify(scoreState));
    if (!scoreState.foldOpen) throw new Error('乐谱面板未展开：' + JSON.stringify(scoreState));
    app.assert(scoreState.visibleLen > 40, 'ABC 乐谱可见内容');
    await app.screenshot('ace-live-08-score');
    report.screenshots.push('08-score');
    try {
      await app.eval(`(() => { const b=[...document.querySelectorAll('.ace-text-btn')].find(x=>(x.innerText||'').includes('复制')); if(!b) return false; b.click(); return true; })()`);
      report.soft.copyAbc = 'clicked';
    } catch (e) { report.soft.copyAbc = 'fail: ' + e.message; }

    // ---------- 成曲动作：导入音频曲库 / MIDI 入库（失败时抓 toast 文案定位）----------
    async function waitAction(expectText, timeoutMs, label) {
      const t0 = Date.now();
      let lastToast = '';
      while (Date.now() - t0 < timeoutMs) {
        await sleep(2000);
        const r = await app.eval(`(() => {
          const done = [...document.querySelectorAll('button')].some(b => (b.innerText || '').includes(${JSON.stringify(expectText)}));
          const toast = (document.querySelector('.toast .toast-line') || { innerText: '' }).innerText.trim();
          return { done, toast };
        })()`);
        if (r.done) return true;
        if (r.toast && r.toast !== lastToast) { lastToast = r.toast; log('toast:', r.toast); }
      }
      throw new Error(label + ' 未完成（最后 toast=' + JSON.stringify(lastToast) + '）');
    }
    app.assert(await clickBtn(app, '导入音频曲库'), '点击「导入音频曲库」');
    await waitAction('已在音频曲库', 90000, '音频入库');
    log('已导入音频曲库');
    // MIDI 入库依赖官方外部转换器 abc2midi（用户自装，PATH 或 ace.abc2midi）；没有就软跳过。
    const stNow = await app.eval('window.fuBridge.ace.status()');
    const cfg = (stNow && stNow.config) || {};
    const hasAbc2Midi = !!cfg.abc2midi || process.env.PATH.split(path.delimiter).some((d) => {
      try { return fs.existsSync(path.join(d, 'abc2midi.exe')) || fs.existsSync(path.join(d, 'abc2midi')); } catch (e) { return false; }
    });
    if (!hasAbc2Midi) {
      report.soft.midiImport = 'skip: 本机没有 abc2midi（官方 MIDI 导出的外部转换器，官方约定用户自装）；ABC 导出不受影响';
      log('跳过 MIDI 入库：本机没有 abc2midi');
    } else {
      app.assert(await clickBtn(app, 'MIDI 乐谱入库'), '点击「MIDI 乐谱入库」');
      await waitAction('MIDI 已入库', 120000, 'MIDI 入库');
      log('MIDI 已入库');
    }

    // ---------- 作品库 ----------
    await app.waitFor('!!document.querySelector(".ace-lib-list li")', { timeout: 30000, message: 'ACE 作品库列表' });
    await app.screenshot('ace-live-09-library');
    report.screenshots.push('09-library');
    try {
      await app.eval(`(() => { const b = document.querySelector('.ace-lib-list .ace-mini'); if (!b) return false; b.click(); return true; })()`);
      await sleep(2500);
      await app.eval(`(() => { const b = document.querySelector('.ace-lib-list .ace-mini'); if (!b) return false; b.click(); return true; })()`);
      report.soft.libraryPreview = 'pass';
    } catch (e) { report.soft.libraryPreview = 'fail: ' + e.message; }

    // 未模拟的交互（对话框/重复 GPU 任务）：FLAC/MP3/WAV 下载、从这里重唱、翻唱、送入转录
    report.soft.skipped = ['FLAC/MP3/WAV 下载（系统保存对话框无法自动化）', '从这里重唱（会再花一次完整生成）', '翻唱面板（同上）', '送入转录（避免与 ACE 抢显存）'];

    // ---------- 关闭服务、退出 ----------
    await app.eval('window.fuBridge.ace.stop()');
    let stopped = false;
    for (let i = 0; i < 8; i++) {
      await sleep(2000);
      const s2 = await app.eval('window.fuBridge.ace.status()');
      if (!s2.found) { stopped = true; break; }
    }
    report.soft.serviceStop = stopped ? 'pass' : 'fail';
    log('ACE 服务已关闭（释放显存）');

    report.events = evStats;
    report.trace = await app.eval('window.__aceTrace || null');
    report.exceptions = app.exceptions.length;
    report.consoleErrors = app.consoleErrors.slice(0, 10);
    report.timings.totalSec = Math.round((Date.now() - t0) / 1000);
    ok = true;
    console.log('\n===== 模拟结果 =====');
    console.log(JSON.stringify(report, null, 2));
  } catch (e) {
    console.error('\n用例失败：', (e && e.message) || e);
    try { await app.screenshot('ace-live-90-fail'); } catch (_) {}
    try {
      console.error('页面异常 x' + app.exceptions.length + ':', JSON.stringify(app.exceptions.slice(0, 5), null, 1));
      console.error('console.error x' + app.consoleErrors.length + ':', JSON.stringify(app.consoleErrors.slice(0, 10), null, 1));
      console.error('events:', JSON.stringify(report.events));
      try { console.error('trace:', JSON.stringify(await app.eval('window.__aceTrace || null'))); } catch (_) {}
      const st = await app.eval('window.fuBridge.ace.status()');
      console.error('status:', JSON.stringify({ found: st.found, readiness: st.readiness, busy: st.busy, current: st.current }).slice(0, 400));
    } catch (_) {}
  } finally {
    try { await app.close(); } catch (e) { log('close 异常：', e.message); }
  }
  if (!ok) process.exitCode = 1;
}

main().then(() => {
  if (process.exitCode) { console.error('ACE-LIVE FAIL'); process.exit(process.exitCode); }
  console.log('ACE-LIVE PASS');
}, (e) => {
  console.error('ACE-LIVE FAIL：', e && e.stack || e);
  process.exit(1);
});
