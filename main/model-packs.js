'use strict';

// 固定到发布者的不可变版本。来源、大小和校验只接受随应用发布的清单。
const files = require('./model-pack-files.json');
const path = require('node:path');
const { pinnedPlan } = require('./fast-download').pure;

function pack(id, kind, name, arch, use, note) {
  const components = id==='tsumugi_chords' ? require('../engine/tsumugi-assets.json') : files[id];
  const size = components.reduce((sum, f) => sum + f.size, 0);
  return { id, name, note, kind, arch, use, dest: id, minSize: size, size, type: 'pack',
    components, downloadable: true };
}

const registry = {
  ...require('./separation-packs').registry,
  ...require('./gpt-packs').registry,
  ...require('./gpt-character-packs').registry,
  tsumugi_chords: { ...pack('tsumugi_chords','transcribe','Tsumugi-Chords · SheetSage2-Refined',
    'Tsumugi-Chords', '可选原音和弦分析 · 节拍、调性及和弦 · 不改写音符',
    'anime-song · CC BY-NC 4.0 · 仅限非商业使用 · MIT 代码'),
    termsRequired:true, homepage:'https://huggingface.co/anime-song/Tsumugi-Chords' },
  dettato: { builtin: true, ...pack('dettato', 'transcribe', 'Dettato 2.0.1', 'Dettato',
    '多乐器分轨 · 鼓轨需要至少 40 kHz 原音', 'KobiMusic · Apache-2.0 · 107.61 MiB') },
  piano_onnx: pack('piano_onnx', 'transcribe', 'Piano CRNN · ONNX', 'Piano CRNN',
    '钢琴与踏板 · CPU', 'stelee · MIT · 154 MB'),
  notelia: pack('notelia', 'omr', 'Notelia · OMRNet', 'OMRNet',
    '单行五线谱 · 限非商业用途', 'HMSOFT · CC BY-NC 4.0 · 19.7 MB'),
};

function installTools({ fs, FastDL, sha256File }) {
  // model:list 在任务运行时也会调用。文件未变时复用已完成的校验。
  const verified = new Map();
  const fingerprint = (st, part) => [st.dev,st.ino,st.size,st.ctimeMs,st.mtimeMs,part.sha256].join('/');
  function verifiedState(file, part){
    const st=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!st?.isFile()||st.size!==part.size)return false;
    return verified.get(file)===fingerprint(st,part)?true:null;
  }
  async function valid(file, part) {
    let st;
    try { st = await fs.promises.lstat(file); } catch { return false; }
    if (!st.isFile() || st.size !== part.size) return false;
    const key = fingerprint(st,part);
    if (verified.get(file) === key) return true;
    try {
      if ((await sha256File(file)).toLowerCase() !== part.sha256) return false;
      if(fingerprint(await fs.promises.lstat(file),part)!==key)return false;
      verified.set(file, key);
      return true;
    } catch { return false; }
  }
  async function inspect(spec, dir, bundle) {
    const missing = [], files = [];
    let bundleBytes = 0;
    let size = 0;
    for (const part of spec.components) {
      const built = spec.builtin && bundle && path.join(bundle, part.path);
      if (built && await valid(built,part)) {
        size += part.size;
        bundleBytes += part.size;
        files.push(built);
      } else {
        const file = path.join(dir,part.path);
        if (await valid(file,part)) {
          size += part.size;
          files.push(file);
        } else missing.push(part);
      }
    }
    return { size, exists: !missing.length, missing, files, bundleBytes };
  }
  async function download(spec, dir, ctrl, guard, report, channel, bundle) {
    const tx=require('./model-install').transaction(dir,spec.components.map(p=>p.path));
    tx.checkPaths();
    tx.recover();
    report({ id: spec.id, phase: 'verify', total: spec.size, received: 0, percent: 0 });
    const { size, missing } = await inspect(spec, dir, bundle);
    const notify = (received, info) => report({ id: spec.id, total: spec.size, received,
      percent: Math.min(99, Math.floor(received * 100 / spec.size)), ...info });
    const check = () => {
      if (ctrl.signal.aborted || guard.aborted) throw Object.assign(new Error('下载已停止'), { cancelled: true });
    };
    check();
    if (missing.length) {
      fs.mkdirSync(dir, { recursive: true });
      const jobs = missing.map(f => {
        const dest = path.join(dir, f.path);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const urls = [f.url];
        // Source modules are locked to a Git commit AND a per-file digest.
        // Some networks time out on raw.githubusercontent.com while larger
        // HF assets download normally. Never send a token to the CDN.
        const match = spec.id === 'tsumugi_chords' && f.url.match(
          /^https:\/\/raw\.githubusercontent\.com\/(anime-song\/(?:Tsumugi-Chords|SheetSage2-Refined))\/([0-9a-f]{40})\/([\w./-]+)$/);
        if (match && /^[0-9a-f]{64}$/.test(f.sha256) && !match[3].split('/').includes('..')) {
          urls.unshift('https://cdn.jsdelivr.net/gh/'+match[1]+'@'+match[2]+'/'+match[3]);
        }
        if (spec.id === 'dettato' && f.url.startsWith('https://files.pythonhosted.org/packages/')) {
          urls.push(f.url.replace('https://files.pythonhosted.org/', 'https://pypi.tuna.tsinghua.edu.cn/'));
          urls.push(f.url.replace('https://files.pythonhosted.org/', 'https://mirrors.aliyun.com/pypi/'));
        }
        if ((['dettato','tsumugi_chords'].includes(spec.id) && f.url.startsWith('https://huggingface.co/')) ||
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
          if(stat && (!stat.isFile() || stat.nlink!==1))throw Error('下载断点文件冲突');
          if (stat && stat.size>=missing[i].size) {
            check();
            if (await valid(last,missing[i])) {
              // A process can exit between the last write and the rename.
              // Finish that exact payload without another HTTP or disk budget.
              const target=fs.lstatSync(jobs[i].dest,{throwIfNoEntry:false});
              if(target && (!target.isFile() || target.nlink!==1))throw Error('下载目标文件冲突');
              check();
              await fs.promises.rename(last,jobs[i].dest);
              verified.delete(last);
              ready+=missing[i].size;
              continue;
            }
            await fs.promises.unlink(last);
            verified.delete(last);
          }
          pending.push(jobs[i]);
        }
      }
      check();
      if (pending.length) {
        // Do not charge already verified payloads against free space a
        // second time. Three active workers may concurrently merge ranges.
        const missingBytes=pending.reduce((sum,j)=>sum+j.expectSize,0);
        const rangeBytes=pending.filter(j=>!j.singleStream).map(j=>j.expectSize)
          .sort((a,b)=>b-a).slice(0,3).reduce((sum,n)=>sum+n,0);
        const required=missingBytes+rangeBytes;
        FastDL.checkDiskSpace(path.join(dir,'download'),required);
        notify(ready,{phase:'download',required,missingBytes});
      }
      if (pending.length) await FastDL.downloadMany(pending, {
        ctrl, isUserAbort: guard, concurrency: 3, headers: { 'user-agent': 'FuFumidi' },
        hostRank: spec.kind === 'gpt' ? pending[0].urls.map(url => new URL(url).hostname) : undefined,
        onProgress: p => notify(ready + p.bytesDone, { speed: p.speed || 0, text: p.label }),
      });
      notify(spec.size, {phase:'verify'});
      for (let i = 0; i < jobs.length; i++) {
        check();
        const { dest } = jobs[i];
        const part = missing[i];
        if (!await valid(dest, part)) {
          await fs.promises.unlink(dest).catch(() => {});
          throw new Error('文件校验失败 · ' + part.path);
        }
        check();
      }
      notify(spec.size,{phase:'install'});
      tx.commit(missing.map(p=>p.path),check);
      for (const {dest} of jobs) {
        FastDL.cleanDownloadParts?.(dest);
        verified.delete(dest);
      }
    }
    check();
    notify(spec.size, { done: true, percent: 100 });
    return { ok: true, path: dir, size: spec.size, existed: !missing.length };
  }
  return { inspect, download, valid, verifiedState };
}

module.exports = { registry, installTools };
