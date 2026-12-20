// ============================================================
// 主进程更新服务：GitHub releases 检查 / 下载 / 打开
// ============================================================
'use strict';
const Paths = require('./paths');
const DS = require('./download-source');
const createFastDownload = require('./fast-download');
const UpdateTransaction = require('./update-transaction');
const ST = require('./update-speedtest');
const UC = require('./update-channel');
const { fetchManifest, verifyManifest } = require('./update_sign');

// ── 更新通道 ────────────────────────────────────────────────────────────────
// stable：用 GitHub 的 releases/latest 锚点。该端点会自动跳过 prerelease，
//         所以测试版永远不会顶掉正式用户看到的版本。
// beta  ：用固定 tag `beta` 的 release，每次内测以同一资产名覆盖上传。
//         必须是固定 tag —— kachina 更新器的源地址编译在 exe 里，只能靠
//         `--source <id>` 选源，没法在运行时换成带版本号的动态 URL。
const GH_REPO = 'qdTXTbp/FuFumidi';
const GH_WEB = 'https://github.com/' + GH_REPO + '/';
const GH_API = 'https://api.github.com/repos/' + GH_REPO + '/';
const UA = 'FuFumidi/3.1.16';

// 镜像前缀（空串 = 官方直连）。id 与 build/kachina.config.json 的 source 一一对应，
// 测试通道的 id 加 -beta 后缀（ghfast-beta …）。
const UPDATE_MIRRORS = [
  { id: 'ghfast', prefix: 'https://ghfast.top/', label: 'ghfast.top', kind: 'mirror' },
  { id: 'ghproxy', prefix: 'https://gh-proxy.com/', label: 'gh-proxy.com', kind: 'mirror' },
  { id: 'ghproxy-net', prefix: 'https://ghproxy.net/', label: 'ghproxy.net', kind: 'mirror' },
  { id: 'github', prefix: '', label: 'GitHub 官方', kind: 'github' },
];
// 更新包下载地址 / 版本查询接口，按通道取值
const CHANNEL_ASSET_PATH = {
  stable: 'releases/latest/download/FuFumidi.Install.exe',
  beta: 'releases/download/beta/FuFumidi.Install.exe',
};
const CHANNEL_API_PATH = {
  stable: 'releases/latest',
  beta: 'releases?per_page=20',
};
// 测试通道的版本 tag 形如 v4.4.0-beta.1 / -rc.2 / -alpha.3
// ★ 2026-11-07：只认 beta|rc 是漏洞 —— 线上实际发过 v6.5.0-alpha.3，
//   beta 用户看不到它还其次，更要命的是这类 tag 混进正式通道时不会被识别成预发布。
//   统一交给 update-channel.js 判定（alpha/beta/rc/dev/preview/nightly 都算预发布）。

function normChannel(v) { return UC.normChannel(v); }
function sourceIdOf(mirrorId, channel) { return normChannel(channel) === 'beta' ? mirrorId + '-beta' : mirrorId; }

function registerUpdateIpc({ ipcMain, shell, dialog, BrowserWindow, app, path, fs, net, readSettings, writeSettings, getDb }) {
  // 统一高速下载器（规范入口，见 docs/DOWNLOADS.md）
  const FastDL = createFastDownload({ net, fs, path });
  // 当前下载源偏好：'auto' | 'cnb' | 'github'（见 main/download-source.js）
  function pref() {
    try { return DS.sourceOf(readSettings?.()); } catch (e) { return 'auto'; }
  }
  // 用户测速后手动选定的线路（持久化在设置里）。它只是**提到最前**、不是"锁定"：
  // 不可达时后面的回退链照旧生效（这是安全属性，别改成硬绑定）。
  function preferred() {
    try { return String(readSettings?.()?.update_preferred_source || ''); } catch (e) { return ''; }
  }
  // 某个通道下、按偏好排序的更新源（CNB 国内 / GitHub 镜像 · 官方）
  function orderedUpdateSources(channel) {
    const ch = normChannel(channel);
    const cnb = { id: sourceIdOf('cnb', ch), uri: ch === 'beta' ? DS.cnbTagUrl('beta', 'FuFumidi.Install.exe') : DS.cnbLatestUrl('FuFumidi.Install.exe'), label: 'CNB 国内源', kind: 'cnb' };
    const gh = UPDATE_MIRRORS.map(m => ({ id: sourceIdOf(m.id, ch), uri: m.prefix + GH_WEB + CHANNEL_ASSET_PATH[ch], label: m.label, kind: m.kind }));
    const github = gh[gh.length - 1];            // 官方直连（UPDATE_MIRRORS 末位 prefix 为空）
    const mirrors = gh.slice(0, gh.length - 1);  // 国内加速镜像
    // 国内优先：[CNB, 镜像…, GitHub 官方]；全球优先：[GitHub 官方, 镜像…, CNB 兜底]
    const source = pref();
    const order = DS.preferCnb(source) ? [cnb, ...gh] : [github, ...mirrors, cnb];
    const pin = preferred();
    // Older settings could keep a contradictory pin after clicking 国内 / 全球.
    return ST.orderCandidates(order, source === 'auto' || pin === sourceIdOf(source, ch) ? pin : '');
  }

  // Use the same route list for speed tests, manifests, signed archives and
  // installers. Match the outer host, never "github.com" inside a proxy URL.
  function orderUpdateUrls(channel, candidates) {
    const rank = new Map(orderedUpdateSources(channel).map((line, i) => [new URL(line.uri).origin, i]));
    const priority = url => {
      try { return rank.get(new URL(url).origin) ?? rank.size; }
      catch (_) { return rank.size; }
    };
    return [...new Set(candidates.filter(Boolean))].sort((a, b) => priority(a) - priority(b));
  }

  function transferOptions(channel, candidates) {
    const urls = orderUpdateUrls(channel, candidates);
    return { urls, preferredUrl: urls[0], concurrency: 6 };
  }

  function orderedGithubMirrors(channel) {
    const ch = normChannel(channel);
    return orderedUpdateSources(ch).flatMap(line =>
      UPDATE_MIRRORS.filter(m => sourceIdOf(m.id, ch) === line.id));
  }
  // 从 CNB 的 latest.yml 读最新版本（公开地址，无需认证），合成 GitHub release 同构对象
  async function fetchCnbRelease(channel, signal) {
    signal?.throwIfAborted();
    const ch = normChannel(channel);
    const versionUrl = ch === 'beta' ? DS.cnbTagUrl('beta', 'latest.yml') : DS.cnbVersionUrl();
    const ctrl = new AbortController(); const to = setTimeout(() => ctrl.abort(), 12000);
    let text;
    try {
      const r = await net.fetch(versionUrl, { headers: { 'user-agent': UA }, signal: AbortSignal.any([ctrl.signal, signal]) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      text = await r.text();
    } finally { clearTimeout(to); }
    const m = String(text).match(/^version:\s*["']?([^\s"']+)/m);
    if (!m) throw new Error('CNB 版本信息缺失');
    const ver = m[1].replace(/^v/i, '');
    if (require('semver').valid(ver) !== ver) throw new Error('CNB 版本号无效');
    const tag = 'v' + ver;
    // ★ 2026-11-07 通道串味修复：CNB 的 latest 锚点可能被测试版发布短暂顶替
    //   （发布侧误用 make_latest / 镜像缓存）。正式通道读到预发布版本时视为该源无效，
    //   绝不能把它作为一个候选交给"取最大"比较 —— 6.5.0-beta.1 > 6.4.5 会直接胜出。
    if (ch === 'stable' && UC.isPrereleaseTag(tag)) {
      throw new Error('CNB latest 锚点指向预发布版本 ' + tag + '，正式通道忽略该源');
    }
    const instUrl = UC.isPrereleaseTag(tag) ? DS.cnbTagUrl('beta', 'FuFumidi.Install.exe') : DS.cnbLatestUrl('FuFumidi.Install.exe');
    return {
      tag_name: tag,
      body: '',
      prerelease: UC.isPrereleaseTag(tag),
      assets: [{ name: 'FuFumidi.Install.exe', browser_download_url: instUrl, size: 0 }],
    };
  }

  // HEAD 探测可用下载源（每个 6s 超时），失败自动换下一个；全部失败回退最近可达源，再退官方直连
  function pickBetaRelease(list) {
    if (!Array.isArray(list)) return null;
    for (const r of list) {
      if (!r || !r.tag_name) continue;
      // 固定锚点 release（tag 就叫 `beta`）只承载分发资产，不对应版本 → 必须先排除。
      // GitHub 上它是 prerelease:true，若只按标记挑会把它当成"测试版 v1"返回，
      // 版本号解析成 `beta`，前端比较直接失效。
      if (/^beta$/i.test(String(r.tag_name).trim())) continue;
      // 预发布判定同时看 prerelease 标记与 tag 名：远端曾把 v6.5.0-alpha.2 标成
      // **非 prerelease** 的正式 release，只看标记会把它当成正式版放进来。
      if (UC.isPrereleaseTag(r.tag_name) || (r.prerelease && /^v?\d+\.\d+\.\d+/.test(String(r.tag_name)))) return r;
    }
    return null;
  }

  // 拉某个通道的 release（多镜像回退）
  async function fetchChannelRelease(channel, signal) {
    const ch = normChannel(channel);
    let lastErr = null;
    for (const m of orderedGithubMirrors(ch)) {
      signal.throwIfAborted();
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 12000);
      try {
        const r = await net.fetch(m.prefix + GH_API + CHANNEL_API_PATH[ch], { headers: { 'user-agent': UA }, signal: AbortSignal.any([ctrl.signal, signal]) });
        if (!r.ok) { lastErr = new Error('HTTP ' + r.status); continue; }
        const d = await r.json();
        const rel = ch === 'beta' ? pickBetaRelease(d) : d;
        if (!rel || !rel.tag_name) { lastErr = new Error('该源无可用版本'); continue; }
        // ★ 通道硬约束：正式通道只接受正式版。GitHub 的 releases/latest 端点本应跳过
        //   prerelease，但第三方镜像可能缓存了旧响应、发布侧也可能把 alpha 标成正式 release。
        //   这里不信任上游标记，自己再判一次：tag 带预发布后缀就换下一个源。
        if (!UC.allowsRelease(ch, rel)) {
          lastErr = new Error('镜像 ' + m.id + ' 返回了不属于 ' + ch + ' 通道的版本 ' + rel.tag_name);
          continue;
        }

        return rel;
      } catch (e) { lastErr = e; }
      finally { clearTimeout(to); }
    }
    throw lastErr || new Error('无法访问 GitHub');
  }

  // 语义化版本比较（与 frontend/src/core/version.js 同规则；主进程不能 import 前端代码）
  // 支持 x.y.z[-pre]，预发布小于同号正式版；比较失败视为相等（让调用方走"多源取最大"兜底）
  function cmpSemver(a, b) {
    const parse = (v) => {
      const s = String(v || '').replace(/^v/i, '').trim();
      const m = s.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/);
      if (!m) return null;
      return {
        nums: [parseInt(m[1], 10) || 0, parseInt(m[2], 10) || 0, parseInt(m[3], 10) || 0],
        pre: m[4] ? m[4].split('.') : [],
      };
    };
    const A = parse(a), B = parse(b);
    if (!A || !B) return 0;
    for (let i = 0; i < 3; i++) {
      if (A.nums[i] !== B.nums[i]) return A.nums[i] < B.nums[i] ? -1 : 1;
    }
    if (!A.pre.length && !B.pre.length) return 0;
    if (!A.pre.length) return 1;
    if (!B.pre.length) return -1;
    const n = Math.max(A.pre.length, B.pre.length);
    for (let i = 0; i < n; i++) {
      const x = A.pre[i], y = B.pre[i];
      if (x === undefined) return -1;
      if (y === undefined) return 1;
      const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
      if (xn && yn) { const d = Number(x) - Number(y); if (d) return d < 0 ? -1 : 1; }
      else if (xn !== yn) return xn ? -1 : 1;
      else if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  }

  // 决定该给用户报哪个版本。
  // ★ 2026-11-07（用户报障「没选测试版却收到测试版更新，而且更新失败」）：
  //   上一版这里改成"CNB 与 GitHub 都查、取版本更高的"，但**漏了按通道过滤候选**。
  //   只要某个源的 latest 锚点被测试版短暂顶替（发布侧误用 make_latest、镜像缓存），
  //   6.5.0-beta.1 > 6.4.5 就会胜出；而 CNB 合成对象没有 prerelease 字段，
  //   `channel` 被判成 stable → 更新器拿正式锚点的包去装测试版 → metadata 缺失/验签失败。
  //   现在取最大之前先按通道过滤（正式通道只留正式版），并且 channel 一律由
  //   release 本身（tag 名 + 标记）决定，不再相信调用方传进来的通道。
  async function resolveRelease(channel, expected = '', signal) {
    const ch = normChannel(channel);
    const ctrl = new AbortController();
    const request = signal ? AbortSignal.any([signal, ctrl.signal]) : ctrl.signal;
    let grace;
    // Compare both feeds when available. Once the selected feed is valid, a
    // stalled secondary feed must not block it for four serial 12 s timeouts.
    const read = async (via, lookup) => {
      try {
        const release = ch === 'beta'
          ? await lookup(ch, request).catch(() => lookup('stable', request))
          : await lookup(ch, request);
        const selected = orderedUpdateSources(ch)[0].kind === 'cnb' ? 'cnb' : 'github';
        if (!grace && UC.allowsRelease(ch, release) &&
            (!expected || release.tag_name.replace(/^v/i, '') === expected)) {
          grace = setTimeout(() => ctrl.abort(), via === selected ? 1500 : 4500);
        }
        return { release, via };
      } catch (err) {
        if (!request.aborted) {
          try { require('./log').write('WARN', 'update metadata', via + ': ' + (err.code || err.name)); }
          catch (_) { /* Logging must not block the other source. */ }
        }
        return null;
      }
    };
    let settled;
    try {
      settled = await Promise.all([read('cnb', fetchCnbRelease), read('github', fetchChannelRelease)]);
    } finally {
      clearTimeout(grace);
      ctrl.abort();
    }
    // 硬闸门：不属于本通道的 release 一律丢弃，不参与版本比较。
    const hits = settled.filter(Boolean).filter((h) => {
      const ok = UC.allowsRelease(ch, h.release);
      if (!ok) {
        try { require('./log').write('WARN', 'update channel guard',
          '丢弃越界版本：' + h.release.tag_name + '（来源 ' + h.via + '，通道 ' + ch + '）'); } catch (_) { /* log failure ignored */ }
      }
      return ok;
    });
    if (!hits.length) throw new Error('该更新通道没有可用版本（CNB 与 GitHub 均无符合通道的 release）');
    // 取版本更高的源；同版优先 GitHub（有 body 说明）
    let best = hits[0];
    for (const h of hits.slice(1)) {
      const c = cmpSemver(h.release.tag_name, best.release.tag_name);
      if (c > 0 || (c === 0 && best.via === 'cnb' && h.via === 'github')) best = h;
    }
    // ★ 命中通道以 release 自身为准：测试通道下若当时没有测试版而回退到正式版，
    //   必须返回 stable，让下载/验签/更新器都走正式锚点，否则必然装错包。
    const channelHit = UC.channelOfRelease(best.release);
    const cnb = hits.some(h => h.via === 'cnb' && h.release.tag_name === best.release.tag_name &&
      UC.channelOfRelease(h.release) === channelHit);
    return { release: best.release, channel: channelHit, cnb, via: best.via };
  }

  function matchesPackage(manifest, file, target) {
    return manifest && manifest.file === file && manifest.version === target &&
      Number.isSafeInteger(manifest.size) && manifest.size > 0 && manifest.size <= 1400 * 1024 * 1024;
  }

  async function packageManifest(urls, file, target) {
    for (const url of urls) {
      const manifest = await fetchManifest([url], net);
      if (matchesPackage(manifest, file, target) && manifest.sig && manifest.sha256) return manifest;
    }
    return null;
  }

  // latest.yml lists the installer, not signed transaction bundles. Probe only
  // the two canonical manifest names for this base and target. Never derive a
  // download URL from a manifest field or mix stable and beta anchors.
  async function transactionPackages({ release, channel, cnb }, current) {
    const known = UpdateTransaction.packagesFor(release.assets, current);
    const target = String(release.tag_name || '').replace(/^v/i, '');
    if (require('semver').valid(target) !== target || cmpSemver(target, current) <= 0) return known;
    const tagUrl = name => DS.cnbTagUrl('v' + target, name);
    const anchorUrl = name => channel === 'beta' ? DS.cnbTagUrl('beta', name) : DS.cnbLatestUrl(name);
    const urls = asset => {
      const gh = DS.githubMirrorCandidates(asset.browser_download_url);
      // A slow/stale CNB latest pointer must never substitute another version.
      // A tagged URL is still safe to try for a known, signed release.
      const cn = cnb ? [tagUrl(asset.name), anchorUrl(asset.name)] : [tagUrl(asset.name)];
      return orderUpdateUrls(channel, [...cn, ...gh]);
    };
    if (!cnb) return known.map(pkg => ({ ...pkg, manifestUrls: urls(pkg.signed), downloadUrls: urls(pkg.asset) }));
    const names = [
      'FuFumidi.Update.from-' + current + '.zip', 'update-transaction-from-' + current + '.json',
      UpdateTransaction.FILE, UpdateTransaction.MANIFEST,
    ];
    const candidates = UpdateTransaction.packagesFor(names.map(name => ({ name, browser_download_url: tagUrl(name) })), current);
    const packages = await Promise.all(candidates.map(async pkg => {
      const listed = known.find(item => item.file === pkg.file);
      if (listed) {
        // GitHub metadata may work even when its asset hosts are blocked.
        return { ...listed, manifestUrls: urls(listed.signed), downloadUrls: urls(listed.asset) };
      }
      for (const link of [tagUrl, anchorUrl]) {
        const manifest = await packageManifest([link(pkg.manifest)], pkg.file, target);
        if (!manifest) continue;
        // This is only discovery. Re-resolve on launch, and verify both the
        // actual archive hash and signature before preparing any staged files.
        return { ...pkg, asset: { ...pkg.asset, size: manifest.size }, manifestData: manifest,
          downloadUrls: [link(pkg.file), ...DS.githubMirrorCandidates(GH_WEB + 'releases/download/v' + target + '/' + pkg.file)] };
      }
      return null;
    }));
    return packages.filter(Boolean);
  }

  function regularArchive(file) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    return stat?.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 ? stat : null;
  }

  async function verifyArchive(dest, manifest) {
    const before = regularArchive(dest);
    if (before?.size !== manifest.size) return { ok: false, error: '更新包不是独立的完整文件' };
    const result = await verifyManifest({ filePath: dest, manifest });
    if (!result.ok) return result;
    const after = regularArchive(dest);
    if (!after || ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].some(k => before[k] !== after[k])) {
      return { ok: false, error: '更新包在校验期间被替换' };
    }
    return result;
  }

  // Try cached delta and full archives before spending any download space. A
  // verified delta rejected by prepare() must never be downloaded again here.
  async function* transactionArchives(packages, target, validating) {
    if (!packages.length) return;
    const temp = Paths.tempDir();
    const cache = path.join(temp, 'fufumidi-update');
    const dir = path.join(cache, target);
    for (const folder of [temp, cache, dir]) {
      fs.mkdirSync(folder, { recursive: true });
      if (!fs.lstatSync(folder).isDirectory()) throw new Error('更新缓存目录无效');
    }
    const resolveManifest = pkg => pkg.manifestData || packageManifest(
      pkg.manifestUrls || DS.githubMirrorCandidates(pkg.signed.browser_download_url), pkg.file, target);
    const downloads = [];
    for (const pkg of packages) {
      const dest = path.join(dir, pkg.file);
      const stat = regularArchive(dest);
      const manifest = stat ? await resolveManifest(pkg) : undefined;
      if (manifest && manifest.size === stat.size) {
        validating();
        const verified = await verifyArchive(dest, manifest);
        if (verified.ok) {
          yield { pkg, dest, manifest, cached: true };
          continue;
        }
      }
      downloads.push({ pkg, dest, manifest });
    }
    for (const entry of downloads) {
      if (entry.manifest === undefined) entry.manifest = await resolveManifest(entry.pkg);
      yield entry;
    }
  }

  function assetForPlatform(release) {
    const p = process.platform, arch = process.arch;
    const assets = release.assets || [];
    if (p === 'win32') return assets.find(a => a.name === 'FuFumidi.Install.exe') || assets.find(a => /\.exe$/i.test(a.name));
    if (p === 'darwin') return assets.find(a => arch === 'arm64' ? /arm64.*.dmg$/i.test(a.name) : /.dmg$/i.test(a.name) && !/arm64/i.test(a.name));
    if (p === 'linux') return assets.find(a => /.AppImage$/i.test(a.name));
    return null;
  }
  // 按 tag 拉取 release 说明（更新完成后首次启动的更新日志补充，多镜像回退）
  async function fetchReleaseNotes(tag) {
    let lastErr = null;
    const endpoints = orderedGithubMirrors(currentChannel()).map(m => m.prefix + GH_API + 'releases/tags/' + tag);
    for (const u of endpoints) {
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 12000);
      try {
        const r = await net.fetch(u, { headers: { 'user-agent': UA }, signal: ctrl.signal });
        if (!r.ok) { lastErr = new Error('HTTP ' + r.status); continue; }
        const d = await r.json();
        if (d && d.tag_name) return d;
      } catch (e) { lastErr = e; }
      finally { clearTimeout(to); }
    }
    throw lastErr || new Error('无法访问 GitHub');
  }

  function transferStats(p) {
    return { host: p?.host || '', speed: p?.received && p.speed > 0 ? Math.round(p.speed) : 0 };
  }

  function sendUpdateProgress(win, received, total, done, p) {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('update:progress', { received, total, ...transferStats(p), percent: total ? Math.min(99, Math.round(received / total * 100)) : 0, done: !!done });
  }

  // 主进程下载完整离线安装包（多镜像回退 + 进度 + 大小校验）。
  // 关键：下载只写临时目录，失败/中断不影响当前安装——绝不边下边改已安装文件
  /** 更新包签名清单候选地址（CNB latest/beta + GitHub latest/beta + 镜像） */
  function updateManifestUrls(channel) {
    const ch = normChannel(channel);
    const gh = ch === 'beta'
      ? 'https://github.com/' + GH_REPO + '/releases/download/beta/update-manifest.json'
      : 'https://github.com/' + GH_REPO + '/releases/latest/download/update-manifest.json';
    const cnb = ch === 'beta'
      ? DS.cnbTagUrl('beta', 'update-manifest.json')
      : DS.cnbLatestUrl('update-manifest.json');
    return orderUpdateUrls(ch, [cnb, ...DS.githubMirrorCandidates(gh)]);
  }
  function currentChannel() {
    try { return normChannel(readSettings?.()?.update_channel); } catch (e) { return 'stable'; }
  }

  async function downloadInstallPackage(url, win, channel) {
    // 按下载源偏好排序：国内优先 → CNB 打头；全球优先 → GitHub（含镜像）打头。
    // githubMirrorCandidates 对非 GitHub 地址原样返回，避免把 CNB 地址套上 gh 镜像前缀。
    // ★ 通道必须与本次检查命中的版本一致：以前这里无条件用 CNB 的 latest 锚点，
    //   测试通道下会拿正式包去配测试版验签清单 → 签名校验失败 / 装错版本。
    const ch = normChannel(channel || currentChannel());
    const cnbUrl = ch === 'beta'
      ? DS.cnbTagUrl('beta', 'FuFumidi.Install.exe')
      : DS.cnbLatestUrl('FuFumidi.Install.exe');
    const official = url.startsWith(GH_WEB + 'releases/') ? url : GH_WEB + CHANNEL_ASSET_PATH[ch];
    const mirrors = [cnbUrl, ...DS.githubMirrorCandidates(official)];
    // 优先写数据根目录的 temp/（不占 C 盘）；该目录已在 kachina.config.json 的
    // ignoreFolderPath 中，更新器不会在替换安装目录时把它删掉。不可写时回退系统 Temp。
    let dest = path.join(Paths.tempDir(), 'fufumidi-update', 'FuFumidi.Install.exe');
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
    } catch (_) {
      dest = path.join(app.getPath('temp'), 'fufumidi-update', 'FuFumidi.Install.exe');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
    }
    // 安装包百兆起步，单连接要几分钟；统一入口会先测速、再按需分段并发（Release 资产支持 Range）。
    // 仍然只写 temp 目录，失败/中断不影响当前安装。
    try {
      const r = await FastDL.downloadFast({
        ...transferOptions(ch, mirrors),
        dest,
        minSize: 10 * 1024 * 1024,   // 安装包不可能小于 10MB：过小必是错误页
        headers: { 'user-agent': 'FuFumidi' },
        label: 'FuFumidi.Install.exe',
        onProgress: (p) => { if (!p.done) sendUpdateProgress(win, p.received || 0, p.total || 0, false, p); },
      });
      sendUpdateProgress(win, r.size, r.size, true, r);
      // Fail closed: an installer that cannot be tied to a valid signed manifest
      // must never be handed to the updater. Older manifests without this file
      // are no longer accepted by the legacy download path; the signed
      // transaction path below enforces the same rule without exceptions.
      let manifest = null;
      try { manifest = await fetchManifest(updateManifestUrls(ch), net); }
      catch (e) { console.warn('[update] manifest lookup failed: ' + String((e && e.message) || e)); }
      if (!manifest) {
        try { fs.rmSync(dest, { force: true }); } catch (_) { /* installer already absent */ }
        return { ok: false, verified: false, error: '缺少更新签名清单，已拒绝未校验的安装包' };
      }
      const v = await verifyManifest({ filePath: dest, manifest });
      if (!v.ok) {
        try { fs.rmSync(dest, { force: true }); } catch (_) { /* installer cleanup best-effort */ }
        return { ok: false, error: '安装包签名校验失败：' + v.error, verified: false };
      }
      console.log('[update] 安装包签名验证通过：v' + v.version + ' · ' + v.sha256);
      return { ok: true, path: dest, size: r.size, segments: r.segments, verified: true };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  // ── 线路测速（BetterGI / FufuLauncher 式：列表 + 延迟 + 速率）─────────────
  // 每条线路只取 SPEEDTEST_BYTES 就断开，并在取够后主动 cancel ——
  // 测速不该把 150 MB 的安装包下完（这是与被测工具一致的做法）。
  async function probeSource(s) {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), ST.SPEEDTEST_TIMEOUT_MS);
    const t0 = Date.now();
    try {
      const r = await net.fetch(s.uri, {
        headers: { 'user-agent': UA, range: 'bytes=0-' + (ST.SPEEDTEST_BYTES - 1) },
        signal: ctrl.signal,
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      // 首字节时间 = 延迟。它和"速率"是两件事：延迟高、带宽大的线路，
      // 下小文件反而慢 —— 所以两个数都要显示。
      const latencyMs = Date.now() - t0;
      let bytes = 0;
      let head = null;
      if (r.body && typeof r.body.getReader === 'function') {
        const reader = r.body.getReader();
        try {
          while (bytes < ST.SPEEDTEST_BYTES) {
            const chunk = await reader.read();
            if (chunk.done) break;
            if (chunk.value && chunk.value.length) {
              if (!head) head = chunk.value;
              bytes += chunk.value.length;
            }
          }
        } finally { try { await reader.cancel(); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } } }
      }
      // ★ 拿到的必须真是安装包：安装包是 PE，头两个字节必然是 "MZ"。
      //   镜像返回 200 但塞了 HTML 拦截页/改写内容时，只看 HTTP 状态会把它判成"最快"，
      //   用户选了才开始下载失败。（FufuLauncher 用 ProbeMd5 校验镜像，同一思路。）
      if (head && head.length >= 2 && !(head[0] === 0x4d && head[1] === 0x5a)) {
        throw new Error('返回的不是安装包（可能被镜像拦截或改写）');
      }
      const elapsedMs = Date.now() - t0;
      return Object.assign({}, s, {
        ok: true, latencyMs, bytes, elapsedMs,
        speedMBps: ST.computeSpeedMBps(bytes, latencyMs, elapsedMs),
      });
    } catch (e) {
      return Object.assign({}, s, {
        ok: false, error: (e && e.message) || String(e),
        latencyMs: null, speedMBps: 0, bytes: 0,
      });
    } finally { clearTimeout(to); }
  }

  ipcMain.handle('update:sources', async (_e, channel) => orderedUpdateSources(channel)
    .map(s => ({ id: s.id, label: s.label, kind: s.kind, channel: normChannel(channel) })));

  ipcMain.handle('update:speedtest', async (evt, channel) => {
    const list = orderedUpdateSources(channel);
    const out = [];
    let next = 0;
    // 并发 3：再多会互相抢带宽，测出来的速率就不准了；再少则整张表等太久。
    const worker = async () => {
      while (next < list.length) {
        const s = list[next++];
        const row = await probeSource(s);
        out.push(row);
        try { if (!evt.sender.isDestroyed()) evt.sender.send('update:speedtest:progress', row); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, list.length) }, worker));
    return ST.summarize(out);
  });

  // 把用户选定的线路提到最前（并清掉"最近成功的源"，否则旧选择会压过新选择）
  ipcMain.handle('update:setPreferredSource', async (_e, id) => {
    const line = orderedUpdateSources(currentChannel()).find(item => item.id === id);
    const v = line?.id || '';
    if (writeSettings) {
      const current = readSettings ? (readSettings() || {}) : {};
      const source = line ? DS.normSource(line.kind) : DS.sourceOf(current);
      writeSettings({ ...current, download_source: source, update_preferred_source: v });
    }
    return v;
  });

  require('./update-portable').registerPortableDownload({
    ipcMain, dialog, BrowserWindow, currentChannel, resolveRelease, transferOptions,
    orderUpdateUrls, transferStats, fast: FastDL,
  });

  ipcMain.handle('update:list', async () => {
    try {
      const r = await fetch('https://api.github.com/repos/qdTXTbp/FuFumidi/releases?per_page=10', { headers: { 'User-Agent': 'FuFumidi-Update' } });
      const data = await r.json();
      return data.map(x => ({ tag: x.tag_name, name: x.name, assets: (x.assets || []).map(a => ({ name: a.name, url: a.browser_download_url, size: a.size })), body: (x.body || '').slice(0, 240) }));
    } catch (e) { return { error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('update:openExternal', async (_e, url) => {
    try { shell.openExternal(url); return { ok: true }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  // channel: 'stable' | 'beta'。返回的 channel 是「这个 latest 实际来自哪个通道」，
  // 拉起更新器时必须把它一起传回去 —— 否则会出现「报的是测试版版本、却从正式锚点下载」。
  ipcMain.handle('update:check', async (_e, channel) => {
    try {
      // ★ 2026-11-07 二次事故：channel 来自前端 localStorage（fufumidi_update_channel），
      //   而 kachina 更新 / 覆盖安装不清 userData —— 用户在测试版上选过「测试通道」后，
      //   localStorage 里的 'beta' 会跨版本残留，settings.json 早已改回 stable。
      //   表现：正式用户检查更新直接收到 beta 锚点的内测包（6.5.0-beta.1），
      //   还因锚点缺 metadata 装不上。与 update:launchUpdater 同一裁决：
      //   **settings 记录了通道就以 settings 为准**（不管值是什么），
      //   settings 没有该字段（旧配置）才回落前端参数。
      const requested = normChannel(channel);
      const rawConfigured = readSettings?.()?.update_channel || null;
      const ch = rawConfigured ? normChannel(rawConfigured) : requested;
      if (requested !== ch) {
        try { require('./log').write('WARN', 'update channel guard',
          '检查更新忽略前端通道 ' + requested + '（用户设置是 ' + ch + '）'); } catch (_) { /* log failure ignored */ }
      }
      const resolved = await resolveRelease(ch);
      const { release: rel, channel: hit } = resolved;
      const asset = assetForPlatform(rel);
      const ver = (rel.tag_name || '').replace(/^v/i, '');
      // ★ 正式通道用户绝不允许被塞测试版：即便上游锚点被污染，这里再兜一次。
      //   （resolveRelease 已过滤；这是防前端旧版本/缓存传错通道的最后一道。）
      if (normChannel(ch) === 'stable' && hit !== 'stable') {
        return { ok: false, error: '正式通道收到测试版版本（' + rel.tag_name + '），已阻止更新' };
      }
      const directUrl = asset?.browser_download_url;
      const webSource = resolved.cnb && (DS.preferCnb(pref()) || resolved.via === 'cnb') ? 'cnb' : 'github';
      const mirrorUrl = webSource === 'cnb'
        ? (hit === 'beta' ? DS.cnbTagUrl('beta', 'FuFumidi.Install.exe') : DS.cnbLatestUrl('FuFumidi.Install.exe'))
        : directUrl || null;
      const [pkg, fallback] = await transactionPackages(resolved, app.getVersion());
      const plan = {
        kind: pkg ? (pkg.baseVersion ? 'delta' : 'full') : 'installer',
        fallbackBytes: fallback ? Number(fallback.asset.size) || 0 : undefined,
        bytes: Number(pkg ? pkg.asset.size : asset?.size) || 0,
      };
      return { ok: true, plan, current: app.getVersion(), latest: ver, tag: rel.tag_name, channel: hit, notes: (rel.body || '').slice(0, 500), url: asset ? asset.browser_download_url : null, name: asset ? asset.name : null, mirror: mirrorUrl, source: pref(), webSource };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  // 更新完成后首次启动：按 tag 拉取该版本完整 release 说明（离线时前端回退到内置 changelog）
  ipcMain.handle('update:notes', async (_e, tag) => {
    try {
      const rel = await fetchReleaseNotes(String(tag || '').replace(/^v/i, 'v'));
      return { ok: true, body: rel.body || '' };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('update:download', async (evt, url, channel) => {
    if (!url) return { ok: false, error: 'empty url' };
    const win = BrowserWindow.fromWebContents(evt.sender);
    return downloadInstallPackage(url, win, channel);
  });
  ipcMain.handle('update:open', async (_e, p) => {
    try { shell.openPath(p); return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; }
  });

  ipcMain.handle('app:getVersion', () => app.getVersion());

  // 3.2.7：设置 → 卸载。启动 NSIS 卸载器（与主程序同级），随后退出主程序释放文件占用，
  // 卸载器自身的确认窗口由用户操作；detached 保证主程序退出后卸载流程继续
  ipcMain.handle('app:uninstall', async () => {
    try {
      const dir = app.isPackaged ? path.dirname(process.execPath) : path.join(app.getAppPath(), 'release', 'win-unpacked');
      const un = path.join(dir, 'Uninstall FuFumidi.exe');
      if (!fs.existsSync(un)) return { ok: false, error: '未找到卸载程序：' + un + '（免安装便携版无卸载器，请直接删除目录）' };
      const { spawn } = require('child_process');
      const child = spawn(un, [], { detached: true, stdio: 'ignore' });
      child.unref();
      setTimeout(() => { try { app.quit(); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } } }, 600);
      return { ok: true };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  // Signed 6.8+ update bundles use the local transaction runner.
  const hasTasks = () => Boolean(require('./taskcenter').peekTaskCenter()?.list().some((task) => task.status === 'running'));
  const installRoot = () => path.dirname(process.execPath);
  // The download can take minutes. Require a fresh answer from its own window.
  function restartBlocker(sender) {
    if (sender.isDestroyed()) return 'CHECK_FAILED';
    const id = require('crypto').randomUUID();
    return new Promise((resolve) => {
      const finish = (reason) => {
        clearTimeout(timer);
        ipcMain.removeListener('update:restartAnswer', answer);
        resolve(reason);
      };
      const answer = (event, nonce, reason) => {
        if (event.sender !== sender || nonce !== id) return;
        finish([null, 'PLUGIN_ACTIVE', 'WORK_ACTIVE', 'UNSAVED', 'RECORDING'].includes(reason) ? reason : 'CHECK_FAILED');
      };
      const timer = setTimeout(() => finish('CHECK_FAILED'), 8000);
      ipcMain.on('update:restartAnswer', answer);
      try { sender.send('update:restartCheck', id); }
      catch (_) { finish('CHECK_FAILED'); }
    });
  }
  function previousUpdate() {
    let result = null;
    if (app.isPackaged) {
      try {
        const raw = fs.readFileSync(path.join(installRoot(), '.fufumidi-update-result.json'), 'utf8');
        result = JSON.parse(raw.replace(/^\uFEFF/, ''));
      } catch (_) { /* Optional cleanup or cache access. */ }
    }
    return result;
  }
  ipcMain.handle('update:protectionStatus', () => {
    const result = previousUpdate();
    let downloadFree;
    try {
      const stats = fs.statfsSync(Paths.tempDir());
      downloadFree = stats.bavail * stats.bsize;
    } catch (_) { /* The temporary directory may not exist until first use. */ }
    return { dataRoot: Paths.dataRoot(), result, downloadFree, hasTasks: hasTasks() };
  });
  ipcMain.handle('update:launchUpdater', async (event, channel, version) => {
    if (hasTasks()) return { ok: false, code: 'TASKS_RUNNING' };
    if (process.platform !== 'win32' || !app.isPackaged) return { ok: false, code: 'MANUAL_INSTALL' };
    const releaseFiles = UpdateTransaction.acquire();
    if (!releaseFiles) return { ok: false, code: 'BUSY', error: 'Update already in progress' };
    let work;
    let lockedWindow;
    let handingOff = false;
    let phase = 'checking';
    const progress = (state, bytes = 0, total = 0, p) => {
      if (!event.sender.isDestroyed()) event.sender.send('update:protectionProgress', { phase: state, bytes, total, ...transferStats(p) });
    };
    try {
      const ch = currentChannel() === 'stable' ? 'stable' : normChannel(channel);
      const release = await resolveRelease(ch, version);
      const candidate = release?.release;
      const target = String(candidate?.tag_name || '').replace(/^v/, '');
      const current = app.getVersion();
      if (!target || require('semver').valid(target) !== target || target !== version || cmpSemver(target, current) <= 0) return { ok: false, code: 'MANUAL_INSTALL' };
      const last = previousUpdate();
      if (last?.phase === 'rollbackFailed') return { ok: false, code: 'RECOVERY_REQUIRED' };
      if (last?.phase === 'rolledBack' && last.version === target) return { ok: false, code: 'ROLLED_BACK_VERSION' };
      const root = fs.realpathSync(installRoot());
      const dataRoot = fs.realpathSync(Paths.dataRoot());
      fs.accessSync(dataRoot, fs.constants.R_OK);
      const db = getDb?.();
      const status = await db.status();
      // A fresh SQLite library lives in memory until its first write. Snapshotting
      // it by path would otherwise fail ENOENT and block every update for new users.
      if (typeof db.ensurePersisted === 'function' && db.ensurePersisted() === false) {
        throw new Error('当前曲库无法写入磁盘，已中止更新');
      }
      const previousDbMode = status.mode;
      const database = status.mode === 'sqlite' ? status.dbPath : status.jsonPath;
      const packages = await transactionPackages(release, current);
      let state;
      const validating = () => { phase = 'validating'; progress(phase); };
      for await (const { pkg, dest, cached, manifest } of transactionArchives(packages, target, validating)) {
        try {
          if (!cached) {
            if (!manifest) throw new Error('Invalid signed update manifest');
            // Never resume through a link. Keep ordinary partial files for FastDL.
            for (const file of [dest, dest + '.part']) {
              const stat = fs.lstatSync(file, { throwIfNoEntry: false });
              if (stat && (stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1))) fs.unlinkSync(file);
              else if (stat && !stat.isFile()) throw new Error('更新文件路径已被占用');
            }
            const space = fs.statfsSync(path.dirname(dest));
            if (space.bavail * space.bsize < manifest.size) {
              return { ok: false, code: 'DOWNLOAD_SPACE', required: manifest.size };
            }
            phase = 'downloading';
            progress(phase);
            await FastDL.downloadFast({
              ...transferOptions(release.channel, pkg.downloadUrls || DS.githubMirrorCandidates(pkg.asset.browser_download_url)),
              dest, expectSize: manifest.size, label: pkg.file,
              onProgress: (p) => progress(phase, p.received || 0, p.total || manifest.size, p),
            });
            validating();
            const verified = await verifyArchive(dest, manifest);
            if (!verified.ok) { fs.rmSync(dest, { force: true }); throw new Error(verified.error); }
          }
          phase = 'preparing';
          progress(phase);
          state = UpdateTransaction.prepare({ archive: dest, root, dataRoot, version: target, previousDbMode, database, baseVersion: pkg.baseVersion });
          break;
        } catch (error) {
          if (error.code === 'ENOSPC') return {
            ok: false, code: error.volume === 'library' ? 'LIBRARY_SPACE' : 'NO_SPACE', required: error.required,
          };
          if (!pkg.baseVersion) throw error;
          require('./log').write('WARN', 'update differential fallback', error.message);
          progress('fallback');
        }
      }
      if (!state) return { ok: false, code: 'MANUAL_INSTALL' };
      work = state.work;
      progress('staged', state.stagingBytes);
      const win = BrowserWindow.fromWebContents(event.sender);
      let blocker = 'CHECK_FAILED';
      if (win && !win.isDestroyed() && win.isEnabled()) {
        win.setEnabled(false);
        lockedWindow = win;
        blocker = await restartBlocker(event.sender);
      }
      if (blocker || hasTasks() || event.sender.isDestroyed()) {
        fs.rmSync(work, { recursive: true, force: true });
        return { ok: false, code: blocker || (event.sender.isDestroyed() ? 'CHECK_FAILED' : 'TASKS_RUNNING') };
      }
      phase = 'handoff';
      await UpdateTransaction.launch(state);
      // PowerShell cold-start can exceed 10s on a loaded/AV-scanning machine; wait longer
      // before declaring the worker dead (the worker itself still validates state/token).
      const deadline = Date.now() + 90000;
      let started = false;
      while (!started && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        try { started = fs.readFileSync(path.join(work, 'started'), 'utf8') === state.token; } catch (_) { /* Optional cleanup or cache access. */ }
      }
      if (!started) throw new Error('Update worker did not start');
      db.expectUpdateExit(work);
      handingOff = true;
      setTimeout(() => app.quit(), 200);
      return { ok: true, launching: true };
    } catch (error) {
      return { ok: false, code: 'UPDATE_FAILED', phase, error: error.message };
    } finally {
      if (!handingOff) {
        releaseFiles();
        if (lockedWindow && !lockedWindow.isDestroyed()) lockedWindow.setEnabled(true);
      }
    }
  });
}

module.exports = { registerUpdateIpc };
