// ============================================================
// 主进程 GPU 增强包 IPC：状态、安装、卸载、下载与自动检测
//
// 支持四种 kind：cuda / rocm / xpu / dml（见 main/gpu.js 的 KIND_PY）。
// ★ ROCm 的轮子只有 cp312，必须在 Python 3.12 运行时下才生效；
//   3.11 下安装/启用都会被拒（并给出可操作的说明），避免下 1.9GB 却装而无用。
// ============================================================
'use strict';
const { StringDecoder } = require('node:string_decoder');
const Paths = require('./paths');
const { pipCommand } = require('./python-pip');
const { hasRvcEncoder, rvcSupported, prepareRvcWheels, cleanupRvcWheels, rvcPipArgs, rvcImportProbe } = require('./rvc-runtime');
const Gpu = require('./gpu');
const DownloadRegistry = require('./download-registry');
const DS = require('./download-source');
const { chooseGpuInstall, reusable, pipSources, requirements, missingPins, cudaReady } = require('./gpu-track');
// ★ 统一走 fast-download：多源测速 + Range 分段（8 段 × 4 并发）+ 断点续传 + 慢源自动轮换。
//   原先这里是内联的 `net.fetch` 单连接流，分卷之间还串行，实测合计只有 3.2 Mbps。
const createFastDownload = require('./fast-download');
// ROCm 架构覆盖表：安装后校验失败时给出「这颗卡的 gfx 在不在包里」的可操作原因
const rocmArch = require('./gpu-arch');
const crypto = require('node:crypto');
const fsForHash = require('node:fs');

// The checksum file is uploaded last. Never mix legacy and 7.1 volumes.
function gpuAssetsFor(assets, kind) {
  const stem = 'fufumidi-gpu-' + kind + '-710.zip';
  const file = n => assets.find(a => a.name === n);
  if (!file(stem + '.sha256')) return [];
  const files = file(stem) ? [file(stem)] : assets.filter(a =>
    a.name?.startsWith(stem + '.') && /^\d{3}$/.test(a.name.slice(stem.length + 1)))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!file(stem) && (files.length < 2 || files.some((a, i) => Number(a.name.slice(-3)) !== i + 1))) return [];
  if (files.some(a => !/^sha256:[a-f0-9]{64}$/i.test(a.digest || '') || !a.size)) return [];
  return files;
}

async function verifyDownloaded(file, expected, bytes) {
  if (!expected) return;
  if (!/^sha256:[a-f0-9]{64}$/i.test(expected) || fsForHash.statSync(file).size !== bytes) throw new Error('增强包文件大小或校验码无效');
  const hash = crypto.createHash('sha256');
  for await (const buf of fsForHash.createReadStream(file)) hash.update(buf);
  if ('sha256:' + hash.digest('hex') !== expected.toLowerCase()) throw new Error('增强包 SHA-256 校验失败');
}

/** 从 GitHub Release 资产地址里取出 tag：.../releases/download/<tag>/<file> */
function ghReleaseTagOf(url) {
  const m = String(url || '').match(/\/releases\/download\/([^/]+)\//);
  return m ? m[1] : '';
}

// Only release volumes verified by this installation. The shared download
// directory can hold a different GPU's partial download and offline files.
function cleanupGpuVolumes(folder, jobs, fastDL, removeEmpty = true) {
  const path = require('node:path');
  try { if (!fsForHash.lstatSync(folder).isDirectory()) return; } catch { return; }
  for (const job of jobs) {
    if (!job.owned || path.dirname(path.resolve(job.outPath)) !== path.resolve(folder)) continue;
    try {
      const file = fsForHash.lstatSync(job.outPath);
      const saved = job.owned;
      if (!file.isFile() || file.nlink > 1 || file.ino !== saved.ino || file.size !== saved.size ||
          file.ctimeMs !== saved.ctimeMs || file.mtimeMs !== saved.mtimeMs) continue;
      fastDL.cleanDownloadParts?.(job.outPath);
      fsForHash.unlinkSync(job.outPath);
    } catch { /* Do not replace a successful install with a cleanup failure. */ }
  }
  if (removeEmpty) try { fsForHash.rmdirSync(folder); } catch { /* Keep all other entries. */ }
}

function registerGpuIpc({
  ipcMain,
  dialog,
  BrowserWindow,
  app,
  path,
  fs,
  net,
  spawn,
  stopEngineWorker,
  resetBaseToCpu,
  installedGpuKinds,
  gpuEnhanceDir,
  gpuEnhanceSite,
  inferGpuKind,
  writeGpuManifest,
  installGpuSite,
  isSplitPackagePath,
  combineSplitParts,
  // ---- 新增：类型与 Python 版本约束 ----
  GPU_KINDS,
  KIND_LABEL,
  isGpuKind,
  requiredPython,
  fitsPython,
  readGpuManifest,
  currentPythonMinor,
  pythonForMinor,
  engineDir,
  engineEnv,
  resolvePython,
  runEngineInline,
  parsePyJson,
}) {
  // 安装/下载的可取消状态：pip 子进程引用 + 下载 AbortController
  let _gpuInstallProc = null;
  let _gpuDownloadCtl = null;
  let _gpuCanceled = false;
  let changingPack = false;
  let pendingCleanup;
  function releaseRvcCache() {
    // A status check can arrive while an installation is consuming the cache.
    // Coalesce checks and make a new installer wait for the first one.
    pendingCleanup ??= Promise.resolve().then(() => cleanupRvcWheels(Paths.pipCacheDir()))
      .catch(() => {}).finally(() => { pendingCleanup = undefined; });
    return pendingCleanup;
  }
  function handleChange(channel, task) {
    ipcMain.handle(channel, async (...args) => {
      if (changingPack) return { ok: false, error: '正在处理其他 GPU 增强包，请稍后重试' };
      changingPack = true;
      try {
        if (pendingCleanup) await pendingCleanup;
        const result = await task(...args);
        if (result?.ok && result.kind === 'rvc') await releaseRvcCache();
        return result;
      }
      finally { changingPack = false; }
    });
  }

  /**
   * 展开增强包 ZIP，带停滞看门狗。
   *
   * Expand-Archive 既不报进度、也不会超时，卡住就是无限等 —— 有用户实测挂了两小时，
   * 界面停在 99%、既不报错也不退出（2026-11-29 反馈）。解压几万个 .pyd/.dll 时
   * 杀毒软件的实时扫描能把 5 分钟拖成几小时，所以这里每 8 秒采样解压目录：
   * 体积/文件数有增长就回调 onTick，连续 10 分钟零增长即判定停滞、杀掉进程并给出可操作的原因。
   */
  async function extractGpuZip(zipPath, destDir, onTick, extraHint) {
    const ps = spawn(resolvePython(), ['-I', '-B', '-X', 'utf8', path.join(engineDir(), 'gpu_extract.py'), zipPath, destDir],
      { windowsHide: true, cwd: engineDir() });
    let stderr = '';
    try { ps.stderr.on('data', (d) => { if (stderr.length < 600) stderr += String(d); }); } catch (e) { /* 收集失败不影响解压 */ }
    const stats = () => {
      let files = 0, bytes = 0;
      const walk = (p) => {
        let ents;
        try { ents = fs.readdirSync(p, { withFileTypes: true }); } catch (e) { return; }
        for (const e of ents) {
          const q = path.join(p, e.name);
          if (e.isDirectory()) walk(q);
          else { files++; try { bytes += fs.statSync(q).size; } catch (e2) { /* 正在写入，跳过 */ } }
        }
      };
      walk(destDir);
      return { files, bytes };
    };
    let last = stats(), stall = 0, killed = false;
    const timer = setInterval(() => {
      const s = stats();
      if (s.bytes > last.bytes || s.files > last.files) {
        last = s;
        stall = 0;
        if (onTick) { try { onTick(s); } catch (e) { /* 回调失败不影响解压 */ } }
      } else if (++stall >= 75) {          // 75 × 8s = 10 分钟
        killed = true;
        clearInterval(timer);
        try { ps.kill(); } catch (e) { /* 可能已自行退出 */ }
      }
    }, 8000);
    try {
      await new Promise((res, rej) => {
        ps.on('close', (c) => {
          clearInterval(timer);
          if (killed) {
            return rej(new Error('解压停滞超过 10 分钟，已中止。常见原因：杀毒软件逐个扫描解压出来的文件（可临时关闭实时保护后重试）、磁盘空间不足、或安装包损坏' + (extraHint ? '。' + extraHint : '')));
          }
          return c === 0 ? res() : rej(new Error('解压失败（退出码 ' + c + '）' + (stderr.trim() ? '：' + stderr.trim().slice(0, 400) : '')));
        });
        ps.on('error', (e) => { clearInterval(timer); rej(e); });
      });
    } finally {
      clearInterval(timer);
    }
  }

  function _killProcTree(pid) {
    try {
      if (!pid) return;
      const { spawnSync } = require('child_process');
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
      else { try { process.kill(-pid, 'SIGKILL'); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } } }
    } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
  }

  /** 该 kind 的语言/环境前置条件（供 UI 与错误信息复用） */
  function kindPrereq(kind) {
    const need = requiredPython(kind);
    const cur = currentPythonMinor();
    const ok = fitsPython(kind, cur);
    const hasRuntime = need ? !!pythonForMinor(need) : false;
    // ★ 2026-10-19 用户要求：Python 运行时换成 3.12 之后，按 3.11 构建的包**不再拦截下载安装**。
    //   版本不匹配只作为提示（warn）交给界面 —— 装上一个 ABI 不匹配的包，最坏结果只是引擎
    //   加载失败并自动回退 CPU，不该让用户连下都下不了。
    const warn = (!ok && need)
      ? (need + ' 版 · 与当前运行时不匹配，可安装；若引擎加载失败会自动回退 CPU')
      : '';
    return { kind, label: KIND_LABEL[kind] || kind, requiresPython: need, currentPython: cur, fits: ok, hasRuntime, warn };
  }

  /** 前置条件检查：**不再拦截**（返回 null = 放行）。版本不匹配的判断留在 kindPrereq().warn 里，
      由界面提示用户，而不是把按钮变灰。 */
  function prereqError(kind) {
    return null;
  }
  function prereqErrorLegacy(kind) {
    const p = kindPrereq(kind);
    if (p.fits) return null;
    if (p.requiresPython === '3.12') {
      // ★ 用户实测反馈：「ROCm 包显示需要 Python 3.12，但本工具只有 3.11」。
      //   查下来是**我们这边缺一环**：pythonForMinor('3.12') 只负责「查找」3.12 运行时，
      //   而全仓库没有任何地方能把它装进来 —— 于是这个选项对用户是死的：
      //   界面提供、点了不让装、还让他去装一个拿不到的运行时。
      //   在真正提供 3.12 运行时之前，文案必须给出**走得通的那条路**：
      //   ★ DirectML 增强包已下线，AMD 目前没有可自动安装的 GPU 路径，文案必须说清而不是指向一个不存在的包。
      return 'ROCm 增强包只有 Python 3.12（cp312）轮子，而内置引擎运行时是 Python ' + p.currentPython + '；'
        + '本工具目前**不提供** Python 3.12 运行时，所以这个包暂时装不了（不提供下载，避免白下 1.9GB）。'
        + 'AMD 显卡当前只能走 CPU（原 DirectML 增强包已下线）。';
    }
    return '该增强包要求 Python ' + p.requiresPython + '，当前运行时是 ' + p.currentPython + '。';
  }

  // 取消进行中的 GPU 增强包安装/下载：杀掉 pip 进程树并中止下载流。
  function cancelInstall() {
    _gpuCanceled = true;
    try { if (_gpuDownloadCtl) _gpuDownloadCtl.abort(); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    try { if (_gpuInstallProc && _gpuInstallProc.pid) _killProcTree(_gpuInstallProc.pid); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    return { ok: true };
  }
  ipcMain.handle('gpu:cancelInstall', cancelInstall);

  // Each probe starts a new interpreter with just the candidate package.
  // Only a successful device operation can change the preferred backend.
  async function probeCudaModules(track) {
    // Use a separate process so an incompatible ORT DLL cannot invalidate
    // a successful Torch run or leak stale modules into the next attempt.
    const provider = track === 'cu126' ? 'DmlExecutionProvider' : 'CUDAExecutionProvider';
    const script = [
      'import engine_gpu, json',
      "print('###ACCEL ' + json.dumps(engine_gpu.probe_acceleration(" + JSON.stringify(provider) + ")))",
    ].join('\n');
    try {
      const r = await runEngineInline(script, 'cuda');
      const found = (r.out || '').match(/###ACCEL\s+(\{.*\})/);
      if (r.ok !== false && found) return JSON.parse(found[1]);
    } catch { /* A missing provider is not a failed Torch operation. */ }
    return { ok:false, provider, issue:'ONNX_PROBE' };
  }

  async function validatePack(kind, adapter, requiredPins) {
    if (!isGpuKind(kind) || !installedGpuKinds().includes(kind)) return { ok: false, error: '未找到增强包' };
    const minor = currentPythonMinor();
    if (!fitsPython(kind, minor)) {
      return { ok: false, kind, error: (KIND_LABEL[kind] || kind) + ' 需要 Python ' +
        (Gpu.packAbi(kind) || requiredPython(kind)) + '，当前为 ' + minor };
    }
    if (kind === 'rvc') return hasRvcEncoder(gpuEnhanceSite(kind))
      ? { ok: true, kind, active: true }
      : { ok: false, kind, error: 'RVC 推理包缺少编码器依赖，请重新安装。' };
    if (adapter != null && (!Number.isInteger(adapter) || adapter < 0 || adapter > 63)) return { ok: false, error: '设备编号无效' };
    const verified = await verifyTorchBackend(kind, adapter);
    if (!verified.ok && (!verified.error || verified.error === 'backend unavailable')) {
      verified.error = KIND_LABEL[kind] + ' 未检测到可用设备，请检查驱动和硬件支持';
    }
    if (kind === 'cuda' && verified.ok) {
      const track = verified.cuda_version === '12.6' ? 'cu126' : 'cu128';
      verified.acceleration = await probeCudaModules(track);
      if (requiredPins && !cudaReady(verified.acceleration, requiredPins)) {
        verified.ok = false;
        verified.error = 'CUDA 组件未通过运行验证，未切换增强包';
      }
    }
    const previous = readGpuManifest(kind)?.compute;
    if (kind === 'dml' && !verified.ok && previous?.ok && adapter != null && adapter !== previous.adapter) {
      return { ok: false, kind, verified, error: verified.error, restored: true };
    }
    await stopEngineWorker();
    Gpu.recordGpuCheck(kind, verified);
    return { ok: !!verified.ok, kind, verified, active: !!verified.ok, error: verified.error,
      archUnsupported: !!verified.arch_unsupported, requiresPython: requiredPython(kind) };
  }

  // Capture the selected DXGI device before swapping the package directory.
  // The new manifest must earn its own compute result on that same device.
  function probeForInstall(kind, requiredPins) {
    const prior = kind === 'dml' && readGpuManifest(kind)?.compute;
    const adapter = prior?.ok === true && Number.isInteger(prior.adapter) &&
      prior.adapter >= 0 && prior.adapter < 64 ? prior.adapter : undefined;
    return () => validatePack(kind, adapter, requiredPins);
  }

  handleChange('gpu:activate', async (_e, kind, adapter) => {
    try { return await validatePack(kind, adapter); }
    catch (e) { return { ok: false, error: String(e.message || e) }; }
  });

  ipcMain.handle('gpu:status', async () => {
    try {
      const dirs = installedGpuKinds();
      const out = { ok: true, isolated: true, paths: dirs, kinds: dirs, currentPython: currentPythonMinor() };
      Object.assign(out, Gpu.gpuPlan(out.currentPython));
      for (const k of GPU_KINDS) {
        out[k] = dirs.indexOf(k) >= 0;
        if (dirs.indexOf(k) >= 0) out[k + 'Active'] = k === 'rvc'
          ? fitsPython(k, out.currentPython) && hasRvcEncoder(gpuEnhanceSite(k)) : out.active === k;
      }
      out.rvcSupported = rvcSupported(out.currentPython);
      if (out.rvcActive && !changingPack) await releaseRvcCache();
      // rocm 已安装但当前解释器不满足 → 需切到 3.12 才生效
      out.needsPython312 = dirs.indexOf('rocm') >= 0 && !fitsPython('rocm', currentPythonMinor());
      out.canPython312 = !!pythonForMinor('3.12');
      return out;
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  handleChange('gpu:uninstall', async (_e, kind) => {
    const k = String(kind || '').toLowerCase();
    if (!isGpuKind(k)) return { ok: false, error: '未知的增强包类型' };
    const dir = gpuEnhanceDir(k);
    const existed = fs.existsSync(dir);
    try { if (k !== 'rvc') await stopEngineWorker(); }
    catch (e) { return { ok: false, error: String(e.message || e) }; }
    if (existed) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
    }
    const restored = Gpu.gpuPlan(currentPythonMinor()).selected || k === 'rvc' ? false : await resetBaseToCpu();
    return { ok: true, removed: existed, restored };
  });

  // GPU 增强包资产挂在**历史 tag** 上（如 v2.1.0 / gpu-v2），不在 releases/latest 里，
  // 所以必须遍历 release 列表找到「第一个带 fufumidi-gpu-* 资产的 release」，不能只看 latest。
  // 两边都查：GitHub 是资产名的权威来源；CNB 镜像仓库有一份同结构副本。
  // 按下载源偏好决定先查哪边（与 update.js / download-source.js 的语义一致），
  // 任一侧不可达或没找到就自动换另一侧 —— 国内网络下 GitHub API 常不通，靠回退仍能列出并下载。
  const GPU_ASSET_RE = /^fufumidi-gpu-/i;
  // 发现阶段必须限时：不加超时的话 GitHub 在国内会挂很久，设置页会一直转圈
  const timeoutSignal = (ms) => {
    try { return AbortSignal.timeout(ms); } catch (e) { return undefined; }
  };
  function firstGpuRelease(list) {
    if (!Array.isArray(list)) return null;
    for (const rel of list) {
      if ((rel.assets || []).some((a) => GPU_ASSET_RE.test(a.name || ''))) return rel;
    }
    return null;
  }
  async function githubGpuReleases() {
    const r = await fetch('https://api.github.com/repos/qdTXTbp/FuFumidi/releases/tags/gpu-v2',
      { headers: { 'User-Agent': 'FuFumidi-Update' }, signal: timeoutSignal(12000) });
    const data = await r.json();
    return data?.tag_name === 'gpu-v2' ? [data] : null;
  }
  // 注意端点选择：api.cnb.cool 需要鉴权（匿名请求 401 "user is not logged in"），
  // 应用是公开分发的、不能内嵌令牌，所以这里必须走 **cnb.cool 的 Web 同名路径** ——
  // 它匿名可取，且要带上 Accept: application/vnd.cnb.api+json（否则返回 HTML 页面）。
  // page_size 要显式给，默认只返回 10 条，可能漏掉带 GPU 资产的那个 release。
  async function cnbGpuReleases() {
    const repo = DS.CNB_MIRROR_REPOS.fufumidi;
    const r = await fetch(`https://cnb.cool/${repo}/-/releases?page=1&page_size=100`,
      { headers: { Accept: 'application/vnd.cnb.api+json' }, signal: timeoutSignal(8000) });
    const j = await r.json();
    const list = Array.isArray(j) ? j : (j.releases || null);
    return Array.isArray(list) ? list : null;
  }
  async function findGpuRelease() {
    // GitHub supplies digests. Actual downloads retain the user's preferred mirror.
    const chain = [githubGpuReleases, cnbGpuReleases];
    for (const fetchList of chain) {
      try {
        const list = await fetchList();
        const rel = list?.find(r => r.tag_name === 'gpu-v2' && r.assets?.length) || firstGpuRelease(list);
        if (rel) return rel;
      } catch (e) { /* 换另一个源 */ }
    }
    return null;
  }

  /** 分卷资产名：fufumidi-gpu-<kind>.partN 或 fufumidi-gpu-<kind>[-parts].zip.00N */
  function splitPartsFor(assets, kind) {
    const re = new RegExp('^fufumidi-gpu-' + kind + '(?:-parts)?\\.(zip\\.\\d{3}|part\\d+)$', 'i');
    const parts = (assets || []).filter((a) => a.name && re.test(a.name));
    parts.sort((a, b) => splitNum(a.name) - splitNum(b.name));
    return parts;
  }
  function splitNum(name) {
    const m = String(name || '').match(/(\d+)\s*$/);
    return m ? parseInt(m[1], 10) : 0;
  }

  ipcMain.handle('gpu:listPackages', async () => {
    try {
      const rel = await findGpuRelease();
      if (!rel) return { ok: true, packages: [] };
      const assets = rel.assets || [];
      const out = [];
      for (const kind of GPU_KINDS) {
        if (kind === 'rvc') continue; // Only the hash-locked installer can fetch RVC code.
        const current = gpuAssetsFor(assets, kind);
        if (current.length) {
          const files = current.map(a => ({ name: a.name, url: a.browser_download_url, size: a.size, digest: a.digest }));
          out.push({ build: '7.1', tag: rel.tag_name, name: files[0].name, url: files[0].url, kind,
            size: files.reduce((sum, a) => sum + a.size, 0), split: files.length > 1, files,
            requiresPython: requiredPython(kind), warn: kindPrereq(kind).warn });
          if (kind !== 'cuda') continue;
        }
        const single = assets.find((a) => a.name && a.name.toLowerCase() === ('fufumidi-gpu-' + kind + '.zip'));
        if (single) {
          out.push({ tag: rel.tag_name, name: single.name, url: single.browser_download_url,
            size: single.size, digest: single.digest, kind, requiresPython: requiredPython(kind), warn: kindPrereq(kind).warn });
        }
        const parts = splitPartsFor(assets, kind);
        if (parts.length) {
          out.push({
            tag: rel.tag_name, build: current.length ? '7.0' : '',
            name: 'fufumidi-gpu-' + kind + '-parts (split)',
            kind,
            split: true,
            requiresPython: requiredPython(kind),
            size: parts.reduce((sum, a) => sum + (a.size || 0), 0),
            url: parts[0].browser_download_url,
            files: parts.map(a => ({ name: a.name, url: a.browser_download_url, size: a.size, digest: a.digest }))
          });
        }
      }
      return { ok: true, packages: out, currentPython: currentPythonMinor() };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('dialog:pickZip', async (evt) => {
    const win = BrowserWindow.fromWebContents(evt.sender);
    const r = await dialog.showOpenDialog(win, { title: '选择 GPU 增强包', filters: [{ name: 'GPU 增强包', extensions: ['zip', ...Array.from({ length: 99 }, (_, i) => String(i + 1).padStart(3, '0')), 'part1', 'part2', 'part3', 'part4', 'part5'] }], properties: ['openFile', 'multiSelections'] });
    if (r.canceled || !r.filePaths || !r.filePaths.length) return null;
    return r.filePaths;
  });

  handleChange('gpu:importLocal', async (evt, localPath, kind) => {
    let localPaths = Array.isArray(localPath) ? localPath : [localPath];
    if (!localPaths.length || localPaths.some(p => !p || !fs.existsSync(p))) return { ok: false, error: '本地文件不存在' };
    let staging;
    try {
      const first = localPaths[0];
      const detected = inferGpuKind(first);
      const split = /^(fufumidi-gpu-(?:cuda|xpu|rocm|dml)-710\.zip)\.\d{3}$/i.exec(path.basename(first));
      if (split) {
        const folder = path.dirname(first);
        const base = split[1];
        if (localPaths.some(p => path.dirname(p) !== folder || !path.basename(p).startsWith(base + '.'))) {
          throw new Error('请仅选择同一增强包的分卷');
        }
        const manifest = path.join(folder, base + '.sha256');
        if (fs.existsSync(manifest)) {
          const lines = fs.readFileSync(manifest, 'ascii').trim().split(/\r?\n/);
          localPaths = [];
          for (const [i, line] of lines.entries()) {
            const [hash, name] = line.trim().split(/\s+/);
            if (name !== base + '.' + String(i + 1).padStart(3, '0')) throw new Error('增强包校验清单不完整');
            const part = path.join(folder, name);
            if (!fs.existsSync(part)) throw new Error('缺少增强包分卷 ' + name);
            await verifyDownloaded(part, 'sha256:' + hash, fs.statSync(part).size);
            localPaths.push(part);
          }
        } else if (localPaths.length === 1) {
          localPaths = fs.readdirSync(folder).filter(n => n.startsWith(base + '.') && /^\d{3}$/.test(n.slice(base.length + 1)))
            .sort().map(n => path.join(folder, n));
        }
        localPaths.sort();
        if (localPaths.length < 2 || localPaths.some((p, i) => Number(p.slice(-3)) !== i + 1)) {
          throw new Error('缺少增强包分卷，请将全部分卷放在同一目录');
        }
      }
      const k = String(detected || kind || '').toLowerCase();
      if (!isGpuKind(k)) return { ok: false, error: '无法识别增强包类型，请选择 CUDA、ROCm、XPU、ONNX DirectML 或 RVC 包或分卷' };
      const block = prereqError(k);
      if (block) return { ok: false, kind: k, error: block, requiresPython: requiredPython(k) };
      if (!split && /^fufumidi-gpu-\w+-710\.zip$/i.test(path.basename(first)) && fs.existsSync(first + '.sha256')) {
        const [hash, name] = fs.readFileSync(first + '.sha256', 'ascii').trim().split(/\s+/);
        if (name !== path.basename(first) || localPaths.length !== 1) throw new Error('增强包校验清单不匹配');
        await verifyDownloaded(first, 'sha256:' + hash, fs.statSync(first).size);
      }
      staging = fs.mkdtempSync(path.join(Paths.tempDir(), 'gpu-import-'));
      const zipTmp = path.join(staging, 'package.zip');
      if (localPaths.length > 1 || isSplitPackagePath(first)) {
        await combineSplitParts(localPaths, zipTmp);
      } else {
        fs.copyFileSync(first, zipTmp);
      }
      const extractDir = path.join(staging, 'extract');
      fs.mkdirSync(extractDir, { recursive: true });
      await extractGpuZip(zipTmp, extractDir, null);
      const spSrc = path.join(extractDir, 'site-packages');
      if (!fs.existsSync(spSrc)) return { ok: false, error: '压缩包内缺少 site-packages 目录' };
      if (k === 'rvc' && !hasRvcEncoder(spSrc)) {
        return { ok: false, kind: k, error: 'RVC 推理包缺少编码器依赖，请重新安装。' };
      }
      if (k !== 'rvc') await stopEngineWorker();
      const result = await installGpuSite(k, spSrc, { name: path.basename(first), source: 'local',
        requiresPython: requiredPython(k) }, probeForInstall(k), { consumeStage: true });
      return { ...result, split: localPaths.length > 1 || isSplitPackagePath(first) };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
    finally {
      if (staging) try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* temp cleanup */ }
    }
  });

  ipcMain.handle('gpu:packageUrl', async (_e, kind) => {
    try {
      if (!isGpuKind(kind) || kind === 'rvc') return { ok: false, error: '未知的增强包类型' };
      const rel = await findGpuRelease();
      const assets = ((rel && rel.assets) || []).filter(a => a.name && a.name.toLowerCase().includes('gpu-' + kind) && a.name.toLowerCase().endsWith('.zip'));
      if (!assets.length) return { ok: false, error: '未找到 GPU 增强包资产：fufumidi-gpu-' + kind + '.zip' };
      const a = assets[0];
      return { ok: true, url: a.browser_download_url, name: a.name, size: a.size, digest:a.digest };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  handleChange('gpu:downloadPackage', async (evt, opts) => {
    if (!opts || (!opts.url && !(opts.files && opts.files.length))) return { ok: false, error: 'empty url' };
    const kind = String(opts.kind || inferGpuKind(opts.name || (opts.files && opts.files[0] && (opts.files[0].name || opts.files[0].url)) || opts.url) || '').toLowerCase();
    if (!isGpuKind(kind) || kind === 'rvc') return { ok: false, error: '无法识别增强包类型' };
    // 前置条件（如 ROCm 需 Python 3.12）：先拦下来，别让用户白下 1.9GB
    const block = prereqError(kind);
    if (block) return { ok: false, kind, error: block, requiresPython: requiredPython(kind) };
    // 下载、合并、解压以及跨卷时复制的预留空间。
    // 不先查的话，用户会白下 3.5 GB、等完解压，最后在复制阶段拿到一个 EPERM ——
    // 2026-11-29 的反馈正是如此（数据目录在 C 盘、C 盘写满，报 EPERM，用户以为是中文路径的锅）。
    const needBytes = ({ dml: .25, xpu: 5.5, rocm: 9.5 }[kind] || 12) * 1024 ** 3;
    let freeBytes = -1;
    try { const st = fs.statfsSync(Paths.tempDir()); freeBytes = st.bavail * st.bsize; } catch (e) { /* 拿不到剩余空间就不拦 */ }
    if (freeBytes >= 0 && freeBytes < needBytes) {
      return {
        ok: false, kind,
        error: '磁盘空间不足：安装 GPU 加速包峰值需要约 ' + (needBytes / 1024 ** 3) + ' GB，当前数据目录所在磁盘只剩 ' + (freeBytes / 1024 ** 3).toFixed(1) + ' GB。请在「设置 → 存储」把数据目录改到空间充足的磁盘（比如 D 盘），或清理空间后重试。',
        requiresPython: requiredPython(kind),
      };
    }
    const win = BrowserWindow.fromWebContents(evt.sender);
    const temp = Paths.tempDir();
    const dlDir = path.join(temp, 'fufumidi-gpu-dl');
    let staging;
    let lastErr = null;
    _gpuCanceled = false;
    const ctl = new AbortController();
    _gpuDownloadCtl = ctl;   // 供 gpu:cancelInstall 中止下载流
    try {
      fs.mkdirSync(dlDir, {recursive:true});
      if (!fs.lstatSync(dlDir).isDirectory()) throw new Error('增强包临时目录不能是链接');
      const files = (Array.isArray(opts.files) && opts.files.length) ? opts.files : [{ name: opts.name || '', url: opts.url, size: opts.size || 0, digest:opts.digest }];
      const isSplit = files.length > 1 || /.part\d+$|\.zip\.\d{3}$/i.test(files[0].name || '');
      const totalAll = files.reduce((sum, f) => sum + (f.size || 0), 0);
      let receivedAll = 0;
      // Bound package-level concurrency while permitting range workers per volume.
      const FastDL = createFastDownload({ net, fs, path });
      const PART_CONCURRENCY = 3;
      const source = DS.currentSource();
      const jobs = files.map((f) => {
        if (!f || !f.url) throw new Error('missing file url');
        const name = f.name || decodeURIComponent((new URL(f.url).pathname.split('/').pop() || 'part'));
        if (!/^[\w.-]+$/.test(name) || name.startsWith('.')) throw new Error('增强包文件名无效');
        // 候选源：自有 CNB 镜像（按下载源偏好排前/排后）+ GitHub 各加速镜像。
        // GPU 包体积远超 CNB 的两个体积上限（git 推送 256 MiB / git raw 读取 100 MiB），
        // 所以镜像只能落在 CNB Release 资产上（对象存储），地址形如
        // /-/releases/download/<tag>/<file>；tag 与 GitHub 侧保持一致。
        const cnbUrl = ghReleaseTagOf(f.url) ? DS.cnbRepoReleaseUrl(DS.CNB_MIRROR_REPOS.fufumidi, ghReleaseTagOf(f.url), name) : null;
        const urls = DS.orderUrls(cnbUrl, DS.githubMirrorCandidates(f.url), source);
        const preferredUrl = source === 'cnb' ? (cnbUrl || '') : source === 'github' ? f.url : '';
        return {
          name, urls, preferredUrl,
          outPath: path.join(dlDir, name), digest: f.digest, size: f.size,
          // 声明体积已知时用它当"过小"下限的一半，避免代理拦截的半截文件被当成成功
          minSize: (f.size || 0) > 0 ? Math.max(1024, Math.min(f.size, 200000)) : 200000,
          done: 0,
        };
      });
      if (new Set(jobs.map(j => j.name.toLowerCase())).size !== jobs.length) throw new Error('增强包文件名重复');
      const emitProgress = () => {
        receivedAll = 0;
        let speed = 0;
        const now = Date.now();
        for (const j of jobs) {
          receivedAll += j.done;
          if (now - j.at < 3000) speed += j.speed;
        }
        if (win && !win.isDestroyed()) {
          win.webContents.send('gpu:progress', {
            received: receivedAll, total: totalAll,
            percent: totalAll ? Math.min(99, Math.round(receivedAll / totalAll * 100)) : 0,
            speed, bytesDone: receivedAll,
          });
        }
      };
      let cursor = 0;
      // 阶段提示：下载之后还有「合并分卷 → 解压 → 安装到运行时」三步，几 GB 数据要花 5~15 分钟，
      // 而这三步都没有百分比可报。此前只发 percent，浮层就停在 99% 一动不动 —— 用户看到的是
      // 「CUDA 下载卡在 99%，点下载进程里没有任何信息」（2026-11-29 的真实反馈）。
      // 前端浮层早已预留了 gpuInstall.text 的展示位（App.vue 的 .gpu-bar-tip），这里把话说清楚。
      const sendStage = (text) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('gpu:progress', {
            received: receivedAll, total: totalAll, percent: 99, text, speed: 0,
          });
        }
      };
      const worker = async () => {
        for (;;) {
          if (_gpuCanceled || lastErr) return;
          const i = cursor++;
          if (i >= jobs.length) return;
          const j = jobs[i];
          try {
            const previous = fs.lstatSync(j.outPath, {throwIfNoEntry:false});
            if (previous) {
              if (!previous.isFile() || previous.nlink > 1) throw new Error('增强包下载位置已被占用');
              if (j.digest) {
                try {
                  await verifyDownloaded(j.outPath, j.digest, j.size);
                  if (/^fufumidi-gpu-(?:cuda|xpu|rocm|dml)(?:-710|-parts)?(?:\.zip(?:\.\d{3})?|\.part\d+)$/i.test(j.name))
                    j.owned = previous;
                  j.done = j.size;
                  emitProgress();
                  continue;
                } catch { /* Preserve unknown or changed files instead of overwriting them. */ }
              }
              const key = crypto.createHash('sha256').update(j.urls.join('\n')).digest('hex').slice(0,16);
              j.outPath = path.join(dlDir, j.name + '.retry-' + key);
              const retry = fs.lstatSync(j.outPath,{throwIfNoEntry:false});
              if (retry) {
                if (!j.digest || !retry.isFile() || retry.nlink > 1) throw new Error('增强包下载位置已被占用');
                await verifyDownloaded(j.outPath, j.digest, j.size);
                j.owned = retry;
                j.done = j.size;
                emitProgress();
                continue;
              }
            }
            const expected = j.digest && Number.isSafeInteger(j.size) && j.size > 0 ? j.size : 0;
            const plan = expected ? createFastDownload.pure.pinnedPlan(expected,
              j.preferredUrl, String(j.digest).replace(/^sha256:/i, '')) : {};
            await FastDL.downloadFast({
              ...plan, urls: j.urls, preferredUrl: j.preferredUrl,
              dest: j.outPath, expectSize: expected, maxSize: expected,
              minSize: j.minSize,
              headers: { 'user-agent': 'FuFumidi' },
              // fast-download 的取消判据是 `.aborted` / `.isUserAbort`
              isUserAbort: { get aborted() { return _gpuCanceled; } },
              ctrl: ctl,
              onProgress: (p) => {
                if (p && typeof p.received === 'number') j.done = p.received;
                j.at = Date.now();
                j.speed = p?.done ? 0 : (p?.speed || 0);
                emitProgress();
              },
            });
            j.speed = 0;
            j.owned = fs.lstatSync(j.outPath);
            try { await verifyDownloaded(j.outPath, j.digest, j.size); }
            catch (error) {
              // This completed file came from the current download and failed
              // verification. Keep unrelated packages and partial files intact.
              cleanupGpuVolumes(dlDir, [j], FastDL, false);
              throw error;
            }
            j.done = j.owned.size;
            emitProgress();
          } catch (e) {
            // 取消不算错误：交给下面 `if (_gpuCanceled)` 分支统一收尾
            if (lastErr || _gpuCanceled) return;
            lastErr = e;
            ctl.abort();
            return;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, Math.min(PART_CONCURRENCY, jobs.length)) }, () => worker()));
      if (lastErr) throw lastErr;
      if (_gpuCanceled) return { ok:false, canceled:true, error:'已取消下载' };
      // A private scratch directory keeps extraction isolated from earlier
      // imports. A single archive can be read in place without copying it.
      staging = fs.mkdtempSync(path.join(temp,'gpu-unpack-'));
      const paths = jobs.map(j => j.outPath);
      const zipTmp = isSplit ? path.join(staging,'package.zip') : paths[0];
      const extractDir = path.join(staging,'extract');
      if (isSplit) {
        sendStage('下载完成，正在合并分卷…');
        await combineSplitParts(paths,zipTmp);
      }
      fs.mkdirSync(extractDir);
      // 解压期间持续汇报进度。
      // 期间百分比起不来，必须靠文案让用户知道还在动。
      const zipMB = (() => { try { return (fs.statSync(zipTmp).size / 1048576).toFixed(0); } catch (e) { return ''; } })();
      sendStage('正在解压增强包' + (zipMB ? '（' + zipMB + ' MB）' : '') + '，这一步没有进度条，通常 3~8 分钟，请勿关闭应用…');
      await extractGpuZip(zipTmp, extractDir, (st) => {
        sendStage('正在解压… 已解压 ' + (st.bytes / 1048576).toFixed(0) + ' MB / ' + st.files + ' 个文件');
      }, '也可以改用下方「下载并安装 CUDA」预制包');
      const spSrc = path.join(extractDir, 'site-packages');
      if (!fs.existsSync(spSrc)) throw new Error('压缩包内缺少 site-packages 目录');
      await stopEngineWorker();
      sendStage('正在安装到运行时（处理 ' + (zipMB || '数') + ' MB 解压结果，请稍候）…');
      sendStage('正在验证增强包…');
      const result = await installGpuSite(kind, spSrc, { name: opts.name || 'fufumidi-gpu-' + kind + '.zip',
        url: opts.url, source: 'download', split: isSplit, requiresPython: requiredPython(kind) }, probeForInstall(kind), { consumeStage: true });
      if (result.ok) cleanupGpuVolumes(dlDir,jobs,FastDL);
      if (result.ok && win && !win.isDestroyed()) win.webContents.send('gpu:progress', { received: receivedAll, total: totalAll, percent: 100, done: true });
      return result;
    } catch (e) {
      if (_gpuCanceled) return { ok: false, canceled: true, error: '已取消下载' };
      return { ok: false, error: String((e && e.message) || e) };
    } finally {
      _gpuDownloadCtl = null;
      if (staging && path.dirname(staging) === temp)
        await fs.promises.rm(staging,{recursive:true,force:true,maxRetries:2}).catch(()=>{});
    }
  });

  // CUDA 增强包 pip 源回退链：国内镜像优先（阿里云 pytorch-wheels / 上海交大），官方兜底。
  // torch 需 cu128 专用 wheel（镜像 pytorch-wheels/cu128），onnxruntime-gpu 等走 PyPI 镜像。
  const CUDA_PIP_SOURCES = [
    { torch: 'https://mirrors.aliyun.com/pytorch-wheels/cu128', pypi: 'https://mirrors.aliyun.com/pypi/simple', label: '阿里云' },
    { torch: 'https://mirror.sjtu.edu.cn/pytorch-wheels/cu128', pypi: 'https://pypi.tuna.tsinghua.edu.cn/simple', label: '上海交大' },
    { torch: 'https://download.pytorch.org/whl/cu128', pypi: 'https://pypi.org/simple', label: '官方' },
  ];

  // Intel XPU 的安装后自检 —— 单独一条，因为**它没有 CUDA 那样的 sm 算力模型可比**。
  //
  // 用户要求「安装后自检必须给 XPU 走一遍算力校验」。CUDA 那边是拿
  // get_device_capability() 去比 torch.cuda.get_arch_list()（issue #20 的护栏）；
  // XPU 没有等价物，所以改用**更强**的办法：真的在设备上跑一次矩阵乘，
  // 再和 CPU 上的同一运算对拍。
  //
  // 这恰好直接命中 issue #20 那个失败模式 —— 「驱动认卡、is_available() 为真，
  // 但轮子里没有这颗卡的 kernel」：那种情况下这个 matmul 会当场抛错，
  // 于是在**安装时**就暴露，而不是等用户转录到一半才异步炸出来。
  async function verifyXpuBackend() {
    const code = [
      "import json",
      "try:",
      "    import torch",
      "    ok = bool(hasattr(torch, 'xpu') and torch.xpu.is_available())",
      "    if not ok:",
      "        print('###BACKEND ' + json.dumps({'ok': False, 'error': 'backend unavailable'})); raise SystemExit",
      "    info = {'ok': True, 'torch': torch.__version__, 'xpu': getattr(torch.version, 'xpu', None)}",
      "    try: info['name'] = torch.xpu.get_device_name(0)",
      "    except Exception: info['name'] = 'Intel XPU'",
      "    try: info['device_count'] = torch.xpu.device_count()",
      "    except Exception: info['device_count'] = None",
      "    # ★ 算力校验：真跑一次，再和 CPU 对拍",
      "    try:",
      "        torch.manual_seed(0)",
      "        a = torch.randn(256, 256)",
      "        b = torch.randn(256, 256)",
      "        ref = a @ b",
      "        got = (a.to('xpu') @ b.to('xpu')).to('cpu')",
      "        torch.xpu.synchronize()",
      "        diff = float((got - ref).abs().max())",
      "        info['compute_max_diff'] = diff",
      "        info['compute_ok'] = bool(diff < 1e-2)",
      "        if not info['compute_ok']:",
      "            info['ok'] = False",
      "            info['arch_unsupported'] = True",
      "            info['error'] = 'XPU 能跑但结果与 CPU 不一致，这颗卡的 kernel 可能不匹配'",
      "    except Exception as e:",
      "        info['ok'] = False",
      "        info['compute_ok'] = False",
      "        info['arch_unsupported'] = True",
      "        info['error'] = 'XPU 上跑不动矩阵乘（这颗卡的 kernel 多半不在当前 XPU 包里）：' + str(e)[:200]",
      "    print('###BACKEND ' + json.dumps(info))",
      "except Exception as e:",
      "    print('###BACKEND ' + json.dumps({'ok': False, 'error': str(e)}))",
    ].join(String.fromCharCode(10));
    const r = await runEngineInline(code, 'xpu');
    const m = (r.out || '').match(/###BACKEND\s+(\{.*\})/);
    if (m) { try { return JSON.parse(m[1]); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } } }
    return { ok: false, error: String((r.out || r.error || '验证输出解析失败')).slice(-300) };
  }

  /** ROCm 安装后自检：取真实设备名 / gfx / arch_list，再真跑一次 matmul 对拍。
   *
   *  为什么不能只看 `torch.version.hip`：那只证明「装的是 ROCm 版 torch」，
   *  不证明「这颗卡的 kernel 在该包里」。ROCm on Windows 的 SDK 轮子**按架构发**，
   *  当前 7.2 包只含 7 个 gfx（见 main/gpu-arch.js）；RX 6000/5000 与老核显不在其中，
   *  这种机器上 is_available() 一样为真，但一跑就报 "no kernel image"。
   *
   *  做法与 XPU 一致：真算一遍 256×256 矩阵乘并与 CPU 对拍 —— 安装时就暴露，
   *  而不是等用户转录到一半才异步炸。架构表只用于失败时解释原因（算子才是事实）。
   */
  async function verifyRocmBackend() {
    const code = [
      "import json",
      "try:",
      "    import torch",
      "    ok = bool(getattr(torch.version, 'hip', None) and torch.cuda.is_available())",
      "    if not ok:",
      "        print('###BACKEND ' + json.dumps({'ok': False, 'error': 'backend unavailable'})); raise SystemExit",
      "    info = {'ok': True, 'torch': torch.__version__, 'hip': str(getattr(torch.version, 'hip', '') or '')}",
      "    try: info['name'] = torch.cuda.get_device_name(0)",
      "    except Exception: info['name'] = 'AMD ROCm GPU'",
      "    try:",
      "        _p = torch.cuda.get_device_properties(0)",
      "        info['gfx'] = str(getattr(_p, 'gcnArchName', '') or '')",
      "        _mem = getattr(_p, 'total_memory', None)",
      "        info['total_memory_mb'] = int(_mem / (1024 * 1024)) if _mem else None",
      "    except Exception as e:",
      "        info['gfx'] = ''",
      "        info['gfx_error'] = str(e)[:120]",
      "    try: info['arch_list'] = [str(x) for x in torch.cuda.get_arch_list()]",
      "    except Exception: info['arch_list'] = []",
      "    try:",
      "        torch.manual_seed(0)",
      "        a = torch.randn(256, 256)",
      "        b = torch.randn(256, 256)",
      "        ref = a @ b",
      "        got = (a.to('cuda') @ b.to('cuda')).to('cpu')",
      "        torch.cuda.synchronize()",
      "        diff = float((got - ref).abs().max())",
      "        info['compute_max_diff'] = diff",
      "        info['compute_ok'] = bool(diff < 1e-2)",
      "        if not info['compute_ok']:",
      "            info['ok'] = False",
      "            info['arch_unsupported'] = True",
      "            info['error'] = 'ROCm 能跑但结果与 CPU 不一致，这颗卡的 kernel 可能不匹配'",
      "    except Exception as e:",
      "        info['ok'] = False",
      "        info['compute_ok'] = False",
      "        info['arch_unsupported'] = True",
      "        info['error'] = 'ROCm 上跑不动矩阵乘（这颗卡的 kernel 多半不在当前 ROCm 包里）：' + str(e)[:200]",
      "    print('###BACKEND ' + json.dumps(info))",
      "except Exception as e:",
      "    print('###BACKEND ' + json.dumps({'ok': False, 'error': str(e)}))",
    ].join(String.fromCharCode(10));
    const r = await runEngineInline(code, 'rocm');
    const m = (r.out || '').match(/###BACKEND\s+(\{.*\})/);
    let d = null;
    if (m) { try { d = JSON.parse(m[1]); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } } }
    if (!d) return { ok: false, error: String((r.out || r.error || '验证输出解析失败')).slice(-300) };
    const g = rocmArch.normalizeGfx(d.gfx);
    if (g) d.gfx = g;
    const sup = rocmArch.rocmGfxSupported(g);
    if (sup !== null) d.gfx_supported = sup;
    if (d.ok === false && d.arch_unsupported) {
      // 失败时把「架构在不在包里」拼到错误前面，用户才知道该换卡还是换包
      d.error = rocmArch.rocmGfxHint(g) + '｜' + (d.error || '');
    } else if (sup === false) {
      // 算子居然过了 → kernel 其实在，架构表可能滞后；放行但留痕，提醒更新表
      try { require('./log').write('WARN', 'gpu', 'ROCm 架构不在覆盖表但算子通过：' + g + '（表可能滞后，更新 main/gpu-arch.js）'); } catch (_) { /* log failure ignored */ }
    }
    return d;
  }

  // 增强包安装后的可用性自检：确保 torch 真的认到对应后端
  //   cuda → torch.cuda.is_available()（Blackwell 需 cu128）
  //   rocm → verifyRocmBackend（hip 非空 + 真实 matmul 对拍 + gfx 覆盖提示）
  //   xpu  → verifyXpuBackend（XPU 没有 sm 算力模型，同样按真算对拍）
  async function verifyTorchBackend(kind, adapter) {
    if (kind === 'dml') {
      const r = await runEngineInline([
        'import json, os, onnxruntime as ort',
        'from engine_gpu import _verify_onnx_provider, dml_adapters',
        'adapters = dml_adapters(ort)',
        'idx = ' + (adapter == null ? 'int(os.getenv("FUFUMIDI_DML_DEVICE", "0"))' : String(adapter)),
        'os.environ["FUFUMIDI_DML_DEVICE"] = str(idx)',
        'device = next((a for a in adapters if a["id"] == idx), None)',
        'ok, detail = _verify_onnx_provider("DmlExecutionProvider") if device or not adapters else (False, "DXGI device unavailable")',
        'print("###BACKEND " + json.dumps(dict(ok=ok, adapter=idx, adapters=adapters, name=device["name"] if device else "ONNX DirectML", error="" if ok else detail)))',
      ].join('\n'), kind);
      const m = (r.out || '').match(/###BACKEND\s+(\{.*\})/);
      return m ? JSON.parse(m[1]) : { ok: false, error: String(r.error || r.out || 'DirectML 自检失败').slice(-300) };
    }
    const isCuda = kind === 'cuda';
    if (kind === 'xpu') return verifyXpuBackend();
    if (kind === 'rocm') return verifyRocmBackend();
    const code = [
      "import json",
      "try:",
      "    import torch",
      isCuda
        ? "    ok = bool(torch.cuda.is_available() and getattr(torch.version, 'cuda', None) and not getattr(torch.version, 'hip', None))"
        : "    ok = bool(getattr(torch.version, 'hip', None))",
      "    if not ok:",
      "        print('###BACKEND ' + json.dumps({'ok': False, 'error': 'backend unavailable'})); raise SystemExit",
      "    info = {'ok': True, 'torch': torch.__version__, 'hip': getattr(torch.version, 'hip', None), 'cuda_version': getattr(torch.version, 'cuda', None)}",
      isCuda ? "    cap = tuple(torch.cuda.get_device_capability(0))" : "    cap = None",
      isCuda ? "    info['name'] = torch.cuda.get_device_name(0)" : "    info['name'] = 'ROCm GPU'",
      isCuda ? "    info['capability'] = '%d.%d' % cap" : "    info['capability'] = None",
      isCuda ? "    info['blackwell'] = cap[0] >= 10" : "    info['blackwell'] = False",
      isCuda ? "    try: info['need_cu128'] = bool(info['blackwell'] and (not info['cuda_version'] or float(info['cuda_version']) < 12.8))" : "    info['need_cu128'] = False",
      isCuda ? "    except Exception: info['need_cu128'] = True" : "",
      // ★ issue #20：`is_available()` 只证明「驱动认卡」，不证明「轮子里有这颗卡的 kernel」。
      //   GTX 10 系及更早（算力 < 轮子编译时列出的最低 sm）会出现：自检通过 → 一跑就
      //   `CUDA error: no kernel image is available for execution on the device`。
      //   所以这里把算力与 torch.cuda.get_arch_list() 比一遍，不匹配就直接判不可用。
      isCuda ? "    try:" : "",
      isCuda ? "        from engine_gpu import detect as _gpu_detect" : "",
      isCuda ? "        _g = _gpu_detect() or {}" : "",
      isCuda ? "        info['arch_list'] = _g.get('torch_arch_list')" : "",
      isCuda ? "        info['arch_supported'] = _g.get('arch_supported')" : "",
      isCuda ? "        if _g.get('arch_supported') is False:" : "",
      isCuda ? "            info['ok'] = False" : "",
      isCuda ? "            info['arch_unsupported'] = True" : "",
      isCuda ? "            info['error'] = _g.get('arch_reason') or '显卡算力不在当前 CUDA 推理包支持范围内'" : "",
      isCuda ? "            print('###BACKEND ' + json.dumps(info)); raise SystemExit" : "",
      isCuda ? "    except SystemExit: raise" : "",
      isCuda ? "    except Exception: pass" : "",
      "    a = torch.ones(64, 64, device='cuda')",
      "    info['compute_ok'] = bool(((a @ a).cpu() == 64).all().item())",
      "    if not info['compute_ok']: info.update(ok=False, error='CUDA 计算结果异常')",
      "    print('###BACKEND ' + json.dumps(info))",
      "except Exception as e:",
      "    print('###BACKEND ' + json.dumps({'ok': False, 'error': str(e)}))",
    ].filter(Boolean).join('\n');
    const r = await runEngineInline(code, kind);
    const m = (r.out || '').match(/###BACKEND\s+(\{.*\})/);
    if (m) { try { return JSON.parse(m[1]); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } } }
    return { ok: false, error: String((r.out || r.error || '验证输出解析失败')).slice(-300) };
  }

  handleChange('gpu:installAuto', async (evt, requested) => {
    if (requested !== 'rvc') return DownloadRegistry.run({ domain:'runtime', key:'gpu',
      title:'GPU 增强包', onCancel:cancelInstall }, task => installAuto(evt, requested, task));
    return DownloadRegistry.run({ domain: 'runtime', key: 'rvc', title: 'RVC 推理包',
      onCancel: cancelInstall }, task => installAuto(evt, requested, task));
  });

  async function installAuto(evt, requested, task) {
    let stage;
    const win = BrowserWindow.fromWebContents(evt.sender);
    const rvc = requested === 'rvc';
    const send = p => {
      task?.progress(p);
      if (win && !win.isDestroyed()) win.webContents.send('gpu:progress',
        rvc ? { ...p, kind: 'rvc' } : p);
    };
    _gpuCanceled = false;   // 新一轮安装：清除上次的取消标记
    try {
      if (rvc && !rvcSupported(currentPythonMinor())) {
        return { ok: false, kind: 'rvc', error: 'RVC 推理包需要 Windows x64 和 Python 3.12。' };
      }
      const py = resolvePython(rvc ? 'engine_rvc.py' : 'music2midi.py');
      const code = 'from engine_gpu import detect; import json; print(\'###RESULT \' + json.dumps(detect()))';
      const d = rvc ? {} : parsePyJson((await runEngineInline(code, null)).out) || {};
      const gpuDetect = {
        vendor: d.vendor || null,
        name: d.name || '',
        blackwell: !!(d.blackwell),
        needCu128: !!(d.need_cu128),
        available: !!d.available,
        backend: d.backend || '',
      };
      const selection = chooseGpuInstall(requested, d);
      if (selection.error) return { ok: false, error: selection.error, gpu: gpuDetect };
      const { kind, track } = selection;
      gpuDetect.track = track;
      let reqPath;
      let pins=[];
      if (!rvc) {
        reqPath = path.join(engineDir(), 'requirements-gpu-' + selection.requirements + '.txt');
        if (kind !== 'dml' && !fs.existsSync(reqPath)) return { ok:false, error:'缺少增强包版本清单',kind,gpu:gpuDetect };
        pins = kind === 'dml' ? ['onnxruntime-directml==1.24.4'] : requirements(fs.readFileSync(reqPath,'utf8')).pins;
      }
      const installed = !rvc && installedGpuKinds().includes(kind) && fitsPython(kind,currentPythonMinor());
      if (installed && reusable(selection,readGpuManifest(kind))) {
        const files = await fs.promises.readdir(gpuEnhanceSite(kind)).catch(()=>[]);
        if (!missingPins(files,pins).length) {
          const result = await validatePack(kind);
          if (_gpuCanceled) return {ok:false,canceled:true,kind};
          if (result.ok && (kind !== 'cuda' || cudaReady(result.verified.acceleration,pins))) {
            return {...result,already:true};
          }
        }
        send({phase:'verify',percent:0,text:'增强包需要修复，将保留旧包直到验证通过',installing:true});
      }
      if (_gpuCanceled) return {ok:false,canceled:true,kind};
      stage = fs.mkdtempSync(path.join(Paths.tempDir(), 'gpu-'));
      if (rvc) {
        _gpuDownloadCtl = task.ctrl;
        reqPath = await prepareRvcWheels({ stage, cache: Paths.pipCacheDir(), ctrl: task.ctrl, send,
          preference: DS.currentSource(), downloader: createFastDownload({ net, fs, path }) });
      }
      if (kind === 'cuda' || kind === 'dml') {
        if (currentPythonMinor() !== '3.12' || process.platform !== 'win32' || process.arch !== 'x64') {
          return {ok:false,kind,error:'增强包需要 Windows x64 和 Python 3.12。'};
        }
        _gpuDownloadCtl = task.ctrl;
        const preference = DS.currentSource();
        const prepared = await require('./cuda-wheels').prepareComponents({
          py, pins, stage, cache:Paths.pipCacheDir(), active:gpuEnhanceSite(kind),
          helper:path.join(engineDir(),'gpu_wheels.py'), env:engineEnv(undefined,null,py),
          mirrors:pipSources(CUDA_PIP_SOURCES,track,preference), preference,
          ctrl:task.ctrl, downloader:createFastDownload({net,fs,path}), send
        });
        send({phase:'verify',percent:90,text:'正在验证 ' + KIND_LABEL[kind] + '…',installing:true});
        await stopEngineWorker();
        task.ctrl.signal.throwIfAborted();
        const checked = await installGpuSite(kind,prepared.site,
          {source:'auto',track,requiresPython:requiredPython(kind),components:pins},
          probeForInstall(kind,kind === 'cuda' ? pins : undefined),
          {consumeStage:true,signal:task.ctrl.signal});
        if (checked.ok) {
          await prepared.release();
          send({percent:100,done:true});
        }
        return {...checked,reused:prepared.reused,updated:prepared.required.length};
      }
      let targetSite;
      const sourceSets = [{
        torch: kind === 'xpu' ? 'https://download.pytorch.org/whl/xpu' : '',
        pypi: 'https://pypi.org/simple', label: '官方',
      }];
      // 逐个源尝试：国内镜像优先，全部失败则报最后一源的错误
      let result = null;
      for (const [i, src] of sourceSets.entries()) {
        if (_gpuCanceled) break;
        // Never combine partial wheels left by different mirrors.
        targetSite = path.join(stage, String(i), 'site-packages');
        if (rvc) send({ phase: 'unpack', percent: 82, text: '正在解压 RVC 依赖', installing: true });
        else send({ percent: 1, text: '正在安装 ' + KIND_LABEL[kind] + '（' + (track ? track + ' · ' : '') + src.label + '）…', installing: true });
        // Mirror retries share a private cache for this install. Its finally
        // block discards only our own scratch data, never the user's pip cache.
        const pipCache = path.join(stage, 'pip-cache');
        // Keep the RVC hash-locked requirements intact. Other packs use
        // direct version pins and a backend-specific index.
        const args = rvc ? ['-I', '-B', ...pipCommand(py), ...rvcPipArgs(reqPath, targetSite)]
          : [...pipCommand(py), 'install', '--target', targetSite,
                      '--no-deps', '--no-compile', '--only-binary=:all:', ...pins,
                      '--no-input', '--disable-pip-version-check',
                      '--retries', '5', '--timeout', '60', '--cache-dir', pipCache];
        if (src.torch) { args.push('-i', src.torch, '--extra-index-url', src.pypi); }
        else if (src.pypi && !rvc) { args.push('-i', src.pypi); }
        result = await new Promise((res) => {
          const c = spawn(py, args, { env: engineEnv(undefined, null, py), windowsHide: true });
          _gpuInstallProc = c;   // 供 gpu:cancelInstall 杀掉进程树
          let out = '', err = '';
          const outDec = new StringDecoder('utf8');
          const errDec = new StringDecoder('utf8');
          let lastLine = '', lastTick = 0, warnedForeign = false;
          const push = (s) => {
            out += s;
            if (rvc) return; // Local pip lines include the full staging path.
            // pip 的下载进度是同一行用 \r 反复刷新：\r 和 \n 都要当分隔符，
            // 否则进度行永远被后一条覆盖，日志面板只剩开头那句 "Downloading ... (2862.6 MB)"，
            // 用户看到的就是「日志没有内容、进度不动」（2026-11-29 的反馈截图正是如此）。
            for (const raw of s.split(/[\r\n]+/)) {
              const t = raw.trim();
              if (!t || t === lastLine) continue;
              const isStep = /^(Collecting|Downloading|Installing|Successfully|Requirement already|Using cached|Looking in)/.test(t);
              const isPct = /^\d{1,3}%[\s|]/.test(t) || /^\|\s*\d{1,3}%/.test(t);
              if (!isStep && !isPct) continue;
              const now = Date.now();
              if (isPct && now - lastTick < 400) continue;   // 进度行节流，别把 IPC 刷爆
              lastTick = now;
              lastLine = t;
              send({ percent: -1, text: t.slice(0, 110), installing: true });
              // 从 pytorch 官方源 / 国外 PyPI 拉几百 MB 的轮子：国内基本几十 KB/s，等于几小时。
              // 静默回退到这里是这次反馈的根因之一 —— 必须立刻说清并给出替代路径。
              if (kind === 'cuda' && track === 'cu128' && !warnedForeign && /Downloading https?:\/\/(download-r2\.pytorch\.org|download\.pytorch\.org|pypi\.org|files\.pythonhosted\.org)/i.test(t)) {
                warnedForeign = true;
                send({
                  percent: -1, installing: true,
                  text: '注意：正在从国外源下载大文件，国内通常只有几十 KB/s。可以点「取消安装」，改用下方「下载并安装 CUDA」预制包（国内镜像，快得多）',
                });
              }
            }
          };
          c.stdout.on('data', (x) => push(outDec.write(x)));
          c.stderr.on('data', (x) => { const s = errDec.write(x); err += s; push(s); });
          c.on('close', (code) => {
            const rest = outDec.end(); if (rest) push(rest);
            const restErr = errDec.end(); if (restErr) { err += restErr; push(restErr); }
            if (_gpuInstallProc === c) _gpuInstallProc = null;
            res({ code, out: out.slice(-800), err: err.slice(-800) });
          });
          c.on('error', (e) => { if (_gpuInstallProc === c) _gpuInstallProc = null; res({ code: -1, err: String(e) }); });
        });
        if (_gpuCanceled) break;
        if (result.code === 0) break;
        if (i + 1 < sourceSets.length) send({ percent: -1, text: '源「' + src.label + '」安装失败，切换下一镜像…', installing: true });
      }
      // 用户取消：清理半装的 targetSite，避免残留损坏的 site-packages 被 PYTHONPATH 加载
      if (_gpuCanceled) {
        if (!rvc) send({ percent: 0, text: '已取消安装', done: true });
        return { ok: false, canceled: true, kind, error: '已取消安装' };
      }
      if (result.code === 0) {
        send({ phase: 'verify', percent: 90, text: '正在验证 ' + KIND_LABEL[kind] + '…', installing: true });
        if (rvc) {
          if (!hasRvcEncoder(targetSite)) throw new Error('RVC 推理包缺少编码器依赖，请重新安装。');
          const probe = await runEngineInline(rvcImportProbe, null, targetSite, task.ctrl.signal);
          if (_gpuCanceled) return { ok: false, canceled: true, kind, error: '已取消安装' };
          if (!probe.ok || !probe.out?.includes('RVC_IMPORT_OK')) {
            require('./log').write('WARN', 'RVC import', String(probe.error || probe.out || '').slice(-500));
            return { ok: false, kind, error: 'RVC 推理包验证失败，请检查运行时或导入完整的离线包。' };
          }
        }
        if (!rvc) await stopEngineWorker();
        const checked = await installGpuSite(kind, targetSite, { source: 'auto', track, requiresPython: requiredPython(kind) },
          probeForInstall(kind, kind === 'cuda' ? pins : undefined), { consumeStage: true, signal: task?.ctrl.signal });
        if (checked.ok && !rvc) send({ percent: 100, done: true });
        return checked;
      }
      if (rvc) {
        require('./log').write('WARN', 'RVC pip', String(result.err || result.out || '').slice(-500));
        return { ok: false, kind, error: 'RVC 依赖安装失败，请检查磁盘空间和 Python 运行环境。' };
      }
      return { ok: false, kind, error: KIND_LABEL[kind] + ' ' + (result.err || result.out || '安装失败').slice(-300), gpu: gpuDetect };
    } catch (e) {
      if (_gpuCanceled) return { ok: false, canceled: true, error: '已取消安装' };
      return { ok: false, error: String((e && e.message) || e) };
    }
    finally {
      _gpuDownloadCtl = null;
      if (stage) await fs.promises.rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  }
}

module.exports = { registerGpuIpc, gpuAssetsFor, verifyDownloaded, cleanupGpuVolumes };
