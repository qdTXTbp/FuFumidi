#!/usr/bin/env node
// ============================================================
// Stage a clean Windows CPU runtime in resources/python312. The release
// packager only reads resources/python. Keep the previous folder until the
// offline probe on the replacement succeeds. --check inspects the release
// directory when a staging interpreter does not exist.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const staging = path.join(root, 'resources', 'python312');
const pythonDir = process.argv.includes('--check') && !fs.existsSync(path.join(staging, 'python.exe'))
  ? path.join(root, 'resources', 'python') : staging;
const cpuWheels = ['torch==2.11.0+cpu', 'torchvision==0.26.0+cpu', 'torchaudio==2.11.0+cpu'];
const python = path.join(pythonDir, process.platform === 'win32' ? 'python.exe' : 'bin/python3');
const reqFile = path.join(root, 'engine', 'requirements-bundle.txt');
const depsPy = path.join(root, 'engine', 'deps.py');
const readyMark = path.join(pythonDir, '.fufumidi-engine-ready');

// 完整版布局（含 Lib/Scripts/ensurepip），与 resources/python 的 3.11 一致；
// embeddable 版带 ._pth 会屏蔽 PYTHONPATH，不能用于本用途。
const PY312_VERSION = '3.12.10';
const NUPKG_URLS = [
  'https://globalcdn.nuget.org/packages/python.' + PY312_VERSION + '.nupkg',
  'https://www.nuget.org/api/v2/package/python/' + PY312_VERSION,
];

const PIP_MIRRORS = [
  'https://pypi.tuna.tsinghua.edu.cn/simple',
  'https://mirrors.aliyun.com/pypi/simple',
  'https://pypi.org/simple',
];
const VCRUNTIME = [
  'vcruntime140.dll', 'vcruntime140_1.dll', 'vcruntime140_threads.dll',
  'msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_2.dll',
  'msvcp140_atomic_wait.dll', 'msvcp140_codecvt_ids.dll',
  'concrt140.dll', 'vcomp140.dll', 'vccorlib140.dll',
];
const VCRUNTIME_SRC = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const TF_STACK = ['tensorflow', 'tensorflow-intel', 'tensorflow-estimator', 'tensorflow-io-gcs-filesystem', 'keras'];
// Lock archive content as well as revisions. Never execute an unverified mirror's default branch.
const GIT_MIRRORS = [
  'https://github.com/',
  'https://gh.jasonzeng.dev/https://github.com/',
  'https://ghfast.top/https://github.com/',
  'https://gh-proxy.com/https://github.com/',
];
const GIT_PKGS = [
  { name: 'ariautils', repo: 'EleutherAI/aria-utils', rev: '7c815755c6889a784b6a1b3343e9e8daa3e7d128',
    sha256: '172d7ffee4d8f75c9a331b25d09fe4d10f783a1100788a8072607c1d22a7dde3' },
  { name: 'amt', repo: 'EleutherAI/aria-amt', rev: 'a1ab73fc901d1759ec3bc173c146b3c6a3040261',
    sha256: 'e5b3aacf4c4d13e7a855b597340fccf29d37905fe2bcabb51918110db9dc713b' },
];

const checkOnly = process.argv.includes('--check');

function tryRun(cmd) {
  const r = spawnSync(cmd, { shell: true, stdio: 'pipe', encoding: 'utf8' });
  return r.status === 0;
}
// ★ 必须传 argv 数组、shell:false（2026-10-13 修）：
//   原来拼字符串走 `shell: true`，而 cmd.exe 里 `>` 是重定向符 ——
//   `safetensors>=0.4.0` 会被拆成「装 safetensors」+「stdout 重定向到文件 0.4.0」，
//   **版本约束静默丢失**，仓库根还会掉下 0.4 / 0.4.0 / 0.6 三个 0 字节垃圾文件。
//   不传 shell 就没有这一层解析。接受字符串（单参数）或数组（多参数）。
function pipAnywhere(args, mirrors = PIP_MIRRORS) {
  const specs = Array.isArray(args) ? args : [args];
  for (const m of mirrors) {
    const argv = ['-I', '-B', '-m', 'pip', '--isolated', 'install', '--no-compile', '--no-input', '-q', '--disable-pip-version-check'];
    if (m) argv.push('-i', m);
    argv.push.apply(argv, specs);
    if (spawnSync(python, argv, { stdio: 'pipe', encoding: 'utf8' }).status === 0) return true;
  }
  return false;
}

/* ---------------- muscriptor 上游级补丁 ---------------- */
// ★ 为什么必须在这里打（2026-10-13 实测定位）：
//   PyPI 上的 muscriptor 只有裸 0.3.0，而我们的「僵尸音符」修复是**上游级补丁**
//   （改 OpenNoteTracker：跨块 tie 段永远等不到 note-off，越滚越长）。
//   3.11 那套运行时里的 0.3.0+fufumidi.1 是**手工装的**，构建管线从不知道它的存在 ——
//   于是 3.12 装配出来是裸版，长音频缺陷静默复活，而 deps.py 自检照样报 ok
//   （它只 import，不校验身份）。现在改为：pip 装完从仓库内的补丁文件覆盖，
//   并**用哈希双向校验**；上游一变就停下来报错，不盲目覆盖。
const MUSCRIPTOR_UPSTREAM_SHA = '55f3c2239ebcfb68ab06158f46b97944501e922ddfe180073068ab3162be9171';
// ★ 2026-11-12：这个哈希按「补丁文件的 LF 归一化内容」记录。
//   原来记的是另一版补丁文件的哈希，且直接 copyFileSync 会把工作区的 CRLF 一起带进去，
//   于是「刚打完就报哈希不符」，整个 3.12 运行时白装。现在写入前统一转 LF，
//   结果与机器 core.autocrlf 无关。
const MUSCRIPTOR_PATCHED_SHA = 'f3bbbc8555f5d9e5755435f913636f73f20464dfae1079b9a282d47cf14ee09d';
const MUSCRIPTOR_PATCH_FILE = path.join(__dirname, '..', 'engine', 'patches', 'muscriptor-events-fufumidi.1.py');

function sha256(p) {
  // 统一按 LF 计算：上游 sdist/工作区文件的行尾随 core.autocrlf 变化，
  // 直接对原始字节取哈希会在不同机器上得到不同结果（实测踩到）。
  const text = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
  return require('crypto').createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

function applyMuscriptorPatch() {
  const target = path.join(pythonDir, 'Lib', 'site-packages', 'muscriptor', 'events.py');
  if (!fs.existsSync(target)) {
    console.error('[错误] 找不到 ' + target + '（muscriptor 没装上？）');
    process.exit(1);
  }
  if (!fs.existsSync(MUSCRIPTOR_PATCH_FILE)) {
    console.error('[错误] 找不到补丁文件 ' + MUSCRIPTOR_PATCH_FILE);
    process.exit(1);
  }
  const cur = sha256(target);
  if (cur === MUSCRIPTOR_PATCHED_SHA) { console.log('    已是补丁版，跳过'); return; }
  if (cur !== MUSCRIPTOR_UPSTREAM_SHA) {
    console.error('[错误] muscriptor/events.py 的哈希既不是上游基线、也不是补丁版：');
    console.error('       实际 ' + cur);
    console.error('       上游 ' + MUSCRIPTOR_UPSTREAM_SHA);
    console.error('       补丁 ' + MUSCRIPTOR_PATCHED_SHA);
    console.error('       → 上游可能已发新版。请人工确认补丁是否仍适用，不要盲目覆盖。');
    process.exit(1);
  }
  // 写入前统一成 LF：工作区受 core.autocrlf 影响是 CRLF，直接 copy 会让
  // 「刚打完就报哈希不符」，且不同机器结果不一致。
  const patchBuf = Buffer.from(fs.readFileSync(MUSCRIPTOR_PATCH_FILE, 'utf8').replace(/\r\n/g, '\n'), 'utf8');
  fs.writeFileSync(target, patchBuf);
  const after = sha256(target);
  if (after !== MUSCRIPTOR_PATCHED_SHA) {
    console.error('[错误] 打完补丁哈希不符：' + after);
    process.exit(1);
  }
  console.log('    [ok] events.py 已打补丁（' + MUSCRIPTOR_UPSTREAM_SHA.slice(0, 12) +
              ' → ' + MUSCRIPTOR_PATCHED_SHA.slice(0, 12) + '）');
}

/* ---------------- 1) 准备 3.12 运行时本体 ---------------- */
function ensureRuntime() {
  if (fs.existsSync(python)) { console.log('[1/5] 3.12 运行时已存在：' + pythonDir); return; }
  console.log('[1/5] 未找到 ' + pythonDir + '，开始下载并展开 NuGet python ' + PY312_VERSION + ' …');
  const tmp = path.join(root, '.workbuddy', 'tmp', 'py312-bootstrap');
  fs.mkdirSync(tmp, { recursive: true });
  const nupkg = path.join(tmp, 'python.' + PY312_VERSION + '.nupkg');
  if (!fs.existsSync(nupkg) || fs.statSync(nupkg).size < 1024 * 1024) {
    let ok = false;
    for (const u of NUPKG_URLS) {
      console.log('    下载 ' + u);
      if (spawnSync('curl.exe', ['-sSL', '--retry', '5', '--retry-all-errors', '--max-time', '600', '-o', nupkg, u], { stdio: 'inherit' }).status === 0
          && fs.existsSync(nupkg) && fs.statSync(nupkg).size > 1024 * 1024) { ok = true; break; }
    }
    if (!ok) { console.error('[错误] NuGet 包下载失败（3 个源都不可用）'); process.exit(1); }
  }
  // nupkg 就是 zip，tools/ 下即完整 CPython 布局（Lib / Scripts / DLLs / include / libs）
  fs.mkdirSync(tmp, { recursive: true });
  const unzipDir = path.join(tmp, 'unzip');
  fs.rmSync(unzipDir, { recursive: true, force: true });
  // ★ 解压要三条兜底。原来只试了 C:/Program Files/7-Zip/7z.exe —— 但本机 7z 是
  //   scoop 装的（在 PATH 上、不在 Program Files），于是直接掉到 PowerShell 分支；
  //   而 PS 5.1 的 Expand-Archive **只认 .zip 扩展名**，喂 .nupkg 会拒，
  //   结果报「7z 与 PowerShell 都不可用」——其实两个都在。（实测踩到。）
  const zipCopy = path.join(tmp, 'python312.zip');
  let unzipped = tryRun('"C:/Program Files/7-Zip/7z.exe" x -y -o"' + unzipDir + '" "' + nupkg + '"');
  if (!unzipped) {
    // 兜底 2：PATH 上的 7z（scoop / winget / choco 装的多半在这）
    unzipped = tryRun('7z x -y -o"' + unzipDir + '" "' + nupkg + '"');
  }
  if (!unzipped) {
    // 兜底 3：复制成 .zip 再 Expand-Archive（PS 5.1 认扩展名）
    try { fs.copyFileSync(nupkg, zipCopy); } catch (e) {}
    unzipped = tryRun('powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath \'' + zipCopy + '\' -DestinationPath \'' + unzipDir + '\' -Force"');
  }
  if (!unzipped) {
    console.error('[错误] 展开 NuGet 包失败（已试：Program Files 的 7z / PATH 上的 7z / Expand-Archive）');
    process.exit(1);
  }
  const tools = path.join(unzipDir, 'tools');
  if (!fs.existsSync(path.join(tools, 'python.exe'))) { console.error('[错误] NuGet 包里没有 tools/python.exe'); process.exit(1); }
  fs.mkdirSync(path.dirname(pythonDir), { recursive: true });
  fs.cpSync(tools, pythonDir, { recursive: true });
  // 兜底：万一上游改成带 ._pth 的布局，直接删掉它（否则 PYTHONPATH 会被忽略）
  for (const f of fs.readdirSync(pythonDir)) {
    if (/^python\d+\._pth$/i.test(f)) { fs.rmSync(path.join(pythonDir, f)); console.log('    已移除 ' + f + '（它会屏蔽 PYTHONPATH）'); }
  }
  console.log('    已展开到 ' + pythonDir);
}

if (!checkOnly) {
  ensureRuntime();
  if (!fs.existsSync(python)) { console.error('[错误] 找不到 ' + python); process.exit(1); }

  console.log('[2/5] 引导 pip（ensurepip）');
  if (!tryRun('"' + python + '" -m pip --version')) {
    if (!tryRun('"' + python + '" -m ensurepip --upgrade')) { console.error('[错误] ensurepip 失败'); process.exit(1); }
  }
  console.log('    ' + (spawnSync('"' + python + '" -m pip --version', { shell: true, encoding: 'utf8' }).stdout || '').trim());

  console.log('[3/5] 安装 engine/requirements-bundle.txt');
  const reqText = fs.readFileSync(reqFile, 'utf8');
  // ★ transkun 也要单独处理（2026-11-12）：它依赖 ncls，而 ncls 在 Windows 上
  //   **没有任何预编译轮子**，只能现编 —— 需要 MSVC Build Tools，干净构建机没有。
  //   现有 3.11 运行时里同样没有 transkun（deps.py 的 transkun 组一直是 missing），
  //   所以这里保持同一口径：主清单剔除，随后用 --no-deps 装 transkun 本体
  //   （ncls 只被它的评估脚本用到，推理入口不 import）。
  const reqFiltered = reqText.split(/\r?\n/)
    .filter(l => !/^\s*transkun\b/i.test(l))
    .join('\n');
  // A transitive dependency must never select a CUDA build or replace our
  // CPU ABI. Resolve the remaining dependencies against the pinned trio.
  if (!pipAnywhere(['--no-deps', '--only-binary=:all:', ...cpuWheels], ['https://download.pytorch.org/whl/cpu'])) {
    throw Error('Windows CPU PyTorch wheels unavailable');
  }
  const reqDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'fufumidi-req312-'));
  const reqTmp = path.join(reqDir, 'requirements.txt');
  try {
    fs.writeFileSync(reqTmp, reqFiltered, {encoding:'utf8',flag:'wx'});
    if (!pipAnywhere(['-r', reqTmp, ...cpuWheels])) throw Error('CPU requirements installation failed');
  } finally {
    fs.rmSync(reqTmp, {force:true});
    fs.rmdirSync(reqDir);
  }
  console.log('    单独安装 transkun（--no-deps，绕开只有源码包的 ncls）');
  if (!pipAnywhere(['--no-deps', 'transkun==2.0.1'])) throw Error('TransKun 2.0.1 安装失败');
  pipAnywhere(['scikit-learn>=1.0', 'typing-extensions>=4.0', 'mir-eval>=0.6', 'resampy>=0.4']);
  // Probe the CLI itself, not the nearly empty package initializer.
  if (spawnSync(python,['-I','-B','-c','import moduleconf, soxr, transkun.transcribe, safetensors.torch, pretty_midi, scipy, soundfile'], {stdio:'inherit'}).status!==0)
    throw Error('TransKun 推理入口或依赖不可用');
  for (const p of TF_STACK) tryRun('"' + python + '" -m pip uninstall -y -q ' + p);
  if (spawnSync('"' + python + '" -c "import tensorflow"', { shell: true }).status === 0) {
    console.error('[错误] TensorFlow 仍在运行时里（约 1.1GB，不应随包分发）');
    process.exit(1);
  }
  console.log('    已确认运行时不带 TensorFlow（走 ONNX 后端）');

  console.log('[3b/5] 打 muscriptor 上游补丁（僵尸音符修复）');
  applyMuscriptorPatch();

  console.log('[4/5] 部署 VC++ 2015-2022 x64 运行库');
  const lack = [];
  const redist = path.join(root, 'resources', 'vcredist');
  fs.mkdirSync(redist, {recursive:true});
  for (const dll of VCRUNTIME) {
    const src = path.join(VCRUNTIME_SRC, dll);
    if (!fs.existsSync(src)) { lack.push(dll); continue; }
    for (const dir of [pythonDir, redist]) fs.copyFileSync(src, path.join(dir, dll));
  }
  if (lack.length) {
    console.error('[错误] 宿主机缺这些运行库文件：' + lack.join(', '));
    console.error('       请先装「Microsoft Visual C++ 2015-2022 Redistributable (x64)」，再重跑本脚本。');
    process.exit(1);
  }
  console.log('    已部署 ' + VCRUNTIME.length + ' 个 DLL');

  console.log('[5/5] 安装 aria 组（不在 PyPI，走 GitHub）');
  for (const pkg of GIT_PKGS) {
    let ok = false;
    // aria-amt's setup points at unpinned ariautils and obsolete torchaudio.
    // Both are provided above. Do not let pip replace the verified CPU ABI.
    for (const origin of GIT_MIRRORS) {
      const spec = origin + pkg.repo + '/archive/' + pkg.rev + '.zip#sha256=' + pkg.sha256;
      const args = ['-m','pip','install','--no-input','--no-deps','--force-reinstall',
        '--disable-pip-version-check','-q',spec];
      if (spawnSync(python, args, {windowsHide:true,stdio:'inherit'}).status === 0) {
        console.log('    [ok] ' + pkg.name + '  <-  ' + spec); ok = true; break;
      }
    }
    if (!ok) throw Error(pkg.name + ' 固定版本下载或校验失败，已停止构建');
  }
}

/* ---------------- 自检 ---------------- */
if (!fs.existsSync(python)) {
  console.log('== 自检 ==');
  console.log('    Python 3.12 运行时尚未安装（' + pythonDir + ' 不存在）');
  console.log('    → ROCm 增强包在应用里会显示为「已安装但未启用」，其余功能不受影响。');
  console.log('    运行 `node scripts/bundle-python312.js` 即可装配。');
  process.exit(1);
}
if (spawnSync(python, ['-I', '-B', '-c',
  'import sys, torch, torchaudio, torchvision; assert sys.version_info[:2] == (3, 12) and torch.version.cuda is None; ' +
  'assert [torch.__version__, torchvision.__version__, torchaudio.__version__] == ' + JSON.stringify(cpuWheels.map(x=>x.split('==')[1]))],
  {stdio:'inherit', windowsHide:true}).status !== 0) throw Error('Unexpected Windows CPU runtime ABI');
console.log('== 自检 engine/deps.py check ==');
const r = spawnSync('"' + python + '" "' + depsPy + '" check', { shell: true, encoding: 'utf8' });
const line = (r.stdout || '').split(/\r?\n/).find((l) => l.indexOf('###RESULT') === 0);
if (!line) { console.error('[错误] deps.py 未返回结果'); console.error(r.stdout || r.stderr || ''); process.exit(1); }
const groups = JSON.parse(line.slice('###RESULT'.length)).groups;
let bad = 0;
for (const [g, v] of Object.entries(groups)) {
  const detail = (v.missing.length ? '  missing: ' + v.missing.join(', ') : '') +
                 (v.broken.length ? '  broken: ' + v.broken.join(', ') : '');
  console.log('    ' + g.padEnd(11) + (v.ok ? 'ok' : 'FAIL' + detail));
  if (!v.ok) bad++;
}
if (bad) {
  console.error('[错误] ' + bad + ' 个依赖组不完整 —— 不要写就绪标记，应用不会切到这套运行时');
  process.exit(1);
}
if (!checkOnly) {
  // 只有全部就绪才落标记：main.js 的 bundledPython312() 只认带标记的目录
  fs.writeFileSync(readyMark, new Date().toISOString());
  console.log('[完成] 3.12 引擎运行时已就绪，已写就绪标记 ' + path.basename(readyMark));
} else {
  console.log('[完成] 自检通过（--check 模式，未写标记）');
}
