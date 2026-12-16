'use strict';
// L67: cross-chunk UTF-8 Chinese logs/JSON, EOF tail lines, and onLog/onProgress ordering.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSupervisor } = require('../main/engine_supervisor.js');
const { state, makeFakeChild, setRoot, waitFor, delay } = require('./swarm-transcribe-harness.js');
const { createEngineService } = require('../main/engine.js');

function makeService(t, opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-proto-'));
  setRoot(root);
  state.spawned = [];
  state.spawnImpl = opts.spawnImpl || ((cmd, args, options) => {
    const child = makeFakeChild(args);
    child.cmd = cmd;
    child.spawnOptions = options;
    if (args && args[1] === 'worker') queueMicrotask(() => { try { child.emitOut('###READY\n'); } catch {} });
    return child;
  });
  const service = createEngineService({
    resolvePython: () => 'fake-python', engineDir: () => root, engineEnv: () => ({}),
  });
  t.after(async () => {
    try { service.killAll(); } catch {}
    await delay(15);
    try { await service.stopEngineWorker(); } catch {}
    await delay(5);
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  });
  return { root, service, get spawned() { return state.spawned; } };
}

function emitBytes(stream, buffer, chunkSizes = [1, 2, 3, 5]) {
  let i = 0, k = 0;
  while (i < buffer.length) {
    const n = chunkSizes[k++ % chunkSizes.length];
    stream.emit('data', buffer.subarray(i, i + n));
    i += n;
  }
}

test('L67 supervisor: split READY, split multi-byte UTF-8/CRLF lines and EOF tail are emitted in order before onExit', async () => {
  const child = makeFakeChild();
  const lines = [];
  const exits = [];
  const sup = createSupervisor({
    name: 'swarm-utf8',
    spawnChild: () => child,
    onLine: (line) => lines.push(line),
    onExit: (err) => exits.push(err),
    policy: { readyTimeoutMs: 60000 },
    log() {},
  });
  const c = await sup.ensure();
  assert.equal(c, child);
  emitBytes(child.stdout, Buffer.from('###READY\n'), [2, 1, 3]);
  assert.equal(sup.status().state, 'ready');
  assert.deepEqual(lines, [], 'READY handshake is consumed by the supervisor');
  const line1 = '###LOG ' + JSON.stringify({ _id: 'w1', line: '中文日志🎵' });
  const line2 = '###LOG ' + JSON.stringify({ _id: 'w2', line: '第二行-中文' });
  const streamText = line1 + '\r\n' + line2 + '\n';
  emitBytes(child.stdout, Buffer.from(streamText, 'utf8'));
  assert.deepEqual(lines, [line1, line2], 'split UTF-8, CRLF and multiple lines stay intact in order');
  const tail = '###LOG ' + JSON.stringify({ _id: 'w3', line: '无结尾换行尾行中文' });
  const tailBuf = Buffer.from(tail, 'utf8');
  // Split right through multi-byte characters and leave no trailing newline.
  child.stdout.emit('data', tailBuf.subarray(0, tailBuf.length - 1));
  child.stdout.emit('data', tailBuf.subarray(tailBuf.length - 1));
  child.closeWith(0);
  assert.deepEqual(lines, [line1, line2, tail], 'EOF tail is flushed after decoder.end()');
  assert.equal(exits.length, 1);
  assert.match(exits[0].message, /close code=0/);
});

test('L67 spawnEngine: UTF-8 log/progress chunks keep order; PROG is not logged; EOF RESULT without newline parses before onDone', async (t) => {
  const h = makeService(t);
  const events = [];
  let errors = 0;
  let doneCount = 0;
  let resolveDone;
  const doneP = new Promise((resolve) => { resolveDone = resolve; });
  const child = h.service.spawnEngine(['convert', 'x.wav'], {
    timeoutMs: 60000,
    onLog: (line) => events.push(['log', line]),
    onProgress: (p) => events.push(['prog', p.percent, p.label]),
    onError: () => { errors += 1; },
    onDone: (code, r) => {
      doneCount += 1;
      events.push(['done', code]);
      resolveDone({ code, ...r });
    },
  });
  assert.equal(child, h.spawned[0]);
  const stdout = Buffer.from([
    '[模型] 中文日志开始',
    '###PROG {"percent":5,"label":"预处理"}',
    '[推理] 跨块中文🎵',
    '###PROG {"percent":12,"label":"加载模型"}',
  ].join('\n') + '\n', 'utf8');
  emitBytes(child.stdout, stdout, [1, 2, 4, 7]);
  const stderr = Buffer.from('标准错误：中文🎵', 'utf8');
  emitBytes(child.stderr, stderr, [1, 3]);
  const resultLine = Buffer.from('###RESULT ' + JSON.stringify({ ok: true, out: 'C:/输出/结果.mid', note_count: 3 }), 'utf8');
  emitBytes(child.stdout, resultLine, [2, 1, 5]); // no trailing newline
  child.closeWith(0);
  const r = await doneP;
  assert.equal(doneCount, 1);
  assert.equal(errors, 0);
  assert.deepEqual(r.result, { ok: true, out: 'C:/输出/结果.mid', note_count: 3 });
  assert.equal(r.err, '标准错误：中文🎵');
  assert.equal(doneCount, 1);
  assert.deepEqual(events, [
    ['log', '[模型] 中文日志开始'],
    ['prog', 5, '预处理'],
    ['log', '[推理] 跨块中文🎵'],
    ['prog', 12, '加载模型'],
    ['done', 0],
  ]);
});

test('L67 spawnEngine: a non-protocol trailing log line without newline is flushed before onDone', async (t) => {
  const h = makeService(t);
  const events = [];
  let resolveDone;
  const doneP = new Promise((resolve) => { resolveDone = resolve; });
  const child = h.service.spawnEngine(['x'], {
    timeoutMs: 60000,
    onLog: (line) => events.push(['log', line]),
    onDone: (code) => { events.push(['done', code]); resolveDone(); },
  });
  emitBytes(child.stdout, Buffer.from('[收尾] 无结尾换行中文', 'utf8'), [1, 2]);
  assert.deepEqual(events, [], 'incomplete line waits for more data or EOF');
  child.closeWith(0);
  await doneP;
  assert.deepEqual(events, [['log', '[收尾] 无结尾换行中文'], ['done', 0]]);
});

test('L67 worker supervisor/engine: split LOG/READY/RESULT over UTF-8 chunks, progress+log order, EOF RESULT without newline resolves request', async (t) => {
  const h = makeService(t);
  const events = [];
  const task = {
    log(line) { events.push(['task.log', line]); },
    progress(p, text) { events.push(['task.progress', p, text]); },
  };
  const win = {
    isDestroyed: () => false,
    webContents: { send: (channel, payload) => events.push(['win', channel, payload.id, payload.line]) },
  };
  const p = h.service.engineWorkerConvert({
    id: 'job-w', audio: 'song.wav', out: 'out.mid', __task: task, __win: win, __logId: 'job-w',
  });
  await waitFor(() => h.spawned.length === 1 && h.spawned[0].stdin.writes.length === 1, 1500, 'worker request');
  const child = h.spawned[0];
  assert.equal(child.args[1], 'worker');
  const req = JSON.parse(child.stdin.writes[0]);
  assert.match(req._id, /^w\d+$/);
  const ready = Buffer.from('###READY\n', 'utf8');
  emitBytes(child.stdout, ready, [3, 2]);
  const lineA = '###LOG ' + JSON.stringify({ _id: req._id, line: '[推理] 跨块中文🎵' }) + '\n';
  const lineB = '###LOG ' + JSON.stringify({ _id: req._id, line: '###PROG {"percent":42,"label":"推理"}' }) + '\n';
  const lineC = '###LOG ' + JSON.stringify({ _id: req._id, line: '普通中文日志' }) + '\n';
  emitBytes(child.stdout, Buffer.from(lineA + lineB + lineC, 'utf8'), [1, 2, 3, 5]);
  const resultLine = Buffer.from('###RESULT ' + JSON.stringify({ _id: req._id, ok: true, out: 'C:/输出/结果.mid', note_count: 7 }), 'utf8');
  emitBytes(child.stdout, resultLine, [2, 1, 4]); // no newline on final RESULT
  child.closeWith(0);
  const result = await p;
  assert.equal(result.ok, true);
  assert.equal(result.out, 'C:/输出/结果.mid');
  assert.equal(result.note_count, 7);
  assert.equal(result._id, req._id);

  const expectedLogs = ['[推理] 跨块中文🎵', '###PROG {"percent":42,"label":"推理"}', '普通中文日志'];
  const winLogs = events.filter((e) => e[0] === 'win' && e[1] === 'engine:log');
  assert.deepEqual(winLogs.map((e) => e[3]), expectedLogs);
  assert.ok(winLogs.every((e) => e[2] === 'job-w'));
  assert.deepEqual(events.filter((e) => e[0] === 'task.log'), [['task.log', '[推理] 跨块中文🎵']]);
  assert.deepEqual(events.filter((e) => e[0] === 'task.progress'), [['task.progress', 0.42, '推理 42%']]);
});
