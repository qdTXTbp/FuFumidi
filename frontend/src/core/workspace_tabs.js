// The tabs, shortcut menu and history must share labels, icons and ordering.
// Translate labels when rendering so switching languages also updates cached views.
export const VOCAL_TABS = [
  { id: 'singer', label: '调教', ic: 'utau',
    hint: 'DiffSinger 歌声合成与音高编辑' },
  // 翻唱：把「分离 → 变声 → 混音」串成一条工作流。音色 = 导入的 RVC 模型。
  { id: 'cover', label: '翻唱', ic: 'mic',
    hint: '一首歌 → 分离人声 → 用导入的模型换音色 → 混音成成品' },
  { id: 'dialogue', label: '台词合成', ic: 'dialogue',
    hint: 'GPT-SoVITS 分句配音与音频导出' },
];

export const WORKSPACE_TABS = [
  { id: 'edit', label: '编辑', ic: 'edit' },
  { id: 'analyze', label: '分析', ic: 'chart' },
  ...VOCAL_TABS,
];

export const CREATE_TABS = [
  { id: 'transcribe', label: '转录', ic: 'transcribe' },
  { id: 'convert', label: '渲染', ic: 'render' },
  { id: 'score', label: '识谱', ic: 'scan' },
  { id: 'format', label: '格式转换', ic: 'convert' },
  { id: 'compose', label: '作曲', ic: 'spark' },
];

// Apply this before filtering tabs. A saved link from an earlier layout must
// open the same feature both in the router and when copied from history.
export function opensLyrics(view, tab) {
  return view === 'lyrics' || (tab === 'lyrics' && ['views','music','transcode','edit'].includes(view));
}
export function opensArrangement(view, tab) {
  return view === 'arrange' || (tab === 'arrange' && ['views', 'edit'].includes(view));
}
export function tabParent(view, tab) {
  if (view === 'edit' || opensArrangement(view, tab) || opensLyrics(view, tab)) return 'views';
  if (view === 'transcode' && VOCAL_TABS.some(v => v.id === tab)) return 'views';
  if (view === 'music' && tab === 'edit') return 'views';
  if (view === 'views' && ['viz', 'score'].includes(tab)) return 'music';
  return view;
}

// Only the view buttons take part. The project and file actions stay in normal Tab order.
export function navigateWorkspace(event, select) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return;
  const items = Array.from(event.currentTarget.querySelectorAll(':scope > button[data-view]:enabled'));
  const here = items.indexOf(event.target);
  if (here < 0) return;
  const next = { ArrowLeft:here-1, ArrowRight:here+1, Home:0, End:items.length-1 }[event.key];
  if (!Number.isInteger(next)) return;
  event.preventDefault();
  event.stopPropagation();
  const item = items[(next+items.length)%items.length];
  item.focus({preventScroll:true});
  item.scrollIntoView({block:'nearest',inline:'nearest'});
  if (item !== event.target) select(item.dataset.view);
}
