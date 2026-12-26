// ============================================================
// 全局动效：阻尼弹簧参数（stiffness / damping / mass）
// ============================================================
// 设计目标：所有 CSS 过渡与关键帧不再手写 duration + cubic-bezier，
// 而是由**一套阻尼谐振子参数**推导出时长与缓动曲线：
//
//     ω0 = sqrt(k / m)             自然角频率
//     ζ  = c / (2 * sqrt(k * m))   阻尼比（<1 有回弹，=1 临界阻尼，>1 过阻尼）
//
// 再对阶跃响应采样，写成 CSS `linear()` 缓动（Chromium 113+ 支持，
// 允许输出 >1 的过冲值），这样浏览器端一次过渡就是一条真实的阻尼曲线，
// 而不是靠贝塞尔近似"假装回弹"。
//
// 只调这里（或 localStorage 的 fufumidi_motion），全站动效一起变；
// 组件样式一律引用 --spring-ease-* / --spring-dur-*，不要再写死时长。
//
// 2026-12-26 重做：对齐参考站 smart-classroom-next 的动效语言（src/lib/motion.js），
// 在原有三档（fast/base/slow）之外补齐四档语义预设（standard/snappy/soft/bouncy）
// 与页面进出场曲线（page-in/page-out），供 motion.css 的页面过渡、弹层、滑动胶囊调用。
// 三档的刚度缩放同步校准到与参考站同一收敛时间（≈406 / 461 / 531ms）。

/** 默认参数：ζ≈0.72，轻微回弹但不晃。 */
export const DEFAULT_SPRING = Object.freeze({
  stiffness: 210,   // 刚度 k（越大越快）
  damping: 21,      // 阻尼 c（越大约束回弹）
  mass: 1,          // 质量 m（越大越慢）
});

/* ---------- 参考站同款语义预设（stiffness / damping / mass） ---------- */
/** 标准弹簧：页面入场、卡片出现等大部分过渡（ζ≈0.93，几乎不回弹） */
export const SPRING_STANDARD = Object.freeze({ stiffness: 260, damping: 30, mass: 1 });
/** 柔和弹簧：大幅位移、整页揭示等需要稳重感的场景（ζ≈1.0 临界阻尼） */
export const SPRING_SOFT = Object.freeze({ stiffness: 170, damping: 26, mass: 1 });
/** 迅捷弹簧：悬停、按压、小范围微交互（ζ≈0.83） */
export const SPRING_SNAPPY = Object.freeze({ stiffness: 420, damping: 34, mass: 1 });
/** 回弹弹簧：强调式入场（图标、徽标、弹窗），保留明显过冲（ζ≈0.46） */
export const SPRING_BOUNCY = Object.freeze({ stiffness: 380, damping: 18, mass: 1 });
/** 页面入场：比 standard 更有「被接住」的柔和感 */
export const PAGE_ENTER_SPRING = Object.freeze({ stiffness: 460, damping: 40, mass: 0.9 });
/** 页面退场：刚度/阻尼都高，快速离场且没有回弹拖尾 */
export const PAGE_EXIT_SPRING = Object.freeze({ stiffness: 780, damping: 52, mass: 0.8 });

export const MOTION_PRESETS = Object.freeze({
  standard: SPRING_STANDARD,
  soft: SPRING_SOFT,
  snappy: SPRING_SNAPPY,
  bouncy: SPRING_BOUNCY,
  'page-in': PAGE_ENTER_SPRING,
  'page-out': PAGE_EXIT_SPRING,
});

/** 三档速度：同一套参数，按刚度缩放（快 2.05× / 标准 1.6× / 慢 1.2×）。
 *  校准到与参考站一致的收敛时间：fast≈406ms / base≈461ms / slow≈531ms。 */
const TIER_SCALE = { fast: 2.05, base: 1.6, slow: 1.2 };

const SAMPLE_STEPS = 40;
const LS_KEY = 'fufumidi_motion';

function num(v, d) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : d;
}

function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

/** 归一化参数：防止 0 / 负数 / 离谱值把时长推到不可用区间。 */
export function normalizeSpring(raw) {
  const src = raw || {};
  return {
    stiffness: clamp(num(src.stiffness, DEFAULT_SPRING.stiffness), 20, 2000),
    damping: clamp(num(src.damping, DEFAULT_SPRING.damping), 1, 200),
    mass: clamp(num(src.mass, DEFAULT_SPRING.mass), 0.2, 10),
  };
}

/** 阻尼比（ζ<1 欠阻尼有回弹；=1 临界；>1 过阻尼）。 */
export function dampingRatio(params) {
  const p = normalizeSpring(params);
  return p.damping / (2 * Math.sqrt(p.stiffness * p.mass));
}

/**
 * 阶跃响应 x(t)：从 0 到 1 的位移，t 单位为秒。
 * 欠阻尼用解析解；临界/过阻尼用解析解或数值积分，保证 x(∞)=1。
 */
export function springStep(params, t) {
  const p = normalizeSpring(params);
  const w0 = Math.sqrt(p.stiffness / p.mass);
  const zeta = dampingRatio(p);
  const time = Math.max(0, num(t, 0));
  if (zeta < 1 - 1e-6) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const e = Math.exp(-zeta * w0 * time);
    return 1 - e * (Math.cos(wd * time) + (zeta * w0 / wd) * Math.sin(wd * time));
  }
  if (Math.abs(zeta - 1) <= 1e-6) {
    return 1 - Math.exp(-w0 * time) * (1 + w0 * time);
  }
  const s = Math.sqrt(zeta * zeta - 1);
  const r1 = -w0 * (zeta - s);
  const r2 = -w0 * (zeta + s);
  return 1 - (r2 * Math.exp(r1 * time) - r1 * Math.exp(r2 * time)) / (r2 - r1);
}

/**
 * 稳定时间：|x-1| 与速度都足够小所需的时间（秒）。
 * 上限 0.9s、下限 0.08s，避免过阻尼参数产生"动画消失"或"卡半秒"。
 */
export function springSettle(params) {
  const p = normalizeSpring(params);
  const w0 = Math.sqrt(p.stiffness / p.mass);
  let t = 0;
  const dt = 1 / 240;
  while (t < 0.9) {
    const x = springStep(p, t);
    const v = (springStep(p, t + dt) - x) / dt;
    if (t > 0.05 && Math.abs(1 - x) < 0.0015 && Math.abs(v) < 0.02) return t;
    t += dt;
  }
  return clamp(0.9, 0.08, Math.max(0.08, 4 / (w0 || 1)));
}

/**
 * 生成 CSS `linear()` 缓动字符串；采样点包含过冲（>1），
 * 浏览器会按真实阻尼曲线插值。
 */
export function springEasing(params, steps = SAMPLE_STEPS) {
  const p = normalizeSpring(params);
  const dur = springSettle(p);
  const n = Math.max(8, Math.round(steps));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = (dur * i) / n;
    const x = springStep(p, t);
    out.push(i === 0 ? 0 : (i === n ? 1 : Math.round(x * 10000) / 10000));
  }
  return 'linear(' + out.join(', ') + ')';
}

/** 某一档的完整派生值：缓动 + 时长（毫秒）。 */
export function tierMotion(params, tier = 'base') {
  const p = normalizeSpring(params);
  const scale = TIER_SCALE[tier] || 1;
  const scaled = { stiffness: p.stiffness * scale, damping: p.damping * Math.sqrt(scale), mass: p.mass };
  return {
    easing: springEasing(scaled),
    durationMs: Math.max(80, Math.round(springSettle(scaled) * 1000)),
    zeta: dampingRatio(scaled),
  };
}

/** 单个语义预设 → CSS 变量三元组（缓动 / 时长 / 阻尼比）。 */
function presetMotionVars(name, params) {
  const p = normalizeSpring(params);
  return {
    ['--spring-ease-' + name]: springEasing(p),
    ['--spring-dur-' + name]: Math.max(80, Math.round(springSettle(p) * 1000)) + 'ms',
    ['--spring-zeta-' + name]: String(Math.round(dampingRatio(p) * 1000) / 1000),
  };
}

/** 全局速度倍率（外观 → 动效速度 0.6× / 1× / 1.4×，只缩时长不改曲线）。 */
let _motionSpeed = 1;
const DUR_KEY = /^--(?:spring-dur-|motion-|dur-)/;

function scaleDuration(value, speed) {
  if (speed === 1) return value;
  const ms = parseFloat(value);
  if (!Number.isFinite(ms)) return value;
  return Math.max(60, Math.round(ms * speed)) + 'ms';
}

/** 计算全站 CSS 变量（不写 DOM，便于单测）。speed 默认 1，仅缩放所有时长。 */
export function motionCssVars(params, speed = 1) {
  const p = normalizeSpring(params);
  const vars = {
    '--spring-stiffness': String(p.stiffness),
    '--spring-damping': String(p.damping),
    '--spring-mass': String(p.mass),
    '--spring-zeta': String(Math.round(dampingRatio(p) * 1000) / 1000),
  };
  for (const tier of ['fast', 'base', 'slow']) {
    const m = tierMotion(p, tier);
    vars['--spring-ease-' + tier] = m.easing;
    vars['--spring-dur-' + tier] = m.durationMs + 'ms';
    vars['--spring-zeta-' + tier] = String(Math.round(m.zeta * 1000) / 1000);
  }
  // 参考站四档语义预设 + 页面进出场曲线（与用户自定义的 k/c/m 无关，保证关键场景手感稳定）
  for (const name of Object.keys(MOTION_PRESETS)) {
    Object.assign(vars, presetMotionVars(name, MOTION_PRESETS[name]));
  }
  // 旧 token 全部指向弹簧派生值：现有 200+ 处 var(--ease-*) 无需改写即生效。
  vars['--ease-out'] = vars['--spring-ease-base'];
  vars['--ease-in-out'] = vars['--spring-ease-base'];
  vars['--ease-spring'] = vars['--spring-ease-fast'];
  vars['--ease'] = vars['--spring-ease-base'];
  vars['--motion-fast'] = vars['--spring-dur-fast'];
  vars['--motion-base'] = vars['--spring-dur-base'];
  vars['--motion-slow'] = vars['--spring-dur-slow'];
  // 参考站命名的别名（motion.css 与后续样式统一引用这些名字）
  vars['--dur-fast'] = vars['--spring-dur-fast'];
  vars['--dur-base'] = vars['--spring-dur-base'];
  vars['--dur-slow'] = vars['--spring-dur-slow'];
  vars['--dur-page'] = vars['--spring-dur-page-in'];
  vars['--ease-standard'] = vars['--spring-ease-base'];
  vars['--ease-emphasized'] = vars['--spring-ease-bouncy'];
  vars['--ease-decelerate'] = vars['--spring-ease-soft'];
  const sp = clamp(num(speed, 1), 0.1, 5);
  if (sp !== 1) {
    for (const k of Object.keys(vars)) {
      if (DUR_KEY.test(k)) vars[k] = scaleDuration(vars[k], sp);
    }
  }
  return vars;
}

/** 读取持久化参数（损坏时回退默认）。 */
export function getMotionParams() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return normalizeSpring(JSON.parse(raw));
  } catch (e) { /* 隐私模式/损坏 JSON：用默认 */ }
  return Object.assign({}, DEFAULT_SPRING);
}

/** 写入持久化参数并返回生效值（给以后接设置面板/调试用）。 */
export function setMotionParams(patch) {
  const next = normalizeSpring(Object.assign({}, getMotionParams(), patch || {}));
  try { localStorage.setItem(LS_KEY, JSON.stringify(next)); } catch (e) { /* 存不了就只在本进程生效 */ }
  applyMotionVars(document.documentElement, next);
  return next;
}

/** 把参数写成 documentElement 的内联变量；theme.js 的调色板不会覆盖这些键。
 *  speed 省略时沿用最近一次 applyMotionSpeedVars 设置的速度倍率（启动顺序：先 applyMotionVars，再 applyMotionSpeed）。 */
export function applyMotionVars(root, params, speed) {
  const el = root || (typeof document !== 'undefined' ? document.documentElement : null);
  if (!el || !el.style) return null;
  if (speed !== undefined) _motionSpeed = clamp(num(speed, 1), 0.1, 5);
  const vars = motionCssVars(params || getMotionParams(), _motionSpeed);
  for (const k of Object.keys(vars)) el.style.setProperty(k, vars[k]);
  return vars;
}

/** 应用「外观 → 动效速度」（0.6× / 1× / 1.4×）：按当前弹簧参数重算全部时长并乘倍率。
 *  由 core/display.js 的 applyMotionSpeed 调用（旧的 0.14s/0.22s/0.32s 固定秒数会覆盖弹簧推导值）。 */
export function applyMotionSpeedVars(root, speed) {
  _motionSpeed = clamp(num(speed, 1), 0.1, 5);
  return applyMotionVars(root, getMotionParams(), _motionSpeed);
}

/** 当前生效的速度倍率（调试 / 测试可读）。 */
export function getMotionSpeed() { return _motionSpeed; }
