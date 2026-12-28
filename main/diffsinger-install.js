'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const packs = require('./diffsinger-packages');
const { writeReceipt } = require('./diffsinger-library');
const { safeExtractFile } = require('./zip-safe');

function createInstaller({ vbRoot, dsRoot, tempDir, catalogFolders, downloadWithMirrors, detectVoicebankRoot, installVocoder, dirBytes }) {
  const jobs = new Map();
  const pendingDependencies = new Set();
  const check = job => {
    if (job.aborted || job.ctrl.signal.aborted) throw Object.assign(new Error('canceled'), { cancelled: true });
  };

  async function receive(item, kind, size, url, expected, job, progress, publish) {
    const base = path.join(tempDir(), 'diffsinger-dl');
    await fs.promises.mkdir(base, { recursive: true });
    const file = path.join(base, item.id + '-' + kind + '.zip');
    let stage;
    try {
      check(job);
      await downloadWithMirrors({ urls: [url], out: file, minSize: size, expectSize: size, sha256: expected,
        isUserAbort: job, onProgress: progress });
      check(job);
      const hash = crypto.createHash('sha256');
      for await (const block of fs.createReadStream(file)) {
        check(job);
        hash.update(block);
      }
      if (hash.digest('hex') !== expected || fs.statSync(file).size !== size) {
        throw Error('声库校验失败，请重新下载');
      }
      check(job);
      progress({ received: size, total: size, phase: 'extract' });
      check(job);
      // Stay on the destination volume for atomic publication via rename.
      const root = kind === 'bank' ? vbRoot() : dsRoot();
      await fs.promises.mkdir(root, { recursive: true });
      stage = await fs.promises.mkdtemp(path.join(root, '.install-'));
      const verified = await safeExtractFile(file, stage, { forceStream:true, overwrite:false });
      if (!verified.ok) throw Error('解压失败 · ' + verified.error);
      check(job);
      return await publish(stage);
    } finally {
      if (stage) await fs.promises.rm(stage, { recursive:true, force:true }).catch(()=>{});
      // Only the completed ZIP belongs to this job. Leave resumable partials
      // under the downloader's control, including after a canceled transfer.
      await fs.promises.unlink(file).catch(()=>{});
    }
  }

  async function download(id, send) {
    const item = packs.registry.find(p => p.id === id);
    if (!item) return { ok:false, error:'未知声库' };
    if (![item.id, item.dirName].every(s => typeof s === 'string' && s &&
      !/[\\/:]/.test(s) && !s.startsWith('.') && !/[. ]$/.test(s))) {
      return { ok:false, error:'未知声库' };
    }
    if (jobs.has(id)) return { ok:false, error:'声库下载中' };
    const job = { ctrl:new AbortController(), aborted:false, isUserAbort:false };
    jobs.set(id, job);
    let owns = '';
    try {
      const folders = await catalogFolders(vbRoot());
      check(job);
      const local = packs.status(item, folders.get(item.dirName), dsRoot());
      if (local.installed) {
        send({ id, percent:100, done:true, phase:'done' });
        return { ok:true, existed:true, name:item.name, dir:local.dir };
      }
      const dependency = packs.deps[local.dependency];
      const bytes = local.transferSize;
      const onProgress = (label, offset) => p => {
        const received = Math.min(bytes, offset + (p.received || 0));
        send({ id, percent:Math.min(98,Math.floor(received * 98 / Math.max(1,bytes))),
          received, total:bytes, phase:p.phase==='extract'?'extract':'download', done:false,
          text:label, speed:p.speed || 0, host:p.host, error:'' });
      };
      if (dependency) {
        // One singer may be canceled while another still needs the same
        // vocoder. Each request owns its own abort signal and progress.
        while (pendingDependencies.has(dependency.id)) {
          check(job);
          await new Promise(resolve=>setTimeout(resolve,180));
        }
        check(job);
        if (!packs.vocoderPath(dsRoot(),item.vocoder)) {
          owns = dependency.id;
          pendingDependencies.add(owns);
          await receive(item, 'vocoder', dependency.size, dependency.url, dependency.sha, job,
            onProgress('OpenVPI ' + dependency.id,0), stage => {
              // Check the expected resource before publishing anything to the
              // shared Dependency directory, even if the ZIP digest matched.
              const configs = fs.readdirSync(stage, { recursive:true }).filter(file => path.basename(file) === 'vocoder.yaml');
              if (configs.length !== 1 || !packs.expectedVocoder(path.dirname(path.join(stage,configs[0])), item.vocoder)) {
                throw Error('声码器校验失败');
              }
              return installVocoder(stage, dependency.id);
            });
          pendingDependencies.delete(owns);
          owns = '';
          if (!packs.vocoderPath(dsRoot(),item.vocoder)) throw Error('声码器校验失败');
        }
      }
      check(job);
      const refreshed = packs.status(item, local.dir, dsRoot());
      const dir = refreshed.installed ? local.dir : await receive(item, 'bank', item.size,
        item.ghUrl, item.sha256, job, onProgress(item.name, dependency?.size || 0), async stage => {
          const source = detectVoicebankRoot(stage)?.root;
          const state = packs.status(item,source,dsRoot());
          if (!state.installedVoice) throw Error('配置或模型权重缺失，请修复后再使用。');
          if (!state.installed) throw Error('缺少匹配的声码器');
          check(job);
          // Keep a manual import intact even if its name matches a release.
          const root = vbRoot();
          let dest = path.join(root,item.dirName);
          for (let n=2;fs.existsSync(dest);n++) dest = path.join(root,item.dirName+'_'+n);
          writeReceipt(source, 'download', item.sha256);
          await fs.promises.rename(source, dest);
          return dest;
        });
      send({ id, percent:100, received:bytes, total:bytes, done:true, phase:'done' });
      return { ok:true, dir, name:item.name, size:dirBytes(dir) };
    } catch (err) {
      const canceled = !!(err.cancelled || job.aborted);
      const error = canceled ? '' : String(err.message || err);
      send({ id, percent:0, done:true, phase:canceled?'canceled':'error', error, canceled });
      return { ok:false, error, canceled };
    } finally {
      if (owns) pendingDependencies.delete(owns);
      jobs.delete(id);
    }
  }
  function cancel(id) {
    const job = jobs.get(id);
    if (job) { job.isUserAbort = job.aborted = true; job.ctrl.abort(); }
    return { ok:true };
  }
  return { download, cancel };
}

module.exports = { createInstaller };
