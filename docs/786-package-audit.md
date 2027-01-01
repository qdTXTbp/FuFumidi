# FuFumidi 7.8.6 Windows x64 离线包与升级核查

范围为 H3 至 H5。下面区分 7.8.5 正式包实测、7.8.6 隔离样本和预算。成品准确字节、指纹及升级结果见[候选包验收](786-candidate.md)。未执行发布，未改动用户安装目录。构建只在 Git 工作区执行，验收数据存放在工作区和安装目录以外的独立 QA 目录。

## H3 · CPU 运行时

- 正式安装与便携共用 `resources/python` 的 CPython 3.12 x64，保留应用本地 VC DLL 及 `resources/vcredist` 的修复副本。GPU 增强单独安装，不将 CUDA、DirectML、XPU 或 ROCm 运行时塞入基础包。
- `scripts/bundle-python312.js` 从 CPU 源固定 Torch 2.11.0+cpu、torchaudio 2.11.0+cpu 和 torchvision 0.26.0+cpu。TransKun 2.0.1 显式补齐 moduleconf 0.1.4，在推理路径验证 `transkun.transcribe`。离线样本使用本地 wheel，SHA-256 为 `47fd48f5cd566e3ab198106a66dfbe63e4b9eae924f8db58d66df7aba25e5c39`。Aria 两个代码包锁定提交和归档 SHA-256，MuScriptor 0.3.0 使用仓库事件补丁，详见[来源核对](786-model-sources.md)。
- `scripts/probe-bundled-python.py` 要求 `-I -B`，禁止 Python 进程的网络连接与域名解析，启用 HF 离线模式，隐藏 CUDA，将 Torch、Matplotlib、Numba 等缓存指向临时目录。核对真实模块路径、13 个固定版本、ORT CPU provider 和内置 FFmpeg，最后在 CPU 加载 Dettato 四段。探针不改权重，不以导入成功代替完整转录。
- 本机隔离样本中初版过滤后 CPU 加载通过。旧事务升级完成后复测，34 个导入路径均位于自己的内置 Python，CPU 实例为 `Dettato`。证据为 `h345/cpu-proof.json` 与 `h345/legacy01/cpu-proof-v2.json`。未在缺少系统 VC 组件的全新 Windows 虚拟机验证，也未重装整套 Python，源码归档钉版本后的全量装配仍待独立复测。

## H4 · 字节基线和允许清单

7.8.5 基线为 [已发布的安装包](https://github.com/qdTXTbp/FuFumidi/releases/tag/v7.8.5)，摘要见 [release-previous.json](../scripts/release-previous.json)。安装包 682,676,586 B，内层 app-64.7z 为 681,417,157 B。按 `baseline785.json` 在同一解包目录记录的 31,738 个实体文件计，共 1,883,011,903 B。此处不把 ASAR 内部条目再累加一次。不把后续启动产生的缓存当作发布体积。

| 基线分类 | 7.8.5 字节 | 保留或裁剪依据 |
| --- | ---: | --- |
| Electron | 305,180,456 | 保留浏览器进程、图形编译器、必需语言资源和许可。只在新构建目录移除与 Electron 原件一致的 default_app.asar |
| ASAR | 45,606,438 | 界面、主进程、依赖和插件。审计时另列内部文件及其哈希，校验 ASAR 头与实际解包文件一一对应 |
| 解包程序 | 28,591,310 | 移除重复的 engine/vendor_format，使用 CPU Python 内的 PDF、7z 库。保留录音接口、Dettato 原生适配代码与锁文件 |
| Python | 1,221,853,661 | Torch CPU 供模型推理。FFmpeg 和 PyAV 负责解码。librosa、numba 需要 llvmlite，SciPy 与 NumPy 使用各自 ABI 的 BLAS。ORT 为 Piano ONNX 等使用。保留 pip，移除旧 Basic Pitch、测试、缓存、头文件、无用架构、类型桩和 MuScriptor 网页示例 |
| 模型 | 221,947,410 | 钢琴权重和两份不同用途的音频分类 ONNX 按摘要保留。新增 Dettato 四段、配置和 wheel 共 112,835,037 B，另有许可和说明 13,154 B |
| 字体、音色与 G2P | 56,721,673 | 钢琴试听、通用音色和语言发音映射。Python 内的 TransKun 与 pretty_midi 音色已计入 Python |
| 训练组件 | 129,740 | 保留启动和调度接口，不带训练环境和用户录音 |
| 其他资源 | 2,981,215 | 应用图标、VC 修复、核心工具等 |

### 体积预算与审计

- 初轮隔离筛选的 Python 为 14,135 个文件、1,127,376,987 B，比基线减少 94,476,674 B。旧 `engine/vendor_format` 共 493 件、17,556,452 B，其中重复 PDFium 为 8,082,944 B。重复的 Torch 类型桩为 1,243,743 B。两项重复已包含在裁剪分类中，不再二次抵扣。
- 初算变化约 +815,065 B，即 112,835,037 + 13,154 − 94,476,674 − 17,556,452。这里未计新版前端、后续筛选、其他资源变化和压缩，将解包总量相对基线增加不超过 20 MiB 作为建议复核线。正式版以同一次构建的最终分类账和实际压缩包为准，不为达标减少正常功能。
- `electron-builder*.yml` 约束根路径、模型、Python 目录及 DLL，`scripts/runtime-policy786.cjs` 与 `scripts/runtime-weights-lock.json` 在产物侧校验。基础包拒绝陌生权重、旧引擎、开发目录、私钥、用户媒体、未知归档、额外 GPU 后端和非目标架构。录音接口按固定 7 件核验。模型与大于等于 1 MiB 的相同载荷不可重复。若出现误报，先核实名称、来源和运行时引用，只能补充必要且可复核的精确例外。
- `scripts/audit-runtime786.cjs` 对安装目录和 ASAR 分别输出文件、大小、SHA-256、分类和违规条目，`--compare` 输出净增量、变动量、新增 Dettato 和已移除副本。`retiredReviewOnly` 仅列旧 Basic Pitch 相关路径及摘要，排除还被新包引用的字节及运行缓存，不进行自动删除。
- 尚待正式构建核实 NSIS、便携、Kachina、全量与差分的字节及压缩比、解包耗时、首次冷启动、首次转录增量和实际空间峰值。便携 `verifyMs` 为逐件读取核验耗时，不能当成解压到磁盘用时。

## H5 · 更新事务和迁移

7.8.5 的应用更新器不允许写入 `resources/python` 或 `resources/models`。新安装和便携使用规范路径，增量不传整份 Python。为旧应用更新生成的 7.8.6 签名载荷在允许的应用子目录中携带固定 19 件补件，共 112,857,858 B。包括 12 件 Dettato 内容与 7 件 moduleconf 文件。`main/update-offline-lock.json` 与已锁定摘要的 Dettato 清单共同约束精确路径、摘要和长度。更新器不接受由清单动态指定写入目录。

1. 对 7.8.5 正式基线比对目标文件，签名和摘要有效后才允许进入事务。缺少验签清单、密钥不匹配、安装状态不明或 CPU 组件残缺时使用正式完整安装包。不得禁用校验或用开发密钥发布。Kachina 旧应用更新载荷不带完整 Python，不用作新装。
2. 事务检查安装卷可用空间，预算含解包后文件、旧副本和 32 MiB 余量。数据库还需两份还原空间，若在不同磁盘则单独核算该卷。下载缓存、临时包和安装器峰值另外测量，事务预算不代表全机峰值。
3. 应用确认启动前检查缺件、未知文件、用户目录重叠、链接、已存在文件的摘要、写入目录和卷。失败交给旧事务回滚。提交后按组同卷改名，已正确安装的目录不覆盖，仅清理验证通过的补件副本。若文件被占用，保留剩余暂存内容并在下次启动重试。7.8.7 对 7.8.6 的常规应用更新不再附带这批补件。
4. 旧版完整 ZIP 不能依据每台机器的缓存裁掉字节。用户已自行装入的数据目录保持原样。新安装、便携和更新结束后的应用使用同一规范路径，不依赖第一次暂存目录。既有热修复、旧 GPU 包和用户导入资源不能当成可回收文件。
5. Basic Pitch 已从新包的转录路径中移除。旧版专属文件只列回收候选，先比对来源和原始哈希、确认无引用、无回滚需求、无链接和占用。保留历史 MIDI、曲库、任务、预设、音色、声库和用户原始文件，不清扫整个模型目录。

### 隔离回归证据

- `h345/updates.log` 记录更新与候选检查 125 项通过。新增专项用例在 `h345/test-offline-v2.log` 共 5 项通过，检查精确路径、冲突停止、包内禁入项、同摘要去重及旧文件清单边界。不将不同阶段的重叠套件相加。
- `scripts/qa786/legacy-update.cjs` 从 7.8.5 正式 ASAR 提取并核验原始 JS、解包助手和 PowerShell 事务工作脚本，在独立目录复制旧 Python，使用小型目标 ASAR、当前引擎文件、真实补件。模拟 GUI 由 Node 代替，数据库为测试数据。签名仅为内存生成的临时测试密钥，生产公钥拒绝该签名。
- `h345/legacy01/evidence.json` 记录一次预置冲突后回滚、一次正常升级完成。两次的 8 组模拟用户数据校验不变，成功后暂存目录不存在。样本 ZIP 为 108,116,381 B，旧脚本预算 200,692,437 B。上述数字仅描述夹具。仍需成品 ASAR、真实安装界面、正式签名、热修复状态与重启回归。

## 复测入口

在仓库根目录的 PowerShell 中执行。下例 `$qa` 指本轮独立 QA 目录，包含 `reference785/app`、`baseline785.json`。每次指定新的输出名，不复用前次报告目录。构建机已准备好 CPU 包、离线模型、界面依赖与发布凭据时，才使用正式发布构建选项。缺密钥时仅可做本地验收。

```powershell
$env:FUFUMIDI_UPDATE_BASES = "7.8.5=$qa/reference785/app"
$env:FUFUMIDI_AUDIT_FILE = "$qa/h345/prebuild-786.json"
node scripts/builtin-dettato.cjs --check
& resources/python/python.exe -I -B scripts/stage-capture-runtime.py
node --test test/update-offline-786.test.js
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-release.ps1 -Version 7.8.6 -ForRelease
```

导览配音按已确认的发布选项执行。核对正式产物时将下列参数指向实际生成的文件，便携包存在时追加 `--portable <ZIP路径>`。若只生成了 win-unpacked，则仅传 `--compare`。

```powershell
$target = 'release/win-unpacked'
$update = 'release/update'
$setup = (Get-ChildItem -LiteralPath release -Filter '*Setup*7.8.6.exe' -File).FullName
node scripts/audit-runtime786.cjs $target "$qa/h345/final786.json" `
  --compare "$qa/baseline785.json" --installer $setup `
  --kachina "$update/FuFumidi.Install.7.8.6.exe" `
  --full "$update/FuFumidi.Update.zip" --delta "$update/FuFumidi.Update.from-7.8.5.zip"
node scripts/qa786/legacy-update.cjs "$qa/reference785/app" $target "$qa/h345/legacyFinal"
& "$qa/h345/legacyFinal/test-app/resources/python/python.exe" -I -B scripts/probe-bundled-python.py
```

对每行检查 `$LASTEXITCODE`，失败先保留日志与产物。旧事务复测会复制独立 Python、目标 ASAR 和测试包，先确认 QA 盘空间充足。发布前还要在隔离用户目录完成安装、离线启动、真实 CPU 转录、试听、导出、退出重启以及安装中止恢复。
