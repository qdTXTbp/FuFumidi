'use strict';
// Development-only save dialog for the two GUI MP4 export tests.
require('../../main/stdio').guardOutputPipes();
const { app, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const dir = path.resolve(process.env.FUFUMIDI_E2E_DATA_ROOT || '.');
if (process.env.FUFUMIDI_E2E !== '1' || app.isPackaged ||
    path.dirname(dir) !== path.resolve(__dirname, 'artifacts') || !/^data-\d+$/.test(path.basename(dir))) {
  throw new Error('Isolated video fixture only');
}
dialog.showSaveDialog = async (...args) => {
  const { title, filters } = args.at(-1) || {};
  if (title !== '导出视频 MP4' || !filters?.some(f => f.extensions?.includes('mp4'))) return { canceled:true };
  const filePath = path.join(dir, 'export.mp4');
  fs.appendFileSync(path.join(dir, 'save-dialog.log'), `stub showSaveDialog title="${title}" -> ${filePath}\n`);
  return { canceled:false, filePath };
};
app.setAppPath(path.resolve(__dirname, '../..'));
require('../../main.js');
