import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { updateTakes } from '../src/core/cover_takes.js';
import { saveVersions, restoreVersions, playableVersion, relinkVersion } from '../src/core/cover_versions.js';

const { registerCoverDraftIpc } = createRequire(import.meta.url)('../../main/cover-draft.js');
const stamp = JSON.stringify([['input.wav', '1/2/3/4.5/6']]);
function take(out, start = null) {
  return { out, source: 'input.wav', sourceStamp: 'fixture',
    info: { preview_start: start, seconds: 10, singer: 'sample', transpose: 0, f0_method: 'pm' } };
}

test('rewriting an output cannot leave an obsolete A/B peer or duplicate the path across modes', () => {
  const states = [take('old.wav'), take('keep.wav'), take('rewrite.wav'), take('rewrite.wav', 0)]
    .reduce(updateTakes, {});
  assert.equal(states.full.current.out, 'keep.wav');
  assert.equal(states.full.previous.out, 'old.wav');
  assert.equal(states.preview.current.out, 'rewrite.wav');
  const full = updateTakes(states, take('rewrite.wav'));
  assert.equal(full.preview, undefined);
  assert.equal(full.full.previous.out, 'keep.wav');
});

test('Windows case and path separator aliases are one output without changing POSIX names', () => {
  const rows = [take('D:/session/song.wav'), take('d:\\SESSION\\Song.wav', 1)];
  assert.equal(rows.reduce(updateTakes, {}).full, undefined);
  const scoped = [take('/session/SONG.wav'), take('/session/song.wav')].reduce(updateTakes, {});
  assert.equal(scoped.full.history.length, 2);
});

test('changed or absent source stamp breaks old links even with identical filenames', () => {
  const raw = saveVersions([take('a.wav'), take('b.wav')].reduce(updateTakes, {}),
    'a.wav', 'fixture', stamp, false);
  for (const probe of ['', JSON.stringify([['input.wav', '9/9/9/9/9']])]) {
    const reopened = restoreVersions(raw, 'input.wav', 'new', probe, false);
    assert.equal(reopened.selectedOutput, 'a.wav');
    assert.equal(reopened.takes.full.previous, null);
    assert.equal(reopened.takes.full.current.source, '');
  }
});

test('draft IPC rejects changed result bytes, preserves older selection, and allows explicit relink', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-cover-751-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const names = ['input.wav', 'one.wav', 'two.wav', 'clip.wav', 'other.wav']
    .map(name => path.join(root, name));
  for (const name of names) fs.writeFileSync(name, Buffer.from('RIFF0000WAVE'));
  const [audio, one, two, clip, other] = names;
  const handlers = {};
  let filePath = path.join(root, 'test.fufucover');
  registerCoverDraftIpc({
    fs, ipcMain: { handle: (id, fn) => { handlers[id] = fn; } },
    BrowserWindow: { fromWebContents: () => null },
    dialog: { showSaveDialog: async () => ({ filePath }), showOpenDialog: async () => ({ filePaths: [filePath] }) },
  });
  const takes = [take(clip, 0), take(one), take(two)].reduce(updateTakes, {});
  const draft = {
    audio, preVocals: '', preInst: '', name: 'sample', singerId: '', selectedSepId: '',
    segments: [], f0Method: 'pm', clarityDb: 0, doubling: false, autoLevel: false,
    transpose: 0, indexRate: 0, rmsMixRate: 0, protect: 0, chunkSec: 60, previewStart: 0,
    reverbWet: 0, backingDb: 0, vocalPan: 0, ceilingDb: -1, compression: 0,
    versions: saveVersions(takes, one, 'fixture', stamp, false), authorized: true,
  };
  const save = () => handlers['cover:draftSave']({}, { draft });
  const open = () => handlers['cover:draftOpen']({});
  assert.equal((await save()).ok, true);
  assert.equal((await save()).ok, false);
  fs.appendFileSync(two, 'replaced');
  fs.unlinkSync(clip);
  const result = await open();
  assert.equal(result.ok, true);
  assert.equal(result.draft.authorized, undefined);
  const restored = restoreVersions(result.draft.versions, audio, 'again', stamp, false);
  assert.equal(restored.selectedOutput, one);
  const full = restored.takes.full.current;
  assert.equal(playableVersion(full, false).out, undefined);
  assert.equal(playableVersion(restored.takes.preview.current, false).out, undefined);
  assert.equal(relinkVersion(restored.takes, full, 'out', one), false);
  assert.equal(relinkVersion(restored.takes, full, 'out', other), true);
  draft.versions = saveVersions(restored.takes, one, 'again', stamp, false);
  filePath = path.join(root, 'relinked.fufucover');
  assert.equal((await save()).ok, true);
  const next = (await open()).draft.versions;
  assert.equal(next.full[0].missing, undefined);
  assert.equal(next.full[0].out, other);
  assert.deepEqual(next.preview[0].missing, ['out']);
  // Invalid references never become usable merely because valid v2 drafts now load.
  const payload = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  for (const ref of [one, 'relative.wav', path.join(root, 'not-audio.exe')]) {
    payload.draft.versions.preview[0].out = ref;
    fs.writeFileSync(filePath, JSON.stringify(payload));
    assert.equal((await open()).ok, false);
  }
});
