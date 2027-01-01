// 模型候选源排序（国内 CNB / 国外 GitHub 双端）的单元测试。
// 不联网：只断言「地址怎么排」，真实下载行为由 scripts/test-fast-download.mjs 覆盖。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { mirrorUrls } = require('../main/model-sources.js');
const DS = require('../main/download-source.js');

// 与 main/models.js 里 beat_this 条目一致（改条目时这里要跟着改）
const GH_RAW = 'https://raw.githubusercontent.com/monologue82/Models/main/beat_this/beat_this-final0.ckpt';
const CNB_RAW = DS.cnbRepoRawUrl(DS.CNB_MIRROR_REPOS.models, 'main', 'beat_this/beat_this-final0.ckpt');
const BEAT_THIS = { url: GH_RAW, mirrors: [CNB_RAW] };

test('beat_this：默认（自动）国内源排第一，国外源仍在候选里', () => {
  const urls = mirrorUrls(BEAT_THIS, { source: 'auto' });
  assert.equal(urls[0], CNB_RAW);
  assert.ok(urls.includes(GH_RAW), '必须保留 GitHub 原始地址作兜底');
  assert.ok(urls.some((u) => u === 'https://ghfast.top/' + GH_RAW), 'GitHub 加速前缀要带上');
  assert.equal(new Set(urls).size, urls.length, '不允许重复地址');
});

test('beat_this：下载源选「全球」时 GitHub 排第一，国内仍可回落', () => {
  const urls = mirrorUrls(BEAT_THIS, { source: 'github' });
  assert.equal(urls[0], GH_RAW);
  assert.ok(urls.indexOf(CNB_RAW) > 0);
});

test('beat_this：下载源选「国内」时 CNB 排第一', () => {
  const urls = mirrorUrls(BEAT_THIS, { source: 'cnb' });
  assert.equal(urls[0], CNB_RAW);
});

test('CNB 地址只声明一次（raw 推导 + mirrors 重复给也不会出现两条）', () => {
  const urls = mirrorUrls(BEAT_THIS, { source: 'auto' });
  assert.equal(urls.filter((u) => u === CNB_RAW).length, 1);
});

test('未显式给 mirrors 时，自有 Models 仓库的 raw 仍能推导出国内镜像', () => {
  const urls = mirrorUrls({ url: GH_RAW }, { source: 'auto' });
  assert.equal(urls[0], CNB_RAW);
});

test('Release 资产条目（hFT 式写法）：mirrors=国内，按设置换头', () => {
  const gh = 'https://github.com/monologue82/Models/releases/download/models-extra-v1/hft-transformer-ismir2023.zip';
  const cnb = DS.cnbRepoReleaseUrl(DS.CNB_MIRROR_REPOS.models, 'models-extra-v1', 'hft-transformer-ismir2023.zip');
  const spec = { url: gh, mirrors: [cnb] };
  assert.equal(mirrorUrls(spec, { source: 'auto' })[0], cnb);
  assert.equal(mirrorUrls(spec, { source: 'github' })[0], gh);
});

test('第三方主源（zenodo 之类）不会被套上 gh 前缀，国内 mirrors 依然优先', () => {
  const spec = {
    url: 'https://zenodo.org/record/4034264/files/model.pth?download=1',
    mirrors: [CNB_RAW],
  };
  const urls = mirrorUrls(spec, { source: 'auto' });
  assert.equal(urls[0], CNB_RAW);
  assert.equal(urls.at(-1), spec.url, '第三方上游只能垫底兜底');
  assert.ok(!urls.some((u) => u.includes('ghfast.top/' + spec.url)), '非 GitHub 地址不应被加速前缀改写');
});

test('只有 mirrors 没有 url 的旧条目也能按偏好排', () => {
  const urls = mirrorUrls({ mirrors: [GH_RAW, CNB_RAW] }, { source: 'github' });
  assert.equal(urls[0], GH_RAW);
  assert.equal(mirrorUrls({ mirrors: [GH_RAW, CNB_RAW] }, { source: 'auto' })[0], CNB_RAW);
});

test('没配任何地址时返回空数组（调用方会抛「没有可用的下载地址」）', () => {
  assert.deepEqual(mirrorUrls({}, { source: 'auto' }), []);
});

test('非法 source 按 auto 处理（不抛错）', () => {
  const urls = mirrorUrls(BEAT_THIS, { source: 'nonsense' });
  assert.equal(urls[0], CNB_RAW);
});

// ── 2026-12-31：统一自托管模型仓库（国内 CNB / 国外 GitHub）双端解析 ──
const { createRequire: cr2 } = require('node:module');
const MS = require('../main/model-sources.js');

test('自托管模型仓库常量：国内 CNB / 国外 GitHub 分离', () => {
  assert.equal(MS.MODELS_REPO.github, 'monologue82/Models');
  assert.equal(MS.MODELS_REPO.cnb, 'FuFuCloud-mirror/Models');
  assert.equal(MS.PACKS_TAG, 'model-packs-v1');
});

test('raw 通道：给 CNB 地址也会补齐国外 GitHub 端（按下载源排前后）', () => {
  const auto = MS.expandUrl(CNB_RAW, { source: 'auto' });
  assert.equal(auto[0], CNB_RAW);
  assert.equal(auto[1], GH_RAW);
  assert.ok(auto.includes('https://ghfast.top/' + GH_RAW));
  const gh = MS.expandUrl(CNB_RAW, { source: 'github' });
  assert.equal(gh[0], GH_RAW, '全球源：国外端排第一');
  assert.ok(gh.indexOf(CNB_RAW) > 0, '国内端保留作回落');
  const cnb = MS.expandUrl(GH_RAW, { source: 'cnb' });
  assert.equal(cnb[0], CNB_RAW, '国内源：无论地址从哪端给起，都先走 CNB');
});

test('Release 通道：CNB 与 GitHub 两端同名资产互相推导', () => {
  const tag = 'miros-v1', file = 'miros-runtime-20261021.z01';
  const cnb = DS.cnbRepoReleaseUrl(DS.CNB_MIRROR_REPOS.models, tag, file);
  const gh = 'https://github.com/monologue82/Models/releases/download/' + tag + '/' + file;
  const urls = MS.expandUrl(cnb, { source: 'auto' });
  assert.equal(urls[0], cnb);
  assert.equal(urls[1], gh);
  assert.ok(urls.includes('https://ghfast.top/' + gh), 'Release 资产同样叠加 GitHub 加速镜像');
  assert.equal(MS.expandUrl(gh, { source: 'github' })[0], gh);
  assert.equal(MS.expandUrl(gh, { source: 'cnb' })[0], cnb);
});

test('其他 CNB 仓库（如 FuFuMIDI 应用仓库）不算模型自托管仓库，不臆造 GitHub 对照地址', () => {
  const u = 'https://cnb.cool/FuFuCloud-mirror/FuFuMIDI/-/releases/download/models-extra-v1/piano-medium-double-1.0.safetensors';
  assert.equal(MS.classifySelfHosted(u), null);
  assert.deepEqual(MS.expandUrl(u, { source: 'auto' }), [u]);
  assert.deepEqual(MS.expandUrl(u, { source: 'github' }), [u]);
});

test('mirrorUrls 分组：国内组 / 国外组 / 第三方兜底组各归各位', () => {
  const spec = {
    selfHosted: { tag: MS.PACKS_TAG, asset: MS.packAssetName('piano_transcription', 'model.pth') },
    url: 'https://zenodo.org/record/4034264/files/model.pth?download=1',
  };
  const groups = MS.mirrorGroups(spec);
  assert.equal(groups.domestic.length, 1);
  assert.ok(groups.domestic[0].startsWith('https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/model-packs-v1/'));
  assert.equal(groups.international[0], 'https://github.com/monologue82/Models/releases/download/model-packs-v1/' + MS.packAssetName('piano_transcription', 'model.pth'));
  assert.deepEqual(groups.fallback, [spec.url]);
  for (const source of ['auto', 'cnb', 'github']) {
    const urls = mirrorUrls(spec, { source });
    assert.equal(urls.at(-1), spec.url, '第三方上游永远垫底');
    assert.equal(urls.length, groups.domestic.length + groups.international.length + groups.fallback.length);
  }
  assert.equal(mirrorUrls(spec, { source: 'auto' })[0], groups.domestic[0]);
  assert.equal(mirrorUrls(spec, { source: 'cnb' })[0], groups.domestic[0]);
  assert.equal(mirrorUrls(spec, { source: 'github' })[0], groups.international[0]);
});

test('模型包资产名：packId 前缀 + 包内路径扁平化 + GitHub 非法字符归一化成点，跨包 / 包内同名文件不撞名', () => {
  // GitHub Release 会把 `=` 等字符改写成 `.`：客户端资产名必须与落库名一致，否则 URL 404
  assert.equal(MS.packAssetName('gsv_v2', 'gsv-v2final-pretrained/s1bert25hz-5kh-longer-epoch=12-step=369668.ckpt'),
    'gsv_v2__gsv-v2final-pretrained__s1bert25hz-5kh-longer-epoch.12-step.369668.ckpt');
  assert.equal(MS.packAssetName('dettato', 'dettato/config.json'), 'dettato__dettato__config.json');
  assert.equal(MS.packAssetName('dettato', 'dettato-grouper/config.json'), 'dettato__dettato-grouper__config.json');
  assert.equal(MS.packAssetName('gsv_v4', 'gsv-v4-pretrained/vocoder.pth'), 'gsv_v4__gsv-v4-pretrained__vocoder.pth');
  assert.equal(MS.packAssetName('gsv_vocoder5', 'gsv-v5-pretrained/vocoder.pth'), 'gsv_vocoder5__gsv-v5-pretrained__vocoder.pth');
  assert.notEqual(MS.packAssetName('gsv_v4', 'gsv-v4-pretrained/vocoder.pth'), MS.packAssetName('gsv_vocoder5', 'gsv-v5-pretrained/vocoder.pth'));
  const urls = MS.packUrls('dettato', 'dettato/config.json', { source: 'auto' });
  assert.equal(urls[0], 'https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/model-packs-v1/dettato__dettato__config.json');
  assert.equal(urls[1], 'https://github.com/monologue82/Models/releases/download/model-packs-v1/dettato__dettato__config.json');
  assert.equal(MS.packUrls('dettato', 'dettato/config.json', { source: 'github' })[0], urls[1]);
});

test('资源中心全部模型包：自托管双端排最前、上游垫底，且资产名全局唯一', () => {
  const packs = require('../main/model-packs.js');
  const seen = new Map();
  for (const [id, spec] of Object.entries(packs.registry)) {
    for (const part of spec.components) {
      const asset = MS.packAssetName(spec.id, part.path);
      assert.match(asset, /^[A-Za-z0-9._-]+$/, '资产名只能含 GitHub / CNB 都接受的字符：' + asset);
      const key = MS.PACKS_TAG + '/' + asset;
      assert.ok(!seen.has(key), '资产名冲突：' + key + '（' + id + ' 与 ' + seen.get(key) + '）');
      seen.set(key, id);
      for (const source of ['auto', 'cnb', 'github']) {
        const urls = packs.packDownloadUrls(spec, part, { source });
        const cnbUrl = 'https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/' + MS.PACKS_TAG + '/' + encodeURIComponent(asset);
        const ghUrl = 'https://github.com/monologue82/Models/releases/download/' + MS.PACKS_TAG + '/' + encodeURIComponent(asset);
        assert.ok(urls.includes(cnbUrl) && urls.includes(ghUrl), id + ' 缺少自托管双端候选：' + part.path);
        const firstSelf = source === 'github' ? ghUrl : cnbUrl;
        assert.equal(urls[0], firstSelf, id + ' 首选应为自托管' + (source === 'github' ? '国外' : '国内') + '端');
        assert.ok(urls.indexOf(part.url) > 0, '第三方上游不能排在自托管前面');
        const upIdx = urls.indexOf(part.url);
        assert.ok(urls.indexOf(cnbUrl) < upIdx && urls.indexOf(ghUrl) < upIdx, '自托管双端都要排在第三方上游之前');
      }
    }
  }
  assert.ok(seen.size >= 50, '应覆盖全部模型包文件');
});

test('HF 渠道兜底顺序：自动/国内优先 hf-mirror，全球或显式 channel=huggingface 优先 HF 官方', () => {
  const packs = require('../main/model-packs.js');
  const spec = packs.registry.gsv_v4;
  const part = spec.components[0];
  const mirror = part.url.replace('https://huggingface.co/', 'https://hf-mirror.com/');
  const order = (opts) => {
    const urls = packs.packDownloadUrls(spec, part, opts);
    return { iOfficial: urls.indexOf(part.url), iMirror: urls.indexOf(mirror), urls };
  };
  assert.ok(order({ source: 'auto' }).iMirror < order({ source: 'auto' }).iOfficial, '自动源：hf-mirror 先于 HF 官方');
  assert.ok(order({ source: 'cnb' }).iMirror < order({ source: 'cnb' }).iOfficial, '国内源：hf-mirror 先于 HF 官方');
  assert.ok(order({ source: 'github' }).iOfficial < order({ source: 'github' }).iMirror, '全球源：HF 官方先于 hf-mirror');
  assert.ok(order({ source: 'auto', channel: 'huggingface' }).iOfficial < order({ source: 'auto', channel: 'huggingface' }).iMirror, '显式 HF 渠道：官方先于 hf-mirror');
  const a = order({ source: 'auto', channel: undefined }).urls;
  assert.ok(a.includes(part.url) && a.includes(mirror), 'HF 官方与 hf-mirror 都要保留在候选里');
});
