// MIDI 解析 / 编码 / 歌曲模型（从 legacy FuFumidi.html 抽取，保持行为一致）
import { clamp, t } from './midi_deps.js';

/* ---------------- MIDI 文本编码：日文 = Shift-JIS，中文 = GBK ---------------- */
//
// MIDI 规范说 meta 文本是「ASCII」，但真实文件从来不是：
//   日文曲的歌词（0x05）、轨道名（0x03）、marker（0x06）多是 **Shift-JIS（CP932）**，
//   中文曲（尤其国内做的日文歌 MIDI）则多是 **GBK**，少数现代工具才写 UTF-8。
// 旧实现一律 `TextDecoder('utf-8')`，两类文件整句都变成「�」。
//
// ★ 只加 Shift-JIS 还不够：GBK 的中文字节在 SJIS 里也「合法」，会解成一串半角片假名
//   （「鸟之诗」→「ﾄｮﾊｫ」），看着有字其实全错，比乱码更难发现。所以两种编码都试，
//   用字符分布打分选更可信的一份（假名 +4 / 汉字 +1 / 半角片假名 -3）。
//
// 判定顺序：BOM → 严格 UTF-8（合法即用）→ SJIS / GBK 严格解码 → 打分 → 宽松 UTF-8 兜底。
// 纯 ASCII 在三条路径下结果相同，英文曲名不受影响。
// 返回的 `enc` 会跟着事件走，导出时按原编码写回（见 encodeMidiText）。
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

const MIDI_ENCODINGS = [
  { enc: 'sjis', decoder: 'shift_jis' },
  { enc: 'gbk', decoder: 'gbk' },
];

function tryDecode(b, decoder) {
  try { return new TextDecoder(decoder, { fatal: true }).decode(b); } catch (e) { return null; }
}

export function decodeMidiText(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!b.length) return { text: '', enc: 'utf8' };
  if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) {
    return { text: new TextDecoder('utf-8').decode(b.subarray(3)), enc: 'utf8' };
  }
  const utf8 = tryDecode(b, 'utf-8');
  if (utf8 != null) return { text: utf8, enc: 'utf8' };
  const cands = [];
  for (const c of MIDI_ENCODINGS) {
    const t = tryDecode(b, c.decoder);
    if (t != null) cands.push({ text: t, enc: c.enc });
  }
  if (!cands.length) return { text: new TextDecoder('utf-8').decode(b), enc: 'utf8' };
  if (cands.length === 1) return cands[0];
  // 两种都「合法」：按字符分布选。平假名/片假名只在日文出现，半角片假名几乎只会是
  // GBK 被当成 SJIS 解出来的残渣 —— 这两条足以区分绝大多数真实文件。
  let best = cands[0], bestScore = textScore(cands[0].text);
  for (let i = 1; i < cands.length; i++) {
    const s = textScore(cands[i].text);
    if (s > bestScore) { best = cands[i]; bestScore = s; }
  }
  return best;
}

// 反查编码表：浏览器只有解码器，没有编码器。
// 遍历所有合法单/双字节组合喂 TextDecoder，建 Unicode→字节 的反表（首次几~几十毫秒，之后复用）。
// 不用 core/shift_jis.js 那张 80KB 静态表 —— midi.js 在主包里，首屏不值得为「导出日文/中文 MIDI」付这份体积。
const _revMaps = {};
function reverseMap(enc) {
  if (_revMaps[enc]) return _revMaps[enc];
  const meta = MIDI_ENCODINGS.find((c) => c.enc === enc);
  const m = new Map();
  let dec = null;
  try { dec = meta ? new TextDecoder(meta.decoder, { fatal: true }) : null; } catch (e) { dec = null; }
  if (dec) {
    // 单字节：SJIS 的 0xA1-0xDF 是半角片假名；GBK 没有可打印的单字节区，试一遍也无害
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

/** 按编码把文本编成 MIDI meta 字节。enc 为 sjis/gbk 时若含编不出的字符（另一语言的汉字/emoji）整条退回 UTF-8，避免写成 '?' 丢字。 */
export function encodeMidiText(text, enc = 'utf8') {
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

/* ---------------- 解析 ---------------- */
export function parseMidi(bytes) {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  if (bytes.length < 14) throw t('文件过短，不是有效的 MIDI');
  let p = 0;
  const u8 = () => bytes[p++];
  const u16 = () => ((u8() << 8) | u8()) & 0xffff;
  const u32 = () => ((u8() << 24) | (u8() << 16) | (u8() << 8) | u8()) >>> 0;
  // 结构标签（MThd/MTrk）与 meta 文本分开：前者一定是 ASCII，后者要带编码回传
  function readBytes(len) { const b = new Uint8Array(len); for (let i = 0; i < len; i++) b[i] = u8(); return b; }
  function ascii(len) { return decodeMidiText(readBytes(len)).text; }
  function metaStr(len) { return decodeMidiText(readBytes(len)); }
  function vlq() { let v = 0, b, n = 0; do { b = u8(); v = (v << 7) | (b & 0x7f); } while ((b & 0x80) && ++n < 4); return v; }

  if (ascii(4) !== 'MThd') throw t('不是有效的 MIDI 文件（缺少 MThd 头）');
  u32();
  const format = u16();
  const ntrks = u16();
  const div = u16();
  let ticksPerBeat = div & 0x7fff;
  /* v6.0.0 P0-6：SMPTE division（高字节是负 fps 的二补码，低字节是每帧 tick 数）。
     例：0xE728 = fps 25、40 ticks/frame；时间换算走 smpte，不再用 tempoMap 积分。 */
  let smpte = null;
  if (div & 0x8000) {
    const fps = 256 - ((div >> 8) & 0xff);
    const ticksPerFrame = div & 0xff;
    if (fps > 0 && ticksPerFrame > 0) { smpte = { fps, ticksPerFrame }; ticksPerBeat = ticksPerFrame; }
  }

  const tracks = [];
  if (ntrks > 256) throw t('MIDI 轨道数异常（') + ntrks + t('），拒绝解析');
  for (let tr = 0; tr < ntrks; tr++) {
    if (ascii(4) !== 'MTrk') throw t('轨道块损坏');
    const len = u32(), end = p + len;
    let tick = 0, running = 0, ch = 0, program = -1, name = '', nameEnc = 'utf8';
    const notes = [], active = new Map(), events = [], ccs = [];
    const close = n => {
      const a = active.get(n);
      if (a) { notes.push({ start: a.start, end: tick, midi: n, vel: a.vel, ch: a.ch }); active.delete(n); }
    };
    while (p < end) {
      tick += vlq();
      let status = u8();
      if (status < 0x80) { status = running; p--; } else running = status;
      if (status === 0xff) {
        const mt = u8(), ml = vlq();
        if (mt === 0x2f) break;
        if (mt === 0x51) { const us = (u8() << 16) | (u8() << 8) | u8(); events.push({ tick, type: 'tempo', us }); }
        else if (mt === 0x58) { const num = u8(), den = Math.pow(2, u8()); u8(); u8(); events.push({ tick, type: 'sig', num, den }); }
        else if (mt === 0x59) { let sf = u8(); if (sf >= 128) sf -= 256; const mi = u8(); events.push({ tick, type: 'key', sf, mi }); }  // sf 是带符号字节（-7..7）
        else if (mt === 0x02) { const s = metaStr(ml); events.push({ tick, type: 'copyright', text: s.text, enc: s.enc }); }
        else if (mt === 0x03) { const s = metaStr(ml); if (!name) { name = s.text; nameEnc = s.enc; } events.push({ tick, type: 'name', text: s.text, enc: s.enc }); }
        /* ★ v6.0.0 P0-1：meta 文本要按类型分开保留 —— 0x01 文本 / 0x05 歌词 / 0x06 marker / 0x07 cue。
           旧实现把 0x06 和 0x01 都记成 'text'，导出时 marker 与普通文本会互相覆盖。
           ★ 6.7.6：每条文本都带 `enc`（utf8/sjis），导出按原编码写回。 */
        else if (mt === 0x01) { const s = metaStr(ml); events.push({ tick, type: 'text', text: s.text, enc: s.enc }); }
        else if (mt === 0x05) { const s = metaStr(ml); events.push({ tick, type: 'lyric', text: s.text, enc: s.enc }); }
        else if (mt === 0x06) { const s = metaStr(ml); events.push({ tick, type: 'marker', text: s.text, enc: s.enc }); }
        else if (mt === 0x07) { const s = metaStr(ml); events.push({ tick, type: 'cue', text: s.text, enc: s.enc }); }
        else { for (let i = 0; i < ml; i++) u8(); }
      } else if (status === 0xf0 || status === 0xf7) {
        const sl = vlq(); for (let i = 0; i < sl; i++) u8();
      } else {
        const ty = status & 0xf0; ch = status & 0x0f;
        if (ty === 0x80) { const n = u8(); u8(); close(n); }
        else if (ty === 0x90) { const n = u8(), v = u8(); if (v === 0) close(n); else { if (active.has(n)) close(n); active.set(n, { start: tick, vel: v, ch }); } }
        else if (ty === 0xc0) { program = u8(); events.push({ tick, type: 'program', program, ch }); }
        else if (ty === 0xb0) { const cc = u8(), cv = u8(); ccs.push({ tick, cc, cv, ch }); if (cc === 7) events.push({ tick, type: 'cc7', val: cv }); }
        else if (ty === 0xe0) { const lo = u8(), hi = u8(); events.push({ tick, type: 'bend', val: (hi << 7) | lo, ch }); }
        /* ★ v6.0.0 P0-1：aftertouch 不能再丢（旧实现读完就扔，导出必然丢事件）。
           0xA0 = 复音触后（note + pressure）；0xD0 = 通道触后（pressure）。 */
        else if (ty === 0xa0) { const n = u8(), v = u8(); events.push({ tick, type: 'polytouch', note: n, val: v, ch }); }
        else if (ty === 0xd0) { const v = u8(); events.push({ tick, type: 'chaintouch', val: v, ch }); }
        else { for (let i = 0; i < 2; i++) { if (p < end) u8(); } }
      }
    }
    for (const [n, a] of active) notes.push({ start: a.start, end: tick, midi: n, vel: a.vel, ch: a.ch });
    tracks.push({ name, nameEnc, program, ch, notes, events, ccs });
  }
  return { format, ntrks, ticksPerBeat, divisionRaw: div, smpte, tracks };
}

/* ---------------- 编码 ---------------- */
function vlqBytes(v) {
  v = Math.max(0, Math.round(v));
  const out = [v & 0x7f]; v >>= 7;
  while (v > 0) { out.unshift((v & 0x7f) | 0x80); v >>= 7; }
  return out;
}
function asciiBytes(s) { return Array.from(new TextEncoder().encode(s)); }

/* ---------------- 编码（v6.0.0 P0-1：事件级保真 + 正确的 format 1） ---------------- */
// 文本类 meta 事件：编码跟着事件走（解析时判定，见 decodeMidiText）。
// 没带 enc 的（用户新加的歌词/文本）用调用方给的默认编码。
function metaText(type, text, enc) {
  const b = encodeMidiText(String(text == null ? "" : text), enc);
  return [0xff, type, ...vlqBytes(b.length), ...b];
}
function metaKey(sf, mi) {
  return [0xff, 0x59, 2, (Math.round(Number(sf) || 0)) & 0xff, (Math.round(Number(mi) || 0)) & 0xff];
}

/* 同一 tick 内的写出顺序：meta → program → note-off → CC/bend/触后 → note-on。
   旧实现只把 note-off 提到最前，导致「同一 tick 的 meta 与 note-on」顺序不稳定；
   解析回来时 delta/事件次序就与源文件不一致（round-trip 对比会红）。 */
function evRank(bytes) {
  const st = bytes[0];
  if (st === 0xff) return 0;
  if ((st & 0xf0) === 0xc0) return 1;
  if ((st & 0xf0) === 0x80) return 2;
  if ((st & 0xf0) === 0x90) return 4;
  return 3;
}

/** 从轨道事件里兜底收集全局 meta（未显式传 tempoMap/sigMap/keySig 时用） */
function collectMeta(tracks, type) {
  const seen = new Map();
  for (const tr of tracks) for (const e of (tr.events || [])) {
    if (!e || e.type !== type) continue;
    const tick = Math.max(0, Math.round(e.tick || 0));
    seen.set(tick, Object.assign({}, e, { tick }));
  }
  return [...seen.values()].sort((a, b) => a.tick - b.tick);
}

export function encodeMidi(tracks, opts = {}) {
  tracks = Array.isArray(tracks) ? tracks : [];
  let div = clamp(Math.round(opts.division || opts.ticksPerBeat || 480), 24, 0x7fff);
  const smpte = opts.smpte && Number(opts.smpte.fps) > 0
    ? { fps: clamp(Math.round(Number(opts.smpte.fps)), 1, 255), ticksPerFrame: clamp(Math.round(Number(opts.smpte.ticksPerFrame) || 40), 1, 255) }
    : null;
  if (smpte) div = (((256 - smpte.fps) & 0xff) << 8) | (smpte.ticksPerFrame & 0xff);
  /* ★ P0-1：format 必须按轨数决定 —— 旧实现写死 format 0 却带 ntrks>1（格式 0 是多轨合并语义，
     多轨 format 0 在多数 DAW 里会被拆错轨）。 >1 轨写 1；opts.format 可显式覆盖（导出测试用）。 */
  const format = opts.format != null ? (Math.round(Number(opts.format)) === 1 ? 1 : 0) : (tracks.length > 1 ? 1 : 0);
  const ntrks = Math.max(1, tracks.length);

  // ---- 全局 meta：tempo / 拍号 / 调号（写在 0 号轨，format 1 的 conductor track 约定） ----
  const tempoList = (Array.isArray(opts.tempoMap) && opts.tempoMap.length) ? opts.tempoMap : collectMeta(tracks, "tempo");
  const sigList = (Array.isArray(opts.sigMap) && opts.sigMap.length) ? opts.sigMap : collectMeta(tracks, "sig");
  const metaEvs = [];
  const tempoSeen = new Map();
  for (const e of tempoList) {
    if (!e) continue;
    const tick = Math.max(0, Math.round(e.tick || 0));
    const us = clamp(Math.round(e.us || 500000), 1, 0xffffff);
    tempoSeen.set(tick, { tick, bytes: [0xff, 0x51, 3, (us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff], order: 0 });
  }
  for (const v of tempoSeen.values()) metaEvs.push(v);
  const sigSeen = new Map();
  for (const e of sigList) {
    if (!e) continue;
    const tick = Math.max(0, Math.round(e.tick || 0));
    const denExp = clamp(Math.round(Math.log2(Math.max(1, Number(e.den) || 4))), 0, 7);
    sigSeen.set(tick, { tick, bytes: [0xff, 0x58, 4, (Number(e.num) || 4) & 0xff, denExp, 24, 8], order: 1 });
  }
  for (const v of sigSeen.values()) metaEvs.push(v);
  const keySig = opts.keySig || (collectMeta(tracks, "key")[0] || null);
  if (keySig && (keySig.sf != null || keySig.mi != null)) {
    const tick = Math.max(0, Math.round(keySig.tick || 0));
    metaEvs.push({ tick, bytes: metaKey(keySig.sf, keySig.mi), order: 2 });
  }
  if (opts.copyright) {
    const b = asciiBytes(String(opts.copyright));
    metaEvs.push({ tick: 0, bytes: [0xff, 0x02, ...vlqBytes(b.length), ...b], order: -1 });
  }
  metaEvs.sort((a, b) => a.tick - b.tick || a.order - b.order);

  const chunks = [[0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6,
    (format >> 8) & 0xff, format & 0xff, (ntrks >> 8) & 0xff, ntrks & 0xff, (div >> 8) & 0xff, div & 0xff]];

  tracks.forEach((tr, ti) => {
    const ev = [];
    const ch = (tr.ch != null ? tr.ch : 0) & 0x0f;
    const push = (tick, bytes) => ev.push({ tick: Math.max(0, Math.round(Number(tick) || 0)), bytes, rank: evRank(bytes) });
    // 本轨的默认文本编码：优先看歌词事件的实测编码（日文曲整轨都是 SJIS），
    // 其次看轨道名，最后 UTF-8。用户新加的歌词（没有 enc）按它写，不会把整轨变成两种编码混排。
    const firstLyric = (tr.events || []).find((e) => e && e.type === 'lyric' && e.enc);
    const trackEnc = (firstLyric && firstLyric.enc) || tr.nameEnc || 'utf8';
    if (tr.name) push(0, metaText(0x03, tr.name, tr.nameEnc || trackEnc));
    if (ti === 0) for (const m of metaEvs) push(m.tick, m.bytes);

    // 轨道事件：歌词/文本/marker/cue/bend/触后/中途 program
    const progTicks = new Set();
    for (const e of (tr.events || [])) {
      if (!e || e.type == null) continue;
      const tick = Math.max(0, Math.round(Number(e.tick) || 0));
      const chn = e.ch != null ? (e.ch & 0x0f) : ch;
      if (e.type === "lyric") push(tick, metaText(0x05, e.text, e.enc || trackEnc));
      else if (e.type === "marker") push(tick, metaText(0x06, e.text, e.enc || trackEnc));
      else if (e.type === "cue") push(tick, metaText(0x07, e.text, e.enc || trackEnc));
      else if (e.type === "text") push(tick, metaText(0x01, e.text, e.enc || trackEnc));
      else if (e.type === "program") { push(tick, [0xc0 | chn, (Number(e.program) || 0) & 0x7f]); progTicks.add(tick); }
      else if (e.type === "bend") {
        const v = clamp(Math.round(Number(e.val) || 0), 0, 0x3fff);
        push(tick, [0xe0 | chn, v & 0x7f, (v >> 7) & 0x7f]);
      } else if (e.type === "polytouch") {
        push(tick, [0xa0 | chn, clamp(Math.round(Number(e.note) || 0), 0, 127), clamp(Math.round(Number(e.val) || 0), 0, 127)]);
      } else if (e.type === "chaintouch") {
        push(tick, [0xd0 | chn, clamp(Math.round(Number(e.val) || 0), 0, 127)]);
      }
      // tempo/sig/key/name/cc7 不在这里写：tempo/sig/key 走全局 meta，name 在轨首写，cc7 走 ccs
    }
    // tr.program 是"轨首音色"；若轨道里已有任何 program 事件（来自源文件的中途换音色），
    // 不能再补一个 tick0 的 program（会把中途最终音色错写回开头）。
    if (tr.program != null && progTicks.size === 0) push(0, [0xc0 | ch, Number(tr.program) & 0x7f]);
    for (const p of (tr.pcs || [])) {
      if (!p || p.program == null) continue;
      const pch = p.ch != null ? (p.ch & 0x0f) : ch;
      push(Math.max(0, Math.round(Number(p.tick) || 0)), [0xc0 | pch, Number(p.program) & 0x7f]);
    }
    for (const n of (tr.notes || [])) {
      if (!n || n.midi == null) continue;
      const nch = n.ch != null ? (n.ch & 0x0f) : ch;
      const v = clamp(n.vel != null ? n.vel : 100, 1, 127);
      push(n.start, [0x90 | nch, n.midi & 0x7f, v]);
      push(n.end, [0x80 | nch, n.midi & 0x7f, 64]);
    }
    for (const c of (tr.ccs || [])) {
      if (!c || c.cc == null) continue;
      const cch = c.ch != null ? (c.ch & 0x0f) : ch;
      push(Math.max(0, Math.round(Number(c.tick) || 0)), [0xb0 | cch, c.cc & 0x7f, (c.cv != null ? c.cv : c.val) & 0x7f]);
    }
    // 稳定排序：tick → rank → 原插入序（Array.sort 在现代 V8 是稳定排序）
    ev.sort((a, b) => a.tick - b.tick || a.rank - b.rank);
    let last = 0;
    const body = [];
    for (const e of ev) { body.push(...vlqBytes(e.tick - last), ...e.bytes); last = e.tick; }
    body.push(...vlqBytes(0), 0xff, 0x2f, 0x00);
    chunks.push([0x4d, 0x54, 0x72, 0x6b, (body.length >>> 24) & 0xff, (body.length >>> 16) & 0xff, (body.length >>> 8) & 0xff, body.length & 0xff, ...body]);
  });
  let total = 0; for (const c of chunks) total += c.length;
  const out = new Uint8Array(total); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
/* ---------------- 歌曲模型 ---------------- */
export function buildSong(mid, meta = {}) {
  const tpb = mid.ticksPerBeat;
  const tempoEvents = [], sigEvents = [];
  /* P1-7：版权元事件（0x02）单独提出来，导出时可回填 */
  let copyright = '';
  for (const tr of mid.tracks) for (const e of (tr.events || [])) { if (e.type === 'copyright' && !copyright) copyright = e.text; }
  let keySig = null;
  for (const tr of mid.tracks) for (const e of tr.events) {
    if (e.type === 'tempo') tempoEvents.push({ tick: e.tick, us: e.us });
    else if (e.type === 'sig') sigEvents.push({ tick: e.tick, num: e.num, den: e.den });
    else if (e.type === 'key' && !keySig) keySig = { sf: e.sf, mi: e.mi };
  }
  tempoEvents.sort((a, b) => a.tick - b.tick);
  const map = [{ tick: 0, us: 500000, sec: 0 }];
  for (const e of tempoEvents) {
    const prev = map[map.length - 1];
    if (e.tick === prev.tick) { prev.us = e.us; continue; }
    const sec = prev.sec + (e.tick - prev.tick) * prev.us / 1e6 / tpb;
    map.push({ tick: e.tick, us: e.us, sec });
  }
  sigEvents.sort((a, b) => a.tick - b.tick);
  const sigMap = [{ tick: 0, num: 4, den: 4 }];
  for (const e of sigEvents) {
    const l = sigMap[sigMap.length - 1];
    if (e.tick === l.tick) { l.num = e.num; l.den = e.den; } else sigMap.push({ tick: e.tick, num: e.num, den: e.den });
  }
  const smpte = mid.smpte && mid.smpte.fps ? mid.smpte : null;
  function baseSec(tick) {
    if (smpte) return tick / (smpte.fps * smpte.ticksPerFrame);
    let seg = map[0];
    for (let i = map.length - 1; i >= 0; i--) if (map[i].tick <= tick) { seg = map[i]; break; }
    return seg.sec + (tick - seg.tick) * seg.us / 1e6 / tpb;
  }
  function secToTick(sec) {
    if (smpte) return Math.max(0, Number(sec) || 0) * smpte.fps * smpte.ticksPerFrame;
    if (sec <= 0) return 0;
    let prev = map[0];
    for (let i = 1; i < map.length; i++) {
      const cur = map[i];
      if (sec <= cur.sec) return prev.tick + (sec - prev.sec) * tpb * 1e6 / prev.us;
      prev = cur;
    }
    return prev.tick + (sec - prev.sec) * tpb * 1e6 / prev.us;
  }
  const tracks = mid.tracks.map((tk, i) => ({
    index: i,
    name: tk.name || (t('音轨 ') + (i + 1)),
    // 轨道名/歌词的原始编码（utf8/sjis）：导出 MIDI 时按它写回，日文曲不会变成 UTF-8 乱码
    nameEnc: tk.nameEnc || 'utf8',
    ch: tk.ch || 0,
    program: tk.program != null && tk.program >= 0 ? tk.program : 0,
    isDrum: tk.ch === 9,
    notes: tk.notes.slice().sort((a, b) => a.start - b.start),
    events: tk.events,
    ccs: (tk.ccs || []).slice(),
  }));
  // MIDI 的 program（音色）与 bank（音色库，CC0/CC32）是**通道级**状态：不跟随轨道，
  // 会在一首曲子里中途变化，而且文件常把 setup 事件放在与音符不同的轨道里
  // （例如格式 1 的 24 轨文件里，音符在轨 15~22，但各通道的音色事件分散在不同轨）。
  // 因此这里跨轨道按通道汇总成时间线，回放时逐音符取「该时刻该通道」的真实音色。
  const chanProg = new Map();   // ch -> [{tick, program}]
  const chanCtl = new Map();    // ch -> [{tick, cc, val}]，只收 CC0/CC32（库号）
  const pushTL = (m, ch, item) => { const a = m.get(ch); if (a) a.push(item); else m.set(ch, [item]); };
  for (const tk of mid.tracks) {
    for (const e of tk.events) if (e.type === 'program' && e.ch != null) pushTL(chanProg, e.ch, { tick: e.tick, program: e.program });
    for (const c of (tk.ccs || [])) if (c.ch != null && (c.cc === 0 || c.cc === 32)) pushTL(chanCtl, c.ch, { tick: c.tick, cc: c.cc, val: c.cv });
  }
  const byTick = (a, b) => a.tick - b.tick;
  for (const a of chanProg.values()) a.sort(byTick);
  for (const a of chanCtl.values()) a.sort(byTick);
  // 把 CC0（库号 MSB）/CC32（变体号 LSB）合成为「库号时间线」。
  // 注意不能直接取最后一条事件：文件里 CC32 紧跟 CC0 之后，最后一条的值恒为 0。
  // 库号取 CC0；只有 CC32 的文件（少见）退回用 CC32 的值。
  const chanBank = new Map();   // ch -> [{tick, bank}]
  for (const [ch, arr] of chanCtl) {
    let msb = null, lsb = null, last = -1;
    const out = [];
    for (const r of arr) {
      if (r.cc === 0) msb = r.val; else lsb = r.val;
      const bank = (msb != null ? msb : (lsb != null ? lsb : 0)) & 0x7f;
      if (bank !== last) { out.push({ tick: r.tick, bank }); last = bank; }
    }
    chanBank.set(ch, out);
  }
  // 二分找出「tick 之前最后一条」记录的下标；没有则 -1
  function lastAt(arr, tick) {
    if (!arr || !arr.length || arr[0].tick > tick) return -1;
    let lo = 0, hi = arr.length - 1, ans = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m].tick <= tick) { ans = m; lo = m + 1; } else hi = m - 1; }
    return ans;
  }
  // 通道在 tick 时刻的状态：program 为 null 表示文件没写过（调用方自行给默认值）；bank 默认 0 号库。
  function chanStateAt(ch, tick) {
    let program = null, bank = 0;
    const ps = chanProg.get(ch);
    const pi = lastAt(ps, tick);
    if (pi >= 0) program = ps[pi].program;
    const bs = chanBank.get(ch);
    const bi = lastAt(bs, tick);
    if (bi >= 0) bank = bs[bi].bank;
    return { program, bank };
  }
  let totalTicks = 0;
  for (const tr of tracks) for (const n of tr.notes) totalTicks = Math.max(totalTicks, n.end);
  totalTicks += tpb;
  const song = Object.assign({ format: mid.format, tpb, smpte, tracks, tempoMap: map, sigMap, keySig, copyright, totalTicks, chanStateAt }, meta);
  song.totalSec = baseSec(song.totalTicks);
  song.baseSec = baseSec;
  song.secToTick = secToTick;
  song.initialBpm = Math.round(60e6 / map[0].us);
  // ★ 2026-10-18：小节数必须按**拍号**算（旧写法 ceil(totalTicks / tpb·4) 假定 4/4）。
  //   3/8 的曲子会被算成 1/3 的小节数 → 转谱页/总谱直接截断（实测 87 小节被当成 33 小节）。
  const _s0 = sigMap[0] || { num: 4, den: 4 };
  const _barLen = Math.max(1, Math.round(_s0.num * tpb * 4 / _s0.den));
  song.bars = Math.max(1, Math.ceil(song.totalTicks / _barLen));
  return song;
}
