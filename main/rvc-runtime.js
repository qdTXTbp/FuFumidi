'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const wheels = require('./rvc-wheels.json');

// Offline imports are checked structurally. Never execute files from an
// unverified user archive during installation or when opening Settings.
const encoderFiles = [
  'transformers/__init__.py', 'transformers/models/hubert/modeling_hubert.py',
  'tokenizers/__init__.py', 'tokenizers/tokenizers.pyd',
  'huggingface_hub/__init__.py', 'regex/__init__.py', 'regex/_regex.cp312-win_amd64.pyd',
];
function hasRvcEncoder(site) {
  try {
    return encoderFiles.every(file => {
      const stat = fs.lstatSync(path.join(site, file));
      return stat.isFile() && stat.size > 0;
    });
  } catch { return false; }
}

function rvcSupported(minor, platform = process.platform, arch = process.arch) {
  return platform === 'win32' && arch === 'x64' && minor === '3.12';
}

// PyPI wheel URLs, byte lengths and hashes are taken from the six release
// file records. Every mirror must serve exactly those same bytes.
function wheelSources(url, preference) {
  const suffix = new URL(url).pathname;
  const mirrors = ['https://pypi.tuna.tsinghua.edu.cn', 'https://mirrors.aliyun.com/pypi']
    .map(origin => origin + suffix);
  return preference === 'github' ? [url, ...mirrors] : [...mirrors, url];
}

function matchesWheel(data, wheel) {
  return data.length === wheel.size &&
    crypto.createHash('sha256').update(data).digest('hex') === wheel.sha256;
}

async function prepareRvcWheels({ stage, cache, downloader, preference, ctrl, send }) {
  const total = wheels.reduce((sum, wheel) => sum + wheel.size, 0);
  const lines = [];
  let completed = 0;
  const folder = path.join(cache, 'rvc-cp312');
  await fs.promises.mkdir(folder, { recursive: true });
  // Each file is at most 14 MB. Limit memory to one file, verify before
  // staging and keep completed files across retries and canceled repairs.
  for (const [i, wheel] of wheels.entries()) {
    if (ctrl.signal.aborted) throw new Error('已取消安装');
    const name = path.basename(wheel.url);
    const cached = path.join(folder, name);
    let data;
    try {
      const stat = await fs.promises.lstat(cached);
      if (stat.isFile() && stat.size === wheel.size) {
        const bytes = await fs.promises.readFile(cached);
        if (matchesWheel(bytes, wheel)) data = bytes;
      }
    } catch { /* No usable cached wheel. */ }
    const report = (bytes, host) => {
      const received = completed + bytes;
      send({ phase: 'download', received, total, percent: Math.floor(received * 80 / total),
        host, text: (i + 1) + '/' + wheels.length + ' · ' + wheel.pkg });
    };
    if (!data) {
      for (const url of wheelSources(wheel.url, preference)) {
        if (ctrl.signal.aborted) throw new Error('已取消安装');
        const host = new URL(url).hostname;
        let last = 0;
        report(0, host);
        try {
          const result = await downloader.downloadBuffer({
            url, ctrl, maxBytes: wheel.size, connectMs: 10000, stallMs: 12000,
            onProgress: received => {
              const now = Date.now();
              if (now - last >= 150) { last = now; report(received, host); }
            },
          });
          if (!result.ok) throw new Error('HTTP ' + result.status);
          if (!matchesWheel(result.bytes, wheel)) throw new Error('SHA-256 mismatch');
          data = result.bytes;
          break;
        } catch (error) {
          if (ctrl.signal.aborted) throw error;
          require('./log').write('WARN', 'RVC download', wheel.pkg + ' · ' + host + ' · ' + String(error.message || error).slice(0, 140));
        }
      }
      if (!data) throw new Error('RVC 依赖下载或校验失败，请切换下载源重试，或导入可信的离线包。');
      // Never follow an existing cache link when repairing a damaged file.
      try {
        await fs.promises.rm(cached, { force: true });
        await fs.promises.writeFile(cached, data, { flag: 'wx' });
      } catch { /* Caching is optional. */ }
    }
    if (ctrl.signal.aborted) throw new Error('已取消安装');
    const file = path.join(stage, name);
    await fs.promises.writeFile(file, data, { flag: 'wx' });
    lines.push(pathToFileURL(file).href + ' --hash=sha256:' + wheel.sha256);
    report(wheel.size, '');
    completed += wheel.size;
  }
  const lock = path.join(stage, 'rvc-wheels.txt');
  await fs.promises.writeFile(lock, lines.join('\n') + '\n', { flag: 'wx' });
  return lock;
}

// Install exclusively from the verified local files. Have pip check each
// hash a second time before unpacking, including files reused from cache.
function rvcPipArgs(requirements, target) {
  return ['--isolated', 'install', '--target', target, '--only-binary=:all:',
    '--no-index', '--no-cache-dir', '--no-deps', '--no-compile', '--require-hashes',
    '--no-input', '--disable-pip-version-check', '-r', requirements];
}

// Only for the installer-created directory after pip verified every hash.
const rvcImportProbe = [
  'import os, sys',
  'os.environ["HF_HUB_OFFLINE"] = "1"',
  'sys.path.insert(0, sys.argv[1])',
  'import torch, soundfile, librosa, scipy, numpy, soxr, faiss, parselmouth',
  'from transformers import AutoFeatureExtractor, HubertModel',
  'print("RVC_IMPORT_OK")',
].join('\n');

module.exports = { hasRvcEncoder, rvcSupported, wheelSources, matchesWheel,
  prepareRvcWheels, rvcPipArgs, rvcImportProbe };
