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
  const installer = I.createAceInstaller({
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
  assert.equal(fast.urls[0], 'https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/latest/download/acemusic-windows-amd64.zip');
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
  shortModels.installer = I.createAceInstaller({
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
