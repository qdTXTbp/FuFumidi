// ============================================================
// 主进程 GPU 增强包服务
// 负责 GPU 增强目录、安装/卸载、分卷合并、类型识别、Python 版本约束
//
// 三种增强包（kind）：
//   cuda     —— NVIDIA（torch cu128 + onnxruntime-gpu）
//   ★ DirectML 增强包已下线（2026-10-19 用户决定，不再提供下载与安装）。
//   rocm     —— AMD 较新 Radeon（ROCm 7.2；**只提供 cp312 轮子，必须配 Python 3.12 运行时**）
//   xpu      —— Intel 独显 / 核显（torch+xpu，Intel oneAPI）
//               ★ 与 cuda **互斥**（xpu 版 torch 不带 CUDA，两个包不能同时挂）；
//               ★ 本仓库目前**没有 Intel 显卡实机验证过**，自检会照常比算力，
//                 但界面应标注「未经实机验证」，别让用户以为一定可用。
//
// 另有一类**不是加速、而是能力包**：
//   rvc      —— 翻唱专用的 HuBERT 编码器依赖及可选的 faiss 和 PM。
//               设置的 GPU 页按需安装，沿用主运行时的 torch。角色及公共权重可单独下载。
//
// ★ Python 版本约束：增强包是按某个 CPython 次版本编译的（site-packages 里的
//   *.pyd 带 ABI tag）。2026-11-12 起内置运行时统一为 3.12，四种增强包都按 cp312 构建；
//   旧机器上按 3.11 装的包会被 packAbi() 判为不匹配并跳过（界面提示重装）。
// ============================================================
'use strict';
const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const Paths = require('./paths');

const GPU_KINDS = ['cuda', 'rocm', 'xpu', 'dml', 'rvc'];
/** 每种增强包所要求的 CPython 次版本（决定用哪个解释器跑引擎） */
/* 目标 CPython 次版本：只在**包还没装**时用来判断"该按哪个版本构建/下载"（见 fitsPython）。
   ★ 2026-10-17：运行时升到 3.12 之后，这里曾写死 cuda: '3.11' —— 于是装好的 CUDA 包被判定
   与运行时不符、GPU 一直不生效，而界面又只说"已安装"（用户实测："工具 gpu 加速没有生效"）。
   现在**已安装的包以它自己的 ABI 为准**（packAbi 读 torch 的 _C.cp3XX 文件名），
   这里的常量只作为"未安装时的目标版本"。
   ★ rvc（RVC 翻唱推理）是**能力包**不是加速包：不切换解释器、不显示加速开关，
     目标版本跟运行时一致（3.12）。DirectML 已在 5.2.0 下线，不再登记。 */
const KIND_PY = { cuda: '3.12', rocm: '3.12', xpu: '3.12', dml: '3.12', rvc: '3.12' };
const KIND_LABEL = { cuda: 'CUDA', rocm: 'ROCm', xpu: 'Intel XPU', dml: 'ONNX DirectML', rvc: 'RVC 推理' };
/** 是否是已知的增强包类型 */
function isGpuKind(kind) {
  return GPU_KINDS.indexOf(String(kind || '').toLowerCase()) >= 0;
}

/** 该增强包要求的 Python 次版本（'3.11' / '3.12'）；未知类型返回 null */
function requiredPython(kind) {
  return KIND_PY[String(kind || '').toLowerCase()] || null;
}

/** 已安装增强包里 torch 扩展的 ABI（'3.11' / '3.12'）——文件名就是权威来源，不看清单声明 */
function packAbi(kind) {
  try {
    const t = path.join(gpuEnhanceSite(kind), 'torch');
    if (!fs.existsSync(t)) return '';
    const f = fs.readdirSync(t).find((n) => /^_C\.cp3\d+-/.test(n));
    const m = f && /cp3(\d+)/.exec(f);
    return m ? ('3.' + m[1]) : '';
  } catch (e) { return ''; }
}

/** 该增强包能否在给定的 Python 次版本下加载。
 *  ★ 已安装的包**以包自己的 ABI 为准**：清单里写的目标版本会过期（运行时升级过，包没重建），
 *    而 _C.cpXX 文件名是编译事实。只有没装包时才退回 KIND_PY 的目标版本。 */
function fitsPython(kind, minor) {
  // 先校验格式：探测失败时可能传进来 'undefined.undefined' 之类的脏值，
  // 不能让它悄悄参与比较（宁可判不匹配，也不要拿脏值去放行）。
  if (!/^\d+\.\d+$/.test(String(minor || ''))) return false;
  const abi = packAbi(kind);
  if (abi) return String(minor) === abi;
  const need = requiredPython(kind);
  if (!need) return false;
  return String(minor) === need;
}

// GPU 增强包落在数据根目录（默认在工具目录旁），与模型/缓存同处一地，不挤占 C 盘
function gpuEnhanceRoot() {
  return Paths.gpuEnhanceRoot();
}
function gpuEnhanceDir(kind) {
  return path.join(gpuEnhanceRoot(), kind || '');
}
function gpuEnhanceSite(kind) {
  return path.join(gpuEnhanceDir(kind), 'site-packages');
}

/** 只有这些包才从增强包取；其余（numpy / transformers / huggingface_hub …）一律用运行时的。
 *
 * ★ 为什么不能把整个 site-packages 塞进 PYTHONPATH（2026-11-12 实测）：
 *   增强包里除了 torch 还顺手带了 numpy 2.4.6、transformers、huggingface_hub 0.36 等，
 *   而 PYTHONPATH 的优先级高于运行时 site-packages —— 于是：
 *     · MIROS 自带的 scipy 1.14.1 要求 numpy<2.3，被 2.4.6 顶掉后直接拒跑；
 *     · muscriptor 依赖较新的 huggingface_hub，被 0.36 顶掉后行为不可预期。
 *   这些包与「用 GPU 跑 torch」毫无关系，只暴露 torch 栈即可。 */
const VIEW_PACKAGES = ['torch', 'torchaudio', 'torchvision', 'torchgen', 'functorch', 'onnxruntime'];

const RVC_VIEW_PACKAGES = [...VIEW_PACKAGES, 'faiss', 'faiss_cpu', 'parselmouth', 'praat_parselmouth',
  'transformers', 'tokenizers', 'huggingface_hub', 'safetensors', 'regex', 'einops'];

function isViewPackage(name, kind) {
  const n = String(name).toLowerCase();
  if (kind === 'rocm' && /^_?rocm_sdk(?:_(?:core|devel|libraries)(?:_[a-z0-9_]+)?)?(?:[-.][\w.+-]+\.dist-info)?$/.test(n)) return true;
  if (/^onnxruntime_(?:gpu|directml)-[\w.+-]+\.dist-info$/.test(n)) return true;
  if (kind === 'dml') return n === 'onnxruntime' || n === 'onnxruntime.libs';
  if (kind === 'rvc' && /^parselmouth(?:\.[\w-]+)*\.(?:pyd|so)$/.test(n)) return true;
  for (const p of (kind === 'rvc' ? RVC_VIEW_PACKAGES : VIEW_PACKAGES)) {
    if (n === p || n === p + '.libs') return true;
    // dist-info：torch-2.9.1.dist-info / onnxruntime-1.28.0.dist-info …
    if (n === p + '.dist-info' || n.indexOf(p + '-') === 0 && n.slice(-10) === '.dist-info') return true;
  }
  return false;
}

/** 给运行时用的「精简视图」：用目录联接（junction）只挂 torch 栈，不复制 GB 级文件。
 *  视图建在增强包自己的目录里（<kind>/engine-view），重建时机由标记文件决定。 */
function gpuEnhanceView(kind) {
  const site = gpuEnhanceSite(kind);
  if (!fs.existsSync(site)) return site;
  const view = path.join(gpuEnhanceDir(kind), 'engine-view');
  const stamp = path.join(view, '.fufumidi-view');
  const want = (kind === 'rvc' ? 'rvc-v2|' : 'gpu-v3|') + site;
  try {
    if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === want) {
      // A copied data directory can keep the stamp but lose its junctions
      // or point at a different package. Never silently import CPU modules.
      // The RVC-only pack uses the base runtime's torch, so its view can
      // be complete without a torch junction. Do not delete a live view
      // whenever the next voice is probed or a cover job starts.
      const runtime = kind === 'rvc' ? ['transformers', 'tokenizers', 'huggingface_hub']
        : kind === 'dml' ? ['onnxruntime'] : ['torch'];
      if (kind !== 'dml' && fs.existsSync(path.join(site, 'onnxruntime'))) runtime.push('onnxruntime');
      if (kind === 'rocm') {
        for (const name of fs.readdirSync(site)) {
          if (/^_?rocm_sdk/i.test(name) && !name.endsWith('.dist-info') && isViewPackage(name, kind)) runtime.push(name);
        }
      }
      if (runtime.every(name => fs.realpathSync.native(path.join(view, name)) ===
          fs.realpathSync.native(path.join(site, name)))) return view;
    }
  } catch (e) { /* 标记读不到就重建 */ }
  try {
    fs.rmSync(view, { recursive: true, force: true });
    fs.mkdirSync(view, { recursive: true });
    let linked = 0;
    for (const name of fs.readdirSync(site)) {
      if (!isViewPackage(name, kind)) continue;
      const src = path.join(site, name);
      const dst = path.join(view, name);
      let st;
      try { st = fs.statSync(src); } catch (e) { continue; }
      if (st.isDirectory()) fs.symlinkSync(src, dst, 'junction');
      else fs.copyFileSync(src, dst);
      linked++;
    }
    if (!linked) throw new Error('增强包里没有可用的 torch 栈');
    fs.writeFileSync(stamp, want, 'utf8');
    return view;
  } catch (e) {
    try { require('./log').write('WARN', 'gpu', '增强包精简视图构建失败，退回整目录（可能与运行时依赖冲突）：' + (e && e.message)); } catch (_) { /* 日志失败不影响返回 */ }
    return site;
  }
}
/** 读取增强包清单（安装时写入）。缺失或损坏返回 null。 */
function readGpuManifest(kind) {
  try {
    const p = path.join(gpuEnhanceDir(kind), 'manifest.json');
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) { return null; }
}
function installedGpuKinds() {
  return GPU_KINDS.filter(k => {
    const dir = gpuEnhanceDir(k);
    return fs.existsSync(path.join(dir, 'site-packages')) && fs.existsSync(path.join(dir, 'manifest.json'));
  });
}
function inferGpuKind(nameOrUrl) {
  const t = String(nameOrUrl || '').split(/[?#]/)[0].split(/[\\/]/).pop().toLowerCase();
  // 加速包文件名 / URL 里出现 rvc 或 svc（历史包名两种拼写都有）都认成 rvc  kind
  if (t.indexOf('rvc') >= 0 || t.indexOf('svc') >= 0) return 'rvc';
  if (t.indexOf('cuda') >= 0) return 'cuda';
  if (/^fufumidi-gpu-dml(?:[.-]|$)/.test(t)) return 'dml';
  // rocm / hip：ROCm on Windows 的 torch 里 torch.version.hip 有值、version.cuda 为空
  if (t.indexOf('rocm') >= 0 || t.indexOf('rocmsdk') >= 0 || t.indexOf('-hip') >= 0) return 'rocm';
  // Intel XPU（torch+xpu）放在最后判：文件名里可能同时出现 xpu 与 dml，
  // 但 'xpu' 是更具体的专用包，优先认它。
  if (t.indexOf('xpu') >= 0 || t.indexOf('oneapi') >= 0) return 'xpu';
  return null;
}
function writeGpuManifest(kind, meta) {
  try {
    const dir = gpuEnhanceDir(kind);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ kind, installedAt: new Date().toISOString(), ...(meta || {}) }, null, 2), 'utf8');
  } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
}
// ★ 异步：解压出来的 site-packages 是 3~5 GB、几万个文件，原来用 fs.cpSync 同步复制，
//   会把主进程整条卡住 1~3 分钟 —— 窗口白屏、进度条不动，用户只能以为死机
//   （2026-11-29 反馈「进度停住不推进」就是这个阶段）。改成 await fs.promises.cp，
//   事件循环不被占住，前端浮层的阶段文案能持续刷新。
async function installGpuSite(kind, srcSite, meta, validate, { consumeStage = false, signal } = {}) {
  if (!fs.existsSync(srcSite)) throw new Error('缺少 site-packages 目录');
  const finalDir = gpuEnhanceDir(kind);
  // ★ Windows MAX_PATH = 260：torch 包里的 include 路径本身就很深，临时目录再挂一个
  //   长名字（原来是 tmp-179595286186，多 19 个字符）就会把总长顶破。此时 fs 抛的是
  //   **EPERM 而不是「路径太长」**，极易被误判成权限或磁盘问题
  //   （2026-11-29 实测：用户 C 盘还剩 60 GB，仍报 EPERM 指向 ...\tmp-xxx\site-packages）。
  //   两个对策：临时目录后缀压到最短；所有文件操作加 \\?\ 长路径前缀。
  // Never reclaim a pre-existing directory or rollback backup on name collision.
  fs.mkdirSync(path.dirname(finalDir), { recursive:true });
  const tmpDir = fs.mkdtempSync(finalDir + '.t');
  const long = (p) => (process.platform === 'win32' ? '\\\\?\\' + path.resolve(p) : p);
  try {
    const tmpSite = path.join(tmpDir, 'site-packages');
    // App-owned extraction and pip staging folders can be promoted on the
    // same volume. Local user archives and external callers are never moved.
    let moved = false;
    if (consumeStage && path.basename(srcSite) === 'site-packages') {
      const rel = path.relative(fs.realpathSync(Paths.tempDir()), fs.realpathSync(srcSite));
      if (rel && !path.isAbsolute(rel) && !rel.startsWith('..') && !fs.lstatSync(srcSite).isSymbolicLink()) {
        try { await fs.promises.rename(long(srcSite), long(tmpSite)); moved = true; }
        catch (e) { if (!['EXDEV', 'EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e; }
      }
    }
    if (!moved) await fs.promises.cp(long(srcSite), long(tmpSite), { recursive: true, force: true });
    if (kind === 'rvc') {
      // A dependency-only repair must not remove a user's existing encoder
      // or pitch assets bundled with an earlier offline package.
      const assets = meta?.source === 'auto' ? path.join(finalDir, 'assets')
        : path.join(path.dirname(srcSite), 'assets');
      if (fs.existsSync(assets)) {
        await fs.promises.cp(long(assets), long(path.join(tmpDir, 'assets')), {
          recursive: true,
          filter(src) {
            const stat = fs.lstatSync(src);
            if (stat.isSymbolicLink()) throw new Error('RVC 资源目录不能包含链接');
            const rel = path.relative(long(assets), src).split(path.sep).join('/');
            return stat.isDirectory() ? (!rel || rel === 'hubert_base')
              : stat.isFile() && /^(?:rmvpe\.pt|hubert_base\/[^/]+\.(?:bin|json|safetensors))$/i.test(rel);
          },
        });
      }
    }
    signal?.throwIfAborted();
    fs.writeFileSync(long(path.join(tmpDir, 'manifest.json')), JSON.stringify({ kind, installedAt: new Date().toISOString(), ...(meta || {}) }, null, 2), 'utf8');
    // Keep the prior package until the candidate has passed its native probe.
    const backup = tmpDir + '.old';
    const replacing = fs.existsSync(finalDir);
    if (replacing) fs.renameSync(long(finalDir), long(backup));
    let result;
    try {
      fs.renameSync(long(tmpDir), long(finalDir));
      result = validate ? await validate() : undefined;
      if (replacing && result?.ok === false) {
        fs.renameSync(long(finalDir), long(tmpDir));
        fs.renameSync(long(backup), long(finalDir));
        await fs.promises.rm(long(tmpDir), { recursive: true, force: true });
        return { ...result, restored: true };
      }
    } catch (err) {
      if (replacing && fs.existsSync(backup)) {
        if (fs.existsSync(finalDir)) fs.renameSync(long(finalDir), long(tmpDir));
        fs.renameSync(long(backup), long(finalDir));
      }
      throw err;
    }
    if (replacing) await fs.promises.rm(long(backup), { recursive:true, force:true, maxRetries:2 }).catch(() => {});
    return result;
  } catch (e) {
    try { fs.rmSync(long(tmpDir), { recursive: true, force: true }); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
    // EPERM/EACCES 在这种「复制几 GB、几万个文件」的场景里多半不是权限：
    // 磁盘写满（Windows 有时报 EPERM）、路径超过 260 字符、或被杀软/进程占用。
    // 2026-11-29 的反馈：软件装在 D 盘、数据目录默认在 C 盘，C 盘还剩 60 GB 仍报 EPERM ——
    // 实际是路径长度。这里把三种可能一次说清。
    const msg = String((e && e.message) || e);
    if (/EPERM|EACCES|ENOSPC|EBUSY|EROFS|ENAMETOOLONG|path too long/i.test(msg)) {
      throw new Error('写入 GPU 增强包失败：' + msg.slice(0, 180) + ' —— 常见原因：数据目录所在磁盘空间不足、路径过长（Windows 260 字符限制）、被杀毒软件拦截或文件被占用。可在「设置 → 存储」把数据目录改到路径更短、空间充足的磁盘（例如 D:\\FFData）后重试。');
    }
    throw e;
  }
}
function isSplitPackagePath(p) {
  const b = path.basename(String(p || ''));
  return /\.part\d+$/i.test(b) || /\.zip\.\d{3}$/i.test(b);
}
function splitPartNumber(p) {
  const m = String(p).match(/(\d+)\s*$/);
  return m ? parseInt(m[1], 10) : 0;
}
async function combineSplitParts(parts, outZip) {
  const sorted = parts.slice().sort((a, b) => splitPartNumber(a) - splitPartNumber(b));
  return new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(outZip);
    let idx = 0, finished = false;
    function next() {
      if (finished) return;
      if (idx >= sorted.length) { finished = true; ws.end(); return; }
      const rs = fs.createReadStream(sorted[idx++]);
      rs.on('error', reject);
      rs.pipe(ws, { end: false });
      rs.on('end', next);
    }
    ws.on('finish', resolve);
    ws.on('error', reject);
    next();
  });
}


// Torch builds are mutually exclusive. A failed probe must not poison the
// next worker or hide a working installation of a different backend.
function gpuPlan(minor) {
  const packs = installedGpuKinds().filter(k => k !== 'rvc').map(kind => {
    const manifest = readGpuManifest(kind);
    const check = manifest?.compute;
    return { kind, track: require('./gpu-track').trackOf(manifest), fits: fitsPython(kind, minor), abi: packAbi(kind) || requiredPython(kind),
      checked: typeof check?.ok === 'boolean', passed: check?.ok === true,
      acceleration: check?.acceleration, adapters: check?.adapters || [], adapter: check?.adapter ?? 0,
      time: Number(check?.time) || 0, error: check?.error || '', name: check?.name || '' };
  });
  const picked = packs.filter(p => p.fits && (!p.checked || p.passed))
    .sort((a, b) => Number(b.passed) - Number(a.passed) || b.time - a.time)[0];
  return { packs, selected: picked?.kind || null, active: picked?.passed ? picked.kind : null };
}

function recordGpuCheck(kind, result) {
  const manifest = readGpuManifest(kind);
  if (!manifest || !isGpuKind(kind) || kind === 'rvc') throw new Error('增强包清单不可用');
  const target = path.join(gpuEnhanceDir(kind), 'manifest.json');
  const temp = target + '.check';
  const time = Math.max(Date.now(), ...installedGpuKinds().map(k => (Number(readGpuManifest(k)?.compute?.time) || 0) + 1));
  manifest.compute = { ok: result.ok === true, time, acceleration: result.acceleration, cudaVersion: result.cuda_version, capability: result.capability, adapter: result.adapter, adapters: result.adapters, name: String(result.name || '').slice(0, 128),
    error: String(result.error || '').slice(-350) };
  fs.writeFileSync(temp, JSON.stringify(manifest, null, 2), 'utf8');
  fs.renameSync(temp, target);
}

function applyGpuEnv(env, minor, candidate) {
  delete env.FUFUMIDI_GPU_KINDS;
  delete env.FUFUMIDI_DML_DEVICE;
  delete env.PYTHONPATH;
  env.FUFUMIDI_DISABLE_GPU = '1';
  const kind = candidate === undefined ? gpuPlan(minor).selected : candidate;
  if (!kind || kind === 'rvc' || !installedGpuKinds().includes(kind) || !fitsPython(kind, minor)) return;
  const view = gpuEnhanceView(kind);
  env.PYTHONPATH = view;
  env.FUFUMIDI_GPU_KINDS = kind;
  delete env.FUFUMIDI_DISABLE_GPU;
  const adapter = readGpuManifest(kind)?.compute?.adapter;
  if (kind === 'dml' && Number.isInteger(adapter) && adapter >= 0 && adapter < 64) {
    env.FUFUMIDI_DML_DEVICE = String(adapter);
  }
  if (kind === 'xpu' || kind === 'rocm') {
    const site = gpuEnhanceSite(kind);
    const bin = [path.join(site, 'Library', 'bin'), path.join(site, 'Library', 'lib'), path.join(site, 'bin'), path.join(site, 'torch', 'lib')];
    const key = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
    env[key] = [...bin.filter(p => fs.existsSync(p)), env[key]].filter(Boolean).join(path.delimiter);
  }
}

module.exports = {
  applyGpuEnv, gpuPlan, recordGpuCheck,
  GPU_KINDS,
  KIND_PY,
  KIND_LABEL,
  isGpuKind,
  requiredPython,
  fitsPython,
  packAbi,
  gpuEnhanceRoot,
  gpuEnhanceDir,
  gpuEnhanceSite,
  gpuEnhanceView,
  readGpuManifest,
  installedGpuKinds,
  inferGpuKind,
  writeGpuManifest,
  installGpuSite,
  isSplitPackagePath,
  splitPartNumber,
  combineSplitParts,
};
