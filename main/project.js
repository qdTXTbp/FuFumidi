// ============================================================
// 主进程工程服务：`.fufu` 自包含工程包的保存 / 打开
// ============================================================
//
// 包的结构与字段语义定义在 `frontend/src/core/song_project.js`（前端也要读它
// 做解析与校验）。本文件只负责**字节层面**的三件事：
//
//   1. 保存：把 `project.json` + `files/<assetId><ext>` 打成一个 zip；
//   2. 打开：弹窗选文件 → 读出 `project.json` → 把 `files/` 解到缓存目录；
//   3. 把解出来的**本地路径**回给前端，让音频轨能真的读到伴奏。
//
// ★ 两条安全约束（改这个文件时别破坏）：
//   * 音频字节**不过 IPC** —— 前端只给 `srcPath`，由主进程自己读盘。
//     一首伴奏几十 MB，塞进结构化克隆会把渲染进程拖卡。
//   * 解包只认 `files/<合法 id><ext>` 且 id 必须在 `project.json` 的 `assets`
//     里登记过；其余条目**一律忽略**。工程包可能来自别人，不能盲解。
'use strict';

const crypto = require('crypto');
const Paths = require('./paths');
const { inspectEntries } = require('./zip-safe');
const autosave = require('./autosave');
const Archive = require('./project-archive');
const { publishStem, checkWav } = require('./singing-output');

/** 与前端 `song_project.js` 的 ASSET_ID_RE 保持一致 */
const ASSET_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const FILES_ENTRY_RE = /^files\/([A-Za-z0-9_-]{1,64})(\.[A-Za-z0-9]{1,8})?$/;
const EXT_RE = /\.[A-Za-z0-9]{1,8}$/;

// An intentional v2 empty lane never references an asset. A missing/partial
// clip, a v1 lane or a conflicting marker must still fail the normal checks.
function validTrackFlags(json) {
  return json.tracks.every(track => track && typeof track === 'object' &&
    (track.emptyAudio === undefined || (json.version === 2 && track.kind === 'audio' &&
      track.emptyAudio === true && track.audio === null &&
      (track.audioRole === 'audio' || track.audioRole === 'backing'))));
}

function needsAsset(track) {
  return track.kind === 'audio' && track.emptyAudio !== true;
}

function extOf(name) {
  const m = String(name || '').match(EXT_RE);
  return m ? m[0] : '';
}

/** 工程文件 → 缓存目录（同一份工程反复打开落到同一处，不重复解包） */
function cacheDirFor(filePath) {
  const h = crypto.createHash('sha1').update(String(filePath)).digest('hex').slice(0, 16);
  return Paths.at('project-cache', h);
}

function registerProjectIpc({ ipcMain, dialog, path, fs, spawnEngine }) {
  // An in-place save needs a revision actually issued for this renderer and
  // pathname. "Save as" always creates a new file, never replaces an old JSON,
  // renamed archive, unrelated document or a hard link to one.
  const issued = new Map();
  const remember = (event, result) => {
    if (!result.ok) return result;
    const owner = event.sender?.id;
    if (!issued.has(owner)) {
      issued.set(owner, new Map());
      event.sender?.once?.('destroyed', () => issued.delete(owner));
    }
    issued.get(owner).set(result.filePath, result.revision);
    return result;
  };
  /* ---------------------------------------------------------- 保存 */

  ipcMain.handle('project:save', async (_e, payload) => {
    const p = payload || {};
    const json = p.json;
    if (!json || typeof json !== 'object') return { ok: false, error: '没有可保存的工程数据' };

    if (!Archive.isCurrentPackage(json) || json.format !== 'fufumidi-song' || ![1, 2].includes(json.version) || !Array.isArray(json.tracks) ||
        !json.tracks.length || !validTrackFlags(json) || (json.version === 1 && json.studio != null)) {
      return { ok: false, code: 'VERIFY_FAILED' };
    }
    let target = String(p.filePath || '');
    const direct = !!target;
    if (!direct) {
      const suggestion = String(p.suggestName || 'untitled').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 120);
      const r = await dialog.showSaveDialog({
        title: '保存工程',
        defaultPath: suggestion.replace(/\.fufu$/i, '') + '.fufu',
        filters: [{ name: 'FuFumidi 工程', extensions: ['fufu'] }],
      });
      if (r.canceled || !r.filePath) return { ok: false, cancelled: true };
      target = r.filePath;
    }

    try {
      if (!direct && !path.extname(target)) target += '.fufu';
      if (!Archive.nativePath(target)) return { ok: false, code: 'UNSUPPORTED_PROJECT' };
      const expected = Archive.revision(target);
      if (direct) {
        const granted = issued.get(_e.sender?.id)?.get(target);
        if (!expected || expected !== p.revision || granted !== expected ||
            p.currentPath !== target) return { ok: false, code: 'CHANGED' };
      } else if (expected || fs.lstatSync(target, { throwIfNoEntry: false })) {
        return { ok: false, code: 'COPY_REQUIRED' };
      }
      const AdmZip = require('adm-zip');
      const zip = new AdmZip();
      const missing = [];
      const missingIds = [];
      const assets = Object.create(null);
      const manifest = json.assets || {};
      const used = new Set();
      for (const a of p.assets || []) {
        const id = String(a?.id || '');
        const name = String(a?.fileName || 'audio');
        if (!ASSET_ID_RE.test(id) || !Object.hasOwn(manifest, id)) return { ok: false, code: 'VERIFY_FAILED' };
        const entry = 'files/' + id + extOf(name);
        let bytes;
        try {
          if (json.cover && /^cv_[0-9a-f]{32}$/.test(id)) {
            const changed = { ok:false, code:'COVER_CHANGED' };
            if (!/\.(wav|flac|m4a|aac|mp3|ogg|opus|aif|aiff|wma|mp4|webm|mka|caf|au|alac|ape|wv|m4b)$/i.test(name)
                || path.extname(a.srcPath).toLowerCase() !== path.extname(name).toLowerCase()) return changed;
            const stamp = () => {
              const item = fs.lstatSync(a.srcPath);
              return item.isFile() && [item.dev,item.ino,item.size,item.mtimeMs,item.ctimeMs].join('/');
            };
            const before = stamp();
            if (!before || (a.expected && a.expected !== before)) return changed;
            bytes = fs.readFileSync(a.srcPath);
            if (!bytes.length || stamp() !== before) return changed;
          } else bytes = fs.readFileSync(String(a.srcPath || ''));
        }
        catch (_) {
          if (json.cover && /^cv_[0-9a-f]{32}$/.test(id)) return { ok:false, code:'COVER_CHANGED' };
          missing.push(name); missingIds.push(id); continue;
        }
        if (!bytes.length) { missing.push(name); missingIds.push(id); continue; }
        if (assets[id] && Archive.validAudio(bytes, assets[id])) continue;
        if (used.has(id.toLowerCase())) return { ok: false, code: 'VERIFY_FAILED' };
        used.add(id.toLowerCase());
        assets[id] = { name, entry, bytes: bytes.length, sha256: Archive.digest(bytes) };
        zip.addFile(entry, bytes);
      }
      if (missing.length) return { ok: false, code: 'MISSING_AUDIO', missing, missingIds };
      if (Object.keys(manifest).some(id => !assets[id]) ||
          json.tracks.some(track => needsAsset(track) && !assets[track.audio?.asset])) {
        return { ok: false, code: 'MISSING_AUDIO' };
      }
      return remember(_e, Archive.commitArchive(target, zip, { ...json, assets }, expected));
    } catch (e) {
      return { ok: false, error: '保存失败：' + String(e && e.message || e) };
    }
  });

  /* ---------------------------------------------------------- 打开 */

  ipcMain.handle('project:open', async (_e) => {
    const r = await dialog.showOpenDialog({
      title: '打开工程',
      properties: ['openFile'],
      // ★ 同时接受 OpenUTAU 工程（.ust / .ustx）—— 走引擎 importProject 转换
      filters: [
        { name: '歌声工程', extensions: ['fufu', 'ustx', 'ust'] },
        { name: 'FuFumidi 工程', extensions: ['fufu'] },
        { name: 'OpenUTAU 工程', extensions: ['ustx', 'ust'] },
      ],
    });
    if (r.canceled || !r.filePaths || !r.filePaths.length) return { ok: false, cancelled: true };
    const fp = r.filePaths[0];
    if (typeof fp !== 'string' || !path.isAbsolute(fp)) return { ok: false, code: 'UNSUPPORTED_PROJECT' };

    // ---- OpenUTAU 工程：交给引擎 export-project 转成导入 JSON（tick/ms 单位），
    //      前端再转成编辑器工程（convertExternalProject）。*.ustx v0.3~v0.10 与
    //      经典 *.ust（多文件语义取第一个）都由引擎侧 formats.read_project 处理。
    if (/\.ustx?$/i.test(fp)) {
      if (!spawnEngine) return { ok: false, error: '当前环境不支持导入 OpenUTAU 工程' };
      return await new Promise((resolve) => {
        spawnEngine(['export-project', '--project', fp], {
          script: 'engine_openutau.py',
          timeoutMs: 2 * 60 * 1000,
          onDone: (code, res) => {
            const result = res && res.result;
            if (result && result.ok) {
              return resolve({ ok: true, external: true, json: result.project, filePath: fp });
            }
            const err = (result && result.error)
              || ((res && (res.err || res.out) || '').split('\n').filter(Boolean).pop())
              || ('引擎退出码 ' + code);
            resolve({ ok: false, error: '导入 OpenUTAU 工程失败：' + err });
          },
          onError: (e) => resolve({ ok: false, error: '导入 OpenUTAU 工程失败：' + String(e) }),
        });
      });
    }

    let zip, revision;
    try {
      if (!Archive.nativePath(fp) || !Archive.hasZipHeader(fp)) return { ok: false, code: 'UNSUPPORTED_PROJECT' };
      revision = Archive.revision(fp);
      const AdmZip = require('adm-zip');
      zip = new AdmZip(fp);
    } catch (e) {
      return { ok: false, error: '读取工程失败（不是有效的 zip）：' + String(e && e.message || e) };
    }

    const dir = cacheDirFor(fp);

    // 整包先过一遍条目校验（绝对路径 / `..` / 重名 / 解压炸弹），任一不满足就整包拒绝
    const check = inspectEntries(zip, dir, Archive.limits);
    if (!check.ok) return { ok: false, error: check.error };

    const entry = zip.getEntry('project.json');
    if (!entry) return { ok: false, error: '这个包里没有 project.json，可能不是 FuFumidi 工程' };

    let json;
    try {
      json = JSON.parse(entry.getData().toString('utf8'));
    } catch (e) {
      return { ok: false, error: 'project.json 解析失败：' + String(e && e.message || e) };
    }

    if (!Archive.isCurrentPackage(json) || json.format !== 'fufumidi-song' || ![1, 2].includes(json.version) ||
        !Array.isArray(json.tracks) || !json.tracks.length || !validTrackFlags(json) ||
        (json.version === 1 && json.studio != null) || !json.assets || typeof json.assets !== 'object' ||
        Array.isArray(json.assets)) {
      return { ok: false, code: 'UNSUPPORTED_PROJECT' };
    }
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (e) {
      return { ok: false, error: '创建工程缓存目录失败：' + String(e && e.message || e) };
    }
    // 只解「清单里登记过的」资产
    const allowed = new Set();
    const assets = json.assets;
    for (const id of Object.keys(assets)) {
      if (!ASSET_ID_RE.test(id) || allowed.has(id.toLowerCase())) return { ok: false, code: 'INVALID_AUDIO' };
      allowed.add(id.toLowerCase());
    }

    const resolved = Object.create(null);
    for (const e of zip.getEntries()) {
      const name = String(e.entryName == null ? '' : e.entryName).replace(/\\/g, '/');
      const m = name.match(FILES_ENTRY_RE);
      if (!m) continue;
      if (!allowed.has(m[1].toLowerCase())) continue;
      try {
        if (e.isDirectory) continue;
        const bytes = e.getData();
        if (resolved[m[1]] || assets[m[1]]?.entry !== name || !Archive.validAudio(bytes, assets[m[1]])) {
          return { ok: false, code: 'INVALID_AUDIO' };
        }
        // Reuse unchanged audio across edits without overwriting a track still in use.
        const hash = assets[m[1]].sha256;
        // Equal audio bytes may belong to different historical takes.
        const prefix = json.cover && /^cv_[0-9a-f]{32}$/.test(m[1]) ? m[1] + '-' : '';
        const dest = path.join(dir, prefix + hash + (m[2] || ''));
        const old = fs.lstatSync(dest, { throwIfNoEntry: false });
        if (old && !old.isFile()) throw Error('Invalid audio cache entry');
        if (!old || old.size !== bytes.length || Archive.digest(fs.readFileSync(dest)) !== hash) {
          const tmp = path.join(dir, crypto.randomUUID() + '.tmp');
          try {
            fs.writeFileSync(tmp, bytes, { flag: 'wx' });
            fs.renameSync(tmp, dest);
          } finally { fs.rmSync(tmp, { force: true }); }
        }
        resolved[m[1]] = dest;
      } catch (err) {
        return { ok: false, code: 'INVALID_AUDIO' };
      }
    }

    if (Object.keys(assets).some(id => !resolved[id]) ||
        json.tracks.some(track => needsAsset(track) && !resolved[track.audio?.asset])) {
      return { ok: false, code: 'INVALID_AUDIO' };
    }
    try {
      if (revision !== Archive.revision(fp)) return { ok: false, code: 'CHANGED' };
    } catch (_) { return { ok: false, code: 'CHANGED' }; }
    return remember(_e, { ok: true, filePath: fp, json, resolved, cacheDir: dir, revision });
  });

  /* ------------------------------------------------ 分轨导出：伴奏源文件复制 */
  // 逐轨导出时伴奏轨的源文件由主进程直接复制（字节不过 IPC——
  // 几十 MB 的 WAV 过结构化克隆会把渲染进程拖卡）。
  ipcMain.handle('project:copyAsset', async (_e, payload) => {
    const p = payload || {};
    const src = String(p.src || '');
    const dest = String(p.dest || '');
    if (!src || !dest) return { ok: false, error: '缺少源/目标路径' };
    if (!fs.existsSync(src)) return { ok: false, error: '源文件不存在：' + src };
    try {
      const savedTo = await publishStem(dest, async staged => {
        // 保留可直接使用的 PCM WAV。其它容器只解码首条音轨，不能把 MP3 或视频改名为 WAV。
        let pcm = false;
        if (path.extname(src).toLowerCase() === '.wav') {
          try { await checkWav(src); pcm = true; } catch (_) { /* 交给解码器检查 */ }
        }
        if (pcm) return fs.promises.copyFile(src, staged, fs.constants.COPYFILE_EXCL);
        await new Promise((resolve, reject) => {
          spawnEngine(['--stem-wav', src, staged], {
            script: 'audio_probe.py', timeoutMs: 20 * 60 * 1000,
            onDone: (code, r) => code === 0 && r?.result?.ok
              ? resolve() : reject(new Error(r?.result?.error || '伴奏解码失败')),
            onError: reject,
          });
        });
      });
      return { ok: true, savedTo };
    } catch (e) {
      return { ok: false, error: '复制失败：' + String(e && e.message || e) };
    }
  });

  /* --------------------------------------------- OpenUtau .ustx 互转 */
  //
  // 转换逻辑在 Python 引擎（engine/engine_ustx.py）：它复用 singing.ustx 的
  // 读写与一致性测试（模型语义/版本迁移/编码都在那一层保证）。本文件只做
  // 「选文件 → 喂引擎 → 读回结果」，与 project:save/open 一样**音频字节不过
  // IPC** —— 伴奏路径以 resolved / audioFiles 的形式传递，读盘永远在主进程。

  /** spawnEngine 的一次性封装：等子进程结束拿 RESULT（引擎 120s 足够，纯 YAML 转换不吃模型） */
  function runUstxEngine(args) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (r) => { if (!settled) { settled = true; resolve(r); } };
      try {
        spawnEngine(args, {
          script: 'engine_ustx.py',
          timeoutMs: 120000,
          onDone: (code, r) => done({ result: r && r.result, err: (r && r.err) || '' }),
          onError: (e) => done({ error: String(e) }),
        });
      } catch (e) { done({ error: String(e) }); }
    });
  }

  function firstErrLine(text) {
    const line = String(text || '').split(/\r?\n/).find((l) => l.trim());
    return line ? '：' + line : '';
  }

  // Keep the numeric filename pattern used by recovery cleanup. Reserve the
  // file before spawning Python so concurrent requests never share a path.
  async function withUstxFile(kind, request, work) {
    const dir = path.join(Paths.tempDir(), 'fufumidi');
    const file = path.join(dir, `ustx_${kind}_${Date.now()}_${crypto.randomInt(1e12)}.json`);
    let owned;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const fd = fs.openSync(file, 'wx');
      try {
        owned = fs.fstatSync(fd, { bigint: true });
        if (request) fs.writeFileSync(fd, JSON.stringify(request), 'utf8');
      } finally { fs.closeSync(fd); }
      return await work(file);
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    } finally {
      // A response may contain arbitrary source and backing-track paths.
      // Only unlink the exact exchange file created by this request.
      if (owned) {
        try {
          const st = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
          if (st?.isFile() && st.nlink === 1n && st.dev === owned.dev && st.ino === owned.ino) {
            fs.unlinkSync(file);
          }
        } catch (e) { require('./log').write('WARN', 'USTX cleanup', e.code); }
      }
    }
  }

  ipcMain.handle('project:importUstx', async () => {
    if (typeof spawnEngine !== 'function') return { ok: false, error: '当前版本不支持 .ustx 导入' };
    const r = await dialog.showOpenDialog({
      title: '打开 OpenUtau 工程',
      properties: ['openFile'],
      filters: [{ name: 'OpenUtau 工程', extensions: ['ustx'] }],
    });
    if (r.canceled || !r.filePaths || !r.filePaths.length) return { ok: false, cancelled: true };
    const fp = r.filePaths[0];

    return withUstxFile('import', null, async outJson => {
      const run = await runUstxEngine(['import', '--in', fp, '--out', outJson]);
      const res = run.result;
      if (!res || !res.ok) {
        return { ok: false, error: (res && res.error) || ('.ustx 转换失败' + firstErrLine(run.err)) };
      }
      let json;
      try {
        json = JSON.parse(fs.readFileSync(outJson, 'utf8'));
      } catch (e) {
        return { ok: false, error: '转换结果读取失败：' + String(e && e.message || e) };
      }
      return {
        ok: true,
        filePath: fp,
        json,
        /** assetId → 伴奏源文件的本地绝对路径（运行时回填 audio.path 用，不进工程包） */
        resolved: res.resolved || {},
        warnings: res.warnings || [],
      };
    });
  });

  ipcMain.handle('project:exportUstx', async (_e, payload) => {
    if (typeof spawnEngine !== 'function') return { ok: false, error: '当前版本不支持 .ustx 导出' };
    const p = payload || {};
    if (!p.json || typeof p.json !== 'object') return { ok: false, error: '没有可导出的工程数据' };

    let target = String(p.filePath || '');
    if (!target) {
      const r = await dialog.showSaveDialog({
        title: '导出 OpenUtau 工程',
        defaultPath: (p.suggestName || 'untitled') + '.ustx',
        filters: [{ name: 'OpenUtau 工程', extensions: ['ustx'] }],
      });
      if (r.canceled || !r.filePath) return { ok: false, cancelled: true };
      target = r.filePath;
    }
    if (!/\.ustx$/i.test(target)) target += '.ustx';

    // 交换 JSON + 伴奏源路径走 @临时文件（整轨音符 JSON 会撞 Windows 32K 上限）
    return withUstxFile('export', { project: p.json, audioFiles: p.audioFiles || [] }, async reqFile => {
      const run = await runUstxEngine(['export', '--project', '@' + reqFile, '--out', target]);
      const res = run.result;
      if (!res || !res.ok) {
        return { ok: false, error: (res && res.error) || ('导出 .ustx 失败' + firstErrLine(run.err)) };
      }
      return { ok: true, filePath: res.outPath || target, warnings: res.warnings || [] };
    });
  });

  // P0-2：自动保存草稿（temp/autosave）
  autosave.registerAutosaveIpc({ ipcMain, root: Paths.tempDir() });
}

module.exports = { registerProjectIpc, cacheDirFor };
