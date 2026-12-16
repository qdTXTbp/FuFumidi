'use strict';
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const AdmZip = require('adm-zip');

// 在目标目录完成写入、回读及逐项字节比较，全部成功后才替换现有交付文件。
async function writeVerifiedZip(target, items) {
  const temp = path.join(path.dirname(target), '.' + randomUUID() + '.tmp');
  const zip = new AdmZip();
  for (const item of items) zip.addFile(item.name, item.bytes);
  const handle = await fs.promises.open(temp, 'wx');
  try {
    try {
      await handle.writeFile(zip.toBuffer());
      await handle.sync();
    } finally { await handle.close(); }
    const check = new AdmZip(temp);
    if (check.getEntries().length !== items.length) throw new Error('归档文件数量不一致');
    for (const item of items) {
      if (!check.readFile(item.name)?.equals(item.bytes)) throw new Error('归档回读不一致 ' + item.name);
    }
    const size = (await fs.promises.stat(temp)).size;
    await fs.promises.rename(temp, target);
    return size;
  } catch (e) {
    await fs.promises.unlink(temp).catch(() => {});
    throw e;
  }
}
module.exports = { writeVerifiedZip };
