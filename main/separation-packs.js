'use strict';

const fs = require('node:fs');
const path = require('node:path');
const files = require('./separation-packs.json');

// Official ZFTurbo release files. The installer verifies each SHA-256 before
// activation. No mirrors, checkpoints or generated configs in the app.
function scnet(id, variant, use, version) {
  const components = files[id];
  const size = components.reduce((total, part) => total + part.size, 0);
  return {
    id, name: 'SCNet ' + variant + ' Small', arch: 'SCNet-' + variant,
    kind: 'separate', splitCat: 'multi', type: 'pack', dest: id,
    outName: components[0].path, size, minSize: size, components, downloadable: true,
    note: 'ZFTurbo · ' + version + ' · MUSDB18 · ' + (size / 1000000).toFixed(1) + ' MB', use,
  };
}

const registry = {
  scnet_tran: scnet('scnet_tran', 'Tran', '双轴注意力 · 人声、鼓、贝斯、其他', 'v1.0.14'),
  scnet_masked: scnet('scnet_masked', 'Masked', '频谱掩码 · 人声、鼓、贝斯、其他', 'v1.0.16'),
};

function resolve(id, dir) {
  if (!Object.hasOwn(registry, id)) return null;
  const { components, arch } = registry[id];
  const [modelPath, configPath] = components.map(part => path.join(dir, part.path));
  const exists = components.every(part => {
    try {
      const stat = fs.lstatSync(path.join(dir, part.path));
      return stat.isFile() && stat.size === part.size;
    } catch { return false; }
  });
  return { modelPath, configPath: exists ? configPath : null, arch, exists,
    ...(!exists && { error: '模型文件不完整，请重新下载' }) };
}

module.exports = { registry, resolve };
