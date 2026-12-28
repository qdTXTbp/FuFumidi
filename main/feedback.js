// ============================================================
// 问题反馈：收集 → 脱敏 → 打包 → 上传（主进程）
//
// 分工（**脱敏与模板都在已验证的纯函数里**）：
//   main/feedback-format.js   纯函数：slug / 文件名 / md 模板 / 脱敏（有 9 项单测）
//   engine/feedback_bundle.py 打包 zip + **诊断包在进包的路上脱敏**（有 4 项单测）
//   本文件只做接线：调引擎、拼字段、POST worker、失败兜底
//
// 三条出路，任何一条都不能把用户写的东西丢掉：
//   ① 上传到仓库（worker /feedback，写权限在服务端）
//   ② 存到本地 zip（拖进 Issue / 发邮件都行）
//   ③ 复制 md 到剪贴板 / 打开预填的 issue 页（沿用改版前的做法）
// ============================================================
'use strict';

const os = require('node:os');
const crypto = require('node:crypto');

function registerFeedbackIpc({ ipcMain, dialog, BrowserWindow, app, path, fs, spawnEngine, net, readSettings }) {
  const F = require('./feedback-format');

  /** 反馈通道候选地址，按顺序试，某一个不通用下一个。
   *
   *  ★ 平台选型是**实测**出来的（详见 docs/feedback-repo/README.md）：
   *    · `*.workers.dev`：**SNI 阻断**，不只是 DNS 污染 —— 用 DoH 拿到真实 CF IP 后带正确
   *      SNI 直连，三个 IP 全部在 TLS 握手时被 RST。所以它已经从候选里删掉：留着只会
   *      白等 15 秒超时，没有任何成功率。
   *    · Deno Deploy：Cloudflare 收购 Deno 团队后**已停服**，新账号注册 403。
   *    · **Netlify**：`*.netlify.app` 实测未被阻断（404 / 0.49 秒），是当前主通道。
   *    · `fusync.de5.net`：协作者的云同步 worker，CN 实测 3.7 秒可达 —— 反馈路由还没
   *      部署上去（现在返回 401），部署后它就是国内更快的那条。
   *
   *  （Netlify Functions 的默认路径形态 `/.netlify/functions/feedback` 实测 **404** —— 自定义路径
   *    已生效，所以那条候选已删，不留无用请求。） */
  const BASES = [
    'https://fufumidi-feedback.netlify.app',
    'https://fusync.de5.net',
  ];
  const BASE_TIMEOUT_MS = 15000;   // 被墙的域名会一直挂着，给它 15 秒就换下一个

  function settingsPath() {
    try {
      const s = typeof readSettings === 'function' ? readSettings() : null;
      if (s && typeof s === 'object' && s.__path) return String(s.__path);
    } catch (e) { /* 忽略 */ }
    const env = process.env.FUFUMIDI_SETTINGS_PATH;
    return env && fs.existsSync(env) ? env : '';
  }

  /** 稳定安装 id：随机 UUID，只用于限流与去重，不含任何身份信息 */
  function installId() {
    const p = path.join(app.getPath('userData'), 'install-id');
    try {
      const v = fs.readFileSync(p, 'utf8').trim();
      if (/^[a-f0-9-]{16,}$/i.test(v)) return v;
    } catch (e) { /* 还没有 */ }
    const id = crypto.randomUUID();
    try { fs.writeFileSync(p, id, 'utf8'); } catch (e) { /* 写不了就用本次的 */ }
    return id;
  }

  function runEngine(args, script, timeoutMs = 120000) {
    return new Promise((resolve) => {
      let done = false, child;
      const t = setTimeout(() => {
        if (done) return;
        fin({ ok: false, error: '引擎超时' });
        try { child?.killTree?.(); } catch { /* The engine may already have stopped. */ }
      }, timeoutMs);
      const fin = (v) => { if (!done) { done = true; clearTimeout(t); resolve(v); } };
      try {
        child = spawnEngine(args, {
          script, timeoutMs,
          onDone: (code, r) => fin({ ok: code === 0, result: (r && r.result) || null, raw: (r && r.out) || '' }),
          onError: (e) => fin({ ok: false, error: String(e) }),
        });
      } catch (e) { fin({ ok: false, error: String(e) }); }
    });
  }

  /** 体检报告（health.py，自带 redactor） */
  async function healthReport() {
    const r = await runEngine([], 'health.py', 180000);
    if (!r.ok) return { ok: false, text: '', error: r.error };
    const res = r.result || {};
    const text = res.report_text || res.report?.report_text || res.report;
    return { ok: true, text: typeof text === 'string' ? text : '', raw: res };
  }

  /** 诊断包（diag.py → 原始 zip；脱敏在打包阶段做） */
  async function diagZip(p) {
    const r = await runEngine(['-o', p], 'diag.py', 180000);
    const st = fs.lstatSync(p, { throwIfNoEntry: false });
    if (!r.ok || !r.result?.ok || !st?.isFile() || st.nlink !== 1 || !st.size) {
      return { ok: false, error: r.error || '诊断包生成失败' };
    }
    return { ok: true, path: p, bytes: st.size };
  }

  function ctxFor(fields, opts = {}) {
    const cpus = os.cpus() || [];
    let gpu = '';
    try {
      const list = (fields && fields.gpuList) || [];
      gpu = list.filter(Boolean).slice(0, 2).join(' / ');
    } catch (e) { /* 忽略 */ }
    return {
      id: opts.id,
      createdAt: new Date().toISOString(),
      appVersion: String(app.getVersion() || ''),
      build: String(process.env.FUFUMIDI_BUILD || ''),
      os: os.platform() + ' ' + os.release() + ' (' + os.arch() + ')',
      cpu: (cpus[0] && cpus[0].model) || '',
      gpu,
      mem: Math.round(os.totalmem() / 1073741824) + ' GB',
      install: app.isPackaged ? '安装版' : '开发版',
      installId: installId(),
      healthReport: opts.healthReport || '',
      hasDiagnostic: !!opts.hasDiagnostic,
      attachments: opts.attachments || [],
      source: 'app',
    };
  }

  async function buildAll(fields, includeDiagnostic, scratch) {
    const f = fields || {};
    const id = F.feedbackId(new Date(), crypto.randomBytes(3).toString('hex'));
    const [health, diag] = await Promise.all([
      healthReport(),
      includeDiagnostic ? diagZip(scratch('diagnostic.zip')) : { ok: false, skipped: true },
    ]);
    const host = os.hostname();
    const user = (os.userInfo && os.userInfo().username) || '';
    const sanitizeOpts = { hostname: host, username: user };
    // 体检报告已经自带 redactor，这里再兜一次（防御式：rules 变了这里仍然拦得住）
    const report = health.ok ? F.sanitizeText(health.text, sanitizeOpts) : '';
    const attachments = [];
    if (diag.ok) attachments.push({ name: 'diagnostic.zip', bytes: diag.bytes, path: diag.path });
    const ctx = ctxFor(f, { id, healthReport: report, hasDiagnostic: !!diag.ok, attachments });
    const markdown = F.sanitizeText(F.buildMarkdown(f, ctx), sanitizeOpts);
    return { id, markdown, filePath: F.fileNameFor(id, f.title, f.kind), health: report, diag, ctx };
  }

  // One private directory per request, allocated lazily. No renderer-provided
  // path or user-selected output is ever added to this list.
  function withFeedback(action) {
    return async (evt, payload = {}) => {
      const owned = new Set();
      let dir, identity;
      function scratch(name) {
        if (!dir) {
          dir = fs.mkdtempSync(path.join(app.getPath('temp'), 'fufumidi-feedback-'));
          identity = fs.lstatSync(dir);
        }
        const file = path.join(dir, name);
        if (fs.lstatSync(file, { throwIfNoEntry: false })) throw Error('打包失败');
        owned.add(file);
        return file;
      }
      try {
        const b = await buildAll(payload?.fields, payload?.includeDiagnostic, scratch);
        return await action(b, scratch, evt, payload || {});
      } catch (e) { return { ok: false, error: String(e?.message || e) }; }
      finally {
        if (identity) {
          try {
            const st = fs.lstatSync(dir);
            if (st.isDirectory() && st.dev === identity.dev && st.ino === identity.ino) {
              for (const file of owned) {
                try {
                  const item = fs.lstatSync(file, { throwIfNoEntry: false });
                  if (item?.isFile() && item.nlink === 1) fs.unlinkSync(file);
                } catch { /* Absent or locked by a terminating worker. */ }
              }
              fs.rmdirSync(dir); // Only remove an empty, still-owned directory.
            }
          } catch (e) { require('./log').write('WARN', 'feedback cleanup', e.code); }
        }
      }
    };
  }

  async function pack(b, scratch) {
    const md = scratch('issue.md'), report = b.health ? scratch('health-report.md') : '';
    const file = scratch('bundle.zip');
    fs.writeFileSync(md, b.markdown, { flag: 'wx' });
    if (report) fs.writeFileSync(report, b.health, { flag: 'wx' });
    const res = await runEngine(['--out', file, '--md', md, '--report', report,
      '--diag', b.diag.ok ? b.diag.path : ''], 'feedback_bundle.py', 180000);
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!res.ok || !res.result?.ok || !st?.isFile() || st.nlink !== 1 || !st.size) {
      throw Error(res.result?.error || res.error || '打包失败');
    }
    return { file, result: res.result };
  }

  ipcMain.handle('feedback:preview', withFeedback(async b => {
    return {
      ok: true, id: b.id, markdown: b.markdown, path: b.filePath,
      attachments: b.ctx.attachments.map((a) => ({ name: a.name, bytes: a.bytes })),
      healthOk: !!b.health,
    };
  }));

  // 本地打包（失败兜底 / 手动提交）
  ipcMain.handle('feedback:saveLocal', withFeedback(async (b, scratch, evt) => {
    const win = BrowserWindow.fromWebContents(evt.sender);
    const r = await dialog.showSaveDialog(win, {
      title: '保存反馈包',
      defaultPath: path.join(app.getPath('downloads'), 'fufumidi-feedback-' + b.id + '.zip'),
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    const res = await pack(b, scratch);
    if (!path.relative(fs.realpathSync(path.dirname(res.file)), fs.realpathSync(path.dirname(r.filePath)))) {
      throw Error('打包失败');
    }
    const stage = path.join(path.dirname(r.filePath), '.' + crypto.randomUUID() + '.tmp');
    await fs.promises.copyFile(res.file, stage, fs.constants.COPYFILE_EXCL);
    try { await fs.promises.rename(stage, r.filePath); }
    catch (err) { await fs.promises.unlink(stage).catch(() => {}); throw err; }
    return { ok: true, path: r.filePath, bytes: res.result.bytes, entries: res.result.entries, stripped: res.result.stripped };
  }));

  // 上传（worker 持有写仓库的令牌；客户端只 POST）
  ipcMain.handle('feedback:submit', withFeedback(async (b, scratch, _evt, payload) => {
    const { fields, turnstile, createIssue } = payload;
    const body = {
      installId: b.ctx.installId,
      kind: fields && fields.kind, area: fields && fields.area, severity: fields && fields.severity,
      title: fields && fields.title, filePath: b.filePath, md: b.markdown,
      createIssue: createIssue !== false,
      turnstile: turnstile || '',
      attachments: [],
    };
    let bundle;
    if (b.diag.ok) {
      // Only the bundled copy has passed the settings and log redactor.
      bundle = await pack(b, scratch);
      const AdmZip = require('adm-zip');
      const clean = new AdmZip(bundle.file).readFile('diagnostic.zip');
      if (!clean?.length) throw Error('诊断包生成失败');
      body.attachments.push({ name: 'diagnostic.zip', b64: clean.toString('base64') });
    }
    let lastErr = '';
    for (const base of BASES) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), BASE_TIMEOUT_MS);
      try {
        const res = await net.fetch(base + '/feedback', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
          signal: ctrl.signal,
        });
        const j = await res.json().catch(() => null);
        if (res.ok && j && j.ok) {
          return { ok: true, id: j.id, url: j.url, path: j.path, issue: j.issue || null };
        }
        lastErr = (j && j.error) || ('HTTP ' + res.status);
        if (res.status === 429 || res.status === 413 || res.status === 400) break;   // 这些重试也没用
      } catch (e) { lastErr = String((e && e.message) || e); }
      finally { clearTimeout(timer); }
    }
    // 上传失败：**自动兜一份到本地**，用户不至于白填
    const local = path.join(app.getPath('downloads'), 'fufumidi-feedback-' + b.id + '.zip');
    let savedLocal = false;
    try {
      bundle ||= await pack(b, scratch);
      await fs.promises.copyFile(bundle.file, local, fs.constants.COPYFILE_EXCL);
      savedLocal = true;
    } catch (e) { lastErr += ' / ' + e.message; }
    return { ok: false, error: lastErr || '上传失败', savedLocal, localPath: savedLocal ? local : '', markdown: b.markdown };
  }));

  /** 网页兜底：把 md 变成 GitHub「新建文件」页（路径 + 内容都预填） */
  ipcMain.handle('feedback:webFallback', withFeedback(async b => {
    const repo = 'qdTXTbp/FuFumidi-Feedback';
    const url = 'https://github.com/' + repo + '/new/main?filename=' + encodeURIComponent(b.filePath)
      + '&value=' + encodeURIComponent(b.markdown.slice(0, 6000));
    return { ok: true, url, markdown: b.markdown, path: b.filePath };
  }));

  return { installId };
}

module.exports = { registerFeedbackIpc };
