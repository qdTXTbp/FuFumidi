'use strict';
// Offline release inventory. No IPC, network, user folders or credential reads.
// Pass a cached MSST manifest explicitly for the dynamic portion of the catalog.
const fs = require('node:fs');
const path = require('node:path');
const { buildModelRegistry } = require('../main/models');
const { registry: singers, deps } = require('../main/diffsinger-packages');
const { packs } = require('../main/rvc-packs');
const { browseOnly } = require('../main/rvc-community');
const msst = require('../main/models-msst-catalog');

const cli = require('../engine/dettato-native-lock.json');
// Preinstalled assets and their repair downloads can have different layouts.
// Do not count a second tagger backend as a separate selectable model.
const bundledWeights = Object.entries(require('./runtime-weights-lock.json'));
const bundledFolders = {
  'transcribe/audio_tagger': ['audio-tagger', 'audio-tagger-ced'],
  'transcribe/piano_transcription': ['piano_transcription'],
};
// These are candidate backends in the corresponding engine, not local test
// results. Unidentified backends stay unknown until the adapter is audited.
const candidates = {
  audio_tagger:['cpu'], dettato:['cpu','cuda'], dettato_native:['cpu','vulkan'], dettato_f16:['cpu','vulkan'],
  dettato_f32:['cpu','vulkan'], piano_onnx:['cpu'], piano_transcription:['cpu','cuda'],
  hft_transformer:['cpu'], transkun:['cpu','cuda','xpu'], transkun_v2_aug:['cpu','cuda','xpu'],
  tsumugi_chords:['cpu'], miros:['cpu','cuda'], yourmt3:['cpu','cuda'], aria_amt:['cpu','cuda'],
  muscriptor:['cpu','cuda','xpu','mps'], rvc:['cpu','cuda','xpu'],
  diffsinger:['cpu','cuda','directml'], msst:['cpu','cuda','mps','xpu','directml'],
};
const requirements = {
  audio_tagger:['onnxruntime'], beat_this:['muscriptor','beat_this'],
  dettato:['torch','torchaudio','bundled:dettato-2.0.1'], dettato_native:['dettato_f16|dettato_f32'],
  dettato_f16:['dettato_native'], dettato_f32:['dettato_native'],
  piano_onnx:['onnxruntime','piano_transcription_inference'], piano_transcription:['torch','piano_transcription_inference'],
  transkun:['torch','transkun==2.0.1','moduleconf'], transkun_v2_aug:['transkun'],
  tsumugi_chords:['torch','tsumugi_chords'], aria_amt:['torch','amt'],
  muscriptor:['torch','muscriptor'], diffsinger:['onnxruntime','vocoder'], rvc:['rvc runtime'],
};
const versionOf = url => url?.match(/(?:\/resolve\/|raw\.githubusercontent\.com\/[^/]+\/[^/]+\/)([a-f0-9]{40})\//i)?.[1];
const known = { tsumugi_chords:{license:'CC BY-NC 4.0'}, dettato:{version:'2.0.1',license:'Apache-2.0'},
  dettato_native:{version:cli.commit,license:cli.license}, transkun_v2_aug:{version:'V2 Aug'} };
function filesOf(spec) {
  if (spec.components?.length) return spec.components;
  if (spec.hfFiles?.length) return spec.hfFiles;
  if (spec.parts?.length) return spec.parts.map((url,i)=>({
    url, path: new URL(url).pathname.split('/').pop(), size:spec.partSizes?.[i], sha256:spec.partDigests?.[i],
  }));
  return [spec];
}

function inventory(manifest = {}) {
  const rows = new Map();
  function record(group, id, spec, delivery, runtime, source) {
    const key = group + '/' + id;
    if (rows.has(key)) throw new Error('Duplicate inventory ID: ' + key);
    const files = filesOf(spec);
    const integrity = files.every(f => /^[a-f0-9]{64}$/i.test(f.sha256 || f.sha || ''));
    const bytes = files.every(f => Number.isSafeInteger(f.size) && f.size > 0)
      ? files.reduce((n,f) => n + f.size, 0) : null;
    const origin = source || spec.repo || spec.url || spec.source || spec.ghUrl || spec.homepage || files[0].url;
    const meta = group === 'transcribe' ? known[id] : null;
    const hash = integrity && (spec.sha256 || (files.length === 1 && (files[0].sha256 || files[0].sha)));
    const version = spec.revision || spec.version || meta?.version || versionOf(files[0].url)
      || (hash ? 'sha256:'+hash : null);
    const family = group === 'transcribe' && /^muscriptor_/.test(id) ? 'muscriptor' : group;
    const requiresConfirmation = Boolean(spec.termsRequired || spec.gated || spec.researchOnly || spec.termsUrl);
    const devices = spec.devices || (['transcribe','msst','diffsinger','rvc'].includes(group) && (candidates[id] || candidates[family])) || null;
    const dependencies = spec.dependencies || (group === 'transcribe' && requirements[id]) || requirements[family] || (runtime ? [runtime] : null);
    const folders = bundledFolders[key];
    const bundledFiles = folders && bundledWeights
      .filter(([name]) => folders.some(folder => name.startsWith('resources/models/' + folder + '/')))
      .map(([name, {bytes, sha256}]) => ({name, bytes, sha256}));
    rows.set(key, {
      ...(bundledFiles ? {bundledFiles} : {}),
      key, id, name: spec.name || id, delivery, runtime, source: origin || null,
      version, bytes, devices, dependencies, requiresConfirmation,
      authorization: spec.license || meta?.license || (requiresConfirmation ? 'confirm' : 'unverified'),
      terms: spec.termsUrl || spec.officialUrl || spec.homepage || null,
      verification: integrity ? 'sha256' : 'unverified',
      archiveDigest: spec.parts && spec.sha256 || null,
      files: files.map(f => ({ name:f.path || f.model || f.dest || null, bytes:f.size || null,
        revision:versionOf(f.url) || null,sha256:f.sha256 || f.sha || null })),
      tested: false,
    });
  }
  for (const [id, spec] of Object.entries(buildModelRegistry())) {
    if (id !== spec.id) throw new Error('ID mismatch: ' + id);
    const stamp = spec.sizeKey && manifest.muscriptor?.[spec.sizeKey];
    const digest = /^[a-f0-9]{64}$/i;
    const pinned = !spec.sha256 && stamp?.size === spec.size && digest.test(stamp?.sha256 || '') ? {...spec,sha256:stamp.sha256} : spec;
    record(spec.kind, id, pinned, spec.builtin ? 'bundled' : spec.type === 'native-cli' ? 'archive'
      : spec.type || (spec.unpack ? 'archive' : 'download'), spec.runtime || spec.arch);
  }
  record('transcribe','transkun',{version:'2.0.1',license:'MIT',components:[
    {path:'transkun/pretrained/2.0.conf',size:782,sha256:'d3d989214eb148230ee5df476d994dcde6af595904d3f968f1221d2e3bea5ac6'},
    {path:'transkun/pretrained/2.0.pt',size:56408978,sha256:'50a80010effc2a59ffcd068a95cd2b29bd7f23a27a3515bc3ccd209c89a3d44c'},
  ]},'bundled','transkun','engine/requirements-bundle.txt');
  const matched = new Set();
  for (const cat of ['vocal','multi','single','vr']) {
    for (const [id, spec] of Object.entries(manifest[cat] || {})) {
      if (typeof spec?.model !== 'string') throw new Error('Missing MSST filename: ' + id);
      matched.add(spec.model);
      record('msst',id,spec,'ghsplit',cat,'monologue82/Models');
    }
  }
  for (const [model,name,cat] of msst) {
    if (!matched.has(model)) record('msst-offline',model,{name},'needs-manifest',cat,'monologue82/Models');
  }
  for (const s of singers) record('diffsinger',s.id,s,s.ghUrl?'download':'external','DiffSinger');
  for (const [k,s] of Object.entries(deps)) record('vocoder',k,s,'download','DiffSinger');
  for (const s of packs) record('rvc',s.id,s,'pack','RVC');
  for (const s of require('../main/rvc-catalog.json').models.filter(browseOnly))
    record('rvc-index',s.id,s,'external','RVC',s.repo);
  record('omr','audiveris',require('../main/omr').installer,'installer','audiveris');
  for (const [id, version] of [['homr','0.7.0'],['waifu2x','20250915']])
    record('omr',id,{version},'installer',id,'main/omr.js');
  for (const id of ['cuda','cuda-legacy','rocm','xpu','dml','rvc']) {
    const file = 'requirements-gpu-'+id+'.txt';
    const manifestFile = path.join(__dirname,'..','engine',file);
    const raw = fs.existsSync(manifestFile) ? fs.readFileSync(manifestFile,'utf8') : '';
    const {pins,isolated} = raw ? require('../main/gpu-track').requirements(raw) : {pins:[],isolated:[]};
    if (id === 'dml') pins.push('onnxruntime-directml==1.24.4');
    let components;
    if (id === 'rvc') components=require('../main/rvc-wheels.json').map(w=>({...w,path:w.url.split('/').pop()}));
    if (id.startsWith('cuda') || id === 'dml') components = require('../main/cuda-wheels').select(pins)
      .map(w=>({...w,path:w.name}));
    const source=raw?'engine/'+file:id==='rvc'?'main/rvc-wheels.json':'main/gpu-ipc.js';
    record('runtime',id,{components,devices:id==='rvc'?candidates.rvc:[id.split('-')[0]],dependencies:id==='rvc'?components.map(w=>w.pkg):[...pins,...isolated],
      version:pins.join(', ')||components?.map(f=>f.path).join(', ')||null},'installer',id,source);
  }
  const studio = require('../main/diffsinger-studio-cpu.json');
  record('runtime','ds-studio',{...studio, devices:['cpu'],components:[
    ...Object.entries(studio.files).map(([path,[size,sha256]])=>({path,size,sha256})),
    ...studio.wheels.map(f=>({path:f.url.split('/').pop(),size:f.bytes,sha256:f.sha256}))
  ]},'installer',studio.python);
  for(const name of ['rvc','diffsinger','gpt']) record('user',name,{},'local',name,'local');
  return [...rows.values()];
}
if (require.main === module) {
  const file = process.argv.find(x=>x.startsWith('--manifest='));
  const rows = inventory(file ? JSON.parse(fs.readFileSync(file.slice(11),'utf8')) : {});
  const counts = field => rows.reduce((o,r)=>{const k=field(r);o[k]=(o[k]||0)+1;return o;},{});
  const unverified = rows.filter(r=>r.verification==='unverified').map(r=>r.key);
  const unknown = Object.fromEntries(['devices','authorization','bytes','version','source'].map(key=>[key,
    rows.filter(r=>!r[key] || r[key]==='unverified').map(r=>r.key)]));
  const summary = process.argv.includes('--summary');
  console.log(JSON.stringify({total:rows.length,byVerification:counts(r=>r.verification),
    unverified: summary ? undefined : unverified, unknown:summary ? Object.fromEntries(Object.entries(unknown).map(([k,v])=>[k,v.length])) : unknown,byGroup:counts(r=>r.key.split('/')[0]),byDelivery:counts(r=>r.delivery),
    rows:process.argv.includes('--summary') ? undefined : rows}, null, 2));
}
module.exports={inventory};
