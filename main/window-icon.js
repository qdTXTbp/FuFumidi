'use strict';

const fs = require('node:fs');
const path = require('node:path');

// 更新后的 ASAR 优先。旧安装包和源码启动仍可使用原有图标。
function windowIcon(rootDir, resourcesPath = process.resourcesPath) {
  const candidates = [
    path.join(rootDir, 'renderer', 'dist', 'app-icon.png'),
    resourcesPath && path.join(resourcesPath, 'icon.png'),
    path.join(rootDir, 'build', 'icon.png'),
    path.join(rootDir, 'build', 'icon.ico'),
  ];
  return candidates.find(file => {
    if (!file) return false;
    try {
      const stat = fs.statSync(file);
      return stat.isFile() && stat.size > 0;
    } catch { return false; }
  });
}

module.exports = { windowIcon };
