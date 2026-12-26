// Content-based MusicXML reader. No extraction to disk and no external resource loading.
import { DOMParser as XmlDOM } from '@xmldom/xmldom';
const MiB = 1024 * 1024;
export const SCORE_LIMIT = 96 * MiB;
const invalid = (msg) => { throw new Error('MusicXML · ' + msg); };
const table = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let b = 0; b < 8; b++) i = i & 1 ? (i >>> 1) ^ 0xedb88320 : i >>> 1;
  return i;
});
export function crc32(bytes) {
  let v = -1;
  for (let i = 0; i < bytes.length; i++) v = table[(v ^ bytes[i]) & 255] ^ (v >>> 8);
  return (v ^ -1) >>> 0;
}
export function decodeXml(b) {
  if (!b.length || b.length > SCORE_LIMIT) invalid('empty or > 96 MiB');
  const utf16 = (b[0] === 255 && b[1] === 254) || (b[0] === 60 && !b[1]) ? 'utf-16le'
    : (b[0] === 254 && b[1] === 255) || (!b[0] && b[1] === 60) ? 'utf-16be' : '';
  const bom = utf16 || (b[0] === 239 && b[1] === 187 && b[2] === 191 ? 'utf-8' : '');
  const prefix = new TextDecoder(utf16 || 'utf-8').decode(b.subarray(0, 1024));
  const declared = /^\s*<\?xml\s+[^?]*?encoding\s*=\s*["']([^"']+)["']/i.exec(prefix)?.[1]?.toLowerCase().replace('_', '-') || '';
  if (declared && !/^(?:utf-?8|utf-16(?:le|be)?|us-ascii|ascii|gb18030|gb2312|gbk|shift-jis|sjis|windows-1252|iso-8859-1)$/.test(declared)) invalid('unsupported encoding ' + declared);
  if (declared === 'utf-16' && !utf16) invalid(bom?'BOM / encoding mismatch':'UTF-16 byte order missing');
  if (declared.endsWith('ascii') && b.some(x => x >= 128)) invalid('invalid ASCII');
  const encoding = declared === 'utf-16' ? utf16 : new TextDecoder(declared || bom || 'utf-8').encoding;
  if (bom && encoding !== bom) invalid('BOM / encoding mismatch');
  let xml;
  try { xml = new TextDecoder(encoding, { fatal: true }).decode(b); }
  catch { invalid('invalid ' + encoding + ' · save as UTF-8'); }
  if (/[\u0000\ufffd]/.test(xml) || /<!ENTITY\b|<!DOCTYPE[^>]*\[/i.test(xml)) invalid('invalid characters or DTD subset');
  // The standard public MusicXML doctype is common. Discard it before parsing.
  return { xml: xml.replace(/<!DOCTYPE\s+[^>]*>/ig, ''), encoding };
}
export function parseScoreDom(xml) {
  if (/<!ENTITY\b|<!DOCTYPE[^>]*\[/i.test(xml)) invalid('DTD subset');
  let error = '';
  const fail = message => { error ||= String(message).slice(0, 200); };
  const doc = new XmlDOM({ errorHandler: { warning: fail, error: fail, fatalError: fail } })
    .parseFromString(xml, 'application/xml');
  if (error || !doc?.documentElement || doc.getElementsByTagName('parsererror').length) invalid(error || 'invalid XML');
  return doc;
}
const utf8 = new TextDecoder('utf-8', { fatal: true });
function directory(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.length);
  const u32 = i => dv.getUint32(i, true), u16 = i => dv.getUint16(i, true);
  let end = b.length - 22;
  while (end >= Math.max(0, b.length - 65557) && (u32(end) !== 0x06054b50 || end + 22 + u16(end+20) !== b.length)) end--;
  if (end < Math.max(0, b.length - 65557) || u32(end+4) !== 0 || u16(end+8) !== u16(end+10)) invalid('broken or multi-disk ZIP');
  const count = u16(end+10), start = u32(end+16);
  if (!count || count > 2048 || u32(end+12)+start !== end) invalid('ZIP directory limit');
  const files = new Map();
  let i = start, total = 0;
  for (let n = 0; n < count; n++) {
    if (i+46 > end || u32(i) !== 0x02014b50) invalid('ZIP directory');
    const size = u32(i+24), packed = u32(i+20), len = u16(i+28), at = u32(i+42);
    const name = utf8.decode(b.subarray(i+46, i+46+len));
    const method = u16(i+10);
    if (!name || /(^\/|\\|:|\0|(?:^|\/)\.\.?(?:\/|$))/.test(name) || files.has(name)) invalid('ZIP entry path');
    if ((u16(i+8)&1) || ![0,8].includes(method) || at+30 > start || u32(at)!==0x04034b50 ||
      (u16(at+6)&1) || u16(at+8)!==method || utf8.decode(b.subarray(at+30,at+30+u16(at+26)))!==name) invalid('encrypted or damaged MXL');
    const from = at+30+u16(at+26)+u16(at+28);
    if (from+packed > start || size > SCORE_LIMIT || (total+=size) > 192*MiB || size > Math.max(2*MiB,packed*500)) invalid('MXL size limit');
    const crc = u32(i+16);
    files.set(name, async (cap = SCORE_LIMIT) => {
      if (size > cap) invalid('MXL part too large');
      let data = b.subarray(from, from + packed);
      if (method === 8) {
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        const reader = stream.getReader(), result = new Uint8Array(size);
        let used = 0;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (used + value.length > size) { await reader.cancel(); invalid('MXL inflated size'); }
          result.set(value, used); used += value.length;
        }
        data = result.subarray(0,used);
      }
      if (data.length !== size || crc32(data) !== crc) invalid('MXL CRC / size mismatch');
      return decodeXml(data);
    });
    i += 46+len+u16(i+30)+u16(i+32);
  }
  if (i !== end) invalid('ZIP directory length');
  return files;
}
export async function readScore(input) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (b.length > SCORE_LIMIT) invalid('> 96 MiB');
  if (b[0] !== 80 || b[1] !== 75) return {...decodeXml(b), warnings: []};
  const files = directory(b), warnings = [];
  const container = files.get('META-INF/container.xml');
  let root;
  if (container) {
    const doc = parseScoreDom((await container(MiB)).xml);
    if (doc.documentElement.localName !== 'container') invalid('MXL container');
    for (const el of Array.from(doc.getElementsByTagNameNS('*', 'rootfile'))) {
      const type = el.getAttribute('media-type'), name = el.getAttribute('full-path');
      if (el.parentNode?.localName !== 'rootfiles' || el.parentNode.parentNode !== doc.documentElement) continue;
      if (name && files.has(name) && (!type || /musicxml|application\/xml|text\/xml/i.test(type))) { root = name; break; }
    }
  } else {
    const candidates = Array.from(files.keys()).filter(k => !/^META-INF\//i.test(k) && /\.(musicxml|xml)$/i.test(k));
    if (candidates.length === 1) { root = candidates[0]; warnings.push('MXL · META-INF/container.xml → ' + root); }
  }
  if (!root) invalid('MXL · missing or ambiguous rootfile');
  return {...await files.get(root)(), root, warnings};
}
