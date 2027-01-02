import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const I = require('../main/ace-install.js');

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const tmpDir = (t, prefix = '.ace-install-test-') => {
  const dir = fs.mkdtempSync(path.join(process.cwd(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const fakeSha = async (file) => sha(fs.readFileSync(file));

test('平台资产映射、校验值解析与下载进度解析', () => {
  assert.deepEqual(I.cliAssetFor('win32', 'x64'), { name: 'acemusic-windows-amd64.zip', kind: 'zip', binary: 'acemusic.exe' });
  assert.equal(I.cliAssetFor('linux', 'x64').name, 'acemusic-linux-x86_64.tar.gz');
  assert.equal(I.cliAssetFor('darwin', 'arm64').name, 'acemusic-darwin-arm64.tar.gz');
  assert.equal(I.cliAssetFor('win32', 'arm64'), null);

  const hash = 'A'.repeat(64);
  assert.equal(I.parseSha256(hash + '  acemusic-windows-amd64.zip\n'), 'a'.repeat(64));
  assert.equal(I.parseSha256('not a checksum'), '');

  const line = '\x1b[K 42.5%  1.23 / 4.50 GiB  12.3 MiB/s  lm-mxfp8/model.safetensors';
  const p = I.parseDownloadProgress(line);
  assert.equal(p.percent, 42.5);
  assert.equal(p.speed, 12.3);
  assert.equal(p.text, 'lm-mxfp8/model.safetensors');
  assert.equal(I.parseDownloadProgress('Source   https://modelscope.cn'), null);
  assert.equal(I.parseDownloadProgress(''), null);

  const need = I.diskNeedFor(['cli', 'runtime', 'models']);
  assert.ok(need > 13 * 1024 ** 3, '安装空间预检应覆盖模型 + 运行时');
  assert.equal(I.diskNeedFor(['cli']), I.DISK_NEED.cli);
});

test('本机已有安装目录探测：安装根目录 / 模型目录本身 / 仅部分内容', (t) => {
  const root = tmpDir(t);
  const putModel = (base, folder, file) => {
    fs.mkdirSync(path.join(base, folder), { recursive: true });
    fs.writeFileSync(path.join(base, folder, 'config.json'), '{}');
    fs.writeFileSync(path.join(base, folder, file), Buffer.alloc(1024 * 1024 + 4, 1));
  };
  const putAll = (modelsBase) => {
    putModel(modelsBase, 'lm-mxfp8', 'model.safetensors');
    putModel(modelsBase, 'dit', 'weights.safetensors');
    putModel(modelsBase, 'decoder', 'weights.safetensors');
  };
  // 1) 安装根目录：models/ + outputs/ + bin/acemusic.exe + runtime/
  const installRoot = path.join(root, 'ACE Music v1 Flash');
  putAll(path.join(installRoot, 'models'));
  fs.mkdirSync(path.join(installRoot, 'outputs'), { recursive: true });
  fs.mkdirSync(path.join(installRoot, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(installRoot, 'bin', 'acemusic.exe'), 'bin');
  const rev = path.join(installRoot, 'runtime', 'rev-x');
  fs.mkdirSync(path.join(rev, 'venv', 'Scripts'), { recursive: true });
  fs.mkdirSync(path.join(rev, 'venv', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(rev, 'venv', 'Scripts', 'python.exe'), 'py');
  fs.writeFileSync(path.join(rev, 'venv', 'bin', 'python'), 'py');
  fs.writeFileSync(path.join(rev, 'ready'), 'rev-x');
  const found = I.inspectExistingDir(installRoot, 'win32');
  assert.equal(found.root, path.resolve(installRoot));
  assert.deepEqual(found.models, [path.join(installRoot, 'models')]);
  assert.deepEqual(found.out, [path.join(installRoot, 'outputs')]);
  assert.deepEqual(found.cli, [path.join(installRoot, 'bin', 'acemusic.exe')]);
  assert.deepEqual(found.runtime, [path.join(installRoot, 'runtime')]);

  // 2) 直接选择模型目录本身
  const asModels = I.inspectExistingDir(path.join(installRoot, 'models'), 'win32');
  assert.deepEqual(asModels.models, [path.join(installRoot, 'models')]);
  assert.deepEqual(asModels.out, [path.join(installRoot, 'outputs')]);
  assert.deepEqual(asModels.cli, []);
  assert.deepEqual(asModels.runtime, []);

  // 3) 无效/空目录
  const empty = path.join(root, 'empty');
  fs.mkdirSync(empty);
  const none = I.inspectExistingDir(empty, 'win32');
  assert.deepEqual(none.models, []);
  assert.deepEqual(none.cli, []);
  assert.equal(I.inspectExistingDir(path.join(root, 'missing')), null);
  assert.equal(I.inspectExistingDir(''), null);
});

test('运行时与环境判断：ready 标记、模型目录、ACE 自有 settings.json', (t) => {
  const root = tmpDir(t);
  const rt = path.join(root, 'runtime');
  assert.equal(I.runtimeReady(rt), '');
  const rev = path.join(rt, 'rev-1');
  fs.mkdirSync(path.join(rev, 'venv', 'Scripts'), { recursive: true });
  fs.mkdirSync(path.join(rev, 'venv', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(rev, 'venv', 'Scripts', 'python.exe'), 'py');
  fs.writeFileSync(path.join(rev, 'venv', 'bin', 'python'), 'py');
  fs.writeFileSync(path.join(rev, 'ready'), 'rev-1');
  assert.equal(I.runtimeReady(rt), rev);
  fs.writeFileSync(path.join(rev, 'ready'), 'other-revision');
  assert.equal(I.runtimeReady(rt), '', 'ready 标记与目录名不一致应视为未就绪');

  const models = path.join(root, 'models');
  assert.deepEqual(I.inspectModels(models).missing, ['lm', 'dit', 'decoder']);
  const put = (folder, name, size) => {
    fs.mkdirSync(path.join(models, folder), { recursive: true });
    fs.writeFileSync(path.join(models, folder, 'config.json'), '{}');
    fs.writeFileSync(path.join(models, folder, name), Buffer.alloc(size, 1));
  };
  put('lm-mxfp8', 'model.safetensors', 1024 * 1024 + 4);
  put('dit', 'weights.safetensors', 1024 * 1024 + 4);
  put('decoder', 'weights.safetensors', 1024 * 1024 + 4);
  const full = I.inspectModels(models);
  assert.equal(full.ready, true);
  assert.equal(full.lm, 'lm-mxfp8');
  fs.rmSync(path.join(models, 'decoder', 'weights.safetensors'));
  assert.deepEqual(I.inspectModels(models).missing, ['decoder']);

  const env = { HOME: root, XDG_CONFIG_HOME: path.join(root, 'cfg'), LOCALAPPDATA: path.join(root, 'localappdata'), USERPROFILE: root };
  const cfgDir = I.aceConfigDir(env);
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'settings.json'), JSON.stringify({ models: 'D:/ACE/models', audio: 'D:/ACE/out' }));
  const own = I.readAceSettings(env);
  assert.equal(own.models, 'D:/ACE/models');
  assert.equal(own.audio, 'D:/ACE/out');
  assert.match(I.defaultRuntimeRoot(env, 'win32'), /localappdata.*acemusic.*runtime$/);
});

function makeZip() {
  const AdmZip = require('adm-zip');
  const zip = new AdmZip();
  zip.addFile('acemusic.exe', Buffer.from('MZ fake acemusic binary'));
  return zip.toBuffer();
}

function makeHarness(t, { tamper = false, setupAware } = {}) {
  const root = tmpDir(t);
  const dataRoot = path.join(root, 'data');
  const archive = makeZip();
  const archiveSha = sha(archive);
  const calls = { fast: [], buffer: [], tool: [] };
  const FastDL = {
    checkDiskSpace(dest, need) { calls.disk = { dest, need }; return { ok: true }; },
    async downloadBuffer({ url }) { calls.buffer.push(url); return Buffer.from(archiveSha + '  acemusic-windows-amd64.zip\n'); },
    async downloadFast(req) {
      calls.fast.push(req);
      req.onProgress?.({ percent: 40 });
      fs.mkdirSync(path.dirname(req.dest), { recursive: true });
      fs.writeFileSync(req.dest, tamper ? Buffer.from('tampered archive') : archive);
      req.onProgress?.({ percent: 100 });
      return { size: archive.length, total: archive.length };
    },
  };
  const runTool = async (exe, args, opts) => {
    calls.tool.push({ exe, args });
    const runtimeRoot = opts?.env?.ACEMUSIC_RUNTIME_DIR;
    if (args[0] === '--version') return { code: 0, stdout: 'acemusic 0.4.4 (ACE Music V1 Flash)', stderr: '' };
    if (args[0] === 'setup') {
      opts?.onStderr?.('[setup] preparing python environment');
      if (setupAware) return setupAware(opts, runtimeRoot);
      const rev = path.join(runtimeRoot, 'rev-test');
      for (const sub of [['venv', 'Scripts'], ['venv', 'bin']]) fs.mkdirSync(path.join(rev, ...sub), { recursive: true });
      fs.writeFileSync(path.join(rev, 'ready'), 'rev-test');
      fs.writeFileSync(path.join(rev, 'venv', 'Scripts', 'python.exe'), 'py');
      fs.writeFileSync(path.join(rev, 'venv', 'bin', 'python'), 'py');
      return { code: 0, stdout: 'Python: test/python', stderr: '' };
    }
    if (args[0] === 'download') {
      const mdir = args[args.indexOf('--models') + 1];
      opts?.onStderr?.('Source   https://modelscope.cn');
      opts?.onStderr?.('\x1b[K 37.5%  1.50 / 4.00 GiB  22.5 MiB/s  lm-mxfp8/model.safetensors');
      const put = (folder, name) => {
        fs.mkdirSync(path.join(mdir, folder), { recursive: true });
        fs.writeFileSync(path.join(mdir, folder, 'config.json'), '{}');
        fs.writeFileSync(path.join(mdir, folder, name), Buffer.alloc(1024 * 1024 + 4, 1));
      };
      put('lm-mxfp8', 'model.safetensors');
      put('dit', 'weights.safetensors');
      put('decoder', 'weights.safetensors');
      opts?.onStderr?.('100.0%  4.00 / 4.00 GiB  25.0 MiB/s  done');
      return { code: 0, stdout: 'Models are in ' + mdir, stderr: '' };
    }
    throw new Error('unexpected tool args: ' + args.join(' '));
  };
  const installer = I.createAceInstaller({cliLock:{},
    FastDL, sha256File: fakeSha, dataRoot: () => dataRoot,
    runTool, platform: 'win32', arch: 'x64',
  });
  return { root, dataRoot, calls, installer, archiveSha };
}

test('安装编排：下载并校验 CLI，执行 setup 与模型下载，进度单调到 100%', async (t) => {
  const h = makeHarness(t);
  const runtimeRoot = path.join(h.dataRoot, 'ace-music', 'runtime');
  const modelsDir = path.join(h.root, 'models');
  const reports = [];
  const res = await h.installer.install({
    steps: ['cli', 'runtime', 'models'],
    dirs: { cli: h.installer.managedCliPath() },
    runtimeRoot, modelsDir, source: 'modelscope',
    ctrl: new AbortController(), guard: { aborted: false },
    report: (p) => reports.push(p),
  });
  assert.equal(res.ok, true);
  assert.equal(res.steps.length, 3);
  assert.ok(fs.existsSync(h.installer.managedCliPath()), 'acemusic.exe 应安装到应用数据目录');
  assert.ok(I.runtimeReady(runtimeRoot), 'runtime ready 标记应就绪');
  assert.equal(I.inspectModels(modelsDir).ready, true, '模型目录应检测为完整');
  assert.ok(res.version.includes('0.4.4'));

  const fast = h.calls.fast[0];
  assert.equal(fast.urls[0], 'https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/model-packs-v1/acemusic-0.4.4-windows-amd64.zip', '默认锁定 0.4.4 且优先 CNB 自建仓，不跟随 latest');
  assert.equal(fast.maxSize, 256 * 1024 * 1024);
  const progress = h.calls.tool.find((c) => c.args[0] === 'download');
  assert.ok(progress.args.includes('--source'));
  assert.ok(progress.args.includes('modelscope'));
  assert.equal(progress.args[progress.args.indexOf('--models') + 1], modelsDir);

  for (let i = 1; i < reports.length; i++) {
    assert.ok(reports[i].percent >= reports[i - 1].percent - 0.001, '安装进度不应回退');
  }
  assert.equal(reports[reports.length - 1].percent, 100);
  assert.equal(reports[reports.length - 1].done, true);
  assert.ok(reports.some((r) => /下载模型 37\.5%/.test(r.text)));
});

test('CLI 校验失败：丢弃被篡改的安装包并中止安装', async (t) => {
  const h = makeHarness(t, { tamper: true });
  const reports = [];
  await assert.rejects(
    () => h.installer.install({
      steps: ['cli'],
      dirs: { cli: h.installer.managedCliPath() },
      ctrl: new AbortController(), guard: { aborted: false },
      report: (p) => reports.push(p),
    }),
    /校验失败/,
  );
  assert.equal(fs.existsSync(h.installer.managedCliPath()), false, '校验失败不应留下可执行文件');
  const archive = path.join(h.dataRoot, 'ace-music', 'downloads', 'acemusic-windows-amd64.zip');
  assert.equal(fs.existsSync(archive), false, '校验失败的安装包应被删除');
});

test('运行环境准备失败与模型不完整都应报错且保留已下内容', async (t) => {
  const failRuntime = makeHarness(t, {
    setupAware: () => ({ code: 1, stdout: '', stderr: 'uv sync failed: network unreachable' }),
  });
  await assert.rejects(
    () => failRuntime.installer.install({
      steps: ['cli', 'runtime'],
      dirs: { cli: failRuntime.installer.managedCliPath() },
      runtimeRoot: path.join(failRuntime.dataRoot, 'ace-music', 'runtime'),
      ctrl: new AbortController(), guard: { aborted: false },
    }),
    /Python 运行环境准备失败.*uv sync failed/,
  );

  const shortModels = makeHarness(t, {
    setupAware: (opts, runtimeRoot) => {
      const rev = path.join(runtimeRoot, 'r');
      fs.mkdirSync(path.join(rev, 'venv', 'Scripts'), { recursive: true });
      fs.mkdirSync(path.join(rev, 'venv', 'bin'), { recursive: true });
      fs.writeFileSync(path.join(rev, 'ready'), 'r');
      fs.writeFileSync(path.join(rev, 'venv', 'Scripts', 'python.exe'), 'py');
      fs.writeFileSync(path.join(rev, 'venv', 'bin', 'python'), 'py');
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  shortModels.installer = I.createAceInstaller({cliLock:{},
    FastDL: {
      checkDiskSpace: () => ({ ok: true }),
      downloadBuffer: async () => Buffer.from(shortModels.archiveSha + '  x'),
      downloadFast: async (req) => { fs.mkdirSync(path.dirname(req.dest), { recursive: true }); fs.writeFileSync(req.dest, makeZip()); return { size: 1, total: 1 }; },
    },
    sha256File: fakeSha, dataRoot: () => shortModels.dataRoot,
    runTool: async (exe, args) => {
      if (args[0] === '--version') return { code: 0, stdout: 'acemusic 0.4.4', stderr: '' };
      if (args[0] === 'download') return { code: 0, stdout: '', stderr: '' }; // 什么都不写 → 不完整
      return { code: 0, stdout: '', stderr: '' };
    },
    platform: 'win32', arch: 'x64',
  });
  await assert.rejects(
    () => shortModels.installer.install({
      steps: ['models'],
      dirs: { cli: shortModels.installer.managedCliPath() },
      modelsDir: path.join(shortModels.root, 'short-models'),
      ctrl: new AbortController(), guard: { aborted: false },
    }),
    /模型下载不完整/,
  );
});

test('runTool 可取消：abort 会结束子进程并返回 cancelled', async () => {
  const ctrl = new AbortController();
  const started = Date.now();
  const p = I.runTool(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { ctrl, timeoutMs: 30000 });
  setTimeout(() => ctrl.abort(), 120);
  await assert.rejects(() => p, (e) => e.cancelled === true && e.code === 'ACE_CANCELLED');
  assert.ok(Date.now() - started < 8000, '取消应立即终止子进程');
});

test('parseApiDigest 从 release 资产的 digest 取 sha256', () => {
  const hash = 'b'.repeat(64);
  const body = JSON.stringify({ assets: [{ name: 'other.zip', digest: 'sha256:' + 'c'.repeat(64) }, { name: 'acemusic-windows-amd64.zip', digest: 'sha256:' + hash }] });
  assert.equal(I.parseApiDigest(body, 'acemusic-windows-amd64.zip'), hash);
  assert.equal(I.parseApiDigest(body, 'missing.zip'), '');
  assert.equal(I.parseApiDigest('not json', 'acemusic-windows-amd64.zip'), '');
});

test('校验文件并发竞速：慢源/超时源不拖慢安装，且优先用取到校验值的镜像下载', async (t) => {
  const root = tmpDir(t);
  const dataRoot = path.join(root, 'data');
  const archive = makeZip();
  const archiveSha = sha(archive);
  const FastDL = {
    checkDiskSpace: () => ({ ok: true }),
    downloadBuffer({ url }) {
      // 直连与失效镜像迟迟不返回（模拟超时），只有 gh-proxy 镜像快速返回校验值
      if (url.startsWith('https://gh-proxy.com/') && url.endsWith('.sha256')) {
        return Promise.resolve(Buffer.from(archiveSha + '  acemusic-windows-amd64.zip\n'));
      }
      return new Promise(() => {}); // 永不返回，模拟连接挂起（应被竞速取消，不阻塞安装）
    },
    async downloadFast(req) {
      this.last = req;
      fs.mkdirSync(path.dirname(req.dest), { recursive: true });
      fs.writeFileSync(req.dest, archive);
      return { size: archive.length, total: archive.length };
    },
  };
  const installer = I.createAceInstaller({cliLock:{},
    FastDL, sha256File: fakeSha, dataRoot: () => dataRoot,
    runTool: async (exe, args) => {
      if (args[0] === '--version') return { code: 0, stdout: 'acemusic 0.4.4', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    },
    platform: 'win32', arch: 'x64',
  });
  const started = Date.now();
  const res = await installer.install({
    steps: ['cli'],
    dirs: { cli: installer.managedCliPath() },
    ctrl: new AbortController(), guard: { aborted: false },
  });
  const elapsed = Date.now() - started;
  assert.equal(res.ok, true);
  assert.ok(elapsed < 3000, '不应等待慢源/超时源，实际耗时 ' + elapsed + 'ms');
  assert.equal(FastDL.last.preferredUrl, 'https://gh-proxy.com/https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/download/v0.4.4/acemusic-windows-amd64.zip',
    '应把取到校验值的镜像排为首选下载源');
});

test('校验文件全部超时时仍继续下载，用下载成功的源补取校验值后完成安装', async (t) => {
  const root = tmpDir(t);
  const dataRoot = path.join(root, 'data');
  const archive = makeZip();
  const archiveSha = sha(archive);
  let phase = 'before-download';
  const FastDL = {
    checkDiskSpace: () => ({ ok: true }),
    downloadBuffer({ url }) {
      if (url.endsWith('/latest') && phase === 'before-download') return Promise.reject(new Error('下载超时，请检查网络和代理，或更换下载源 (ETIMEDOUT)'));
      if (phase === 'after-download' && url.startsWith('https://ghproxy.net/') && url.endsWith('.sha256')) {
        return Promise.resolve(Buffer.from(archiveSha + '  acemusic-windows-amd64.zip\n'));
      }
      return Promise.reject(new Error('下载超时，请检查网络和代理，或更换下载源 (ETIMEDOUT)'));
    },
    async downloadFast(req) {
      this.last = req;
      req.onProgress?.({ host: 'ghproxy.net', percent: 50 });
      fs.mkdirSync(path.dirname(req.dest), { recursive: true });
      fs.writeFileSync(req.dest, archive);
      phase = 'after-download';
      req.onProgress?.({ percent: 100 });
      return { size: archive.length, total: archive.length };
    },
  };
  const installer = I.createAceInstaller({cliLock:{},
    FastDL, sha256File: fakeSha, dataRoot: () => dataRoot,
    runTool: async (exe, args) => {
      if (args[0] === '--version') return { code: 0, stdout: 'acemusic 0.4.4', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    },
    platform: 'win32', arch: 'x64',
  });
  const res = await installer.install({
    steps: ['cli'],
    dirs: { cli: installer.managedCliPath() },
    ctrl: new AbortController(), guard: { aborted: false },
  });
  assert.equal(res.ok, true);
  assert.ok(fs.existsSync(installer.managedCliPath()));
});

test('校验源不可用时缓存安装包，重试校验成功后才允许解压', async (t) => {
  const root = tmpDir(t);
  const dataRoot = path.join(root, 'data');
  const archive = makeZip();
  const FastDL = {
    checkDiskSpace: () => ({ ok: true }),
    downloadBuffer: async () => { throw new Error('下载超时，请检查网络和代理，或更换下载源 (ETIMEDOUT)'); },
    async downloadFast(req) {
      fs.mkdirSync(path.dirname(req.dest), { recursive: true });
      fs.writeFileSync(req.dest, archive);
      return { size: archive.length, total: archive.length };
    },
  };
  const installer = I.createAceInstaller({cliLock:{},
    FastDL, sha256File: fakeSha, dataRoot: () => dataRoot,
    runTool: async () => ({ code: 0, stdout: 'acemusic 0.4.4', stderr: '' }),
    platform: 'win32', arch: 'x64',
  });
  await assert.rejects(
    () => installer.install({
      steps: ['cli'],
      dirs: { cli: installer.managedCliPath() },
      ctrl: new AbortController(), guard: { aborted: false },
    }),
    /无法获取命令行校验文件/,
  );
  const leftover = path.join(dataRoot, 'ace-music', 'downloads', 'acemusic-windows-amd64.zip');
  assert.ok(fs.existsSync(leftover));
  assert.equal(fs.existsSync(installer.managedCliPath()),false);
  FastDL.downloadFast=()=>assert.fail('已缓存，不应重新下载');
  FastDL.downloadBuffer=async()=>({ok:true,status:206,bytes:Buffer.from(sha(archive))});
  const res=await installer.install({steps:['cli'],dirs:{cli:installer.managedCliPath()},ctrl:new AbortController(),guard:{aborted:false}});
  assert.ok(res.ok);
});

test('ACE 命令行默认固定拉取 0.4.4（可用环境变量显式覆盖）', () => {
  assert.equal(I.ACE_CLI_VERSION_PIN, '0.4.4');
  assert.equal(I.aceCliVersion({}), '0.4.4');
  assert.equal(I.aceCliVersion({ FUFUMIDI_ACE_CLI_VERSION: '0.5.1' }), '0.5.1');
  assert.equal(I.aceCliVersion({ FUFUMIDI_ACE_CLI_VERSION: 'latest' }), '0.4.4', '不接受非版本号取值');
  assert.equal(I.aceCliVersion({ FUFUMIDI_ACE_CLI_VERSION: '0.5.1;rm' }), '0.4.4');
  const urls = I.cliReleaseUrls('acemusic-windows-amd64.zip');
  assert.ok(urls[0].includes('/releases/download/v0.4.4/acemusic-windows-amd64.zip'));
  assert.ok(urls.every((u) => !u.includes('/latest/') && (u.includes('/download/v0.4.4/') || u.includes('/latest/download/v0.4.4/'))), '镜像地址也应锁定 v0.4.4');
});

test('Flash CNB uses the selected LM and a pinned manifest with upstream fallback',()=>{
  const {plan}=require('../main/ace-flash');
  for(const p of ['bf16','int8','int4','fp8','mxfp8']){
    const files=plan(p,'cnb');
    for(const key of ['LICENSE','NOTICE','LICENSE-APACHE-2.0.txt','dit/weights.safetensors','decoder/weights.safetensors',
      (p==='bf16'?'lm':'lm-'+p)+'/model.safetensors'])assert.ok(files.some(x=>x.key===key));
    assert.equal(files.filter(x=>x.key.endsWith('/model.safetensors')).length,1);
    assert.ok(files.every(x=>x.urls.length===1 && new URL(x.urls[0]).hostname==='cnb.cool' && /^[a-f0-9]{64}$/.test(x.sha256)));
  }
  assert.equal(plan('int8','auto').find(f=>f.key==='dit/config.json').urls.length,3);
  assert.throws(()=>plan('../../test','auto'));
});

test('ACE 0.4.4 命令行默认从 CNB 自建仓下载，三平台归档与上游兜底都在', async (t) => {
  const CNB = 'https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/model-packs-v1/acemusic-0.4.4-windows-amd64.zip';
  assert.equal(I.cnbCliUrl('acemusic-windows-amd64.zip'), CNB);
  assert.equal(I.cnbCliUrl('acemusic-linux-x86_64.tar.gz'), 'https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/model-packs-v1/acemusic-0.4.4-linux-x86_64.tar.gz');
  assert.equal(I.cnbCliUrl('acemusic-darwin-arm64.tar.gz'), 'https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/model-packs-v1/acemusic-0.4.4-darwin-arm64.tar.gz');
  const urls = I.cliDownloadUrls('acemusic-windows-amd64.zip');
  assert.equal(urls[0], CNB, '固定 0.4.4 默认把 CNB 自建仓排为第一候选');
  assert.ok(urls.some((u) => u.startsWith('https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/download/v0.4.4/')));
  const old = process.env.FUFUMIDI_ACE_CLI_VERSION;
  process.env.FUFUMIDI_ACE_CLI_VERSION = '0.5.1';
  try { assert.equal(I.cnbCliUrl('acemusic-windows-amd64.zip'), ''); }
  finally {
    if (old === undefined) delete process.env.FUFUMIDI_ACE_CLI_VERSION;
    else process.env.FUFUMIDI_ACE_CLI_VERSION = old;
  }

  const root = tmpDir(t);
  const dataRoot = path.join(root, 'data');
  let last = null;
  const FastDL = {
    checkDiskSpace: () => ({ ok: true }),
    downloadBuffer: async () => { throw new Error('固定版本不应联网取校验值'); },
    async downloadFast(req) {
      last = req;
      fs.mkdirSync(path.dirname(req.dest), { recursive: true });
      fs.writeFileSync(req.dest, makeZip());
      return { size: fs.statSync(req.dest).size, total: fs.statSync(req.dest).size };
    },
  };
  const installer = I.createAceInstaller({
    FastDL,
    sha256File: async () => 'fbe5b9e5c09e906ddbc8ee8b6d4da29b1766ed8e12ae1ba3868c26d37539beba',
    dataRoot: () => dataRoot,
    runTool: async (exe, args) => (args[0] === '--version'
      ? { code: 0, stdout: 'acemusic 0.4.4', stderr: '' }
      : { code: 0, stdout: '', stderr: '' }),
    platform: 'win32', arch: 'x64',
  });
  const res = await installer.install({
    steps: ['cli'],
    dirs: { cli: installer.managedCliPath() },
    ctrl: new AbortController(), guard: { aborted: false },
  });
  assert.equal(res.ok, true);
  assert.ok(last, '应调用 downloadFast');
  assert.equal(last.preferredUrl, CNB, 'CNB 地址应作为首选下载地址');
  assert.equal(last.urls[0], CNB);
  assert.equal(last.expectSize, 8708765);
  assert.equal(last.expectedSha256, 'fbe5b9e5c09e906ddbc8ee8b6d4da29b1766ed8e12ae1ba3868c26d37539beba');
  assert.ok(I.cliDownloadUrls('acemusic-linux-x86_64.tar.gz')[0].endsWith('/acemusic-0.4.4-linux-x86_64.tar.gz'));
  assert.ok(I.cliDownloadUrls('acemusic-darwin-arm64.tar.gz')[0].endsWith('/acemusic-0.4.4-darwin-arm64.tar.gz'));
});

test('ACE setup honors mirror selection and reports only real stage completion', async () => {
  const cases = [
    ['cnb', 'official', 'mirror'],
    ['modelscope', 'official', 'mirror'],
    ['huggingface', 'mirror', 'official'],
    ['auto', 'mirror', 'mirror'],
    ['auto', '', 'auto'],
  ];
  for (const [source, configured, expected] of cases) {
    const reports = [];
    let setupCalls = 0;
    const installer = I.createAceInstaller({
      FastDL: {}, sha256File: fakeSha, dataRoot: () => '.',
      runTool: async (exe, args, opts) => {
        setupCalls++;
        assert.deepEqual(args, ['setup']);
        assert.equal(opts.env.ACEMUSIC_DOWNLOAD_SOURCE, expected);
        assert.equal(opts.env.UV_CACHE_DIR, 'existing-cache');
        opts.onLine('Downloaded torch');
        opts.onStderr('Downloaded scipy');
        return { code: 0, stdout: '', stderr: '' };
      },
    });
    await installer.install({
      steps: ['runtime'], dirs: { cli: 'acemusic.exe' }, source,
      env: { ACEMUSIC_DOWNLOAD_SOURCE: configured, UV_CACHE_DIR: 'existing-cache' },
      report: (r) => reports.push(r),
    });
    assert.equal(setupCalls, 1);
    assert.equal(reports.filter((r) => r.text.startsWith('Downloaded')).length, 2);
    assert.ok(reports.filter((r) => r.text.startsWith('Downloaded')).every((r) => r.percent === 0));
    assert.equal(reports.at(-1).percent, 100);
  }
});
