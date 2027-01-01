// ============================================================
// 模型候选下载源：自托管模型仓库的统一解析（国内 CNB / 国外 GitHub）
//
// 为什么单独成模块：候选源怎么排是**能出错又不能靠肉眼验**的逻辑
// （2026-11-07 之前 beat_this 只声明了 GitHub raw，国内直连整条不可用；
//  而 mirrors 又被无条件排到最前，用户把下载源选成「全球」也不生效）；
// 2026-12-31 起进一步统一：资源中心里所有模型（内置条目 / MuScriptor / MSST
// 分卷 / 模型包）都以**同一组自托管模型仓库**为主源，并明确拆成国内、国外两组：
//
//   国内（cnb.cool）：FuFuCloud-mirror/Models
//   国外（GitHub）  ：monologue82/Models（直连 + GitHub 加速镜像）
//
// 一个模型文件在仓库里只有两种存放通道：
//   ① Git raw（≤100 MiB 的小文件：manifest.json / 分卷 / beat_this）
//        https://raw.githubusercontent.com/monologue82/Models/main/<path>
//        https://cnb.cool/FuFuCloud-mirror/Models/-/git/raw/main/<path>
//   ② Release 资产（>100 MiB 或打包文件，两端同名 tag + 同名资产）
//        https://github.com/monologue82/Models/releases/download/<tag>/<asset>
//        https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/<tag>/<asset>
//
// 模型包（Dettato / piano_onnx / notelia / SCNet / GPT-SoVITS …）统一 release
// tag = `model-packs-v1`，资产名 = `<packId>__<包内相对路径，/ → __>`，再把
// [A-Za-z0-9._-] 以外的字符统一换成 `.`（GitHub Release 的资产名归一化规则）：
//   dettato 的 dettato/config.json → dettato__dettato__config.json
//   gsv_text 的 chinese-hubert-base/pytorch_model.bin →
//     gsv_text__chinese-hubert-base__pytorch_model.bin
//   gsv_v2 的 ...epoch=12-step=369668.ckpt → ...epoch.12-step.369668.ckpt
//
// 约定：
//   spec.url     —— 主源（自托管两端的任意一端，或第三方上游）
//   spec.mirrors —— 额外候选；其中 cnb.cool 的算「国内」，GitHub 的算「国外」
//   spec.selfHosted { tag, asset } —— 可选：显式声明自托管 Release 资产
// 候选取序交给 download-source.js 的 orderUrls：按用户设置（auto / cnb / github）
// 决定国内组、国外组谁排前；**第三方上游（HuggingFace / PyPI / Zenodo / 上游
// GitHub）永远排在最后兜底** —— 自托管仓库里还没上传的文件会回落到原上游，
// 不会因为「统一」反而下不动。
//
// 拆出来后 scripts/test-model-sources.mjs 能直接断言排序与分组，不必起 Electron。
// ============================================================
'use strict';

const DS = require('./download-source');

// ── 自托管模型仓库（所有模型下载的唯一主源）──
const MODELS_REPO = Object.freeze({
  github: 'monologue82/Models',                 // 国外端（GitHub）
  cnb: DS.CNB_MIRROR_REPOS.models,              // 国内端（CNB）
});
// 兼容旧导出名
const MODELS_CNB_REPO = MODELS_REPO.cnb;

// 模型包统一 Release 标签（GitHub / CNB 两端同名）
const PACKS_TAG = 'model-packs-v1';

// GitHub 侧加速前缀：只加速 GitHub 下载，不代理上传。
// 顺序按本机实测可用性排（gh.jasonzeng 与分卷下载同一入口）；直连放每一组的最前面。
const GH_MIRROR_PREFIXES = [
  'https://gh.jasonzeng.dev/',
  'https://ghfast.top/',
  'https://gh-proxy.com/',
  'https://ghproxy.net/',
  'https://hub.gitmirror.com/',
  'https://raw.gitmirror.com/',
];

const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const GH_REPO_RE = escRe(MODELS_REPO.github);
const CNB_REPO_RE = escRe(MODELS_REPO.cnb);
const GH_RAW_RE = new RegExp('^https://raw\\.githubusercontent\\.com/' + GH_REPO_RE + '/([^/]+)/(.+)$', 'i');
const GH_REL_RE = new RegExp('^https://github\\.com/' + GH_REPO_RE + '/releases/download/([^/]+)/(.+)$', 'i');
const CNB_RAW_RE = new RegExp('^https://cnb\\.cool/' + CNB_REPO_RE + '/-/git/raw/([^/]+)/(.+)$', 'i');
const CNB_REL_RE = new RegExp('^https://cnb\\.cool/' + CNB_REPO_RE + '/-/releases/download/([^/]+)/(.+)$', 'i');
const CNB_RE = /^https:\/\/cnb\.cool\//i;
const GITHUB_UPSTREAM_RE = /^https:\/\/(?:github\.com|raw\.githubusercontent\.com)\//i;

function isCnbUrl(u) { return CNB_RE.test(String(u || '')); }

/** 去空、去重（保序） */
function uniq(list) {
  const out = [];
  const seen = new Set();
  for (const u of list || []) {
    if (!u || seen.has(u)) continue;
    seen.add(u);
    out.push(u);
  }
  return out;
}

function decodeSafe(s) {
  try { return decodeURIComponent(String(s)); } catch { return String(s); }
}

function encodePath(relPath) {
  return String(relPath || '').replace(/\\/g, '/').split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

// ── 自托管模型仓库 URL 构造 ──
function githubRawUrl(relPath, ref) {
  return 'https://raw.githubusercontent.com/' + MODELS_REPO.github + '/' + encodeURIComponent(ref || 'main') + '/' + encodePath(relPath);
}
function githubReleaseUrl(tag, asset) {
  return 'https://github.com/' + MODELS_REPO.github + '/releases/download/' + encodeURIComponent(tag) + '/' + encodeURIComponent(asset);
}
function cnbRawUrl(relPath, ref) {
  return DS.cnbRepoRawUrl(MODELS_REPO.cnb, ref || 'main', relPath);
}
function cnbReleaseUrl(tag, asset) {
  return DS.cnbRepoReleaseUrl(MODELS_REPO.cnb, tag, asset);
}
function withGhMirrors(url) {
  return [url, ...GH_MIRROR_PREFIXES.map((p) => p + url)];
}

/** 仓库内相对路径（raw 通道）→ 国内组 / 国外组 */
function selfHostedRaw(relPath, ref) {
  const r = ref || 'main';
  return { domestic: [cnbRawUrl(relPath, r)], international: withGhMirrors(githubRawUrl(relPath, r)) };
}
/** Release 资产（tag + 资产名）→ 国内组 / 国外组 */
function selfHostedRelease(tag, asset) {
  return { domestic: [cnbReleaseUrl(tag, asset)], international: withGhMirrors(githubReleaseUrl(tag, asset)) };
}

/**
 * 判断一条地址是不是自托管模型仓库里的文件；是则返回它在仓库里的描述（raw / release、哪一端）。
 * 只认「模型仓库」两端：其它仓库（如 CNB 的 FuFuMIDI 应用仓库）不算。
 */
function classifySelfHosted(url) {
  const u = String(url || '');
  let m = u.match(GH_RAW_RE);
  if (m) return { kind: 'raw', ref: decodeSafe(m[1]), path: decodeSafe(m[2]), side: 'github' };
  m = u.match(GH_REL_RE);
  if (m) return { kind: 'release', tag: decodeSafe(m[1]), asset: decodeSafe(m[2]), side: 'github' };
  m = u.match(CNB_RAW_RE);
  if (m) return { kind: 'raw', ref: decodeSafe(m[1]), path: decodeSafe(m[2]), side: 'cnb' };
  m = u.match(CNB_REL_RE);
  if (m) return { kind: 'release', tag: decodeSafe(m[1]), asset: decodeSafe(m[2]), side: 'cnb' };
  return null;
}

/** 自托管地址 → 双端分组（给定任一端，另一端也能推导出来）；非自托管地址返回 null */
function expandSelfHosted(url) {
  const c = classifySelfHosted(url);
  if (!c) return null;
  return c.kind === 'raw' ? selfHostedRaw(c.path, c.ref) : selfHostedRelease(c.tag, c.asset);
}

/**
 * 模型包资产名：`<packId>__<包内相对路径，/ → __>`。
 * 同一 release 标签下所有包共用，所以前缀必须带 packId 才不会撞名
 * （多个包都有 config.json / vocoder.pth）。
 * ★ GitHub Release 会把资产名里的非法字符重写为 `.`（实测 `=` → `.`，
 *   如 `...epoch=12-step=...` 落库成 `...epoch.12-step...`）。这里先按同一规则
 *   归一化（只保留 [A-Za-z0-9._-]），保证两端资产名与客户端拼出的 URL 完全一致。
 */
function packAssetName(packId, relPath) {
  const parts = String(relPath || '').replace(/\\/g, '/').split('/').filter((s) => s && s !== '.');
  return (String(packId) + '__' + parts.join('__')).replace(/[^A-Za-z0-9._-]/g, '.');
}

function currentSource() {
  try { return DS.currentSource(); } catch { return 'auto'; }
}

/** 按下载源偏好把「国内组 / 国外组」排好序，再拼上第三方兜底 */
function orderGroups(groups, source) {
  return uniq([
    ...DS.orderUrls(groups.domestic, groups.international, source),
    ...(groups.fallback || []),
  ]);
}

function normalizeOpts(opts) {
  const o = opts || {};
  return { source: o.source === undefined ? currentSource() : DS.normSource(o.source), ref: o.ref || 'main', tag: o.tag || PACKS_TAG };
}

/** 仓库 raw 文件候选（国内 CNB / 国外 GitHub + 加速镜像，按下载源排序） */
function rawUrls(relPath, opts) {
  const o = normalizeOpts(opts);
  return orderGroups(selfHostedRaw(relPath, o.ref), o.source);
}

/** Release 资产候选（两端同名 tag + 同名资产，按下载源排序） */
function releaseUrls(tag, asset, opts) {
  const o = normalizeOpts(opts);
  return orderGroups(selfHostedRelease(tag, asset), o.source);
}

/** 模型包文件候选（统一 tag = PACKS_TAG，资产名由 packAssetName 推导） */
function packUrls(packId, relPath, opts) {
  const o = normalizeOpts(opts);
  return orderGroups(selfHostedRelease(o.tag, packAssetName(packId, relPath)), o.source);
}

/** 单条地址 → 候选列表（自托管地址补齐双端；GitHub 上游叠加加速镜像；其它原样） */
function expandUrl(url, opts) {
  const o = normalizeOpts(opts);
  const u = String(url || '');
  if (!u) return [];
  const self = expandSelfHosted(u);
  if (self) return orderGroups(self, o.source);
  if (GITHUB_UPSTREAM_RE.test(u)) return uniq(withGhMirrors(u));
  return [u];
}

/** 把条目声明的地址分组：国内组 / 国外组 / 第三方兜底组 */
function mirrorGroups(spec) {
  const domestic = [];
  const international = [];
  const fallback = [];
  const addSelf = (g) => {
    if (!g) return;
    domestic.push(...g.domestic);
    international.push(...g.international);
  };
  // 显式声明的自托管资产（如 piano_transcription 的 model-packs-v1 资产）
  const sh = spec && spec.selfHosted;
  if (sh && sh.asset) addSelf(selfHostedRelease(sh.tag || PACKS_TAG, sh.asset));
  const raw = String((spec && spec.url) || '');
  const extras = Array.isArray(spec && spec.mirrors) ? spec.mirrors.filter(Boolean) : [];
  const addMirror = (url) => {
    const self = expandSelfHosted(url);
    if (self) return addSelf(self);
    if (GITHUB_UPSTREAM_RE.test(url)) { international.push(...withGhMirrors(url)); return; }
    if (CNB_RE.test(url)) { domestic.push(url); return; }
    // 旧的 mirrors 语义：非 CNB 的额外候选跟国外组一起排序
    international.push(url);
  };
  if (raw) {
    const self = expandSelfHosted(raw);
    if (self) addSelf(self);
    else if (GITHUB_UPSTREAM_RE.test(raw)) international.push(...withGhMirrors(raw));
    else if (CNB_RE.test(raw)) domestic.push(raw);
    else fallback.push(raw);   // 第三方上游（HuggingFace / PyPI / Zenodo / 上游 GitHub…）
  }
  for (const u of extras) addMirror(u);
  return { domestic: uniq(domestic), international: uniq(international), fallback: uniq(fallback) };
}

/**
 * 由注册表条目推导候选下载地址。
 * @param {object} spec  模型条目（url / mirrors / selfHosted）
 * @param {object} [opts] { source: 'auto'|'cnb'|'github' }
 * @returns {string[]} 按下载源偏好排好序的候选地址（自托管双端在前，第三方兜底在后；0 条表示没配地址）
 */
function mirrorUrls(spec, opts) {
  const o = opts || {};
  const source = DS.normSource(o.source === undefined ? 'auto' : o.source);
  return orderGroups(mirrorGroups(spec), source);
}

module.exports = {
  // 仓库常量
  MODELS_REPO,
  MODELS_CNB_REPO,
  PACKS_TAG,
  GH_MIRROR_PREFIXES,
  // 分类 / URL 构造
  isCnbUrl,
  classifySelfHosted,
  expandSelfHosted,
  githubRawUrl,
  githubReleaseUrl,
  cnbRawUrl,
  cnbReleaseUrl,
  selfHostedRaw,
  selfHostedRelease,
  packAssetName,
  // 候选列表
  currentSource,
  rawUrls,
  releaseUrls,
  packUrls,
  expandUrl,
  mirrorGroups,
  mirrorUrls,
};
