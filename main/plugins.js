// ============================================================
// 主进程插件服务：插件宿主、清单加载、插件 IPC 与渲染层事件桥
// ============================================================
'use strict';

const PluginHost = require('../plugin-host');
const Paths = require('./paths');
const Installer = require('./plugin-install');

/**
 * 插件平台地址。
 * 正式地址是自有域名 platform.fufumidi.de5.net（已 CNAME 到本 Worker）。
 * 自建平台时在设置里用 plugin_platform_url 覆盖。
 */
const DEFAULT_PLATFORM_URL = 'https://platform.fufumidi.de5.net';

function createPluginService({ app, path, fs, shell, ipcMain, BrowserWindow, readSettings, writeSettings, spawnEngine }) {
  const PLUGINS_USER_DIR = () => path.join(app.getPath('userData'), 'fufumidi', 'plugins');

  let currentSongMeta = null;

  function sendToAll(channel, payload) {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send(channel, payload);
    }
  }

  const pluginHost = new PluginHost({
    getSettings: readSettings,
    saveSettings: writeSettings,
    spawnEngine: (args, opts) => spawnEngine(args, opts),
    broadcast: sendToAll,
    getSongMeta: () => currentSongMeta,
  });

  function registerPluginsIpc() {
    try { fs.mkdirSync(PLUGINS_USER_DIR(), { recursive: true }); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    try { Installer.cleanupTrash(PLUGINS_USER_DIR()); } catch (e) {}
    pluginHost.setRoots([PLUGINS_USER_DIR(), path.join(__dirname, '..', 'plugins')]);
    pluginHost.loadAll();

    ipcMain.handle('plugins:list', () => pluginHost.list());
    ipcMain.handle('plugins:setEnabled', (_e, id, enabled) => pluginHost.setEnabled(id, !!enabled));
    ipcMain.handle('plugins:invoke', (_e, id, cmd, payload) => pluginHost.invoke(id, cmd, payload));
    ipcMain.handle('plugins:getUi', (_e, id) => pluginHost.getUi(id));
    ipcMain.handle('plugins:rescan', () => { pluginHost.loadAll(); return pluginHost.list(); });

    // ---- 插件市场安装 ----
    // 两段式：download 只落缓存并回报包内清单，install 在用户确认后才解压落地。
    // 平台目前没有发布签名，所以中间那步「让人看清包里有什么」不能省。
    const platformBase = () => {
      try {
        const s = readSettings ? readSettings() : {};
        const u = s && s.plugin_platform_url && String(s.plugin_platform_url).trim();
        return u || DEFAULT_PLATFORM_URL;
      } catch (e) { return DEFAULT_PLATFORM_URL; }
    };

    /**
     * 插件中心目录：GET {baseUrl}/api/store/manifest/{channel}
     * 在主进程里取（渲染进程直连会撞 CSP / CORS），失败**如实回报**而不是空列表 ——
     * 界面要能区分「平台连不上」和「平台上一个插件都没有」。
     */
    ipcMain.handle('plugins:catalog', async (_e, channel) => {
      const ch = channel === 'beta' ? 'beta' : 'stable';
      const url = platformBase().replace(/\/+$/, '') + '/api/store/manifest/' + ch;
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 15000);
        let res;
        try {
          res = await fetch(url, { signal: ac.signal, headers: { accept: 'application/json' } });
        } finally { clearTimeout(timer); }
        if (!res.ok) return { ok: false, error: '插件中心返回 ' + res.status, url };
        const j = await res.json();
        return {
          ok: true,
          url,
          channel: j.channel || ch,
          generatedAt: j.generatedAt || '',
          plugins: Array.isArray(j.plugins) ? j.plugins : [],
        };
      } catch (e) {
        return {
          ok: false,
          url,
          error: (e && e.name === 'AbortError') ? '连接插件中心超时（15s）' : String((e && e.message) || e),
        };
      }
    });

    ipcMain.handle('plugins:installFromPlatform', async (_e, slug, version) => {
      const st = readSettings ? (readSettings() || {}) : {};
      const publicKey = String(st.plugin_signing_pubkey || process.env.FUFUMIDI_PLUGIN_PUBKEY || '');
      const r = await Installer.download({
        baseUrl: platformBase(),
        slug,
        version,
        userPluginsDir: PLUGINS_USER_DIR(),
        publicKey,
      });
      if (!r.ok) return r;
      // 记下用户装这个插件的意图：rescan 后据此回报「新装/升级」
      try {
        const s = readSettings ? (readSettings() || {}) : {};
        const store = Object.assign({}, s.plugin_installs || {});
        store[slug] = { version: r.manifest && r.manifest.version, at: Date.now() };
        if (writeSettings) writeSettings({ plugin_installs: store });
      } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
      return r;
    });

    ipcMain.handle('plugins:confirmInstall', async (_e, token, overwrite) => {
      const r = await Installer.install({
        token,
        overwrite: !!overwrite,
        userPluginsDir: PLUGINS_USER_DIR(),
        beforeReplace: (id) => pluginHost.quiesce(id),
      });
      // 失败时也重扫，避免旧插件被 quiesce 后从列表消失
      const list = pluginHost.loadAll();
      if (!r.ok) return { ...r, total: list.length };
      const activated = list.find((p) => p.id === r.id) || null;
      return { ...r, activated, total: list.length };
    });

    ipcMain.handle('plugins:uninstall', async (_e, id, opts) => {
      const keepSettings = !!(opts && opts.keepSettings);
      const pid = String(id || '');
      if (!pid) return { ok: false, error: '缺少插件 id' };
      if (pluginHost.isBuiltin && pluginHost.isBuiltin(pid)) {
        pluginHost.setEnabled(pid, false);
        return { ok: false, error: '这是内置插件，不能卸载；已将它禁用。', builtin: true, disabled: true };
      }
      await pluginHost.quiesce(pid);
      const r = Installer.remove({ userPluginsDir: PLUGINS_USER_DIR(), id: pid });
      if (r.ok) {
        try {
          const s = readSettings ? (readSettings() || {}) : {};
          const enabled = Array.isArray(s.plugins_enabled) ? s.plugins_enabled.filter((x) => String(x) !== pid) : [];
          const installs = Object.assign({}, s.plugin_installs || {});
          delete installs[pid];
          const patch = { plugins_enabled: enabled, plugin_installs: installs };
          if (!keepSettings && s.plugins && s.plugins[pid]) {
            const plugins = Object.assign({}, s.plugins);
            delete plugins[pid];
            patch.plugins = plugins;
          }
          if (writeSettings) writeSettings(patch);
        } catch (e) {}
        pluginHost.loadAll();
      }
      return r;
    });

    ipcMain.handle('plugins:cancelInstall', (_e, token) => Installer.discard(token));

    ipcMain.handle('plugins:installedList', () => ({
      ok: true,
      dir: PLUGINS_USER_DIR(),
      plugins: Installer.listInstalled(PLUGINS_USER_DIR()),
    }));

    ipcMain.handle('plugins:openDir', () => {
      try { fs.mkdirSync(PLUGINS_USER_DIR(), { recursive: true }); shell.openPath(PLUGINS_USER_DIR()); return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; }
    });
    // 「插件网」入口：给第三方作者一个直达发布/管理页面的按钮。
    // 只允许打开本平台上的相对路径（白名单形式），不接收任意 URL ——
    // 渲染进程能传什么就开什么的话，等于把 shell.openExternal 暴露给页面。
    ipcMain.handle('plugins:openPlatform', (_e, rel) => {
      try {
        const base = platformBase().replace(/\/+$/, '');
        let p = String(rel || '/');
        if (!p.startsWith('/')) p = '/' + p;
        if (p.length > 120 || /[\s"'<>]/.test(p)) p = '/';
        const url = base + p;
        shell.openExternal(url);
        return { ok: true, url, base };
      } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
    });

    ipcMain.handle('plugins:platformInfo', () => {
      try {
        const base = platformBase().replace(/\/+$/, '');
        return { ok: true, base, host: base.replace(/^https?:\/\//, '') };
      } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
    });

    ipcMain.handle('plugins:openDocs', () => {
      try {
        const srcPath = path.join(__dirname, '..', 'plugins', 'plugin-dev.html');
        if (!fs.existsSync(srcPath)) return { ok: false, path: srcPath };
        // asar 归档内的文件无法用 shell.openPath 直接打开：先解出到数据根目录的 temp/ 再打开
        const docDir = path.join(Paths.tempDir(), 'FuFumidi-dev-doc');
        fs.mkdirSync(docDir, { recursive: true });
        const outPath = path.join(docDir, 'plugin-dev.html');
        fs.writeFileSync(outPath, fs.readFileSync(srcPath));
        shell.openPath(outPath);
        return { ok: true, path: outPath };
      } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
    });

    // 渲染层应用事件 → 插件事件钩子（song-loaded / view-changed / transcribe-done / refine-done …）
    ipcMain.on('app:event', (_e, ev, payload) => {
      if (ev === 'song-loaded') currentSongMeta = payload || currentSongMeta;
      pluginHost.emit(ev, payload);
    });
  }

  return { pluginHost, PLUGINS_USER_DIR, registerPluginsIpc };
}

module.exports = { createPluginService };
