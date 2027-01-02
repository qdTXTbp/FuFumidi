# 与原仓库的改动对比说明

本文档按版本记录 FuFumidi 的主要改动。早期重构记录保留在文末。可在 [GitHub Releases](https://github.com/qdTXTbp/FuFumidi/releases) 下载已发布的版本，或查阅[历史发布说明](https://github.com/qdTXTbp/FuFumidi/tree/v7.8.2/scripts)。

---

## 7.9.4

- **ACE Music V1 Flash 0.4.4 国内下载源**　0.4.4 命令行三平台归档上传至 CNB 自建模型仓库（`FuFuCloud-mirror/Models@model-packs-v1`），应用内安装默认首选 CNB 并固定 SHA-256 校验，GitHub 官方源仅作“国外 / GitHub”选项与兜底。
- **音游剧院开场预绘（PR #58）**　倒计时前预绘剧院开场，减少首段长帧；支持失焦暂停、退出与取消。
- **长曲五线谱与总谱修复（PR #62，已随 7.9.2 合入）**　分段末行两端对齐、总谱收起空声部并保留乐器名、分页预览默认适宽。
- **Kachina 更新器验证版**　用于验证 7.9.3 → 7.9.4 的应用内在线更新、元数据验签、曲库备份、启动确认与失败回滚。本版需要完整更新。

## 7.9.3

- **应用内更新改用 Kachina**　更新前对元数据做 Ed25519 验签并备份将被替换的程序文件与曲库，替换后自动重启新版本等待启动确认；启动失败、超时或提前退出会自动还原程序与曲库并重启旧版本，坏版本不再重复安装。
- **更新器自愈与界面**　启动及发起更新前自动把安装目录的更新器同步为随包当前版本（旧版事务更新升级上来的安装也会替换）；安装/更新界面统一为 Mochi Mono 字体与透明底标识，确认阶段忽略关窗请求。
- 包含 7.9.2 全部改进（作曲精度选择、CNB 镜像与原生引擎下载、下载进度与长篇五线谱排版等）。本版需要完整更新。

## 7.9.2

- 修复单文件下载已传输数据仍显示 0% 的问题，重试时保留进度。新增 ACE Music V1 Flash、Dettato.cpp 和 Tsumugi 的 CNB 镜像，保留官方源和完整性校验。
- 资源中心支持直接下载 Dettato.cpp 原生引擎。优化 ACE 安装校验、代理与直连选择及断点续传。
- 修复长篇五线谱和总谱分段短行、预览缩小问题。总谱默认收起空声部并标注保留的乐器名称。

## 7.9.1

- **作曲组件安装**　修复部分网络下安装 ACE Music 组件在 0% 失败并提示「无法获取命令行校验文件…(ETIMEDOUT)」：命令行校验文件改为多源并发获取（直连 GitHub、加速镜像与 GitHub API 摘要互为备份），取不到校验值时也会先下载安装包再用可用源补取校验；不会留下未验证的安装包。
- **版本固定**　ACE Music 命令行默认固定拉取 0.4.4，不再跟随上游最新版本，避免上游发版后安装失败或行为漂移（需要时可用环境变量 `FUFUMIDI_ACE_CLI_VERSION` 显式指定）。

## 7.9.0

- **本机作曲**　新增「创作 → 作曲」页面，接入本机 ACE Music V1 Flash：用文字描述与歌词生成整首歌曲，时长可自动，支持 BPM、调号、拍号、语言、种子与先写乐谱。
- **作曲台**　提供示例库、灵感提示词、重编底稿、生成进度与实时试听、暂停/继续/停止和作品库管理；可导出 ABC、MIDI、MusicXML，生成完成后自动加入音频曲库。
- **安装与资源**　模型中心新增「作曲」页签与应用内一键安装（命令行 / Python 运行环境 / 模型），可选国内 ModelScope 或国外 Hugging Face 下载源，也支持校验并沿用本机已有安装。
- **创作助手与界面**　MCP 创作助手与 Dot 引导可导航并操作作曲页；作曲页按内容区宽度自适应排版，并补齐动效与统一弹窗。
- 包含 7.8.6 候选版全部改进（内置 Dettato 2.0.1、转录分段进度、原演奏/智能编排双版本、TransKun V2 Aug、下载校验与缺件修复等）。详见[7.9.0 更新说明](scripts/release-notes-v7.9.0.md) 与 [7.8.6 说明](scripts/release-notes-v7.8.6.md)。

## 7.8.6（开发分支）

- 内置 Dettato 2.0.1 并迁移旧转录配置。下载支持分卷校验和缺件修复。转录日志区分模型推理设备和解码、写出阶段。
- 新增 TransKun V2 Aug。转录默认保留原演奏和智能编排，在同一曲目内切换。校对可按局部、全曲或手动进行。
- 改进长曲换页、琴键手弹、简谱和吉他、贝斯指板谱。导出视频时任务中心和渲染页使用相同的百分比。
- 新手引导支持按目标继续实操。详见[本版说明](scripts/release-notes-v7.8.6.md)和[验证记录](docs/786-acceptance.md)。

## 7.8.3

以下为开发分支的变更，正式发布以 GitHub Releases 为准。

- **工程变更**　只读写新版 `.fufu` 工程。旧工程不兼容，请使用旧版另行导出需要的素材。
- **本地音乐**　新增音频曲库、独立的歌单和播放队列、歌词、封面与真实音频可视化。音频不参与云同步。关联 MIDI 后可对齐音符、谱面和音游。
- **播放与视频**　瀑布流支持鼠标弹奏和滑奏，石阶、回廊、光尾可选增强效果。创作的可视化模板新增乐谱滚动。画布及视频上限为 1080p 或对应竖屏。
- **音游**　统一六键演奏，增加可分步练习的演奏指南，改进长按、高密度反馈、节拍演出和分段复练。取消旧四键内容兼容入口。
- **制作与校对**　工作台与创作页优化菜单、拖动、键盘和撤销。调教支持本机 DiffSinger 数据质检、断点续训、推理验证与对照试听。
- **新手引导**　提供 7 章界面导览、搜索和断点续看。中文工坊有 26 节课。主窗口关闭时默认询问，可选择记住托盘或退出操作。

[7.8.3 使用与升级说明](scripts/release-notes-v7.8.3.md)

## 7.8.2

- **Dot 智能助手**　在钢琴卷帘选中音符，可预览移调、力度等修改。确认时复核工程和选区，应用后可撤销。
- **本机 MCP**　默认关闭，可选仅工程概览、仅任务、只读访问和完整控制。完整控制经明确授权后可直接使用 23 个工具，涵盖工程读取、编辑、播放、曲库、可操作控件和任务管理。关闭或切换范围会断开原连接。参见[接入指南](docs/AI-ACCESS.md)。
- **DiffSinger**　新增 11 位可按需安装的原创歌手，合计 19 位原创歌手和 160 个角色包。改进声库结构检查、配套声码器识别与旧导入包匹配。
- **RVC**　新增 1,265 组米哈游作品的社区音色，按作品、角色和语种查找，安装时校验权重与索引。修复部分环境中视觉组件冲突导致 HuBERT 加载失败的问题。参见[音色清单和授权说明](docs/rvc-catalog-782.md)。
- **下载与存储**　改进资源下载和更新的线路选择与中断续传。安装后释放临时包，空闲时按保留期限清理指定缓存、旧日志和临时文件。停止在渲染时递归删除旧的 UTAU 缓存目录。

详见[7.8.2 更新说明](scripts/release-notes-v7.8.2.md)。升级前请备份工程、草稿、个人声库和原始音频。

## 7.8.1

- **编辑与编排**　工作台保留编辑、分析、调教、翻唱、台词合成五个标签。「编辑」默认打开大钢琴卷帘。顶栏可直接切换编排、展开工程栏或保存。旧编排链接会打开对应时间线。
- **调教工作区**　从工作台直接打开「调教」即显示大钢琴卷帘，无需先进入工作模式。工具和音符属性可按需展开。
- **音符编辑**　修正选中音符后属性面板的显示，以及卷帘滚动和重绘问题。
- **选曲封面**　用 20 种纯色与 5 类同色纹样替换默认场景插画，唱片和大图保持一致。长歌名与作者分行，保留自选封面。
- **演奏**　在「谱面外观」切换垂直和扩散模式。下落音符默认隐藏键名，可在「详细设置」开启。更新选曲、按下、长按、松键和结算动效与音效，支持减弱动效。
- **调教与翻唱**　修正部分 DiffSinger 声库的读音和声库识别，低音过弱时给出提示。「设置 → GPU」可在线安装或修复 RVC 推理包，也支持 CPU。可在任务中心查看进度、取消。
- **创作与播放**　修正切换转录模式时的队列与旧结果残留、分离音频尾部截断、音频倍速和第一轨音色选择。
- **升级**　从 7.8.0 候选版升级使用完整更新包，差分更新仍以文件匹配的 7.7.2 正式版为基准。请先备份工程和声库。参见[完整更新说明](https://github.com/qdTXTbp/FuFumidi/blob/v7.8.2/scripts/release-notes-v7.8.1.md)，其中也列出了自 7.7.2 以来的变化。

## 7.8.0

- **升级注意**　调教只保留 DiffSinger，旧模型及绑定不再兼容。旧调教工程只读入基础词谱，原文件保留。请备份后重新选择歌手、渲染并另存。差分更新仅面向文件匹配的 7.7.2 正式版，详见[升级说明](https://github.com/qdTXTbp/FuFumidi/blob/v7.8.2/scripts/release-notes-v7.8.0.md)。
- **工作台**　工作模式保留紧凑播放控制。歌词页并入编辑器，支持逐字对齐、全屏校时和所选歌词送到新歌声轨。编排与校对分步切换，支持片段跨轨移动、和弦轨、原音对照和局部重算。
- **转录和识谱**　通用识别、钢琴专用和音频处理各自提供模型与参数。修正 MuScriptor 导出偏移与 MIROS 精度回退，提供鼓轨复核。相近乐器、弱音和密集鼓点仍需人工校对。图片与 PDF 可选页、预处理、逐行识别和校对。
- **歌声**　按乐句编辑与试听，支持原始分轨和成品 WAV。资源中心提供 [8 个原创歌手与 160 个角色包](docs/diffsinger-resources-7.8.md)的直装入口。角色包限非商业二创，禁止再分发，发布视频须注明模型训练者。
- **翻唱与台词**　RVC 支持分段转换、对照与混音。新增 GPT-SoVITS 台词合成页，支持逐句重做与插入编排。[资源目录](docs/voice-sources-7.8.md)列出 13 套 GPT-SoVITS 权重、111 套 RVC 角色权重与索引及其他来源。请逐项核对授权。目录数量不代表全部通过实测。安装包不含这些权重、参考录音和用户私人音频。
- **音游**　四键和六键制谱优先保留主旋律起音。分开听音校准与画面试打，精修选曲、判定和结算反馈，支持减弱动效。重制击键和工具提示音，修复测试日志流关闭时的 EPIPE 弹窗。

## 7.7.2

新增创作流程、分轨交付、格式转换和六键演奏。修复 MusicXML 导入、长谱分页、壁纸材质和测试进程日志管道异常。内置 150 首 MIDI，另见[更新和实测记录](https://github.com/qdTXTbp/FuFumidi/blob/v7.8.2/docs/UPDATE-7.7.2.md)。

## 早期重构记录

以下是 `monologue82/FuFumidi` 分支相对 `qdTXTbp/FuFumidi` 的早期实现记录。当前声库目录和工程兼容范围见上方 7.8.0。

## 0. DiffSinger 模块化集成（可选 AI 歌声合成）

- **完全可选模块**：`settings.diffsinger_enabled` 默认关闭；未启用时零下载、零磁盘占用，应用行为与原先一致。
- **启用后才按需下载组件**（`main/diffsinger.js` → `diffsinger:installRuntime`）：
  1. Python 推理依赖 `onnxruntime` / `pyyaml`（pip 安装，按 `download_source` 偏好选择官方源/清华镜像，失败自动换源，流式日志）；
  2. 通用声码器 NSF-HiFiGAN onnx（openvpi 社区声码器 Release，多源加速 + 断点续传 + 停滞看门狗，约 55 MB）。
- **不克隆 openvpi/DiffSinger 官方仓库**：推理直接加载声库自带的 ONNX 模型（acoustic + vocoder），官方仓库是训练框架，引入它只会拖入数百 MB 的 torch 训练依赖。
- **声库管理**：本地导入 zip / OpenUTAU 依赖包（.oudep，安装为通用声码器）；公开声库注册表一键下载（收录作者公开仓库条目，多源 + 进度 + 取消）。声库落在 `<数据根目录>/diffsinger-voicebanks/`。
- **引擎** `engine/engine_diffsinger.py`（ONNX 推理）：歌词查声库词典成音素 → 音素时长分配 → 帧级音高曲线（直线 + 颤音/音分偏移，不经 variance 改写，用户画什么就是什么）→ acoustic ONNX → NSF-HiFiGAN → 零依赖 WAV 写出。ONNX 输入按名字聚类自适应（跨声库兼容），未知音素/缺词典/缺声码器均给出明确中文指引。
- **调教工作台**（`frontend/src/views/ViewDiffSinger.vue` + `stores/diffsinger.ts`）：**直接从已有音乐库选择 MIDI 曲目** → 解析全部非鼓轨 → 选旋律轨（默认音符最多）→ 一键导入为基底音符序列，逐音符编辑歌词/音高/时长/颤音 → 渲染 → 试听/导出 WAV。
- 新增端到端冒烟测试 `engine/tests/test_diffsinger_smoke.py`（假声库 + 假 ONNX 模型跑通 deps/inspect/render/错误指引）。

---

## 1. 前端整体重构（Vue 3 + Vite，渐进式）

原仓库为单文件 `renderer/FuFumidi.html`（约 800KB 内联 JS/CSS），维护成本高。现采用**渐进式重构**：核心音频/MIDI 逻辑保留模块化，UI 层拆分为 Vue 3 组件，构建产物输出到 `renderer/dist`；`main.js` 加载新版 Vue 界面。旧版单文件界面已彻底移除（删除 `renderer/FuFumidi.html` 与 `edit-guide.html`），构建前需先执行 `cd frontend && npm run build` 生成界面。

### 新增前端目录结构
```
frontend/
├── src/
│   ├── main.js / App.vue / styles.css      # 应用壳 + MiniMax 设计系统样式
│   ├── store.js                             # 全局响应式状态（歌单/播放/混音/视图）
│   ├── audio.js                             # Web Audio 单例（Synth + Player）
│   ├── core/                                # 从原仓库抽取的模块化核心
│   │   ├── midi.js                          # MIDI 解析 / 编码 / 歌曲模型
│   │   ├── synth.js                         # Web Audio 合成引擎（多音色）
│   │   ├── player.js                        # 基于 tick 的精确调度播放器
│   │   ├── util.js / analysis.js / score.js / i18n.js
│   ├── components/                          # Icon / TopBar / SideBar / PlayerBar / PianoRoll / EditorCanvas
│   └── views/                               # 各功能视图
│       ├── ViewHome / ViewPlay / ViewLyrics / ViewAnalyze
│       ├── ViewViz / ViewScore / ViewConvert / ViewTranscribe / ViewEdit
│       └── ViewPlaceholder                  # 未迁移视图占位
```

### 视图迁移状态（9 个视图全部完成）
| 视图 | 状态 |
|---|---|
| 首页 / 演奏 / 歌词 / 分析 / 可视化 / 乐谱 / 转换 | ✅ 已迁移 |
| 转录（音频→MIDI） | ✅ 已迁移（三种引擎全部实测跑通） |
| 编辑（钢琴卷帘） | ✅ 已迁移 + 增强 |

---

## 2. 编辑器增强（EditorCanvas / ViewEdit）

钢琴卷帘编辑器完整迁移并新增多项原仓库核心编辑能力：

- **三种工具**：选择（V）/ 画笔（B）/ 橡皮（E）；吸附网格（关~1/32 拍）；轨道切换
- **撤销/重做栈**：深拷贝快照（含音符 + CC 数据）
- **操作**：删除、量化、移调（±1/±8 半音）、复制/粘贴到播放头/克隆、力度渐强/渐弱、同音高批量选择
- **音符边缘拉伸**：右/左边缘拖拽改长度，吸附对齐
- **力度曲线编辑器**：弹窗绘制力度包络应用到选区，连续插值画线
- **列表编辑器**：选中音符表格化精确编辑（起点/终点/音高/力度），支持大选区（实测 4869 行）
- **CC 泳道**：独立泳道绘制 CC 自动化曲线（CC1/7/10/11/64 可选），拖拽绘制控制点
- **踏板快捷添加/删除**：选区/整轨起止添加 CC64 延音
- **鼓组编辑器**：打击乐网格（29 鼓件 × 8 小节），点击添加/删除鼓点、轨道切换、清除
- **迷你图导航 + 缩放控制**、属性检查器、快捷键（Ctrl+Z/Y/A/C/V、Del、B/V/E 切工具、Ctrl+S 导出）
- **导出 MIDI**：桌面端 `saveBinary` 原生对话框 / 浏览器下载

---

## 3. Bug 修复

### 3.1 歌词视图（ViewLyrics）
- **编辑误改其他行**：`collectLyrics` 携带事件引用 `ev`，保存直接操作原事件
- **副歌重复行被去重**：改为 `(tick, text)` 组合键精确去重
- **时间码浮点溢出**：先取整总毫秒再拆分（修复 `00:04.1000` 异常）
- **日文 LRC 乱码**：`readAsArrayBuffer` + 编码自动检测（先严格 UTF-8，失败回退 Shift-JIS）

### 3.2 全局交互
- **进度条无法拖动**：`PlayerBar` 引入拖动状态，避免 rAF 循环覆盖用户拖动值
- **页面跳转/刷新丢失**：视图切换同步 URL hash（`#/view`）+ `hashchange` 监听 + 启动恢复
- **上传 MIDI 刷新消失**：IndexedDB 持久化原始 MIDI 字节，启动 `restoreSongs()` 恢复歌单，选中时懒加载解析
- **音频渲染卡 70%**：`ViewConvert` 重构为分桶离线渲染（每 10 秒一桶 OfflineAudioContext + overlap-add 合成），并修复音量双重增益

### 3.3 编辑器显示
- **音域显示错误**：`computeRange()` 按曲目内容自动定位音域（原先固定 midi 60 导致高音音符不可编辑）
- **`pxPerTick` 误用**：修正 `song.value` → `song()`（非 480 tpb 曲目坐标错乱）
- **轨道下拉音符数不刷新**：改绑 `state.tracks[i].noteCount`（编辑后实时刷新）
- **网格线显示异常**：垂直网格改为按「拍」绘制（与吸附粒度解耦）+ 小节线过密跳过 + 新增水平音高轨道线

---

## 4. 转录引擎修复（三种模式全部验证跑通）

在 Python 3.13 / RTX 5060（Blackwell）环境实测，修复两个关键引擎 bug：

### 4.1 钢琴专用模式全 0 音符（engine_pt.py）
- **现象**：`--mode piano` 转录完成但输出 0 音符
- **根因**：GPU 推理使用 `torch.autocast(cuda)` 混合精度，在 RTX 50 系（Blackwell）上输出全 0
- **修复**：移除 autocast，GPU 推理直接用 fp32（`inference_mode` 保留）
- **结果**：真实歌曲转录 130 音符

### 4.2 人声分离模式崩溃（engine_separate.py）
- **现象**：demucs 分离报 `_PassThrough has no attribute 'format_interval'`
- **根因**：`_neutralize_tqdm` 补丁类缺少 `format_interval/format_sizeof/update/close` 等旧 tqdm API；demucs 4.1.0 优先从 HuggingFace 下载模型
- **修复**：补全 `_PassThrough` 兼容方法 + 设置 `HF_HUB_OFFLINE=1` 强制使用本地 `demucs/remote/` 权重
- **结果**：真实歌曲分离后转录 186 音符

### 4.3 引擎测试
- universal（basic-pitch）：真实歌曲 141 音符 ✅
- piano（piano-transcription + GPU）：130 音符 ✅
- separate（demucs htdemucs + GPU）：186 音符 ✅

---

## 5. 构建与配置

- **`electron-builder.yml` / `electron-builder.base.yml`**：`win.icon` 改为 `build/icon.png`（electron-builder 自动转 ICO）
- **`build/icon.png` / `frontend/src/assets/logo.png`**：替换为新的项目 Logo（460×460）
- **`.gitignore`**：新增 `resources/`（Python 运行时）、`models/`（转录模型）、`engine/__pycache__/`、`renderer/dist/`——大体积构建资源不入库，构建前按 README 准备
- **CI**：`build-installers.yml` 同步更新
- 前端构建：`cd frontend && npm install && npm run build`，产物输出到 `renderer/dist`

---

## 6. 依赖说明（转录引擎）

- **全局 Python 3.13**：`basic-pitch`（需 `--no-deps` 安装，Python 3.13 下旧 numpy 构建失败）+ `pretty_midi` + `mir_eval` + `resampy<0.4.3` + `scikit-learn`（librosa/onnxruntime/torch 已具备）
- **钢琴模型** `note_F1=0.9677_pedal_F1=0.9186.pth`（约 160MB）→ 放 `models/piano_transcription/`
- **demucs 权重** `955717e8-8726e21a.th`（约 80MB）→ 放 Python 环境 `site-packages/demucs/remote/`
- separate 模式建议使用**打包 Python 3.11 运行时**（依赖完整、无版本冲突）

---

## 7. 使用方法

```bash
# 前端构建
cd frontend && npm install && npm run build

# 桌面端运行（开发）
npm install
npm start

# 打包 Windows 安装包（需先准备 resources/：python 运行时、models、elevate.exe）
npm run dist:win
```

---

## 8. 与原仓库功能对齐（缺失功能全部补齐）

对原仓库 `FuFumidi.html` 逐功能盘点后，将新版尚未覆盖的功能全部补齐（后端 IPC 在 preload.js / main.js 中已预先就绪，本次完成前端 UI 接入）：

### 8.1 编辑器高级功能（ViewEdit / EditorCanvas）
- **智能伴奏**：按小节和弦分析自动生成「智能贝斯 + 智能分解和弦 + 智能铺底」3 轨（全量快照可撤销）
- **智能量化 + Groove**：网格（1/4~1/32）+ Funk/Jazz/Rock/Latin/自定义 Groove 模板 + 强度调节 +「提取选中为 Groove」
- **逻辑编辑器**：目标（全部/选中/当前轨）× 条件（力度/时值/音高）× 操作（力度±/固定/量化/移调/删除）批量规则
- **宏系统**：内置宏（清理工程/批量移调/力度标准化）+ 自定义命令宏（transpose/quantize/normalize/vel_*，localStorage 持久化）
- **Key Switch 映射**：C-2~C0（MIDI 0-24）技法命名 + Spitfire/VSL/EastWest 预设，卷帘橙色高亮显示
- **音频对齐工具**：载入原音频 → 卷帘底部波形绘制；选区/整轨「吸附起音」（±80ms 波形起音检测）；「试听」同步播放原音频
- **音色工具**：GM 音色下拉切换、应用到全部非鼓轨、按音域/名称智能选音色
- **批量操作**：和弦批量选择、删除短音（<80ms）、响度 ±10%
- **BPM 修改应用**：改写 tempo 事件（不影响音符 tick），重算时间映射
- **CC 进阶**：双 CC 泳道、手绘/直线/曲线三种绘制模式、CC 事件列表查看/删除
- **其他**：音阶吸附（新音符吸附调式）、撤销历史面板、编辑器内歌词添加（到选中音符）、全屏编辑、编辑功能说明弹窗、视频轨道嵌入（影视配乐对齐，右上角同步播放）
- **撤销快照升级**：`pushStateForTrack(-1)` 全量快照，智能伴奏/逻辑编辑器/宏等跨轨道操作可完整撤销

### 8.2 转换视图视频导出（ViewConvert）
- **视频 / 可视化导出**：canvas.captureStream + MediaRecorder 后台录制 → `video:transcode`（内置 ffmpeg）合成 MP4 + 音频
- 参数：画面比例（横屏/竖屏/字幕留白）、分辨率（720P~4K）、帧率（24/30/60）、质量/自定义码率、时长（15/30/60/整首）、自定义区间、背景色/背景图片、水印+透明度、歌词字幕、进度条/时间码开关
- 可视化内容：Synthesia 风格音符瀑布 + 频谱瀑布 + 波形示波器 + 实时和弦识别
- 音频渲染重构：提取 `renderAudioBuffer()` 供音频导出与视频导出复用

### 8.3 乐谱视图（ViewScore）
- **MusicXML 导入**：新增 `core/musicxml.js` 解析器（多 part/节拍/调号/装饰音）→ 编码为 MIDI 载入
- **PDF 导出**：`score:exportPdf`（printToPDF）；**分页预览**：SVG 栅格化 PNG 逐页展示
- **点击定位**：点击乐谱音符定位播放头并高亮对应钢琴卷帘音符

### 8.4 播放器（PlayerBar）
- **MIDI 硬件输出**：`navigator.requestMIDIAccess` 选首个输出设备，播放时同步发送 NoteOn/NoteOff（新增 `core/midiout.js`，`player.onNote/onStop` 旁听回调），停止时 All Notes Off 防卡音
- **BPM 输入**：与速度倍率双向联动（BPM = 原速 × tempo）
- **混音台弹窗**：轨道音量/声像/独奏/静音（复用 `state.tracks` + store 方法）

### 8.5 歌词视图（ViewLyrics）
- **批量替换**：查找/替换遍历全部 lyric 事件
- **编辑器内添加歌词**：编辑视图「添加歌词」为选中音符写入 lyric 事件（本视图提供入口提示）

### 8.6 全局系统（App / TopBar / 新组件）
- **设置面板**（`SettingsPanel.vue`）：外观（主题/强调色/字号/密度/语言）、引擎（Python 路径/默认模式/模型清单/依赖检查补全/诊断导出）、功能（输出目录/命名规则/监视文件夹/引导重置/MIDI 文件关联）、快捷键、插件（启用开关/重扫描/日志）
- **完整性检验**：启动后台检查 + 设置面板警告条 + 一键修复（`integrity:check/repair`）
- **主题库**（`ThemeLibrary.vue`）：10 个内置主题 + 图片提取主色生成自定义主题，即时换肤持久化（`core/theme.js`）
- **命令面板**（`CommandPalette.vue`）：Ctrl+K 搜索执行视图/导入/设置等命令
- **新手引导**（`GuideOverlay.vue`）：首次启动弹 3 场景实操引导（转录/编辑/乐谱），可跳过/重置
- **i18n 响应式**：语言切换即时刷新外壳文案
