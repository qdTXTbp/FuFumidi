// ============================================================
// P1-14 B4 设置可搜索：设置项索引 + 模糊搜索（纯逻辑）
// ============================================================
// 为什么单独建索引而不是扫描 DOM 文本：
//   · 设置项分散在 7 个页签、部分文案是 i18n 键，DOM 文本随语言变化；
//   · 索引可以带"别名"（用户口头说法：字号/字大/缩放/显卡/更新慢…），搜索命中率更高；
//   · 纯函数便于测试，UI 只负责渲染结果并在点击后滚动到 data-setting 锚点。

/**
 * @typedef {{id:string, tab:string, label:string, hint?:string, aliases?:string[]}} SettingEntry
 */
export const SETTINGS_INDEX = [
  { id: 'sound', tab: 'sound', label: '音效', aliases: ['音量', '提示音', 'sound', 'volume', '音量調整'] },
  { id: 'engine_mode', tab: 'feature', label: '默认引擎模式', hint: '转录新音频时默认使用的识别引擎', aliases: ['识别引擎', 'basic_pitch', 'piano', 'demucs', '模型'] },
  { id: 'perf_mode', tab: 'feature', label: '默认性能模式', hint: '最高质量 / 均衡 / 低配省资源', aliases: ['性能', 'CPU', '省资源', 'perf'] },
  { id: 'output_dir', tab: 'feature', label: '默认输出目录', hint: '转录 / 分离结果的保存位置', aliases: ['保存目录', '转录目录', 'output', '路径'] },
  { id: 'export_dir', tab: 'feature', label: '导出默认目录', hint: 'MusicXML / MIDI / 图片 / 音频 / 视频保存框默认打开的文件夹', aliases: ['导出目录', 'XML', 'MusicXML', '批量导出', '下载文件夹', '保存目录', 'export'] },
  { id: 'expert_mode', tab: 'feature', label: '专家模式', hint: '显示高级入口', aliases: ['高级', 'advanced', 'OMR', '翻唱'] },
  { id: 'ai_mode', tab: 'ai', label: 'AI 接入', hint: '配置生成 MIDI 和音频转录服务', aliases: ['ai', '生成', '人工智能', '平台', '创作助手', 'provider', '助手', 'api key', 'model', 'endpoint', '模型', '密钥', '地址', '本地命令', 'API'] },
  { id: 'ai_guide', tab: 'ai', label: 'AI 接入指南', aliases: ['接口文档', '使用说明', '协议', '环境变量', '配置示例', '接入文档', 'setup', 'guide'] },
  { id: 'ai_mcp', tab: 'ai', label: 'MCP 客户端', hint: '外部 AI 访问权限', aliases: ['MCP', 'Model Context Protocol', 'mcpServers', 'stdio', 'Codex', 'VS Code', 'JSON', 'TOML', '客户端配置', '读取范围', '连接诊断', '只读', '完整控制'] },
  { id: 'batch_concurrency', tab: 'feature', label: '批量并发转录', aliases: ['批处理', 'batch'] },
  { id: 'name_rule', tab: 'feature', label: '导出命名规则', aliases: ['文件名', '命名', 'filename'] },
  { id: 'guide', tab: 'feature', label: '新手引导', aliases: ['帮助', '课程', '音乐工坊', 'help', 'tutorial'] },
  { id: 'file_assoc', tab: 'feature', label: '文件关联', hint: '双击 .mid 时用本应用打开', aliases: ['关联', '默认打开', 'midi'] },
  { id: 'watch_dir', tab: 'feature', label: '监视文件夹', hint: '新文件自动导入曲库', aliases: ['自动导入', '监视', 'watch'] },
  { id: 'hotkeys', tab: 'keys', label: '应用内快捷键', aliases: ['快捷键', '热键', 'shortcut', 'keybind', '按键', '录制'] },
  { id: 'global_hotkeys', tab: 'keys', label: '全局热键（系统级）', aliases: ['桌面', '后台', '热键', 'hotkey', 'global', '录制'] },
  { id: 'playback', tab: 'keys', label: '播放：跳空白与方向键', aliases: ['快进', '长按', '开头静音', '步长', '倍速', 'seek'] },
  { id: 'update_channel', tab: 'update', label: '更新通道', hint: '稳定版 / 内测版', aliases: ['更新', '内测', 'beta', 'channel'] },
  { id: 'update_check', tab: 'update', label: '检查更新', hint: '查看可用版本和更新说明', aliases: ['升级', '新版本', 'update'] },
  { id: 'download_source', tab: 'update', label: '下载源', hint: '自动 / 国内 / 全球', aliases: ['下载速度', '镜像', 'cnb', 'github'] },
  { id: 'speedtest', tab: 'update', label: '线路测速', aliases: ['下载速度', 'speedtest'] },
  { id: 'autostart', tab: 'update', label: '开机自启', aliases: ['启动', 'autostart'] },
  { id: 'tray', tab: 'feature', label: '关闭主窗口时', aliases: ['每次询问', '窗口关闭', '关闭窗口', '关闭行为', '最小化到托盘', '退出应用', '记住我的选择', '后台', 'tray', 'quit', 'exit', 'close', 'トレイ', '終了'] },
  { id: 'data_root', tab: 'update', label: '数据目录', aliases: ['存储', '清理', '缓存', 'cache'] },
  { id: 'gpu_install', tab: 'gpu', label: 'GPU 加速', aliases: ['显卡', 'cuda', '加速', 'gpu', 'amd', 'intel', 'xpu', 'rocm', 'directml', 'nvidia', '增强包'] },
  { id: 'cloud_account', tab: 'cloud', label: '云同步', hint: '账号登录 / 同步歌曲与设置', aliases: ['同步', '云', '账号', 'cloud'] },
  { id: 'feedback', tab: 'feedback', label: '反馈', hint: '报告问题 / 提出建议', aliases: ['问题', '建议', 'bug', 'feedback'] },
];

function norm(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * 搜索设置项。
 * 排序：精确 > 前缀 > 包含；别名精确匹配排在标题部分命中前；同分按索引顺序。
 * @param {string} query
 * @param {number} limit
 * @returns {SettingEntry[]}
 */
export function searchSettings(query, limit = 12, translate = s => s, extra = []) {
  const q = norm(query);
  if (!q) return [];
  const lim = Math.max(1, Math.min(50, Number(limit) || 12));
  const out = [];
  [...SETTINGS_INDEX, ...extra].forEach((e, i) => {
    const labels = [norm(e.label), norm(translate(e.label))];
    const hints = e.hint ? [norm(e.hint), norm(translate(e.hint))] : [];
    const aliases = (e.aliases || []).map(norm);
    let score = 0;
    if (labels.includes(q)) score = 100;
    else if (labels.some(a => a.startsWith(q))) score = 80;
    else if (aliases.some(a => a === q)) score = 65;
    else if (labels.some(a => a.includes(q))) score = 60;
    else if (aliases.some((a) => a.startsWith(q))) score = 40;
    else if (aliases.some((a) => a.includes(q))) score = 30;
    else if (hints.some(a => a.includes(q))) score = 20;
    if (score > 0) out.push({ entry: e, score, order: i });
  });
  out.sort((a, b) => b.score - a.score || a.order - b.order);
  return out.slice(0, lim).map((x) => x.entry);
}

/** 命中项所在页签（去重，供结果分组显示） */
export function tabsOfHits(hits) {
  const seen = new Set();
  const out = [];
  for (const h of hits || []) {
    if (seen.has(h.tab)) continue;
    seen.add(h.tab);
    out.push(h.tab);
  }
  return out;
}

/** 校验索引：id 唯一、tab 合法 */
export function validateSettingsIndex(tabs) {
  const problems = [];
  const ids = new Set();
  const allowed = new Set(Array.isArray(tabs) && tabs.length ? tabs : ['sound', 'gpu', 'feature', 'ai', 'keys', 'cloud', 'update', 'feedback']);
  for (const e of SETTINGS_INDEX) {
    if (!e || !e.id) problems.push({ kind: 'invalid', detail: '设置项缺 id' });
    else if (ids.has(e.id)) problems.push({ kind: 'duplicate', detail: '设置项 id 重复：' + e.id });
    else ids.add(e.id);
    if (!allowed.has(e.tab)) problems.push({ kind: 'tab', detail: e.id + ' 指向未知页签：' + e.tab });
    if (!e.label) problems.push({ kind: 'label', detail: e.id + ' 缺 label' });
  }
  return { ok: problems.length === 0, problems };
}
