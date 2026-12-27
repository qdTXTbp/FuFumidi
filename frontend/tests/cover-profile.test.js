import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PROFILE, voiceProfile, restoreVoiceProfile, restoreCoverModels, coverDraft, relinkCoverSource } from '../src/core/cover_profile.js';

test('voice presets filter unrelated settings and reject malformed values', () => {
  const p = { ...DEFAULT_PROFILE, indexRate: 0, protect: 0, rmsMixRate: 0, transpose: -24 };
  assert.deepEqual(voiceProfile({ ...p, device: 'cuda', audio: 'private', outdir: '/', segments: [] }), p);
  for (const bad of [{ f0Method: 'unknown' }, { transpose: -25 }, { transpose: 1.5 },
    { protect: 0.6 }, { rmsMixRate: -1 }, { chunkSec: 601 }, { indexRate: NaN }]) {
    assert.equal(voiceProfile({ ...p, ...bad }), null);
  }
});

test('missing models cannot silently change voice or disable separation', () => {
  const voices = [{id: 'busy', ready: false}, {id: 'ok', ready: true}];
  const sep = [{id: 'cpu', ready: false}];
  assert.deepEqual(restoreCoverModels({}, voices, sep), {singerId: 'ok', selectedSepId: ''});
  assert.deepEqual(restoreCoverModels({singerId: 'busy', selectedSepId: 'gone'}, voices, sep),
    {singerId: '', selectedSepId: null});
  const saved = {singerId: 'ok', selectedSepId: 'cpu'};
  assert.deepEqual(restoreCoverModels(saved, voices, sep), saved);
});

test('unavailable legacy pitch methods migrate without resetting the voice settings', () => {
  for (const f0Method of ['harvest', 'crepe']) {
    const old = { ...DEFAULT_PROFILE, transpose: 7, indexRate: 0, f0Method };
    assert.equal(voiceProfile(old), null);
    const p = restoreVoiceProfile(old);
    assert.deepEqual(p, { ...old, f0Method: 'rmvpe', migrated: true });
    assert.equal(old.f0Method, f0Method);
    assert.equal(voiceProfile(p).migrated, undefined);
  }
  assert.equal(restoreVoiceProfile({ ...DEFAULT_PROFILE, f0Method: 'unknown' }), null);
});

const songDraft = {
  audio: 'D:/audio/source.wav', preVocals: '', preInst: '', name: 'Demo',
  singerId: 'unavailable', selectedSepId: 'absent', previewStart: 1.2,
  segments: [
    {start:0, end:3, model:'lead', harmony:'duet', harmonyDb:-6.5, transpose:0},
    {start:3, end:8, model:'duet', harmony:'lead', transpose:-2},
  ],
  ...DEFAULT_PROFILE, clarityDb: 2, reverbWet: .22, backingDb: 0, vocalPan: 0,
  ceilingDb: -1, compression: 1, autoLevel: true, doubling: true,
};

test('cover draft preserves missing model IDs and two voice regions without importing machine preferences', () => {
  const incoming = structuredClone(songDraft);
  incoming.segments[0].dir = 'untrusted';
  const draft = coverDraft({...incoming, outdir:'foreign',device:'cpu',rvcAssets:'foreign',takes:{},noResume:true});
  assert.deepEqual(draft,songDraft);
  incoming.segments[0].model='reassigned';
  assert.equal(draft.segments[0].model,'lead');
  assert.equal(coverDraft({...songDraft,singerId:'',selectedSepId:null}).selectedSepId,null);
});

test('cover drafts reject partial stems, invalid mixer values and corrupt duet regions', () => {
  const [a,b] = songDraft.segments;
  for (const change of [
    {preInst:'D:/back.wav'}, {preVocals:'D:/lead.wav'}, {audio:''}, {segments:[a,{...b,start:2}]},
    {segments:[{...a,harmonyDb:-25}]}, {segments:[{...a,harmony:a.model}]},
    {compression:NaN}, {reverbWet:.61}, {previewStart:-.1}, {vocalPan:2}, {autoLevel:0},
  ]) assert.equal(coverDraft({...songDraft,...change}),null);
});

test('relinking a shared vocal source updates both aliases and leaves other missing files blocked', () => {
  const source = {audio:'D:/Vocals.wav',preVocals:'D:/vocals.wav',preInst:'D:/back.wav'};
  const missing = ['audio','preVocals','preInst'];
  const path = 'D:/new.wav';
  assert.deepEqual(relinkCoverSource(source,'audio',path,missing),
    {audio:path,preVocals:path,preInst:source.preInst,missing:['preInst']});
  assert.equal(relinkCoverSource(source,'preVocals','D:/BACK.wav',missing),null);
  assert.equal(relinkCoverSource(source,'unknown',path,missing),null);
  assert.equal(missing.length,3);
});

test('cover draft keeps bounded blend ratio and custom phrase duration', () => {
  const draft = {...songDraft,voiceMix:0,previewSeconds:2.25};
  assert.deepEqual(coverDraft(draft),draft);
  for (const invalid of [{voiceMix:-1},{voiceMix:2},{voiceMix:null},{previewSeconds:0},{previewSeconds:16}])
    assert.equal(coverDraft({...draft,...invalid}),null);
});
