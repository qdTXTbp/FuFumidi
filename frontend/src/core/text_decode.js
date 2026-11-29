// 文本字节解码 / 编码：UTF-8、Shift-JIS（日文）、GBK（中文）自动判别。
//
// 为什么需要它：MIDI 的 meta 文本、.lrc/.txt 歌词文件都不是 UTF-8 一种。
// 日文文件几乎都是 Shift-JIS，国内文件大多是 GBK，只有近年工具才写 UTF-8。
// 而 GBK 的字节在 Shift-JIS 里也「合法」，会被解成一串半角片假名
// （「鸟之诗」→「ﾄｮﾊｫ」）—— 看着有字其实全错，比「�」更难发现。
//
// 判定顺序：BOM → 严格 UTF-8（合法即用）→ SJIS / GBK 严格解码 → 字符分布打分 → 宽松 UTF-8 兜底。
// 纯 ASCII 在三条路径下结果相同，英文内容不受影响。
//
// 编码方向（导出）用**运行时反查**：浏览器只有解码器没有编码器，
// 这里遍历合法字节组合喂 TextDecoder 建 Unicode→字节 反表（首次几~几十毫秒，之后复用）。
// 不用 core/shift_jis.js 那张 80KB 静态表 —— 这个模块在主包里，不值得为首屏付这份体积。

function textScore(s) {
  let score = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp >= 0x3040 && cp <= 0x30FF) score += 4;          // 平假名/片假名：日文强信号
    else if (cp >= 0x4E00 && cp <= 0x9FFF) score += 1;     // 汉字：中日都有，中性偏正
    else if (cp >= 0xFF61 && cp <= 0xFF9F) score -= 3;     // 半角片假名：GBK 被误当 SJIS 的典型产物
    else if (cp >= 0xE000 && cp <= 0xF8FF) score -= 6;     // 私用区
    else if (cp < 0x20 || (cp >= 0x7F && cp < 0xA0)) score -= 6; // 控制字符
    else if (cp >= 0xFF01 && cp <= 0xFF60) score += 1;     // 全角英数/标点：日文文本常见（如「１ａ」）
  }
  return score;
}

export const TEXT_ENCODINGS = [
  { enc: 'sjis', decoder: 'shift_jis' },
  { enc: 'gbk', decoder: 'gbk' },
];

// 严格解码优先；失败时退回容错解码并数出替换字符（U+FFFD）个数。
//
// ★ 为什么必须容错：真实歌词文件经常只坏一两个字节。酷狗导出的 LRC 里就出现过
//   GBK 文本中间插一个孤立的 0xAD —— 严格解码整篇失败，于是被判成「不是 GBK」，
//   最后落到 UTF-8 兜底，整篇变成一屏替换字符（用户看到的就是满屏 ◆）。
//   容错解码 + 替换字符惩罚能保住 99.8% 的正常内容。
function tryDecode(b, decoder) {
  try { return { text: new TextDecoder(decoder, { fatal: true }).decode(b), bad: 0 }; } catch (e) { /* 含非法字节，走容错 */ }
  let text = '';
  try { text = new TextDecoder(decoder).decode(b); } catch (e) { return null; }
  const m = text.match(/\uFFFD/g);
  return { text, bad: m ? m.length : 0 };
}

/** 字节 → { text, enc }。enc 为 'utf8' | 'sjis' | 'gbk'，供导出时写回原编码。 */
export function decodeTextBytes(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!b.length) return { text: '', enc: 'utf8' };
  // UTF-8 BOM
  if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) {
    return { text: new TextDecoder('utf-8').decode(b.subarray(3)), enc: 'utf8' };
  }
  // UTF-16 BOM：Windows 记事本「Unicode / Unicode big endian」保存的 .lrc/.txt 就是这种。
  // 不认 BOM 的话 UTF-8 严格解码会因 0xFF/0xFE 失败，落到 SJIS/GBK 再失败，
  // 最后整篇变成替换字符 —— 用户看到的就是一屏 ◆。
  if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) {
    return { text: new TextDecoder('utf-16le').decode(b.subarray(2)), enc: 'utf8' };
  }
  if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) {
    return { text: new TextDecoder('utf-16be').decode(b.subarray(2)), enc: 'utf8' };
  }
  const utf8 = tryDecode(b, 'utf-8');
  if (utf8 && utf8.bad === 0) return { text: utf8.text, enc: 'utf8' };

  // 严格 UTF-8 不成立（或有坏字节）：三个候选都做容错解码，按「字符分布 - 替换字符」打分。
  const cands = [];
  if (utf8) cands.push({ ...utf8, enc: 'utf8' });
  for (const c of TEXT_ENCODINGS) {
    const r = tryDecode(b, c.decoder);
    if (r) cands.push({ ...r, enc: c.enc });
  }
  if (!cands.length) return { text: new TextDecoder('utf-8').decode(b), enc: 'utf8' };
  if (cands.length === 1) return { text: cands[0].text, enc: cands[0].enc };
  // 每个替换字符重罚：坏一个字节不该毁掉整篇，但整篇都是替换字符的候选必须淘汰。
  let best = cands[0], bestScore = textScore(cands[0].text) - cands[0].bad * 4;
  for (let i = 1; i < cands.length; i++) {
    const score = textScore(cands[i].text) - cands[i].bad * 4;
    if (score > bestScore) { best = cands[i]; bestScore = score; }
  }
  return { text: best.text, enc: best.enc };
}

const _revMaps = {};
function reverseMap(enc) {
  if (_revMaps[enc]) return _revMaps[enc];
  const meta = TEXT_ENCODINGS.find((c) => c.enc === enc);
  const m = new Map();
  let dec = null;
  try { dec = meta ? new TextDecoder(meta.decoder, { fatal: true }) : null; } catch (e) { dec = null; }
  if (dec) {
    // 单字节：SJIS 的 0xA1-0xDF 是半角片假名；GBK 没有可打印单字节区，试一遍也无害
    for (let b = 0xA1; b <= 0xDF; b++) {
      try { const s = dec.decode(Uint8Array.of(b)); if (s.length === 1) m.set(s.codePointAt(0), [b]); } catch (e) { /* 未定义字节 */ }
    }
    // 双字节：首字节 0x81-0xFE，尾字节 0x40-0xFE（不含 0x7F）
    for (let hi = 0x81; hi <= 0xFE; hi++) {
      for (let lo = 0x40; lo <= 0xFE; lo++) {
        if (lo === 0x7F) continue;
        try { const s = dec.decode(Uint8Array.of(hi, lo)); if (s.length === 1) m.set(s.codePointAt(0), [hi, lo]); } catch (e) { /* 未定义组合 */ }
      }
    }
  }
  _revMaps[enc] = m;
  return m;
}

/** 文本 → 字节。enc 为 sjis/gbk 时若含编不出的字符（另一语言汉字/emoji）整条退回 UTF-8，避免写成 '?' 丢字。 */
export function encodeTextBytes(text, enc = 'utf8') {
  const s = String(text == null ? '' : text);
  if (enc !== 'sjis' && enc !== 'gbk') return new TextEncoder().encode(s);
  const rev = reverseMap(enc);
  if (!rev.size) return new TextEncoder().encode(s);
  const out = [];
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp < 0x80) { out.push(cp); continue; }       // ASCII 直通
    const b = rev.get(cp);
    if (!b) return new TextEncoder().encode(s);      // 有编不出的字符 → 整条 UTF-8，别写问号
    out.push(b[0], ...(b.length > 1 ? [b[1]] : []));
  }
  return Uint8Array.from(out);
}

/** 导出给外部软件/播放器的文本：加 UTF-8 BOM。
 *  Windows 记事本、老播放器、车载机常常不看 charset 猜测，BOM 是唯一能让它们认 UTF-8 的标记；
 *  现代播放器（foobar/AIMP/PotPlayer）带不带都能读。 */
export function withBom(text) {
  return '\uFEFF' + String(text == null ? '' : text);
}
