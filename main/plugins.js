// ============================================================
// 主进程插件服务：插件宿主、清单加载、插件 IPC 与渲染层事件桥
// ============================================================
'use strict';

const PluginHost = require('../plugin-host');
const Paths = require('./paths');
const Installer = require('./plugin-install');
const Registry = require('./plugin-registry');
const { apiCompatible } = require('../plugin-contract');
const semver = require('semver');
const { createHash } = require('node:crypto');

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

  function registerPluginsIpc({ center, net } = {}) {
    const downloader = require('./fast-download')({ fs, path, net });
    // 下载、确认后的落盘、回滚是独立事务。历史任务中不保存预览凭证或文件路径。
    async function mutation(kind, id, operation) {
      const task = center?.register({ kind, title: String(id), cancelable: false });
      try {
        const result = await operation();
        if (result.ok) task?.done();
        else task?.fail(result.error || result.code || 'PLUGIN_FAILED');
        return result;
      } catch (error) {
        task?.fail(error);
        throw error;
      }
    }
    try { fs.mkdirSync(PLUGINS_USER_DIR(), { recursive: true }); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    try { Installer.cleanupTrash(PLUGINS_USER_DIR()); } catch (e) { /* Optional cleanup or cache access. */ }
    function restoreSettings(id, snapshot) {
      const settings = readSettings();
      const plugins = { ...settings.plugins };
      if (snapshot === null) delete plugins[id];
      else plugins[id] = snapshot;
      writeSettings({ ...settings, plugins });
    }
    // Recovering an active version also starts a new worker. Keep the operation
    // locked until that worker has registered its commands and UI.
    async function reloadPlugin(id, dir) {
      pluginHost.loadAll();
      if (dir) await pluginHost.waitUntilReady(id, dir);
    }
    const activation = {
      appVersion: app.getVersion(), userPluginsDir: PLUGINS_USER_DIR(),
      snapshotSettings: (id) => structuredClone(readSettings()?.plugins?.[id] ?? null),
      restoreSettings,
      beforeReplace: (id) => pluginHost.quiesce(id),
      reload: reloadPlugin,
      verifyInstalled: reloadPlugin,
    };
    Registry.recover(PLUGINS_USER_DIR(), restoreSettings);
    pluginHost.setRoots([PLUGINS_USER_DIR(), path.join(__dirname, '..', 'plugins')]);
    pluginHost.loadAll();
    const runtimeBusy = new Set();

    function listPlugins() {
      const registry = Registry.read(PLUGINS_USER_DIR());
      return pluginHost.list().map(plugin => {
        const entry = registry.plugins[plugin.id];
        const active = !plugin.builtin && entry && !entry.removed && !entry.pendingActivation &&
          entry.version === plugin.version && entry.dir && plugin.dir &&
          path.resolve(PLUGINS_USER_DIR(), entry.dir) === path.resolve(plugin.dir);
        const previous = active && entry.rollback;
        const raw = active && entry.receipt;
        // Historical ZIP metadata only. Never expose registry settings or backup paths.
        const receipt = raw && ['platform', 'local'].includes(raw.source) &&
          ['valid', 'unsigned', 'unknown'].includes(raw.signature) && /^[a-f0-9]{64}$/.test(raw.sha256)
          ? { source: raw.source, sha256: raw.sha256, signature: raw.signature } : null;
        return { ...plugin, receipt, previousVersion: previous?.version || null };
      });
    }
    ipcMain.handle('plugins:list', listPlugins);
    ipcMain.handle('plugins:rollback', async (_event, id, expectedVersion) => {
      if (installJob || runtimeBusy.size) return busy;
      runtimeBusy.add(id);
      try { return await mutation('pluginRollback', id, () => Installer.rollback({ ...activation, id, expectedVersion })); }
      catch (error) { return { ok: false, code: 'ROLLBACK_FAILED', error: error.message }; }
      finally { runtimeBusy.delete(id); }
    });
    ipcMain.handle('plugins:setEnabled', async (_e, id, enabled) => {
      if (installJob || runtimeBusy.size) return { ok: false, code: 'BUSY' };
      runtimeBusy.add(id);
      try { return { ok: await pluginHost.setEnabled(id, !!enabled) }; }
      catch (error) { return { ok: false, code: 'ACTIVATION_FAILED', error: error.message }; }
      finally { runtimeBusy.delete(id); }
    });
    ipcMain.handle('plugins:invoke', (_e, id, cmd, payload) => pluginHost.invoke(id, cmd, payload));
    ipcMain.handle('plugins:getUi', (_e, id) => pluginHost.getUi(id));
    ipcMain.handle('plugins:rescan', () => {
      if (installJob || runtimeBusy.size) throw new Error('Plugin operation in progress');
      pluginHost.loadAll();
      return listPlugins();
    });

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
    const catalogRequests = new Map();
    async function fetchCatalog(url, channel) {
      const hash = createHash('sha256').update(url).digest('hex');
      let file, cached;
      try {
        file = path.join(Paths.cacheDir('plugin-catalog'), hash + '.json');
        cached = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (_) { /* Optional cleanup or cache access. */ }
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { accept: 'application/json' } });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const data = await response.json();
        if (!data || (data.channel && data.channel !== channel) || !Array.isArray(data.plugins)
            || data.plugins.some((p) => !p || typeof p.slug !== 'string' || typeof p.version !== 'string')) {
          throw new Error('Invalid plugin catalog');
        }
        const result = { url, channel, fetchedAt: Date.now(), plugins: data.plugins };
        if (file) {
          try {
            fs.writeFileSync(file + '.tmp', JSON.stringify(result));
            fs.renameSync(file + '.tmp', file);
          } catch (_) { /* Optional cleanup or cache access. */ }
        }
        return { ...result, ok: true, stale: false };
      } catch (error) {
        const valid = cached?.channel === channel && cached.url === url && Array.isArray(cached.plugins);
        return { ...(valid ? cached : {}), ok: valid, stale: valid, url, channel, code: 'CATALOG_UNAVAILABLE', error: error.message };
      }
    }
    ipcMain.handle('plugins:catalog', async (_e, channel) => {
      const ch = channel === 'beta' ? 'beta' : 'stable';
      const url = platformBase().replace(/\/+$/, '') + '/api/store/manifest/' + ch;
      if (!catalogRequests.has(url)) {
        catalogRequests.set(url, fetchCatalog(url, ch).finally(() => catalogRequests.delete(url)));
      }
      const result = await catalogRequests.get(url);
      const installed = new Map(Installer.listInstalled(PLUGINS_USER_DIR()).map((p) => [p.id, p.version]));
      return { ...result, plugins: result.plugins?.map((p) => {
        const range = p.manifest?.appVersionRange || p.appVersionRange;
        const current = installed.get(p.manifest?.id || p.slug);
        const apiOk = apiCompatible({ apiVersion: p.manifest?.apiVersion ?? p.apiVersion });
        return { ...p, appVersionRange: range || '', compatible: apiOk ? (range ? semver.satisfies(app.getVersion(), range, { includePrerelease: true }) : null) : false,
          installedVersion: current, update: !!(semver.valid(current) && semver.valid(p.version) && semver.gt(p.version, current)),
          downgrade: !!(semver.valid(current) && semver.valid(p.version) && semver.lt(p.version, current)) };
      }) };
    });

    let installJob = null;
    const busy = { ok: false, code: 'BUSY' };
    const installOptions = () => ({
      userPluginsDir: PLUGINS_USER_DIR(),
      publicKey: String(readSettings?.()?.plugin_signing_pubkey || process.env.FUFUMIDI_PLUGIN_PUBKEY || ''),
    });
    // A reload or renderer crash can destroy the owning document without
    // destroying its WebContents. Same-page route changes keep the preview.
    const ownerGone = ['destroyed', 'render-process-gone', 'did-navigate'];
    function clearJob(job) {
      if (job.token) Installer.discard(job.token);
      for (const name of ownerGone) job.sender.removeListener(name, job.onOwnerGone);
      if (installJob === job) installJob = null;
    }
    async function prepareInstall(event, prepare, slug) {
      if (installJob || runtimeBusy.size) return busy;
      const job = installJob = { sender: event.sender, token: '', installing: false };
      const ctrl = new AbortController();
      const abort = () => {
        ctrl.abort();
        clearJob(job);
      };
      const task = slug && center ? center.register({
        kind: 'pluginDownload', title: String(slug), cancelable: true, onCancel: abort,
      }) : null;
      job.onOwnerGone = () => {
        if (job.installing) return;
        if (task && !job.token) task.cancel();
        else abort();
      };
      for (const name of ownerGone) job.sender.once(name, job.onOwnerGone);
      try {
        const result = await prepare({
          signal: ctrl.signal, downloader,
          onProgress: (size, total) => {
            if (total > 0) task?.progress(Math.min(0.99, size / total));
          },
        });
        job.token = result.token || '';
        if (!result.ok || installJob !== job) {
          clearJob(job);
          if (ctrl.signal.aborted || result.code === 'CANCELED') {
            if (task) center.markCanceled(task.id);
            return { ok: false, code: 'CANCELED' };
          }
          task?.fail(result.error || result.code || 'PACKAGE_READ_FAILED');
          return result;
        }
        const { existing, manifest } = result;
        job.id = manifest.id;
        const downgrade = !!(semver.valid(existing?.version) && semver.valid(manifest.version)
          && semver.lt(manifest.version, existing.version));
        task?.done();
        return { ...result, downgrade, ...(task ? { taskId: task.id } : {}) };
      } catch (error) {
        clearJob(job);
        if (ctrl.signal.aborted) return { ok: false, code: 'CANCELED' };
        task?.fail(error);
        return { ok: false, code: 'PACKAGE_READ_FAILED', error: error.message };
      }
    }
    ipcMain.handle('plugins:installFromPlatform', (event, slug, version, expectedId) => {
      const baseUrl = platformBase();
      return prepareInstall(event, async (transfer) => {
        const result = await Installer.download({ ...installOptions(), ...transfer, baseUrl, slug, version, expectedId });
        return result.ok ? { ...result, sourceHost: new URL(baseUrl).host } : result;
      }, slug);
    });
    ipcMain.handle('plugins:importZip', (event) => prepareInstall(event, async () => {
      const { dialog } = require('electron');
      const result = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'ZIP', extensions: ['zip'] }] });
      if (result.canceled || !result.filePaths.length) return { ok: false, code: 'CANCELED' };
      return Installer.importLocal({ ...installOptions(), filePath: result.filePaths[0] });
    }));
    ipcMain.handle('plugins:confirmInstall', async (event, token, overwrite, allowDowngrade) => {
      const job = installJob;
      if (!job || job.sender !== event.sender || job.token !== token || !token || job.installing) return busy;
      job.installing = true;
      try {
        const result = await mutation('pluginInstall', job.id, () => Installer.install({
          token, overwrite: overwrite === true, allowDowngrade: allowDowngrade === true,
          ...activation,
        }));
        return { ...result, plugin: pluginHost.list().find((p) => p.id === result.id) || null };
      } catch (error) {
        return { ok: false, code: 'INSTALL_FAILED', error: error.message };
      } finally { clearJob(job); }
    });
    ipcMain.handle('plugins:uninstall', async (_e, id, opts) => {
      if (installJob || runtimeBusy.size) return busy;
      runtimeBusy.add(id);
      try {
        const keepSettings = !!(opts && opts.keepSettings);
        const pid = String(id || '');
        if (!pid) return { ok: false, error: '缺少插件 id' };
        if (pluginHost.isBuiltin && pluginHost.isBuiltin(pid)) {
          await pluginHost.setEnabled(pid, false);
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
            if (writeSettings) writeSettings({ ...s, ...patch });
          } catch (e) { /* Optional cleanup or cache access. */ }
          pluginHost.loadAll();
        }
        if (!r.ok) pluginHost.loadAll();
        return r;
      } catch (error) {
        pluginHost.loadAll();
        return { ok: false, code: 'UNINSTALL_FAILED', error: error.message };
      } finally { runtimeBusy.delete(id); }
    });

    ipcMain.handle('plugins:cancelInstall', (event, token) => {
      const job = installJob;
      if (!job || job.sender !== event.sender || job.token !== token || job.installing) return false;
      clearJob(job);
      return true;
    });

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
