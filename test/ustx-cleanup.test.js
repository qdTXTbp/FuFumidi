'use strict';

// All files are private fixtures and the Python transport is stubbed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

let temp;
const paths = require.resolve('../main/paths');
require.cache[paths] = { id: paths, filename: paths, loaded: true, exports: { tempDir: () => temp } };
const { registerProjectIpc } = require('../main/project');

function fixture(t, run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-ustx-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  temp = path.join(root, 'temp');
  const input = path.join(root, 'input.ustx');
  const backing = path.join(root, 'backing.wav');
  const output = path.join(root, 'output.ustx');
  fs.writeFileSync(input, 'original');
  fs.writeFileSync(backing, 'audio');
  const routes = new Map();
  const calls = [];
  registerProjectIpc({
    fs, path, ipcMain: { handle: (key, fn) => routes.set(key, fn) },
    dialog: { showOpenDialog: async () => ({ filePaths: [input] }) },
    spawnEngine(args, handlers) {
      const file = args[0] === 'import' ? args[args.indexOf('--out') + 1] :
        args[args.indexOf('--project') + 1].slice(1);
      calls.push(file);
      run({ file, input, backing, output, handlers, done: result => handlers.onDone(0, { result }) });
    },
  });
  return {
    calls, output,
    read: () => routes.get('project:importUstx')(),
    save: () => routes.get('project:exportUstx')(null, { filePath: output, json: { title: 'test' },
      audioFiles: [{ path: backing }] }),
    verify() {
      assert.equal(fs.readFileSync(input, 'utf8'), 'original');
      assert.equal(fs.readFileSync(backing, 'utf8'), 'audio');
      assert.deepEqual(fs.readdirSync(path.join(temp, 'fufumidi')), []);
    },
  };
}

test('USTX import removes only its own exchange, ignoring paths returned by the engine', async t => {
  const h = fixture(t, ({ file, backing, done }) => {
    fs.writeFileSync(file, '{"tracks":[]}');
    done({ ok: true, jsonPath: backing, resolved: { original: backing } });
  });
  const result = await h.read();
  assert.deepEqual(result.json, { tracks: [] });
  assert.match(path.basename(h.calls[0]), /^ustx_import_\d+_\d+\.json$/);
  h.verify();
});

test('USTX import failure and malformed output leave no partial JSON', async t => {
  const h = fixture(t, ({ file, done }) => {
    fs.writeFileSync(file, '{"partial":');
    done({ ok: h.calls.length === 1 });
  });
  assert.equal((await h.read()).ok, false);
  assert.equal((await h.read()).ok, false);
  h.verify();
});

test('USTX export cleans on launcher errors and successful output remains available', async t => {
  const h = fixture(t, ({ file, output, backing, done }) => {
    const request = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(request.audioFiles[0].path, backing);
    if (h.calls.length === 1) throw Error('launcher failed');
    fs.writeFileSync(output, 'finished');
    done({ ok: true });
  });
  assert.equal((await h.save()).ok, false);
  h.verify();
  assert.equal((await h.save()).ok, true);
  assert.match(path.basename(h.calls[0]), /^ustx_export_\d+_\d+\.json$/);
  assert.equal(fs.readFileSync(h.output, 'utf8'), 'finished');
  h.verify();
});

test('simultaneous imports use separate files', async t => {
  const h = fixture(t, ({ file, done }) => {
    const i = h.calls.length;
    fs.writeFileSync(file, JSON.stringify({ i }));
    setImmediate(() => done({ ok: true }));
  });
  const results = await Promise.all([h.read(), h.read()]);
  assert.equal(new Set(h.calls).size, 2);
  assert.deepEqual(results.map(r => r.json.i), [1, 2]);
  h.verify();
});

test('cleanup skips a different file moved into the exchange path', async t => {
  const h = fixture(t, ({ file, done }) => {
    fs.renameSync(file, file + '.moved');
    fs.writeFileSync(file, 'keep');
    done({ ok: false });
  });
  assert.equal((await h.read()).ok, false);
  assert.equal(fs.readFileSync(h.calls[0], 'utf8'), 'keep');
});
