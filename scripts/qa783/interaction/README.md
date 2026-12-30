# FuFumidi 桌面交互回归

先在仓库运行 `npm run build:ui`。使用全新的空路径生成脉冲和节奏夹具。每个用例从欢迎页进入，选择项目自制 MIDI 及本地脉冲片段。预置的只有原生文件对话框返回值，操作走真实控件，结果读取可见界面与 DOM。测试禁止安装版、ASAR 和外部配置目录。测试窗口隐藏、静音、无托盘，逐条串行运行。

```powershell
$root = Join-Path $env:TEMP ('fu-ui-' + [guid]::NewGuid())
$sample = Join-Path $root 'audio-fixtures'
New-Item -ItemType Directory -Path $root
node scripts/qa783/audio-fixtures.mjs $sample
if ($LASTEXITCODE) { throw 'fixtures' }
foreach ($name in 'wheel','dial','shelf','drag-midi','link-play','six-play','parameters') {
  node "scripts/qa783/interaction/$name.mjs" $sample $root
  if ($LASTEXITCODE) { throw $name }
}
```

需要本地 FFmpeg、ffprobe。可选 `FU_NARROW=1` 运行 wheel、dial 和 shelf 窄窗用例，`FU_RECORD=1` 为有录屏的用例写入无声 MP4。录制按实际采集时间戳合成，不能当作实时 FPS 测量。每次生成独立的 gestures 证据目录。只有已合成的临时帧可清理。

| 用例 | 可见入口与验证 |
| --- | --- |
| wheel | 四首测试曲，滚轮、拖动、越界、回转和释放选曲 |
| dial | 外圈切歌、内圈进度、过零、连续旋转、反向、播放中定位和暂停数值定位 |
| shelf | 从封套拖唱片、歌单引用、收藏、试听、调整顺序、撤销、难度滑动和按键 |
| drag-midi | 筛选子集换序、取消、多选、跨列表、无效落点、自动排序锁定 |
| link-play | 脉冲配对、试听、进入音游、六键操作、暂停、恢复和返回校准。另设 `FU_AUTO=1` 检查自动演示，进场、第 2 秒与恢复后必须显示 A S D J K L |
| six-play | 纯 MIDI，设置 `FU_PRODUCTION=theme/ classic/ theatre/ prism` 中的一项。`FU_RECORD=1` 记录演示。`FU_MANUAL=1` 实际输入六键并检查暂停、恢复、结算、再次演奏与退出。演奏截图校验键位和画布尺寸，每次用独立目录保存，校验结果见 `six-key-evidence.jsonl`。 |
| one-sleeve | 单曲导入后进入音游，用首次量得的位置点默认封套，检查悬停过程中命中目标与选中曲目。可设 `FU_SLOW=1` 延迟首次悬停。 |
| audio-video | 从音频曲库进入渲染，试听并真实导出 MP4。`FU_VIDEO_MODE=bars` 测音频，设 `FU_LINKED=1` 后可选 waterfall、dash、score 等联动模板。`FU_WARP=1` 加入四个锚点，`FU_CANCEL=1` 中止并重试，`FU_FROM`、`FU_SPEED`、`FU_SECONDS` 分别设置起点、速率与成片秒数，`FU_FULL=1` 导出 1080p60。使用 inspect-linked-video.mjs 比对脉冲起音和落键时刻。纯音频下设 `FU_ALL=1` 测全部模板与切换时的播放位置。联动下 `FU_VIDEO_MODE=orchestra` 可设 `FU_STYLE=ivory` 或 `FU_COURT=1`、`FU_STYLE=night`，`FU_VIDEO_MODE=neotrail` 可设 `FU_STYLE=galaxy`；`FU_PORTRAIT=1` 走竖屏。 |
| parameters | 音量与均衡器、滚轮焦点、精确输入、复位、取消、模拟笔和返回焦点 |

### 仅复核已知缺陷

以下路径使用单个隐藏窗口。各次执行须串行，请将环境变量限定在对应命令进程内。启动前按本文开头的说明准备输入和新目录。默认完整路径仍保留，不设置 `FU_RECHECK` 即可。此处的结果只代表点名的操作。

| 脚本 | 环境变量 | 验证内容 |
| --- | --- | --- |
| guide.mjs | `FU_RECHECK=directory`、`FU_NARROW=1` | 715 × 525 下通过搜索恢复课程，实际点击创作、末章与首章，返回目录。检查底栏没有遮住目标 |
| menus.mjs | `FU_RECHECK=recipes` | 无任务的当前曲目，深色外观下打开创作、转录、渲染发布与配方、识谱、格式转换记录，再回队列。检查渲染进程异常和控制台错误 |
| arrange-flow.mjs | `FU_RECHECK=part-move` | 导入两段同名 WAV，从第二轨拖到第三轨。Esc、释放到有片段的轨道和最后一轨之外都应取消，合法移动两拍可撤销和重做 |
| arrange-flow.mjs | `FU_RECHECK=part-edges` | 逐个拖动前后裁切和淡入淡出手柄，检查按下后比例稳定、Ctrl+Z 取消预览、轨外松手、提交与撤销重做，最后比对两个源文件 |
| six-transport.mjs | `FU_RECHECK=compact-hud`、`FU_PRODUCTION=theatre` | 在 715 × 525 视口核对诊断栏没有遮住标题、分数、连击、时间与暂停，六键同时按下与松开，暂停后继续并退出。隐藏窗口的诊断帧率不可作为设备性能结论 |
| six-transport.mjs | `FU_RECHECK=phrase` | 在乐句复盘选取最后一个非首段，进入复练并从暂停页读回小节与时间，核对是否一致。此用例让谱面走到结算，成绩不作输入质量参考 |
| controls-remaining.mjs | `FU_RECHECK=batch-order` | 两段本机 WAV 拖入、取消与查重，按钮调序后在通用和音频处理之间切换，键盘还原并核对原件 |
| scenes.mjs | `FU_RECHECK=panel-focus` | 特效面板的键盘移动、位置输入、镜头缩放和旋转、复位、Esc 与焦点返回 |
| scenes.mjs | `FU_RECHECK=scene-switch` | 仅切换经典石阶原版和象牙石雕，检查沉浸播放、暂停、定位、回到瀑布后恢复选择。记录画布与状态，不评判像素 |
| six-transport.mjs | `FU_RECHECK=backdrop` | 六键剧院演出暂停后切到渐变、石阶和光尾，模拟减少动效及窗口调整，确认恢复前时间未变，恢复后进度增加 |
| workbench-controls.mjs | `FU_RECHECK=wave` | 翻唱与台词参考音的波形拖选、Esc、键盘微调、平移和播放头。复核语速精确输入的取消和提交 |
| workbench-controls.mjs | `FU_RECHECK=score-focus` | 乐谱菜单焦点、导出键盘操作与分页预览。等待真实谱页加载，核对页数后退出 |
| workbench-controls.mjs | `FU_RECHECK=model-focus` | 确认导航不会误换模型，窄窗检查搜索、清空、Tab、End 及 Esc 返回 |

这些脚本都关闭画面采集。其他脚本如需纯文本证据，使用 `FU_NO_CAPTURE=1`、`FU_SKIP_REPAINT=1` 并关闭 `FU_RECORD`。运行依赖视频或画面像素的项目时，缺少证据应记为未测。

### 六键演出诊断

先设 `FU_PRODUCTION=classic`、`theatre` 或 `prism`，再将 `FU_PROFILE` 设为 `fast`、`balanced` 或 `fine`。该用例需要自动演示，请关闭 `FU_MANUAL`。它从设置页选择对应质量和平面、轻透视或弧形投影，打开诊断 HUD，逐次检查演出模式、六个实际键位和播放进度，在第 13 秒暂停并退出。用 `FU_NARROW=1` 检查 1030 × 710 窗口。

性能采样时设置 `FU_NO_CAPTURE=1`、`FU_SKIP_REPAINT=1`、`FU_RECORD=0`，再设置 `FU_OFFSCREEN_HZ=60` 或 `120`。使用 Electron 离屏窗口驱动合成器，原有音频、输入、画面与计时逻辑照常运行。测试不读取像素。普通隐藏窗口可能被限至 1 Hz，不能用这种结果评价流畅性。

- `six-profile.json` 保留 HUD 的逐秒统计、观察区间与目标频率。区间平均帧率取总帧数除以累计测量秒数。每秒 P95 的中位数和最高值要分开列出，并核查最长单帧和第一个窗口。
- `scenes.mjs` 在相同环境下输出 `stage-profile.jsonl`，记录原版和增强版播放时的 rAF 时间戳和进度变化。用连续时间差估算调度间隔及未赶上的刷新机会。此数值不能判断播放器是否提交了每一帧，也不能代表实体屏幕的呈现延迟。
- `resources.jsonl` 每秒记录本次 Electron 的进程 ID、创建时间、累计 CPU 秒数、工作集和私有内存。只对 ID 与创建时间均相同的进程做差，按采样秒数和逻辑处理器数折算 CPU 百分比。工作集求和可能重复统计共享页。显存可在同一采样窗口按 PID 对照 Windows GPU Process Memory 的 Dedicated Usage，缺失样本保留未测。

### 英文声库安装与双版本试唱

`studio-install.mjs` 需要 `FU_STUDIO_BANK` 指向实际训练导出目录，`FU_STUDIO_VOCODER` 指向其声码器目录。用隔离目录副本检查缺依赖时拒装、补齐依赖重试、清单和文件哈希、添加声部和首音播放开始与结束。不要把安装目录或个人曲库指定为测试输出。

可选参数 `FU_STUDIO_BASE` 指向另一份同语言、同声码器的训练结果。`FU_STUDIO_AUTHORIZED_TEST_WORD` 仅填已核实授权、发音与训练及验证集隔离的英文单词。测试通过本句填词与本机制库界面随机合成两段，检查完整播放后未评分不能揭晓。不会写入任何听感分数。

开发态输入事件验证不代表真实触控板、硬件触控笔、MIDI 设备、音频输出延迟或休眠恢复验证。

### Linked review and arrangement

Run `node scripts/qa783/interaction/creation.mjs <fixture-root> <evidence-root>` with the same generated audio fixture root. Set `FU_RECORD=1` for a short silent interaction clip. In a disposable profile this imports the seven-part practice MIDI via the picker, opens the current song from the creation header, changes inspectors, scrubs a chord and percussion, drags and cancels velocities, moves and stretches a note, verifies the inspector lock, attaches a local pulse through the file chooser, checks tempo and time signature, and resizes and closes the desk. The click and release checks use public controls. This case does not run a transcription model or measure physical output latency.
