// ACE Music V1 Flash 生成事件的纯函数归约（与视图解耦，便于单测）。
// 事件契约见 ACE docs/API.md：未知事件一律忽略，阶段文案由上层按 key 翻译。

/** 有可保留产物的状态（暂停表示有半成品，但生成还会继续）。 */
export const ACE_FINAL_STATUSES = ['complete', 'stopped', 'failed', 'paused'];
/** 真正终态：事件轮询可以停止的状态。paused 不算——恢复生成后事件还会继续来。 */
export const ACE_TERMINAL_STATUSES = ['complete', 'stopped', 'failed'];

export function createAceProgress() {
  return {
    seq: 0,
    status: '',
    stage: '',
    stageKey: '',
    tokens: 0,
    elapsed: 0,
    audioEnd: 0,
    sampleRate: 48000,
    metadata: null,
    abc: '',
    error: '',
    warning: '',
    windows: 0,
    seed: null,
    samples: 0,
    abcSource: '',
    firstPcm: false,
  };
}

/** 应用单个事件，返回同一对象（就地更新）。 */
export function applyAceEvent(p, ev) {
  if (!ev || typeof ev !== 'object') return p;
  const seq = Number(ev.seq);
  if (Number.isFinite(seq)) p.seq = Math.max(Number(p.seq) || 0, seq);
  const elapsed = Number(ev.elapsed);
  if (Number.isFinite(elapsed)) p.elapsed = elapsed;
  switch (ev.event) {
    case 'status':
      if (ev.status) p.status = String(ev.status);
      if (ev.seed != null) p.seed = Number(ev.seed);
      if (ev.samples != null) p.samples = Number(ev.samples);
      break;
    case 'metadata':
      if (ev.metadata && typeof ev.metadata === 'object') p.metadata = ev.metadata;
      break;
    case 'lm_progress':
      if (ev.stage) { p.stage = String(ev.stage); p.stageKey = stageKey(p.stage); }
      p.tokens = Number(ev.tokens) || 0;
      break;
    case 'stage_end':
      if (ev.stage && !p.stage) { p.stage = String(ev.stage); p.stageKey = stageKey(p.stage); }
      break;
    case 'dit':
    case 'decoder':
      p.stage = ev.event;
      p.stageKey = stageKey(ev.event);
      p.windows += 1;
      break;
    case 'audio': {
      const end = Number(ev.end);
      if (Number.isFinite(end) && end > p.audioEnd) p.audioEnd = end;
      const rate = Number(ev.sample_rate);
      if (Number.isFinite(rate) && rate > 0) p.sampleRate = rate;
      break;
    }
    case 'abc':
    case 'abc_final':
      if (typeof ev.text === 'string') p.abc = ev.text;
      break;
    case 'first_pcm':
      p.firstPcm = true;
      break;
    case 'error':
      p.error = String(ev.message || 'error');
      break;
    case 'warning':
      p.warning = String(ev.message || '');
      break;
    default:
      break;
  }
  return p;
}

/** 阶段 → 词典 key 后缀；视图用 t('ACE 阶段 · ' + suffix) 之类取文案。 */
export function stageKey(stage) {
  switch (stage) {
    case 'plan': return 'plan';
    case 'abc': return 'abc';
    case 'music': return 'music';
    case 'dit': return 'dit';
    case 'decoder': return 'decoder';
    default: return '';
  }
}

export function isAceFinalStatus(status) {
  return ACE_FINAL_STATUSES.includes(String(status || ''));
}

/** 进度百分比：有音频帧时按已生成秒数 / 目标时长；否则按阶段粗估。不用作精确值。 */
export function estimateAcePercent(p, targetSeconds) {
  const status = String(p.status || '');
  if (status === 'complete') return 100;
  if (p.audioEnd > 0 && targetSeconds > 0) {
    const seconds = p.audioEnd / (p.sampleRate || 48000);
    return Math.max(1, Math.min(96, Math.round((seconds / targetSeconds) * 100)));
  }
  switch (p.stageKey) {
    case 'plan': return 6;
    case 'abc': return 14;
    case 'music': return 28;
    case 'dit':
    case 'decoder': return 55;
    default: return 2;
  }
}

/** 把 LRC / 带时间戳的歌词文本折成 ACE 可用的纯歌词（保留 [Verse] 等段落标签）。 */
export function stripLyricTimestamps(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line
      .replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, '')
      .replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, '')
      .trim())
    .filter((line, i, arr) => line || (i > 0 && i < arr.length - 1 && arr[i - 1]))
    .join('\n')
    .trim();
}
