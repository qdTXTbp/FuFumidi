'use strict';

const { pinnedPlan } = require('./fast-download').pure;

// Only these build-time entries may download weights. The refreshable
// ModelScope index is for browsing and can never supply a URL or digest.
const path = require('node:path');
const fs = require('node:fs');

const RELEASE = 'https://huggingface.co/';
const RVC = RELEASE + 'lj1995/VoiceConversionWebUI';
const TERMS = RVC + '/blob/main/' + encodeURIComponent('使用需遵守的协议-LICENSE.txt');
const RVC_ROOT = RVC + '/resolve/e6d0c1a17da07c33557852f9dfa2bd44cc75737d/';
const VCTK = RELEASE + 'Nekochu/RVC-VCTK_Voice-sample';
const VCTK_ROOT = VCTK + '/resolve/005c2f948ee9dafd7e3aa7f261b4c3a24beebeef/F/All_F/';
const AISO = 'https://booth.pm/ja/items/4701666';
const AISO_ROOT = RELEASE + 'wok000/vcclient_model/resolve/c46962577db8cf3fba2b3fc3526af98eb6611840/rvc_v2_chihaya_jinja/';
const COMMUNITY = 'https://www.modelscope.cn/models/aihobbyist/RVC_Model_Collection';

function resource(id, name, components) {
  return { id, name, kind: 'asset', credit: 'lj1995 · RVC-Project', source: RVC,
    license: 'MIT', terms: TERMS, researchOnly: true,
    components: components.map(([file, size, sha256]) => ({ path: file, size, sha256, url: RVC_ROOT + file })) };
}
function voice(id, name, url, size, sha256, meta) {
  return { id, name, kind: 'voice', version: 'v2', sr: 40000, ...meta,
    components: [{ path: path.posix.basename(url), size, sha256, url }] };
}
function vctk(variant, file, size, digest) {
  return voice('vctk-all-f-' + variant.toLowerCase(), 'VCTK All F · ' + variant,
    VCTK_ROOT + file, size, digest, { family: 'VCTK', f0: true, lang: '英语',
      credit: 'Nekochu · CSTR VCTK 0.92 · J. Yamagishi, C. Veaux, K. MacDonald (2019)',
      source: VCTK, license: 'Apache-2.0 · CC BY 4.0', terms: 'https://doi.org/10.7488/ds/2645' });
}
function aiso(style, size, digest) {
  return voice('aiso-' + style.toLowerCase(), 'AISO · ' + style, AISO_ROOT + 'V2-AISO-' + style + '.pth',
    size, digest, { family: 'AISO', f0: false, lang: '日语', credit: '鶴乃 · ちはや神社 · wok000',
      source: AISO, license: 'MIT', terms: 'https://note.com/aisoiikei_turuno/n/n262c358700a5' });
}

// No model bytes, demo recordings or training data ship with the app. Only
// paired files at reviewed upstream revisions are eligible for this channel.
function roleVoices(group) {
  const source = RELEASE + group.repo;
  const author = group.repo.split('/')[0];
  const page = source + '/blob/' + group.revision + '/';
  const policy = {
    Moear: { license:'作者说明 · 未声明许可', terms:page+'README.md', credit:author },
    mrmocciai: { license:'MIT', terms:page+'LICENSE', credit:'Mocci24 · HirumiM' },
    Cinnamomo: { license:'CC BY-NC-SA 4.0', terms:'https://creativecommons.org/licenses/by-nc-sa/4.0/', credit:author },
    Richopera: { license:'Richopera v2.0 · 个人非商用 · 署名', terms:page+'LICENSE.md',
      credit:'Character voice actor: '+group.actor+' · Voice model trained by: Richopera' },
  }[author];
  if (!policy) throw new Error('未知的翻唱音色来源');
  function component(path, part) {
    const url = source + '/resolve/' + group.revision + '/' + part.file.split('/').map(encodeURIComponent).join('/');
    return { path, url, size:part.size, sha256:part.sha256 };
  }
  return group.voices.map(({id,character,family,lang,model,index}) => ({
    id, name:character + ' · ' + family, character, family, lang, author, source, ...policy,
    termsRequired:true, revision:group.revision, kind:'voice', version:'v2', f0:true, hasIndex:true,
    sr:author === 'Cinnamomo' ? 48000 : 40000,
    components:[component('voice.pth',model),component('voice.index',index)],
  }));
}

// These reviewed pairs are separate from the mutable community catalog.
// Download only from the publisher; never mirror the weights or indices.
function modelScopeVoices({ repo, revision, groups }) {
  if (repo !== 'aihobbyist/RVC_Model_Collection' || !/^[a-f0-9]{40}$/.test(revision))
    throw new Error('未知的翻唱音色来源');
  const providers = { '原神':'红血球AE3803', '崩坏：星穹铁道':'红血球AE3803', '崩坏3':'YSJS有所建树', '绝区零':'小虫哥_' };
  const prefix = COMMUNITY + '/resolve/' + revision + '/';
  return groups.flatMap(({ root, family, lang, sr, voices }) => {
    if (!providers[family]) throw new Error('未知的翻唱音色来源');
    const credit = '训练 · 红血球AE3803、白菜工厂1145号员工 · 数据 · ' + providers[family];
    return voices.map(({ id, character, model, index }) => {
      const component = (path, { file, size, sha256 }) => ({
        path, size, sha256, url:prefix + [...root.split('/'),character,file].map(encodeURIComponent).join('/'),
      });
      return {
        id, name:[character, family, lang].join(' · '), character, family, lang, sr, credit,
        author:'aihobbyist', source:COMMUNITY, terms:COMMUNITY, revision,
        license:'CC BY-NC 4.0 · 仅限非商业二创 · 须署名 · 禁止二次配布',
        termsRequired:true, kind:'voice', version:'v2', f0:true, hasIndex:true,
        components:[component('voice.pth',model), component('voice.index',index)],
      };
    });
  });
}

const standard = [
  resource('rvc-hubert', 'HuBERT · RVC', [
    ['hubert_base/pytorch_model.bin', 189206711, 'cc8c20f4b90a520757260197a3ff2505705a7adbd20ad9eeaa4e1a9b38442ef5'],
    ['hubert_base/preprocessor_config.json', 225, '7c1976a680fb7acc757cd36fb08eef878fa36c70b4c9d2d595df9c608bbbbf0e'],
    ['hubert_base/config.json', 1492, '0346950779dfb7f9316fa74ed846e2b8a22a08eedfdc5387b73f327cb1a4a7cf'],
  ]),
  resource('rvc-rmvpe', 'RMVPE · RVC', [
    ['rmvpe.pt', 181184272, '6d62215f4306e3ca278246188607209f09af3dc77ed4232efdd069798c4ec193'],
  ]),
  vctk('RMVPE', 'rmvpe/All_Frmvpe.pth', 55224656, '5e5ea6e998cf5ea3dddef479166ddfe13c04eccff40288a6fd0149a6f2d5478b'),
  vctk('Harvest', 'F.pth', 55191277, 'eb178239c59dea86a0f78168baa386fa696bdd410a08c9f90ce0f559c6d25d25'),
  aiso('HOWATTO', 55074309, '8fc32652b8ec472615af3f6661a50a195dd54990e0f517bd0dbd66db59813146'),
  aiso('KAKKOII', 55074309, 'ae33b60655a59ecb37135892ed4a95ba326b412d6589dea251fced95e18aef31'),
  aiso('SARASARA', 55074757, 'ff8c3058dc6ef17f46bd178190cd38fdf46fc06f1d47c12fae55a0cc54398a4e'),
  aiso('SITTORI', 55074309, '7696d020ced92d9d5502ca40943ee7d35120988a92b70909fa099fc4e24a8477'),
  aiso('SYAKITTO', 55074757, '569257d45848dada4ba604dfb9a60496d3043eb112e82c81d71eb37be942be50'),
];
const mirrored = new Set(standard.flatMap(spec => spec.components.map(part => part.url)));
const packs = [...standard, ...require('./rvc-voices.json').flatMap(roleVoices),
  ...modelScopeVoices(require('./rvc-modelscope.json'))]
  .map(spec => ({ ...spec, size: spec.components.reduce((n, part) => n + part.size, 0) }));

function allowedPage(url) {
  return typeof url === 'string' && (url === COMMUNITY || packs.some(s => s.source === url || s.terms === url));
}

// Only a display hint after a verified installation. The installer, probe,
// and conversion worker always use their own pinned SHA-256 checks.
function displayStamp(spec, dir) {
  return spec.components.map(part => {
    const st = fs.lstatSync(path.join(dir, part.path), { throwIfNoEntry:false });
    return st?.isFile() && st.size === part.size ?
      [st.ino, st.size, st.ctimeMs, st.mtimeMs].join('/') : '';
  }).join('|');
}

// Single byte range check before splitting a large object. Keep weight and
// index in parallel, with at most five streams for a typical 48 kHz pair.
function transferJobs(jobs) {
  return jobs.map(job => {
    const source = job.urls[0];
    const urls = mirrored.has(source) ? [source.replace(RELEASE,'https://hf-mirror.com/'),source] : [source];
    return { ...job, urls, ...pinnedPlan(job.expectSize, urls[0]) };
  });
}

// Same immutable revision, size and SHA-256 on both transports.
function createDownloads({ net, sha256File, registryRoot, managedDir, discardOwned, activate,
  find, list, broadcast, FastDL = require('./fast-download')({ net, fs, path }),
  manager = require('./download-registry') }) {
  const { inspect, download } = require('./model-packs').installTools({ fs, sha256File, selfHosted: false, FastDL: {
    checkDiskSpace: FastDL.checkDiskSpace,
    downloadMany: (jobs, options) => {
      const transfers = transferJobs(jobs);
      const hostRank = [...new Set(transfers.flatMap(job => job.urls.map(url => new URL(url).hostname)))];
      // FastDL reports bytesDone for the batch but rate for the current
      // file. Sum live streams only; a finished or stalled file contributes 0.
      const rates = new Map();
      return FastDL.downloadMany(transfers, { ...options, hostRank, concurrency:2, onProgress(p) {
        const now = Date.now();
        if (p.done || p.phase === 'retry') rates.delete(p.index);
        else if (!p.phase && Number.isFinite(p.speed)) rates.set(p.index,{ at:now, rate:Math.max(0,p.speed) });
        let speed = 0;
        for (const item of rates.values()) if (now - item.at < 3000) speed += item.rate;
        options.onProgress({ ...p, speed });
      } });
    },
  } });
  const running = new Map();
  const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
  function location(spec, root) {
    if (spec.kind === 'voice') return path.join(root, spec.id);
    return path.join(root, 'assets');
  }
  function target(spec, root) {
    const dir = location(spec, root);
    return spec.kind === 'voice' ? dir : path.join(dir, spec.id === 'rvc-hubert' ? 'hubert_base' : 'rmvpe.pt');
  }
  async function state(spec, root, installed) {
    const dir = location(spec, root);
    const dest = target(spec, root);
    const exists = stat(dir);
    if (exists && (!exists.isDirectory() || !managedDir(dir))) return 'occupied';
    if (spec.kind === 'asset' && stat(path.join(dir, 'model.json'))) return 'occupied';
    if (spec.kind === 'voice') {
      const model = installed ? installed.get(spec.id) : find(spec.id);
      if (model && (model.external || model.catalogId !== spec.id || model.dir !== dir)) return 'occupied';
      if (exists && (!model || !model.ready)) return 'occupied';
      if (installed && exists && model.displayStamp && model.displayStamp === displayStamp(spec,dir)) return 'ready';
    }
    const info = stat(dest);
    if (!info) return 'missing';
    if (info.isSymbolicLink()) return 'occupied';
    return (await inspect(spec, dir)).exists ? 'ready' : 'occupied';
  }
  async function status() {
    const root = registryRoot();
    // A status refresh must enumerate the local registry once, not once
    // for each available voice and every external file reference.
    const voices = list && new Map(list().map(row => [row.id,row]));
    // Check real conflicts and registered voices as before. Avoid thousands
    // of synchronous filesystem probes for absent entries on every refresh.
    let entries;
    try { entries = new Set(fs.readdirSync(root).map(name => name.toLowerCase())); }
    catch (e) { if (e.code === 'ENOENT') entries = new Set(); }
    const items = [];
    for (const spec of packs) {
      const { components, ...details } = spec;
      const absent = spec.kind === 'voice' && voices && entries && !voices.has(spec.id) && !entries.has(spec.id.toLowerCase());
      const installed = absent ? 'missing' : await state(spec, root, voices);
      items.push({ ...details, state: installed, progress: running.get(spec.id)?.progress });
    }
    return { ok: true, items };
  }
  function cancel(id) {
    const job = running.get(id);
    if (!job) return { ok: false, error: '没有进行中的下载' };
    job.task.isUserAbort.aborted = true;
    job.task.ctrl.abort();
    return { ok: true };
  }
  async function install(id, termsAccepted) {
    const spec = packs.find(p => p.id === id);
    if (!spec) return { ok: false, error: '未知的翻唱资源' };
    if (spec.researchOnly && termsAccepted !== true) return { ok: false, error: '请先确认上游研究用途条款' };
    if (spec.termsRequired && termsAccepted !== true) return { ok:false, error:'请先确认使用条款并信任该来源的权重和索引' };
    if (running.has(id)) return { ok: false, active: true, error: '正在下载' };
    const task = manager.start({ domain: 'model', key: id, title: spec.name });
    const job = { task };
    running.set(id, job);
    const send = progress => {
      job.progress = { id, total:spec.size, speed:0, bytesDone:progress.received || 0, ...progress };
      task.progress(job.progress);
      broadcast(job.progress);
    };
    const check = () => {
      if (task.ctrl.signal.aborted || task.isUserAbort.aborted) throw new Error('下载已停止');
    };
    let result, stage;
    try {
      send({ percent: 0, received: 0 });
      const root = registryRoot(true);
      const pre = await state(spec, root);
      check();
      if (pre === 'occupied') throw new Error('目标已有其他文件，请先检查模型目录');
      if (pre === 'ready') return (result = { ok: true, existed: true });
      // The registry never sees a half-installed model or encoder. Staging
      // stays on the same volume, and no user-selected paths are writable.
      stage = fs.mkdtempSync(path.join(root, '.rvc-stage-'));
      await download(spec, stage, task.ctrl, task.isUserAbort, p => {
        if (!p.done) send(p);
      });
      check();
      if (registryRoot() !== root || !managedDir(stage)) throw new Error('模型目录已更改，请重试');
      const dest = target(spec, root);
      if (spec.kind === 'asset') {
        const dir = location(spec, root);
        if (!stat(dir)) fs.mkdirSync(dir);
        if (!managedDir(dir)) throw new Error('模型目录不能是链接');
        if (stat(path.join(dir, 'model.json'))) throw new Error('目标已有其他文件，请先检查模型目录');
      }
      if (stat(dest) || (spec.kind === 'voice' && find(id))) throw new Error('目标已有其他文件，请先检查模型目录');
      if (spec.kind === 'voice') {
        activate(spec, stage, dest);
        stage = null;
      } else {
        fs.renameSync(path.join(stage, path.basename(dest)), dest);
      }
      return (result = { ok: true });
    } catch (e) {
      const canceled = task.ctrl.signal.aborted || task.isUserAbort.aborted || !!e.cancelled;
      return (result = { ok: false, canceled, error: canceled ? '下载已停止' : String(e.message || e) });
    } finally {
      running.delete(id);
      if (stage) {
        try { discardOwned(stage); } catch (e) { task.log('清理下载临时文件失败 ' + String(e.message || e)); }
      }
      const done = !!result?.ok;
      task.finish(result);
      const bytesDone = done ? spec.size : job.progress?.bytesDone || 0;
      broadcast({ id, total:spec.size, bytesDone, received:bytesDone, speed:0,
        percent:done ? 100 : 0, done:true, ...result });
    }
  }
  async function verifyVoice(model) {
    const spec = packs.find(p => p.kind === 'voice' && p.id === model.catalogId);
    if (!spec) return true;
    if (model.dir !== location(spec, registryRoot()) || !(await inspect(spec, model.dir)).exists) return false;
    const current = find(model.id);
    return !!current && !current.invalidDownload && current.dir === model.dir &&
      current.catalogId === model.catalogId && current.importedAt === model.importedAt;
  }
  return { status, install, cancel, verifyVoice };
}

module.exports = { createDownloads, allowedPage, displayStamp, transferJobs, packs, COMMUNITY };
