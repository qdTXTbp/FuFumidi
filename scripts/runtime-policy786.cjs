'use strict';
// Fail closed even if a release filter is accidentally broadened later.
// Paths here refer to physical files, including ASAR-unpacked payloads.
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const {inventory} = require('../main/update-offline');
const config = yaml.load(fs.readFileSync(path.resolve(__dirname,'../electron-builder.yml'),'utf8'));
const windowsModels = new Set(config.extraResources.find(row=>row.to==='models').filter);
const pinned = new Map(Object.entries(require('./runtime-weights-lock.json')));
for (const group of inventory()) {
  for (const e of group.files) pinned.set(group.dest+'/'+e.path, {bytes:e.size,sha256:e.sha256});
}
for (const [name,sha256] of Object.entries(require('./vendor-capture-lock.json'))) {
  pinned.set('resources/app.asar.unpacked/engine/vendor_capture/'+name,{sha256});
}
const rootFiles = new Set([
  'chrome_100_percent.pak','chrome_200_percent.pak','d3dcompiler_47.dll','dxcompiler.dll','dxil.dll',
  'ffmpeg.dll','FuFumidi.exe','FuFumidi.update.exe','icudtl.dat','libEGL.dll','libGLESv2.dll',
  'LICENSE.electron.txt','LICENSES.chromium.html','resources.pak','snapshot_blob.bin','v8_context_snapshot.bin',
  'version','vk_swiftshader_icd.json','vk_swiftshader.dll','vulkan-1.dll','resources/app.asar',
  'resources/icon.png','resources/elevate.exe','resources/rust-core/fufumidi-core.exe'
]);
const py = 'resources/python/';
const crt = new Set(config.extraResources.find(r=>r.to==='vcredist').filter);
const pyRoot = new Set(['python.exe','pythonw.exe','python3.dll','python312.dll','LICENSE.txt','.fufumidi-engine-ready',...crt]);
const appNames = new Set(['LICENSE','main.js','preload.js','preload-splash.js','package.json','integrity.js',
  'plugin-contract.js','plugin-host.js','plugin-sandbox-context.js','plugin-worker.js','runtime-requirements.json']);
const appName = name => appNames.has(name) ||
  /^(?:node_modules|main|engine|plugins|renderer\/(?:dist|vendor\/soundfonts))\//.test(name) ||
  /^(?:shared\/mcp-(?:app|editor)\.json|renderer\/edit-guide\.html)$/.test(name);

function violation(name) {
  if (/(^|\/)(?:FuFumidiData|_artifacts|experiments|\.git|__pycache__|\.pytest_cache|temp|\.env|test-results|release(?:-[^/]*)?|gpu-package[^/]*|basic_pitch(?:-[^/]*\.dist-info)?)(\/|$)/i.test(name) ||
      /(^|\/)(?:basic_pitch_quant\.onnx|engine_basic\.py|basic_stream\.py|nmp(?:\.quant)?\.onnx|\.env[^/]*|direct_url\.json)$/i.test(name) ||
      /\.(?:log|pfx|p12|key|bak|pending|part|sqlite3?|pyc|pdb|asar\.tmp|fufu|fufuproject)$/i.test(name)) return 'private, build or retired asset';
  if (/\.pem$/i.test(name) && !/^resources\/python\/Lib\/site-packages\/(?:pip\/_vendor\/)?certifi\/cacert\.pem$/.test(name)) return 'unexpected certificate or key';
  if (/\.(?:mp3|ogg|flac|midi?|opus|wav|m4a|aac|wma|mp4|webm|aiff|mov|mkv|mxl|musicxml|ustx?)$/i.test(name) &&
      !/^renderer\/dist\/guide-voice\/[a-z]+\.ogg$/.test(name)) return 'unapproved media';
  if (/\.(?:onnx|safetensors|ckpt|pth|pt|gguf|ptl|mlmodel|tflite|h5|pkl|bin|sf2|sf3|sfz|index|keras|npz|pytorch)$/i.test(name)
      && !pinned.has(name) && !rootFiles.has(name) &&
      !/^resources\/python\/Lib\/site-packages\/(?:distutils-precedence\.pth|resampy\/data\/kaiser_(?:best|fast)\.npz|scipy\/stats\/_sobol_direction_numbers\.npz)$/.test(name)) return 'unapproved weight';
  if (/\.(?:zip|7z|rar|tar\.gz|ptl|ckpt|whl)$/i.test(name) &&
      !pinned.has(name) && !/^resources\/python\/Lib\/ensurepip\/_bundled\/pip-[\d.]+-py3-none-any\.whl$/.test(name)) return 'unexpected archive';
  if (/^resources\/models\//i.test(name) && !windowsModels.has(name.slice(17))) return 'unexpected model';
  if (/^resources\/(?:python\/|app\.asar\.unpacked\/engine\/).*(?:cuda(?:rt)?64|cudnn|cublas|nvcuda|torch_cuda|DirectML|onnxruntime_providers_cuda)[^/]*\.dll$/i.test(name)) return 'optional GPU runtime';
  if (/(?:^|\/)(?:tests?|_artifacts|qa\d+|vendor_format|web_dist|node_modules\/\.cache|fixtures|benchmarks?\/examples)(?:\/|$)/i.test(name) ||
    /\/site-packages\/torch\/(?:include\/|share\/cmake\/|.*\.pyi$)/i.test(name)) return 'development files';
  if (/\/openutau\/native\/(?:linux-[^/]+|win-(?:arm64|x86)|osx)\/|\/(?:pip\/_vendor\/distlib\/(?:t32|w32|t64-arm|w64-arm)|setuptools\/(?:cli-32|gui-32))\.exe$/i.test(name))
    return 'non-target architecture';
}

function physicalViolation(name) {
  const reason = violation(name);
  if (reason) return reason;
  if (rootFiles.has(name) || pinned.has(name) || /^locales\/(?:en-US|zh-CN|zh-TW|ja)\.pak$/.test(name)) return;
  if (name.startsWith(py)) {
    const rel = name.slice(py.length);
    if (/^(?:Lib|DLLs)\//.test(rel) || pyRoot.has(rel)) return;
  }
  if (name.startsWith('resources/vcredist/') && crt.has(path.posix.basename(name)) &&
    name === 'resources/vcredist/'+path.posix.basename(name)) return;
  if (name.startsWith('resources/models/') && windowsModels.has(name.slice(17))) return;
  if (name.startsWith('resources/app.asar.unpacked/') && appName(name.slice('resources/app.asar.unpacked/'.length))) return;
  return 'unexpected installation path';
}

function verifyPhysical(rows) {
  const map = new Map(rows.map(r=>[r.name,r]));
  const bad = [];
  for (const [name,pin] of pinned) {
    const found = map.get(name);
    if (!found || found.sha256 !== pin.sha256 || (pin.bytes && found.bytes!==pin.bytes))
      bad.push([name,'pinned asset missing or changed']);
  }
  for (const rel of windowsModels) if (!map.has('resources/models/'+rel)) bad.push([rel,'missing bundled model or notice']);
  for (const dll of crt) {
    for (const folder of [py,'resources/vcredist/']) if (!map.get(folder+dll)?.bytes) bad.push([folder+dll,'missing VC runtime']);
  }
  return bad;
}

module.exports = {appName, pinned, violation, physicalViolation, verifyPhysical};
