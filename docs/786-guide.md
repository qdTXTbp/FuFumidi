# FuFumidi 7.8.6 新手引导核对表

## 使用与保护

- 初次启动先选语言，再看介绍、选择目标。跳过介绍也能选目标，稍后再说可直接使用。旧用户的章节、工坊和首次启动记录仍有效。
- 顶栏问号、当前帮助键、中文工坊、Dot 离线帮助共用任务目录。试搜“制库”“显卡没跑”“转完了找不到”“怎么导出视频”。支持浏览、继续学习和在提示旁操作。
- 章节、工坊答题、实操分别记录。实操存储键 `fufumidi_guide_actions_v1` 仅记录任务码。当前队列、曲目、试听区间和工程标识只在本窗口的本次引导使用，重开后重新定位。缓存不可写时保留当前会话。
- 浏览或跳步不会增加实操进度。关闭引导不取消后台任务。上一步不撤销用户的真实操作。练习 MIDI 在内存中使用临时副本，关闭后丢弃。确认安装、导入或训练等决定均由用户作出。
- 目标和备用定位来自 `core/guide_catalog.js`。任务条件与证明在 `guide_actions.js`、`guide_evidence.js` 和 `guide_interaction.js`。对话框出现时让出操作，实操小卡可收起或换边。
- 完成条件列是验收要求。标为浏览的步骤不记实操。原有 41 步 ID 保留，新增 delivery、run、listen、takes、install。

## 七章任务

| 任务码 | 目标，备用定位 | 条件与替代操作 | 验收依据 |
| --- | --- | --- | --- |
| `start.navigate` | `.primary-rail .rail-items` · `.primary-rail` | 主界面显示六个入口。工作模式先退回标准布局 | 浏览 · 可见音乐、工作台、创作等入口 |
| `start.tabs` | `.topbar` · `.rail-items` | 标准标题栏。工作模式先退出 | 浏览 · 保留标签并用当前绑定的重开键找回 |
| `start.dot` | `[data-guide="dot"]` · `.rail-items` | Dot 可用，或从问号搜索同一问题 | 实操 · Dot 面板实际打开 |
| `start.help` | `[data-guide="topbar-help"]` · `.rail-items` | 问号，或当前设置的帮助键 | 浏览 · 再开目录可见继续入口 |
| `library.source` | `.music-switch .sources` · `.music-switch` | 音乐页。双曲库均可浏览 | 实操 · 切换成功，当前播放不被打断 |
| `library.import` | `[data-guide="sidebar-import"]` · `[data-guide="rail-sidebar"]` | MIDI 曲库，侧栏导入或拖放。重复文件不记新增 | 实操 · 新增曲目实际入库 |
| `library.local` | `[data-audio-import]` · `.music-switch .sources` | 音频曲库，文件或文件夹。磁盘离线时重新定位 | 实操 · 新增本地音频，未上传 |
| `library.link` | `[data-audio-section="link"]` · `.music-switch .group-tabs` | 已有音频与 MIDI。缺文件时先重新定位 | 浏览 · 选定用途并明确确认关联 |
| `library.views` | `.music-switch .group-tabs` · `.music-switch` | 底栏播放或已绑定的快捷键。先选歌，练习途中不要切曲 | 实操 · 先播放再手动暂停同一曲目 |
| `library.viz` | `.viz-page .vc-head` · `.music-switch .group-tabs` | 音乐可视化。没看到键盘时切到瀑布流 | 浏览 · 真实试弹与切换舞台 |
| `library.score` | `.score-toolbar` · `.music-switch .group-tabs` | 已载入 MIDI。无音符时先选择曲目 | 浏览 · 开启跟随，确认正在演奏的小节 |
| `rhythm.pick` | `#rh-tab-library` · `.rh-tabs` | 选曲页。有曲目时鼠标拖动或按 W 和 S | 浏览 · 选曲随操作变化 |
| `rhythm.keys` | `[data-rhythm-guide]` · `.rh-tabs` | 演奏指南。按实际键位或点亮键与双键按钮 | 实操 · 短按、双键、长按三项都通过，跳过无效 |
| `rhythm.show` | `[data-rhythm-options]` · `.rh-tabs` | 齿轮打开演奏设置。正式演奏中不抢键 | 实操 · 演奏设置已展开 |
| `rhythm.retry` | `#rh-tab-history` · `.rh-tabs` | 已结束演奏。没有记录时先练习 | 浏览 · 找到成绩与回放 |
| `playedit.project` | `[data-edit-project]` · `[data-view="edit"]` | 工程菜单。只打开新版 .fufu | 浏览 · 新建或打开工程 |
| `playedit.roll` | `[data-guide="edit-canvas"]` · `[data-editor-panel="roll"]` | 钢琴卷帘或临时练习副本。上下选音，Alt 加上下改力度 | 实操 · 副本中编辑音符后试听，离开丢弃 |
| `playedit.inspect` | `.edit-view .et-insp` · `[data-editor-panel="roll"]` | 选中音符，必要时展开右栏 | 浏览 · 检查器可用 |
| `playedit.lyrics` | `.ly-strip, .lyr-toolbar` · `[data-editor-panel="roll"]` | 在编辑器内展开歌词轨 | 浏览 · 可见歌词与时间线 |
| `playedit.arrange` | `[data-editor-panel="arrange"]` · `[data-view="edit"]` | 编辑页切换时间线。不要求打开已有用户工程 | 实操 · 编排按钮处于选中状态 |
| `playedit.slice` | `.arr-tool-toggle` · `[data-editor-panel="arrange"]` | 编排页先选音频轨 | 浏览 · 可见切片或采样工具 |
| `playedit.analysis` | `[data-view="analyze"]` · `.studio-heading` | 选择 MIDI 后查看分析 | 浏览 · 查看和声与密度 |
| `playedit.singer` | `[data-guide="roll-choose"], [data-guide="sing-tools"]` · `[data-view="singer"]` | 调教编辑器。有歌手时试听，未安装时检查资源 | 浏览 · 找到 DiffSinger 歌手 |
| `playedit.training` | `[data-guide="roll-maker"], [data-guide="ds-local"]` · `[data-guide="sing-tools"], [data-guide="sing-tab-training"]` | 调教顶栏的声库制作，或工具中歌手与训练下的本机制库。缺组件时检查桌面版 | 实操 · 制作面板实际打开，不自动授权和训练 |
| `playedit.cover` | `.cv-nav` · `[data-view="cover"]` | 翻唱页。无授权素材只看说明 | 浏览 · 找到 RVC |
| `playedit.speech` | `[data-view="dialogue"]` · `[data-dialogue]` | 台词合成页。无参考授权时只看说明 | 浏览 · 找到 GPT-SoVITS |
| `create.queue` | `[data-guide="audio-drop"]` · `.tr-modes` | 有权使用的音频，拖放或手动选取。错误文件换短录音 | 实操 · 实际探测到大于零的有限时长 |
| `create.engines` | `[data-guide-mode]` · `[data-view="transcribe"]` | 通用或钢琴模式。内置 Dettato 无需下载，缺包按需处理 | 实操 · 选择已就绪的模型，或对应模型下载并刷新校验 |
| `create.delivery` | `[data-guide="review-output"]` · `.tr-modes` | 转录页输出选项。音频处理模式先切回识别 | 实操 · 用户实际更改输出选项 |
| `create.run` | `[data-guide="start-transcribe"]` · `[data-guide="audio-drop"]` | 主动执行。暂停、回退、缺依赖及入库失败按现场提示处理 | 实操 · 同一任务有有效曲目 ID 且不再待入库 |
| `create.review` | `[data-review-result]` · `[data-creation-open]` | 对应结果的校对与编排。没有结果可用右上创作工程或临时练习 | 实操 · 相同结果成功载入对应工程 |
| `create.listen` | `[data-listen-mode]` · `[data-review-result], [data-creation-open]` | 校对页指定范围。缺原声时检查素材关系 | 实操 · 同一工程同一范围的原声与 MIDI 实际播放时钟均前进 |
| `create.takes` | `[data-guide="song-versions"]` · `.music-switch .group-tabs` | MIDI 曲库打开同一曲目。单版只试听，不标双版完成 | 实操 · A 或 B 切换后成功加载该曲对应版本 |
| `create.score-input` | `.sc-dropzone` · `[data-view="score"]` | 识谱文件入口。没有图片或 PDF 时只看说明 | 浏览 · 找到选页与输出 |
| `create.render` | `#ve-visual, #ve-spectrum` · `[data-render-tab="single"], [data-view="convert"]` | 创作渲染。载入 MIDI 后看视频可视化模板 | 浏览 · 找到滚动乐谱等模板 |
| `create.format` | `[data-fc-choose]` · `[data-view="format"]` | 格式转换。确认输出位置 | 浏览 · 找到添加文件与本次记录 |
| `resources.models` | `[data-guide="model-search"]` · `.rc-tab.on` | 资源中搜索模型。有筛选时先清空 | 实操 · 搜索内容有实际匹配结果 |
| `resources.install` | `[data-guide-model-id]` · `[data-guide="model-search"]` | 模型卡片。优先查看内置项，或显式选择下载 | 实操 · 合格的已装模型详情或同模型安装后复查成功 |
| `resources.bank` | `[data-guide="vm-tab-ds"]` · `.rc-tab.on` | 模型管理的声库分类。先核实来源与许可 | 浏览 · 区分三类用途 |
| `resources.instruments` | `.sf-card.active-card` · `.rc-tab.on` | 音色工坊。先试听，再决定应用 | 浏览 · 找到当前音色 |
| `resources.plugins` | `[data-guide="rc-plugins-tab"]` · `.rc-tabs` | 插件中心。未知插件不启用 | 浏览 · 可查权限 |
| `resources.space` | `[data-guide="rc-storage-tab"]` · `.rc-tabs` | 存储治理。只看预览，禁止自动清理 | 浏览 · 可见数据分类 |
| `appearance.look` | `[data-guide="topbar-wallpaper"]` · `.primary-rail` | 主栏调色板。查看后关闭 | 实操 · 外观面板确已打开 |
| `appearance.tasks` | `[data-guide="task-center-btn"]` · `[data-guide="topbar-settings"]` | 任务中心按钮。空列表也可查看 | 实操 · 抽屉实际展开 |
| `appearance.exit` | `[data-guide="topbar-settings"]` · `.primary-rail` | 设置中查看关闭窗口行为。避免触发真实退出 | 浏览 · 找到询问、托盘、退出 |
| `appearance.shortcuts` | `[data-guide="topbar-settings"]` · `.primary-rail` | 设置按钮。用当前绑定按键查看 | 实操 · 设置面板确已打开 |

## 工坊与练习

| 原 ID | 课程 | 对应步骤 | 互动练习 |
| --- | --- | --- | --- |
| `library` | 第一次播放《晨光》 | `library.import` | 有 |
| `localAudio` | 播放本地音频 | `library.local` | — |
| `link` | 让录音和 MIDI 对齐 | `library.link` | — |
| `play` | 听出旋律和伴奏 | `library.views` | — |
| `viz` | 让画面跟上节拍 | `library.viz` | — |
| `score` | 跟谱练一小节 | `library.score` | — |
| `rhythm` | 完成第一局六键练习 | `rhythm.keys` | — |
| `edit` | 修正一个迟到的音 | `playedit.roll` | 有 |
| `lyrics` | 让四个字落在拍上 | `playedit.lyrics` | — |
| `analyze` | 定位难演奏的段落 | `playedit.analysis` | — |
| `arrange` | 把两段旋律接起来 | `playedit.arrange` | 有 |
| `transcribe` | 把录音整理成 MIDI | `create.queue` | — |
| `omr` | 从纸谱到可编辑音符 | `create.score-input` | — |
| `singer` | 让声库唱出第一句 | `playedit.singer` | 有 |
| `pitch` | 乐句、滑音与颤音 | `playedit.singer` | 有 |
| `bank` | 检查一批制库录音 | `playedit.training` | — |
| `cover` | 做一段十五秒翻唱 | `playedit.cover` | 有 |
| `mix` | 分段配唱与混音 | `playedit.cover` | — |
| `speech` | 合成一句台词 | `playedit.speech` | — |
| `ai` | 让助手写八小节 | `start.dot` | — |
| `batch` | 替代转录与批量验收 | `create.queue` | — |
| `convert` | 导出音频和可视化视频 | `create.render` | — |
| `plugins` | 装好资源并排查插件 | `resources.plugins` | — |
| `appearance` | 搭建专注的工作区 | `appearance.look` | — |
| `update` | 更新前后保护工程 | `appearance.shortcuts` | — |
| `finale` | 毕业作品 · 八小节短片 | `start.help` | — |

## 走查要求

1. 普通安装包的全新配置走一遍语言、介绍、目标。另用旧配置核对不重复弹窗，帮助键改绑生效，目录搜索不会改路由。自动化环境可能跳过首启，不能代替这一步。
2. 用无录音环境走临时副本，改力度、试听并关闭，检查原曲、工程、播放状态和云同步。真实转录另用授权短样，处理一首暂停或待入库的队列，打开对应结果，选同一段切换原声和 MIDI，再在同曲目切 A/B。切另一队列或从单版任务进入不能误记完成。
3. 排查模型缺失、增强包过旧、显存不足和手选 CPU 时的提示与实际日志。下载中换目标、取消、重开，旧任务事件不得越过当前步骤。制库只打开界面。六键练习验证跳过不计成功，实际短按、双键、长按通过才记一次。
4. 核对简中、繁中、英语、日语，明暗主题、壁纸、字号、缩放、窄窗、工作模式和减少动效。检查 IME、键盘导航、拖动、失焦、取消系统选择器和关闭询问。
5. G7 由首次使用体验者独立尝试找校对、找制库和解释 GPU 回退。旧版、新版分别记录成功、耗时、误点次数、求助次数和受阻步骤。脚本执行时间不得当成人工学习用时。

| 对象 | 版本 | 任务 | 结果 | 首次找到所用秒数 | 误点 | 求助 | 受阻步骤 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 首次使用体验者 | 7.8.5 / 7.8.6 | 校对、制库、GPU 回退 | 未观察 | — | — | — | — |
