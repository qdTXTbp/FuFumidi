const { test } = require('node:test');
const assert = require('node:assert/strict');
const AdmZip = require('adm-zip');
const training = import('../frontend/src/core/singer_training.js');
const opts = {
  project: '声库1', experiment: 'acoustic-v2', name: 'Singer', author: 'Tester',
  maxUpdates: 50000, saveInterval: 2000, memory: '6g_safe', checkpoint: 40000,
};

test('singer trainer only targets a local port and validates training sheets', async () => {
  const { trainerUrl, trainingPlan } = await training;
  assert.equal(trainerUrl(7860), 'http://127.0.0.1:7860/');
  for (const port of [0, 123.4, 70000, '80@example.org', '7860/x']) assert.equal(trainerUrl(port), '');
  for (const invalid of [{ project: '../demo' }, { experiment: '' }, { maxUpdates: NaN },
    { saveInterval: 0 }, { checkpoint: 70000 }, { memory: 'wrong' }]) {
    assert.throws(() => trainingPlan({ ...opts, ...invalid }, []));
  }
  assert.equal(trainingPlan(opts, []).training.max_updates, opts.maxUpdates);
});

const rate = 44100;
const pcm = new Float32Array(rate * 1.5).fill(.1, 0, rate / 2).fill(.2, rate);
test('silence slicing skips empty recordings, leaves padding and respects whole-file mode', async () => {
  const { sliceVoice } = await training;
  assert.deepEqual(sliceVoice(new Float32Array(rate)), []);
  assert.deepEqual(sliceVoice(pcm, false), [[0, pcm.length]]);
  const cuts = sliceVoice(pcm);
  assert.equal(cuts.length, 2);
  assert.ok(cuts[0][1] > rate / 2 && cuts[0][1] < cuts[1][0] && cuts[1][0] < rate);
  assert.deepEqual(sliceVoice(pcm, true, -5), []);
});

test('training export pairs labels without splitting, anonymizes names and writes mono PCM', async t => {
  const { prepareDataset, datasetZip, trainingPlan } = await training;
  const old = globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() { return { length: pcm.length, numberOfChannels: 2,
      getChannelData: i => i ? pcm : new Float32Array(pcm.length) }; }
  };
  t.after(() => { if (!old) delete globalThis.OfflineAudioContext; else globalThis.OfflineAudioContext = old; });
  const file = { name: 'Private.WAV', size: 23, arrayBuffer: () => new ArrayBuffer(0) };
  const lab = { name: 'private.lab', size: 7, text: async () => ' 测试 ' };
  const options = { split: true, threshold: -40 };
  await assert.rejects(prepareDataset([file, file], options), /重名/);
  await assert.rejects(prepareDataset([file, { ...lab, name: 'other.lab' }], options), /缺少/);
  assert.equal(await prepareDataset([file], options, () => {}, { aborted: true }), null);
  assert.equal((await prepareDataset([file], options)).clips.length, 2);
  const { clips } = await prepareDataset([lab, file], options);
  assert.equal(clips.length, 1);
  assert.equal(clips[0].label, '测试');
  const plan = trainingPlan(opts, clips);
  assert.throws(() => datasetZip(plan, [{ ...clips[0], stem: '../voice' }]));
  const zip = new AdmZip(Buffer.from(datasetZip(plan, clips)));
  assert.deepEqual(JSON.parse(zip.readAsText('training.json')), plan);
  assert.doesNotMatch(zip.readAsText('training.json'), /private/i);
  assert.equal(zip.readAsText('audio/voice_00001.lab'), '测试');
  const wav = zip.readFile('audio/voice_00001.wav');
  assert.equal(wav.readUInt32LE(24), rate);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.length, 44 + pcm.length * 2);
  assert.equal(wav.readInt16LE(44), Math.round(.05 * 32767));
});

test('round trip restores only verified settings, never data paths or injected commands', async () => {
  const { trainingPlan, readTrainingPlan } = await training;
  const sheet = trainingPlan(opts, []);
  sheet.dataset = [{ source: '/external/audio' }];
  sheet.training.command = 'injected';
  assert.deepEqual(readTrainingPlan(JSON.stringify(sheet)), opts);
  assert.throws(() => readTrainingPlan('invalid'));
  assert.throws(() => readTrainingPlan('{}'));
  assert.throws(() => readTrainingPlan(JSON.stringify({ ...sheet, project: [] })));
  assert.throws(() => readTrainingPlan(JSON.stringify({ ...sheet, singer: { name: 'x'.repeat(81) } })));
  assert.throws(() => readTrainingPlan(JSON.stringify({ ...sheet, training: { ...sheet.training, save_interval: -2 } })));
});
