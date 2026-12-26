// ============================================================
// 音符瀑布 v2 —— 重写版（2026-12）
//
// 旧瀑布（scene/compile + raster/webgl2 + post/bloom2d）是一套很重的「图元编译器 +
// GPU 光栅 + 泛光后处理」流水线：3D 键盘、透视坡道、坡道光带、粒子、光柱、残影、
// 玻璃块…… 观感更像特效演示而不是「读谱」：
//   · 默认摊开全部 88 键 → 音符被压成细条，音高走向很难读；
//   · 背景 / 网格 / 键盘 / 光晕互相抢对比度，画面发糊；
//   · 每帧要走编译器 + 光栅器两条路，参数一多就慢。
//
// 这一版只保留「看谱」真正需要的东西（重写，不复用旧 compiler）：
//   · 音域自适应：默认按曲目实际用到的音高取景（两侧留白），音符宽、落点清楚；
//     「缩放」滑杆在自适应基础上再放大/缩小（100% = 恰好装下这首歌）；
//   · 一条清晰的击键线；小节线 + 拍线只做低对比度参考；
//   · 扁平键盘（白键浅灰 / 黑键深灰），只有被按下的键上色发光；
//   · 音符是圆角条：轨道色渐变 + 顶部高光 + 落点白边，越接近击键线越亮，
//     正在发声的再加一层柔光；力度大 → 略亮；
//   · 背景沿用「主题 / 纯色 / 图片 / 动态壁纸 / 透明」五档（与旧版同一份 bg 参数），
//     主题档画暗色舞台渐变，不再叠坡道光带。
//
// 实时（ViewViz：仪表盘 hero + 瀑布流）与视频导出（ViewConvert）共用本文件 ——
// 所以预览与成片一定是同一幅画。
// ============================================================
import { buildVizBlocks, visibleRange, ensurePm, WHITE_MIDI, whiteIndexOf, pitchGeom, paintVizBgDirect } from '../viz.js';
import { resolveTheme } from './state/themes.js';
import { noteColorOf, toHsl, hslHex } from './state/colors.js';

const WHITE_TOTAL = WHITE_MIDI.length;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/* 每份 state 一份缓存（ViewViz 的 rollState / ViewConvert 的 st / 无 state 时共用一份兜底）。
   只缓存「曲目 → 音符块」这类每帧不变的量；不存渲染状态，所以任意 tick 跳转/导出都成立。 */
const CACHES = new WeakMap();
const FALLBACK_STATE = {};
function cacheOf(opts) {
  const key = (opts && opts.state && typeof opts.state === 'object') ? opts.state : FALLBACK_STATE;
  let c = CACHES.get(key);
  if (!c) { c = { song: null, pedal: null, blocks: null, range: null }; CACHES.set(key, c); }
  return c;
}

/** 曲目实际用到的音高范围（用于自适应取景）；鼓/超低音不参与取景会把画面拖歪，这里按白键范围夹紧。 */
function rangeOf(byPitch) {
  let lo = 127, hi = 0, n = 0;
  for (const [pitch, arr] of byPitch) {
    if (!arr || !arr.length) continue;
    if (pitch < lo) lo = pitch;
    if (pitch > hi) hi = pitch;
    n++;
  }
  if (!n) return null;
  return { lo: Math.max(21, lo), hi: Math.min(108, hi) };
}

/** '#rrggbb' / '#rgb' → 'rgba(r,g,b,a)'；其它写法原样返回（由 globalAlpha 兜底）。 */
function withAlpha(color, a) {
  const s = String(color == null ? '' : color).trim();
  let m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) {
    const r = parseInt(m[1][0] + m[1][0], 16), g = parseInt(m[1][1] + m[1][1], 16), b = parseInt(m[1][2] + m[1][2], 16);
    return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
  }
  m = /^#([0-9a-f]{6})$/i.exec(s);
  if (m) {
    const r = parseInt(m[1].slice(0, 2), 16), g = parseInt(m[1].slice(2, 4), 16), b = parseInt(m[1].slice(4, 6), 16);
    return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
  }
  return s;
}

/** 圆角矩形路径（path 由调用方 beginPath）。 */
function rr(ctx, x, y, w2, h2, r) {
  const rad = Math.max(0, Math.min(r, w2 / 2, h2 / 2));
  if (rad <= 0.01) { ctx.rect(x, y, w2, h2); return; }
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w2 - rad, y);
  ctx.arcTo(x + w2, y, x + w2, y + rad, rad);
  ctx.lineTo(x + w2, y + h2 - rad);
  ctx.arcTo(x + w2, y + h2, x + w2 - rad, y + h2, rad);
  ctx.lineTo(x + rad, y + h2);
  ctx.arcTo(x, y + h2, x, y + h2 - rad, rad);
  ctx.lineTo(x, y + rad);
  ctx.arcTo(x, y, x + rad, y, rad);
  ctx.closePath();
}

/** 主题档的舞台底：深色纵向渐变 + 键盘上方的地面反光 + 轻微暗角。 */
function paintStage(ctx, w, h, hitY, theme) {
  const st = theme.stage || {};
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, st.top || '#0a0e18');
  g.addColorStop(1, st.bottom || '#131a2a');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  // 键盘上方的"舞台地面"反光：让击键线附近亮一点、读谱注意力落在落点
  if (hitY > 30) {
    const fh = Math.min(hitY, Math.max(60, h * 0.28));
    const f = ctx.createLinearGradient(0, hitY - fh, 0, hitY);
    f.addColorStop(0, withAlpha('#ffffff', 0));
    f.addColorStop(1, st.floor || 'rgba(90,140,220,0.10)');
    ctx.fillStyle = f;
    ctx.fillRect(0, hitY - fh, w, fh);
  }
  // 顶部压暗：最远处的音符淡出得自然（不硬切）
  const top = ctx.createLinearGradient(0, 0, 0, Math.min(hitY, h * 0.24));
  top.addColorStop(0, 'rgba(0,0,0,0.42)');
  top.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, w, Math.min(hitY, h * 0.24));
}

/** 背景：模式与旧版一致（theme / solid / image / wallpaper / transparent / keep）。 */
function paintBackground(ctx, w, h, bg, theme, hitY) {
  const mode = bg && bg.mode;
  if (mode === 'keep') return;
  if (mode === 'transparent') { ctx.clearRect(0, 0, w, h); return; }
  if (!mode || mode === 'theme') { paintStage(ctx, w, h, hitY, theme); return; }
  // solid / image / wallpaper 走 core/viz.js 的唯一实现（模糊/暗化/cover 全在里面）
  paintVizBgDirect(ctx, w, h, bg);
  // 图片/壁纸背景下加一层很薄的压暗：保证音符与键盘在亮图上还能读清
  ctx.save();
  ctx.fillStyle = 'rgba(3,6,14,0.22)';
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

/* ---------------------------------------------------------------
 * 键盘
 * ------------------------------------------------------------- */
function drawKeyboard(ctx, w, h, hitY, wk0, span, g, look, theme, fx) {
  const tk = theme.keys || {};
  const keyH = h - hitY;
  if (keyH <= 2) return;
  const pressed = look.pressed;         // Map<midi, color>
  const keyNames = !!fx.keyNames;
  const rrBottom = Math.min(7, g * 0.28);

  // —— 键盘底槽：一条深色阴影带，把键盘与坡道分开
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.34)';
  ctx.fillRect(0, hitY, w, 2);
  ctx.restore();

  // —— 白键
  for (let i = wk0; i < wk0 + span; i++) {
    const midi = WHITE_MIDI[i];
    const x = (i - wk0) * g;
    const c = pressed.get(midi);
    ctx.save();
    ctx.beginPath();
    // 只圆底角：用 clip 抹掉上方圆角（键盘上缘是齐的）
    rr(ctx, x + 0.6, hitY + 0.5, g - 1.2, keyH - 1, rrBottom);
    ctx.clip();
    if (c) {
      const hl = toHsl(c);
      const grd = ctx.createLinearGradient(0, hitY, 0, h);
      grd.addColorStop(0, hslHex(hl.h, Math.min(100, hl.s + 6), Math.min(86, hl.l + 22)));
      grd.addColorStop(0.55, hslHex(hl.h, hl.s, Math.min(74, hl.l + 8)));
      grd.addColorStop(1, hslHex(hl.h, hl.s, Math.max(30, hl.l - 12)));
      ctx.fillStyle = grd;
    } else {
      const grd = ctx.createLinearGradient(0, hitY, 0, h);
      grd.addColorStop(0, tk.wkTop || '#c6ccd4');
      grd.addColorStop(1, tk.wkBot || '#a6acb5');
      ctx.fillStyle = grd;
    }
    ctx.fillRect(x, hitY, g, keyH);
    // 键面顶部高光 + 底部阴影，给平键一点厚度
    ctx.fillStyle = 'rgba(255,255,255,0.30)';
    ctx.fillRect(x, hitY + 1, g, 1);
    ctx.fillStyle = 'rgba(0,0,0,0.14)';
    ctx.fillRect(x, h - 3, g, 3);
    ctx.restore();
    // 键缝
    ctx.fillStyle = 'rgba(0,0,0,0.30)';
    ctx.fillRect(x + g - 0.8, hitY, 1.4, keyH);
  }

  // —— 黑键（叠在白键之上）：骑在相邻白键的接缝上
  const bw = Math.max(4, Math.round(g * 0.6));
  const bh = Math.max(14, Math.round(keyH * 0.62));
  for (let i = wk0; i < wk0 + span; i++) {
    const midi = WHITE_MIDI[i];
    const black = midi + 1;
    if (black > 108 || ![1, 3, 6, 8, 10].includes(black % 12)) continue;
    const bx = (i - wk0 + 1) * g - bw / 2;
    if (bx + bw < 0 || bx > w) continue;
    const c = pressed.get(black);
    ctx.save();
    ctx.beginPath();
    rr(ctx, bx, hitY, bw, bh, Math.min(5, bw * 0.28));
    ctx.clip();
    if (c) {
      const hl = toHsl(c);
      const grd = ctx.createLinearGradient(0, hitY, 0, hitY + bh);
      grd.addColorStop(0, hslHex(hl.h, Math.min(100, hl.s + 4), Math.min(80, hl.l + 14)));
      grd.addColorStop(1, hslHex(hl.h, hl.s, Math.max(26, hl.l - 20)));
      ctx.fillStyle = grd;
    } else {
      const grd = ctx.createLinearGradient(0, hitY, 0, hitY + bh);
      grd.addColorStop(0, tk.bkTop || '#23262b');
      grd.addColorStop(1, tk.bkBot || '#14171b');
      ctx.fillStyle = grd;
    }
    ctx.fillRect(bx, hitY, bw, bh);
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fillRect(bx + 1.5, hitY + 1, bw - 3, 1);
    ctx.restore();
  }

  // —— 键名：开启「键名标注」时每个白键都标；否则只在 C 键上标八度（很淡）
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const fs = keyNames ? clamp(Math.round(Math.min(g * 0.34, keyH * 0.24)), 8, 12) : clamp(Math.round(Math.min(g * 0.3, keyH * 0.2)), 8, 10);
  ctx.font = fs + 'px "Segoe UI", "Microsoft YaHei", sans-serif';
  for (let i = wk0; i < wk0 + span; i++) {
    const midi = WHITE_MIDI[i];
    const pc = midi % 12;
    if (!keyNames && pc !== 0) continue;
    const name = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][pc] + (Math.floor(midi / 12) - 1);
    const x = (i - wk0) * g + g / 2;
    ctx.fillStyle = pressed.has(midi) ? 'rgba(10,14,22,0.62)' : (keyNames ? 'rgba(20,26,36,0.55)' : 'rgba(20,26,36,0.40)');
    ctx.fillText(name, x, h - Math.max(9, keyH * 0.13));
  }
  ctx.restore();
}

/* ---------------------------------------------------------------
 * 主入口
 * ------------------------------------------------------------- */
export function drawWaterfall2(ctx, w, h, song, tick, opts = {}) {
  if (!ctx || !(w > 0) || !(h > 0)) return;
  const fx = opts.fx || {};
  const theme = resolveTheme(opts.theme || 'studio');
  const c = cacheOf(opts);
  const pedal = opts.layout && opts.layout.pedal === true;
  if (!c.blocks || c.song !== song || c.pedal !== pedal) {
    const built = song ? buildVizBlocks(song, pedal) : { byPitch: new Map(), centerPitch: 60, total: 0 };
    c.song = song; c.pedal = pedal; c.blocks = built.byPitch; c.range = rangeOf(built.byPitch);
  }

  /* ---------- 时间：秒 + 速度 ---------- */
  let d = 0, tempo = 120, sig = { num: 4, den: 4 };
  if (song) {
    d = typeof song.baseSec === 'function' ? song.baseSec(tick) : 0;
    const tm = song.tempoMap || [], sm = song.sigMap || [];
    let ti = tm.length - 1; while (ti > 0 && tm[ti].sec > d) ti--;
    if (tm.length) tempo = 60e6 / tm[ti].us;
    let si = sm.length - 1; while (si > 0 && sm[si].tick > tick) si--;
    if (sm.length) sig = sm[si];
  }
  d += clamp(num(Number(fx.latencyMs), 0) / 1000, -0.2, 0.2);

  const scrollSpeed = clamp(num(Number(fx.scrollSpeed), 1) || 1, 0.25, 4);
  const ppb = 30 * scrollSpeed;                      // px / 四分音符
  const barBeats = Math.max(0.25, (sig.num * 4) / (sig.beatType || 4));
  const barPx = ppb * barBeats;
  const v = ppb * tempo / 60;                        // px / 秒
  const j = d * v;

  /* ---------- 版面：键盘高度 / 击键线 ---------- */
  const ratio = opts.layout && opts.layout.keyboard;
  const keyH = Number.isInteger(ratio) && ratio >= 10 && ratio <= 25
    ? Math.round(ratio * h / 100)
    : clamp(Math.round(h * 0.16), 40, 110);
  const hitY = h - keyH;

  /* ---------- 音域：默认自适应（100% = 装下这首歌的全部音高） ---------- */
  const zoom = clamp(num(Number(opts.zoom), 1) || 1, 0.35, 3);
  let span, wk0;
  const range = c.range;
  if (range) {
    const loWk = whiteIndexOf(range.lo), hiWk = whiteIndexOf(range.hi);
    const fit = Math.max(6, Math.min(WHITE_TOTAL, hiWk - loWk + 1 + 6));
    span = Math.max(6, Math.min(WHITE_TOTAL, Math.round(fit / zoom)));
    let centerWk = (loWk + hiWk) / 2;
    const lock = opts.layout && opts.layout.lock && Number.isInteger(opts.layout.center);
    if (lock) centerWk = whiteIndexOf(opts.layout.center);
    wk0 = Math.round(centerWk - span / 2);
  } else {
    span = Math.max(8, Math.min(WHITE_TOTAL, Math.round(WHITE_TOTAL / zoom)));
    wk0 = Math.round((WHITE_TOTAL - span) / 2);
  }
  wk0 = Math.max(0, Math.min(WHITE_TOTAL - span, wk0));
  const g = w / span;
  const pm = ensurePm();

  ctx.save();
  ctx.lineJoin = 'round';

  /* ---------- 背景 ---------- */
  paintBackground(ctx, w, h, opts.bg, theme, hitY);

  /* ---------- 小节线 / 拍线（低对比度，只做参考） ---------- */
  const showGrid = fx.grid !== false;
  if (showGrid && hitY > 24) {
    ctx.save();
    ctx.lineWidth = 1;
    // 八度参考线（每个 C 键的左缘）—— 极淡，但能帮眼睛把音符和琴键对上
    for (let i = wk0; i < wk0 + span; i++) {
      if (WHITE_MIDI[i] % 12 !== 0) continue;
      const x = (i - wk0) * g;
      ctx.strokeStyle = 'rgba(255,255,255,0.05)';
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, hitY); ctx.stroke();
    }
    ctx.font = '10px "Consolas", "Microsoft YaHei", monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    const e0 = Math.floor(j / barPx);
    const e1 = Math.floor((j + hitY) / barPx) + 1;
    for (let e = e0; e <= e1; e++) {
      const ty = hitY - (e * barPx - j);
      if (ty < -16 || ty > hitY + 16) continue;
      // 小节线
      ctx.strokeStyle = 'rgba(255,255,255,0.11)';
      ctx.beginPath(); ctx.moveTo(26, ty); ctx.lineTo(w, ty); ctx.stroke();
      // 小节号（贴左侧）
      if (e > 0) { ctx.fillStyle = 'rgba(255,255,255,0.34)'; ctx.fillText(String(e), 20, ty); }
      // 拍线（很淡，短一点，从左侧开始到右端渐隐）
      if (barBeats >= 2) {
        for (let b = 1; b < barBeats; b++) {
          const by = ty - b * ppb;
          if (by < 0 || by > hitY) continue;
          ctx.strokeStyle = 'rgba(255,255,255,0.05)';
          ctx.beginPath(); ctx.moveTo(26, by); ctx.lineTo(w, by); ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  /* ---------- 音符 ---------- */
  const noteAlpha = clamp(num(Number(fx.noteAlpha), 1), 0.05, 1);
  const gloss = fx.gloss !== false;
  const glowK = clamp(num(Number(fx.glow), 1) || 1, 0.3, 2);
  const pressed = new Map();
  let hitGlow = 0;
  const visSec = v > 0 ? (hitY / v) : 0;
  const loMidi = WHITE_MIDI[wk0], hiMidi = WHITE_MIDI[Math.min(WHITE_TOTAL - 1, wk0 + span - 1)];

  if (song) {
    for (const [pitch, arr] of c.blocks) {
      if (pitch < loMidi - 1 || pitch > hiMidi + 1) continue;       // 视野外的音高直接跳过
      const rng = visibleRange(arr, d, visSec);
      if (rng.from >= rng.to) continue;
      const geo = pitchGeom(pitch, pm, g, wk0);
      const x = geo.sx + Math.max(1, geo.cw * 0.03);
      const nw = Math.max(3, geo.cw - Math.max(2, geo.cw * 0.06));
      for (let k = rng.from; k < rng.to; k++) {
        const b = arr[k];
        const yBottom = hitY - (b.start - d) * v;
        if (yBottom < -2) continue;
        const yTopRaw = hitY - (b.end - d) * v;
        const yTop = Math.max(-h, yTopRaw);
        const yBot = Math.min(hitY, yBottom);
        const nh = yBot - yTop;
        if (nh <= 0.4) continue;

        const color = noteColorOf(fx, b);
        const hl = toHsl(color);
        const velN = clamp(num(b.vel, 90) / 127, 0, 1);
        const sounding = b.start <= d && d < b.end;
        const age = d - b.start;
        const justHit = age >= 0 && age < 0.18 ? 1 - age / 0.18 : 0;
        if (justHit > hitGlow) hitGlow = justHit;
        if (sounding) {
          if (!pressed.has(pitch)) pressed.set(pitch, color);
        }

        // 纵深淡出：越靠屏顶越淡（与顶部压暗配合，不会有硬边）
        const dist = clamp((hitY - yBot) / Math.max(1, hitY), 0, 1);
        const alpha = noteAlpha * (0.62 + 0.38 * (1 - dist));
        const rad = clamp(theme.note && theme.note.radius ? theme.note.radius : 6, 2, Math.min(nw / 2, 10));

        ctx.save();
        ctx.globalAlpha = alpha;

        // 正在发声 + 贴近击键线的音符：柔光（发光用 shadowBlur，数量少）
        if (sounding && gloss) {
          ctx.save();
          ctx.shadowColor = withAlpha(color, 0.85);
          ctx.shadowBlur = Math.round((12 + 16 * velN) * glowK * (1 - dist * 0.6));
          ctx.fillStyle = withAlpha(color, 0.9);
          ctx.beginPath();
          rr(ctx, x, yTop + Math.max(0, 1 - nh), nw, Math.max(1, nh - 1), rad);
          ctx.fill();
          ctx.restore();
        }

        // 本体：竖向渐变（上亮下深）+ 顶部高光 + 底部落点白边
        const grd = ctx.createLinearGradient(0, yTop, 0, yBot);
        grd.addColorStop(0, hslHex(hl.h, hl.s, Math.min(88, hl.l + 12)));
        grd.addColorStop(0.55, hslHex(hl.h, hl.s, hl.l));
        grd.addColorStop(1, hslHex(hl.h, hl.s, Math.max(24, hl.l - 10)));
        ctx.fillStyle = grd;
        ctx.beginPath();
        rr(ctx, x, yTop, nw, nh, rad);
        ctx.fill();

        // 内高光：顶部一条亮带 + 左缘高光（玻璃感）
        if (gloss && nh > 6) {
          const hg = ctx.createLinearGradient(0, yTop, 0, yTop + Math.min(nh, 18));
          hg.addColorStop(0, 'rgba(255,255,255,0.36)');
          hg.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = hg;
          ctx.beginPath();
          rr(ctx, x, yTop, nw, Math.min(nh, 18), rad);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.16)';
          ctx.fillRect(x + 1.5, yTop + rad * 0.6, Math.max(1, nw * 0.12), Math.max(0, nh - rad * 1.2));
        }

        // 描边：细亮边（让相邻同色音符分得开）
        ctx.strokeStyle = withAlpha('#ffffff', 0.20 + 0.25 * velN * (0.4 + 0.6 * (1 - dist)));
        ctx.lineWidth = 1;
        ctx.beginPath();
        rr(ctx, x + 0.5, yTop + 0.5, nw - 1, Math.max(0.5, nh - 1), Math.max(1, rad - 0.5));
        ctx.stroke();

        // 落点白边：音符即将/刚刚抵达击键线时最亮
        const near = clamp(1 - (hitY - yBot) / Math.max(24, hitY * 0.14), 0, 1);
        if (gloss && near > 0.01 && yBottom > hitY - 1) {
          ctx.fillStyle = 'rgba(255,255,255,' + (0.30 + 0.55 * near * (0.5 + 0.5 * velN)).toFixed(3) + ')';
          ctx.fillRect(x + 1, yBot - 2.2, nw - 2, 2.2);
        }
        ctx.restore();
      }
    }
  }

  /* ---------- 击键光带 + 击键线 ---------- */
  // 最近的击键（0~0.18s）→ 击键线上方一段柔光；正在响的键越多，底光越亮
  const pressN = pressed.size;
  const bandH = Math.max(18, Math.min(64, hitY * 0.12));
  const bandA = (fx.hitLine !== false ? 1 : 0) * Math.min(1, 0.16 + hitGlow * 0.5 + pressN * 0.08);
  if (bandA > 0.01 && hitY > 12) {
    ctx.save();
    const bg = ctx.createLinearGradient(0, hitY - bandH, 0, hitY);
    bg.addColorStop(0, 'rgba(160,200,255,0)');
    bg.addColorStop(0.7, 'rgba(170,210,255,' + (0.10 * bandA).toFixed(3) + ')');
    bg.addColorStop(1, 'rgba(210,232,255,' + (0.30 * bandA).toFixed(3) + ')');
    ctx.fillStyle = bg;
    ctx.fillRect(0, hitY - bandH, w, bandH);
    ctx.restore();
  }
  // 击键线本体：一条细亮线（无键盘时也画出这条线，作为"现在"的参照）
  ctx.save();
  ctx.fillStyle = 'rgba(255,255,255,' + (0.28 + 0.42 * Math.min(1, hitGlow + pressN * 0.1)).toFixed(3) + ')';
  ctx.fillRect(0, hitY - 1, w, 2);
  ctx.restore();

  /* ---------- 键盘 ---------- */
  const keysOn = fx.keysOn !== false;
  if (keysOn) drawKeyboard(ctx, w, h, hitY, wk0, span, g, { pressed }, theme, fx);

  /* ---------- 歌词字幕（导出用；实时传空串） ---------- */
  if (opts.showLyrics && opts.lyricAt) {
    ctx.save();
    ctx.font = '600 14px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(255,255,255,0.94)';
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 6;
    ctx.fillText(String(opts.lyricAt), w / 2, 14, Math.max(1, w - 40));
    ctx.restore();
  }

  ctx.restore();
}

export default drawWaterfall2;
