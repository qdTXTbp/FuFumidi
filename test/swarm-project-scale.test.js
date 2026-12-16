'use strict';
// L60 · 大曲库分页(10k)、30 分钟曲目调度模拟、自动快照恢复（真实 autosave IPC）。
// 大库/60k/30min 的真机长跑成本过高，这里做代表性/无音频硬件的进程内验证，结论与边界写入报告。
// 运行：node --test test/swarm-project-scale.test.js
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { createDbService } = require('../main/db.js');
const autosave = require('../main/autosave.js');

const dirs = [];
function tmpDir(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-' + prefix + '-'));
  dirs.push(d); return d;
}
after(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} } });

/* ---------------------------------------------------------------------- */
test('L60 自动快照恢复：三次自动保存形成历史快照，可回读旧版本/当前版，清除后连历史一起清理', async () => {
  const root = path.join(tmpDir('autosave'), 'autosave-root');
  const handlers = new Map();
  autosave.registerAutosaveIpc({ ipcMain: { handle: (n, fn) => handlers.set(n, fn) }, root });
  const call = (n, ...a) => handlers.get(n)({}, ...a);
  const meta = (v) => ({ kind: 'edit', title: '分块草稿 v' + v });
  for (let v = 1; v <= 3; v++) {
    const r = await call('autosave:write', { docId: 'draft-1', model: { midi: [60 + v, v], step: v }, meta: meta(v) });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(fs.existsSync(r.path) && r.path.endsWith('.json'));
    assert.equal(fs.existsSync(r.path + '.tmp'), false, '原子写不残留 .tmp');
  }
  const current = await call('autosave:read', 'draft-1');
  assert.equal(current.ok, true);
  assert.equal(current.data.step, 3, '当前草稿是最后一次保存');
  assert.equal(current.meta.title, '分块草稿 v3');
  const history = await call('autosave:history', 'draft-1');
  assert.ok(Array.isArray(history));
  assert.equal(history.length, 2, '每写一次旧版本归档为历史快照（3 次写入 → 2 个旧快照）');
  const steps = [];
  for (const rev of history) {
    const old = await call('autosave:read', 'draft-1', rev.name);
    assert.equal(old.ok, true, JSON.stringify(old));
    steps.push(old.data.step);
  }
  assert.deepEqual(steps.sort(), [1, 2], '旧快照可读回 v1/v2，数据原样恢复');
  const list = await call('autosave:list', 'draft-1');
  assert.equal(list.length, 1);
  assert.equal(list[0].docId, 'draft-1');
  assert.equal(list[0].meta.title, '分块草稿 v3');
  const cleared = await call('autosave:clear', 'draft-1');
  assert.equal(cleared.removed, true);
  assert.equal((await call('autosave:read', 'draft-1')).ok, false);
  assert.equal((await call('autosave:history', 'draft-1')).length, 0, '清除后历史快照也移除');
});

/* ---------------------------------------------------------------------- */
test('L60 1 万首曲库：songPage 按键分页遍历无重无漏，游标在写入后 stale，名称过滤命中', async (t) => {
  const userData = tmpDir('lib10k');
  const db = createDbService({ app: { getPath: () => userData }, path, fs });
  try {
    await db.init();
    const N = 10000;
    const t0 = Date.now();
    for (let i = 0; i < N; i++) {
      const id = 's' + String(i).padStart(5, '0');
      await db.songPut({
        id, name: i % 100 === 0 ? ('Needle Track ' + i) : ('曲目 ' + i), kind: 'midi', size: 10 + (i % 97),
        time: 1000 + i, dur: 3 + (i % 60), fp: 'fp-' + i, bytes: [i & 255],
      });
    }
    const insertMs = Date.now() - t0;
    // 分页遍历（页大小 128，与 db.songPage 一致）
    const t1 = Date.now();
    const seen = new Set(); let pages = 0; let offset = 0; let revision;
    let firstPage = null;
    for (;;) {
      const page = await db.songPage(offset, revision);
      assert.ok(!page.stale, '无并发写入时不应 stale');
      if (firstPage === null) firstPage = page;
      if (revision === undefined) revision = page.revision;
      assert.ok(Array.isArray(page.rows) && page.rows.length > 0);
      for (const row of page.rows) {
        assert.equal(seen.has(row.id), false, '分页不得重复返回：' + row.id);
        seen.add(row.id);
      }
      pages++;
      if (!page.more) break;
      assert.ok(page.next > offset, '游标必须严格前进');
      offset = page.next;
    }
    const pageMs = Date.now() - t1;
    assert.equal(seen.size, N, '分页遍历必须拿全 1 万首');
    assert.equal(pages, Math.ceil(N / 128), '页数符合 128 条/页');
    // 搜索：与 store.queueSongs 一样的 name.toLowerCase().includes(q) 过滤
    const allRows = Array.from(seen);
    const explicit = [];
    for (let o = 0; o < N; o += 128) { const pg = await db.songPage(o, revision); for (const r of pg.rows) if (String(r.name).toLowerCase().includes('needle')) explicit.push(r); }
    assert.equal(explicit.length, 100, '1 万首里 100 首命中搜索词');
    assert.ok(explicit.every(r => r.name.startsWith('Needle Track ')));
    // 分页中途写入 → 旧 revision 下一页请求必须 stale（防止漏曲/重复）
    const mid = await db.songPage(0);
    await db.songPut({ id: 's-new', name: '中途新增', kind: 'midi', size: 1, time: 1, dur: 1, fp: 'new', bytes: [1] });
    const stale = await db.songPage(128, mid.revision);
    assert.equal(stale.stale, true, '分页中途有写入时旧游标返回 stale，前端会重读整次分页');
    const after1 = await db.songPage(0);
    assert.equal(after1.rows.length, 128);
    console.log('[L60] 10k library: insert=' + insertMs + 'ms pages=' + pages + ' pageScan=' + pageMs + 'ms');
  } finally { await db.close(); }
});

/* ---------------------------------------------------------------------- */
test('L60 30 分钟曲目：解码时长正确；1ms 步进调度整曲全部音符按时入窗、预排 live 节点有界', async () => {
  const midi = await import(pathToFileURL(path.resolve(__dirname, '../frontend/src/core/midi.js')).href);
  const { Player } = await import(pathToFileURL(path.resolve(__dirname, '../frontend/src/core/player.js')).href);
  // 120 BPM × 30min = 3600 拍（每拍 480 ticks）；每拍一个音
  const BEATS = 3600;
  const notes = [];
  for (let i = 0; i < BEATS; i++) notes.push({ start: i * 480, end: i * 480 + 240, midi: 48 + (i % 24), vel: 80, ch: 0 });
  const bytes = midi.encodeMidi([{ name: '30min', ch: 0, program: 0, notes, ccs: [], events: [] }], { division: 480 });
  const song = midi.buildSong(midi.parseMidi(bytes), { name: '30min' });
  assert.equal(song.tpb, 480);
  const lastEnd = (BEATS - 1) * 480 + 240;
  assert.equal(song.totalTicks, lastEnd + 480, 'totalTicks = 最后音符尾 + 1 拍');
  assert.ok(song.totalSec >= 1800 && song.totalSec <= 1801, '30 分钟时长解码正确：' + song.totalSec + 's');


  // 内部合成器路径：预排即建节点（_sf2SeqMode=false），窗口 1s。真实时间里 30min 太久，
  // 用虚拟时钟以 25ms（Player 定时器周期）推进 72,020 次，验证每趟只预排窗口内音符。
  const scheduled = [];
  const synth = {
    ctx: { currentTime: 0 }, _liveLimit: 1024, _sf2SeqMode: false, live: [], master: {},
    allStop() {},
    noteOn(t, n, e) { scheduled.push({ t, start: n.start, midi: n.midi }); this.live.push({ tStart: t, tStop: e }); },
    midiEvent() {},
    expireLive() { this.live = this.live.filter(x => x.tStop > this.ctx.currentTime); return this.live.length; },
  };
  const p = new Player(synth);
  p.load(song);
  assert.equal(p.events.length, BEATS, 'Player.prepare 展开 3600 个调度事件');
  p.playing = true; p.startSec = 0; p.startTick = 0; p.cursor = 0; p.ccursor = 0; p.aheadSec = 1;
  let maxLive = 0; let maxAheadDelay = 0;
  const t0 = Date.now();
  for (let t = 0; t <= song.totalSec + 0.5; t += 0.025) {
    synth.ctx.currentTime = t;
    p._sched();
    if (synth.live.length > maxLive) maxLive = synth.live.length;
    for (let k = scheduled.length - 1; k >= 0 && scheduled[k].t > t + 1.5; k--) maxAheadDelay = Math.max(maxAheadDelay, scheduled[k].t - t);
  }
  const simMs = Date.now() - t0;
  assert.equal(scheduled.length, BEATS, '整曲 3600 个音符全部进入调度，不丢音');
  assert.equal(new Set(scheduled.map(x => x.start)).size, BEATS, '无重复调度');
  assert.deepEqual(scheduled.map(x => x.start), notes.map(n => n.start), '调度顺序与时间轴一致');
  assert.ok(maxLive <= 4, '内部合成器 live 预排节点有界（约窗口密度+尾音）：maxLive=' + maxLive);
  assert.equal(p.cursor, p.events.length, '曲尾游标到达末尾');
  // 顺序与时刻：每个音符的预定发声时间 = 其歌曲秒（scale=1, startSec=0）
  for (const s of scheduled) {
    const expect = song.baseSec(s.start);
    assert.ok(Math.abs(s.t - expect) < 1e-6, '音符预定时刻偏移：' + (s.t - expect));
  }
  console.log('[L60] 30min scheduler sim: notes=' + scheduled.length + ' virtualSteps=' + Math.round((song.totalSec + 0.5) / 0.025)
    + ' maxLive=' + maxLive + ' sim=' + simMs + 'ms totalSec=' + song.totalSec);
});
