// 作曲页视觉/响应式实机验收：真实启动 ACE 服务到就绪，只做多尺寸截图与控件核对，不生成歌曲。
import { launchApp, sleep } from './lib.mjs';

const log = (...a) => console.log('[' + new Date().toISOString().slice(11, 19) + ']', ...a);

async function metrics(app) {
  return app.eval(`(() => {
    const grid = document.querySelector('.ace-grid');
    const stage = document.querySelector('.ace-stage');
    const compose = document.querySelector('.ace-compose');
    const lib = document.querySelector('.ace-library');
    const title = document.querySelector('.ace-welcome-title');
    const spin = document.querySelector('.ace-spinner');
    const rect = (el) => el ? { w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) } : null;
    return {
      cols: grid ? getComputedStyle(grid).gridTemplateColumns : '',
      stage: rect(stage), compose: rect(compose), lib: rect(lib),
      title: rect(title),
      spinRadius: spin ? getComputedStyle(spin).borderRadius : '',
      spinCorner: spin ? (getComputedStyle(spin).cornerShape || '(n/a)') : '',
      overflowX: document.querySelector('.ace-page')?.scrollWidth > document.querySelector('.ace-page')?.clientWidth + 2,
    };
  })()`);
}

async function main() {
  const app = await launchApp({ args: ['--lang=zh-CN'] });
  try {
    await app.completeFirstRun();
    await app.navigate('#/transcode?tab=compose');
    await app.waitFor('!!document.querySelector(".ace-page")', { timeout: 20000, message: '作曲页' });
    await sleep(2500);

    // 真实启动到 ready（若已在运行则跳过）
    let st = await app.eval('window.fuBridge.ace.status()');
    if (!(st.found && st.readiness === 'ready')) {
      await app.eval(`(() => { const b = [...document.querySelectorAll('button')].find(x => (x.innerText||'').includes('启动 ACE 服务')); if (b) b.click(); })()`);
      await sleep(4000);
      log('warming', JSON.stringify(await metrics(app)));
      await app.screenshot('ace-design-warming');
      const t0 = Date.now();
      for (;;) {
        await sleep(5000);
        st = await app.eval('window.fuBridge.ace.status()');
        if (st.found && st.readiness === 'ready') break;
        if (st.readiness === 'failed') throw new Error('模型加载失败');
        if (Date.now() - t0 > 660000) throw new Error('预热超时');
      }
    }
    log('ready');

    const sizes = [
      { w: 1600, h: 960, tag: 'wide' },
      { w: 1280, h: 820, tag: 'medium' },
      { w: 1080, h: 780, tag: 'narrow' },
      { w: 860, h: 720, tag: 'tiny' },
    ];
    for (const s of sizes) {
      await app.send('Emulation.setDeviceMetricsOverride', { width: s.w, height: s.h, deviceScaleFactor: 1, mobile: false });
      await sleep(400);
      log(s.tag, s.w + 'x' + s.h, JSON.stringify(await metrics(app)));
      await app.screenshot('ace-design-' + s.tag);
    }

    const before = await app.eval(`(() => {
      const sw = document.querySelector('button[aria-label="自动时长"]');
      if (!sw) return null;
      const r = sw.getAttribute('aria-checked'); sw.click(); return r;
    })()`);
    await sleep(300);
    const autoCheck = await app.eval(`(() => ({
      after: document.querySelector('button[aria-label="自动时长"]')?.getAttribute('aria-checked'),
      rangeDisabled: document.querySelector('.ace-range')?.disabled,
      timeText: document.querySelector('.ace-field-off .ace-time')?.innerText,
    }))()`);
    log('auto-duration', JSON.stringify({ before, ...autoCheck }));
    await app.screenshot('ace-design-auto');

    await app.eval('window.fuBridge.ace.stop()');
    await sleep(3000);
  } finally {
    await app.close();
  }
}
main().then(() => { console.log('DESIGN-CHECK PASS'); }, (e) => { console.error('DESIGN-CHECK FAIL', e); process.exit(1); });
