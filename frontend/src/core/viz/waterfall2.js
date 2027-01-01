import { upperTime } from '../event-window.js';
import {sourceIndex} from '../midi-index.js';
// MIDI time drives both live and offline rendering. The optional hand state
// exists on the live canvas only. The fallback draws the same key layout in 2D.
import { WHITE_MIDI, whiteIndexOf, paintVizBgDirect } from '../viz.js';
import { keyCentre, pianoLayout } from './piano.js';
import { dimensions } from './piano-mesh.js';
import { renderInstrument, effectsLayer } from './piano-gl.js';
import { indexPerformance, performanceFrame } from './waterfall-fx.js';
import { resolveTheme } from './state/themes.js';
import { toHsl, hslHex } from './state/colors.js';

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
function drawKeyboard(ctx, layout, pressed, theme) {
  const { height:h, width:w, top:hitY, first:wk0, count:span, gap:g } = layout;
  const tk = theme.keys || {};
  const keyH = h - hitY;
  if (keyH <= 2) return;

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

  // The fallback uses the same projection as pointer picking and note impacts.
  const bw = g * 2 * dimensions.blackHalfWidth;
  const bh = layout.blackEnd - hitY;
  for (let i = wk0; i < wk0 + span - 1; i++) {
    const midi = WHITE_MIDI[i];
    const black = midi + 1;
    if (WHITE_MIDI[i+1] !== midi+2) continue;
    const bx = keyCentre(black,layout) - bw / 2;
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

}

function drawKeyLabels(ctx, h, keyH, wk0, span, g, pressed, keyNames) {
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
  if (!c.blocks || c.song !== song || c.pedal !== pedal || c.revision!==song?.studioRev) {
    c.song=song;c.pedal=pedal;c.revision=song?.studioRev;
    c.sliced=!!song?.secToTick && song.tracks.some(t=>sourceIndex(t.notes)) &&
      song.tracks.every(t=>!t.notes?.length || sourceIndex(t.notes));
    c.bounds=null;
    if(c.sliced) {
      // Keep the fitted keyboard fixed when the visible slice changes.
      const pitches=new Map();
      for(const tr of song.tracks)sourceIndex(tr.notes)?.pitches.forEach((has,m)=>{
        if(has && m>=21 && m<=108)pitches.set(m,[m]);
      });
      c.range=rangeOf(pitches);
    } else {
      c.blocks=indexPerformance(song,pedal);
      c.range=rangeOf(c.blocks);
    }
  }

  /* ---------- 时间：秒 + 速度 ---------- */
  let d = 0, tempo = 120, sig = { num: 4, den: 4 };
  if (song) {
    d = typeof song.baseSec === 'function' ? song.baseSec(tick) : 0;
    const tm = song.tempoMap || [], sm = song.sigMap || [];
    const ti=Math.max(0,upperTime(tm,d,'sec')-1);
    if (tm.length) tempo = 60e6 / tm[ti].us;
    const si=Math.max(0,upperTime(sm,tick)-1);
    if (sm.length) sig = sm[si];
  }
  d += clamp(num(Number(fx.latencyMs), 0) / 1000, -0.2, 0.2);

  const scrollSpeed = clamp(num(Number(fx.scrollSpeed), 1) || 1, 0.25, 4);
  /* ---------- 版面：键盘高度 / 击键线 ---------- */
  const ratio = opts.layout && opts.layout.keyboard;
  const keyH = fx.keysOn === false ? 0 : Number.isInteger(ratio) && ratio >= 10 && ratio <= 30
    ? Math.round(ratio * h / 100)
    : clamp(Math.round(h * 0.22), Math.min(40,h*.25), h*.25);
  const hitY = Math.max(1, h - keyH);
  const ppb = hitY / 10 * scrollSpeed;
  const barBeats = Math.max(0.25, sig.num * 4 / (sig.beatType || sig.den || 4));
  const barPx = ppb * barBeats;
  const v = ppb * tempo / 60;
  if(c.sliced) {
    const left=song.secToTick(d-1.1);
    const right=song.smpte ? song.secToTick(d+hitY/v) : song.secToTick(d)+song.tpb*10/scrollSpeed;
    if(!c.bounds||left<c.bounds.from||right>c.bounds.to) {
      c.bounds={from:Math.min(left,song.secToTick(d-3)),to:Math.max(right,song.secToTick(song.baseSec(right)+4))};
      c.blocks=indexPerformance(song,pedal,c.bounds);
    }
  }
  const j = song?.tpb && song.secToTick && !song.smpte ? song.secToTick(d) / song.tpb * ppb : d * v;

  /* ---------- 音域：默认自适应（100% = 装下这首歌的全部音高） ---------- */
  const zoom = clamp(num(Number(opts.zoom), 1) || 1, 0.35, 3);
  let span, wk0;
  const range = c.range;
  if (fx.fullRange && zoom === 1) {
    wk0 = 0; span = WHITE_TOTAL;
  } else if (range && !fx.fullRange) {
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
  const layout = pianoLayout(w, h, hitY, wk0, span, fx);
  if (opts.state) opts.state.pianoLayout = keyH ? layout : null;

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


  const layer = keyH && fx.keys3d ? effectsLayer(ctx,layout,opts.tier??2) : null;
  let use3D=false;
  const keys = performanceFrame(layer || ctx, layout, c.blocks, song, tick, d, v, fx, opts);
  if (keyH) {
    use3D = renderInstrument(ctx, layout, keys, fx, theme, opts.tier ?? 2, layer);
    if (layer && !use3D) {
      // Losing the scratch surface must not erase the notes on the fallback frame.
      if (layer.isContextLost?.()) performanceFrame(ctx, layout, c.blocks, song, tick, d, v, fx, opts);
      else ctx.drawImage(layer.canvas,0,0,w,h);
    }
    if (opts.state) opts.state.keyboardRenderer = use3D ? '3d' : '2d';
    const pressed = new Map();
    for (const [midi, k] of keys) if (k.light > .05) pressed.set(midi, k.color);
    if (!use3D) drawKeyboard(ctx, layout, pressed, theme);
    if (!use3D || fx.keyNames) drawKeyLabels(ctx, h, keyH, wk0, span, g, pressed, fx.keyNames);
  }
  if (!use3D && fx.hitLine !== false) {
    const r = Math.min(13, Math.max(3, hitY * .018)) * (.55 + .45 * (fx.glow ?? 1));
    const beam = ctx.createLinearGradient(0, hitY-r, 0, hitY+r);
    beam.addColorStop(0, 'rgba(33,64,232,0)');
    beam.addColorStop(.37, 'rgba(52,97,255,.64)');
    beam.addColorStop(.47, '#9ac9ff');
    beam.addColorStop(.5, '#fff');
    beam.addColorStop(.55, '#d0e2ff');
    beam.addColorStop(.67, 'rgba(61,91,255,.38)');
    beam.addColorStop(1, 'rgba(31,52,172,0)');
    ctx.fillStyle = beam;
    ctx.fillRect(0, hitY-r, w, 2*r);
    ctx.fillStyle = '#f7fcff';
    ctx.fillRect(0, hitY-.85, w, Math.max(1, r*.14));
  }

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
