'use strict';
// L69: structured AI failure hints and actual process launch counts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { engineIssue } = require('../main/engine-issue.js');
const { makeQueueHarness, waitFor, delay, REPO } = require('./swarm-transcribe-harness.js');

test('L69 engineIssue classifies GPU memory, missing model, missing runtime and invalid input; ambiguous errors stay unclassified', () => {
  const cases = [
    ['GPU_MEMORY', 'CUDA out of memory while running MuScriptor'],
    ['GPU_MEMORY', '显存不足，无法分配张量'],
    ['MODEL_MISSING', 'MODEL_MISSING: 模型未下载 basic_pitch_quant.onnx'],
    ['MODEL_MISSING', 'model weights not found in cache'],
    ['RUNTIME_MISSING', 'ModuleNotFoundError: No module named soundfile'],
    ['RUNTIME_MISSING', 'RUNTIME_MISSING: 缺少依赖 torch'],
    ['INVALID_INPUT', 'INVALID_INPUT: failed to decode audio'],
    ['INVALID_INPUT', '输入文件不存在'],
    ['NO_SPACE', 'ENOSPC: no space left on device'],
  ];
  for (const [expected, message] of cases) {
    assert.equal(engineIssue({ error: message }), expected, message);
    assert.equal(engineIssue(message), expected, 'raw string: ' + message);
  }
  assert.equal(engineIssue({ error: 'worker crashed with exit code 1' }), undefined, 'unknown errors must allow worker->CLI fallback');
  assert.equal(engineIssue(null), undefined);
});

test('L69 UI engineHint has a visible prompt for each structured AI issue code', async () => {
  const mod = await import(pathToFileURL(path.join(REPO, 'frontend/src/core/engineHint.js')).href);
  assert.match(mod.engineHint('GPU_MEMORY'), /显存不足/);
  assert.match(mod.engineHint('MODEL_MISSING'), /缺少模型/);
  assert.match(mod.engineHint('RUNTIME_MISSING'), /运行环境异常/);
  assert.match(mod.engineHint('INVALID_INPUT'), /无法读取输入音频/);
  assert.equal(mod.engineHint('SOMETHING_ELSE'), '');
});

test('Audio processing identifies an absent Python module without blaming GPU drivers', async () => {
  const { missingPythonModule } = await import(pathToFileURL(path.join(REPO, 'frontend/src/core/engineHint.js')).href);
  assert.equal(missingPythonModule("No module named 'pymss'"), 'pymss');
  assert.equal(missingPythonModule("音频处理缺少依赖。No module named 'pymss.audio_io'"), 'pymss.audio_io');
  assert.equal(missingPythonModule('ModuleNotFoundError: No module named "ml_collections"'), 'ml_collections');
  assert.equal(missingPythonModule('CUDA driver version is insufficient'), '');
  assert.equal(missingPythonModule('DLL load failed while importing onnxruntime'), '');
  assert.equal(missingPythonModule(''), '');
});

test('L69 invalid transcription input fails before any process is launched', async (t) => {
  const h = makeQueueHarness(t, { missingAudio: true });
  const out = await h.convert({ id: 'bad-input' });
  assert.equal(out.ok, false);
  assert.equal(out.issue, 'INVALID_INPUT');
  assert.equal(out.error, '输入文件不存在');
  assert.equal(h.spawned.length, 0, 'no worker or one-shot process may be started for a missing input');
  const task = h.center.list().find((x) => x.kind === 'transcribe');
  assert.equal(task.status, 'error');
  assert.equal(task.issue, 'INVALID_INPUT');
  assert.equal(h.pluginEvents.length, 1);
  assert.equal(h.pluginEvents[0][0], 'transcribe-done');
  assert.equal(h.pluginEvents[0][1].ok, false);
});

test('L69 worker structured failures stop after exactly one worker launch (no duplicate one-shot fallback)', async (t) => {
  const cases = [
    ['GPU_MEMORY', 'CUDA out of memory (worker result)'],
    ['MODEL_MISSING', 'MODEL_MISSING: 模型未下载'],
    ['RUNTIME_MISSING', 'ModuleNotFoundError: No module named torch'],
    ['INVALID_INPUT', 'failed to decode audio: 输入文件不存在'],
  ];
  for (const [issue, message] of cases) {
    await t.test(issue, async (tt) => {
      const h = makeQueueHarness(tt);
      const p = h.convert({ id: 'err-' + issue });
      await waitFor(() => h.spawned.length === 1 && h.spawned[0].stdin.writes.length === 1, 1500, 'worker request');
      const worker = h.spawned[0];
      assert.equal(worker.args[1], 'worker');
      const req = JSON.parse(worker.stdin.writes[0]);
      worker.emitOut('###RESULT ' + JSON.stringify({ _id: req._id, ok: false, error: message }) + '\n');
      const out = await p;
      assert.equal(out.ok, false);
      assert.equal(out.issue, issue);
      assert.equal(out.error, message);
      assert.equal(h.spawned.length, 1, 'structured issue must not launch a fallback CLI process');
      assert.equal(h.spawned[0].args[1], 'worker');
      const task = h.center.list().find((x) => x.kind === 'transcribe');
      assert.equal(task.status, 'error');
      assert.equal(task.issue, issue);
    });
  }
});

test('L69 one-shot runtime failure is classified and launched at most once', async (t) => {
  const h = makeQueueHarness(t);
  const p = h.convert({ id: 'runtime-once', forceSpawn: true });
  await waitFor(() => h.spawned.length === 1, 1500, 'one-shot spawn');
  const child = h.spawned[0];
  assert.equal(child.args[1], 'convert');
  child.emitErr(Buffer.from('ModuleNotFoundError: No module named soundfile', 'utf8'));
  child.closeWith(1);
  const out = await p;
  assert.equal(out.ok, false);
  assert.equal(out.issue, 'RUNTIME_MISSING');
  assert.match(out.error, /ModuleNotFoundError/);
  await delay(25);
  assert.equal(h.spawned.length, 1, 'a failed one-shot run must not be retried automatically');
  const task = h.center.list().find((x) => x.kind === 'transcribe');
  assert.equal(task.status, 'error');
  assert.equal(task.issue, 'RUNTIME_MISSING');
});
