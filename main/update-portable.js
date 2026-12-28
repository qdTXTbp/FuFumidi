'use strict';

const fs = require('node:fs');
const path = require('node:path');
const semver = require('semver');
const DS = require('./download-source');
const UC = require('./update-channel');
const tx = require('./update-transaction');
const { sha256File } = require('./update_sign');

function parseChecksum(text, name) {
  const found = [];
  for (const line of text.split(/\r?\n/)) {
    // The assembler adds a byte count. The public checksum file uses sha256sum format.
    const item = /^([0-9a-f]{64}) [ *](.+?)(?:  [0-9]+)?$/i.exec(line);
    if (item && item[2] === name) found.push(item[1].toLowerCase());
  }
  return found.length === 1 ? found[0] : '';
}

function assetLinks(version, channel, file, includeMirrors) {
  const tag = 'v' + version;
  const tags = channel === 'beta' ? [tag, 'beta'] : [tag];
  return tags.flatMap(ref => {
    const gh = DS.GH_WEB + 'releases/download/' + ref + '/' + file;
    return [DS.cnbTagUrl(ref, file), ...(includeMirrors ? DS.githubMirrorCandidates(gh) : [gh])];
  });
}

// A portable ZIP is a user-requested file, never an automatic update. Read the
// integrity list from a first-party origin only. Do not open or execute the ZIP.
function registerPortableDownload({ ipcMain, dialog, BrowserWindow, currentChannel, resolveRelease,
  transferOptions, orderUpdateUrls, transferStats, fast }) {
  let active;
  let last = { phase: 'idle' };
  async function checksum(version, channel, name, ctrl) {
    const links = assetLinks(version, channel, 'SHA256SUMS.txt', false);
    for (const url of orderUpdateUrls(channel, links)) {
      ctrl.signal.throwIfAborted();
      try {
        const res = await fast.downloadBuffer({ url, ctrl, maxBytes: 256 * 1024, connectMs: 4500, stallMs: 6000 });
        const hash = res.ok && parseChecksum(res.bytes.toString('utf8'), name);
        if (hash) return hash;
      } catch (_) { ctrl.signal.throwIfAborted(); }
    }
    return '';
  }

  ipcMain.handle('update:portableStatus', () => last);
  ipcMain.handle('update:cancelPortable', event => {
    if (active?.sender !== event.sender || !active || last.phase === 'saving') return false;
    active.ctrl.abort();
    return true;
  });

  ipcMain.handle('update:downloadPortable', async event => {
    const release = tx.acquire();
    if (!release) return { ok: false, code: 'BUSY' };
    const { sender } = event;
    const ctrl = new AbortController();
    active = { sender, ctrl };
    let work, file;
    const cancel = () => ctrl.abort();
    const emit = (phase, details = {}) => {
      last = { phase, file, ...details };
      if (!sender.isDestroyed()) sender.send('update:portableProgress', last);
    };
    const fail = code => {
      emit(code === 'CANCELLED' ? 'cancelled' : 'error', { code });
      return { ok: false, code };
    };
    try {
      sender.once?.('destroyed', cancel);
      emit('checking');
      const channel = currentChannel();
      const hit = await resolveRelease(channel, '', ctrl.signal);
      ctrl.signal.throwIfAborted();
      const version = String(hit.release.tag_name || '').replace(/^v/i, '');
      if (semver.valid(version) !== version || !UC.allowsRelease(channel, hit.release) ||
          UC.channelOfRelease(hit.release) !== hit.channel) return fail('VERSION');
      file = 'FuFumidi-' + version + '-win-x64-unpacked.zip';
      const expected = await checksum(version, hit.channel, file, ctrl);
      ctrl.signal.throwIfAborted();
      if (!expected) return fail('CHECKSUM');
      // Only the native chooser controls the destination. No IPC path or URL.
      emit('choosing');
      const choice = await dialog.showOpenDialog(BrowserWindow.fromWebContents(sender),
        { properties: ['openDirectory', 'createDirectory'] });
      if (choice.canceled || !choice.filePaths?.length) return fail('CANCELLED');
      ctrl.signal.throwIfAborted();
      const dir = fs.realpathSync(choice.filePaths[0]);
      const dest = path.join(dir, file);
      if (fs.lstatSync(dest, { throwIfNoEntry: false })) return fail('EXISTS');
      work = fs.mkdtempSync(path.join(dir, '.fufumidi-zip-'));
      const staged = path.join(work, file);
      const options = transferOptions(hit.channel, assetLinks(version, hit.channel, file, true));
      const asset = hit.release.assets?.find(item => item.name === file);
      const expectSize = Number.isSafeInteger(asset?.size) ? asset.size : 0;
      const downloaded = await fast.downloadFast({
        ...options, dest: staged, label: file, ctrl, minSize: 10 * 1024 * 1024,
        expectSize, resumeKey: expected, maxSize: 2 * 1024 * 1024 * 1024,
        onProgress: p => emit('downloading', { bytes: p.received || 0, total: p.total || expectSize, ...transferStats(p) }),
      });
      ctrl.signal.throwIfAborted();
      emit('verifying', { host: downloaded.host });
      const hash = await sha256File(staged);
      ctrl.signal.throwIfAborted();
      if (hash !== expected) return fail('MISMATCH');
      emit('saving');
      // Never replace a file that appeared after the chooser (including links).
      try { fs.linkSync(staged, dest); }
      catch (err) {
        if (!['ENOTSUP', 'ENOSYS', 'EPERM', 'EINVAL', 'EXDEV'].includes(err.code)) throw err;
        await fs.promises.copyFile(staged, dest, fs.constants.COPYFILE_EXCL);
      }
      emit('done', { host: downloaded.host, bytes: downloaded.size, total: downloaded.size });
      return { ok: true, file, sha256: hash };
    } catch (err) {
      if (ctrl.signal.aborted || err.cancelled) return fail('CANCELLED');
      if (err.code === 'EEXIST') return fail('EXISTS');
      if (err.code === 'ENOSPC') return fail('NO_SPACE');
      if (['EACCES', 'EPERM', 'EROFS'].includes(err.code)) return fail('ACCESS');
      return fail('DOWNLOAD');
    } finally {
      sender.removeListener?.('destroyed', cancel);
      active = undefined;
      release();
      if (work) {
        try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 }); }
        catch (_) { /* Only a private temporary directory can remain. */ }
      }
    }
  });
}

module.exports = { registerPortableDownload, parseChecksum };
