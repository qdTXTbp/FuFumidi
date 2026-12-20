// Windows application releases have two update channels. A resource mirror
// (soundfonts, GPU packages, etc.) must never move the application's latest tag.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import semver from 'semver';
import yaml from 'js-yaml';
import signing from '../main/update_sign.js';
import requiredBaselines from './release-baselines.cjs';

const legacy = ['FuFumidi.Install.exe', 'update-manifest.json'];
const full = ['FuFumidi.Update.zip', 'update-transaction-manifest.json'];
const delta = v => ['FuFumidi.Update.from-' + v + '.zip', 'update-transaction-from-' + v + '.json'];
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function check(condition, message) {
  if (!condition) throw new Error(message);
}

export function planMirror(release, tag) {
  const version = semver.valid(tag);
  check(version && 'v' + version === tag && release.tag_name === tag && !release.draft, '版本或发布状态不匹配');
  const prerelease = !!semver.prerelease(version);
  check(release.prerelease === prerelease, 'GitHub 通道和版本不一致');
  const assets = new Map();
  for (const a of release.assets) {
    check(/^[a-zA-Z0-9][a-zA-Z0-9_.+-]+$/.test(a.name) && !assets.has(a.name) &&
      Number.isSafeInteger(a.size) && a.size > 0 && /^sha256:[a-f0-9]{64}$/.test(a.digest), '资产名称、大小或摘要无效');
    assets.set(a.name, a);
  }
  const setup = 'FuFumidi-Setup-' + version + '.exe';
  const bases = new Set(requiredBaselines(version));
  for (const name of assets.keys()) {
    const m = /^(?:FuFumidi\.Update\.from-(.+)\.zip|update-transaction-from-(.+)\.json)$/.exec(name);
    if (m) {
      const base = m[1] || m[2];
      check(semver.valid(base) === base && semver.lt(base, version), '差分基线无效');
      bases.add(base);
    }
  }
  requiredBaselines.checkSelection(version, [...bases]);
  const pairs = [legacy, full, ...Array.from(bases, delta)];
  for (const name of [setup, setup + '.blockmap', 'latest.yml', ...pairs.flat()]) {
    check(assets.has(name), '缺少发布文件 ' + name);
  }
  return { version, setup, prerelease, assets, pairs };
}

export async function readDigest(stream, size) {
  const digest = crypto.createHash('sha256');
  let count = 0;
  for await (const chunk of stream) {
    count += chunk.length;
    check(count <= size, '下载长度超出预期');
    digest.update(chunk);
  }
  check(count === size, '下载长度不匹配');
  return 'sha256:' + digest.digest('hex');
}

// Validate the small signed descriptors before creating a destination tag.
// Each actual package must match that same digest before and after upload.
export async function checkMetadata(plan, load, publicKey = signing.UPDATE_PUBKEY) {
  const { version, setup, assets, pairs } = plan;
  const key = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
  async function text(name) {
    const asset = assets.get(name);
    check(asset.size <= 65536, '发布清单过大');
    const data = await load(asset);
    check(data.length === asset.size && 'sha256:' + hash(data) === asset.digest, '发布清单摘要不符 ' + name);
    return data.toString('utf8').replace(/^\uFEFF/, '');
  }
  const info = yaml.load(await text('latest.yml'), { schema: yaml.JSON_SCHEMA });
  check(info.version === version && info.path === setup && info.files?.some(f =>
    f.url === setup && f.size === assets.get(setup).size && f.sha512 === info.sha512) &&
    /^[A-Za-z0-9+/]{86}==$/.test(info.sha512), 'latest.yml 与安装器不一致');
  for (const [name, descriptor] of pairs) {
    const m = JSON.parse(await text(descriptor));
    const a = assets.get(name);
    check(m.format === signing.FORMAT && m.version === version && m.file === name &&
      m.size === a.size && 'sha256:' + m.sha256 === a.digest &&
      crypto.verify(null, Buffer.from(signing.canonicalPayload(version, name, m.sha256)), key,
        Buffer.from(m.sig, 'base64')), '更新签名或摘要不符 ' + name);
  }
  return info.sha512;
}

export async function mirrorVersion({ release, tag, tmp, load, destination, download, upload,
  readBack, current, promote, publicKey }) {
  const plan = planMirror(release, tag);
  const expectedSetup = await checkMetadata(plan, load, publicKey);
  const { assets, prerelease, version, setup } = plan;
  if (!prerelease) {
    const stable = await current();
    check(semver.valid(stable) && !semver.prerelease(stable) && semver.lte(stable, version), '拒绝覆盖更新的正式版或未知版本');
  }
  const { rel } = await destination(prerelease);
  check(rel.tag_name === tag && rel.prerelease === prerelease && !rel.draft &&
    (!prerelease || !rel.is_latest), 'CNB 通道或标签不一致');
  const existing = new Set((rel.assets || []).map(a => a.name));
  const local = fs.mkdtempSync(path.join(tmp, 'verify-'));
  try {
    // Write discovery metadata last, even for a resumed run.
    for (const asset of [...assets.values()].sort((a,b) => Number(a.name === 'latest.yml') - Number(b.name === 'latest.yml'))) {
      const file = path.join(local, asset.name);
      const known = existing.has(asset.name);
      if (!known || asset.name === setup) {
        check(known || !rel.is_latest, '拒绝修改正在使用的正式版本');
        try {
          await download(asset.browser_download_url, file, asset.size);
          check(await readDigest(fs.createReadStream(file), asset.size) === asset.digest, 'GitHub 下载摘要不符 ' + asset.name);
          if (asset.name === setup) {
            const sha = crypto.createHash('sha512');
            for await (const chunk of fs.createReadStream(file)) sha.update(chunk);
            check(sha.digest('base64') === expectedSetup, '安装器与 latest.yml 摘要不符');
          }
          if (!known) await upload(rel.id, asset, file);
        } finally { fs.rmSync(file, { force: true }); }
      }
      // This also verifies interrupted uploads, not just names or byte counts.
      check(await readBack(asset) === asset.digest, 'CNB 回读失败 ' + asset.name);
      console.log('  已核对 ' + asset.name);
    }
  } finally { fs.rmdirSync(local); }
  if (prerelease) return;
  const previous = await current();
  check(semver.valid(previous) && !semver.prerelease(previous) && semver.lte(previous, version), '拒绝覆盖更新的正式版或未知版本');
  if (previous !== version) await promote(rel.id);
  check(await current() === version, 'CNB latest 尚未指向已验证版本');
}

export async function publishVersion({ release, tag, repo, commitish, tmp, download, token, request = fetch, publicKey }) {
  const api = 'https://api.cnb.cool/' + repo + '/-/releases';
  const web = 'https://cnb.cool/' + repo + '/-/releases/';
  async function call(method, url, body, missing = false) {
    check(new URL(url).origin === 'https://api.cnb.cool', '不受信任的 CNB 接口');
    const res = await request(url, { method, redirect: 'error', signal: AbortSignal.timeout(60000),
      headers: { authorization: 'Bearer ' + token, accept: 'application/vnd.cnb.api+json', 'content-type': 'application/json' },
      body: body && JSON.stringify(body) });
    if (missing && res.status === 404) return null;
    check(res.ok, 'CNB ' + method + ' 请求失败 HTTP ' + res.status);
    const text = await res.text();
    return text ? JSON.parse(text) : {};
  }
  async function publicResponse(url, timeout = 60000) {
    const res = await request(url, { signal: AbortSignal.timeout(timeout), cache: 'no-store' });
    check(res.ok, '公开下载失败 HTTP ' + res.status);
    return res;
  }
  const lookup = () => call('GET', api + '/tags/' + encodeURIComponent(tag), undefined, true);
  const current = async () => {
    const r = await publicResponse(web + 'latest/download/latest.yml');
    const content = await r.text();
    check(content.length <= 65536, 'CNB latest.yml 过大');
    return yaml.load(content, { schema: yaml.JSON_SCHEMA }).version;
  };
  await mirrorVersion({ release, tag, tmp, download, current, publicKey,
    async load(asset) {
      const r = await publicResponse(asset.browser_download_url);
      return Buffer.from(await r.arrayBuffer());
    },
    async destination(prerelease) {
      let rel = await lookup();
      if (!rel) {
        const create = await call('POST', api, { tag_name: tag, name: tag, body: release.body || '镜像自 GitHub',
          prerelease, make_latest: 'false', target_commitish: commitish || 'master' });
        check(create.id, '新建 CNB 发布失败');
        rel = await lookup();
      }
      check(rel?.id && (Array.isArray(rel.assets) || rel.assets === null), '缺少 CNB 发布信息');
      return { rel };
    },
    async upload(id, asset, file) {
      const info = await call('POST', api + '/' + id + '/asset-upload-url',
        { asset_name: asset.name, size: asset.size, overwrite: false });
      check(new URL(info.upload_url).protocol === 'https:', '上传地址必须使用 HTTPS');
      const r = await request(info.upload_url, { method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(3600000),
        body: await fs.openAsBlob(file) });
      check(r.ok, '上传失败 HTTP ' + r.status);
      if (info.verify_url) await call('POST', info.verify_url);
    },
    async readBack(asset) {
      const r = await publicResponse(web + 'download/' + encodeURIComponent(tag) + '/' + encodeURIComponent(asset.name), 3600000);
      return readDigest(r.body, asset.size);
    },
    async promote(id) {
      await call('PATCH', api + '/' + id, { make_latest: 'true' });
      const rel = await lookup();
      check(rel?.id === id && rel.is_latest === true && rel.prerelease === false, 'CNB 未确认 latest');
    },
  });
}
