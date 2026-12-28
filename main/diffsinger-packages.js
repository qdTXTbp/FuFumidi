'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { readConfig, modelFile, vocoders, compatible } = require('./singing-resources');
const { WORKS } = require('./diffsinger-ms-catalog');
const singers = require('./diffsinger-singers.json');
const deps = require('./diffsinger-deps.json');
const { sourceFor } = require('./diffsinger-library');

// These ZIPs only contain dictionaries and config files. They require
// a separate sr5_2 acoustic base, absent from this upstream snapshot.
const partsOnly = new Set([
  "ae05f408d18fbfeb6956aeb5998950f6906d8da3e7c80cd2de63755da79c06b1",
  "e6a20ad9dceca87545b394991438e259752844acbacb937aaa0b4dbb884303c9",
  "9eaa15ff7399b078ee21bc96a5be5c75f4e921cd4e9c75efd4cff124000c68c5"
]);
const roles = WORKS.flatMap(work => work.categories.flatMap(cat => cat.models
  .filter(row => !row.placeholder && !partsOnly.has(row.sha256) && /^[0-9a-f]{64}$/.test(row.sha256))
  .map(row => ({
    ...row, id: 'role_' + row.sha256.slice(0, 16), dirName: row.name,
    author: 'AI Hobbyist', lang: '中文', builtIn: true,
    ghUrl: row.url, officialUrl: 'https://www.modelscope.cn/models/aihobbyist/ACG-DiffSinger-VoiceDB/files',
    termsUrl: work.id === 'starrail' ? 'https://www.ai-hobbyist.com/thread-884-1-1.html'
      : 'https://www.ai-hobbyist.com/thread-829-1-1.html',
    license: '同人声库，仅供非商业二次创作。请署名并遵守发布者条款，禁止倒卖、商用和二次配布。',
  }))));

const registry = [...singers, ...roles];

// dsdur may reference ../files in the same bank (e.g. CHiAKi). Check all
// required references against the bank, including both configs and tables.
function bankFiles(dir) {
  const root = fs.realpathSync.native(dir);
  const inside = file => {
    const rel = path.relative(root, file);
    return rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
  };
  return (subdir, file) => {
    if (typeof file !== 'string' || !file.trim() || path.win32.parse(file).root) return '';
    const resolved = path.resolve(root, subdir, file);
    if (!inside(resolved) || !inside(fs.realpathSync.native(resolved))) return '';
    const st = fs.statSync(resolved);
    return st.isFile() && st.size > 0 ? resolved : '';
  };
}

function voiceReady(dir) {
  try {
    const file = bankFiles(dir);
    for (const sub of ['', 'dsdur']) {
      const config = readConfig(file(sub, 'dsconfig.yaml'));
      if (!config || !file(sub, config.phonemes)) return false;
      if (!sub && (typeof config.vocoder !== 'string' || !config.vocoder.trim())) return false;
      if (config.use_lang_id && !file(sub, config.languages)) return false;
      for (const key of sub ? ['dur','linguistic'] : ['acoustic']) {
        if (!/\.onnx$/i.test(config[key]) || !file(sub, config[key])) return false;
      }
      if (Array.isArray(config.speakers) && !config.speakers.every(
        name => typeof name === 'string' && name && file(sub, name + '.emb'))) return false;
    }
    return fs.readdirSync(path.join(dir,'dsdur')).some(name =>
      /^(?:dsdict(?:-[\w-]+)?\.yaml|dictionary(?:-[\w-]+)?\.txt)$/i.test(name) && file('dsdur', name));
  } catch { return false; }
}

function expectedVocoder(folder, version) {
  if (!Object.hasOwn(deps, version)) return false;
  const cfg = readConfig(path.join(folder, 'vocoder.yaml'));
  // Both pinned OpenVPI dependencies use the standard 44.1 kHz / 512 / 128
  // profile. A similarly named incompatible local package cannot replace one.
  const name = deps[version].name;
  return !!cfg && compatible({}, cfg) && !!modelFile(folder, 'vocoder.yaml', 1, cfg) &&
    (cfg.name === name || path.parse(cfg.model || '').name === name);
}

function vocoderPath(dir, version) {
  if (!Object.hasOwn(deps, version)) return '';
  for (const item of vocoders(dir)) {
    const folder = fs.statSync(item.path, { throwIfNoEntry:false })?.isDirectory() ? item.path : path.dirname(item.path);
    if (expectedVocoder(folder, version)) return folder;
  }
  return '';
}
function matches(dir, voc) {
  if (!voc) return false;
  if (path.resolve(voc) === path.resolve(dir, 'dsvocoder')) {
    try { if (!bankFiles(dir)('dsvocoder', 'vocoder.yaml')) return false; }
    catch { return false; }
  }
  if (!modelFile(voc, 'vocoder.yaml')) return false;
  const cfg = readConfig(path.join(dir, 'dsconfig.yaml'));
  const selected = readConfig(path.join(voc, 'vocoder.yaml'));
  return !!cfg && !!selected && compatible(cfg, selected);
}

function status(item, dir, root) {
  const bundled = dir && path.join(dir, 'dsvocoder');
  const installedVoice = !!dir && voiceReady(dir);
  // As in load_vocoder(), the mere presence of a local vocoder.yaml wins.
  // A broken bundled model cannot be repaired by installing a shared one.
  const declared = !!bundled && fs.existsSync(path.join(bundled,'vocoder.yaml'));
  const dependency = Object.hasOwn(deps, item.vocoder) && deps[item.vocoder];
  const internal = installedVoice && declared && matches(dir,bundled);
  const external = !internal && dependency && vocoderPath(root,item.vocoder);
  const installed = internal || (installedVoice && !declared && matches(dir, external));
  const needs = !internal && dependency && !external;
  const repairDependencyOnly = installedVoice && !declared && needs &&
    compatible(readConfig(path.join(dir,'dsconfig.yaml')) || {}, {});
  return {
    installed, installedVoice, dir: dir || '', needsRepair: !!dir && !installed,
    installSource: sourceFor(dir,item), dependencyOnly: !!repairDependencyOnly,
    dependency: needs ? item.vocoder : '',
    transferSize: (installed || repairDependencyOnly ? 0 : item.size) + (needs ? dependency.size : 0),
  };
}

function catalogue(folders, root) {
  const works = new Map();
  let installed = 0;
  for (const it of registry) {
    const key = it.workId || 'author';
    if (!works.has(key)) works.set(key, {
      id: key, label: it.work || '原创歌手', source: it.work || '原创歌手', categories: [],
    });
    const work = works.get(key);
    const group = it.category || '原创歌手';
    let cat = work.categories.find(c=>c.label===group);
    if (!cat) {
      cat = { source:group, label:group, models:[] };
      work.categories.push(cat);
    }
    const state = status(it, folders.get(it.dirName), root);
    if (state.installed) installed++;
    cat.models.push({
      ...state, name: it.name, work: work.label, workId: key, category: group,
      desc: it.desc, path: it.path || 'author/' + it.id, registryId: it.id, size: it.size,
      url: it.officialUrl, author: it.author, lang: it.lang, license: it.license,
      terms: it.termsUrl || it.officialUrl, source: it.work ? 'ModelScope' :
        it.ghUrl.includes('huggingface.co') ? 'Hugging Face' : it.ghUrl.includes('github.com/') ? 'GitHub' : '作者官网',
    });
  }
  const stats = { total: registry.length, available: registry.length, placeholder: 0, installed,
    works: [...works.values()].map(w=>({ ...w, models:w.categories.reduce((n,c)=>n+c.models.length,0), categories:w.categories.length })) };
  return { ok: true, works: [...works.values()], stats };
}

module.exports = { deps, registry, voiceReady, status, matches, expectedVocoder, vocoderPath, catalogue };
