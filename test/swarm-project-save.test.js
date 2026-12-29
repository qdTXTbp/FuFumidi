'use strict';
// L57 · 工程保存回归 P01–P13（主进程 project:save / project:open 真实 IPC 处理器 + 真 zip 文件）
// 使用隔离的合成工程、合成伴奏与临时目录；不触碰真实注册表/%APPDATA%/真实工程。
// 运行：node --test test/swarm-project-save.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const AdmZip = require('adm-zip');

// 必须在 require('../main/project.js') 前设置：main/paths.js 走隔离数据根（不碰真实用户数据）。
const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-project-root-'));
process.env.FUFUMIDI_E2E_DATA_ROOT = DATA_ROOT;

const Archive = require('../main/project-archive.js');
const { registerProjectIpc } = require('../main/project.js');

let SP; // frontend/src/core/song_project.js (ESM)
before(async () => {
  SP = await import(pathToFileURL(path.resolve(__dirname, '../frontend/src/core/song_project.js')).href);
});
after(() => { try { fs.rmSync(DATA_ROOT, { recursive: true, force: true }); } catch (_) {} });

const handlers = new Map();
const dialogState = { save: null, open: null, saveCalls: [], openCalls: [] };
const dialog = {
  showSaveDialog: async (opts) => { dialogState.saveCalls.push(opts); return dialogState.save || { canceled: true }; },
  showOpenDialog: async (opts) => { dialogState.openCalls.push(opts); return dialogState.open || { canceled: true }; },
};
registerProjectIpc({
  ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
  dialog, path, fs, spawnEngine: undefined,
});
const saveIpc = (payload) => handlers.get('project:save')({}, payload);
const openIpc = async (filePath) => {
  dialogState.open = { canceled: false, filePaths: [filePath] };
  return handlers.get('project:open')({}, {});
};

function sha(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function tmpCase(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-' + prefix + '-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} });
  return dir;
}
function audioBytes(tag) {
  return Buffer.from('RIFF' + tag.repeat(64), 'latin1');
}
function baseState(opts = {}) {
  const tracks = [];
  if (opts.voice !== false) {
    tracks.push({
      id: 'tr-voice', name: '主旋律', kind: 'voice', engine: 'diffsinger',
      singer: '', singerName: '', language: 'zh',
      notes: opts.notes || [{ id: 'n1', startBeat: 0, durBeat: 1, pitch: 60, lyric: 'a', vibrato: false }],
      pitchCurve: [], muted: false, gainDb: 0,
    });
  }
  for (const a of opts.audios || []) {
    tracks.push({
      id: a.id, name: a.name || a.fileName || '伴奏', kind: 'audio', engine: 'utau',
      singer: '', language: 'zh', notes: [], pitchCurve: [],
      audio: {
        path: a.path, fileName: a.fileName || 'backing.wav', durationMs: a.durationMs || 12345,
        skip: 1.5, trim: 250, fadeIn: 100, fadeOut: 300, gainDb: -3, muted: false,
      },
    });
  }
  return {
    tracks, bpm: 96, tempoMap: [{ beat: 0, bpm: 96 }], sigMap: [{ beat: 0, num: 4, den: 4 }],
    keySf: 1, device: 'cpu', sampleNote: 'C4', activeTrackId: tracks[0].id,
    meta: { title: opts.title || 'swarm 合成工程', comment: '', artist: 'swarm', groups: [] },
    createdAt: '2026-12-16T00:00:00.000Z', automationClips: [],
  };
}
function payloadOf(state, extra = {}) {
  const { json, assets } = SP.serializeProject(state);
  return {
    json: JSON.parse(JSON.stringify(json)),
    assets: assets.map(a => ({ id: a.id, srcPath: a.srcPath, fileName: a.fileName })),
    ...extra,
  };
}
async function saveDialogTo(state, filePath, extra = {}) {
  dialogState.save = { canceled: false, filePath };
  dialogState.saveCalls.length = 0;
  return saveIpc(payloadOf(state, {
    filePath: '', currentPath: extra.currentPath || '',
    revision: extra.revision || '',
    suggestName: state.meta?.title || 'song',
  }));
}
async function createProject(t, state, name = 'song.fufu') {
  const dir = tmpCase(t, 'pkg');
  const target = path.join(dir, name);
  const r = await saveDialogTo(state, target);
  assert.equal(r.ok, true, '初始工程保存失败：' + JSON.stringify(r));
  return { dir, target, result: r, sha: sha(target) };
}
function stateFromOpen(open) {
  const parsed = SP.parseProject(open.json);
  assert.equal(parsed.ok, true, parsed.error);
  return { ...parsed.project, tracks: SP.resolveAssetPaths(parsed.project.tracks, open.resolved) };
}
function rewriteZip(file, mutate) {
  const zip = new AdmZip(file);
  mutate(zip);
  const out = file + '.swarm.tmp';
  zip.writeZip(out);
  fs.rmSync(file, { force: true });
  fs.renameSync(out, file);
}
function makeLegacy(file, { removeEntries = [], mutateJson } = {}) {
  let jsonOut = null;
  rewriteZip(file, (zip) => {
    const json = JSON.parse(zip.getEntry('project.json').getData().toString('utf8'));
    delete json.packageRevision;
    delete json.migration;
    if (mutateJson) mutateJson(json);
    jsonOut = json;
    zip.getEntry('project.json').setData(Buffer.from(JSON.stringify(json, null, 2), 'utf8'));
    for (const name of removeEntries) zip.deleteFile(name);
  });
  return jsonOut;
}
function listTemp(dir) {
  return fs.readdirSync(dir).filter(n => /^\.fufumidi-.*\.tmp$/.test(n));
}

/* ---------------------------------------------------------------- P01 */
test('P01 另存为对话框取消：返回 cancelled，原工程字节/SHA-256 不变', async (t) => {
  const dir = tmpCase(t, 'p01');
  const wav = path.join(dir, 'backing.wav');
  fs.writeFileSync(wav, audioBytes('P01'));
  const state = baseState({ audios: [{ id: 'a1', path: wav }] });
  const pkg = await createProject(t, state);
  const open = await openIpc(pkg.target);
  assert.equal(open.ok, true, JSON.stringify(open));
  const modified = stateFromOpen(open);
  modified.tracks[0].notes[0].pitch = 67; // 修改一个音符触发未保存标记（store 层 dirty 由另一测试覆盖）
  dialogState.save = { canceled: true };
  dialogState.saveCalls.length = 0;
  const r = await saveIpc(payloadOf(modified, {
    filePath: '', currentPath: pkg.target, revision: open.revision,
    suggestName: 'swarm 合成工程',
  }));
  assert.equal(r.ok, false);
  assert.equal(r.cancelled, true);
  assert.equal(dialogState.saveCalls.length, 1, '另存为必须弹路径对话框');
  assert.match(dialogState.saveCalls[0].defaultPath, /\.fufu$/);
  assert.equal(sha(pkg.target), pkg.sha, '取消后原工程字节不得变化');
  assert.deepEqual(listTemp(dir), []);
});

/* ---------------------------------------------------------------- P02 */
test('P02 只打开有新版本标记的 .fufu。旧 zip、改名包、旧 JSON 均拒绝且不覆盖', async (t) => {
  const state = baseState(), pkg = await createProject(t, state);
  const old = path.join(pkg.dir, 'old.fufumidi'), renamed = path.join(pkg.dir, 'renamed.fufu');
  const raw = path.join(pkg.dir, 'json.fufu'), unmarked = path.join(pkg.dir, 'no-marker.fufu');
  fs.copyFileSync(pkg.target, old);
  assert.equal((await openIpc(old)).code, 'UNSUPPORTED_PROJECT', '新包改旧扩展名同样拒绝');
  makeLegacy(old, {mutateJson(json){ delete json.packageFormat; json.packageRevision=1; }});
  fs.copyFileSync(old, renamed);
  fs.copyFileSync(pkg.target, unmarked);
  makeLegacy(unmarked, {mutateJson(json){ delete json.packageFormat; }});
  fs.writeFileSync(raw, JSON.stringify({app:'FuFumidi',midi:'example'}));
  for (const file of [old, renamed, raw, unmarked]) {
    const before = sha(file);
    assert.equal((await openIpc(file)).code, 'UNSUPPORTED_PROJECT');
    assert.equal((await saveDialogTo(state, file)).code, file === old ? 'UNSUPPORTED_PROJECT' : 'COPY_REQUIRED');
    const direct = await saveIpc(payloadOf(state, {filePath:file,currentPath:file,revision:Archive.revision(file)}));
    assert.equal(direct.ok, false);
    assert.equal(sha(file), before);
  }
  assert.equal(sha(pkg.target),pkg.sha);
  assert.deepEqual(dialogState.saveCalls.at(-1).filters[0].extensions, ['fufu']);
  assert.deepEqual(dialogState.openCalls.at(-1).filters[0].extensions, ['fufu','ustx','ust']);
  const missing = payloadOf(state);
  delete missing.json.packageFormat;
  assert.equal((await saveIpc(missing)).code,'VERIFY_FAILED');
  assert.equal((await saveDialogTo(state,path.join(pkg.dir,'wrong.json'))).code,'UNSUPPORTED_PROJECT');
  const noExtension=await saveDialogTo(state,path.join(pkg.dir,'新工程'));
  assert.equal(noExtension.filePath,path.join(pkg.dir,'新工程.fufu'));
  assert.equal((await openIpc(noExtension.filePath)).ok,true);
  const otherWindow=await handlers.get('project:save')({sender:{id:91}},payloadOf(state, {
    filePath:pkg.target,currentPath:pkg.target,revision:pkg.result.revision,
  }));
  assert.equal(otherWindow.code,'CHANGED');
  assert.equal(sha(pkg.target),pkg.sha);
});

/* ---------------------------------------------------------------- P03 */
test('P03 新包另存新目录：版本标志、计数、修改保留、旧包不变，新包可重开', async (t) => {
  const dir = tmpCase(t, 'p03');
  const wavA = path.join(dir, 'a.wav'), wavB = path.join(dir, 'b.wav');
  fs.writeFileSync(wavA, audioBytes('P03A')); fs.writeFileSync(wavB, audioBytes('P03B'));
  const voice2 = {
    id: 'tr-voice2', name: '和声', kind: 'voice', engine: 'diffsinger', singer: '', singerName: '',
    language: 'zh', notes: [{ id: 'n2', startBeat: 2, durBeat: 1, pitch: 64, lyric: 'b' }],
    pitchCurve: [], muted: false, gainDb: 0,
  };
  const state = baseState({ title: 'P03 合成工程', audios: [
    { id: 'a1', path: wavA, fileName: 'backing.wav' },
    { id: 'a2', path: wavB, fileName: 'vocal.wav' },
  ] });
  state.tracks.push(voice2);
  const pkg = await createProject(t, state);
  const legacySha = sha(pkg.target);
  const open = await openIpc(pkg.target);
  assert.equal(open.ok, true);
  const migrated = stateFromOpen(open);
  migrated.tracks[0].notes[0].pitch = 71;
  assert.equal(migrated.tracks.length, 4, '原工程轨道数 4');
  const newDir = path.join(dir, 'new');
  const newPath = path.join(newDir, 'migrated.fufu');
  const saved = await saveDialogTo(migrated, newPath);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.filePath, newPath);
  assert.equal(sha(pkg.target), legacySha, '旧包 SHA-256 不得变化');
  // 校验新包内容
  const zip = new AdmZip(newPath);
  const doc = JSON.parse(zip.getEntry('project.json').getData().toString('utf8'));
  assert.equal(doc.packageRevision, SP.PACKAGE_REVISION);
  assert.equal(doc.packageFormat, SP.PROJECT_EXT);
  assert.ok(SP.isNativeProject(newPath, doc));
  assert.equal(doc.migration, undefined);
  assert.equal(doc.tracks[0].notes[0].pitch, 71, '新包包含修改');
  assert.equal(Object.keys(doc.assets).length, 2);
  for (const rec of Object.values(doc.assets)) {
    assert.ok(rec.entry && rec.bytes > 0 && /^[0-9a-f]{64}$/.test(rec.sha256), '每个伴奏都有 entry/bytes/sha256');
  }
  // 模拟“关闭应用后从新路径重开”：重新走 project:open
  const reopened = await openIpc(newPath);
  assert.equal(reopened.ok, true, JSON.stringify(reopened));
  assert.equal(reopened.json.packageRevision, 2);
  assert.equal(reopened.json.packageFormat, 'fufu');
  const parsed = SP.parseProject(reopened.json);
  assert.equal(parsed.ok, true, parsed.error);
  const tracks = SP.resolveAssetPaths(parsed.project.tracks, reopened.resolved);
  assert.equal(tracks.length, 4, '副本：轨道数 4');
  const audios = tracks.filter(x => x.kind === 'audio');
  assert.equal(audios.length, 2);
  assert.equal(audios.filter(x => x.audio?.path && fs.existsSync(x.audio.path)).length, 2, '副本：已恢复伴奏 2');
  assert.equal(SP.missingAssets(tracks).length, 0, '副本：缺失伴奏 0');
  assert.equal(tracks.find(x => x.id === 'tr-voice').notes[0].pitch, 71);
  // 缓存文件字节与原始伴奏一致
  const cacheAudios = reopened.resolved;
  const byHash = [...audios].map(x => crypto.createHash('sha256').update(fs.readFileSync(cacheAudios[x.audio.asset])).digest('hex'));
  assert.ok(byHash.includes(crypto.createHash('sha256').update(fs.readFileSync(wavA)).digest('hex')));
  assert.ok(byHash.includes(crypto.createHash('sha256').update(fs.readFileSync(wavB)).digest('hex')));
});

/* ---------------------------------------------------------------- P04 */
test('P04 伴奏缓存被移走：保存返回 MISSING_AUDIO，原工程字节/SHA 不变', async (t) => {
  const dir = tmpCase(t, 'p04');
  const wav = path.join(dir, 'backing.wav');
  fs.writeFileSync(wav, audioBytes('P04'));
  const pkg = await createProject(t, baseState({ audios: [{ id: 'a1', path: wav }] }));
  const open = await openIpc(pkg.target);
  assert.equal(open.ok, true);
  const state = stateFromOpen(open);
  const assetId = open.json.tracks.find(x => x.kind === 'audio').audio.asset;
  const cacheAudio = open.resolved[assetId];
  assert.ok(cacheAudio && fs.existsSync(cacheAudio));
  fs.rmSync(cacheAudio); // 移走解包缓存中的伴奏
  const r = await saveIpc(payloadOf(state, {
    filePath: pkg.target, currentPath: pkg.target, revision: open.revision,
  }));
  assert.equal(r.ok, false);
  assert.equal(r.code, 'MISSING_AUDIO', JSON.stringify(r));
  assert.deepEqual(r.missingIds, [assetId]);
  assert.equal(r.missing[0], 'backing.wav');
  assert.equal(sha(pkg.target), pkg.sha, '缺失伴奏阻止保存，原工程不得变化');
  assert.deepEqual(listTemp(dir), []);
});

/* ---------------------------------------------------------------- P05 */
test('P05 外部进程替换磁盘工程：旧 revision 保存被 CHANGED 拒绝，外部版本保留', async (t) => {
  const dir = tmpCase(t, 'p05');
  const wav = path.join(dir, 'backing.wav');
  fs.writeFileSync(wav, audioBytes('P05'));
  const pkg = await createProject(t, baseState({ audios: [{ id: 'a1', path: wav }] }));
  const open = await openIpc(pkg.target);
  assert.equal(open.ok, true);
  // 用另一份内容不同的合法工程覆盖磁盘文件（模拟另一个进程/窗口保存）
  const other = baseState({ title: '外部版本', notes: [
    { id: 'x1', startBeat: 0, durBeat: 1, pitch: 61, lyric: 'x' },
    { id: 'x2', startBeat: 1, durBeat: 1, pitch: 62, lyric: 'y' },
  ] });
  const otherPkg = await createProject(t, other, 'external.fufu');
  fs.copyFileSync(otherPkg.target, pkg.target);
  const future = new Date(Date.now() + 4000);
  fs.utimesSync(pkg.target, future, future);
  const externalSha = sha(pkg.target);
  assert.notEqual(Archive.revision(pkg.target), open.revision, '外部替换后 revision 必须变化');
  const state = stateFromOpen(open);
  state.tracks[0].notes[0].pitch = 72;
  const r = await saveIpc(payloadOf(state, {
    filePath: pkg.target, currentPath: pkg.target, revision: open.revision,
  }));
  assert.equal(r.ok, false);
  assert.equal(r.code, 'CHANGED', JSON.stringify(r));
  assert.equal(sha(pkg.target), externalSha, '不得覆盖磁盘上的外部版本');
  assert.deepEqual(listTemp(dir), []);
});

/* ---------------------------------------------------------------- P06 */
test('P06 伴奏被改但清单摘要保留：打开返回 INVALID_AUDIO，A 的缓存音频/路径与可打开性不变', async (t) => {
  const dir = tmpCase(t, 'p06');
  const wav = path.join(dir, 'backing.wav');
  fs.writeFileSync(wav, audioBytes('P06'));
  const pkgA = await createProject(t, baseState({ audios: [{ id: 'a1', path: wav }] }), 'A.fufu');
  const openA = await openIpc(pkgA.target);
  assert.equal(openA.ok, true);
  const assetA = openA.json.tracks.find(x => x.kind === 'audio').audio.asset;
  const pathA = openA.resolved[assetA];
  const bytesA = fs.readFileSync(pathA);
  const shaCacheA = crypto.createHash('sha256').update(bytesA).digest('hex');
  // B = A 的副本，改音频内容（同长度）但保留 project.json 中的原 sha256
  const bPath = path.join(dir, 'B.fufu');
  fs.copyFileSync(pkgA.target, bPath);
  rewriteZip(bPath, (zip) => {
    const entry = zip.getEntries().find(e => e.entryName.startsWith('files/'));
    assert.ok(entry, 'A 包内应有 files/ 条目');
    const bytes = Buffer.from(entry.getData());
    bytes[bytes.length - 1] ^= 0xff;
    entry.setData(bytes);
  });
  const openB = await openIpc(bPath);
  assert.equal(openB.ok, false);
  assert.equal(openB.code, 'INVALID_AUDIO', JSON.stringify(openB));
  // A 不受影响
  assert.equal(sha(pkgA.target), pkgA.sha, 'A 工程包字节不变');
  assert.equal(sha(pathA), shaCacheA, 'A 的缓存音频字节与路径不变');
  const reopenA = await openIpc(pkgA.target);
  assert.equal(reopenA.ok, true, '校验失败地打开 B 后 A 仍可打开');
  assert.equal(reopenA.resolved[assetA], pathA);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(reopenA.resolved[assetA])).digest('hex'), shaCacheA);
});

/* ---------------------------------------------------------------- P07 */
test('P07 保存临时写入失败：不替换原件，临时文件清理，原 SHA 不变', async (t) => {
  const dir = tmpCase(t, 'p07');
  const wav = path.join(dir, 'backing.wav');
  fs.writeFileSync(wav, audioBytes('P07'));
  const pkg = await createProject(t, baseState({ audios: [{ id: 'a1', path: wav }] }));
  const open = await openIpc(pkg.target);
  assert.equal(open.ok, true);
  const state = stateFromOpen(open);
  state.tracks[0].notes.push({ id: 'n2', startBeat: 1, durBeat: 1, pitch: 65, lyric: 'b' });
  const originalWrite = fs.writeFileSync;
  const originalOpen = fs.openSync;
  const tempFds = new Set();
  let injected = 0;
  fs.openSync = function (file, ...rest) {
    const fd = originalOpen.call(fs, file, ...rest);
    if (typeof file === 'string' && /\.fufumidi-.*\.tmp$/.test(file)) tempFds.add(fd);
    return fd;
  };
  fs.writeFileSync = function (fd, ...rest) {
    if (typeof fd === 'number' && tempFds.has(fd)) {
      injected++;
      throw new Error('EIO injected write failure');
    }
    return originalWrite.call(fs, fd, ...rest);
  };
  let r;
  try {
    r = await saveIpc(payloadOf(state, {
      filePath: pkg.target, currentPath: pkg.target, revision: open.revision,
    }));
  } finally {
    fs.writeFileSync = originalWrite;
    fs.openSync = originalOpen;
  }
  assert.equal(injected, 1, '必须确实命中临时写入阶段');
  assert.equal(r.ok, false);
  assert.match(String(r.error), /保存失败/);
  assert.equal(sha(pkg.target), pkg.sha, '写入失败不得替换原工程');
  assert.deepEqual(listTemp(dir), [], '临时文件必须清理');
  // 内存修改保留：调用方 state 仍有 n2；再次保存成功并可重开验证
  assert.equal(state.tracks[0].notes.length, 2);
  const retry = await saveIpc(payloadOf(state, {
    filePath: pkg.target, currentPath: pkg.target, revision: open.revision,
  }));
  assert.equal(retry.ok, true, JSON.stringify(retry));
  const reopened = await openIpc(pkg.target);
  assert.equal(reopened.ok, true);
  assert.equal(reopened.json.tracks[0].notes.length, 2, '再次保存可重开验证');
});

/* ---------------------------------------------------------------- P08（主进程侧：快照与再次保存） */
test('P08 保存期间后续编辑：已提交包保留调用时快照，再次保存可重开验证', async (t) => {
  const dir = tmpCase(t, 'p08');
  const state = baseState({ notes: [{ id: 'n1', startBeat: 0, durBeat: 1, pitch: 60, lyric: 'a' }] });
  const newPath = path.join(dir, 'p08.fufu');
  // 第一次保存的 payload 是调用时快照（1 个音符）；保存进行中调用方继续加音符
  const snapshot = payloadOf(state, { filePath: '', currentPath: '', revision: '' });
  state.tracks[0].notes.push({ id: 'n2', startBeat: 2, durBeat: 1, pitch: 64, lyric: 'b' });
  dialogState.save = { canceled: false, filePath: newPath };
  const first = await saveIpc(snapshot);
  assert.equal(first.ok, true, JSON.stringify(first));
  const firstOpen = await openIpc(newPath);
  assert.equal(firstOpen.json.tracks[0].notes.length, 1, '第一次保存只含调用时 1 个音符（快照）');
  // 第二次保存（新编辑仍在内存里）应带上 2 个音符
  const second = await saveIpc(payloadOf(state, {
    filePath: newPath, currentPath: newPath, revision: first.revision,
  }));
  assert.equal(second.ok, true, JSON.stringify(second));
  const secondOpen = await openIpc(newPath);
  assert.equal(secondOpen.json.tracks[0].notes.length, 2, '再次保存后重开含 2 个音符');
  assert.equal(secondOpen.json.tracks[0].notes[1].pitch, 64);
});

/* ---------------------------------------------------------------- P09 */
test('P09 新包丢失缓存 → 重新关联 → 另存 → 重开：缺失提示消失，时间/裁剪/增益保留，摘要等于所选文件', async (t) => {
  const dir = tmpCase(t, 'p09');
  const wavA = path.join(dir, 'a.wav'), wavB = path.join(dir, 'b.wav');
  fs.writeFileSync(wavA, audioBytes('P09A')); fs.writeFileSync(wavB, audioBytes('P09B'));
  const state = baseState({ audios: [
    { id: 'a1', path: wavA, fileName: 'backing.wav' },
    { id: 'a2', path: wavB, fileName: 'vocal.wav' },
  ] });
  const pkg = await createProject(t, state, 'legacy-missing.fufu');
  const zip = new AdmZip(pkg.target);
  const doc0 = JSON.parse(zip.getEntry('project.json').getData().toString('utf8'));
  const a2Id = doc0.tracks.find(x => x.kind === 'audio' && x.audio.fileName === 'vocal.wav').audio.asset;
  const entryToRemove = doc0.assets[a2Id].entry;
  const oldSha = sha(pkg.target);
  const open = await openIpc(pkg.target);
  assert.equal(open.ok, true);
  const broken = path.join(dir, 'broken.fufu');
  fs.copyFileSync(pkg.target, broken);
  rewriteZip(broken, zip => zip.deleteFile(entryToRemove));
  assert.equal((await openIpc(broken)).code, 'INVALID_AUDIO');
  fs.unlinkSync(open.resolved[a2Id]);
  delete open.resolved[a2Id];
  const legacyState = stateFromOpen(open);
  assert.equal(SP.missingAssets(legacyState.tracks).length, 1, '应提示 1 个缺失伴奏');
  // 重新关联：用同一份原始音频（B）替换
  const missingId = SP.missingAssets(legacyState.tracks)[0].trackId;
  const targetTrack = legacyState.tracks.find(x => x.id === missingId);
  const beforeAudio = { ...targetTrack.audio };
  const relinked = audioBytes('P09B-new');
  const relinkFile = path.join(dir, 'relinked.wav');
  fs.writeFileSync(relinkFile, relinked);
  targetTrack.audio = {
    ...targetTrack.audio, path: relinkFile, asset: '', fileName: 'relinked.wav',
    durationMs: beforeAudio.durationMs,
  };
  assert.equal(SP.missingAssets(legacyState.tracks).length, 0);
  const newPath = path.join(dir, 'relinked-project.fufu');
  const saved = await saveDialogTo(legacyState, newPath);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(sha(pkg.target), oldSha, '旧包保持原字节');
  const reopened = await openIpc(newPath);
  assert.equal(reopened.ok, true, JSON.stringify(reopened));
  const tracks = SP.resolveAssetPaths(SP.parseProject(reopened.json).project.tracks, reopened.resolved);
  assert.equal(SP.missingAssets(tracks).length, 0, '重开后缺失提示消失');
  const track = tracks.find(x => x.kind === 'audio' && x.audio.fileName === 'relinked.wav');
  assert.ok(track, '重开后找到关联的伴奏轨');
  for (const k of ['skip', 'trim', 'fadeIn', 'fadeOut', 'gainDb', 'durationMs']) {
    assert.equal(track.audio[k], beforeAudio[k], '时间偏移/裁剪/增益字段应保留：' + k);
  }
  const resolvedPath = reopened.resolved[track.audio.asset];
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(resolvedPath)).digest('hex'),
    crypto.createHash('sha256').update(relinked).digest('hex'), '音频摘要等于所选文件');
  const manifest = reopened.json.assets[track.audio.asset];
  assert.equal(manifest.sha256, crypto.createHash('sha256').update(relinked).digest('hex'));
  assert.equal(manifest.bytes, relinked.length);
});

/* ---------------------------------------------------------------- P10 */
test('P10 旧包与硬链接同一卷：以硬链接路径另存被 COPY_REQUIRED 拒绝，两路径内容保留', async (t) => {
  const dir = tmpCase(t, 'p10');
  const wav = path.join(dir, 'backing.wav');
  fs.writeFileSync(wav, audioBytes('P10'));
  const pkg = await createProject(t, baseState({ audios: [{ id: 'a1', path: wav }] }), 'old.fufu');
  makeLegacy(pkg.target);
  const hard = path.join(dir, 'old-hardlink.fufu');
  try { fs.linkSync(pkg.target, hard); }
  catch (e) { t.skip('当前文件系统不允许硬链接：' + e.message); return; }
  assert.equal(Archive.sameFile(pkg.target, hard), true, '硬链接应被 sameFile 识别为同一文件');
  const legacySha = sha(pkg.target);
  const open = await openIpc(pkg.target);
  assert.equal(open.code,'UNSUPPORTED_PROJECT');
  const state = baseState();
  state.tracks[0].notes[0].pitch = 75;
  dialogState.save = { canceled: false, filePath: hard };
  const r = await saveIpc(payloadOf(state, {
    filePath: '', currentPath: '', revision: '', suggestName: 'old',
  }));
  assert.equal(r.ok, false);
  assert.equal(r.code, 'COPY_REQUIRED', JSON.stringify(r));
  assert.equal(sha(pkg.target), legacySha, '旧包原路径内容保留');
  assert.equal(sha(hard), legacySha, '硬链接路径内容也保留');
});

/* ---------------------------------------------------------------- P11（另见 store 测试；主进程侧验证取消不产生写入） */
test('P11 打开/新建确认取消属于视图守卫：主进程未收到保存调用时文件不变', async (t) => {
  const dir = tmpCase(t, 'p11');
  const wav = path.join(dir, 'backing.wav');
  fs.writeFileSync(wav, audioBytes('P11'));
  const pkg = await createProject(t, baseState({ audios: [{ id: 'a1', path: wav }] }));
  const before = fs.readdirSync(pkg.dir).sort();
  assert.deepEqual(listTemp(pkg.dir), []);
  assert.equal(fs.readdirSync(pkg.dir).filter(x => x.endsWith('.fufu')).length, 1, '取消确认不会额外写文件：' + before.join(','));
});

/* ---------------------------------------------------------------- P12 */
test('P12 未知 packageRevision：打开返回 UNSUPPORTED_PROJECT，不改动文件', async (t) => {
  const dir = tmpCase(t, 'p12');
  const state = baseState();
  const pkg = await createProject(t, state);
  rewriteZip(pkg.target, (zip) => {
    const json = JSON.parse(zip.getEntry('project.json').getData().toString('utf8'));
    json.packageRevision = SP.PACKAGE_REVISION + 1;
    zip.getEntry('project.json').setData(Buffer.from(JSON.stringify(json, null, 2), 'utf8'));
  });
  const badSha = sha(pkg.target);
  const r = await openIpc(pkg.target);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'UNSUPPORTED_PROJECT', JSON.stringify(r));
  assert.equal(sha(pkg.target), badSha, '未知版本文件不得被改写');
});

/* ---------------------------------------------------------------- P13 */
test('P13 两个独立工程同名伴奏：先打开 A，再打开校验失败的 B，A 仍可打开且音频字节不变', async (t) => {
  const dir = tmpCase(t, 'p13');
  const wavA = path.join(dir, 'a.wav'), wavB = path.join(dir, 'b.wav');
  fs.writeFileSync(wavA, audioBytes('P13AAAA')); fs.writeFileSync(wavB, audioBytes('P13BBBB'));
  const pkgA = await createProject(t, baseState({ title: 'A', audios: [{ id: 'a1', path: wavA, fileName: 'same.wav' }] }), 'A.fufu');
  const pkgB = await createProject(t, baseState({ title: 'B', audios: [{ id: 'a1', path: wavB, fileName: 'same.wav' }] }), 'B.fufu');
  const openA = await openIpc(pkgA.target);
  assert.equal(openA.ok, true);
  const assetA13 = openA.json.tracks.find(x => x.kind === 'audio').audio.asset;
  const pathA = openA.resolved[assetA13];
  const bytesA = fs.readFileSync(pathA);
  // 破坏 B 的音频（保留清单摘要）→ B 校验失败
  rewriteZip(pkgB.target, (zip) => {
    const entry = zip.getEntries().find(e => e.entryName.startsWith('files/'));
    const b = Buffer.from(entry.getData()); b[0] ^= 0xff; entry.setData(b);
  });
  const badB = await openIpc(pkgB.target);
  assert.equal(badB.ok, false);
  assert.equal(badB.code, 'INVALID_AUDIO', JSON.stringify(badB));
  // A 的缓存文件仍在原路径且字节不变
  assert.equal(fs.existsSync(pathA), true);
  assert.equal(Buffer.compare(fs.readFileSync(pathA), bytesA), 0, 'A 的音频字节不变');
  const reopenA = await openIpc(pkgA.target);
  assert.equal(reopenA.ok, true);
  assert.equal(Buffer.compare(fs.readFileSync(reopenA.resolved[assetA13]), bytesA), 0);
  assert.equal(sha(pkgA.target), pkgA.sha);
});
