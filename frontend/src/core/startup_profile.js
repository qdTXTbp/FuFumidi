// 从旧版 settings 恢复缺失的浏览器偏好。当前配置文件里已有的选择始终优先。
import { THEMES } from './theme.js';
import { FONT_SIZES, DENSITIES, UI_SCALE_MIN, UI_SCALE_MAX, clampScale } from './display.js';

export const TOUR_PROGRESS = 'fufumidi_guide_v4_progress';
export const COURSE_PROGRESS = 'fufumidi_course_710';

function read(key) {
  try { return localStorage.getItem(key); }
  catch { return null; }
}
function fill(key, value) {
  if (read(key) != null) return;
  try { localStorage.setItem(key, String(value)); } catch { /* 只读环境仍使用当前会话的设置 */ }
}

export function restoreStartupProfile(settings, current) {
  const hasBackup = !!(settings.first_run_done || settings.guide_done || settings.lang ||
    settings.theme && settings.theme !== 'fufu' || settings.accent);
  if (!hasBackup) return current;

  const theme = { ...current };
  const validAccent = typeof settings.accent === 'string' && /^#[0-9a-f]{6}$/i.test(settings.accent);
  if (!read('fufumidi_theme') && (THEMES.some(t => t.id === settings.theme) ||
      (settings.theme === 'custom' && validAccent))) {
    theme.name = settings.theme;
    theme.accent = read('fufumidi_accent') ?? (validAccent ? settings.accent : '');
    fill('fufumidi_theme', theme.name);
    if (theme.accent) fill('fufumidi_accent', theme.accent);
  }
  if (!read('fufumidi_mode') && ['auto', 'dark', 'light'].includes(settings.ui_mode)) {
    theme.mode = settings.ui_mode;
    fill('fufumidi_mode', theme.mode);
  }
  if (typeof settings.font_size === 'string' && Object.hasOwn(FONT_SIZES, settings.font_size))
    fill('fufumidi_font', settings.font_size);
  if (DENSITIES.includes(settings.density)) fill('fufumidi_density', settings.density);
  if (Number.isFinite(settings.ui_scale) && settings.ui_scale >= UI_SCALE_MIN && settings.ui_scale <= UI_SCALE_MAX)
    fill('fufumidi_ui_scale', clampScale(settings.ui_scale));
  // App.vue 每次启动读取 settings.lang。不要把兜底值写成用户主动选择的本地语言，
  // 否则下次主进程更新设置后仍会沿用上一次恢复的语言。
  if (settings.first_run_done === true) fill('fufumidi_first_run_done', '1');
  if (settings.guide_done === true) fill('fufumidi_guide_done', '1');
  return theme;
}

function readJson(key) {
  try { return JSON.parse(read(key)); }
  catch { return null; }
}

// 旧版界面导览和新版练习进度独立。答题或练习已经开始时优先回到课程。
export function restoreGuideEntry(chapterIds, lang, practiceId) {
  const raw = readJson(TOUR_PROGRESS);
  const done = chapterIds.filter(id => Array.isArray(raw) && raw.includes(id));
  const course = readJson(COURSE_PROGRESS);
  const hasCourse = typeof course?.id === 'string' && course.id.length > 0;
  // Start with the localized action directory. A learner returning to an
  // exercise or to their existing Chinese course still resumes the workshop.
  const academy = practiceId || (lang.startsWith('zh') && hasCourse);
  return { done, mode: academy ? 'academy' : 'catalog' };
}
