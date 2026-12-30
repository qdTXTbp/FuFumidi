// ============================================================
// 主进程设置服务：设置读写深合并、MIDI 文件关联注册表开关
// ============================================================
'use strict';

const path = require('path');
const fs = require('fs');
const { DEFAULT_SETTINGS } = require('./settings');
const { publicSettings } = require('./ai-credentials');

/** Windows 文件关联 ProgID 的图标来自哪里：
 *  - 打包版：优先使用本次已提交更新的独立图标，失败时使用 exe,0；
 *  - 开发版：electron.exe 的图标是 Electron logo（用户看到「图标丢失/不是本工具 logo」的根因），
 *    改用仓库 build/icon.ico；找不到才退回 exe。
 *  这个值只在注册表写入，不参与渲染。
 */
function fileAssocIconSpec({ app, icon }) {
  try {
    if (app && app.isPackaged) return `"${icon && fs.existsSync(icon) ? icon : process.execPath}",0`;
  } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
  const devIcon = path.join(__dirname, '..', 'build', 'icon.ico');
  if (fs.existsSync(devIcon)) return `"${devIcon}",0`;
  return `"${process.execPath}",0`;
}

// Keyboard bindings belong to the local desktop profile. Do not migrate them to
// shared snapshots or let a stale copy override the actual desktop configuration.
function snapshotSettings(value) {
  const copy = { ...value };
  for (const key of Object.keys(copy)) if (key.startsWith('ai.')) delete copy[key];
  delete copy.global_hotkeys;
  delete copy.app_shortcuts_v1;
  // The desktop may update this directly from a close confirmation.
  delete copy.window_close_action;
  delete copy.close_to_tray;
  return copy;
}

function registerSettingsIpc({ ipcMain, readSettings, writeSettings, db, credentials }) {
  // 设置（深合并嵌套键 + 原子写入）
  ipcMain.handle('settings:load', async () => {
    const fileSettings = publicSettings(readSettings());
    if (db && typeof db.kvGet === 'function') {
      try {
        const sqliteSettings = await db.kvGet('settings');
        if (sqliteSettings && typeof sqliteSettings === 'object') {
          // SQLite 优先，但必须与 DEFAULT_SETTINGS / settings.json 合并，
          // 否则旧快照缺失的默认字段（如 wallpaper_prompt_done）会变成 undefined，
          // 导致「是否首次启动」等判断失效。
          const merged = { ...DEFAULT_SETTINGS, ...fileSettings, ...snapshotSettings(sqliteSettings) };
          // Updates and plugins can change outside settings:save. Use the same
          // source/channel the updater actually reads, even with a stale DB.
          for (const key of ['download_source', 'update_preferred_source', 'update_channel',
            'plugins', 'plugins_enabled', 'plugin_installs', 'plugin.dirs']) {
            if (Object.hasOwn(fileSettings, key)) merged[key] = fileSettings[key];
          }
          return merged;
        }
      } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
      // 首次迁移：把 settings.json 写入 SQLite
      try { await db.kvSet('settings', snapshotSettings(fileSettings)); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    }
    return fileSettings;
  });
  async function save(_e, s, change) {
    const cur = readSettings();
    // hotkeys:apply is the only path that can register system-wide bindings.
    const patch = publicSettings(s || {});
    delete patch.global_hotkeys;
    if (Object.hasOwn(patch, 'window_close_action') && !['ask', 'tray', 'quit'].includes(patch.window_close_action)) {
      return { ok: false, code: 'invalid-close-action' };
    }
    if (Object.hasOwn(patch, 'download_source') && patch.download_source !== cur.download_source &&
        !Object.hasOwn(patch, 'update_preferred_source')) patch.update_preferred_source = '';
    const merged = { ...cur, ...patch };
    for (const k of ['transcribe_params']) {   // 嵌套对象白名单：深合并，避免部分更新丢失兄弟键
      if (s && s[k] && typeof s[k] === 'object' && !Array.isArray(s[k])) {
        merged[k] = { ...(cur[k] || {}), ...s[k] };
      }
    }
    let update;
    try {
      if (change) {
        if (!credentials) return {ok:false,code:'key-storage'};
        update=credentials.prepare(cur,merged,change);
      }
      writeSettings(merged);
      update?.commit();
    } catch (error) {
      update?.rollback();
      if(change)return {ok:false,code:error.publicCode||'save'};
      throw error;
    }
    if (db && typeof db.kvSet === 'function') {
      try { await db.kvSet('settings', snapshotSettings(merged)); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    }
    // 返回 { ok } 让前端 store 能正确回写内存，而不是返回裸 settings 对象（r.ok 恒为 undefined）
    return { ok: true, settings: publicSettings(readSettings()) };
  }
  ipcMain.handle('settings:save', (event, patch)=>save(event,patch));
  ipcMain.handle('ai:save-settings',(event,patch,change)=>save(event,patch,change||{action:'keep'}));

  // MIDI 文件关联开关（默认开）：通过 HKCU 注册表覆盖 .mid/.midi 的默认打开程序。
  // 开启 → 指向 FuFumidi（新建 FuFumidi.MIDI ProgID + 关联）；关闭 → 移除 HKCU 覆盖，
  // 回落到系统默认程序。仅在 Windows 生效，其它平台返回 {ok:false, reason:'unsupported'}。
  let publishedIcon = '';
  async function applyFileAssoc(enabled) {
    if (process.platform !== 'win32' || process.env.FUFUMIDI_E2E) return { ok: false, reason: 'unsupported' };
    if (process.env.FUFUMIDI_UPDATE_TOKEN) return { ok: false, reason: 'update-pending' };
    const { execFile } = require('child_process');
    const exe = process.execPath;
    const iconSpec = fileAssocIconSpec({ app: require('electron').app, icon: publishedIcon });
    const progID = 'FuFumidi.MIDI';
    const run = (args) => new Promise((res) => {
      execFile('reg.exe', args, { windowsHide: true }, (err) => res(!err));
    });
    const hkcu = 'HKCU\\Software\\Classes';
    try {
      if (enabled) {
        // ProgID 定义（打开命令） + 扩展名默认值指向 ProgID
        await run(['add', `${hkcu}\\${progID}\\shell\\open\\command`, '/ve', '/d', `"${exe}" "%1"`, '/f']);
        await run(['add', `${hkcu}\\${progID}\\DefaultIcon`, '/ve', '/d', iconSpec, '/f']);
        await run(['add', `${hkcu}\\.mid`, '/ve', '/d', progID, '/f']);
        await run(['add', `${hkcu}\\.midi`, '/ve', '/d', progID, '/f']);
        // 让资源管理器刷新图标缓存（失败不影响关联本身）
        try { execFile('ie4uinit.exe', ['-show'], { windowsHide: true }, () => {}); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
      } else {
        // 删除 HKCU 覆盖（NSIS 安装时注册的 HKCR 关联由系统回退）
        await run(['delete', `${hkcu}\\.mid`, '/f']);
        await run(['delete', `${hkcu}\\.midi`, '/f']);
        await run(['delete', `${hkcu}\\${progID}`, '/f']);
      }
      return { ok: true };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  }

  ipcMain.handle('settings:fileAssoc', async (_e, enabled) =>
    process.env.FUFUMIDI_E2E === '1' ? { ok:true, simulated:true } : applyFileAssoc(enabled));

  // A fixed startup delay can expire before the transaction commits, leaving
  // registry paths from a rolled-back build. Wait for the same handoff that
  // refreshes the desktop and taskbar. The icon has been atomically stored.
  if (process.platform === 'win32' && process.versions.electron && !process.env.FUFUMIDI_E2E) {
    const { app } = require('electron');
    if (app?.isPackaged) {
      app.once('fufumidi:windows-brand-ready', icon => {
        publishedIcon = icon;
        try {
          const settings = readSettings();
          if (settings && settings.file_assoc !== false) applyFileAssoc(true).catch(() => {});
        } catch (err) { console.warn('[file association]', err.code || err.message); }
      });
    }
  }
}

module.exports = { registerSettingsIpc };
