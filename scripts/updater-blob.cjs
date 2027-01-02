#!/usr/bin/env node
'use strict';

// 把随包携带的更新器副本打包成 gzip：
//   node scripts/updater-blob.cjs pack <FuFumidi.update.exe> <输出 .exe.gz>
// 产物放在 resources/app.asar.unpacked/updater/FuFumidi.update.exe.gz，
// 由主程序启动时解压并同步到安装根目录的 FuFumidi.update.exe。
// 用 gzip 而不是直接放一份 exe 的原因：
//   1) 与根部更新器字节不同，避免被 kachina gen 的 updater 去重逻辑从 hashed 里剔除；
//   2) 体积约为原始 exe 的一半。
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function main(argv) {
  const [cmd, src, dst] = argv;
  if (cmd !== 'pack' || !src || !dst) {
    console.error('用法：node scripts/updater-blob.cjs pack <updater.exe> <out.exe.gz>');
    return 2;
  }
  const bytes = fs.readFileSync(src);
  if (bytes.length === 0) throw new Error('updater blob source is empty: ' + src);
  const gz = zlib.gzipSync(bytes, { level: 9 });
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, gz);
  console.log(`updater blob: ${src} (${bytes.length} B) -> ${dst} (${gz.length} B)`);
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error('[updater-blob] ' + ((error && error.message) || error));
    process.exitCode = 1;
  }
}

module.exports = { main };
