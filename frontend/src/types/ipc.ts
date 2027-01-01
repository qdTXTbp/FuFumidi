// ============================================================
// FuFumidi 类型化 IPC 契约
// 前端 / preload / 主进程共享的请求响应类型
// ============================================================

export interface FormatFile { id:string; path:string; name:string; size:number; folder?:boolean; files?:number; sha256?:string }
export interface FormatInfo {
  kind: 'audio'|'video'|'archive'|'volume'|'image'|'pdf'|'office'|'subtitle'|'midi'
  formats:string[]; preview?:string; duration?:number; codec?:string; hardware?:string[]
  video?:Array<{width:number;height:number;fps:number;codec:string}>
  audio?:Array<{rate:number;channels:string;codec:string}>; subs?:Array<{codec:string}>
  width?:number; height?:number; page?:number; pages?:number; images?:number; sample?:string[]; warnings?:string[]
  cover?:boolean; alpha?:boolean; animated?:boolean; metadata?:boolean; items?:number; uncompressed?:number
}
export interface FormatResult {
  ok:boolean; canceled?:boolean; error?:string; detail?:string; files?:FormatFile[]; ignored?:{name:string;error:string}[]
  skipped?:boolean; info?:FormatInfo; folder?:FormatFile; warnings?:string[]; pages?:number
}
export interface FormatRequest {
  id:string; ids:string[]; format:string; folder:string; params?:Record<string,unknown>; policy?:'number'|'skip'
}
export interface FormatBridge {
  choose():Promise<FormatResult>
  library(audioId:string):Promise<FormatResult & {sourceVersion?:string}>
  drop(files: File[]):Promise<FormatResult>
  release(ids:string[]):Promise<FormatResult>
  inspect(id:string,page?:number):Promise<FormatResult>
  folder():Promise<FormatResult>
  run(request:FormatRequest):Promise<FormatResult>
  cancel(id:string):Promise<FormatResult>
  show(id:string):Promise<FormatResult>
  media(id:string,offset:number):Promise<FormatResult & {bytes?:Uint8Array;size?:number}>
  onProgress(cb:(data:{id:string;progress:number})=>void):()=>void
}

export type EngineMode = 'universal' | 'piano' | 'separate';
export type PerfMode = 'quality' | 'balanced' | 'fast';
export type GpuKind = 'cuda' | 'rocm' | 'xpu' | 'dml' | 'rvc';

export interface ConvertRequest {
  gpu_attempt?: 'first' | 'compact' | 'cpu';
  chord_analysis?: 'tsumugi';
  /** MuScriptor 乐器组约束：'auto' 或不约束为空；否则是组名列表（如 'voice,drums'，硬约束） */
  muscriptor_instruments?: string;
  audio: string;
  out?: string | null;
  id?: string | number;
  mode?: EngineMode;
  perf?: PerfMode;
  onset_threshold?: number;
  frame_threshold?: number;
  min_note_length?: number;
  min_note_ms?: number;
  merge_gap_ms?: number;
  no_pedal?: boolean;
  include_pedal?: boolean;
  with_drums?: boolean;
  export_stems?: boolean;
  stem_format?: 'wav' | 'flac' | 'm4a';
  denoise?: boolean;
  normalize?: boolean;
  auto_bpm?: boolean;
}

/** 体检里的一条结论（level 决定图标与配色） */
export interface DiagVerdict { level: 'ok' | 'warn' | 'error' | 'info'; group: string; msg: string }
/** 全局体检报告 */
export interface DiagHealthReport {
  time: string;
  app_version?: string;
  verdicts: DiagVerdict[];
  system: Record<string, unknown>;
  gpu: Record<string, unknown>;
  compute_check: Record<string, unknown>;
  runtime: Record<string, unknown>;
  models: Record<string, unknown>;
  recent_errors: { file: string; line: string }[];
  /** 已脱敏、可直接粘贴进 issue 的纯文本报告 */
  report_text: string;
}
export interface DiagHealthResult {
  ok: boolean;
  report?: DiagHealthReport | null;
  error?: string | null;
  raw?: string;
}

export type EngineIssue = 'GPU_RUNTIME' | 'GPU_MEMORY' | 'MODEL_MISSING' | 'INVALID_INPUT' | 'RUNTIME_MISSING' | 'NO_SPACE' | 'BUSY';
export interface EngineExecution {
  engine: string;
  device: string;
  cached?: boolean;
  /** 界面请求的设备；device 才是实际执行设备 */
  requested?: string;
  fallback?: 'UNSUPPORTED' | 'GPU_INIT' | 'GPU_MEMORY' | 'GPU_RUNTIME' | null;
}
export interface NoteEvidence {
  source: 'basic-frame-mean';
  values: [number, number, number][];
}

export interface ConvertResult {
  exportStem?:string;
  source_harmony?: {version:1;engine:string;source:'audio';beats:number[];downbeats:number[];
    keys:[number,number,string][];chords:[number,number,string][];truncated:boolean};
  harmony_error?: string;
  stage_times?: Array<{name:string;device?:string;ms:number;ok?:boolean}>;
  note_evidence?: NoteEvidence;
  execution?: EngineExecution;
  issue?: EngineIssue;
  ok: boolean;
  out?: string;
  note_count?: number;
  error?: string;
  code?: number | string;
  canceled?: boolean;
}

export interface RefineRequest {
  id?: string | number;
  audio: string;
  midi: string;
  mode?: 'auto' | 'piano' | 'vocal';
  stemBalance?: boolean;
}

export interface RefineStats {
  onset_moved?: number;
  offset_moved?: number;
  pitch_fixed?: number;
  micro_removed?: number;
  lead_track?: string;
  vel_balanced?: number;
  notes_out?: number;
  elapsed_s?: number;
}

export interface RefineResult {
  ok: boolean;
  out?: string;
  stats?: RefineStats;
  error?: string;
}

export interface GpuInfo {
  capability?: string;
  cuda_track?: 'cu126' | 'cu128' | 'cpu' | null;
  memory_borrow?: GpuInfo['memory_plans'];
  memory_plans?: Partial<Record<'fast' | 'balanced' | 'quality', { limit_mb: number; miros_batch: number }>>;
  available?: boolean;
  backend?: string;
  name?: string;
  vendor?: 'nvidia' | 'amd' | 'intel' | 'unknown';
  cuda?: boolean;
  mps?: boolean;
  directml?: boolean;
  torch_directml?: boolean;
  xpu?: boolean;
  device?: string;
  onnx_provider?: string;
  onnx_requested?: string;
  onnx_gpu?: boolean;
  onnx_note?: string;
  cuda_usable?: boolean;
  arch_supported?: boolean;
  /** AMD ROCm 加速已启用（torch.version.hip 非空） */
  rocm?: boolean;
  /** ROCm HIP 版本，如 '7.2.26024-f6f897bd3d' */
  hip_version?: string | null;
  note?: string;
  /** NVIDIA 驱动版本（nvidia-smi；GPU 增强包未装也可读） */
  driver_version?: string;
  /** 显存 MB（nvidia-smi / torch） */
  vram_total_mb?: number;
  vram_free_mb?: number;
  vram_used_mb?: number;
  /** 驱动是否支持共享显存回退（Windows + 驱动 ≥536.40） */
  sysmem_fallback_supported?: boolean;
  /** 是否可在控制面板按应用关闭（驱动 ≥546.01） */
  sysmem_fallback_controllable?: boolean;
  sysmem_fallback_note?: string;
}

export interface EngineProbeResult {
  ok?: boolean;
  version?: string;
  python?: string;
  python_path?: string;
  engines?: Record<string, boolean>;
  libs?: Record<string, boolean>;
  gpu?: GpuInfo;
  perf?: { recommended?: PerfMode };
  error?: string;
  raw?: string;
}

/** CUDA 统一内存实验（cudaMallocManaged）结果 */
export interface UnifiedMemoryResult {
  ok: boolean;
  code?: string;
  method?: string;
  cudart?: string;
  size_mb?: number;
  alloc_ms?: number;
  host_touch_ms?: number;
  sync_ms?: number;
  note?: string;
  error?: string;
  raw?: string;
}

export interface GpuPackageFile {
  digest?: string;
  name: string;
  url: string;
  size?: number;
}

export interface GpuPackage {
  build?: string;
  tag: string;
  name: string;
  url: string;
  size?: number;
  kind: GpuKind;
  split?: boolean;
  files?: GpuPackageFile[];
  /** 该包要求的 CPython 次版本（'3.11' / '3.12'），ROCm 为 '3.12' */
  requiresPython?: string | null;
}

export interface GpuStatusResult {
  ok: boolean;
  rvc?: boolean;
  rvcActive?: boolean;
  rvcSupported?: boolean;
  directml?: boolean;
  cuda?: boolean;
  rocm?: boolean;
  selected?: GpuKind | null;
  active?: GpuKind | null;
  packs?: { kind: GpuKind; track?: string; adapter?: number; adapters?: { id:number; name:string; memory:string }[]; fits: boolean; abi: string; checked: boolean; passed: boolean; error: string; name: string }[];
  xpuActive?: boolean;
  dmlActive?: boolean;
  /** 上次设备自检通过且已选中的后端 */
  cudaActive?: boolean;
  directmlActive?: boolean;
  rocmActive?: boolean;
  /** 装了 rocm 但当前不是 3.12（需切换到 3.12 运行时才生效） */
  needsPython312?: boolean;
  /** 是否存在就绪的 Python 3.12 引擎运行时 */
  canPython312?: boolean;
  currentPython?: string;
  kinds?: GpuKind[];
  isolated?: boolean;
  paths?: string[];
  error?: string;
}

export interface GpuDownloadOptions {
  url?: string;
  name?: string;
  kind?: GpuKind;
  size?: number;
  files?: GpuPackageFile[];
}

export interface GeneralResult {
  ok: boolean;
  error?: string;
  path?: string;
  canceled?: boolean;
  kind?: GpuKind;
  split?: boolean;
  removed?: boolean;
  restored?: boolean;
  /** 该增强包要求的 CPython 次版本 */
  requiresPython?: string | null;
  /** 安装后是否已生效（版本不匹配时为 false = 已安装未启用） */
  active?: boolean;
}

export interface PresetItem {
  name: string;
  mode?: EngineMode;
  params?: Record<string, any>;
}

export interface PresetListResult {
  ok: boolean;
  presets?: Record<string, PresetItem>;
  builtins?: string[];
  last_used?: string;
  /** 模型键 → 该模型的内置默认预设名（权威表在 engine/presets.py:MODEL_DEFAULT_PRESET）。 */
  model_defaults?: Record<string, string>;
  /** 模型键 → **用户指定**的预设名（空/缺 = 用内置默认）。这就是「记住用户的选择」。 */
  model_preset?: Record<string, string>;
  error?: string;
}

/** 用户元数据条目的 kind —— 必须与 main/usermeta.js 的 KINDS 白名单一致。 */
export type UserMetaKind = 'model' | 'utau' | 'ds' | 'sf' | 'voice' | 'song';

/** 用户改过的一个条目。**空字段不会出现**（空 = 用原始名/原始值）。 */
export interface UserMetaItem {
  name?: string;
  author?: string;
  source?: string;
  tags?: string[];
  category?: string;
  order?: number;
  pinned?: boolean;
  /** 歌曲轨道显示色，index -> #rrggbb（不写进 MIDI） */
  trackColors?: Record<string, string>;
}

export interface UserMetaListResult {
  ok: boolean;
  items?: Record<string, UserMetaItem>;
  path?: string;
  error?: string;
}

export interface PluginInfo {
  id: string;
  dir?: string;
  name: string;
  version?: string;
  description?: string;
  icon?: string;
  enabled: boolean;
  status?: 'disabled' | 'starting' | 'ready' | 'failed';
  error?: string;
  hasUi?: boolean;
  previousVersion?: string | null;
  author?: string;
  appVersionRange?: string;
  permissionsDeclared?: boolean;
  receipt?: { source: 'platform' | 'local'; sha256: string; signature: 'valid' | 'unsigned' | 'unknown' } | null;
  builtin?: boolean;
  permissions?: string[];
  commands?: string[];
}

export interface UpdateAsset {
  name: string;
  url: string;
  size: number;
}

export interface UpdateTransfer {
  phase: string;
  bytes?: number;
  total?: number;
  host?: string;
  /** Transferred bytes per second, excluding mirror probes. */
  speed?: number;
}
export interface PortableTransfer extends UpdateTransfer {
  file?: string;
  code?: string;
}
export interface UpdateRelease {
  tag: string;
  name?: string;
  assets: UpdateAsset[];
  body?: string;
}

export interface Settings {
  window_close_action?: 'ask' | 'tray' | 'quit';
  'ai.enabled'?: boolean;
  'ai.provider_cmd'?: string;
  'ai.source'?: 'manual'|'environment';
  'ai.endpoint'?: string;
  'ai.model'?: string;
  download_source?: 'auto' | 'cnb' | 'github';
  update_preferred_source?: string;
  theme?: string;
  accent?: string;
  ui_mode?: 'light' | 'dark';
  font_size?: string;
  density?: string;
  /** 全局 UI 缩放（M9）：0.9 ~ 1.3，缺省 1 */
  ui_scale?: number;
  /** 全局界面材质：default / glass / acrylic / mica / frosted / velvet */
  ui_material?: string;
  ui_material_blur?: number | null;
  ui_material_opacity?: number | null;
  wallpaper_blur?: number | null;
  wallpaper_dim?: number;
  perf_mode?: PerfMode;
  engine_path?: string;
  engine_mode?: EngineMode;
  output_dir?: string;
  /** 导出文件保存对话框的默认目录；空 = 系统下载目录（与 output_dir 的转录产物无关） */
  'export.default_dir'?: string;
  guide_done?: boolean;
  advanced_mode?: boolean;
  custom_wallpaper?: string;
  wallpaper_enabled?: boolean;
  watch_dir?: string;
  watch_enabled?: boolean;
  file_assoc?: boolean;
  lang?: 'zh' | 'zh-Hant' | 'en' | 'ja' | '';
  /** 当前设备上的键位。空字符串表示用户主动解绑。 */
  app_shortcuts_v1?: Record<string, string>;
  global_hotkeys?: Record<string, { accel: string; enabled: boolean }>;
  /** UTAU 引擎里的合成路线：'CLASSIC'（默认）| 'WORLDLINE-R' | 'WORLDLINE-R1.1' | 'WORLDLINE-R2' */
  utau_renderer?: string;
  utau_engine?: string;
  /** P0-5：首次播放时后台加载随包内置的 GeneralUser GS（默认 true；关掉则始终用内置合成器） */
  active_soundfont?: string;
  default_gm?: boolean;
  /** P0-3b：MIDI 键盘录音的输入延迟补偿（ms） */
  midiInputOffsetMs?: number;
  [key: string]: any;
}

export interface IntegrityResult {
  ok: boolean;
  issues?: any[];
  error?: string;
}

export interface SoundFontItem {
  name?: string;
  path?: string;
  size?: number;
}

export interface WallpaperItem {
  name: string;
  video: string;
  thumb?: string;
  local?: boolean;
}

export interface WallpaperListResult {
  ok: boolean;
  list?: WallpaperItem[];
  error?: string;
}

export interface WallpaperDownloadResult {
  ok: boolean;
  path?: string;
  name?: string;
  error?: string;
}

export interface RustStatusResult {
  ok?: boolean;
  available: boolean;
  binary?: string | null;
  version?: string;
}

/** 数据目录中的单个功能区（模型 / GPU 增强包 / 音色库 / 声库 / 曲库文件 / 缓存 / 中间产物） */
export interface DataRootEntry {
  key: string;
  label: string;
  dir: string;
  exists: boolean;
  /** 旧版落点（迁移尚未完成时非空） */
  legacyDir?: string | null;
  /** true = 旧位置仍有数据、尚未迁移到数据根目录 */
  pending?: boolean;
  /** true = 数据目录里已有同名内容，为避免覆盖已跳过迁移（当前沿用旧位置） */
  conflict?: boolean;
  retained?: boolean;
  /** true = 体积统计超出预算（只统计了一部分） */
  sizePartial?: boolean;
  size: number;
}

/** 声库资源中心条目（utau:voicebankRegistry） */
export interface VoicebankEntry {
  id: string;
  name: string;
  author: string;
  /** 语言与录音方式（単独音 / 擴張整音 等） */
  lang: string;
  desc: string;
  /** 使用条款摘要（原样展示，由使用者自行遵守） */
  license: string;
  /** 上游仓库 / 官方页 */
  repo: string;
  officialUrl: string;
  installed: boolean;
  /** 安装目标目录 */
  dir: string;
  /** 已安装时的实际占用字节数 */
  size: number;
}

/** 声库下载/解包进度（utau:voicebankProgress） */
export interface VoicebankProgress {
  id: string;
  phase?: 'download' | 'extract' | 'done' | 'error';
  received?: number;
  total?: number;
  percent: number;
  done: boolean;
  error?: string;
}

/* ---------------- DiffSinger 模块化集成 ---------------- */

/** DiffSinger 推理后端（GPU）信息（diffsinger:status.gpu） */
export interface DiffsingerGpuInfo {
  /** 请求的设备：auto / cpu / cuda / dml */
  device: string;
  /** onnxruntime 当前可用的全部 provider */
  providers: string[];
  /** 实际生效的 provider（如 CUDAExecutionProvider） */
  active: string;
  onnxruntime?: string;
  /** GPU 增强包被禁用（未安装或 FUFUMIDI_DISABLE_GPU=1） */
  disabled?: boolean;
  note?: string;
}

/** DiffSinger 组件安装状态（diffsinger:status） */
export interface DiffsingerStatus {
  ok: boolean;
  enabled: boolean;
  deps: {
    installed: string[];
    missing: string[];
    ok: boolean;
    error?: string;
    /** 模块未启用时的占位标记 */
    skipped?: boolean;
  };
  /** 推理后端信息（GPU 加速状态） */
  gpu?: DiffsingerGpuInfo | null;
  vocoder: {
    installed: boolean;
    dir: string;
    runtime?: Record<string, any>;
  };
  voicebankDir: string;
  voicebankCount: number;
  /** 启用 + 依赖 + 声码器 三者齐备，可渲染 */
  ready: boolean;
  error?: string;
}

/** A complete voice can require a separate vocoder before it is usable. */
interface DiffsingerReleaseState {
  installedVoice: boolean;
  installSource: 'download' | 'import' | 'legacy' | '';
  dependencyOnly: boolean;
  dependency: string;
  needsRepair: boolean;
  transferSize: number;
}

/** DiffSinger 公开声库条目（diffsinger:voicebankRegistry） */
export interface DiffsingerVoicebankEntry extends DiffsingerReleaseState {
  id: string;
  name: string;
  author: string;
  lang: string;
  desc: string;
  license: string;
  officialUrl: string;
  installed: boolean;
  dir: string;
  size: number;
}

/** 组件安装进度（diffsinger:runtimeProgress） */
export interface DiffsingerRuntimeProgress {
  phase?: 'deps' | 'vocoder' | 'error';
  percent: number;
  text?: string;
  received?: number;
  total?: number;
  done?: boolean;
}

/** 声库下载进度（diffsinger:voicebankProgress） */
export interface DiffsingerVoicebankProgress {
  id: string;
  phase?: 'download' | 'extract' | 'done' | 'error';
  received?: number;
  total?: number;
  percent: number;
  done: boolean;
  error?: string;
}

/** ModelScope 声库目录条目（diffsinger:msCatalog） */
export interface DiffsingerMsModel extends DiffsingerReleaseState {
  registryId: string;
  dir: string;
  name: string;
  work: string;
  workId: string;
  category: string;
  desc: string;
  /** 上游仓库内相对路径，同时作为唯一定位键 */
  path: string;
  size: number;
  /** true = 上游仅占位文件，尚无真实权重 */
  placeholder: boolean;
  /** 直连 ModelScope 官方地址（全球同源） */
  url: string;
  installed: boolean;
}

export interface DiffsingerMsCategory {
  source: string;
  label: string;
  desc: string;
  models: DiffsingerMsModel[];
}

export interface DiffsingerMsWork {
  id: string;
  label: string;
  source: string;
  categories: DiffsingerMsCategory[];
}

/** ModelScope 声库目录概览（diffsinger:msCatalog） */
export interface DiffsingerMsCatalog {
  ok: boolean;
  repo?: { owner: string; name: string; revision: string };
  repoUrl?: string;
  author?: string;
  license?: string;
  stats?: {
    total: number;
    available: number;
    placeholder: number;
    installed: number;
    works: { id: string; label: string; source: string; models: number; categories: number }[];
  };
  works?: DiffsingerMsWork[];
  dir?: string;
  error?: string;
}

/** ModelScope 声库下载进度（diffsinger:msProgress） */
export interface DiffsingerMsProgress {
  id: string;
  phase?: 'download' | 'extract' | 'done' | 'error';
  received?: number;
  total?: number;
  percent: number;
  done: boolean;
  error?: string;
  host?: string;
}

/** 歌词输入建议的一条候选（diffsinger:suggestLyric） */
export interface DiffsingerLyricSuggestion {
  /** 候选文本（音素 / 音节 / 声母 / 韵母），点选后直接写进歌词 */
  text: string;
  /** 候选类型，供 UI 分组与着色 */
  kind: 'phoneme' | 'syllable' | 'initial' | 'final' | 'term' | 'alias';
  /** 排序分数（越大越靠前） */
  score: number;
  /** 人类可读的来源说明 */
  note?: string;
}

/** 歌词输入建议结果（diffsinger:suggestLyric） */
export interface DiffsingerSuggestResult {
  ok: boolean;
  text?: string;
  /** ★ 轨道级语言（zh/ja/ko/en），不从歌词自动判断 */
  language?: string;
  items?: DiffsingerLyricSuggestion[];
  error?: string;
}

/** 声库 inspect 结果（diffsinger:inspectVoicebank） */
export interface DiffsingerVoicebankInfo {
  ok: boolean;
  name?: string;
  version?: string;
  languages?: string[];
  phonemeCount?: number;
  phonemes?: string[];
  hasAcoustic?: boolean;
  hasVariance?: boolean;
  /** 声码器 onnx 文件名 */
  vocoder?: string;
  /** 声库自带 dsvocoder/（否则用通用组件位） */
  builtinVocoder?: boolean;
  /** 多说话人声库声明的说话人名（嵌入文件基名）；>1 时界面才显示选择 */
  speakers?: string[];
  /** 实际加载的那份词典的词条数（dsdict-<lang>.yaml 的 entries 条数） */
  dictionaryWords?: number;
  /** 实际加载的词典文件名，如 `dsdict-zh.yaml` */
  dictionaryFile?: string;
  sampleRate?: number;
  hopSize?: number;
  /** 声库是否自带 dsdur/（缺了就不是可用的 DiffSinger 声库） */
  hasDur?: boolean;
  /** 是否有 dspitch/（仅编辑功能用，渲染不需要） */
  hasPitchPredictor?: boolean;
  error?: string;
}

/** 调教音符（DiffSinger）：与 UTAU 同款拍制坐标 */
export interface DiffsingerNote {
  startBeat: number;
  durBeat: number;
  pitch: number;
  lyric: string;
  vibrato?: boolean;
  vibDepth?: number;
  vibFreq?: number;
  vibFade?: number;
  pitchOffset?: number;
}

/** 渲染选区（diffsinger:render.range） */
export interface DiffsingerRenderRange {
  /** 选区起点（秒，绝对时间） */
  startSec: number;
  /** 选区终点（秒，绝对时间） */
  endSec: number;
  /** 实际推理起点（含前置上下文，秒） */
  originSec: number;
  /** 前置上下文时长（秒） */
  contextBefore?: number;
  /** 后置上下文时长（秒） */
  contextAfter?: number;
  /** 选区内命中的音符数 */
  selectedNoteCount?: number;
}

/** 渲染请求的选区参数 */
export interface DiffsingerRenderSelection {
  /** true 或省略起止拍位时渲染整曲 */
  full?: boolean;
  /** 选区起始拍 */
  startBeat?: number;
  /** 选区结束拍 */
  endBeat?: number;
  /** 选区前后保留的上下文秒数（默认 0.5，0 表示不留） */
  contextSec?: number;
}

/** DiffSinger 渲染结果（diffsinger:render） */
export type PhonemeTiming = [noteIndex: number, expressionIndex: number, symbol: string, startMs: number, endMs: number];

export interface DiffsingerRenderResult {
  savedTo?: string;
  phonemeTiming?: PhonemeTiming[];
  ok: boolean;
  out?: string;
  bytes?: Uint8Array;
  duration_ms?: number;
  warnings?: string[];
  engineVersion?: string;
  /**
   * 实际使用的推理链路：
   * - `upstream` —— 与上游 OpenUtau 对齐（dsdur 时长模型在音素化阶段，
   *   渲染只用 acoustic + vocoder；`dspitch` 不参与渲染）
   * - `classic` —— 旧的自造五段式/简化链路，已废弃
   */
  pipeline?: string;
  /** 实际生效的推理后端 */
  device?: {
    provider: string | null;
    requested: string;
    providers?: string[];
    stages?: Record<string, string[]>;
    fallbackReason?: 'unavailable' | 'initialization' | 'runtime' | null;
  } | null;
  /** 范围渲染时的选区元信息（整曲渲染为 null） */
  range?: DiffsingerRenderRange | null;
  error?: string;
}

/** 数据目录概览（system:dataRoot） */
export interface DataRootOverview {
  ok: boolean;
  root?: string;
  reason?: string;
  installRoot?: string;
  legacyBase?: string;
  configured?: string;
  entries?: DataRootEntry[];
  migration?: { moved: string[]; retained?: Array<{ name: string; dir: string; bytes: number }>; failed: { name: string; error: string; required?: number }[]; at: string } | null;
  error?: string;
}

export interface DbStatusResult {
  ok?: boolean;
  mode: 'none' | 'json' | 'sqlite' | string;
  dbPath?: string;
  jsonPath?: string;
}

export interface DbSongItem {
  id: string;
  name?: string;
  [key: string]: any;
}

export interface RustInvokeResult {
  ok: boolean;
  version?: string;
  service?: string;
  error?: string;
  raw?: string;
  stderr?: string;
}

/**
 * 由 preload 注入到 renderer 的完整桥接口。
 * 后续 preload 端应严格按此类型实现。
 */
/** 待打包进 `files/` 的资产（主进程按 `srcPath` 自己读盘，字节不过 IPC） */
export interface ProjectAssetSource {
  id: string;
  srcPath: string;
  fileName: string;
}

export interface ProjectSaveRequest {
  /** `serializeProject()` 产出的清单 */
  json: any;
  assets?: ProjectAssetSource[];
  /** revision 用于检查当前文件是否在外部被修改。 */
  currentPath?: string;
  revision?: string;
  filePath?: string;
  suggestName?: string;
}

export interface ProjectSaveResult {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
  filePath?: string;
  revision?: string;
  code?: string;
  missingIds?: string[];
  /** 缺少源文件时中止保存，原件保持不变。 */
  missing?: string[];
}

export interface ProjectOpenResult {
  revision?: string;
  code?: string;
  ok: boolean;
  cancelled?: boolean;
  error?: string;
  filePath?: string;
  /** 包里的 `project.json`（由前端 `parseProject()` 校验后再用） */
  json?: any;
  /** assetId → 解包后的本地路径 */
  resolved?: Record<string, string>;
  cacheDir?: string;
  /** ★ true = OpenUTAU 工程（.ust/.ustx）经引擎 export-project 转出的导入数据，
   *  需先过 `convertExternalProject()`（tick→拍）再 `parseProject()` */
  external?: boolean;
}

/** `.ustx` 导入结果（engine/engine_ustx.py 的 import 方向） */
export interface UstxImportResult {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
  /** 源 .ustx 路径（仅提示用；导入后 projectPath 置空，保存走另存为） */
  filePath?: string;
  /** 交换 JSON（project.json 形态，含 tempoMap/sigMap/keySf） */
  json?: any;
  /** assetId → 伴奏源文件的本地路径（运行时回填，不进工程包） */
  resolved?: Record<string, string>;
  /** 引擎侧的有损转换提示（音素级参数未转、多片段已合并等） */
  warnings?: string[];
}

/** `.ustx` 导出请求 */
export interface UstxExportRequest {
  /** `serializeProject()` 产出的清单（含 tempoMap/sigMap/keySf） */
  json: any;
  /** 音频轨源文件（主进程自己读盘拷到 `<名>_assets/`，字节不过 IPC） */
  audioFiles?: ProjectAssetSource[];
  suggestName?: string;
}

export interface UstxExportResult {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
  filePath?: string;
  /** 引擎侧提示（伴奏缺失/复制失败等） */
  warnings?: string[];
}

/** 翻唱工作流：可选音色 = 导入的 RVC 模型 */
export interface CoverSinger {
  kind: 'rvc';
  f0?: boolean;
  hasIndex?: boolean;
  id: string;
  name: string;
  /** 模型目录（直接传给引擎） */
  dir: string;
  /** 权重是否齐（不齐的条目 UI 要挡住） */
  ready: boolean;
  /** 人话说明（引用式导入 / 缺什么 / DDSP 尚未支持） */
  note?: string;
  /** 架构串（RVC · v2 · 48k） */
  arch?: string;
  sr?: number;
  lang?: string;
  work?: string;
}

/** 翻唱工作流的本地环境（cover:env） */
export interface CoverEnv {
  ok: boolean;
  dataRoot: string;
  modelsRoot: string;
  /** 翻唱模型落点 <模型目录>/rvc */
  rvcRoot: string;
  singers: number;
}

/** 翻唱任务参数（cover:run） */
export interface CoverRunOptions {
  /** 源音频绝对路径 */
  audio: string;
  outdir: string;
  name?: string;
  singer?: { kind: 'rvc'; id: string; path?: string };
  requestId?: string;
  separateOnly?: boolean;
  sepMode?: 'off';
  sepModel?: { id: string };
  /** auto / cuda / cpu */
  device?: string;
  /** 吐字清晰度补偿（dB），0 = 关 */
  clarityDb?: number;
  /** Absolute time in source seconds. The default audition lasts up to 15 seconds. */
  previewStart?: number;
  previewSeconds?: number;
  voiceMix?: number;
  segments?: { start: number; end: number; model: string; harmony?: string; harmonyDb?: number; transpose: number }[];
  reverbWet?: number;
  backingDb?: number;
  ceilingDb?: number;
  compression?: number;
  autoLevel?: boolean;
  vocalPan?: number;
  doubling?: boolean;
  /** 复用已分离好的人声轨（「音频处理」面板刚导出的结果） */
  vocals?: string;
  /** 复用已分离好的伴奏轨 */
  instrumental?: string;
  /** 不复用上次的中间结果 */
  noResume?: boolean;
  /* ---- RVC 参数（常用 + 高级，全部交给引擎，界面不自己实现 DSP）---- */
  /** 变调（半音） */
  transpose?: number;
  f0Method?: 'rmvpe' | 'pm';
  rvcAssets?: string;
  /** faiss 特征检索混入比例 0~1 */
  indexRate?: number;
  /** 包络混入（1 = 完全用原唱包络） */
  rmsMixRate?: number;
  /** 清辅音保护 0~0.5 */
  protect?: number;
  /** 分块秒数 */
  chunkSec?: number;
}

/** 翻唱草稿只引用本地素材和音色 ID，不接管输出或模型资源目录。 */
export interface CoverSavedTake {
  out: string;
  dry?: string;
  vocals?: string;
  instrumental?: string;
  start: number | null;
  seconds: number;
  singer: string;
  transpose: number;
  f0Method: string;
  linked: boolean;
  missing?: string[];
  stamps?: Record<string,string>;
}
export type CoverDraft = Required<Pick<CoverRunOptions,
  'audio' | 'name' | 'clarityDb' | 'previewStart' | 'segments' | 'reverbWet' | 'backingDb' |
  'ceilingDb' | 'compression' | 'autoLevel' | 'vocalPan' | 'doubling' | 'transpose' | 'f0Method' |
  'indexRate' | 'rmsMixRate' | 'protect' | 'chunkSec'>> & {
  preVocals: string;
  preInst: string;
  singerId: string;
  selectedSepId: string | null;
  previewSeconds?: number;
  voiceMix?: number;
  versions?: { selected:'full'|'preview'; index:number; source:string[]; full:CoverSavedTake[]; preview:CoverSavedTake[] };
};
export type CoverDraftResult = { ok: false; canceled?: boolean; error?: string } |
  { ok: true; filePath: string };

/* ---------------- 翻唱模型（RVC）注册表 ---------------- */
export interface RvcModel {
  f0?: boolean;
  catalogId?: string;
  credit?: string;
  license?: string;
  sourceUrl?: string;
  id: string;
  name: string;
  engine: 'rvc' | 'ddsp' | string;
  version?: string;
  /** 模型采样率（32000/40000/48000）；0 = 未知，probe 后回写 */
  sr?: number;
  dir: string;
  files?: Record<string, string>;
  defaults?: Record<string, number | string | boolean>;
  source?: 'folder' | 'files' | 'zip';
  lang?: string;
  work?: string;
  size?: number;
  ready?: boolean;
  /** 缺失的文件（引用式导入的源目录可能被删） */
  missing?: string[];
  /** 权重格式校验明确失败。缺少推理依赖不会置位。 */
  invalidWeights?: boolean;
  /** true = 引用式导入（删除只注销条目，不动用户文件） */
  external?: boolean;
}

/** ModelScope 目录里的一条模型（只做索引，不含权重） */
export interface RvcCatalogModel {
  id: string;
  name: string;
  work: string;
  lang: string;
  sr: number;
  gen: string;
  engine: string;
  repo: string;
  pth: string;
  pthSize: number;
  index: string;
  indexSize: number;
  supported?: boolean;
}

export interface RvcCatalog {
  generated: string;
  note?: string;
  refreshed?: boolean;
  repos: { key: string; engine: string; name: string; site: string; license: string;
           commercial: boolean; credits: string[]; supported: boolean; count: number }[];
  langs: string[];
  works: string[];
  models: RvcCatalogModel[];
}

export interface RvcDownloadProgress {
  id: string;
  percent: number;
  total: number;
  received?: number;
  speed?: number;
  done?: boolean;
  ok?: boolean;
  canceled?: boolean;
  error?: string;
}

export interface RvcDownloadItem {
  id: string;
  name: string;
  kind: 'voice' | 'asset';
  state: 'ready' | 'missing' | 'occupied';
  size: number;
  source: string;
  terms: string;
  credit: string;
  license: string;
  researchOnly?: boolean;
  f0?: boolean;
  sr?: number;
  lang?: string;
  family?: string;
  version?: string;
  progress?: RvcDownloadProgress;
}

/** 翻唱进度（cover:progress 推送；`-1` 表示只带日志/文本） */
export interface CoverProgress {
  id: string;
  phase?: 'start';
  percent: number;
  text?: string;
  stage?: string;
  log?: string;
  done: boolean;
  ok?: boolean;
  aborted?: boolean;
  code?: number;
  issue?: EngineIssue;
  error?: string;
  result?: any;
}

/** 一次问题反馈的输入（字段与反馈页一一对应；空的字段不进 md） */
export interface FeedbackPayload {
  fields: {
    kind: string; area: string; severity: string; title: string;
    symptom: string; steps?: string; expect?: string; freq?: string; contact?: string;
  };
  /** 是否附带诊断包（zip）。默认 false —— 里面有设置与日志，体积与隐私都更重 */
  includeDiagnostic?: boolean;
  /** Turnstile token（拿不到时留空，服务端按配置决定是否放行） */
  turnstile?: string;
  /** 是否顺手开一条 Issue（默认开） */
  createIssue?: boolean;
}

export interface FeedbackPreview {
  ok: boolean;
  id?: string;
  markdown?: string;
  path?: string;
  attachments?: { name: string; bytes: number }[];
  healthOk?: boolean;
  error?: string;
}

export interface AudioExportRequest {
  /** 文件名（不含扩展名），主进程会做 Windows 安全化 */
  name: string;
  /** 编码好的 WAV 字节 */
  bytes: Uint8Array | number[];
  ext?: string;
  format?: 'wav' | 'wav24' | 'float32' | string;
  bitDepth?: 16 | 24 | 32;
  sampleRate?: number;
  channels?: number;
  durationSec?: number;
  lufs?: number;
  peakDb?: number;
  targetLufs?: number | null;
  sourceName?: string;
  /** 仅测试/自动化用：直接写到该路径，不弹保存框 */
  targetPath?: string;
}
export interface AudioExportResult {
  ok: boolean;
  path?: string;
  manifestPath?: string;
  manifest?: any;
  canceled?: boolean;
  error?: string;
}

export interface StorageArea {
  skipped?: number;
  id: string;
  label: string;
  path: string;
  kind: 'safe' | 'asset' | 'protected' | string;
  safe: boolean;
  protected: boolean;
  exists: boolean;
  bytes: number;
  files: number;
}
export interface StorageReport {
  areas: StorageArea[];
  totalBytes: number;
  updatedAt: number;
}

export interface TaskItem {
  inference?: {
    position: number; startedAt: number | null;
    active: number; waiting: number; sharedLimit: number;
  };
  resources?: {
    gpuTotalMiB: number; gpuFreeMiB: number; gpuReserveMiB: number; gpuSharedLimit: number;
    pressure: 'normal' | 'low' | 'critical'; sampledAt: number;
    activeInference: number; queuedInference: number;
  };
  issue?: EngineIssue;
  id: string;
  kind: string;
  title: string;
  status: 'running' | 'done' | 'error' | 'canceled';
  progress: number;
  startedAt: number;
  endedAt: number | null;
  result?: any;
  error?: string;
  logs?: string[];
  cancelable?: boolean;
  modelId?: string;
  paused?: boolean;
}

/** P2-1 VST3 离线渲染（宿主自备） */
export interface PluginInfo { name: string; path: string; format: string }
export interface PluginStatus { ok: boolean; hostPython: string; plugins: PluginInfo[]; dirs: string[]; error: string }
export interface PluginRenderResult {
  ok: boolean;
  mode?: string;
  plugin?: string;
  params?: string[];
  sampleRate?: number;
  seconds?: number;
  peak?: number;
  rms?: number;
  out?: string;
  elapsed?: number;
  error?: string;
  log?: string;
}

/** P0-4c 分轨打包导出 */
export interface StemZipFile {
  format?: string;
  name: string;
  bytes: Uint8Array;
  ext?: string;
}
export interface StemZipResult {
  ok: boolean;
  canceled?: boolean;
  error?: string;
  path?: string;
  count?: number;
  bytes?: number;
}

/** P2-5 DAW 互通：DAWproject 包内文件（project.xml / metadata.xml） */
export interface DawprojectExportFile {
  name: string;
  data: string;
}
export interface DawprojectExportResult {
  ok: boolean;
  canceled?: boolean;
  error?: string;
  filePath?: string;
  bytes?: number;
  files?: string[];
}

/** P2-6 AI 生成（可选、默认关）：本地命令契约由 main/ai-generate.js 执行 */
export interface AiStatus {
  enabled: boolean;
  ready: boolean;
  code: 'disabled' | 'not-configured' | 'ready' | 'endpoint' | 'command';
  revision?: string;
  route?: 'platform' | 'midi-api' | 'command';
  destination?: string;
  model?: string;
  remote?: boolean;
  reason: string;
  kinds: string[];
}
export interface AiRequest {
  workflow?: 'midi';
  revision?: string;
  audioToken?: string;
  confirmed?: boolean;
  kind: 'midi' | 'audio' | 'lyrics';
  prompt: string;
  title?: string;
  seed?: number;
}
export interface AiFile {
  name: string;
  path: string;
  kind: string;
  bytes: number;
}
export interface AiGenerateResult {
  retryAt?: number;
  midi?: Uint8Array;
  score?: unknown;
  ok: boolean;
  code?: string;
  error?: string;
  jobId?: string;
  outdir?: string;
  files?: AiFile[];
  meta?: { aiGenerated: true; provider: string; model: string; kind: string; createdAt: string; promptHash: string };
  log?: string;
}

export interface StudioInput {
  device: number; name: string; api: 'Windows WASAPI' | 'ASIO'; rate: number; channels: number;
}
export type RhythmAuthorHost = { platform: 'github'|'cnb'; repo: string };
export interface RhythmEntry {
  schema: 2; id: string; version: number; hash: string; kind: 'light'|'standard'|'deluxe'|'midi'|'theme'|'background'|'sfx';
  title: string; credit: string; author: string; license: string; size: number; hosts: RhythmAuthorHost[];
  allowMirror: boolean; minimum: string; mode?: string; musicKey?: string; sequence?: number; description?: string;
  parts?: {hash:string;size:number}[]; media?: {hash:string;size:number;parts:string[]}[];
  duration?: number; devices?: string[]; level?: string; lanes?: number; targets?: number; peak?: number;
  mime?: string; parent?: string; colors?: string[]; mirror?: {state:'active'|'paused'|'withdrawn'};
}
export type DialogueAudio = { id:string; key:string; durationMs:number };
export type DialogueRef = { key:string; name:string; language:string; text:string; durationMs:number };
type DialogueResult<T = object> = { canceled?:boolean; error?:string } & Partial<T>;
export type McpProfile = 'readonly' | 'summary' | 'tasks' | 'full';
export type McpStatus = {
  ok: boolean; enabled: boolean; profile: McpProfile; running: boolean; connections: number;
  error?: 'DISABLED' | 'UNAVAILABLE' | 'INVALID_ACCESS' | 'SAVE_FAILED' | 'ACCESS_DENIED' | 'CONFIRM_REQUIRED';
};
export type McpRequest = { op: 'cancel'; id: string } | {
  op: 'run'; id: string; clientId: string; group: 'snapshot' | 'app' | 'editor'; name: string; args: Record<string, unknown>;
};
export type LocalAudioRow = {
  id:string; fp:string; path:string; displayName:string; folder:string;
  title:string; album:string; artist:string; genre:string; year:string; tags?:string; trackNumber:number;
  duration:number; dur:number; added:number; startSec?:number; endSec?:number; size:number; mtimeMs:number;
  embedded:boolean; coverVersion?:number; hasLyrics:boolean; gain:number; peak:number;
  tagRevision?:string; tagChanges?:LocalAudioTag[]; tagUndo?:boolean;
  bitrate:number; sampleRate:number; bits:number; channels:number; container:string; codec:string; mime:string;
};
type LocalAudioTag = 'title' | 'artist' | 'album' | 'genre' | 'year' | 'trackNumber' | 'cover';
type LocalAudioReply<T> = Promise<T | {error:string}>;
type LocalAudioImport = {cancelled?:boolean;count:number;duplicates:number;failures:number;
  errors?:Array<{name:string;error:string}>;lists?:Array<{name:string;songIds:string[];
    manifestKey:string;sequenceKey:string;incomplete:boolean}>};
export interface LocalAudioBridge {
  page(after?:number):LocalAudioReply<{rows:LocalAudioRow[];next:number;more:boolean}>;
  import(kind:'files'|'folder',copy?:boolean):LocalAudioReply<LocalAudioImport>;
  drop(files:File[],copy?:boolean):LocalAudioReply<LocalAudioImport>;
  cancel(key:string):LocalAudioReply<boolean>;
  open(id:string,force?:boolean,slot?:'play'|'next'|'rhythm'|'video'):LocalAudioReply<{url:string;decoded:boolean;duration:number;
    source?:Pick<LocalAudioRow,'path'|'folder'|'displayName'|'mtimeMs'|'size'>}>;
  analyze(id:string):LocalAudioReply<{duration:number;peaks:Array<[number,number]>;onsets:number[]}>;
  frames(id:string,startSec:number,duration:number,fps:number):LocalAudioReply<Array<{
    time:number;bands:Float32Array;left:Float32Array;right:Float32Array;rms:number;beat:number}>>;
  onAnalysis(cb:(data:{id:string;percent:number})=>void):()=>void;
  close(url:string):LocalAudioReply<boolean>;
  detail(id:string,part:'cover'|'lyrics'|'location'):LocalAudioReply<{data:string}|boolean>;
  labels(id:string,values:Partial<LocalAudioRow>):LocalAudioReply<LocalAudioRow>;
  cover(id:string,reset?:boolean):LocalAudioReply<LocalAudioRow|{cancelled:true}>;
  writeTags(id:string,revision:string,targets:LocalAudioTag[]|['undo']):LocalAudioReply<LocalAudioRow>;
  locate(id:string):LocalAudioReply<(LocalAudioRow & {relocatedIds?:string[]})|{cancelled:true}>;
  hide(id:string):LocalAudioReply<boolean>;
  export(ids:string[],format:'m3u'|'m3u8'|'pls'):LocalAudioReply<{count:number}|{cancelled:true}>;
  onBatch(cb:(batch:LocalAudioImport & {rows:LocalAudioRow[];visited:number})=>void):()=>void;
}
export type DsStudioPath = 'python' | 'environment' | 'workspace' | 'repo' | 'source' | 'vocoder' | 'vocoderRepo' | 'bank' |
  'config' | 'dictionary' | 'pretrained' | 'peCheckpoint' | 'sofaModel' | 'companion';
export interface DsStudioReviewItem {
  name: string;
  source: string;
  status: 'accepted' | 'review' | 'rejected';
  reason: string;
  reasons: string[];
  split?: 'train' | 'valid';
  language?: string;
  material?: string;
  sampleRate?: number;
  channels?: number;
  seconds?: number;
  peak?: number;
  rmsDB?: number;
  f0Min?: number;
  f0Max?: number;
  clipped?: number;
}
export interface DsStudioRequest extends Partial<Record<Exclude<DsStudioPath,'environment'>,string>> {
  action: 'probe' | 'inspect' | 'estimate' | 'prepare' | 'train' | 'export' | 'validate';
  language?: string;
  origin?: string;
  authorized?: boolean;
  material?: 'singing' | 'speech' | 'mixed' | 'choir' | 'reverb' | 'unknown';
  groups?: Record<string,string>;
  device?: 'cpu' | 'cuda';
  target?: 'acoustic' | 'variance' | 'duration' | 'vocoder';
  mode?: 'scratch' | 'finetune' | 'vocoder';
  pe?: 'parselmouth' | 'rmvpe' | 'harvest';
  steps?: number;
  interval?: number;
  smoke?: boolean;
  resume?: boolean;
  autoExport?: boolean;
  companionConfirmed?: boolean;
  autoDuration?: boolean;
  takeCacheGiB?: number;
  autoAlign?: boolean;
}
export interface DsStudioResult {
  ok: boolean;
  stage?: string;
  code?: string;
  error?: string;
  cancelled?: boolean;
  report?: string;
  output?: string;
  summary?: {
    ready?: boolean; python?: string; missing?: string[]; warnings?: string[];
    pythonPath?: string; repo?: string; device?: 'cpu'; reused?: boolean;
    gpuFreeBytes?: number; gpuTotalBytes?: number; requiredBytes?: number; freeBytes?: number;
    count?: number; accepted?: number; rejected?: number; review?: number; cached?: number;
    seconds?: number; trainCount?: number; validationCount?: number; phones?: string[];
    f0Min?: number; f0Max?: number; sampleRate?: number; hopSize?: number;
    autoAligned?: number; autoNotes?: number; alignmentCache?: number;
    steps?: number; checkpoint?: string; inferenceMs?: number; samples?: number; peak?: number;
    verified?: boolean; installable?: boolean; installIssue?: string;
    [name: string]: unknown;
  };
}
export interface DsStudioProgress {
  id: string;
  action: DsStudioRequest['action'] | 'install' | 'setup';
  status: 'running' | 'done' | 'error' | 'canceled';
  stage: string;
  done: number;
  total: number;
  message: string;
  result?: DsStudioResult;
}
type DsStudioResponse = {ok: boolean; id?: string; code?: string; error?: string; canceled?: boolean};
export interface DsStudioSetupPlan {
  id:string; environment:string; python:string; repo:string; reusable:boolean; estimated:boolean;
  freeBytes:number; peakBytes:number; downloadBytes:number; revision:string;
  packages:{name:string; version:string; bytes:number; source:string}[];
}
export interface DsStudioBridge {
  defaults(): Promise<DsStudioResponse & {python?: string; vocoder?: string; environment?: string; repo?: string; device?: 'cpu'; setupIssue?: string}>;
  setupPlan(options?:{environment?:string;python?:string;repo?:string}):Promise<DsStudioResponse & Partial<DsStudioSetupPlan>>;
  setup(options:{id:string;confirmed:true}):Promise<DsStudioResponse>;
  pick(kind: DsStudioPath): Promise<DsStudioResponse & {path?: string}>;
  start(request: DsStudioRequest): Promise<DsStudioResponse>;
  cancel(id: string): Promise<DsStudioResponse>;
  result(id: string): Promise<DsStudioResponse & Partial<Omit<DsStudioProgress, 'done'|'total'|'message'>>>;
  review(id: string, filter?: DsStudioReviewItem['status'] | 'all', offset?: number):
    Promise<DsStudioResponse & {total?: number; items?: DsStudioReviewItem[]}>;
  install(options: {id:string;name:string}): Promise<DsStudioResponse>;
  onProgress(callback: (event: DsStudioProgress) => void): () => void;
}
export interface AceResult {
  ok: boolean;
  code?: string;
  error?: string;
  status?: number;
}
export interface AceInstallInfo {
  precision?: string;
  precisions?: {id:string;bytes:number;unique:number;remaining:number}[];
  cli: { ready: boolean; path: string; managed: boolean };
  runtime: { ready: boolean; external: boolean; dir: string };
  models: { ready: boolean; dir: string; missing: string[] };
  dirs: { models: string; out: string; runtime: string };
  ready: boolean;
  needs: string[];
  running: boolean;
  step: string;
  percent: number;
  text: string;
  error: string;
  code: string;
}
export interface AceExistingCheck {
  ok: boolean;
  cancelled?: boolean;
  code?: string;
  error?: string;
  dir?: string;
  valid?: boolean;
  missing?: string[];
  checks?: {
    cli: { ok: boolean; path: string; version: string; error: string };
    models: { ok: boolean; dir: string; missing: string[] };
    runtime: { ok: boolean; external: boolean; dir: string; from?: string };
    out: string;
  };
}
export interface AceStatus extends AceResult {
  found?: boolean;
  installed?: boolean;
  cli?: string;
  endpoint?: string;
  version?: string;
  readiness?: string;
  busy?: boolean;
  current?: string | null;
  running?: string[];
  queued?: string[];
  lmBackend?: string;
  flashPrecision?: string;
  audioBackend?: string;
  audioDevice?: string;
  warmupSeconds?: number;
  starting?: boolean;
  startup?: { readiness?: string; seconds?: number; models?: { name: string; status: string; seconds: number; error: string }[] };
  cover?: { ready?: boolean; device?: string };
  dirs?: { models: string; out: string };
  config?: { cli: string; models: string; out: string; endpoint: string; abc2midi: string; abc2xml: string };
  hardware?: { gpuName: string; gpuBytes: number; precision: string; tier: string; staged: boolean };
  install?: AceInstallInfo;
}
export interface AceCreateRequest {
  caption: string;
  lyrics?: string;
  duration?: number;
  max_duration?: number;
  seed?: number;
  abc?: boolean;
  music?: boolean;
  streaming?: boolean;
  score?: string;
  bpm?: number;
  keyscale?: string;
  timesignature?: number;
  batch?: number;
}
export interface AceSessionSummary {
  id: string;
  title?: string;
  caption?: string;
  status?: string;
  seconds?: number;
  seed?: number;
  rating?: number;
  workspace?: string;
  updated?: number;
  cover?: string;
}
export interface AceSessionDetail {
  id: string;
  status?: string;
  options?: Record<string, unknown>;
  song?: AceSessionSummary;
}
export interface AceEvent {
  seq?: number;
  event?: string;
  status?: string;
  seed?: number;
  elapsed?: number;
  metadata?: Record<string, unknown>;
  text?: string;
  stage?: string;
  tokens?: number;
  seconds?: number;
  start?: number;
  end?: number;
  sample_rate?: number;
  samples?: number;
  message?: string;
  [name: string]: unknown;
}
export interface AceExample {
  id: string;
  language: string;
  family: string;
  style: string;
  caption: string;
  lyrics: string;
}
export interface AcePrompt {
  id: string;
  created?: number;
  name?: string;
  caption?: string;
  lyrics?: string;
  language?: string;
  style?: string;
}

export interface FuBridge {
  localAudio?:LocalAudioBridge;
  mcp?: {
    status(): Promise<McpStatus>;
    setAccess(next: { enabled: boolean; profile: McpProfile; confirmed?: boolean }): Promise<McpStatus>;
    clientConfig(): Promise<McpStatus & {
      config?: { mcpServers: { fufumidi: { command: string; args: string[]; env: Record<string, string> } } };
    }>;
    onRequest(callback: (message: McpRequest) => void): () => void;
    respond(id: string, result: Record<string, unknown> | null): void;
  };
  rhythm: {
    bundle(request:{entry:RhythmEntry;files:Uint8Array[]}):Promise<GeneralResult & {size?:number}>;
    publish(request:{entry:RhythmEntry;files:Uint8Array[];confirmed:true;language:string;reviewOnly?:boolean}):
      Promise<GeneralResult & {published?:boolean; issue?:number; state?:string}>;
    receipt(issue:number): Promise<GeneralResult & {state?:string}>;
    scenes():Promise<GeneralResult & {items?:Array<{id:string;title:string;region:string;by:string;size:number;width:number;height:number;installed:boolean;exists:boolean}>}>;
    scene(op:'install'|'cancel'|'open'|'remove'|'source'|'license',id:string):Promise<GeneralResult & {data?:Uint8Array;cached?:boolean}>;
    catalog(directory?:RhythmAuthorHost): Promise<GeneralResult & { host?: string; notice?:string; items?:RhythmEntry[]; levels?: Array<{
      id: string; title: string; version: number; mode: string; author: string;
      description: string; hash: string; size: number; kind: 'light'|'standard'|'deluxe';
      parts: {hash: string; size: number}[];
      devices?: string[]; media?: {hash:string;size:number;parts:string[]}[];
    }> }>;
    object(hash: string): Promise<GeneralResult & { host?: string; data?: Uint8Array }>;
    cancel(hash: string): Promise<boolean>;
    onProgress(cb: (p: {hash: string; received: number; total: number; host: string}) => void): () => void;
  };
  studioInputs(): Promise<{ok:boolean; error?:string; inputs?:StudioInput[]}>;
  studioStartInput(opts: StudioInput & {block:number; exclusive:boolean}): Promise<{
    ok:boolean; error?:string; canceled?:boolean; frames?:number; rate?:number; path?:string;
    warning?:string; dropped?:number; full?:boolean;
  }>;
  studioStopInput(): Promise<boolean>;
  onStudioMeter(cb:(m:{frames:number;rate:number;peak:number;dropped:number;latencyMs:number})=>void):()=>void;
  /** E2E 测试实例标记（scripts/e2e 启动时 FUFUMIDI_E2E=1）：true 时渲染进程会注册最小测试钩子 */
  e2e?: boolean;
  /** P2-1：VST3 离线渲染（宿主与插件自备） */
  plugin?: {
    status(): Promise<PluginStatus>;
    pickPython(): Promise<{ok:boolean; file?:string; canceled?:boolean; error?:string}>;
    renderBuffer(payload: {op:'begin'; plugin:string; sampleRate:number; frames:number; channels:number; params:Record<string,number>}
      | {op:'write'; id:string; offset:number; data:Uint8Array}
      | {op:'read'; id:string; offset:number}
      | {op:'process'|'end'; id:string}): Promise<{ok:boolean; id?:string; data?:Uint8Array; error?:string}>;
    list(): Promise<{ ok: boolean; plugins?: PluginInfo[]; error?: string }>;
    pickDir(): Promise<{ ok: boolean; canceled?: boolean; dir?: string }>;
    pickFile(): Promise<{ ok: boolean; canceled?: boolean; file?: string }>;
    pickAudio(): Promise<{ ok: boolean; canceled?: boolean; file?: string }>;
    savePath(suggested?: string): Promise<{ ok: boolean; canceled?: boolean; file?: string }>;
    renderFile(payload: { plugin: string; input: string; output: string; params?: Record<string, number>; sampleRate?: number }): Promise<PluginRenderResult>;
  };
  /** P0-4c：分轨导出→单个 ZIP */
  exportStemsZip?(payload: { files: StemZipFile[]; suggestedName?: string; targetPath?: string }): Promise<StemZipResult>;
  /** P2-5 DAW 互通：导出 DAWproject */
  exportDawproject?(payload: { files: DawprojectExportFile[]; suggestedName?: string; filePath?: string }): Promise<DawprojectExportResult>;
  /** P2-6 AI 生成（可选、默认关）：生成文件一律带 AI 标注 */
  ai?: {
    status(): Promise<AiStatus>;
    help(request:{text:string;confirmed:true;revision:string}):Promise<{ok:boolean;text?:string;code?:string;truncated?:boolean;retryAt?:number}>;
    cancelHelp(): Promise<boolean>;
    checkConfig(cmd: string, draft?: {source:string;endpoint:string;model:string;action?:string}): Promise<Pick<AiStatus, 'ready' | 'code' | 'route' | 'destination' | 'model'>>;
    credentialInfo(): Promise<{available:boolean; stored:boolean; bound:boolean}>;
    saveSettings(patch: Partial<Settings>, change: {action:'replace'|'forget'|'keep';value?:string}): Promise<GeneralResult & {code?:string}>;
    pickAudio(replaceToken?: string): Promise<{ ok: boolean; code?: string; items?: {token:string;name:string;size:number}[] }>;
    forgetAudio(): Promise<void>;
    cancel(): Promise<boolean>;
    generate(req: AiRequest): Promise<AiGenerateResult>;
  };
  /** ACE Music V1 Flash 本机作曲：全部经主进程回环代理 */
  ace?: {
    status(): Promise<AceStatus>;
    config(patch: { cli?: string; models?: string; out?: string; endpoint?: string; abc2midi?: string; abc2xml?: string }): Promise<AceStatus>;
    install(opts?: { precision?: 'auto' | 'int4' | 'int8' | 'bf16' | 'fp8' | 'mxfp8'; source?: 'auto' | 'cnb' | 'modelscope' | 'huggingface' }): Promise<AceResult & { already?: boolean; started?: boolean; steps?: string[]; install?: AceInstallInfo }>;
    installCancel(): Promise<AceResult & { idle?: boolean; stopping?: boolean }>;
    pickExisting(): Promise<AceExistingCheck>;
    useExisting(body: { dir: string }): Promise<AceResult & { dir?: string; check?: AceExistingCheck; install?: AceInstallInfo }>;
    pickPath(kind: 'cli' | 'models' | 'out'): Promise<AceResult & { cancelled?: boolean; kind?: string; path?: string; version?: string }>;
    start(): Promise<AceResult & { already?: boolean; started?: boolean; starting?: boolean; status?: AceStatus }>;
    stop(): Promise<AceResult>;
    create(req: AceCreateRequest): Promise<AceResult & { session?: AceSessionDetail }>;
    session(id: string): Promise<AceResult & { session?: AceSessionDetail }>;
    sessions(query?: { q?: string; sort?: 'newest' | 'oldest' | 'liked'; offset?: number }): Promise<AceResult & { sessions?: AceSessionSummary[]; more?: boolean }>;
    events(id: string, since?: number): Promise<AceResult & { events?: AceEvent[]; status?: string }>;
    control(id: string, action: 'pause' | 'resume' | 'stop'): Promise<AceResult & { session?: AceSessionDetail }>;
    retake(id: string, req: { seconds?: number; seed?: number; abc_prefix?: string }): Promise<AceResult & { session?: AceSessionDetail }>;
    update(id: string, patch: { title?: string; rating?: number }): Promise<AceResult & { song?: AceSessionSummary }>;
    remove(id: string): Promise<AceResult>;
    score(id: string): Promise<AceResult & { abc?: string; source?: string; seconds?: number }>;
    examples(): Promise<AceResult & { examples?: AceExample[] }>;
    prompts(op: 'list' | 'save' | 'delete', payload?: { id?: string; name?: string; caption?: string; lyrics?: string; language?: string; style?: string }): Promise<AceResult & { prompts?: AcePrompt[]; prompt?: AcePrompt }>;
    cover(id: string): Promise<AceResult & { data?: string }>;
    pcm(id: string, start: number, end: number): Promise<AceResult & { data?: Uint8Array }>;
    exportAudio(id: string, format?: string): Promise<AceResult & { path?: string; bytes?: number }>;
    saveAudio(id: string, title?: string, format?: 'flac' | 'mp3' | 'wav'): Promise<AceResult & { path?: string; bytes?: number; cancelled?: boolean; format?: string }>;
    importAudio(id: string): Promise<AceResult & { path?: string; audioId?: string; duplicate?: boolean }>;
    exportScore(id: string, format?: 'abc' | 'midi' | 'musicxml'): Promise<AceResult & { format?: string; text?: string; data?: Uint8Array; bytes?: number; source?: string }>;
    uploadAudio(audioId: string): Promise<AceResult & { id?: string; session?: AceSessionSummary }>;
    uploadFile(): Promise<AceResult & { cancelled?: boolean; id?: string; session?: AceSessionSummary }>;
  };
  /** P1-9 存储治理：分类占用与安全清理 */
  storage?: {
    report(): Promise<StorageReport>;
    maintenance(): Promise<StorageMaintenance>;
    maintenanceOptions(request: {intervalDays:number;keepDays:number}): Promise<StorageMaintenance>;
    cleanExpired(): Promise<StorageMaintenance>;
    review(request: {quick:true} | {quick:false;ids:string[]}): Promise<
      {ok:false;code:string} | {ok:true;token:string;files:number;web:boolean;totalBytes:number;confirm:boolean;
        rows:Array<{id:string;bytes:number;files:number;skipped:number;recycle:boolean;sample:string[]}>}>;
    applySelection(request: {token:string;quick:boolean;confirmed?:boolean}): Promise<{
      ok:boolean;code?:string;recovery?:string;freedBytes:number;trashedBytes:number;webBytes?:number;skipped:number;midiPaths?:string[];songIds?:string[];
      removed:Array<{id:string;bytes:number;files:number;recycle:boolean}>}>;
    preview(scope: 'temp' | 'safe'): Promise<{ ok: false; code: 'BUSY' } | { ok: true; token: string; items: Array<{ label: string; bytes: number }>; totalBytes: number }>;
    cleanup(payload: { token: string }): Promise<{ ok: boolean; code?: 'BUSY' | 'STALE'; skipped: number; freedBytes: number; removed: Array<{ id: string; bytes: number; files: number }>; errors: string[] }>;
  };
  /** C2 任务中心：长任务列表/取消/事件订阅（离开页面不丢） */
  tasks?: {
    list(): Promise<TaskItem[]>;
    clearFinished(): Promise<{ ok: boolean; removed: number }>;
    cancel(id: string): Promise<{ ok: boolean; error?: string }>;
    /** 仅 E2E 实例可用：造一个演示任务验证进度/取消链路 */
    demo?(opts?: { intervalMs?: number }): Promise<{ id: string }>;
    onUpdate(cb: (ev: { type: string; tasks: TaskItem[] }) => void): () => void;
  };
  /** P0-4 音频导出：字节落盘 + manifest（主进程 main/export.js） */
  exportAudio(payload: AudioExportRequest): Promise<AudioExportResult>;
  onOpenFile(cb: (bytes: Uint8Array, name: string) => void): () => void;
  /** 首屏可交互：启动页据此收尾，把 splash 展开成主窗口 */
  uiReady(): void;
  /** 沉浸模式：窗口真全屏（收掉原生标题栏）；返回实际状态 */
  setFullScreen(on: boolean): Promise<{ ok: boolean; fullScreen?: boolean; error?: string }>;
  /** 自定义顶栏窗口控制（Electron 无边框窗口；浏览器 / Tauri 无此能力时缺省，按钮自动隐藏） */
  windowControls?: {
    /** false = 保留系统原生标题栏（macOS 红绿灯），渲染进程不画自定义三键 */
    frameless?: boolean;
    minimize(): void;
    toggleMaximize(): void;
    close(): void;
    onCloseRequest(cb:(request:{id:number; mode:'ask'|'quit'; tray:boolean; tasks:boolean; blocked:boolean})=>void):()=>void;
    answerClose(reply:{id:number;action:'shown'|'cancel'|'tray'|'quit';visible?:boolean;remember?:boolean;confirmed?:boolean}):Promise<{ok:boolean;code?:string}>;
    getState(): Promise<{ maximized: boolean; fullScreen?: boolean }>;
    onState(cb: (s: { maximized: boolean; fullScreen?: boolean }) => void): () => void;
  };

  // engine
  convert(cfg: ConvertRequest): Promise<ConvertResult>;
  publishWork(payload: {op:'begin'|'put'|'page'|'archive'|'progress'|'movie'|'frame'|'endMovie'|'finish'|'cancel'|'reveal';
    id?:string; kind?:string; spec?:Record<string,unknown>; page?:Record<string,unknown>; data?:Uint8Array;
    index?:number; at?:number; total?:number; value?:number; name?:string; path?:string; sha256?:string; documents?:Uint8Array[]
  }):Promise<GeneralResult & {id?:string; free?:number; size?:number; bytes?:Uint8Array; frames?:number; path?:string;
    detail?:string; receipt?:{size:number;sha256:string}; manifest?:Record<string,unknown>}>;
  reviewClip(cfg: { id:string; model:string; wav:Uint8Array; modelSize?:string; instruments?:string; sampleRate?:number }): Promise<ConvertResult & {bytes?:Uint8Array}>;
  separateAudio(cfg: { id: string; audio: string; sep_model: string; [key: string]: unknown }): Promise<
    GeneralResult & { execution?: EngineExecution; outputs?: string[]; out_dir?: string; issue?: EngineIssue }
  >;
  cancel(id: string | number): Promise<GeneralResult>;
  /** 转录「暂停 / 继续」：正在转录的那一首当场停住，继续后从原处接着跑（只对分块引擎有效） */
  setTranscribePause(on: boolean): Promise<GeneralResult>;
  onEngineLog(cb: (p: any) => void): () => void;
  probe(): Promise<EngineProbeResult>;
  refine(cfg: RefineRequest): Promise<RefineResult>;
  onRefineLog(cb: (p: any) => void): () => void;

  // settings
  getSettings(): Promise<Settings>;
  saveSettings(s: Partial<Settings>): Promise<GeneralResult>;
  fileAssoc(enabled: boolean): Promise<GeneralResult>;

  // integrity
  checkIntegrity(): Promise<IntegrityResult>;
  repairIntegrity(ids: string[]): Promise<GeneralResult>;

  // dialogs / files
  /** 音频时长（秒）。主进程用内置 ffmpeg 读头信息，不把整个文件读进渲染进程（长音频会卡死界面） */
  previewAudioClip(p: string, start?: number): Promise<Uint8Array | null>;
  audioDuration(p: string, waveform?: boolean): Promise<{ ok: boolean; seconds?: number; channels?: number; sampleRate?: number; peaks?: number[]; pauses?: [number, number][]; fingerprint?: string; error?: string }>;
  pickAudio(): Promise<string | null>;
  pickAudioFiles(): Promise<string[] | null>;
  listAudioFiles(dir: string): Promise<string[]>;
  pickImage(): Promise<string | null>;
  /* 专辑封面（preload 的 sys:pickCover → main/system-ipc.js）。
     ★ 契约漂移实例：桥与主进程 2026 年就实现了它，类型表里一直没写，
       于是 app.ts 里两处调用报 TS2339 —— 类型漏一个成员 = 调用方永远"看不见"这个能力。 */
  pickCover(): Promise<{ ok?: boolean; canceled?: boolean; dataUrl?: string; error?: string }>;
  pickFile(opts: {multi:true; filters?:Array<{name:string; extensions:string[]}>}):Promise<string[] | null>;
  pickFile(opts: {multi?:false; filters?:Array<{name:string; extensions:string[]}>}):Promise<string | null>;
  /** 选目录；defaultPath 可指定对话框初始位置（省略则从系统默认位置开始） */
  pickDirectory(opts?: { defaultPath?: string }): Promise<string | null>;
  readSoundFont(p: string): Promise<Uint8Array | null>;
  soundfonts: { list(): Promise<SoundFontItem[]> };
  scorePdfRange(input:{path:string;start?:number;end?:number;stamp?:string}): Promise<{bytes?:Uint8Array;stamp?:string;size?:number;error?:string}>;
  scoreToMidi(cfg:Record<string,unknown>): Promise<Record<string,unknown>>;
  scoreCancel(): Promise<{ok:boolean;error?:string}>;
  readScoreFile(path: string): Promise<{bytes?: Uint8Array; error?: string}>;
  pickMusicXML(): Promise<string | null>;
  formats: FormatBridge;
  scorePages(payload: {op: 'begin'|'append'|'seal'|'read'|'finish'|'cancel'; id?: string; mode?: 'pdf'|'png'|'zip'; name?: string; count?: number; signature?: string; index?: number; width?: number; height?: number; bytes?: Uint8Array; at?: number; length?: number; verified?: number}): Promise<GeneralResult & {id?: string; size?:number; bytes?:Uint8Array}>;
  exportScorePdf(): Promise<GeneralResult>;
  exportScorePdfPages(payload: { name: string; pages: string[]; print?: boolean }): Promise<GeneralResult>;
  /* 视频导出。opts.name = 曲名，主进程拿它当保存对话框的默认文件名（main/video.js 的 safeVideoBase
     会再洗一遍 Windows 非法字符）。旧调用方只传前两个参数仍然有效。 */
  transcodeVideo(data: any, audio: any, opts?: { name?: string; audioOffset?: number; duration?: number; fps?: number }): Promise<GeneralResult>;
  /* 流式导出（main/video.js 的 video:exportBegin/Write/Abort/End）。
     begin → 多次 write（data 为编码后的字节片段）→ end（封装 MP4，弹保存对话框）。
     container: 'h264'（WebCodecs 硬件编码，Annex B）| 'webm'（MediaRecorder 回退路径）。
     targetPath 仅供自动化冒烟跳过对话框，界面不传。 */
  videoExportBegin(opts: { container?: 'h264' | 'webm' | 'mjpeg'; estimatedBytes?: number; width?: number; height?: number }): Promise<{ ok: boolean; id?: string; container?: string; path?: string; frameProgress?: boolean; error?: string; code?: string }>;
  videoExportWrite(id: string, data: Uint8Array | null, percent?: number): Promise<{ ok: boolean; bytes?: number; canceled?: boolean; code?: string; error?: string }>;
  videoExportAbort(id: string): Promise<{ ok: boolean }>;
  videoExportEnd(opts: { id: string; saveCopy?: boolean; name?: string; targetPath?: string } & (
    | { fps?: number; duration?: number; audio?: any; audioOffset?: number; localAudio?: never }
    /** startSec is relative to the indexed track or CUE. Duration is in output seconds. */
    | { fps: number; duration: number; audio?: never; audioOffset?: never; localAudio: { id: string; startSec?: number; rate?: number } }
  )): Promise<GeneralResult & { bytes?: number; copy?: boolean; code?: string; tracks?: Partial<Record<'vide' | 'soun', { start: number; end: number }>> }>;
  gptVoices(choose?: boolean): Promise<{
    canceled?: boolean; error?: string; detected?: boolean; repo?: string;
    profiles?: Record<string, string[]>;
    voices?: Array<{ key:string; name:string; version:string; source:string; author:string; language:string;
      license:string; lora:boolean; missing:string[]; bytes:number; pack?:string; usable:boolean }>;
    runtime?: {available:boolean; device:string; versions:string[]};
  }>;
  dialogueRefs(voice:string): Promise<DialogueResult<{items:DialogueRef[]}>>;
  dialoguePick(): Promise<DialogueResult<{item:DialogueRef}>>;
  dialogueRun(options:{voice:string; version:string; reference:string; prompt:string; promptLanguage:string;
    language:string; speed:number; steps:number; seed:number; consent:boolean; lines:Array<{id:string; text:string}>
  }): Promise<DialogueResult<{items:DialogueAudio[]}>>;
  dialogueCancel(): Promise<DialogueResult<{ok:boolean}>>;
  dialogueListen(key:string): Promise<DialogueResult<{bytes:Uint8Array}>>;
  dialogueSave(options:{keys:string[]; gapMs:number; insert:boolean}): Promise<DialogueResult<{
    ok:boolean; path:string; fileName:string; durationMs:number
  }>>;
  dialogueDrop(keys:string[]): Promise<DialogueResult<{ok:boolean}>>;
  onDialogueProgress(cb:(payload:{phase:'confirming'|'loading'|'running'|'ready'; index:number; total:number; item?:DialogueAudio})=>void):()=>void;
  gptReveal(key: string): Promise<boolean>;
  gptExport(version: string): Promise<{ ok:boolean; canceled?:boolean; error?:string }>;
  modelList(): Promise<any[]>;
  depCheck(): Promise<GeneralResult>;
  diagExport(): Promise<GeneralResult>;
  /** 全局体检：主动检查各子系统并下结论（含显卡算力实跑校验，约几秒） */
  diagHealth(): Promise<DiagHealthResult>;
  /* 问题反馈上传（main/feedback.js + preload 的 feedback 组）。
     preview 只生成不落盘 —— 用户先看清「究竟会上传什么」再决定。 */
  feedback: {
    preview(payload: FeedbackPayload): Promise<FeedbackPreview>;
    saveLocal(payload: FeedbackPayload): Promise<GeneralResult & { bytes?: number; entries?: string[]; stripped?: string[] }>;
    submit(payload: FeedbackPayload): Promise<GeneralResult & { url?: string; issue?: { number?: number; url?: string } | null; savedLocal?: boolean; localPath?: string; markdown?: string }>;
    webFallback(payload: FeedbackPayload): Promise<GeneralResult & { url?: string; markdown?: string; path?: string }>;
  };
  exportScorePngZip(opts: any): Promise<GeneralResult>;
  listMidiFiles(dir: string): Promise<string[]>;
  readAudioBlock(p: string, offset: number, stamp?: string, probeOnly?: boolean): Promise<{total: number; stamp: string; bytes: Uint8Array} | null>;
  pathForFile(file: File): string | null;
  readBinary(p: string, maxBytes?: number): Promise<ArrayBuffer | null>;
  saveWavBlock(opts: { op: 'begin'; name: string; size: number } |
    { op: 'write'; id: string; offset: number; bytes: Uint8Array } |
    { op: 'finish' | 'cancel'; id: string }): Promise<GeneralResult & { id?: string; path?: string }>;
  /** Create an independent copy without replacing the source or a previous export. */
  saveBinary(opts: { name: string; data: any; sourcePath?: string; saveCopy?: boolean }): Promise<GeneralResult & { code?: 'FILE_EXISTS' }>;
  /** 直接写入指定绝对路径，不弹保存框（批量导出用） */
  writeBinary(p: string, data: any, conflict?: 'rename' | 'skip'): Promise<GeneralResult & { path?: string; skipped?: boolean }>;
  openOutput(p: string): Promise<GeneralResult>;
  utauRenderTrack(cfg: {
    voicebank: string; notes: any[]; sampleNote: string; bpm?: number; renderer?: string; outPath?: string;
    tempoMap?: { beat: number; bpm: number }[];
    curves?: { abbr: string; points: { beat: number; value: number }[] }[];
  }): Promise<GeneralResult & { phonemeTiming?: PhonemeTiming[]; engine?: string; savedTo?: string; out?: string; bytes?: Uint8Array | number[]; duration_ms?: number; warnings?: string[]; engineVersion?: string }>;
  utauAliases(cfg: { voicebank: string; query?: string; limit?: number }): Promise<{ ok: boolean; aliases?: string[]; count?: number; total?: number; error?: string }>;
  utauFlags(): Promise<{ ok: boolean; engine_version?: string; supported?: { flag: string; default: number | null; min: number | null; max: number | null; desc: string }[]; unsupported?: { flag: string; desc: string }[]; example?: string; error?: string }>;
  checkVoicebanks(items: { dir: string; engine: string }[]): Promise<{ status: string; stamp?: string }[]>;
  utauListVoicebanks(): Promise<{ ok: boolean; list?: { name: string; dir: string }[]; error?: string }>;
  utauImportVoicebankZip(): Promise<{ ok: boolean; canceled?: boolean; name?: string; dir?: string; error?: string }>;
  /** 声库资源中心：可一键安装的开源/免费声库条目 */
  utauVoicebankRegistry(): Promise<{ ok: boolean; dir?: string; list?: VoicebankEntry[]; error?: string }>;
  utauDownloadVoicebank(id: string): Promise<{ ok: boolean; canceled?: boolean; existed?: boolean; name?: string; dir?: string; files?: number; size?: number; error?: string }>;
  utauCancelVoicebankDownload(id: string): Promise<GeneralResult>;
  onVoicebankProgress(cb: (p: VoicebankProgress) => void): () => void;

  // 翻唱工作流（一首歌 → 分离 → 变声 → 混音 → 成品）：引擎是 engine/engine_cover.py
  coverEnv(): Promise<CoverEnv>;
  coverSingers(): Promise<{ ok: boolean; rvc?: CoverSinger[]; error?: string }>;
  coverPickAudio(): Promise<{ ok?: boolean; canceled?: boolean; path?: string }>;
  coverPickDir(purpose?: 'rvcAssets'): Promise<{ ok?: boolean; canceled?: boolean; path?: string }>;
  coverDraftSave(opts: { draft: CoverDraft; currentPath?: string }): Promise<CoverDraftResult>;
  coverDraftOpen(): Promise<CoverDraftResult & { draft?: CoverDraft; missing?: ('audio' | 'preVocals' | 'preInst')[] }>;
  coverRun(opts: CoverRunOptions): Promise<{ ok: boolean; id?: string; error?: string }>;
  coverCancel(id?: string): Promise<GeneralResult & { canceled?: boolean }>;
  coverOpen(p: string): Promise<GeneralResult>;
  // 翻唱模型（RVC）注册表：导入 / 列出 / 删除 / ModelScope 目录
  rvcList(): Promise<{ ok: boolean; models?: RvcModel[]; root?: string; error?: string }>;
  rvcCatalog(): Promise<{ ok: boolean; catalog?: RvcCatalog; error?: string }>;
  rvcDownload(id: string, accepted?: boolean): Promise<GeneralResult & { canceled?: boolean; active?: boolean }>;
  rvcCancelDownload(id: string): Promise<GeneralResult>;
  rvcDownloadStatus(): Promise<{ ok: boolean; items?: RvcDownloadItem[]; error?: string }>;
  onRvcDownloadProgress(cb: (progress: RvcDownloadProgress) => void): () => void;
  rvcRefreshCatalog(): Promise<{ ok: boolean; count?: number; generated?: string; error?: string }>;
  rvcPickFolder(): Promise<{ ok?: boolean; canceled?: boolean; dir?: string; detected?: any }>;
  rvcPickFiles(): Promise<{ ok?: boolean; canceled?: boolean; files?: string[] }>;
  rvcPickZip(): Promise<{ ok?: boolean; canceled?: boolean; path?: string }>;
  rvcImportFolder(dir: string, opts?: any): Promise<{ ok: boolean; model?: RvcModel; detected?: any; error?: string }>;
  rvcImportFiles(files: Record<string, string>, opts?: any): Promise<{ ok: boolean; model?: RvcModel; error?: string }>;
  rvcImportZip(p: string, opts?: any): Promise<{ ok: boolean; model?: RvcModel; error?: string }>;
  rvcRemove(id: string): Promise<{ ok: boolean; removedPhysical?: boolean; error?: string }>;
  rvcProbe(id: string): Promise<{ ok: boolean; code?: string; model?: RvcModel; patched?: Record<string, any>; raw?: any; error?: string }>;
  rvcOpenCatalogPage(url: string): Promise<GeneralResult>;
  onCoverProgress(cb: (p: CoverProgress) => void): () => void;

  // DiffSinger 模块化集成（未启用模块时 status 返回 enabled=false，组件零下载）
  // opts.force：跳过主进程 30s 依赖缓存强制重探（GPU 增强包安装/卸载后调用）
  dsStudio: DsStudioBridge;
  diffsingerStatus(opts?: { force?: boolean }): Promise<DiffsingerStatus>;
  diffsingerSetEnabled(on: boolean): Promise<GeneralResult & { enabled?: boolean }>;
  diffsingerInstallRuntime(): Promise<GeneralResult>;
  diffsingerCancelRuntimeInstall(): Promise<GeneralResult>;
  diffsingerUninstallRuntime(opts?: { alsoVoicebanks?: boolean }): Promise<GeneralResult>;
  diffsingerListVoicebanks(): Promise<{ ok: boolean; list?: { name: string; dir: string; size?: number }[]; error?: string }>;
  diffsingerChooseOpenUtau(): Promise<GeneralResult & {canceled?: boolean; token?: string; items?: {
    name: string; acoustic: boolean; duration: boolean; required: string; license: string;
    vocoders: {name: string; rate: number; matched: boolean; internal: boolean}[];
  }[]}>;
  diffsingerImportOpenUtau(opts: {token: string; singer: number; vocoder: number}): Promise<GeneralResult & {kind?: 'voicebank'; name?: string; dir?: string; size?: number}>;
  diffsingerImportVoicebankZip(directPath?: string): Promise<GeneralResult & { canceled?: boolean; kind?: 'voicebank' | 'vocoder'; name?: string; dir?: string; size?: number }>;
  diffsingerDeleteVoicebank(dir: string): Promise<GeneralResult>;
  diffsingerVoicebankRegistry(): Promise<{ ok: boolean; dir?: string; list?: DiffsingerVoicebankEntry[]; error?: string }>;
  diffsingerDownloadVoicebank(id: string): Promise<GeneralResult & { canceled?: boolean; existed?: boolean; name?: string; dir?: string; size?: number }>;
  diffsingerCancelVoicebankDownload(id: string): Promise<GeneralResult>;
  diffsingerMsCatalog(): Promise<DiffsingerMsCatalog>;
  diffsingerMsDownload(cfg: { name: string; path: string }): Promise<GeneralResult & { canceled?: boolean; name?: string; dir?: string; size?: number; source?: string }>;
  diffsingerMsCancelDownload(name: string): Promise<GeneralResult>;
  diffsingerInspectVoicebank(cfg: { voicebank: string; vocoder?: string }): Promise<DiffsingerVoicebankInfo>;
  /** 通用声码器候选（数据根 vocoder/ 与通用组件位 Dependency/）。**不含**声库自带的 dsvocoder。 */
  diffsingerVocoders(): Promise<{ ok: boolean; items: { id: string; name: string; path: string }[]; dir?: string; error?: string }>;
  /** 已装声库声明的说话人并集（多说话人声库用；条目是嵌入文件基名） */
  diffsingerSpeakers(): Promise<{ ok: boolean; items: { dir: string; name: string; speakers: string[] }[]; speakers: string[] }>;
  /** 歌词输入建议。`language` 为**轨道级**语言设置，不从歌词自动判断。 */
  diffsingerSuggestLyric(cfg: { text: string; language?: string; voicebank?: string; limit?: number }): Promise<DiffsingerSuggestResult>;
  diffsingerRender(cfg: {
    outPath?: string;
    tempoMap?: { beat: number; bpm: number }[];
    voicebank: string;
    notes: DiffsingerNote[];
    bpm?: number;
    /** 选区渲染参数；省略或 full=true 时渲染整曲 */
    range?: DiffsingerRenderSelection | null;
    /** 推理后端：auto（默认，GPU 优先）/ cpu / cuda / dml */
    device?: string;
    /**
     * ★ 轨道级渲染参数。
     * - `language`：**歌手语言**（zh/ja/ko/en），决定用哪套词典与音素表
     *   （照搬上游 `USingerTrack.Language`，**不从歌词自动判断**）
     * - `depth` / `steps`：DiffSinger 采样参数，进缓存文件名故不进 hash
     */
    params?: { language?: string; depth?: number; steps?: number };
    /**
     * P3 音高曲线：[{beat, cents}]，beat 为绝对拍位，cents 为音分偏移。
     * 必须传**纯对象数组**：store 里的响应式数组是 Proxy，
     * 结构化克隆无法处理，会抛 "An object could not be cloned"。
     */
    pitchCurve?: { beat: number; cents: number }[];
  }): Promise<DiffsingerRenderResult>;
  onDiffsingerRuntimeProgress(cb: (p: DiffsingerRuntimeProgress) => void): () => void;
  onDiffsingerVoicebankProgress(cb: (p: DiffsingerVoicebankProgress) => void): () => void;
  onDiffsingerMsProgress(cb: (p: DiffsingerMsProgress) => void): () => void;
  onDiffsingerRenderProgress(cb: (p: { percent?: number; text?: string }) => void): () => void;
  pickZip(): Promise<string[] | null>;

  // gpu
  gpuInstallAuto(kind?: GpuKind | 'cuda-legacy'): Promise<GeneralResult>;
  gpuActivate?(kind: GpuKind, adapter?: number): Promise<GeneralResult>;
  gpuPackageUrl(kind: GpuKind): Promise<GeneralResult & { url?: string; name?: string; size?: number }>;
  gpuListPackages(): Promise<GeneralResult & { packages?: GpuPackage[] }>;
  gpuImportLocal(p: string | string[], kind: GpuKind): Promise<GeneralResult>;
  gpuStatus(): Promise<GpuStatusResult>;
  /** P2 实验：验证 cudaMallocManaged 可用性与耗时；不改变转录用分配器 */
  gpuUnifiedMemoryExperiment(): Promise<UnifiedMemoryResult>;
  gpuUninstall(kind: GpuKind): Promise<GeneralResult>;
  gpuCancelInstall(): Promise<GeneralResult>;
  gpuDownloadPackage(opts: GpuDownloadOptions): Promise<GeneralResult>;
  onGpuProgress(cb: (p: any) => void): () => void;

  // updates
  updateCheck(channel?: string): Promise<{
    ok: boolean; error?: string; latest?: string; current?: string; channel?: 'stable' | 'beta';
    plan?: { kind: 'delta' | 'full' | 'installer'; bytes: number; fallbackBytes?: number }; notes?: string;
    tag?: string; url?: string | null; name?: string | null; mirror?: string | null; source?: string; webSource?: 'cnb' | 'github';
  }>;
  getVersion(): Promise<string>;
  appUninstall(): Promise<GeneralResult>;
  autostartGet(): Promise<{ ok: boolean; openAtLogin: boolean; error?: string }>;
  autostartSet(open: boolean): Promise<{ ok: boolean; openAtLogin: boolean; error?: string }>;
  clearUserData(scopes: string[]): Promise<{ ok: boolean; done?: string[]; needRestart?: boolean; error?: string }>;
  /** 数据目录概览：依赖 / 环境 / 模型 / 缓存的统一落点 */
  dataRoot(): Promise<DataRootOverview>;
  openDataRoot(sub?: string): Promise<{ ok: boolean; dir?: string; error?: string }>;
  cleanTemp(token: string): Promise<{ ok: boolean; freed?: number; dir?: string; error?: string }>;
  /** 曲库文件：每个 MIDI 曲目对应的真实 .mid 文件 */
  writeMidi(opts: { name: string; bytes: Uint8Array | number[]; path?: string }): Promise<{ ok: boolean; path?: string; existed?: boolean; error?: string }>;
  hasMidi(p: string): Promise<{ ok: boolean; exists: boolean; size?: number }>;
  restoreMidi(request: {
    id: string; name: string; bytes: Uint8Array; fp: string; time: number; dur: number;
    expected: { path: string; fp: string; time: number; missing: boolean };
  }): Promise<{ ok: boolean; path?: string; code?: string }>;
  checkMidi(items: { id: string; name: string; path?: string }[]): Promise<{ ok: boolean; missing: { id: string; name: string }[]; inaccessible?: { id: string; name: string }[]; root?: string }>;
  deleteMidi(p: string): Promise<{ ok: boolean; deleted?: boolean; error?: string }>;
  revealMidi(p: string): Promise<{ ok: boolean; path?: string; fellBackToDir?: boolean; error?: string }>;
  midiStats(): Promise<{ ok: boolean; dir?: string; count: number; bytes: number; error?: string }>;
  /** 曲库文件体检（Rust 核心 batch-stats，回退 JS） */
  verifyMidi(): Promise<{
    ok: boolean; engine: 'rust' | 'js'; dir?: string; count: number; badCount: number;
    totalNotes: number; totalBytes: number;
    files: { file: string; ok: boolean; error?: string; tracks?: number; notes?: number; bpm?: number; size?: number }[];
    bad: { file: string; ok: boolean; error?: string }[];
    error?: string;
  }>;
  /** 重复曲库文件检测（Rust 核心 hash-batch，回退 JS） */
  dupeMidi(): Promise<{
    ok: boolean; engine: 'rust' | 'js'; dir?: string; count: number;
    dupeGroups: number; dupeFiles: number;
    groups: { file: string; size: number }[][];
    error?: string;
  }>;
  onTrayControl(cb: (act: string) => void): () => void;
  readSidecarLyrics(filePath: string): Promise<{ ok: boolean; path?: string; b64?: string; bytes?: number; error?: string }>;
  updateDownload(url: string, channel?: 'stable' | 'beta'): Promise<any>;
  updateSetPreferredSource(id: string): Promise<string>;
  updateOpen(p: string): Promise<any>;
  onUpdateProgress(cb: (p: { received: number; total: number; percent: number; done: boolean; host?: string; speed?: number }) => void): () => void;
  update: {
    list(): Promise<UpdateRelease[]>;
    openExternal(url: string): Promise<GeneralResult>;
    launchUpdater(channel: 'stable' | 'beta' | '', version?: string): Promise<GeneralResult & { code?: string; phase?: string; required?: number }>;
    onRestartCheck(check: () => string | null): () => void;
    protectionStatus(): Promise<{ downloadFree?: number; hasTasks: boolean; dataRoot: string; result: { phase: string; detail: string; version: string } | null }>;
    onProtectionProgress(cb: (state: UpdateTransfer & { bytes: number; total: number }) => void): () => void;
    downloadPortable(): Promise<{ ok: boolean; file?: string; sha256?: string; code?: string }>;
    cancelPortable(): Promise<boolean>;
    portableStatus(): Promise<PortableTransfer>;
    onPortableProgress(cb: (state: PortableTransfer) => void): () => void;
  };

  // models / deps / folders
  depInstall(group: string): Promise<GeneralResult>;
  modelDownload(id: string, channel?: string, termsAccepted?: boolean): Promise<GeneralResult>;
  modelCancel(id: string): Promise<GeneralResult>;
  modelPause(id: string): Promise<GeneralResult>;
  modelDelete(id: string): Promise<GeneralResult>;
  setFolderWatch(dir: string, enabled: boolean): Promise<GeneralResult>;
  onFolderWatch(cb: (p: any) => void): () => void;
  onModelProgress(cb: (p: any) => void): () => void;

  // presets
  presets: {
    list(): Promise<PresetListResult>;
    save(name: string, mode: EngineMode, params: any): Promise<GeneralResult>;
    delete(name: string): Promise<GeneralResult>;
    lastUsed(name: string): Promise<GeneralResult>;
    reorder(name: string, delta: number): Promise<GeneralResult>;
    reorderTo(name: string, index: number): Promise<GeneralResult>;
    restore(): Promise<GeneralResult>;
    /** 把某个模型绑定到某个预设；name 传空 = 解绑、回到内置默认。 */
    setModelPreset(key: string, name: string): Promise<GeneralResult & { model_preset?: Record<string, string> }>;
  };

  /* 用户元数据（名字/作者/来源/标签/分类/排序/顶置）。
     ★ 独立表的原因：资源中心四页的数据每次刷新都会重算，用户改的东西写进那些结构里会丢。
     键是 "<kind>:<id>"；清空某字段（传空串/空数组）= 回到原始值。 */
  usermeta: {
    list(): Promise<UserMetaListResult>;
    set(kind: UserMetaKind, id: string, patch: UserMetaItem): Promise<GeneralResult & { item?: UserMetaItem }>;
    remove(kind: UserMetaKind, id: string): Promise<GeneralResult>;
    reorder(kind: UserMetaKind, ids: string[]): Promise<GeneralResult>;
    pin(kind: UserMetaKind, id: string, pinned: boolean): Promise<GeneralResult>;
  };

  // plugins
  plugins: {
    list(): Promise<PluginInfo[]>;
    setEnabled(id: string, enabled: boolean): Promise<GeneralResult>;
    rollback(id: string, version: string): Promise<GeneralResult & { version?: string; code?: string }>;
    uninstall(id: string, opts?: { keepSettings?: boolean }): Promise<GeneralResult & { trashedTo?: string }>;
    invoke(id: string, cmd: string, payload: any): Promise<any>;
    getUi(id: string): Promise<{ ok: boolean; id?: string; name?: string; code?: string; error?: string }>;
    rescan(): Promise<PluginInfo[]>;
    catalog(channel: 'stable' | 'beta'): Promise<GeneralResult & { plugins?: unknown[]; channel: string; url: string; stale?: boolean; fetchedAt?: number }>;
    installFromPlatform(slug: string, version: string, expectedId?: string): Promise<GeneralResult & { token?: string; taskId?: string; sourceHost?: string }>;
    cancelInstall(token: string): Promise<boolean>;
    importZip(): Promise<GeneralResult & { token?: string }>;
    confirmInstall(token: string, overwrite: boolean, allowDowngrade?: boolean): Promise<GeneralResult & { id?: string }>;
    onState(cb: (state: { id: string; status: string; error?: string }) => void): () => void;
    openDocs(): Promise<void>;
    openDir(): Promise<void>;
    onUi(cb: (p: any) => void): () => void;
    onLog(cb: (p: any) => void): () => void;
    onScript(cb: (p: any) => void): () => void;
  };

  // dynamic wallpaper
  wallpaper: {
    defaults(): Promise<{ ok: boolean; files: string[] }>;
    list(): Promise<WallpaperListResult>;
    download(url: string, name: string): Promise<WallpaperDownloadResult>;
    addLocal(path: string): Promise<WallpaperDownloadResult>;
    onAddLocalProgress(cb: (p: { progress: number; path?: string }) => void): () => void;
    removeLocal(name: string): Promise<{ ok: boolean; error?: string }>;
    searchWallhaven(query: string, page?: number): Promise<{ ok: boolean; list?: any[]; page?: number; last?: number; source?: string; warning?: string; error?: string }>;
    downloadUrl(url: string, name?: string): Promise<{ ok: boolean; path?: string; name?: string; kind?: 'image' | 'video'; size?: number; error?: string }>;
    scanFolder(dir: string): Promise<{ ok: boolean; list?: any[]; error?: string }>;
  };

  // local Wallpaper Engine source (webwallgl)
  wallpaperEngine: {
    detect(): Promise<{ installed: boolean; installDir: string; libraries: string[] }>;
    inventory(force?: boolean): Promise<{ ok: boolean; items: any[]; installed: boolean; installDir: string; error: string }>;
    view(id: string): Promise<{ ok: boolean; url?: string; item?: any; error?: string }>;
    openFolder(): Promise<{ ok: boolean }>;
  };

  // optional rust core
  rustStatus(): Promise<RustStatusResult>;
  rustInvoke(cmd: string, args?: string[]): Promise<RustInvokeResult>;

  // sqlite persistence service
  dbStatus(): Promise<DbStatusResult>;
  dbKvGet(key: string): Promise<any>;
  dbKvSet(key: string, value: any): Promise<boolean>;
  dbSongsList(): Promise<DbSongItem[]>;
  dbSongsPage?(offset: number, revision?: number): Promise<
    { stale: true } | { stale?: false; rows: DbSongItem[]; revision: number; next: number; more: boolean }
  >;
  dbSongGet?(id: string): Promise<DbSongItem | null>;
  dbSongsPut(item: DbSongItem, backfill?: boolean): Promise<boolean>;
  dbSongsDelete(id: string): Promise<boolean>;
  dbPlaylistsList(): Promise<any[]>;
  dbPlaylistsPut(item: any): Promise<boolean>;
  dbPlaylistsDelete(id: string): Promise<boolean>;
  /** 云同步：把下发的曲目落盘到独立目录（<userData>/fufumidi/cloud-songs） */
  dbCloudSongPut(name: string, bytes: number[] | Uint8Array): Promise<boolean>;
  dbCloudSongDir(): Promise<string>;

  // app events
  notify(ev: string, payload: any): void;
  openEditGuide(): Promise<GeneralResult>;

  /** 歌声工程文件（`.fufu` 自包含包） */
  project: {
    save(payload: ProjectSaveRequest): Promise<ProjectSaveResult>;
    open(): Promise<ProjectOpenResult>;
    /** 导入 OpenUtau `.ustx`（引擎转换为 project.json 形态） */
    importUstx(): Promise<UstxImportResult>;
    /** 导出 OpenUtau `.ustx`（伴奏由主进程读盘拷贝，字节不过 IPC） */
    exportUstx(payload: UstxExportRequest): Promise<UstxExportResult>;
    /** 分轨导出：伴奏源文件主进程直拷（字节不过 IPC） */
    copyAsset(payload: { src: string; dest: string }): Promise<{ ok: boolean; savedTo?: string; error?: string }>;
    /** P0-2 自动保存草稿：写数据根 temp/autosave/，返回落盘路径与时间戳 */
    autosaveWrite(payload: { docId: string; model: any; meta?: any }): Promise<{ ok: boolean; path?: string; ts?: number; bytes?: number; error?: string }>;
    autosaveList(): Promise<Array<{ docId: string; id: string; ts: number; meta: any; bytes: number; path: string }>>;
    autosaveHistory(docId: string): Promise<Array<{ name: string; ts: number; meta: any }>>;
    autosaveRead(docId: string, name?: string): Promise<{ ok: boolean; docId?: string; ts?: number; meta?: any; data?: any; path?: string; error?: string }>;
    autosaveClear(docId: string): Promise<{ ok: boolean; removed?: boolean }>;
  };
}

export interface StorageMaintenance {
  ok:boolean;
  code?:string;
  intervalDays:number;
  keepDays:number;
  running:boolean;
  last:{at:number;bytes:number;files:number;skipped:number;freeBeforeBytes?:number;freeAfterBytes?:number}|null;
}
