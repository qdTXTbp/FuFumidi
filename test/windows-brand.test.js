'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { syncIcons, refreshBrand } = require('../main/windows-brand');

test('targeted shortcut repair preserves link options and retries failures', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fu-brand-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const exe = path.join(root, 'FuFumidi.exe');
  const link = path.join(root, '音乐练习.LNK');
  const cache = path.join(root, 'cache');
  for (const file of [link, 'other.lnk', 'broken.lnk', 'a.txt']) await fs.writeFile(path.resolve(root, file), '');
  let retry = true, saved;
  const writes = [], frames = [], calls = [];
  const options = {
    exe, cache, version: '7.1.0', appId: 'test', dirs: [root, path.join(root, 'missing')],
    bytes: await fs.readFile(path.resolve(__dirname, '../build/icon.ico')),
    win: { isDestroyed: () => false, setAppDetails: data => frames.push(data) },
    shell: {
      readShortcutLink(file) {
        if (file.endsWith('broken.lnk')) throw Error('unreadable');
        return { target: file === link ? exe.toUpperCase() : exe + '.old', args: '--custom', ...saved };
      },
      writeShortcutLink(...args) { writes.push(args); if (!retry) saved = args[2]; return !retry; },
    },
    notify: async paths => calls.push(paths),
  };
  await assert.rejects(syncIcons(options), /refresh/);
  retry = false;
  await syncIcons(options);
  await syncIcons(options);
  assert.equal(frames.length, 3);
  assert.equal(calls.length, 2);
  // A malformed unrelated shortcut does not force a COM pass every launch,
  // but a lock with no error code cannot hide a shortcut forever.
  const marker = path.join(cache, 'current');
  const value = await fs.readFile(marker, 'utf8');
  assert.match(value, /^[0-9a-f]{24}-\d+$/);
  await fs.writeFile(marker, value.replace(/-\d+$/, '-0'));
  await syncIcons(options);
  assert.equal(calls.length, 3);
  assert.equal(writes.length, 2);
  const icon = frames[0].appIconPath;
  assert.deepEqual(writes[0], [link, 'update', { icon, iconIndex: 0, appUserModelId: 'test' }]);
  assert.deepEqual(calls[0], [exe, icon, link]);
  await fs.writeFile(icon, 'corrupt');
  await syncIcons(options);
  assert((await fs.readFile(icon)).equals(options.bytes));
  await syncIcons({ ...options, afterUpdate: true });
  assert.equal(writes.length, 2);
  assert.equal(calls.length, 5);
  await assert.rejects(syncIcons({ ...options, bytes: Buffer.alloc(64) }), /Invalid/);
});
test('development starts leave Windows shortcut locations untouched', async () => {
  await refreshBrand({ app: { isPackaged: false } });
});

test('pending startup verification leaves all Shell and cache paths untouched', async t => {
  const previous = process.env.FUFUMIDI_UPDATE_TOKEN;
  t.after(() => {
    if (previous == null) delete process.env.FUFUMIDI_UPDATE_TOKEN;
    else process.env.FUFUMIDI_UPDATE_TOKEN = previous;
  });
  process.env.FUFUMIDI_UPDATE_TOKEN = 'pending';
  await refreshBrand({ app: { isPackaged: true, getPath: () => assert.fail('path accessed') }, afterUpdate: true });
});

test('a shortcut added after the success marker is repaired on the next normal launch', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fu-brand-late-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const exe = path.join(root, 'FuFumidi.exe');
  const link = path.join(root, 'custom.lnk');
  let saved;
  const writes = [];
  const calls = [];
  const options = {
    exe, cache: path.join(root, 'icons'), version: '7.1.0', appId: 'test', dirs: [root],
    bytes: await fs.readFile(path.resolve(__dirname, '../build/icon.ico')),
    win: { isDestroyed: () => true },
    shell: {
      readShortcutLink: () => ({ target: exe, icon: exe, iconIndex: 0, ...saved }),
      writeShortcutLink(file, mode, patch) { writes.push(file); saved = patch; return true; },
    },
    notify: async paths => calls.push(paths),
  };
  await syncIcons({ ...options, afterUpdate: true });
  await fs.writeFile(link, 'old target icon');
  await syncIcons(options);
  await syncIcons(options);
  assert.deepEqual(writes, [link]);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].includes(link));

  saved = undefined;
  await fs.writeFile(link, 'installer restored an outdated icon');
  await syncIcons(options);
  assert.deepEqual(writes, [link, link]);
  assert.equal(calls.length, 3);
});

test('a successful COM return cannot hide a shortcut still using the old app identity', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fu-brand-verify-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const exe = path.join(root, 'FuFumidi.exe');
  await fs.writeFile(path.join(root, 'practice.lnk'), '');
  let saved, writes = 0;
  const options = {
    exe, cache: path.join(root, 'cache'), version: '7.1.0', appId: 'test', dirs: [root],
    bytes: await fs.readFile(path.resolve(__dirname, '../build/icon.ico')),
    win: { isDestroyed: () => true },
    shell: {
      readShortcutLink: () => ({ target: exe, ...saved }),
      writeShortcutLink(file, mode, patch) {
        saved = ++writes === 1 ? { ...patch, appUserModelId: 'old' } : patch;
        return true;
      },
    },
    notify: async () => {},
  };
  await assert.rejects(syncIcons(options), /refresh/);
  await assert.rejects(fs.stat(path.join(options.cache, 'current')), { code: 'ENOENT' });
  await syncIcons(options);
  await syncIcons(options);
  assert.equal(writes, 2);
});
