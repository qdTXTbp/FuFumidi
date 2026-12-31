'use strict';

// 固定到发布者的不可变版本。来源、大小和校验只接受随应用发布的清单。
const files = require('./model-pack-files.json');
const path = require('node:path');
const { pinnedPlan } = require('./fast-download').pure;

function pack(id, kind, name, arch, use, note) {
  const components = files[id];
  const size = components.reduce((sum, f) => sum + f.size, 0);
  return { id, name, note, kind, arch, use, dest: id, minSize: size, size, type: 'pack',
    components, downloadable: true };
}

const registry = {
  ...require('./separation-packs').registry,
  ...require('./gpt-packs').registry,
  ...require('./gpt-character-packs').registry,
  dettato: pack('dettato', 'transcribe', 'Dettato 2.0.1', 'Dettato',
    '多乐器分轨 · 鼓轨需要至少 40 kHz 原音', 'KobiMusic · Apache-2.0 · 113 MB'),
  piano_onnx: pack('piano_onnx', 'transcribe', 'Piano CRNN · ONNX', 'Piano CRNN',
    '钢琴与踏板 · CPU', 'stelee · MIT · 154 MB'),
  notelia: pack('notelia', 'omr', 'Notelia · OMRNet', 'OMRNet',
    '单行五线谱 · 限非商业用途', 'HMSOFT · CC BY-NC 4.0 · 19.7 MB'),
};

function installTools({ fs, FastDL, sha256File }) {
  // model:list 在任务运行时也会调用。文件未变时复用已完成的校验。
  const verified = new Map();
  async function valid(file, part) {
    let st;
    try { st = await fs.promises.lstat(file); } catch { return false; }
    if (!st.isFile() || st.size !== part.size) return false;
    const key = [st.ino, st.size, st.ctimeMs, st.mtimeMs, part.sha256].join('/');
    if (verified.get(file) === key) return true;
    try {
      if ((await sha256File(file)).toLowerCase() !== part.sha256) return false;
      verified.set(file, key);
      return true;
    } catch { return false; }
  }
  async function inspect(spec, dir) {
    const missing = [];
    let size = 0;
    for (const part of spec.components) {
      if (await valid(path.join(dir, part.path), part)) size += part.size;
      else missing.push(part);
    }
    return { size, exists: !missing.length, missing };
  }
  async function download(spec, dir, ctrl, guard, report, channel) {
    const { size, missing } = await inspect(spec, dir);
    const notify = (received, info) => report({ id: spec.id, total: spec.size, received,
      percent: Math.min(99, Math.floor(received * 100 / spec.size)), ...info });
    const check = () => {
      if (ctrl.signal.aborted || guard.aborted) throw Object.assign(new Error('下载已停止'), { cancelled: true });
    };
    check();
    if (missing.length) {
      fs.mkdirSync(dir, { recursive: true });
      FastDL.checkDiskSpace(path.join(dir, 'download'), spec.size - size);
      const jobs = missing.map(f => {
        const dest = path.join(dir, f.path);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const urls = [f.url];
        if (spec.id === 'dettato' && f.url.startsWith('https://files.pythonhosted.org/packages/')) {
          urls.push(f.url.replace('https://files.pythonhosted.org/', 'https://pypi.tuna.tsinghua.edu.cn/'));
          urls.push(f.url.replace('https://files.pythonhosted.org/', 'https://mirrors.aliyun.com/pypi/'));
        }
        if ((spec.id === 'dettato' && f.url.startsWith('https://huggingface.co/')) ||
            (spec.kind === 'gpt' && f.url.startsWith('https://huggingface.co/lj1995/GPT-SoVITS/resolve/'))) {
          const mirror = f.url.replace('https://huggingface.co/', 'https://hf-mirror.com/');
          if (channel === 'huggingface') urls.push(mirror);
          else urls.unshift(mirror);
        }
        // Small configs share a host order. Probe the chosen route for
        // ranges on large weights only, with bounded per-file parallelism.
        return { urls, dest: dest + '.pending', expectSize: f.size, minSize: f.size, maxSize: f.size,
          label: f.path, noProbe: true, ...pinnedPlan(f.size, urls[0], f.sha256) };
      });
      const pending = [];
      let ready = size;
      for (let i = 0; i < jobs.length; i++) {
        if (await valid(jobs[i].dest, missing[i])) ready += missing[i].size;
        else {
          // Keep a partial response for Range retries. A complete but invalid
          // .part cannot be extended, so retry it from byte zero this time.
          const last = jobs[i].dest + '.part';
          const stat = await fs.promises.lstat(last).catch(err => {
            if (err.code !== 'ENOENT') throw err;
            return null;
          });
          if (stat && (!stat.isFile() || stat.size > missing[i].size ||
                (stat.size === missing[i].size && !await valid(last, missing[i])))) {
            check();
            await fs.promises.unlink(last);
            verified.delete(last);
          }
          pending.push(jobs[i]);
        }
      }
      check();
      if (pending.length) await FastDL.downloadMany(pending, {
        ctrl, isUserAbort: guard, concurrency: 3, headers: { 'user-agent': 'FuFumidi' },
        hostRank: spec.kind === 'gpt' ? pending[0].urls.map(url => new URL(url).hostname) : undefined,
        onProgress: p => notify(ready + p.bytesDone, { speed: p.speed || 0, text: p.label }),
      });
      for (let i = 0; i < jobs.length; i++) {
        check();
        const { dest } = jobs[i];
        const part = missing[i];
        if (!await valid(dest, part)) {
          await fs.promises.unlink(dest).catch(() => {});
          throw new Error('文件校验失败 · ' + part.path);
        }
        check();
        await fs.promises.rename(dest, path.join(dir, part.path));
        FastDL.cleanDownloadParts?.(dest);
        verified.delete(dest);
      }
    }
    check();
    notify(spec.size, { done: true, percent: 100 });
    return { ok: true, path: dir, size: spec.size, existed: !missing.length };
  }
  return { inspect, download };
}

module.exports = { registry, installTools };
