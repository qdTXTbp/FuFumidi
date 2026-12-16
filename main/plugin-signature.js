// 插件 manifest 签名验证（Ed25519）。
// 平台没有提供公钥时返回 unknown，不把“未签名”误判成“验签通过”。
'use strict';
const crypto = require('crypto');

function stable(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';
}

function canonicalManifest(manifest) {
  const copy = Object.assign({}, manifest || {});
  delete copy.signature;
  return Buffer.from(stable(copy), 'utf8');
}

function signatureValue(manifest) {
  const s = manifest && manifest.signature;
  if (!s) return '';
  if (typeof s === 'string') return s;
  return String(s.value || s.signature || '');
}

/**
 * @returns {{state:'valid'|'invalid'|'unsigned'|'unknown', reason:string}}
 */
function verify(manifest, publicKeyPem) {
  const sig = signatureValue(manifest);
  if (!sig) return { state: 'unsigned', reason: '未签名' };
  if (!publicKeyPem) return { state: 'unknown', reason: '缺少验签公钥' };
  try {
    const ok = crypto.verify(null, canonicalManifest(manifest), publicKeyPem, Buffer.from(sig, 'base64'));
    return ok ? { state: 'valid', reason: '验签通过' } : { state: 'invalid', reason: '验签失败' };
  } catch (e) {
    return { state: 'invalid', reason: '验签异常：' + String((e && e.message) || e) };
  }
}

module.exports = { verify, canonicalManifest, signatureValue, stable };
