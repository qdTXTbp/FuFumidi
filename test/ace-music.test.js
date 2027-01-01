import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Ace = require('../main/ace-music.js');
const { normalizeEndpoint, sanitizeCreate, sanitizeSongPatch, sanitizeRetake, validId, safeFileBase, detectImageMime } = Ace;

const SID = 'a'.repeat(32);

function startMock() {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      calls.push({ method: req.method, url: req.url, headers: req.headers, body });
      const u = new URL(req.url, 'http://127.0.0.1');
      const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (u.pathname === '/api/identity') return json(200, { service: 'acemusic', version: '0.4.4' });
      if (u.pathname === '/api/info') return json(200, {
        readiness: 'ready', busy: false, running: [], queued: [], lm_backend: 'vllm', flash_precision: 'mxfp8',
        audio_backend: 'pytorch', audio_device: 'cuda', warmup_seconds: 8.9,
      });
      if (u.pathname === '/api/startup') return json(200, { readiness: 'ready', seconds: 200, models: [{ name: 'lm', status: 'loaded', seconds: 100 }, { name: 'dit', status: 'loaded', seconds: 50 }] });
      if (u.pathname === '/api/cover' && req.method === 'GET') return json(200, { ready: 'ready', device: 'cpu' });
      if (u.pathname === '/api/launch') return json(200, {
        hardware: { gpus: [{ name: 'RTX 5060', total_bytes: 8 * 1024 ** 3 }] },
        recommended: { precision: 'mxfp8', tier: '8GB' },
        applied: { precision: 'mxfp8', staged: true },
      });
      if (u.pathname === '/api/service/config') return json(200, { models: 'D:/M', out: 'D:/O' });
      if (u.pathname === '/api/settings') return json(200, { models: 'D:/M', audio: 'D:/O' });
      if (u.pathname === '/api/sessions' && req.method === 'POST') {
        const parsed = JSON.parse(body.toString('utf8') || '{}');
        return json(200, { id: SID, status: 'running', options: parsed, batch: [SID] });
      }
      if (u.pathname === '/api/sessions' && req.method === 'GET') {
        return json(200, { sessions: [{ id: SID, title: 'Demo', caption: 'c', status: 'complete', seconds: 30 }], more: false });
      }
      if (u.pathname === `/api/sessions/${SID}` && req.method === 'GET') {
        return json(200, { id: SID, status: 'complete', options: { caption: 'x' }, song: { title: 'Demo', seconds: 30 } });
      }
      if (u.pathname === `/api/sessions/${SID}/events`) {
        return json(200, { events: [{ seq: 1, event: 'status', status: 'running' }, { seq: 2, event: 'audio', start: 0, end: 48000, sample_rate: 48000 }], status: 'running' });
      }
      if (u.pathname === `/api/sessions/${SID}/pcm`) {
        const start = Number(u.searchParams.get('start'));
        const end = Number(u.searchParams.get('end'));
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        return res.end(Buffer.alloc((end - start) * 8));
      }
      if (u.pathname === `/api/sessions/${SID}/cover`) {
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        return res.end(Buffer.from([0xFF, 0xD8, 0xFF, 0xD9]));
      }
      if (u.pathname === `/api/sessions/${SID}/flac`) {
        res.writeHead(200, { 'Content-Type': 'audio/flac' });
        return res.end(Buffer.from('fLaCfake'));
      }
      if (u.pathname === `/api/sessions/${SID}/mp3`) {
        res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
        return res.end(Buffer.from('mp3fake'));
      }
      if (u.pathname === `/api/sessions/${SID}/wav`) {
        res.writeHead(200, { 'Content-Type': 'audio/wav' });
        return res.end(Buffer.from('wavfake'));
      }
      if (u.pathname === `/api/sessions/${SID}/score`) return json(200, { abc: 'X:1\nK:C\nCDEF|', source: 'song', seconds: 30 });
      if (u.pathname === `/api/sessions/${SID}/song`) return json(200, { id: SID, title: 'New', rating: 1 });
      if (u.pathname === `/api/sessions/${SID}/retake`) return json(200, { id: 'b'.repeat(32), status: 'running' });
      if (u.pathname === `/api/sessions/${SID}/pause` || u.pathname === `/api/sessions/${SID}/resume` || u.pathname === `/api/sessions/${SID}/stop`) {
        return json(200, { id: SID, status: 'paused' });
      }
      if (u.pathname === '/api/library' && req.method === 'POST') return json(200, { ok: true });
      if (u.pathname === '/api/prompts' && req.method === 'GET') return json(200, { prompts: [{ id: 'm1', name: 'Evening', caption: 'c' }] });
      if (u.pathname === '/api/prompts' && req.method === 'POST') return json(200, { id: 'm2', ...JSON.parse(body.toString('utf8') || '{}') });
      if (u.pathname === '/api/library/upload' && req.method === 'POST') return json(200, { id: SID, title: 'Up', seconds: 12 });
      if (u.pathname === '/examples.json') {
        return json(200, [
          { id: '001', language: 'en', family: 'Jazz', style: 'Jazz', caption: 'Warm jazz', lyrics: 'la la' },
          { bad: true },
          { id: '002', language: 'zh', family: 'Pop', style: 'Pop', caption: '流行', lyrics: '' },
        ]);
      }
      return json(404, { error: 'not found' });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, calls, endpoint: 'http://127.0.0.1:' + server.address().port });
    });
  });
}

function setup(endpoint, extra = {}) {
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  const tmp = fs.mkdtempSync(path.join(process.cwd(), '.ace-test-'));
  let settings = { 'ace.endpoint': endpoint, ...(extra.settings || {}) };
  const written = [];
  const added = [];
  const reg = Ace.registerAceMusicIpc({
    ipcMain,
    Paths: { dataRoot: () => tmp },
    readSettings: () => settings,
    writeSettings: (s) => { written.push({ ...s }); settings = s; },
    dialog: extra.dialog || {},
    BrowserWindow: null,
    center: extra.center,
    monitorIntervalMs: extra.monitorIntervalMs,
    aceInstallerFactory: extra.aceInstallerFactory,
    aceRunTool: extra.aceRunTool,
    runEngineInline: extra.runEngineInline,
    encodeAudio: extra.encodeAudio,
    FastDL: extra.FastDL || { checkDiskSpace: () => ({ ok: true }) },
    sha256File: extra.sha256File || (async () => ''),
    getAudioLibrary: () => ({
      addPaths: (paths) => { added.push(...paths); return { rows: [{ id: 'audio-1', path: paths[0] }], count: 1, duplicates: 0 }; },
      source: async () => ({ path: '' }),
    }),
  });
  return { handlers, tmp, added, written, settings: () => settings, reg };
}

function fakeCenter() {
  const tasks = new Map();
  const specs = [];
  let n = 0;
  return {
    tasks, specs,
    register(spec) {
      const id = 't' + (++n);
      const t = { id, ...spec, status: 'running', progress: 0, logs: [] };
      tasks.set(id, t);
      specs.push(t);
      return {
        id,
        progress(p, text) {
          if (t.status !== 'running') return false;
          t.progress = p;
          if (text != null) t.logs.push(text);
          return true;
        },
        done(result) { if (t.status !== 'running') return; t.status = 'done'; t.progress = 1; t.result = result; },
        fail(err) { if (t.status !== 'running') return; t.status = 'error'; t.error = String((err && err.message) || err); },
        snapshot() { return { ...t }; },
      };
    },
    markCanceled(id) {
      const t = tasks.get(id);
      if (!t || t.status !== 'running') return { ok: false };
      t.status = 'canceled';
      return { ok: true };
    },
    cancel(id) {
      const t = tasks.get(id);
      if (!t || t.status !== 'running') return { ok: false, error: '任务已结束' };
      try { if (typeof t.onCancel === 'function') t.onCancel(); } catch (e) { /* ignore */ }
      t.status = 'canceled';
      return { ok: true };
    },
  };
}

async function until(fn, timeoutMs = 1500) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 15));
  }
  return false;
}

test('normalizeEndpoint 只接受回环 http 地址且拒绝凭据/查询/路径', () => {
  assert.equal(normalizeEndpoint('http://127.0.0.1:23765'), 'http://127.0.0.1:23765');
  assert.equal(normalizeEndpoint(' http://localhost:23766/ '), 'http://localhost:23766');
  assert.equal(normalizeEndpoint('http://[::1]:23765'), 'http://[::1]:23765');
  assert.equal(normalizeEndpoint('https://[::1]:23765'), '');
  assert.equal(normalizeEndpoint('https://127.0.0.1:23765'), '');
  assert.equal(normalizeEndpoint('http://192.168.1.5:23765'), '');
  assert.equal(normalizeEndpoint('http://127.0.0.1:23765/api'), '');
  assert.equal(normalizeEndpoint('http://127.0.0.1:23765/?x=1'), '');
  assert.equal(normalizeEndpoint('http://u:p@127.0.0.1:23765'), '');
  assert.equal(normalizeEndpoint('http://127.0.0.1:80'), '');
  assert.equal(normalizeEndpoint('not a url'), '');
});

test('sanitizeCreate 白名单：只转发支持字段并拒绝越界值', () => {
  const ok = sanitizeCreate({
    caption: '  Warm jazz  ', lyrics: '[Verse]\nla', duration: 120.456, seed: 42, abc: true,
    streaming: false, bpm: 118.55, keyscale: 'A major', timesignature: 4, batch: 2,
    evil: 'drop-me', workspace: 'nope', concurrency: 4,
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.body, {
    caption: 'Warm jazz', lyrics: '[Verse]\nla', duration: 120.46, seed: 42, abc: true,
    streaming: false, bpm: 118.6, keyscale: 'A major', timesignature: 4, batch: 2,
  });
  assert.equal('evil' in ok.body, false);
  assert.equal('workspace' in ok.body, false);
  assert.equal('concurrency' in ok.body, false);
  assert.equal(sanitizeCreate({ caption: '   ' }).ok, false);
  assert.equal(sanitizeCreate({ caption: 'x', duration: 601 }).ok, false);
  assert.equal(sanitizeCreate({ caption: 'x', seed: -1 }).ok, false);
  assert.equal(sanitizeCreate({ caption: 'x', bpm: 10 }).ok, false);
  assert.equal(sanitizeCreate({ caption: 'x', batch: 9 }).ok, false);
  assert.equal(sanitizeCreate({ caption: 'x', lyrics: 'a'.repeat(16001) }).ok, false);
  assert.equal(sanitizeCreate({ caption: 'x', score: 'a'.repeat(60001) }).ok, false);
  assert.equal(sanitizeCreate({ caption: 'x'.repeat(2001) }).ok, false);
  const noBatch = sanitizeCreate({ caption: 'x', batch: 1 });
  assert.equal('batch' in noBatch.body, false);
  assert.equal(sanitizeCreate({ caption: 'x', music: 'yes' }).body.music, undefined);
});

test('sanitizeSongPatch / sanitizeRetake / validId / 文件名与图片类型', () => {
  assert.deepEqual(sanitizeSongPatch({ title: '  Hi ', rating: 1, extra: 1 }), { ok: true, body: { title: 'Hi', rating: 1 } });
  assert.equal(sanitizeSongPatch({ rating: 2 }).ok, false);
  assert.equal(sanitizeSongPatch({}).ok, false);
  const r = sanitizeRetake({ seconds: 30.129, seed: 7, abc_prefix: 'X:1', x: 1 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.body, { seconds: 30.13, seed: 7, abc_prefix: 'X:1' });
  assert.equal(sanitizeRetake({ seconds: 0 }).ok, false);
  assert.equal(sanitizeRetake({}).ok, false);
  assert.equal(validId(SID), SID);
  assert.equal(validId('../etc'), '');
  assert.equal(validId('abc'), '');
  assert.equal(safeFileBase('a/b:c*?"<>|', SID), 'a b c-' + SID.slice(0, 8));
  assert.equal(safeFileBase('', SID), 'ace-' + SID.slice(0, 8));
  assert.equal(detectImageMime(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0, 0, 0, 0, 0, 0, 0, 0])), 'image/png');
  assert.equal(detectImageMime(Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0, 0, 0, 0, 0])), 'image/jpeg');
  assert.equal(detectImageMime(Buffer.from('RIFFxxxxWEBP')), 'image/webp');
  assert.equal(detectImageMime(Buffer.from('nope')), '');
});

test('IPC 全链路：status/创建/列表/事件/控制/封面/流式 PCM/乐谱/删除', async (t) => {
  const mock = await startMock();
  t.after(() => mock.server.close());
  const { handlers, tmp } = setup(mock.endpoint);
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const call = (ch, ...args) => handlers[ch]({}, ...args);

  const st = await call('ace:status');
  assert.equal(st.ok, true);
  assert.equal(st.found, true);
  assert.equal(st.readiness, 'ready');
  assert.equal(st.version, '0.4.4');
  assert.equal(st.endpoint, mock.endpoint);
  assert.equal(st.lmBackend, 'vllm');
  assert.equal(st.flashPrecision, 'mxfp8');
  assert.equal(st.dirs.models, 'D:/M');
  assert.equal(st.dirs.out, 'D:/O');
  assert.equal(st.cover.ready, true);
  assert.equal(st.hardware.gpuName, 'RTX 5060');
  assert.equal(st.hardware.gpuBytes, 8 * 1024 ** 3);
  assert.equal(st.hardware.precision, 'mxfp8');
  assert.equal(st.hardware.staged, true);

  const created = await call('ace:create', { caption: 'jazz', lyrics: 'la', duration: 30, dirty: 'x' });
  assert.equal(created.ok, true);
  assert.equal(created.session.id, SID);
  const post = mock.calls.filter((c) => c.method === 'POST' && c.url === '/api/sessions').pop();
  assert.deepEqual(JSON.parse(post.body.toString('utf8')), { caption: 'jazz', lyrics: 'la', duration: 30 });

  const bad = await call('ace:create', { caption: '' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'ACE_BAD_INPUT');

  const list = await call('ace:sessions', { q: 'jazz piano', sort: 'weird', offset: 20 });
  assert.equal(list.ok, true);
  assert.equal(list.sessions.length, 1);
  const url = new URL(mock.calls.filter((c) => c.method === 'GET' && c.url.startsWith('/api/sessions?')).pop().url, 'http://x');
  assert.equal(url.searchParams.get('q'), 'jazz piano');
  assert.equal(url.searchParams.get('sort'), 'newest');
  assert.equal(url.searchParams.get('offset'), '20');

  const ev = await call('ace:events', SID, 5);
  assert.equal(ev.ok, true);
  assert.equal(ev.events.length, 2);
  assert.equal(ev.status, 'running');
  assert.ok(mock.calls.some((c) => c.url === `/api/sessions/${SID}/events?since=5`));

  assert.equal((await call('ace:events', '../x', 0)).code, 'ACE_BAD_ID');
  assert.equal((await call('ace:control', SID, 'explode')).code, 'ACE_BAD_INPUT');
  const paused = await call('ace:control', SID, 'pause');
  assert.equal(paused.ok, true);
  assert.equal(paused.session.status, 'paused');

  const cover = await call('ace:cover', SID);
  assert.equal(cover.ok, true);
  assert.ok(cover.data.startsWith('data:image/jpeg;base64,'));
  const coverHits = mock.calls.filter((c) => c.url === `/api/sessions/${SID}/cover`).length;
  await call('ace:cover', SID);
  assert.equal(mock.calls.filter((c) => c.url === `/api/sessions/${SID}/cover`).length, coverHits, '封面应命中内存缓存');

  const range = await call('ace:pcm', SID, 0, 48000);
  assert.equal(range.ok, true);
  assert.equal(range.data.length, 48000 * 8);
  const tooBig = await call('ace:pcm', SID, 0, 1536001);
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.code, 'ACE_BAD_RANGE');

  const score = await call('ace:score', SID);
  assert.equal(score.ok, true);
  assert.equal(score.abc, 'X:1\nK:C\nCDEF|');

  const upd = await call('ace:update', SID, { rating: 1, title: 'New' });
  assert.equal(upd.ok, true);
  assert.equal(upd.song.rating, 1);

  const retake = await call('ace:retake', SID, { seconds: 10 });
  assert.equal(retake.ok, true);
  assert.equal(retake.session.id, 'b'.repeat(32));

  const del = await call('ace:delete', SID);
  assert.equal(del.ok, true);
  const delBody = JSON.parse(mock.calls.filter((c) => c.url === '/api/library').pop().body.toString('utf8'));
  assert.deepEqual(delBody, { action: 'delete_song', id: SID });
});

test('导入音频曲库：FLAC 落盘到 dataRoot/ace-music 并交给 addPaths', async (t) => {
  const mock = await startMock();
  t.after(() => mock.server.close());
  const { handlers, tmp, added } = setup(mock.endpoint);
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const r = await handlers['ace:import-audio']({}, SID);
  assert.equal(r.ok, true);
  assert.equal(r.audioId, 'audio-1');
  const expected = path.join(tmp, 'ace-music', SID, 'Demo.flac');
  assert.equal(r.path, expected);
  assert.equal(fs.readFileSync(expected, 'utf8'), 'fLaCfake');
  assert.deepEqual(added, [expected]);
});

test('导出 FLAC/MP3/WAV 与直接上传音频文件：格式后缀、文件选择框与取消', async (t) => {
  const mock = await startMock();
  t.after(() => mock.server.close());
  const root = fs.mkdtempSync(path.join(process.cwd(), '.ace-save-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const saveCalls = [];
  let picked = { canceled: true, filePaths: [] };
  const dialog = {
    showSaveDialog: async (_win, opts) => {
      saveCalls.push(opts);
      const ext = opts.filters[0].extensions[0];
      return { canceled: false, filePath: path.join(root, 'out-' + ext + '.' + ext) };
    },
    showOpenDialog: async () => picked,
  };
  const { handlers } = setup(mock.endpoint, { dialog });

  const mp3 = await handlers['ace:save-audio']({ sender: null }, SID, 'My Song', 'mp3');
  assert.equal(mp3.ok, true);
  assert.equal(mp3.format, 'mp3');
  assert.equal(saveCalls[0].filters[0].extensions[0], 'mp3');
  assert.ok(saveCalls[0].defaultPath.endsWith('.mp3'));
  assert.equal(fs.readFileSync(mp3.path, 'utf8'), 'mp3fake');
  const wav = await handlers['ace:save-audio']({ sender: null }, SID, 'My Song', 'wav');
  assert.equal(wav.format, 'wav');
  assert.equal(fs.readFileSync(wav.path, 'utf8'), 'wavfake');
  const flac = await handlers['ace:save-audio']({ sender: null }, SID, 'My Song', '');
  assert.equal(flac.format, 'flac');
  assert.equal(fs.readFileSync(flac.path, 'utf8'), 'fLaCfake');

  const cancelled = await handlers['ace:upload-file']({ sender: null });
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.cancelled, true);

  const audioFile = path.join(root, 'song.flac');
  fs.writeFileSync(audioFile, 'fLaC-upload-body');
  picked = { canceled: false, filePaths: [audioFile] };
  const up = await handlers['ace:upload-file']({ sender: null });
  assert.equal(up.ok, true);
  assert.equal(up.id, SID);
  const sent = mock.calls.filter((c) => c.url === '/api/library/upload').pop();
  assert.equal(sent.headers['x-filename'], encodeURIComponent('song.flac'));
  assert.equal(Buffer.from(sent.body).toString('utf8'), 'fLaC-upload-body');

  // 超过 300 MB 上限的拒绝路径不读取整个文件
  const big = path.join(root, 'huge.wav');
  fs.writeFileSync(big, '');
  fs.truncateSync(big, 300 * 1024 * 1024 + 1);
  picked = { canceled: false, filePaths: [big] };
  const tooLarge = await handlers['ace:upload-file']({ sender: null });
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.code, 'ACE_TOO_LARGE');
});

/* 导出兜底：生成结束后引擎退出，/flac 会 502——直读 versions/<sid>/audio.f32。 */
function fakeOfflineExportServer(id) {
  return http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (u.pathname === '/api/identity') return json(200, { service: 'acemusic', version: 'test' });
    if (u.pathname === '/api/info') return json(200, { readiness: 'ready', busy: false });
    if (u.pathname === `/api/sessions/${id}`) return json(200, { id, status: 'complete', options: {}, song: {} });
    res.writeHead(502, { 'Content-Type': 'text/plain' });
    res.end('upstream connect failed: 由于目标计算机积极拒绝，无法连接。 (os error 10061)');
  });
}

test('导出兜底：/flac 502 时直读 audio.f32（samples 截断 + song.json 标题）', async (t) => {
  const SID3 = 'e'.repeat(32);
  const server = fakeOfflineExportServer(SID3);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const outRoot = path.join(process.cwd(), '.ace-test-out-' + Date.now());
  t.after(() => { try { fs.rmSync(outRoot, { recursive: true, force: true }); } catch (_) {} });
  const { handlers, tmp, added } = setup('http://127.0.0.1:' + server.address().port, {
    settings: { 'ace.out': outRoot },
  });
  const vdir = path.join(outRoot, 'versions', SID3);
  fs.mkdirSync(vdir, { recursive: true });
  fs.writeFileSync(path.join(vdir, 'audio.f32'), Buffer.alloc(100 * 8, 0x33));
  fs.writeFileSync(path.join(vdir, 'events.jsonl'), JSON.stringify({ seq: 1, event: 'status', status: 'running' }) + '\n' + JSON.stringify({ seq: 595, event: 'status', status: 'complete', samples: 50 }) + '\n');
  fs.writeFileSync(path.join(vdir, 'song.json'), JSON.stringify({ title: '测试歌' }));

  const st = await handlers['ace:import-audio']({ sender: null }, SID3);
  assert.equal(st.ok, true, st && st.error);
  assert.ok(added[0].endsWith('.wav'), '编码器不可用时落 WAV：' + added[0]);
  assert.ok(added[0].includes('测试歌'), '标题取自 song.json：' + added[0]);
  const buf = fs.readFileSync(added[0]);
  assert.equal(buf.length, 44 + 50 * 8, '按 events.jsonl 的 samples 截断');
  assert.equal(buf.slice(0, 4).toString('ascii'), 'RIFF');
});

test('导出兜底：ffmpeg 编码成功时按请求格式落盘（flac）', async (t) => {
  const SID4 = 'd'.repeat(32);
  const server = fakeOfflineExportServer(SID4);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const outRoot = path.join(process.cwd(), '.ace-test-out-' + Date.now());
  t.after(() => { try { fs.rmSync(outRoot, { recursive: true, force: true }); } catch (_) {} });
  const vdir = path.join(outRoot, 'versions', SID4);
  fs.mkdirSync(vdir, { recursive: true });
  fs.writeFileSync(path.join(vdir, 'audio.f32'), Buffer.alloc(40 * 8, 0x22));
  const { handlers, added } = setup('http://127.0.0.1:' + server.address().port, {
    settings: { 'ace.out': outRoot },
    dialog: { async showSaveDialog() { return { canceled: false, filePath: path.join(outRoot, 'saved.flac') }; } },
    encodeAudio: async (o) => {
      assert.equal(o.format, 'flac');
      assert.ok(Buffer.isBuffer(o.bytes) && o.bytes.length > 44, '应传入带 RIFF 头的 WAV');
      return { ok: true, bytes: Buffer.from('fLaCfake-encoded') };
    },
  });
  const saved = await handlers['ace:save-audio']({ sender: null }, SID4, '', 'flac');
  assert.equal(saved.ok, true, saved && saved.error);
  assert.equal(saved.format, 'flac');
  assert.ok(saved.path.endsWith('.flac'));
  assert.equal(fs.readFileSync(saved.path, 'utf8'), 'fLaCfake-encoded');
  assert.ok(added.length === 0, 'save-audio 不应动曲库');
});

test('示例与提示词：示例做结构清洗并缓存，提示词增删查经白名单', async (t) => {
  const mock = await startMock();
  t.after(() => mock.server.close());
  const { handlers, tmp } = setup(mock.endpoint);
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const ex1 = await handlers['ace:examples']({});
  assert.equal(ex1.ok, true);
  assert.equal(ex1.examples.length, 2);
  assert.equal(ex1.examples[0].caption, 'Warm jazz');
  const hits = mock.calls.filter((c) => c.url === '/examples.json').length;
  await handlers['ace:examples']({});
  assert.equal(mock.calls.filter((c) => c.url === '/examples.json').length, hits, '示例应命中缓存');

  const list = await handlers['ace:prompts']({}, 'list');
  assert.equal(list.ok, true);
  assert.equal(list.prompts[0].name, 'Evening');
  const saved = await handlers['ace:prompts']({}, 'save', { name: ' Eve ', caption: 'jazz', lyrics: 'la', extra: 1 });
  assert.equal(saved.ok, true);
  const sent = JSON.parse(mock.calls.filter((c) => c.method === 'POST' && c.url === '/api/prompts').pop().body.toString('utf8'));
  assert.deepEqual(sent, { action: 'save', name: 'Eve', caption: 'jazz', lyrics: 'la', language: '', style: '' });
  assert.equal((await handlers['ace:prompts']({}, 'save', { name: 'x', caption: '' })).ok, false);
  assert.equal((await handlers['ace:prompts']({}, 'delete', { id: '' })).ok, false);
});

test('任务中心：ACE 作曲登记为任务，按事件推进并可完成 / 取消 / 随应用退出收尾', async (t) => {
  const state = { status: 'running', audioEnd: 0 };
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url });
      const u = new URL(req.url, 'http://127.0.0.1');
      const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (u.pathname === '/api/identity') return json(200, { service: 'acemusic', version: '0.4.4' });
      if (u.pathname === '/api/sessions' && req.method === 'POST') {
        return json(200, { id: SID, status: 'running', options: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'), batch: [SID] });
      }
      if (u.pathname === `/api/sessions/${SID}/events`) {
        return json(200, {
          status: state.status,
          events: [
            { seq: 1, event: 'lm_progress', stage: 'music', tokens: 12 },
            ...(state.audioEnd > 0 ? [{ seq: 2, event: 'audio', end: state.audioEnd, sample_rate: 48000 }] : []),
          ],
        });
      }
      if (u.pathname === `/api/sessions/${SID}/stop` && req.method === 'POST') {
        state.status = 'stopped';
        return json(200, { id: SID, status: 'stopped' });
      }
      return json(404, { error: 'not found' });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  const center = fakeCenter();
  const { handlers, tmp, reg } = setup(endpoint, { center, monitorIntervalMs: 25 });
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const created = await handlers['ace:create']({}, { caption: 'jazz night', duration: 30 });
  assert.equal(created.ok, true);
  assert.equal(center.specs.length, 1);
  const task = center.specs[0];
  assert.equal(task.kind, 'ace');
  assert.ok(task.title.includes('jazz night'));
  assert.equal(task.cancelable, true);

  assert.ok(await until(() => task.logs.includes('生成音乐')), '应记录阶段日志');
  state.audioEnd = 48000;
  assert.ok(await until(() => task.progress > 0.02), '应按音频帧推进进度');
  state.status = 'complete';
  assert.ok(await until(() => task.status === 'done'), '完成后任务应标记 done');
  assert.equal(task.result.sessionId, SID);
  assert.equal(task.progress, 1);

  // 再提交一次并从任务中心取消：取消回调应请求 ACE stop，监视器读到 stopped 后标记取消
  state.status = 'running';
  state.audioEnd = 0;
  await handlers['ace:create']({}, { caption: 'second', duration: 20 });
  assert.equal(center.specs.length, 2);
  const second = center.specs[1];
  second.onCancel();
  assert.ok(await until(() => calls.some((c) => c.url === `/api/sessions/${SID}/stop` && c.method === 'POST')), '取消应调用 ACE stop');
  assert.ok(await until(() => second.status === 'canceled'), '监视器读到 stopped 后应标记取消');

  // 应用退出时，仍在运行的作曲任务应以错误收尾
  state.status = 'running';
  await handlers['ace:create']({}, { caption: 'third', duration: 20 });
  const third = center.specs[2];
  await reg.dispose();
  assert.equal(third.status, 'error');
  assert.ok(third.error.includes('退出'));
});

test('应用内安装 IPC：检测缺项、登记 aceInstall 任务、推进进度、写回设置并可取消', async (t) => {
  const mock = await startMock();
  t.after(() => mock.server.close());
  const center = fakeCenter();
  const calls = [];
  const rootTmp = fs.mkdtempSync(path.join(process.cwd(), '.ace-install-ipc-'));
  t.after(() => fs.rmSync(rootTmp, { recursive: true, force: true }));
  let mode = 'ok';
  const factory = () => ({
    managedCliPath: () => path.join(rootTmp, 'data', 'ace-music', 'bin', 'acemusic.exe'),
    async install({ steps, dirs, runtimeRoot, modelsDir, report, ctrl, precision }) {
      calls.push({ steps, dirs, runtimeRoot, modelsDir, precision });
      report({ percent: 30, text: '下载 acemusic 命令行 30%' });
      if (mode === 'hang') {
        await new Promise((resolve, reject) => {
          ctrl.signal.addEventListener('abort', () => reject(Object.assign(new Error('安装已取消'), { cancelled: true, code: 'ACE_CANCELLED' })), { once: true });
        });
      }
      if (steps.includes('cli')) {
        fs.mkdirSync(path.dirname(dirs.cli), { recursive: true });
        fs.writeFileSync(dirs.cli, 'bin');
      }
      if (steps.includes('runtime')) {
        const rev = path.join(runtimeRoot, 'rev-test');
        fs.mkdirSync(path.join(rev, 'venv', 'Scripts'), { recursive: true });
        fs.mkdirSync(path.join(rev, 'venv', 'bin'), { recursive: true });
        fs.writeFileSync(path.join(rev, 'ready'), 'rev-test');
        fs.writeFileSync(path.join(rev, 'venv', 'Scripts', 'python.exe'), 'py');
        fs.writeFileSync(path.join(rev, 'venv', 'bin', 'python'), 'py');
      }
      if (steps.includes('models')) {
        for (const [folder, file] of [['lm-mxfp8', 'model.safetensors'], ['dit', 'weights.safetensors'], ['decoder', 'weights.safetensors']]) {
          fs.mkdirSync(path.join(modelsDir, folder), { recursive: true });
          fs.writeFileSync(path.join(modelsDir, folder, 'config.json'), '{}');
          fs.writeFileSync(path.join(modelsDir, folder, file), Buffer.alloc(1024 * 1024 + 4, 1));
        }
      }
      report({ percent: 100, text: '安装完成', done: true });
      return { ok: true, cli: dirs.cli, runtime: runtimeRoot, models: modelsDir, version: '0.4.4', steps };
    },
  });
  const settings = {
    'ace.endpoint': mock.endpoint,
    'ace.cli': path.join(rootTmp, 'missing.exe'),
    'ace.models': path.join(rootTmp, 'models'),
    'ace.out': path.join(rootTmp, 'out'),
    'ace.runtimeDir': path.join(rootTmp, 'runtime'),
  };
  const { handlers, settings: current, written } = setup(mock.endpoint, { center, aceInstallerFactory: factory, settings });

  const before = await handlers['ace:status']({});
  assert.equal(before.installed, false);
  assert.deepEqual(before.install.needs, ['cli', 'runtime', 'models']);
  assert.equal(before.install.ready, false);

  const started = await handlers['ace:install']({}, { source: 'modelscope' });
  assert.equal(started.ok, true);
  assert.equal(started.started, true);
  assert.deepEqual(started.steps, ['cli', 'runtime', 'models']);
  const task = center.specs.find((x) => x.kind === 'aceInstall');
  assert.ok(task, '安装应登记到任务中心');
  assert.equal(task.cancelable, true);
  assert.ok(await until(() => task.status === 'done'), '安装任务应完成');
  assert.ok(task.progress >= 1);
  assert.equal(current()['ace.cli'], path.join(rootTmp, 'data', 'ace-music', 'bin', 'acemusic.exe'));
  assert.equal(current()['ace.models'], path.join(rootTmp, 'models'));
  assert.equal(current()['ace.out'], path.join(rootTmp, 'out'));
  assert.ok(written.length >= 1);

  const after = await handlers['ace:status']({});
  assert.equal(after.install.ready, true);
  assert.equal(after.installed, true);
  assert.equal(after.install.cli.ready, true);
  assert.equal(after.install.runtime.ready, true);
  assert.equal(after.install.models.ready, true);
  assert.equal(after.install.running, false);

  // 组件已齐全时再次安装直接返回 already
  const again = await handlers['ace:install']({});
  assert.equal(again.ok, true);
  assert.equal(again.already, true);
  assert.equal(after.install.precisions.length,5);
  assert.equal((await handlers['ace:install']({}, {precision:'mlx-4bit'})).ok,false);
  const change=await handlers['ace:install']({}, {precision:'int4',source:'cnb'});
  assert.deepEqual(change.steps,['models']);
  assert.ok(await until(()=>current()['ace.precision']==='int4'));
  assert.equal(calls.at(-1).precision,'int4');

  // 取消：另起一套临时目录，让安装停在等待 abort 的状态
  const rootTmp2 = fs.mkdtempSync(path.join(process.cwd(), '.ace-install-ipc2-'));
  t.after(() => fs.rmSync(rootTmp2, { recursive: true, force: true }));
  mode = 'hang';
  const center2 = fakeCenter();
  const settings2 = {
    'ace.endpoint': mock.endpoint,
    'ace.cli': path.join(rootTmp2, 'missing.exe'),
    'ace.models': path.join(rootTmp2, 'models'),
    'ace.out': path.join(rootTmp2, 'out'),
    'ace.runtimeDir': path.join(rootTmp2, 'runtime'),
  };
  const h2 = setup(mock.endpoint, { center: center2, aceInstallerFactory: factory, settings: settings2 });
  await h2.handlers['ace:install']({}, {});
  const task2 = center2.specs.find((x) => x.kind === 'aceInstall');
  assert.ok(await until(() => task2 && task2.progress > 0));
  const cancelled = await h2.handlers['ace:install-cancel']({});
  assert.equal(cancelled.ok, true);
  assert.ok(await until(() => task2.status === 'canceled'));
  let afterCancel = null;
  for (let i = 0; i < 80; i++) {
    afterCancel = await h2.handlers['ace:status']({});
    if (!afterCancel.install.running) break;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(afterCancel.install.running, false);
  assert.equal(afterCancel.install.code, 'ACE_CANCELLED');
});

test('本机已有安装：手动选择目录 → 校验 → 启用；无效目录拒绝；设置页选择路径也做校验', async (t) => {
  const mock = await startMock();
  t.after(() => mock.server.close());
  const root = fs.mkdtempSync(path.join(process.cwd(), '.ace-existing-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // 构造一个「本机已有安装」：models/{lm-mxfp8,dit,decoder} + outputs + bin/acemusic.exe
  for (const [folder, file] of [['lm-mxfp8', 'model.safetensors'], ['dit', 'weights.safetensors'], ['decoder', 'weights.safetensors']]) {
    fs.mkdirSync(path.join(root, 'models', folder), { recursive: true });
    fs.writeFileSync(path.join(root, 'models', folder, 'config.json'), '{}');
    fs.writeFileSync(path.join(root, 'models', folder, file), Buffer.alloc(1024 * 1024 + 4, 1));
    fs.writeFileSync(path.join(root, 'models', folder, 'weights.safetensors.part'), 'partial');
  }
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'outputs'), { recursive: true });
  const cliFile = path.join(root, 'bin', 'acemusic.exe');
  fs.writeFileSync(cliFile, 'fake binary');
  const toolCalls = [];
  const aceRunTool = async (exe, args) => {
    toolCalls.push([exe, ...args]);
    if (args[0] === '--version' && /acemusic/i.test(exe)) return { code: 0, stdout: 'acemusic 0.4.4 (ACE Music V1 Flash)', stderr: '' };
    return { code: 1, stdout: '', stderr: 'not acemusic' };
  };
  let dialogReply = { canceled: true, filePaths: [] };
  const dialog = { showOpenDialog: async () => dialogReply };
  const { handlers, settings, written } = setup(mock.endpoint, { dialog, aceRunTool, settings: {} });

  // 选择目录：校验通过
  dialogReply = { canceled: false, filePaths: [root] };
  const picked = await handlers['ace:pick-existing']({ sender: null });
  assert.equal(picked.ok, true);
  assert.equal(picked.valid, true);
  assert.equal(picked.dir, path.resolve(root));
  assert.equal(picked.checks.cli.ok, true);
  assert.equal(picked.checks.cli.path, cliFile);
  assert.ok(picked.checks.cli.version.includes('0.4.4'));
  assert.equal(picked.checks.models.ok, true);
  assert.equal(picked.checks.models.dir, path.join(root, 'models'));
  assert.equal(picked.checks.out, path.join(root, 'outputs'));
  assert.ok(toolCalls.some((c) => c[0] === cliFile && c[1] === '--version'));

  // 用户取消选择框
  dialogReply = { canceled: true, filePaths: [] };
  const cancelled = await handlers['ace:pick-existing']({ sender: null });
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.cancelled, true);

  // 启用这份安装：写回 cli/models/out
  const used = await handlers['ace:use-existing']({}, { dir: root });
  assert.equal(used.ok, true);
  assert.equal(used.dir, path.resolve(root));
  assert.ok(used.install && used.install.cli.ready);
  assert.ok(used.install && used.install.models.ready);
  assert.equal(settings()['ace.cli'], cliFile);
  assert.equal(settings()['ace.models'], path.join(root, 'models'));
  assert.equal(settings()['ace.out'], path.join(root, 'outputs'));
  assert.ok(written.length >= 1);
  const st = await handlers['ace:status']({});
  assert.equal(st.installed, true);
  assert.equal(st.install.cli.ready, true);
  assert.equal(st.install.models.ready, true);

  // 空目录：校验不通过，不能启用，也不写设置
  const empty = fs.mkdtempSync(path.join(process.cwd(), '.ace-empty-'));
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  dialogReply = { canceled: false, filePaths: [empty] };
  const badPick = await handlers['ace:pick-existing']({ sender: null });
  assert.equal(badPick.ok, true);
  assert.equal(badPick.valid, false);
  assert.ok(badPick.missing.includes('models'));
  assert.equal(badPick.checks.models.ok, false);
  assert.deepEqual(badPick.checks.models.missing, ['lm', 'dit', 'decoder']);
  const before = { ...settings() };
  const badUse = await handlers['ace:use-existing']({}, { dir: empty });
  assert.equal(badUse.ok, false);
  assert.equal(badUse.code, 'ACE_INVALID_INSTALL');
  assert.equal(badUse.check.valid, false);
  assert.deepEqual(settings(), before);

  // 设置页的选择按钮：命令行需通过 --version 校验；模型目录需完整；作品库目录任意
  dialogReply = { canceled: false, filePaths: [cliFile] };
  const okCli = await handlers['ace:pick-path']({ sender: null }, { kind: 'cli' });
  assert.equal(okCli.ok, true);
  assert.equal(okCli.path, cliFile);
  assert.ok(okCli.version.includes('acemusic'));

  const bogusCli = path.join(root, 'outputs', 'not-a-tool.exe');
  fs.writeFileSync(bogusCli, 'nope');
  dialogReply = { canceled: false, filePaths: [bogusCli] };
  const badCli = await handlers['ace:pick-path']({ sender: null }, { kind: 'cli' });
  assert.equal(badCli.ok, false);
  assert.equal(badCli.code, 'ACE_INVALID_CLI');

  dialogReply = { canceled: false, filePaths: [empty] };
  const badModels = await handlers['ace:pick-path']({ sender: null }, { kind: 'models' });
  assert.equal(badModels.ok, false);
  assert.equal(badModels.code, 'ACE_INVALID_MODELS');

  dialogReply = { canceled: false, filePaths: [path.join(root, 'models')] };
  const okModels = await handlers['ace:pick-path']({ sender: null }, { kind: 'models' });
  assert.equal(okModels.ok, true);
  assert.equal(okModels.path, path.join(root, 'models'));

  dialogReply = { canceled: false, filePaths: [path.join(root, 'outputs')] };
  const okOut = await handlers['ace:pick-path']({ sender: null }, { kind: 'out' });
  assert.equal(okOut.ok, true);

  const badKind = await handlers['ace:pick-path']({ sender: null }, { kind: 'nope' });
  assert.equal(badKind.ok, false);
  assert.equal(badKind.code, 'ACE_BAD_INPUT');
});

test('配置保存：只写回 ace.* 键并保留其它设置', async (t) => {
  const mock = await startMock();
  t.after(() => mock.server.close());
  const { handlers, tmp, settings } = setup(mock.endpoint);
  let written = null;
  // 重新注册一个能捕获 writeSettings 的实例
  const h2 = {};
  Ace.registerAceMusicIpc({
    ipcMain: { handle: (ch, fn) => { h2[ch] = fn; } },
    Paths: { dataRoot: () => tmp },
    readSettings: () => ({ 'ace.endpoint': mock.endpoint, theme: 'fufu' }),
    writeSettings: (s) => { written = s; },
    dialog: {}, BrowserWindow: null, getAudioLibrary: () => null,
  });
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const r = await h2['ace:config']({}, { cli: ' C:/acemusic.exe ', models: 'D:/M', out: '', endpoint: 'http://127.0.0.1:23770', evil: 'x' });
  assert.equal(r.ok, true);
  assert.equal(written.theme, 'fufu');
  assert.equal(written['ace.cli'], 'C:/acemusic.exe');
  assert.equal(written['ace.models'], 'D:/M');
  assert.equal(written['ace.endpoint'], 'http://127.0.0.1:23770');
  assert.equal('ace.evil' in written, false);
  assert.ok(settings());
  assert.ok(handlers['ace:status']);
});
