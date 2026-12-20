'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const AdmZip = require('adm-zip');

test('empty audio and backing lanes survive undo, actual project IPC, and later binding', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-audio-750-'));
  const file = path.join(tmp, 'project.fufumidi');
  const oldRoot = process.env.FUFUMIDI_E2E_DATA_ROOT;
  process.env.FUFUMIDI_E2E_DATA_ROOT = tmp;
  const previous = { window: global.window, localStorage: global.localStorage };
  t.after(() => {
    if (oldRoot === undefined) delete process.env.FUFUMIDI_E2E_DATA_ROOT;
    else process.env.FUFUMIDI_E2E_DATA_ROOT = oldRoot;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete global[key];
      else global[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const routes = new Map();
  require('../main/project').registerProjectIpc({
    ipcMain: { handle: (key, handler) => routes.set(key, handler) }, fs, path,
    dialog: {
      showSaveDialog: async () => ({ canceled: false, filePath: file }),
      showOpenDialog: async () => ({ canceled: false, filePaths: [file] }),
    },
  });
  const project = {
    save: payload => routes.get('project:save')({}, payload),
    open: () => routes.get('project:open')({}, {}),
  };
  global.window = { fuBridge: { convert() {}, project } };
  global.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const front = path.resolve(__dirname, '../frontend');
  const out = path.join(tmp, 'store.cjs');
  require(path.join(front, 'node_modules/esbuild')).buildSync({
    stdin: {
      resolveDir: front,
      contents: "import { createPinia } from 'pinia'; import { useSingerStore } from './src/stores/singer.ts'; export { createStudio } from './src/core/studio_project.js'; export { captureCover, setStudioCover, restoreCover } from './src/core/studio_cover.js'; export { runStudioEdit } from './src/core/studio_history.js'; export const fresh = () => useSingerStore(createPinia());",
    },
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  });
  const { fresh, createStudio } = require(out);
  const s = fresh();
  const audio = s.addEmptyAudioTrack();
  assert.equal(s.activeTrackId, audio);
  s.undo();
  assert.ok(!s.tracks.some(tr => tr.id === audio));
  s.redo();
  assert.equal(s.activeTrackId, audio);
  const backing = s.addEmptyAudioTrack('backing');
  s.pushUndo();
  s.patchTrack(backing, { name: 'My backing', gainDb: -3 });
  s.removeTrack(backing);
  assert.ok(!s.tracks.some(tr => tr.id === backing));
  s.undo();
  assert.equal(s.activeTrackId, backing);
  assert.equal(s.activeTrack.name, 'My backing');
  assert.equal(await s.saveProject(), '');
  const zip = new AdmZip(file);
  const manifest = JSON.parse(zip.readAsText('project.json'));
  assert.equal(manifest.version, 2);
  assert.deepEqual(manifest.assets, {});
  assert.equal(zip.getEntries().length, 1);

  const opened = fresh();
  assert.equal(await opened.openProject(), '');
  assert.deepEqual(opened.missingAudio, []);
  assert.equal(opened.activeTrack.audioRole, 'backing');
  assert.equal(opened.tracks.find(tr => tr.id === audio).audioRole, 'audio');
  const media = path.join(tmp, 'tone.wav');
  const bytes = Buffer.from('524946462800000057415645666d7420100000000100010044ac0000885801000200100064617461040000000100ffff', 'hex');
  fs.writeFileSync(media, bytes);
  assert.equal(opened.bindAudioToTrack(backing, '', 'x.wav', 100), false);
  assert.equal(opened.bindAudioToTrack(backing, media, 'tone.wav', 100), true);
  assert.equal(opened.bindAudioToTrack(backing, media, 'other.wav', 200), false);
  assert.equal(opened.activeTrack.name, 'My backing');
  assert.equal(opened.activeTrack.audio.gainDb, -3);
  opened.undo();
  assert.equal(opened.activeTrack.emptyAudio, true);
  assert.equal(opened.activeTrack.audio, undefined);
  opened.redo();
  opened.sampleRate = 96000;
  assert.equal(await opened.saveProject(), '');
  const bound = fresh();
  assert.equal(await bound.openProject(), '');
  assert.equal(bound.sampleRate, 96000);
  assert.deepEqual(fs.readFileSync(bound.activeTrack.audio.path), bytes);
  assert.equal(bound.tracks.find(tr => tr.id === audio).emptyAudio, true);

  // Bind a MIDI workspace and save. Changes after the save started must
  // remain dirty and must not appear in the archive being written.
  bound.studio = createStudio('Session', 'Keys');
  const before = bound.histRev;
  const pending = bound.saveProject();
  bound.addEmptyAudioTrack('audio');
  bound.sampleRate = 192000;
  bound.studio.song.studioRev++;
  assert.equal(await pending, '');
  assert.equal(bound.projectSaved.rev, before);
  assert.equal(JSON.parse(bound.projectSaved.meta).at(-1), 96000);
  assert.equal(bound.studio.savedRev, 0);
  assert.notEqual(bound.studio.song.studioRev, bound.studio.savedRev);
  const linked = fresh();
  assert.equal(await linked.openProject(), '');
  assert.equal(linked.studio.song.tracks[0].name, 'Keys');
  assert.equal(linked.tracks.filter(tr => tr.emptyAudio).length, 1);
  assert.equal(linked.sampleRate, 96000);

  // A portable cover moves with the same MIDI/voice project. Two history
  // entries may contain identical samples without becoming the same file.
  const {captureCover, setStudioCover, restoreCover, runStudioEdit} = require(out);
  const bridge = { async readAudioBlock(file) {
    const s = fs.statSync(file);
    return {stamp:[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join('/')};
  }};
  const takes = ['a.wav','b.wav'].map(name => {
    const file = path.join(tmp,name);
    fs.writeFileSync(file,bytes);
    return {out:file,start:null,seconds:1,singer:'solo',transpose:0,f0Method:'pm',linked:true};
  });
  const draft = {
    audio:media, preVocals:'', preInst:'', name:'demo', singerId:'solo', selectedSepId:'',
    segments:[{start:0,end:1,transpose:2,model:'solo'}], f0Method:'pm', clarityDb:0,
    doubling:false, autoLevel:false, transpose:0, indexRate:0, rmsMixRate:0, protect:0, chunkSec:60,
    previewStart:0, reverbWet:0, backingDb:0, vocalPan:0, ceilingDb:-1, compression:0,
    versions:{selected:'full',index:1,full:takes,preview:[]}, authorized:true, outdir:tmp
  };
  const snapshot = await captureCover(draft,bridge);
  setStudioCover(linked.studio,snapshot);
  assert.equal(runStudioEdit(linked.studio.song,'undo'),true);
  assert.equal(linked.studio.cover,null);
  assert.equal(runStudioEdit(linked.studio.song,'redo'),true);
  assert.equal(await linked.saveProject(),'');
  const portable = JSON.parse(new AdmZip(file).readAsText('project.json'));
  assert.equal(Object.keys(portable.assets).length,4);
  assert.ok(!JSON.stringify(portable.cover).includes('a.wav'));
  assert.ok(!('authorized' in portable.cover.draft) && !('outdir' in portable.cover.draft));
  assert.match(portable.cover.draft.audio,/^cv_[0-9a-f]{32}$/);
  const original = fs.readFileSync(file);
  fs.appendFileSync(takes[0].out,'changed');
  assert.notEqual(await linked.saveProject(),'');
  assert.deepEqual(fs.readFileSync(file),original);
  for (const take of takes) fs.unlinkSync(take.out);
  fs.unlinkSync(media);
  const session = fresh();
  assert.equal(await session.openProject(),'');
  const savedCover = session.studio.cover;
  const extracted = await restoreCover(savedCover,bridge);
  assert.deepEqual(extracted.draft.segments.map(s=>s.transpose),[2]);
  assert.equal(extracted.draft.versions.index,1);
  const history = extracted.draft.versions.full;
  assert.notEqual(history[0].out,history[1].out);
  for (const item of history) assert.deepEqual(fs.readFileSync(item.out),bytes);
  assert.equal(await session.saveProject(),'');
  const badCover = await project.open();
  badCover.json.cover.draft.audio = media;
  assert.ok(session.applyProjectData(badCover));
  assert.equal(session.studio.cover,savedCover);

  const bad = [
    { ...manifest, version: 1 },
    { ...manifest, version: 3 },
    { ...manifest, packageRevision: null },
    { ...manifest, tracks: [{ ...manifest.tracks[0], audioRole: 'unknown' }] },
    { ...manifest, tracks: [{ ...manifest.tracks[0], audio: { asset: 'missing' } }] },
    { ...manifest, tracks: [{ ...manifest.tracks[0], emptyAudio: undefined }] },
  ];
  for (const doc of bad) {
    const badZip = new AdmZip();
    badZip.addFile('project.json', Buffer.from(JSON.stringify(doc)));
    fs.writeFileSync(file, badZip.toBuffer());
    assert.equal((await project.open()).ok, false);
  }
});
