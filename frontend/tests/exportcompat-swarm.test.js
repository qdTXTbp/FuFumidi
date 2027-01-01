// SWARM 导出兼容性验证（7.0 验证清单 L83–L85）
// 覆盖：DAWproject 音符/初始速度/初始拍号/标记回读与省略项；分轨 ZIP 转码/回读/校验；
//       视频 MP4 轨道时长与主进程封装（裸 H.264 copy / WebM→libx264 回退）；乐谱系统打印 IPC（模拟窗口）。
// 真实 ffmpeg 用例只在找到随包 Python + imageio_ffmpeg 时运行，否则明确 skip（不伪造通过）。
// 本文件只读现有实现，不改产品代码；发现的文档/实现口径差异记录在
//   _artifacts/transfer-700/swarm-exportcompat-report.md 。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip');

// 必须在 require main/* 之前设置：隔离数据根；目录名故意带中文与空格，顺带验证 Windows 路径编码。
const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-数据 根-'));
process.env.FUFUMIDI_E2E = '1';
process.env.FUFUMIDI_E2E_DATA_ROOT = DATA_ROOT;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-out-'));
const VIDIR = path.join(WORK, 'video');
fs.mkdirSync(VIDIR, { recursive: true });
after(() => {
  for (const dir of [DATA_ROOT, WORK]) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* 清理失败不影响结果 */ } }
});

const { parsePyJson } = require('../../main/py-util.js');
const { registerExportIpc } = require('../../main/export.js');
const { registerVideoIpc } = require('../../main/video.js');
const { registerScoreIpc } = require('../../main/score.js');
const { registerDawprojectIpc } = require('../../main/dawproject.js');
const { verifyVideoTiming } = require('../../main/video-timing.js');
const { writeVerifiedZip } = require('../../main/export-archive.js');
const { encodeWav, decodeWavHeader } = await import('../src/core/export_audio.js');
const { encodeMidi, parseMidi, buildSong } = await import('../src/core/midi.js');
const daw = await import('../src/core/dawproject.js');

// ---------- 真实 ffmpeg（随包 resources/python + imageio_ffmpeg） ----------
function findTools() {
  const candidates = [
    process.env.FUFUMIDI_SWARM_PYTHON,
    path.join(ROOT, 'resources', 'python', 'python.exe'),
  ].filter(Boolean);
  for (const python of candidates) {
    if (!fs.existsSync(python)) continue;
    try {
      const r = spawnSync(python, ['-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'], { encoding: 'utf8', timeout: 30000, windowsHide: true });
      const ffmpeg = String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop();
      if (r.status === 0 && ffmpeg && fs.existsSync(ffmpeg)) return { python, ffmpeg };
    } catch (e) { /* 试下一个 */ }
  }
  return null;
}
const TOOLS = findTools();
const SKIP_REAL = TOOLS ? false : '未找到随包 Python/imageio_ffmpeg（可选真实转码用例跳过）';
async function runEngineInline(code) {
  const r = spawnSync(TOOLS.python, ['-c', code], { encoding: 'utf8', timeout: 180000, windowsHide: true });
  return { ok: r.status === 0, out: r.stdout || '', err: r.stderr || '' };
}
function ffmpeg(args) {
  const r = spawnSync(TOOLS.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', ...args], { encoding: 'utf8', timeout: 180000, windowsHide: true });
  assert.equal(r.status, 0, 'ffmpeg 失败：' + String(r.stderr || '').slice(0, 600));
  return r;
}
function registerFakeIpc(register, deps) {
  const handlers = new Map();
  register({ ...deps, ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) } });
  return (channel, payload) => {
    const fn = handlers.get(channel);
    assert.ok(fn, '未注册 IPC：' + channel);
    return fn({ sender: { send() {} } }, payload);
  };
}

// ---------- 代表工程（真实 encodeMidi → parseMidi → buildSong 链路） ----------
function buildRepresentativeSong() {
  const tracks = [
    { name: 'Lead & <主唱>', ch: 0, program: 0,
      notes: [
        { start: 0, end: 480, midi: 60, vel: 100, ch: 0 },
        { start: 480, end: 960, midi: 64, vel: 80, ch: 0 },
        { start: 960, end: 1440, midi: 67, vel: 127, ch: 0 },
      ],
      ccs: [{ tick: 0, cc: 7, val: 100 }],
      events: [
        { tick: 0, type: 'marker', text: 'Intro' },
        { tick: 960, type: 'marker', text: '副歌 <B>' },
        { tick: 120, type: 'lyric', text: 'LYRIC-SWARM' },
        { tick: 240, type: 'bend', val: 4000 },
        { tick: 240, type: 'cc', cc: 11, val: 64 },
      ] },
    { name: 'Chords 和弦', ch: 1, program: 48,
      notes: [
        { start: 0, end: 1920, midi: 48, vel: 70, ch: 1 },
        { start: 0, end: 1920, midi: 52, vel: 70, ch: 1 },
        { start: 0, end: 1920, midi: 55, vel: 70, ch: 1 },
        { start: 240, end: 720, midi: 64, vel: 90, ch: 2 },
      ],
      ccs: [], events: [] },
    { name: 'Empty', ch: 3, notes: [], ccs: [], events: [] },
  ];
  const bytes = encodeMidi(tracks, {
    division: 480,
    tempoMap: [{ tick: 0, us: 500000 }, { tick: 960, us: 428571 }],
    sigMap: [{ tick: 0, num: 4, den: 4 }, { tick: 960, num: 3, den: 4 }],
  });
  const song = buildSong(parseMidi(new Uint8Array(bytes)), { name: 'SWARM 代表工程 <&>' });
  song.artist = 'Tester';
  song.album = 'Unit';
  song.tracks[0].color = '#a2eabf';
  song.tracks[1].color = '#123456';
  return song;
}
const round6 = (x) => Math.round(Number(x) * 1e6) / 1e6;

// =====================================================================================
// L83 · DAWproject
// =====================================================================================
test('SWARM DAWproject：代表工程导出前后逐轨逐音符、初始 BPM/拍号、标记一致', () => {
  const song = buildRepresentativeSong();
  assert.equal(song.tpb, 480);
  assert.equal(song.tempoMap.length, 2, '源码确实有后续变速 140 BPM');
  assert.ok(Math.abs(60e6 / song.tempoMap[1].us - 140) < 0.01);
  assert.equal(song.sigMap.length, 2, '源码确实有后续拍号 3/4');
  assert.equal(song.sigMap[1].num, 3);
  const sourceTracks = song.tracks.filter((tr) => tr.notes && tr.notes.length);
  assert.equal(sourceTracks.length, 2, '无音符空轨不进入导出');
  const model = daw.songToDawprojectModel(song, { title: song.name, artist: song.artist, album: song.album });
  assert.equal(model.bpm, 120);
  assert.deepEqual(model.timeSignature, { numerator: 4, denominator: 4 });
  assert.equal(model.durationBeats, song.totalTicks / song.tpb);
  assert.deepEqual(model.markers, [{ time: 0, name: 'Intro' }, { time: 2, name: '副歌 <B>' }]);
  assert.equal(model.tracks.length, sourceTracks.length);
  sourceTracks.forEach((tr, i) => {
    const mt = model.tracks[i];
    assert.equal(mt.name, tr.name);
    assert.equal(mt.notes.length, tr.notes.length);
    tr.notes.forEach((n, k) => {
      assert.deepEqual(mt.notes[k], {
        start: round6(n.start / 480), duration: round6(Math.max(1, n.end - n.start) / 480),
        key: n.midi, vel: round6((n.vel == null ? 80 : n.vel) / 127), ch: n.ch,
      });
    });
  });
  const { files } = daw.makeDawprojectFiles(model, { appVersion: '7.0.0' });
  assert.deepEqual(files.map((f) => f.name), ['project.xml', 'metadata.xml']);
  const xml = files[0].data;
  assert.equal(daw.verifyDawproject(song, model, xml), true, '导出前 verifyDawproject 必须通过');
  const back = daw.parseProjectXml(xml);
  assert.equal(back.ok, true);
  assert.equal(back.version, '1.0');
  assert.deepEqual(back.application, { name: 'FuFumidi', version: '7.0.0' });
  assert.equal(back.bpm, 120);
  assert.deepEqual(back.timeSignature, { numerator: 4, denominator: 4 });
  assert.equal(back.tracks.length, sourceTracks.length);
  assert.deepEqual(back.markers, model.markers);
  for (let i = 0; i < model.tracks.length; i++) {
    assert.equal(back.tracks[i].name, model.tracks[i].name);
    assert.deepEqual(
      back.tracks[i].notes.map((n) => [n.key, n.start, n.duration, n.vel, n.ch]),
      model.tracks[i].notes.map((n) => [n.key, n.start, n.duration, n.vel, n.ch]),
    );
  }
  // 省略项实测：只写初始速度/拍号；后续变速、拍号变化、歌词、CC、弯音均不写入。
  assert.equal((xml.match(/<Tempo\b/g) || []).length, 1, '仅一个 Tempo');
  assert.equal((xml.match(/<TimeSignature\b/g) || []).length, 1, '仅一个 TimeSignature');
  assert.match(xml, /<Tempo[^>]*value="120"/);
  assert.match(xml, /<TimeSignature[^>]*numerator="4" denominator="4"/);
  assert.ok(!xml.includes('value="140'), '后续 140 BPM 被省略');
  assert.ok(!xml.includes('numerator="3"'), '后续 3/4 被省略');
  assert.ok(!xml.includes('LYRIC-SWARM') && !/<Lyric/i.test(xml), '歌词事件被省略');
  assert.ok(!/<Controller|Automation|<Points|Bend/i.test(xml), '控制器/弯音/自动化被省略');
  assert.ok(!/program/i.test(xml), '音色 program 当前也不写入（未列在能力表省略项，建议补列）');
  assert.match(files[1].data, /<Title>SWARM 代表工程 &lt;&amp;&gt;<\/Title>/);
  assert.match(files[1].data, /<Artist>Tester<\/Artist>/);
  assert.match(files[1].data, /<Album>Unit<\/Album>/);
});

test('SWARM DAWproject：界面调用传 colors → XML 写入轨道颜色；混音台状态不写入，Channel 恒为默认值', () => {
  const song = buildRepresentativeSong();
  const view = fs.readFileSync(path.join(ROOT, 'frontend', 'src', 'views', 'ViewConvert.vue'), 'utf8');
  assert.match(view, /songToDawprojectModel\(s,\s*\{\s*title:\s*s\.name,\s*colors:\s*\(s\.tracks \|\| \[\]\)\.map\(\(t\) => t && t\.color\)\s*\}\)/,
    '界面调用必须把 s.tracks 的颜色传给 songToDawprojectModel');
  // 与界面调用同参：两条有音符轨的自定义颜色进入模型、XML 并可回读。
  const uiModel = daw.songToDawprojectModel(song, { title: song.name, colors: (song.tracks || []).map((t) => t && t.color) });
  assert.equal(uiModel.tracks[0].color, '#a2eabf');
  assert.equal(uiModel.tracks[1].color, '#123456');
  const uiXml = daw.buildProjectXml(uiModel, { appVersion: '7.0.0' });
  assert.ok(uiXml.includes('color="#a2eabf"'), 'UI 导出必须写入第一条轨的颜色');
  assert.ok(uiXml.includes('color="#123456"'), 'UI 导出必须写入第二条轨的颜色');
  const back = daw.parseProjectXml(uiXml);
  assert.equal(back.tracks[0].color, '#a2eabf');
  assert.equal(back.tracks[1].color, '#123456');
  // 混音字段：音轨音量/声像/静音在 XML 里是写死的默认值，不读取轨道字段，也不读取混音台状态。
  const xml = daw.buildProjectXml({
    bpm: 120,
    tracks: [{ name: 'T', volume: 0.2, pan: 0.1, mute: true, program: 40, notes: [{ start: 0, duration: 1, key: 60 }] }],
  });
  assert.match(xml, /<Mute value="false"/);
  assert.match(xml, /<Pan[^>]*value="0\.500000"/);
  assert.match(xml, /<Volume[^>]*value="1\.000000"/);
  assert.ok(!xml.includes('0.2') && !xml.includes('0.1'), '轨道混音字段未进入模型');
  assert.ok(!/program/i.test(xml), '功能表已声明：乐器 program 不写入 XML');
});

test('SWARM 导出能力表与界面提示：通道默认值、混音台状态与 program 音色如实列为未写入', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'export-compatibility.md'), 'utf8');
  const row = doc.split(/\r?\n/).find((l) => l.startsWith('| DAWproject |'));
  assert.ok(row, '能力表必须有 DAWproject 行');
  assert.ok(row.includes('颜色（仅 #RRGGBB）'), '能力表应写明颜色');
  assert.ok(row.includes('通道默认值'), '能力表应写明写入的是通道默认值');
  assert.ok(row.includes('混音台音量/声像/静音'), '混音台音量/声像/静音必须列入省略项');
  assert.ok(row.includes('program'), '乐器 program 音色必须列入省略项');
  assert.ok(!row.includes('音符轨音量/声像/静音'), '不得再声称导出了混音台音量/声像/静音');
  const ui = fs.readFileSync(path.join(ROOT, 'frontend', 'src', 'components', 'ExportCompatibility.vue'), 'utf8');
  assert.match(ui, /if \(props\.format === 'daw'\)/);
  assert.ok(ui.includes("items.push(t('混音台') + ' ' + t('音量') + '/' + t('声像') + '/' + t('静音') + ' → 1.0 / 0.5 / false')"), '界面未写入提示应说明混音台默认值');
  assert.ok(ui.includes('tracks.some(tr => tr && tr.program != null)'), '界面提示按轨道 program 情况展示');
  assert.ok(ui.includes("items.push(t('音色') + ' (program)')"), '界面未写入提示应列出 program 音色');
  const view = fs.readFileSync(path.join(ROOT, 'frontend', 'src', 'views', 'ViewConvert.vue'), 'utf8');
  assert.ok(view.includes('r.cleanupWarnings'), '音频导出成功但清理失败时界面应提示残留');
});

test('SWARM DAWproject ZIP：主进程 dawproject:export 回读 project.xml/metadata.xml 字节一致', async () => {
  const song = buildRepresentativeSong();
  const model = daw.songToDawprojectModel(song, { title: song.name });
  const { files } = daw.makeDawprojectFiles(model, { appVersion: '7.0.0' });
  const call = registerFakeIpc(registerDawprojectIpc, {
    dialog: { showSaveDialog: async () => ({ canceled: true }) },
    BrowserWindow: { getFocusedWindow: () => null },
    app: { getPath: () => WORK },
  });
  const target = path.join(WORK, 'swarm 代表工程.dawproject');
  const r = await call('dawproject:export', { files, suggestedName: 'swarm 代表工程.dawproject', filePath: target });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.files.slice().sort(), ['metadata.xml', 'project.xml']);
  assert.equal(fs.statSync(target).size, r.bytes);
  const zip = new AdmZip(target);
  assert.deepEqual(zip.getEntries().map((e) => e.entryName).sort(), ['metadata.xml', 'project.xml']);
  for (const f of files) assert.ok(zip.readFile(f.name).equals(Buffer.from(f.data, 'utf8')), f.name + ' 字节回读一致');
  // 无 project.xml 必须拒绝；非白名单文件不进入 ZIP
  const bad = await call('dawproject:export', { files: [{ name: 'metadata.xml', data: '<MetaData/>' }], filePath: path.join(WORK, 'bad.dawproject') });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /project\.xml/);
  assert.equal(fs.existsSync(path.join(WORK, 'bad.dawproject')), false);
  const t2 = path.join(WORK, 'filtered.dawproject');
  const r2 = await call('dawproject:export', { files: [{ name: 'project.xml', data: files[0].data }, { name: '../evil.txt', data: 'x' }], filePath: t2 });
  assert.equal(r2.ok, true);
  assert.deepEqual(new AdmZip(t2).getEntries().map((e) => e.entryName), ['project.xml']);
  // writeVerifiedZip 写出后 readback 一致（直接单测一次）
  const t3 = path.join(WORK, 'verified.zip');
  const sz = await writeVerifiedZip(t3, [{ name: 'a.bin', bytes: Buffer.from('abc') }]);
  assert.equal(sz, fs.statSync(t3).size);
  assert.equal(new AdmZip(t3).readFile('a.bin').toString(), 'abc');
});

// =====================================================================================
// L83 · 分轨 ZIP
// =====================================================================================
function wavTone(sampleRate, seconds, freq, amp, channels = 1) {
  const n = Math.round(sampleRate * seconds);
  const chans = Array.from({ length: channels }, (_, c) => {
    const a = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = amp * Math.sin(2 * Math.PI * freq * (c + 1) * i / sampleRate);
    return a;
  });
  return { chans, wav: Buffer.from(encodeWav(chans, sampleRate, { bitDepth: 16 })) };
}
function registerStemIpc() {
  return registerFakeIpc(registerExportIpc, {
    dialog: { showSaveDialog: async () => ({ canceled: true }) },
    app: { getVersion: () => '7.0.0-swarm' },
    path,
    center: null,
    runEngineInline: TOOLS ? runEngineInline : async () => ({ ok: false, out: '', err: 'no runtime' }),
    parsePyJson,
  });
}

test('SWARM 分轨 ZIP（WAV）：同名自动编号、非法字符清洗、逐字节回读、原子替换且无临时残留', async () => {
  const call = registerStemIpc();
  const dir = path.join(WORK, 'wavzip');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, 'swarm_stems.zip');
  fs.writeFileSync(target, 'OLD-ZIP');
  const w1 = wavTone(8000, 0.08, 440, 0.2).wav;
  const w2 = wavTone(8000, 0.11, 550, 0.3).wav;
  const w3 = wavTone(8000, 0.13, 660, 0.25).wav;
  const r = await call('export:stems-zip', {
    files: [
      { format: 'wav24', name: '曲 - Lead_stem.wav', bytes: w1 },
      { format: 'wav24', name: '曲 - Lead_stem.wav', bytes: w2 },
      { format: 'wav24', name: 'a:b*c?.wav', bytes: w3 },
    ],
    suggestedName: 'swarm_stems.zip', targetPath: target,
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.count, 3);
  assert.equal(r.bytes, fs.statSync(target).size);
  const zip = new AdmZip(target);
  const names = zip.getEntries().map((e) => e.entryName).sort();
  assert.deepEqual(names, ['a_b_c_.wav', '曲 - Lead_stem (2).wav', '曲 - Lead_stem.wav'].sort());
  const byName = Object.fromEntries(zip.getEntries().map((e) => [e.entryName, zip.readFile(e)]));
  assert.ok(byName['曲 - Lead_stem.wav'].equals(w1), '同名第一条内容保持');
  assert.ok(byName['曲 - Lead_stem (2).wav'].equals(w2), '同名第二条自动编号且互不覆盖');
  assert.ok(byName['a_b_c_.wav'].equals(w3));
  for (const [name, buf] of Object.entries(byName)) {
    const h = decodeWavHeader(new Uint8Array(buf));
    assert.ok(h && h.bits === 16 && h.sampleRate === 8000 && h.channels === 1, name + ' WAV 头可回读');
  }
  assert.deepEqual(fs.readdirSync(dir).filter((x) => x !== 'swarm_stems.zip'), [], '无 .tmp/隐藏残留');
});

const STEM_FORMATS = [
  { format: 'mp3', ext: 'mp3', magic: (b) => b.subarray(0, 3).toString('latin1') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) },
  { format: 'flac', ext: 'flac', magic: (b) => b.subarray(0, 4).toString('latin1') === 'fLaC' },
  { format: 'ogg', ext: 'ogg', magic: (b) => b.subarray(0, 4).toString('latin1') === 'OggS' },
];
function correlate(a, b, lag) {
  let xy = 0, aa = 0, bb = 0;
  const start = Math.max(0, -lag), end = Math.min(a.length, b.length - lag);
  for (let i = start; i < end; i++) { const x = a[i + lag], y = b[i]; xy += x * y; aa += x * x; bb += y * y; }
  return xy / Math.sqrt(aa * bb);
}
function rmsOf(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * a[i]; return Math.sqrt(s / a.length); }
for (const spec of STEM_FORMATS) {
  test('SWARM 分轨 ZIP 真实转码回读：' + spec.format + '（母版 WAV→ffmpeg→ZIP→解码对比）', { skip: SKIP_REAL }, async () => {
    const call = registerStemIpc();
    const dir = path.join(WORK, 'zip-' + spec.format);
    fs.mkdirSync(dir, { recursive: true });
    const sr = 44100, sec = 0.4, n = Math.round(sr * sec);
    const L = new Float32Array(n), R = new Float32Array(n);
    for (let i = 0; i < n; i++) { L[i] = 0.30 * Math.sin(2 * Math.PI * 440 * i / sr); R[i] = 0.20 * Math.sin(2 * Math.PI * 660 * i / sr); }
    const wav = Buffer.from(encodeWav([L, R], sr, { bitDepth: 24 }));
    assert.ok(decodeWavHeader(new Uint8Array(wav)).bits === 24);
    const target = path.join(dir, '曲 - Lead_stem.' + spec.ext + '.zip');
    const r = await call('export:stems-zip', {
      files: [{ format: spec.format, name: '曲 - Lead_stem.' + spec.ext, bytes: wav }],
      suggestedName: '曲 - 分轨.zip', targetPath: target,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.count, 1);
    const zip = new AdmZip(target);
    const entries = zip.getEntries();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].entryName, '曲 - Lead_stem.' + spec.ext, '扩展名与实际格式一致（不是伪装成 .wav）');
    const data = zip.readFile(entries[0]);
    assert.ok(spec.magic(data), spec.format + ' 魔数不匹配：' + data.subarray(0, 8).toString('hex'));
    assert.ok(data.length > 1000 && data.length < wav.length, '转码产物应小于 WAV 母版');
    // 独立 Python zipfile 的 CRC 校验（不复用写入方 AdmZip）
    const zr = spawnSync(TOOLS.python, ['-c', 'import json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({"bad":z.testzip(),"names":z.namelist()}))', target], { encoding: 'utf8', timeout: 30000, windowsHide: true });
    assert.equal(zr.status, 0, zr.stderr);
    const zj = JSON.parse(zr.stdout);
    assert.equal(zj.bad, null, 'ZIP CRC 校验失败');
    assert.deepEqual(zj.names, ['曲 - Lead_stem.' + spec.ext]);
    // ffmpeg 解码回 PCM，核对时长/两声道 RMS/与原波形相关度（独立回读）
    const entryPath = path.join(dir, 'entry.' + spec.ext);
    fs.writeFileSync(entryPath, data);
    const dec = spawnSync(TOOLS.ffmpeg, ['-v', 'error', '-i', entryPath, '-f', 's16le', '-acodec', 'pcm_s16le', '-ac', '2', '-ar', String(sr), '-'], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 60000, windowsHide: true });
    assert.equal(dec.status, 0, 'ffmpeg 解码失败：' + String(dec.stderr && dec.stderr.toString()).slice(0, 400));
    const pcm = dec.stdout;
    const frames = Math.floor(pcm.length / 4);
    assert.ok(Math.abs(frames / sr - sec) < 0.02, '解码时长偏差过大：' + (frames / sr) + 's');
    const dl = new Float32Array(frames), dr = new Float32Array(frames);
    for (let i = 0; i < frames; i++) { dl[i] = pcm.readInt16LE(i * 4) / 32768; dr[i] = pcm.readInt16LE(i * 4 + 2) / 32768; }
    assert.ok(Math.abs(rmsOf(dl) - 0.30 / Math.SQRT2) < 0.02, '左声道 RMS 偏差过大：' + rmsOf(dl));
    assert.ok(Math.abs(rmsOf(dr) - 0.20 / Math.SQRT2) < 0.02, '右声道 RMS 偏差过大：' + rmsOf(dr));
    let bestL = -1, bestR = -1;
    for (let lag = -1500; lag <= 1500; lag += 2) {
      const cl = correlate(dl, L, lag); if (cl > bestL) bestL = cl;
      const cr = correlate(dr, R, lag); if (cr > bestR) bestR = cr;
    }
    assert.ok(bestL > 0.98, '左声道与原波形相关度过低：' + bestL.toFixed(4));
    assert.ok(bestR > 0.98, '右声道与原波形相关度过低：' + bestR.toFixed(4));
    assert.deepEqual(fs.readdirSync(dir).filter((x) => x.startsWith('.')), [], '无隐藏临时残留');
    const encTmp = path.join(DATA_ROOT, 'temp', 'fufumidi-audio-encode');
    assert.deepEqual(fs.existsSync(encTmp) ? fs.readdirSync(encTmp) : [], [], 'encodeAudio 临时 WAV/产物应已清理');
  });
}

test('SWARM 分轨 ZIP 转码失败：不发布目标、旧目标原样保留、无临时残留', { skip: SKIP_REAL }, async () => {
  const call = registerStemIpc();
  const dir = path.join(WORK, 'zip-fail');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, 'old-target.zip');
  fs.writeFileSync(target, 'OLD-ZIP-SENTINEL');
  const r = await call('export:stems-zip', { files: [{ format: 'mp3', name: 'bad.mp3', bytes: Buffer.from('not-a-wav-file') }], suggestedName: 'bad.zip', targetPath: target });
  assert.equal(r.ok, false);
  assert.match(String(r.error), /bad\.mp3|转码|Invalid|Error/i);
  assert.equal(fs.readFileSync(target, 'utf8'), 'OLD-ZIP-SENTINEL', '失败时旧目标保持不动');
  assert.deepEqual(fs.readdirSync(dir).filter((x) => x.startsWith('.')), []);
  const fresh = path.join(dir, 'fresh-target.zip');
  const r2 = await call('export:stems-zip', { files: [{ format: 'flac', name: 'bad.flac', bytes: Buffer.from('still-not-wav') }], suggestedName: 'bad.zip', targetPath: fresh });
  assert.equal(r2.ok, false);
  assert.equal(fs.existsSync(fresh), false, '失败时不产生新目标文件');
  const encTmp = path.join(DATA_ROOT, 'temp', 'fufumidi-audio-encode');
  assert.deepEqual(fs.existsSync(encTmp) ? fs.readdirSync(encTmp) : [], []);
});

// =====================================================================================
// L84 · 视频时间轴 / MP4 轨道时长 / 主进程封装路径
// =====================================================================================
function makeRawFrames(count, w = 160, h = 90) {
  const per = w * h * 3;
  const buf = Buffer.alloc(per * count);
  for (let f = 0; f < count; f++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = f * per + (y * w + x) * 3;
    buf[i] = (x * 255 / w) | 0; buf[i + 1] = (y * 255 / h) | 0; buf[i + 2] = (f * 8) % 256;
  }
  return buf;
}
test('视频分片按视图边界追加，取消后拒绝迟到的分片且不留临时文件', async () => {
  const call = registerVideoFake();
  const { ok, id, path: temp } = await call('video:exportBegin', { container: 'h264' });
  assert.equal(ok, true);
  const bytes = Uint8Array.of(99, 4, 5, 6, 7, 98);
  const first = await call('video:exportWrite', { id, data: bytes.subarray(1, 3) });
  const next = await call('video:exportWrite', { id, data: new DataView(bytes.buffer, 3, 2) });
  assert.equal(first.bytes, 2);
  assert.equal(next.bytes, 4);
  assert.deepEqual([...fs.readFileSync(temp)], [4, 5, 6, 7]);
  assert.equal((await call('video:exportAbort', { id })).ok, true);
  assert.equal((await call('video:exportWrite', { id, data: bytes })).error, 'stream-not-found');
  assert.equal(fs.existsSync(temp), false);
});

test('视频进度以编码时间为准，分片和迟到回调不能让任务中心倒退', async () => {
  const seen = [];
  const call = registerVideoFake({
    register: () => ({progress(value) { seen.push(Math.round(value*100)); }}),
    markCanceled() {},
  });
  const begin = await call('video:exportBegin',{container:'h264',estimatedBytes:64*1024*1024});
  assert.equal(begin.frameProgress,true);
  const id = begin.id;
  try {
    const update = percent => call('video:exportWrite',{id,data:null,percent});
    assert.equal((await update(20)).bytes,0);
    for (const invalid of [-1, 101, 100, NaN, 20.1, '40']) {
      assert.equal((await update(invalid)).ok, false);
    }
    await update(56);
    await update(40);
    assert.equal((await call('video:exportWrite',{id,data:Uint8Array.of(1,2,3)})).bytes,3);
    await update(97);
    assert.deepEqual(seen,[20,56,56,97]);
    assert.deepEqual([...fs.readFileSync(begin.path)],[1,2,3]);
  } finally {
    await call('video:exportAbort',{id});
  }
  assert.ok(!fs.existsSync(begin.path));
  assert.equal((await call('video:exportWrite',{id,data:null,percent:99})).ok,false);
});

function registerVideoFake(taskCenter) {
  return registerFakeIpc(registerVideoIpc, {
    taskCenter,
    dialog: { showSaveDialog: async () => ({ canceled: true }) },
    BrowserWindow: { fromWebContents: () => null },
    app: { getPath: () => WORK },
    path, fs, runEngineInline, parsePyJson,
  });
}

test('SWARM 视频时间轴：真实 ffmpeg MP4（H.264+AAC/faststart）轨道起点终点与时长核对', { skip: SKIP_REAL }, () => {
  const raw = path.join(VIDIR, 'vf-36.rgb');
  fs.writeFileSync(raw, makeRawFrames(36));
  const wavPath = path.join(VIDIR, 'vf-1.2.wav');
  fs.writeFileSync(wavPath, wavTone(44100, 1.2, 440, 0.2).wav);
  const mp4 = path.join(VIDIR, 'vf-real.mp4');
  ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '160x90', '-r', '30', '-i', raw, '-i', wavPath,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k',
    '-t', '1.2', '-movflags', '+faststart', mp4]);
  const t = verifyVideoTiming(mp4, { audio: true, duration: 1.2, fps: 30 });
  assert.equal(t.bytes, fs.statSync(mp4).size);
  assert.ok(Math.abs(t.tracks.vide.start) < 0.05 && Math.abs(t.tracks.vide.end - 1.2) < 0.05, JSON.stringify(t.tracks));
  assert.ok(Math.abs(t.tracks.soun.start) < 0.05 && Math.abs(t.tracks.soun.end - 1.2) < 0.05, JSON.stringify(t.tracks));
  // 无音轨 MP4：audio:false 通过；要求音轨时必须报错
  const noAudio = path.join(VIDIR, 'vf-noaudio.mp4');
  ffmpeg(['-i', mp4, '-an', '-c:v', 'copy', noAudio]);
  const t2 = verifyVideoTiming(noAudio, { audio: false, duration: 1.2, fps: 30 });
  assert.equal(t2.tracks.soun, undefined);
  assert.throws(() => verifyVideoTiming(noAudio, { audio: true, duration: 1.2, fps: 30 }), /MP4 轨道信息无效/);
  // 目标时长不符 / 截断文件 → 必须抛出（不静默接受）
  assert.throws(() => verifyVideoTiming(mp4, { audio: true, duration: 3, fps: 30 }), /视频轨道时间偏差过大/);
  const trunc = path.join(VIDIR, 'vf-trunc.mp4');
  const all = fs.readFileSync(mp4);
  fs.writeFileSync(trunc, all.subarray(0, Math.floor(all.length / 2)));
  assert.throws(() => verifyVideoTiming(trunc, { audio: true, duration: 1.2, fps: 30 }));
});

test('SWARM 视频封装：裸 H.264 流 stream copy + WAV→AAC，真实 ffmpeg 封装/轨道校验/临时清理', { skip: SKIP_REAL }, async () => {
  const call = registerVideoFake();
  const rawPath = path.join(VIDIR, 'v-raw.rgb');
  fs.writeFileSync(rawPath, makeRawFrames(30));
  const h264 = path.join(VIDIR, 'v-raw.h264');
  ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '160x90', '-r', '30', '-i', rawPath, '-frames:v', '30',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '30', '-f', 'h264', h264]);
  const tone = wavTone(44100, 1.0, 440, 0.2).wav;
  const padded = new Uint8Array(tone.length + 16);
  padded.set(tone, 8);
  const wav = padded.subarray(8, 8 + tone.length);
  const out = path.join(VIDIR, 'copy-out.mp4');
  const begin = await call('video:exportBegin', { container: 'h264' });
  assert.equal(begin.ok, true); assert.equal(begin.container, 'h264');
  const w = await call('video:exportWrite', { id: begin.id, data: fs.readFileSync(h264) });
  assert.equal(w.ok, true); assert.equal(w.bytes, fs.statSync(h264).size);
  const e = await call('video:exportEnd', { id: begin.id, fps: 30, duration: 1.0, audio: wav, targetPath: out, name: 'swarm <测试> 名字' });
  assert.equal(e.ok, true, JSON.stringify(e)); assert.equal(e.copy, true);
  assert.equal(fs.statSync(out).size, e.bytes);
  assert.ok(Math.abs(e.tracks.vide.start) < 0.05 && Math.abs(e.tracks.vide.end - 1.0) < 0.05, JSON.stringify(e.tracks));
  assert.ok(Math.abs(e.tracks.soun.start) < 0.05 && Math.abs(e.tracks.soun.end - 1.0) < 0.05, JSON.stringify(e.tracks));
  assert.equal(verifyVideoTiming(out, { audio: true, duration: 1.0, fps: 30 }).tracks.vide.end, 1);
  const dec = spawnSync(TOOLS.ffmpeg, ['-v', 'error', '-i', out, '-f', 'null', '-'], { encoding: 'utf8', timeout: 60000, windowsHide: true });
  assert.equal(dec.status, 0, dec.stderr); assert.equal(String(dec.stderr || '').trim(), '');
  const vtmp = path.join(DATA_ROOT, 'temp', 'fufumidi-video');
  assert.deepEqual(fs.existsSync(vtmp) ? fs.readdirSync(vtmp) : [], [], '流式临时 H.264/WAV 应已清理');
  assert.deepEqual(fs.readdirSync(VIDIR).filter((x) => x.startsWith('.')), []);
  // 失败路径：目标时长与流不符时 verifyVideoTiming 拒绝 → 不发布目标、清理临时
  const outBad = path.join(VIDIR, 'copy-bad.mp4');
  const b2 = await call('video:exportBegin', { container: 'h264' });
  await call('video:exportWrite', { id: b2.id, data: fs.readFileSync(h264) });
  const e2 = await call('video:exportEnd', { id: b2.id, fps: 30, duration: 2.5, audio: wav, targetPath: outBad, name: 'bad' });
  assert.equal(e2.ok, false, JSON.stringify(e2));
  assert.equal(fs.existsSync(outBad), false, '校验失败不发布目标');
  assert.deepEqual(fs.existsSync(vtmp) ? fs.readdirSync(vtmp) : [], [], '失败后临时流也清理');
  assert.deepEqual(fs.readdirSync(VIDIR).filter((x) => x.startsWith('.')), []);
});

test('SWARM 视频封装回退：VP9+Opus WebM → libx264/AAC MP4（MediaRecorder 路径的主进程段）', { skip: SKIP_REAL }, async () => {
  const call = registerVideoFake();
  const rawPath = path.join(VIDIR, 'v-fb.rgb');
  fs.writeFileSync(rawPath, makeRawFrames(30));
  const wavPath = path.join(VIDIR, 'v-fb.wav');
  fs.writeFileSync(wavPath, wavTone(44100, 1.0, 440, 0.2).wav);
  const webm = path.join(VIDIR, 'fallback.webm');
  ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '160x90', '-r', '30', '-i', rawPath, '-i', wavPath, '-frames:v', '30',
    '-c:v', 'libvpx-vp9', '-b:v', '200k', '-g', '30', '-c:a', 'libopus', '-b:a', '48k', '-t', '1.0', webm]);
  const out = path.join(VIDIR, 'fallback.mp4');
  const b = await call('video:exportBegin', { container: 'webm' });
  assert.equal(b.ok, true); assert.equal(b.container, 'webm');
  const w = await call('video:exportWrite', { id: b.id, data: fs.readFileSync(webm) });
  assert.equal(w.ok, true);
  const e = await call('video:exportEnd', { id: b.id, fps: 24, duration: 1.0, audio: wavPath ? fs.readFileSync(wavPath) : null, targetPath: out, name: 'fallback' });
  assert.equal(e.ok, true, JSON.stringify(e)); assert.equal(e.copy, false);
  assert.ok(Math.abs(e.tracks.vide.end - 1.0) < 0.05 && Math.abs(e.tracks.soun.end - 1.0) < 0.05, JSON.stringify(e.tracks));
  assert.equal(verifyVideoTiming(out, { audio: true, duration: 1.0, fps: 24 }).tracks.vide.end, 1);
  // 输入 30 帧，用户要求 24 fps。按实际解码帧计数，不能只检查容器时长。
  const dec = spawnSync(TOOLS.ffmpeg, ['-v', 'error', '-i', out, '-map', '0:v', '-fps_mode', 'passthrough', '-f', 'framemd5', '-'], { encoding: 'utf8', timeout: 60000, windowsHide: true });
  assert.equal(dec.status, 0, dec.stderr); assert.equal(String(dec.stderr || '').trim(), '');
  assert.equal(dec.stdout.split('\n').filter(line => /^0,/.test(line)).length, 24);
  const vtmp = path.join(DATA_ROOT, 'temp', 'fufumidi-video');
  assert.deepEqual(fs.existsSync(vtmp) ? fs.readdirSync(vtmp) : [], []);
});

test('SWARM 视频 10 秒试听：源码静态契约（只核对边界与时长，未做界面播音实测）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'frontend', 'src', 'views', 'ViewConvert.vue'), 'utf8');
  assert.ok(src.includes('const full = Math.max(0, Number(song.value?.totalSec) || 0);'));
  assert.ok(src.includes('const end = Math.min(videoDuration.value, start + 10);'), '试听区间封顶 10 秒/曲尾');
  assert.ok(src.includes('startSec: start, endSec: end'), '试听音频只渲染所选 10 秒区间');
  assert.ok(src.includes('const duration = Math.min(buffer.duration, end - start);'), '播放节点时长不超过 10 秒');
  assert.ok(src.includes('node.start(origin, 0, duration);'));
  assert.ok(src.includes('previewTime.value = start + Math.min(duration, ctx.currentTime - origin);'), '预览时间同步音频时钟');
  assert.ok(src.includes('const tick = s.secToTick ? s.secToTick(time) : 0;'));
});

// =====================================================================================
// L84 · Windows 系统打印路径（IPC 层模拟窗口；真实系统打印对话框需有打印机/交互，未实测）
// =====================================================================================
const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
function makeFakeWindowClass() {
  const state = { created: [], loaded: [], printCalls: [], destroyed: 0, mode: { ok: true, reason: '' }, html: '', existsDuringLoad: false };
  class FakeWin {
    constructor(opts) {
      state.created.push(opts);
      this.webContents = {
        print: (po, cb) => { state.printCalls.push(po); cb(state.mode.ok, state.mode.reason); },
        printToPDF: async () => Buffer.from('%PDF-1.4\n%%EOF'),
      };
    }
    async loadFile(p) { state.loaded.push(p); state.html = fs.readFileSync(p, 'utf8'); state.existsDuringLoad = fs.existsSync(p); }
    isDestroyed() { return false; }
    destroy() { state.destroyed++; }
  }
  FakeWin.fromWebContents = () => null;
  return { state, FakeWin };
}
test('SWARM 乐谱系统打印 IPC（模拟 BrowserWindow）：HTML 编码/页数/清理、取消与失败映射', async () => {
  const { state, FakeWin } = makeFakeWindowClass();
  const call = registerFakeIpc(registerScoreIpc, {
    dialog: { showSaveDialog: async () => ({ canceled: true }) },
    BrowserWindow: FakeWin,
    app: { getPath: () => WORK },
    path, fs, spawnEngine: null,
  });
  const r = await call('score:exportPdfPages', { pages: [PNG_1X1, PNG_1X1], print: true, name: '谱 面' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(state.created.length, 1);
  assert.equal(state.created[0].show, false);
  assert.deepEqual(state.created[0].webPreferences, { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false });
  assert.match(state.loaded[0], /数据 根/);
  assert.match(state.html, /<meta charset="utf-8">/);
  assert.equal((state.html.match(/<img src="/g) || []).length, 2);
  assert.ok(state.html.includes(PNG_1X1), 'data URI 页图原样进入打印 HTML');
  assert.ok(state.html.includes('@page{size:A4;margin:0}'));
  assert.match(state.html, /box-sizing:border-box;padding:8mm;object-fit:contain;object-position:center top/);
  assert.equal(state.existsDuringLoad, true);
  assert.equal(fs.existsSync(state.loaded[0]), false, '打印后临时 HTML 已清理');
  assert.equal(state.destroyed, 1);
  assert.deepEqual(state.printCalls[0], { silent: false, printBackground: true, pageSize: 'A4', margins: { marginType: 'none' } });
  // 取消与失败映射
  state.mode = { ok: false, reason: 'cancelled by user' };
  const r2 = await call('score:exportPdfPages', { pages: [PNG_1X1], print: true });
  assert.deepEqual(r2, { ok: false, canceled: true, error: 'cancelled by user' });
  state.mode = { ok: false, reason: 'printer offline' };
  const r3 = await call('score:exportPdfPages', { pages: [PNG_1X1], print: true });
  assert.equal(r3.ok, false); assert.equal(r3.canceled, false); assert.equal(r3.error, 'printer offline');
  assert.deepEqual(fs.readdirSync(path.join(DATA_ROOT, 'temp', 'fufumidi-score-pdf')), [], '无 HTML 残留');
  const r4 = await call('score:exportPdfPages', { pages: [], print: true });
  assert.equal(r4.ok, false);
});
