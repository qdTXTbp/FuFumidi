# FuFumidi

<p align="center">
  <img src="docs/assets/logo.png" alt="FuFumidi 项目 Logo" width="260" />
</p>

<p align="center"><a href="README.md">English</a> | <strong>中文</strong> | <a href="README-JA.md">日本語</a></p>

**[7.9.4 更新说明](scripts/release-notes-v7.9.4.md)** · ACE Music V1 Flash 0.4.4 命令行改为 CNB 自建仓优先下载，合入音游剧院开场预绘与长曲五线谱/总谱修复；本版用于验证 Kachina 应用内更新器。更新前请备份工程和素材，普通音频只在本机管理。

**[7.8.5 更新说明](scripts/release-notes-v7.8.5.md)** · 普通音频只在本机管理。新版 `.fufu` 与旧工程不兼容，更新前请备份工程和素材。

[项目简介](#项目简介) | [功能特性](#功能特性) | [转录引擎](#转录引擎) | [歌声与台词](#调教翻唱和台词合成) | [编辑器](#编辑器) | [播放与可视化](#播放与可视化) | [分析](#分析) | [乐谱](#乐谱) | [转换与视频导出](#转换与视频导出) | [影视配乐](#影视配乐) | [离线运行](#离线运行) | [架构](#架构) | [目录结构](#目录结构) | [快速开始](#快速开始) | [构建与打包](#构建与打包) | [测试](#测试) | [插件](#插件) | [持续集成](#持续集成) | [致谢](#致谢) | [许可](#许可) | [Star History](#star-history)

---

## 项目简介

FuFumidi 是一款 MIDI 桌面工作站。你可以从录音转录、导入 MIDI 或识谱开始，在同一工程里编辑音符、调教歌声、编排声部，最后导出乐谱、音频或可视化视频。

**下载 Windows 版**　[GitHub 正式版](https://github.com/qdTXTbp/FuFumidi/releases/latest) · [CNB 镜像](https://cnb.cool/FuFuCloud-mirror/FuFuMIDI/-/releases)

[便携版在线安装器（第三方项目）](https://github.com/monologue82/FuInstaller)

### FuFumidi 7.8.3

本节为开发预览。请在 GitHub Releases 查看当前正式版。

- **两种曲库**　「音乐」可切换 MIDI 和音频曲库。切换浏览不中断播放。用「MIDI 联动」选择配对、试听偏移、添加锚点，在录音上同步显示音符、乐谱或六键谱面。
- **演奏和渲染**　瀑布流支持在琴键上点击和滑奏。石阶、回廊与光尾可选增强风格。在「创作 → 渲染 → 可视化模板」选「乐谱滚动」制作视频。
- **调教**　在「歌手与训练 → 本机制库」检查授权歌唱干声与标注，训练或微调 DiffSinger，验证推理并比较声库。
- **操作引导**　按 `F1` 搜索功能，按章重播或从上次的步骤继续。关闭主窗口时默认每次询问，可记住最小化到托盘或退出的选择。

### FuFumidi 7.8.2

- **选区预览**　在钢琴卷帘选中音符，打开 Dot 智能助手，试试「选区升两个半音」。预览会列出受影响的音符和轨道，确认后可按 `Ctrl+Z` 撤销。
- **本机 MCP**　默认关闭。在「设置 → AI 接入 → MCP 客户端」可先选只读。明确授权完整控制后，客户端可使用 23 个工具，直接编辑、播放、保存和管理任务，无需逐项授权。文件选择和许可确认仍由你完成。详见[接入指南](docs/AI-ACCESS.md)。
- **歌声与翻唱**　按需安装 11 位新增 DiffSinger 原创歌手和 1,265 组米哈游作品的社区 RVC 音色。不同语种分开计数。修复部分环境中视觉组件冲突导致 HuBERT 加载失败的问题。
- **下载与存储**　改进下载和更新的线路选择与中断续传。安装后清理临时包，空闲时定期回收过期缓存、日志和临时文件，保留工程、草稿和导出成品。

### FuFumidi 7.8.1

- **调教工作区**　打开「调教」即显示大钢琴卷帘，无需先切换工作模式。按需展开工具和音符属性。修正了选中音符后属性面板的显示、卷帘滚动和重绘。
- **转录和识谱**　按素材选择通用识别、钢琴专用或音频处理，分段对照原音，按需复核鼓点。图片和 PDF 可选页、逐行识别和校对。
- **编辑和编排**　「工作台 → 编辑」默认打开大钢琴卷帘。顶栏可在「钢琴卷帘」和「编排」之间切换，点「工程」展开工程栏，点保存图标保存。歌词轨可按选区校时并送到调教。在编排的「时间线」跨轨移动片段，切到「校对」检查细节。双击可编辑的 MIDI 片段回到卷帘。
- **调教、翻唱和台词合成**　调教只保留 DiffSinger。用词谱合成歌声、用 RVC 转换录好的人声，或在「台词合成」用本机 GPT-SoVITS 分句配音。[声库清单](docs/diffsinger-resources-7.8.md)和[语音与翻唱资源](docs/voice-sources-7.8.md)列明获取方式及使用限制。
- **音游**　按 `Ctrl+9` 打开[音游](docs/RHYTHM.md)，从 150 首内置 MIDI 或已有歌单选曲。六键 `A S D J K L` 自动谱面优先保留主旋律起音。切曲时唱片和高光随选中曲目切换，击键和结算有独立反馈。界面跟随工作台主题，可开启「减弱动效」。

### 安装与升级

Windows x64 首次安装请选择 `FuFumidi-Setup-7.9.4.exe`。便携版 `FuFumidi-7.9.4-win-x64-unpacked.zip` 请完整解压到新目录。以发布页显示的版本为准，可用同版 `SHA256SUMS.txt` 核对文件。

升级前请备份工程、草稿、个人声库和原始音频。在「设置 → 更新」检查升级，由随包更新器校验签名、替换文件并等待新版本启动确认，失败会自动回滚程序与曲库。若无法使用应用内更新，请选完整安装器。

### 使用指南

**从空白工程开始**　首页选择「新建工程」，添加 MIDI、鼓组、伴奏和录音轨。可先保存为新版 `.fufu`，再绑定素材。旧工程请在旧版中另行导出素材。工作台五个页签均可开启「工作模式」，收起侧栏和底部播放栏，保留顶部的播放、停止和进度控制。点「退出工作模式」或在输入框和弹窗外按 `Esc` 返回。

**给旋律填词**　在「工作台 → 编辑」展开歌词轨。拖动边缘调整高度，或全屏校时。勾选带时间的歌词行或选择音符，指定旋律后点「送到调教」。新歌声轨可撤销，原歌词和已有轨道保留。选好歌手再试听。要把伴奏一起导出，勾选「混入工程 MIDI」。

**校准音游**　在音游设置里打开「延迟校准」。先点「听音校准」，听重音按键，完成粗测和慢、快两轮复测。再点「画面试打」，微调画面偏移，使音符在重音时到线。输入补偿和画面偏移分开调整，点「完成并保存」为当前设备保存。

**先试一首曲子**　按 `F1` 打开引导，选择「音乐工坊」，保存[《晨光》双轨练习曲](docs/Morning.mid)，再从曲库导入。双击播放，切换卷帘和乐谱，观察同一小节的旋律与低音。进入实操后再按 `F1` 可返回原课。也可以下载[离线说明书](docs/FuFumidi-manual.html)在浏览器中打开，或阅读[全部 26 节课程](docs/FuFumidi-course.md)。公开版采用文字教学，保留四拍试听和练习，不附讲解录音。

| 想做什么 | 从这里开始 |
| --- | --- |
| 连播时只保留喜欢的曲目 | 自动切歌共用一个临时标签，双击保留。点击「＋」选曲，在「全部标签」中搜索曲名或分组。右键可以固定、分组或批量关闭。关闭标签会保留曲库文件。 |
| 比较两次调教的效果 | 在调教页选择乐句，试听参考音或声库，检查音素、长音与衔接。局部重算后用 A/B 对比，按句取舍。 |
| 给不同段落换音色 | 在翻唱页选定起点，先试听最多 15 秒，再按波形选区设置主唱、合唱电平和移调。另存 `.fufucover` 草稿，移动音频后可重新关联。音频和模型另行保留。确认接缝后导出干声、伴奏和混音。 |
| 制作演奏视频 | 试用石阶（创意 **音跃Animato**）、光尾（创意 **Maple-Kaede**）、瀑布流或仪表盘。先检查密集段与变速位置，再导出视频。 |
| 批量转录或从文字生成 MIDI | 在「设置 → AI 接入」按[接入指南](docs/AI-ACCESS.md)配置。可暂停批次、单项重试。已收到的结果在本次会话中可重新校验。 |
| 换一套快捷键 | 在设置里搜索动作或组合键。可录制、解绑、恢复默认，冲突时会提示。系统全局热键单独启用。 |

默认按键为 `Ctrl+T` 选曲、`Ctrl+W` 关闭、`Ctrl+Shift+T` 恢复、`Ctrl+Tab` 向后切换、`Ctrl+Shift+Tab` 向前切换。`Ctrl+K` 打开命令面板。

**转录与交谱**　内置 Dettato 2.0.1 支持离线转录。旧队列开始前请先确认模型。转换页可将旋律声部导出为 MusicXML 总谱，包含歌词、速度变化、调号与拍号。鼓轨和标记不写入总谱。

**显卡加速**　NVIDIA 可选 CUDA，兼容的 AMD 和 Intel 设备分别可选 ROCm 和 XPU。DirectML 只加速支持它的 ONNX 模型，Dettato 使用 PyTorch。请看[安装与验证步骤](docs/gpu.md)和[增强包下载页](https://github.com/qdTXTbp/FuFumidi/releases/tag/gpu-v2)。驱动、型号和模型都会影响可用性，请核对任务实际使用的后端。Piano CRNN ONNX 使用 CPU。增强包只增加运行组件，主程序请通过「设置 → 更新」升级。

**哪些内容会离开电脑？**　内置转录引擎和编辑器可在本地使用。可选模型下载、更新、在线插件目录和云同步需要网络。创作助手默认关闭。选用远程平台并确认提交后，提示词或所选音频会发给该平台，可能产生费用。自备程序的联网行为由该程序决定。

### 核心能力

- **音频转 MIDI**　通用识别和钢琴专用模式可直接转录，也可先做音频分离或修复。
- **MIDI 编辑器**：完整钢琴卷帘、CC 自动化泳道、鼓组编辑器、宏系统、逻辑编辑器、列表编辑器。
- **播放与可视化**：Synthesia 风格瀑布、频谱、波形、实时和弦识别，支持外接 MIDI 硬件输出。
- **分析**：生成调性、和弦、密度与统计报告。
- **乐谱**：Verovio 制谱、自动谱号与八度、MusicXML 导入、PDF 导出。
- **转换与视频导出**：把 MIDI 渲染为 WAV / MP3 / FLAC / OGG，或渲染为带可视化画面的 MP4。
- **影视配乐**：SMPTE 时间码、嵌入视频轨道、乐谱与钢琴卷帘双向点击定位。

### 亮点

- 完整安装包内含 Python 运行时与核心转录模型。可选引擎（`YourMT3+`、`MIROS`、`hFT-Transformer`）可在资源中心下载。
- 从原始单文件渲染层重构为 Vue 3 + TypeScript + Vite 现代前端。
- 六个一级区域（首页 / 音乐 / 音游 / 工作台 / 创作 / 资源）、哈希路由子页签、四种界面语言、12 套内置主题、自定义强调色与图片主题、`Ctrl+K` 命令面板、界面导览与音乐工坊，以及统一静态 + 动态壁纸库。
- 插件沙箱，第三方代码在独立 worker 中运行。
- 完整性检验与一键修复。
- 可选原生 Rust 核心（`rust-core/`）加速批量、CPU 密集的曲库操作。

### 多语言（i18n）开发守则

项目面向多种人群，界面文案固定支持四种语言：**简体中文 / 繁体中文 / English / 日本語**。

- 简体中文新增界面文案需同时补齐[英语](frontend/src/core/i18n.js)和[日语](frontend/src/core/i18n_ja.js)。
- **繁体中文由自动转换覆盖**：简体源文案经 `frontend/src/core/zhHant.js` 自动转为繁体，无需逐条手写；仅当需要「用词而非造字」的差异时，在其 `PHRASE` 表补充。
- 首次启动可选择语言或采用浏览器语言。以后可随时在设置中修改。

---

## 功能特性

按主视图梳理，每个视图都可以在侧边栏或命令面板中访问。

| 区域 | 内容 |
| --- | --- |
| 首页 | 继续/新建工程、最近项目、系统状态、外观入口。 |
| 音乐 | 曲库/歌单、播放、可视化、乐谱。 |
| 音游 | 自由演奏、竞技挑战、谱面外观、谱面工坊、社区关卡、成绩与回放。 |
| 工作台 | 编辑（含歌词轨和编排）、分析、调教、翻唱和台词合成。在「编辑 → 编排」检查静音和独奏状态后，点「工具 → 导出编排 MIDI」，用新文件名保存。 |
| 创作 | 转录、渲染、识谱、格式转换。转录页提供可选创作助手。 |
| 资源 | 模型、音色库、存储、插件与诊断。 |
| 外观（抽屉） | 主题、强调色、壁纸、字号、密度、缩放、语言、减弱动态。 |
| 设置 | 音效、GPU、功能、AI 接入、快捷键、云同步、更新与反馈。 |

---

## 转录引擎

在「资源 → 模型管理」下载所需的可选模型。安装模型及依赖后可在本机离线处理。

| 模式 | 模型示例 | 用途 |
| --- | --- | --- |
| 通用识别 | Dettato、MuScriptor、YourMT3+、MIROS | 多乐器转录，按模型调整起音、力度、静音过滤和鼓点复核。 |
| 钢琴专用 | Piano CRNN、CRNN ONNX（CPU）、Aria-AMT、Transkun、hFT-Transformer | 校对弱音、重复键和连奏。支持踏板的模型可调节踏板参数。 |
| 音频处理 | Demucs、SCNet Tran Small、SCNet Masked Small 等 | 分离或修复音频。两款 SCNet 输出人声、鼓、贝斯和其他声部。 |

MuScriptor 可只复核疑似漏鼓的片段。MuScriptor 和 MIROS 可用 Dettato 复核鼓轨，也可一并复核乐器。MuScriptor 手动限定乐器时无法选择「鼓轨与乐器」。鼓轨复核要求原音采样率达到 **40 kHz**。相近的乐器和密集鼓点容易混淆，建议逐段对照原音。MIDI 回放音色取决于所选音源。

识谱可选择图片或 PDF 页码，预处理后试听校对。[Notelia](https://huggingface.co/HMSOFT/notelia-omr-line) 适合单旋律五线谱，限非商业用途。多声部、跨行连音和模糊扫描件需人工复核。

引擎层被拆分为一组独立 Python 模块，方便单独替换某个 transcriber 而不改动 UI：

- `engine/engine.py` - 引擎入口与分发。
- `engine/engine_dettato.py`、`engine/engine_muscriptor.py`、`engine/engine_aria.py`、`engine/engine_pt.py`、`engine/engine_transkun.py` - 各模型推理实现；`engine/engine_msst.py` - MSST 音源分离。
- `engine/pause_gate.py` - 三类引擎共用的「暂停 / 继续」闸门（MuScriptor 的 token 流、Dettato 的分段边界、钢琴的分批前向循环）。
- `engine/engine_gpu.py` 负责检测推理设备和选择可用后端。
- `engine/smart_midi.py` - 转录后修正与智能清理。
- `engine/midi_post.py`、`engine/midi_edit.py` - 编辑器与插件共用的 MIDI 工具。
- `engine/deps.py` - 依赖检测与自动补全。
- `engine/diag.py` - 诊断导出，用于支持反馈。

起音、鼓点复核和钢琴参数的检查见[转录测试](engine/tests/test_workstation_fidelity.py)。

---

## 调教、翻唱和台词合成

**调教仅支持 DiffSinger。** 旧模型和绑定不再兼容。旧调教工程只导入基础音符与歌词，原工程和声库文件保留。请重新选择歌手，渲染后另存。

1. 打开「资源 → 模型管理 → DiffSinger」，查看「来源与许可」。目录支持按需安装 **19 位原创歌手的声库和 160 个角色包**（原神 89、星穹铁道 71）。另有作者页和索引。也可从已解包的 OpenUtau 目录选择 DiffSinger 歌手和配套声码器。
2. 点「试听」检查本机发声。中文声库可用 `DIFFS ZH` 和「起手工程」试一个音节。按乐句编辑歌词、音素、音高和表现曲线。相邻音符用 `+` 延音、`AP` 换气、`SP` 休止。
3. 用「快速」试听本句，切到「成品参数」复听。可开关「试听均衡」与「防爆音」，导出「成品 WAV」或保留原始分轨。制作自己的歌手时，可为已授权的 WAV 和 LAB 文件生成任务单，训练由外部工具完成。

**翻唱**　按导入、选声、分句、混音四步转换录好的人声。可比较原唱与 RVC 结果，局部重做并对齐伴奏。

**台词合成**　选择本机 GPT-SoVITS 角色，提供获授权的参考 WAV 和对应原话。逐句试听与重做，合并导出 WAV 或插入编排。

**下载前**　先查看[歌手与声码器](docs/diffsinger-resources-7.8.md)和[语音与翻唱资源](docs/voice-sources-7.8.md)的条款。GPT-SoVITS 提供 13 套权重，RVC 提供 1,376 组角色权重与检索索引，另有 7 个基础音色。[新增 1,265 组](docs/rvc-catalog-782.md)仅限非商业二创，须署名，禁止再分发模型。琅和齑的合成音频不得用于变声，也不得对外提供这两个声库的合成接口或网络服务。

160 个 DiffSinger 角色包中只对芙宁娜和花火做了本机单音实测。这 160 个同人声库限非商业二创，禁止再分发，发布视频需注明模型训练者。其他声库分别遵循作者条款。软件不附带这些模型、参考录音或用户的私人音频。


---

## 编辑器

编辑器是应用中体量最大的界面。

- 钢琴卷帘：画笔、选择、橡皮三种工具，吸附粒度从关闭到 1/32。
- 基于全量快照的撤销 / 重做栈，多轨道操作也能一步回退。
- 音符左右边缘拉伸，独立调整起点与时长。
- 力度曲线编辑器：在选区上绘制包络后应用，支持连续插值画线。
- CC 自动化泳道：CC1（调制）、CC7（力度）、CC10（声像）、CC11（表情）、CC64（延音踏板），每条支持手绘 / 直线 / 曲线三种笔刷。
- 鼓组编辑器：29 鼓件 × 8 小节网格，可逐轨显示 / 隐藏。
- Key Switch 可视化与映射：C-2 至 C0 技法命名，内置 Spitfire / VSL / EastWest 预设。
- 智能量化 + Groove：Funk、Jazz、Rock、Latin 与自定义 Groove 模板，可「提取选中为 Groove」。
- 逻辑编辑器：目标 × 条件 × 操作 的批量规则。
- 宏系统：内置宏（清理工程、批量移调、力度标准化）+ 自定义命令宏（本地持久化）。
- 音频对齐：载入原音频后在卷帘底部绘制波形，选区或整轨吸附起音（±80 ms 波形起音检测），可同步试听。
- 智能伴奏：按小节和弦分析自动生成「智能贝斯 + 智能分解和弦 + 智能铺底」三轨。
- 音色工具：GM 音色下拉切换、应用到全部非鼓轨、按音域或名称智能选音色。
- 批量操作：和弦批量选择、删除短于 80 ms 的音符、响度 ±10%、移调 ±1 / ±8 半音。
- 编辑器内添加歌词：为选中音符写入 lyric 事件。
- 全屏编辑、属性检查器、帮助弹窗，`Ctrl+S` 走原生保存对话框导出 MIDI。

---

## 播放与可视化

石阶创意提供者为 **音跃Animato**，光尾创意提供者为 **Maple-Kaede**。光尾渲染代码来自 [JMBox WebUI](https://github.com/haveyouwantto/JMBox-webui)，保留 [MIT 许可及版权信息](frontend/src/core/viz/replica/B/vendor/LICENSE-JMBox-WebUI.txt)。

- 通过 js-synthesizer + FluidSynth + GeneralUser.sf2 实现 Web Audio 合成与桌面 MIDI 输出。
- 通过 `navigator.requestMIDIAccess` 选择外接 MIDI 设备，播放时同步发送 NoteOn / NoteOff，停止时发送 All Notes Off 防止卡音。
- 速度倍率与 BPM 双向联动：BPM = 原速 × tempo。
- 混音台弹窗：轨道音量、声像、独奏、静音。
- 四种可视化风格：Synthesia 风格音符瀑布、频谱瀑布、示波器波形、实时和弦识别。
- 仪表盘 / 瀑布布局切换，支持全屏可视化。

---

## 分析

分析视图对当前曲目生成报告。

- 调性检测、和弦检测（按时间轴）。
- 音高、力度、时值分布。
- 时间线密度（每小节音符数、每秒音符数）。
- 自然语言总结，可直接粘贴到简报或字幕中。

分析逻辑分为两层：`frontend/src/core/analysis.js` 负责报告组装，`engine/music2midi.py` 负责供转录使用的特征提取。

---

## 乐谱

- 基于 Verovio 的制谱，自动放置谱号、8va、8vb 与 15ma。
- 和弦标记、歌词、段落记号。
- 乐谱与钢琴卷帘同步：点击乐谱音符，播放头与卷帘光标一起跳转。
- 通过 `frontend/src/core/musicxml.js` 解析 MusicXML，支持多 part、拍号、调号、装饰音。
- 通过 `printToPDF` 导出 PDF，并提供逐页 SVG 栅格化为 PNG 的分页预览。
- 乐谱与钢琴卷帘分屏预览。

---

## 转换与视频导出

`ViewConvert` 负责把 MIDI 反向渲染为音频或视频。

音频导出支持 WAV、MP3、FLAC、OGG（压缩格式由包内 ffmpeg 从 24-bit WAV 母版转码），可选 26 种音色（钢琴、电钢、管风琴、弦乐、铜管、长笛、吉他、贝斯、主音合成、铺底、小提琴、大提琴、竖琴、马林巴、八音盒、颤音琴、人声合唱、小号、萨克斯、单簧管、双簧管、尼龙吉他、钢弦吉他、合成贝斯、钟琴、手风琴、班卓琴），另有一个自动模式按 GM 音色号自动匹配。可调速度倍率、采样率、增益，并支持整首或指定区间渲染。

音频渲染实现为分桶离线合成（`renderAudioBuffer`），避免为长曲目创建单个巨大 `OfflineAudioContext`。

视频导出使用 `canvas.captureStream` + `MediaRecorder` 录制可视化画布，然后通过内置 ffmpeg（`video:transcode` 桥接）合成 MP4 并叠加渲染音频。可选项：

- 画面比例：横屏 / 竖屏 / 字幕留白。
- 视频支持 720p 和 1080p。
- 帧率：24 / 30 / 60 fps。
- 质量预设或自定义码率。
- 时长：15 / 30 / 60 秒 / 整首 / 自定义区间。
- 背景：纯色或图片。
- 水印与透明度。
- 歌词字幕、进度条、时间码开关。

视频内使用的可视化与播放时一致，同一份渲染代码同时服务于屏幕播放与离线录制。

---

## 影视配乐

- SMPTE 时间码显示与播放同步。
- 嵌入视频轨道并同步播放，视频固定在编辑区右上角。
- 点击定位：点击乐谱或钢琴卷帘上的音符，视频头跳到对应时间码。

---

## 离线运行

- 安装好需要的模型后，内置引擎可离线处理曲目。
- 基础包内置 Dettato 2.0.1 与 CPU 推理环境。可选模型及 GPU 增强按需安装。
- `engine/deps.py` 在启动时执行依赖检测，可自动补全缺失依赖。
- 启动时后台执行完整性检验，若有缺失会在设置视图显示警告条并提供一键修复。
- SQLite 数据库（`main/db.js`）持久化设置、歌单与插件状态。
- 壁纸、视频壁纸、音色库随安装包分发。

---

## 架构

FuFumidi 由三个进程组成。

- **主进程**（`main.js`、`preload.js`、`main/`）
  Electron 主进程、IPC 路由、对话框、设置、歌单、数据库、更新器、视频转码桥接、壁纸服务与插件宿主。
- **渲染进程**（`frontend/`）
  由 Vite 构建到 `renderer/dist` 的 Vue 3 应用。状态由 Pinia store 管理（`stores/app.ts`、`stores/playlist.ts`、`stores/settings.ts`）。视图放在 `views/`，可复用组件放在 `components/`，音频 / MIDI / 分析 / 制谱核心放在 `core/`。
- **Python 引擎**（`engine/`）
  转录与音频工具层。通过 JSON 协议调用，渲染层只需 `bridge.convert` / `bridge.engine.run` 即可。

可选加速：

- **Rust 核心**（`rust-core/`）：独立原生命令行工具 `fufumidi-core`，经子进程 JSON 协议调用，承担曲库里的批量重活——文件体检（`batch-stats`）、按 SHA-256 内容哈希去重（`hash-batch`）、批量量化 / 移调（`quantize-batch` / `transpose-batch`）。未内置该二进制时优雅降级到 JS / Python。（`src-tauri/` 是独立的 Tauri 迁移壳，当前 Electron 运行时未驱动。）通过 `npm run build:rust` 构建，`npm run test:rust` 验证。
- **GPU 运行时**负责检测显卡并验证所选后端。若不兼容，可使用 CPU。参阅[设备支持与验证](docs/gpu.md)。
- **插件系统**（`plugins/`、`plugin-host.js`、`plugin-worker.js`）：每个插件运行在独立 worker 内，拥有受限的 API。

---

## 目录结构

```
FuFumidi/
  main.js                 Electron 主入口
  preload.js              渲染层与主进程的安全桥接
  main/                   主进程模块（engine、gpu、db、plugins 等）
  frontend/               Vue 3 + TypeScript 渲染层
    src/
      views/              每个应用视图对应一个组件
      components/         可复用 UI（PianoRoll、EditorCanvas、PlayerBar 等）
      core/               MIDI、合成、播放、分析、制谱、可视化、i18n
      stores/             Pinia 状态
      bridge/             Electron 桥接适配
      assets/             Logo 与共享图片
  renderer/               渲染层构建产物与 vendor 资源（音色库、js-synthesizer、abcjs、verovio）
  engine/                 Python 转录引擎、模型、ffmpeg 封装、MIDI 工具
    tests/                引擎测试与 wav / midi 测试素材
  plugins/                内置插件与插件开发指南
  src-tauri/              Tauri 迁移壳（当前 Electron 运行时未驱动）
  rust-core/              原生命令行批处理工具 fufumidi-core（JSON 协议调用）
  build/                  图标、kachina 配置、安装包素材
  scripts/                构建与校验脚本
  .github/workflows/      CI 流水线
  docs/                   语言相关 README 素材（EN.png、CN.png）
```

---

## 快速开始

### 前置条件

- Windows 10 / 11、macOS 12+ 或较新的 Linux 桌面。
- Node.js 24 和 npm，与 Windows CI 保持一致。
- Windows x64 使用 Python 3.12 与 GPU 增强包的运行环境保持一致。缺失的依赖可用 `engine/deps.py` 检测并补全。
- 可选：Rust 工具链（`rustc` / `cargo`），用于 `npm run build:rust`。
- 可选：CUDA toolkit 或 WSL + MSVC 用于 GPU 构建；Rust 核心需要 MSVC。

### 安装

从 [GitHub](https://github.com/qdTXTbp/FuFumidi/releases/latest) 或 [CNB](https://cnb.cool/FuFuCloud-mirror/FuFuMIDI/-/releases) 选择相同版本的 Windows 安装器。请勿手动解压更新包覆盖程序目录。

自动更新根据当前版本和运行时选择可用的差分或全量更新。差分依赖匹配的旧版文件。签名或完整性检查失败时请停止使用该包，改从正式发布页获取完整安装器。升级前保存工程并备份重要素材。

首次启动会执行完整性检验，缺失项会提示修复。

### 从源码运行

```bash
npm ci
npm --prefix frontend ci
npm run electron:dev
```

`npm run electron:dev` 会先构建前端，再启动 Electron。运行转录还需要 Python 环境和相应的模型。GPU 增强包针对 Windows x64 的 Python 3.12 运行时。

---

## 构建与打包

```bash
# 前端
npm --prefix frontend ci
npm run build:ui

# 桌面端依赖
npm ci

# 完整安装包（Python + 核心模型）
npm run dist:win

# 基础安装包（内置 Dettato 与 CPU Torch）
npx --no-install electron-builder --config electron-builder.base.yml

# 源码归档（7z -mx9）
npm run pack:source

# Rust 核心
npm run build:rust
```

运行任一安装命令前，请把大体量二进制放到约定位置。构建脚本默认查找：

- `resources/` - Python 运行时、`elevate.exe` 与各平台辅助程序。
- `models/` - 转录模型权重（Dettato、钢琴转录器、Demucs）。

`resources/` 与 `models/` 已在 `.gitignore` 中排除，避免大文件进入版本库。

`engine/deps.py` 可单独执行以检测并修复 Python 环境：

```bash
python engine/deps.py
```

---

## 测试

```bash
# Rust 核心
npm run test:rust

# 前端单元测试（宏、i18n、工具函数）
npm run test:ui

# 插件沙箱
npm run test:plugin

# 全部测试
npm run test

# 前端类型检查
npm run typecheck

# 引擎测试
cd engine && pytest
```

`engine/tests/` 覆盖音频 I/O、引擎配置、MIDI 后处理与预设，配合仓库内的测试素材运行。

---

## 插件

进入「资源 → 插件中心」。在「发现插件」里点「查看详情 → 下载并检查」。下载中可在插件页或底部任务中心取消。切换页面后，从任务中心点「待确认安装」返回。退出或重新加载应用会清除本次待确认的包。

安装前核对来源、作者、版本、权限、签名和 SHA-256。只安装可信来源的插件。安装完成后，在「已安装」启用插件。有界面的插件可点「启用并打开」，无界面的插件可在详情中运行已声明的命令。若有可恢复的旧版，详情里会列出版本号。

本地 ZIP 可从「已安装」导入。开发者可查阅[插件指南](plugins/plugin-dev.html)和[快速索引](plugins/README.md)。

---

## 持续集成

- `.github/workflows/ci.yml` - 守在 `master` / `main` 上的门禁：`npm ci`、构建前端、
  跑 UI 测试与插件沙箱测试，最后打包并核对 asar 内容。
  本地可用 `node build.js full --isolated` 在工作树的 `_artifacts/test-710/pack/` 隔离构建。
  默认 `node build.js full` 输出到 `dist/`。仅在已构建最新前端时使用 `--use-built-ui`。
  引擎、音色库和合成资源位于同名 `.asar.unpacked` 目录，必须和归档一起保留。
- `.github/workflows/build.yml` - 手动触发：装 Python / Node 依赖、跑引擎探针，
  在 Windows / macOS / Linux 上把 asar 打出来。
- `.github/workflows/build-installers.yml` - 手动触发：生成 Linux / macOS 安装包。
- `.github/workflows/test-installers.yml` - 手动触发：下载某个 Release 的安装包，
  跑安装 / 启动 / 卸载冒烟。需要传入 `tag`，且该 Release 里确实要有对应平台的产物。

Windows 安装器由持有 `resources/` 运行时及模型的构建机生成。托管 CI 检查前端、插件、快捷键、更新事务与 ASAR。正式发布还需核验安装器、更新包及签名清单，并从两个下载渠道回读校验。

编码规范见 `.github/CODING_GUIDELINES.md`，仓库卫生的审计结论与理由见 `docs/HYGIENE.md`。


## 致谢

FuFumidi 站在很多人的肩膀上。下面是本工具**随包分发**或**按需下载**用到的开源项目与开源模型，按用途分组。
许可证以各上游项目为准 —— 随包分发的第三方许可证正文就放在对应资源旁边，清单见 [LICENSE](LICENSE)；
内置二进制的版本与 SHA-256 记录在 [docs/VENDOR.md](docs/VENDOR.md)。

### 外壳与界面

- [Electron](https://github.com/electron/electron) + Chromium —— 桌面外壳
- [Vue 3](https://github.com/vuejs/core)、[Vite](https://github.com/vitejs/vite)、
  [Pinia](https://github.com/vuejs/pinia)、[Vue Router](https://github.com/vuejs/router) —— 渲染层
- [pdf.js](https://github.com/mozilla/pdf.js) —— 变谱导入时的 PDF 渲染

### 音源与音色库

- [js-synthesizer](https://github.com/surikov/js-synthesizer) 与
  [FluidSynth](https://github.com/FluidSynth/fluidsynth)（`libfluidsynth`）—— SoundFont 播放
- [GeneralUser GS](https://schristiancollins.com/generaluser.php)（S. Christian Collins）—— 随包内置的默认音色（CC BY 3.0）
- [FluidR3_GM](https://member.keymusician.com/Member/FluidR3_GM/index.html)（MIT）、
  [Salamander Grand Piano](https://sfzinstruments.github.io/pianos/salamander)（Alexander Holm，CC BY 3.0）、
  [Arachno SoundFont](https://www.arachnosoft.com/main/soundfont.php)、
  [Aspirin-DX Soundbank](https://github.com/NeoSoundFonts/Aspirin-DX-Soundbank)（NeoSoundFonts）、
  SGM-V2.01、Timbres of Heaven、FM/GM 与 GIGA FM —— 音色工坊里可下载的其余音色

### 乐谱与识谱

- [Verovio](https://github.com/rism-digital/verovio) —— MusicXML 刻版（五线谱 / 六线谱等记谱）
- [Audiveris](https://github.com/Audiveris/audiveris) —— 可选的光学识谱后端，按需下载安装

### 转录 / 分离 / 分析模型

- [Dettato](https://github.com/kobimusic/dettato)（KobiMusic）提供四段通用转录，版本 2.0.1，Apache-2.0。
- [piano-transcription-inference](https://github.com/qiuqiangkong/piano_transcription_inference) 与发布在
  [Zenodo](https://zenodo.org/record/4034264) 的 CRNN 模型 —— 钢琴专用转录
- [Dettato](https://github.com/kobimusic/dettato) 和 [Piano CRNN ONNX](https://huggingface.co/stelee/piano-transcription-onnx) 分别用于多乐器和钢琴转录。
- [MuScriptor](https://github.com/muscriptor/muscriptor) —— MuScriptor 系列模型
- [Aria-AMT](https://github.com/EleutherAI/aria-amt)（EleutherAI）与 `aria-utils` —— Aria 链路
- [Transkun](https://github.com/Yujia-Yan/TransKun) —— transkun 转录引擎
- [Demucs](https://github.com/facebookresearch/demucs)（Meta）—— 人声 / 伴奏分离
- [MSST](https://github.com/ZFTurbo/Music-Source-Separation-Training)（经 [pymss](https://pypi.org/project/pymss/)）——
  额外分离模型（BS-RoFormer、Mel-Band-RoFormer、HTDemucs、MDX23C、SCNet、Bandit、Swin-UperNet 等配置）
- [Beat This!](https://github.com/CPJKU/beat_this) —— 节拍网格检测

### 歌声合成

- [OpenUtau](https://github.com/stakira/OpenUtau)（MIT）—— DiffSinger 声库格式与音素处理。
- [DiffSinger](https://github.com/openvpi/DiffSinger) 生态（openvpi）与
  [NSF-HiFiGAN 声码器](https://github.com/openvpi/vocoders) —— AI 歌声合成
- [pypinyin](https://github.com/mozillazg/python-pinyin) —— 中文歌词转音素
- [CHiAKi](https://huggingface.co/chiakic/chiaki-diffsinger) 是可选的 DiffSinger 声库，需单独下载。使用前请阅读作者的署名和分发条款。

### Python 运行时与科学计算

- CPython，以及 [NumPy](https://github.com/numpy/numpy)、[SciPy](https://github.com/scipy/scipy)、
  [librosa](https://github.com/librosa/librosa)、[soundfile](https://github.com/bastibe/python-soundfile)、
  [pretty_midi](https://github.com/craffel/pretty-midi)、[mido](https://github.com/mido/mido)、
  [PyYAML](https://github.com/yaml/pyyaml)、[Pillow](https://github.com/python-pillow/Pillow)、
  [tqdm](https://github.com/tqdm/tqdm)、[einops](https://github.com/arogozhnikov/einops)、
  [OmegaConf](https://github.com/omry/omegaconf)、[ml_collections](https://github.com/google/ml_collections)、
  [beartype](https://github.com/beartype/beartype)、[pydub](https://github.com/jiaaro/pydub)、
  [mir_eval](https://github.com/craffel/mir_eval)、[resampy](https://github.com/bmcfee/resampy)
- [ONNX Runtime](https://github.com/microsoft/onnxruntime) 与 [ONNX](https://github.com/onnx/onnx) —— 模型推理
- [PyTorch](https://github.com/pytorch/pytorch) + torchaudio —— GPU 加速包使用
- [FFmpeg](https://ffmpeg.org/)（经 [imageio-ffmpeg](https://github.com/imageio/imageio-ffmpeg)）—— 音视频编码

### 存储、打包与托管

- [SQLite](https://sqlite.org/)（经 [sql.js](https://github.com/sql-js/sql.js)）—— 本地曲库数据库；
  [adm-zip](https://github.com/cthackers/adm-zip) —— 压缩包处理
- [electron-builder](https://github.com/electron-userland/electron-builder) 与 [NSIS](https://nsis.sourceforge.io/) —— 安装包
- [GitHub Actions](https://github.com/features/actions) —— 持续集成
- [Cloudflare Workers](https://workers.cloudflare.com/)、D1、R2 与 Turnstile —— 可选的云同步服务
  （`cloud-sync/`，由你自己部署）

如果这里漏了某个用到的项目，或者署名有误，欢迎提 issue —— 我们宁可改署名，也不想留一份不全的清单。

## Credits

感谢 OrbisAI Security 提供的自动化安全审计。


## 许可

MIT

## Star History

[![Star History 图表](https://api.star-history.com/svg?repos=qdTXTbp/FuFumidi&type=Date)](https://star-history.com/#qdTXTbp/FuFumidi&Date)

图表由 [star-history.com](https://star-history.com/) 提供，仅在仓库页面加载。
