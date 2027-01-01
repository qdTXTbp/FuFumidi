# FuFumidi 7.8.6 转录对照与原生引擎说明

## 使用建议

通用转录保留内置 Python Dettato 2.0.1 和自适应分组。想试验显卡兼容性时可另装 Dettato.cpp 和一份 GGUF 权重，主动选 CPU 或 Vulkan。原生版运行了主模型、证据修复、分组和鼓模型，但这批校准信号出现乐器合并。原生版与 Python 官方分组都遇到该问题。音高起音得分高不能保证乐器正确。

MuScriptor 没有显式参数时，命令行、常驻引擎和界面都取 adaptive。已有 probe、手动选择和不限定预设仍生效。乐器复核用于提示不确定声部，保留原始轨和用户锁定。现有样本不支持默认改写真值。

## J1　同源标注与复现

本轮使用合成的独立测试信号，无外部歌曲，无用户音频。两份 29 秒校准和留出信号各 104 个 NoteOn，其中有音高 95 个、鼓 9 个，另有 3 段踏板。测试用连续同键脉冲、弱声部、异音色齐奏、非和谐重叠和短重击，未覆盖真实录音室混音。两份素材共享结构和音源，不能当作独立曲库总体。钢琴测试另用 12 秒 27 个音符。

脚本先生成时间和音色标签，再由固定的 js-synthesizer、FluidSynth 2.4.6 WASM 和 GeneralUser GS 1.471 合成。生成器按源码中的 SHA256 校验三项依赖，对每个 bank/program 检查 SF2 内的真实预设。独立复算 holdout PCM 文件摘要一致。白名单校验没有代替真实用户设备的回放听评。GeneralUser 的许可见仓库随附声明和[作者站点](https://schristiancollins.com/generaluser.php)。

| 样本 | WAV SHA256 |
|---|---|
| calibration | f3d135afb34a7778149729711c0f0455357fc4283170cc701c5589ebf3c8fafe |
| holdout | 6b0da8065ca84608b88fd9d027e9dd16ed3015f972efb1ac9b36235550566ce6 |
| piano | b55ede40a0307f47f1991027f316e3074206e92beac026931138058742162b71 |

在仓库根目录使用包含 mido、NumPy 的 Python。示例中的 MIDI 由待测程序对同一个 holdout.wav 实际转录得到。脚本不会联网、安装模型或写入曲库，不覆盖现有报告。

```powershell
node scripts/probe-transcription-786.cjs .qa/probes
python scripts/quality-786.py --reference .qa/probes/holdout.json --audio .qa/probes/holdout.wav --pred python=.qa/python.mid --pred candidate=.qa/candidate.mid --out .qa/results.json --blind .qa/listening
```

使用自有录音时，应另备独立校订的 JSON，在明确拥有评测权限后加 `--independent`。按上述标注示例填写 source、license、sha256、notes 及可选 pedal。时间用秒、通道和 GM 编号从 0 起，通道 9 单计鼓，每个音符保留 NoteOn 时生效的程序号和 14 位 bank。两个候选之间的相似度不作为真值。

- 每个音高在 ±50 毫秒内一对一匹配。严格程序、GM 族、原始释放、力度、踏板各自独立匹配。GM 族以每 8 个连续程序为一组，精确 bank＋程序另报。无观测项为空。
- 原始释放容差为 50 毫秒和真值时值的 20% 中较大者，力度容差 12。延音版本只延长当前通道同音下一次起音前的尾部。按 10 毫秒帧中心计算有音高键的占用，踏板比较同通道按下与松开，容差 50 和 100 毫秒。
- 混淆矩阵按同音高同类事件统计，含漏音和多出。齐奏同起点时优先支持精确程序的对应，故齐奏归因仍有歧义，报告单列。弱声部按力度不超过 55 分层，计 23 个音符。
- 盲听准备只随机化候选名、去掉会暴露模型的轨名等文本，保留版权信息、时轴、音符及控制器。仅将 listener 文件夹交给听评员，以相同 SF2、音量和播放引擎盲听，私钥清单单独保存。第二种 SF2 另开一轮。尚无真人评分。

### 留出信号结果

除计数列外均为 F1，释放和帧采用未延长的原始定义。弱声列为匹配数和其中程序正确数。完整同时报告攻击时刻、bank、踏板与误差分布的 JSON 由上面的脚本生成。

| 实际路径 | 音高起音 | 严格程序 | GM 族 | 释放 | 帧 | 鼓 | 漏 / 多 / 错分 | 弱声匹配 / 程序正确 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Dettato Python 自适应 | 0.9840 | 0.7273 | 0.9519 | 0.9519 | 0.9502 | 0.7826 | 3 / 5 / 24 | 20 / 16 |
| Dettato Python 官方分组 | 0.9840 | 0.0000 | 0.2567 | 0.9519 | 0.9502 | 0.7826 | 3 / 5 / 92 | 23 / 0 |
| Dettato.cpp F16（NVIDIA） | 0.9840 | 0.0000 | 0.2567 | 0.9519 | 0.9511 | 0.7826 | 3 / 5 / 92 | 23 / 0 |
| Dettato.cpp F32（NVIDIA） | 0.9840 | 0.0000 | 0.2567 | 0.9519 | 0.9511 | 0.7826 | 3 / 5 / 92 | 23 / 0 |
| MuScriptor 100M probe | 0.6923 | 0.1410 | 0.3205 | 0.1154 | 0.7252 | 0.8571 | 41 / 10 / 43 | 14 / 0 |
| 100M adaptive | 0.8000 | 0.3444 | 0.3444 | 0.1444 | 0.6619 | 0.8571 | 23 / 16 / 41 | 19 / 5 |
| 300M probe | 0.9266 | 0.2034 | 0.3390 | 0.1808 | 0.7345 | 0.7500 | 13 / 6 / 64 | 11 / 1 |
| 300M adaptive | 0.9274 | 0.2011 | 0.3352 | 0.1788 | 0.7347 | 0.7500 | 12 / 7 / 65 | 11 / 1 |
| 300M 不限定 | 0.9274 | 0.2011 | 0.3352 | 0.1788 | 0.7347 | 0.7500 | 12 / 7 / 65 | 11 / 1 |
| 300M 手动 7 组 | 0.8588 | 0.2471 | 0.4941 | 0.0941 | 0.7334 | 0.7500 | 22 / 8 / 52 | 11 / 2 |
| 1.3B probe | 0.7927 | 0.2195 | 0.3659 | 0.1463 | 0.7628 | 0.7500 | 30 / 10 / 47 | 8 / 1 |

实际 SF2 预设为 bank 0 中的 Stereo Grand、Nylon Guitar、Steel Guitar、Violin、Cello、Flute、Finger Bass 和 bank 128 的 Standard。自适应 Dettato 的 26 个钢琴事件中 20 个程序正确、3 个错为尼龙吉他、3 个漏掉。12 个钢弦吉他均归入尼龙吉他，12 个大提琴中 9 个归入小提琴。错误已存在于 MIDI 编号，不能只归因于回放音色库。该样本没有证明哪款模型在真实乐曲中最还原。

MuScriptor 在有授权的本机使用既有权重，解码固定为 greedy。三个大小的文件长度与 main/models.js 的清单匹配，分别 411888600、1228144472、5465642136 字节。未再次全量读取 7 GB 计算本地权重摘要，清单值不能写成这轮重算结果。手动组为 acoustic_guitar、acoustic_piano、violin、cello、flutes、electric_bass、drums。这是使用已知类别的对照。1.3B 的 PyTorch 分配峰值为 6757 MiB，测试机后来空闲显存不足，未重复跑 1.3B 的 adaptive。代码和受限权重授权分开看，按 [MuScriptor 上游](https://github.com/muscriptor/muscriptor) 的 CC BY-NC 4.0 权重条款办理，报告不含其权重。

### 钢琴独立控制

以下均取 CPU。每种模型使用相同 WAV，保留原有后处理。一次踏板不足以泛化，本次没有任何路径在该容差内同时准确匹配踩下与松开。

| 路径 | 音高起音 | 原始释放 | 延音释放 | 原始帧 | 延音帧 | 力度 | 踏板 | 漏 / 多 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| TransKun V2 | 0.9310 | 0.4483 | 0.5172 | 0.7466 | 0.7978 | 0.8966 | 0.0000 | 0 / 4 |
| TransKun V2 Aug | 1.0000 | 0.5556 | 0.7037 | 0.8074 | 0.9027 | 0.9630 | 0.0000 | 0 / 0 |
| piano_pt | 0.7241 | 0.6552 | 0.6552 | 0.5992 | 0.6886 | 0.5517 | 0.0000 | 6 / 10 |
| Dettato Python | 0.9818 | 0.8364 | 0.9818 | 0.8428 | 0.9237 | 0.1818 | 0.0000 | 0 / 1 |
| MuScriptor 300M 手动钢琴 | 0.9259 | 0.0000 | 0.1111 | 0.5272 | 0.6122 | 0.7407 | 0.0000 | 2 / 2 |
| Dettato.cpp F16 | 0.9818 | 0.8364 | 0.9818 | 0.8446 | 0.9245 | 0.1818 | 0.0000 | 0 / 1 |

V2 Aug 在这一组击键的召回与力度上表现较好，持续音尾部仍需单独验证。样本不支持替换全部钢琴默认设置。

## J2　原生实验版的边界

[Dettato.cpp 705b4f2](https://github.com/hidude562/dettato.cpp/tree/705b4f283fc9dd4b4b89e6388a72e6ac961a0cc0) 与 [GGUF 44af4cb](https://huggingface.co/kobimusic/dettato-gguf/tree/44af4cb592043d2ab71fdff422df70d8750b4fd9) 使用 Apache-2.0。GGUF 由相同四组模型转换而来，精度、解码和乐器分组可以导致差异。编译用 [ggml 417a024](https://github.com/ggml-org/ggml/tree/417a024b4fb6bc3116d41af7c067166a039bdf12)、VS 2022 x64、Release、AVX2，关闭 GGML_NATIVE、AVX512 和 OpenMP，Vulkan 构建启用 GGML_VULKAN。版本及各文件长度、SHA256 见 engine/dettato-native-lock.json。离线包包含原作者 LICENSE、NOTICE、SciPy、pocketfft、ggml、Khronos 组件许可及权重说明。

- 需要 VC++ x64 运行库，Vulkan 版还要驱动提供 vulkan-1.dll。用原生程序的 `--list-devices` 确认设备索引。这个索引与 CUDA 序号无必然关系。
- 引擎参数 `--model dettato --dettato-native vulkan:0 --dettato-gguf f16`。可选 vulkan、vulkan:N、cpu、off。off 为缺省，F32 要另装对应权重。显式要求 CPU 的任务不使用 Vulkan。设备不可用、加载到其他设备、文件校验失败均报告错误，不能把它记录成 GPU 成功。
- 从 FUFUMIDI_MODELS_DIR 下的 dettato-native 读取 dettato_cli.exe、可选 dettato_cpu.exe 和所选 GGUF。使用独立目录校验并暂存，额外短时磁盘占用包含选定权重和一个程序。用户主动使用本地重编译版时，由启动环境给出 FUFUMIDI_DETTATO_NATIVE_DIR 绝对路径和 FUFUMIDI_DETTATO_NATIVE_SHA256，仍按清单校验 GGUF。工程和参数预设无权指定外部可执行文件。
- 原始原生 CLI 一次读取整份 WAV。封装层以 30 秒为中心窗，每侧补 4 秒上下文，每次读取最多 16384 帧转单声道浮点 WAV，子进程只接触该片段。通过共享 Stitcher 按起音归属合并，检查 JSON 与 MIDI 时基、鼓通道和音符数。整曲内存仍包含 MIDI 事件、拼接与复核状态，不能把分窗等同全流程恒定内存。
- 断点按任务 ID、源文件、设备、权重、程序摘要和窗口配置隔离。暂停在分段边界生效，取消依赖队列对子进程树的终止。每段超时 900 秒，已完成段可恢复。发布前先验证非空输出并在同目录替换。断点、伪造程序、设备不符和尾段单元测试不代替真实长曲断电测试。

### 运行证据

Windows，Ryzen 9 9955HX，RTX 5070 Ti Laptop 12 GB、Radeon 610M 核显。以下为原生 CLI 直接处理两段 29 秒音频的一次进程总时间，线程数 4。常驻内存取进程峰值，单位 MiB。采集期间系统还有其他负载，未清空驱动缓存，首轮和二次运行不可当作隔离冷暖基准。

| 原生 CLI | F16 秒 / 峰值 | F32 秒 / 峰值 |
|---|---:|---:|
| CPU | 148.268 / 872 | 213.839 / 929 |
| NVIDIA Vulkan 首轮 | 101.344 / 1574 | 7.811 / 1118 |
| NVIDIA Vulkan 二次 | 6.404 / 1060 | 5.889 / 1065 |
| AMD Vulkan | 103.907 / 710 | 103.667 / 709 |

NVIDIA 二次 F16 首个 29 秒输入中，载入 0.83 秒、主转录 1.60、证据 0.02、分组网络 0.37、并行鼓 0.65。两次采样的整卡显存起点和峰值分别 6465 / 8812 与 8273 / 9458 MiB。其他程序也在用卡，不能归算成本进程占用。Python 自适应对 holdout 单独执行 29.345 秒，加载 0.602、主识别 17.966、证据 0.690、分组 3.598、鼓 0.214、复核 0.175。该值含不同启动与后处理开销。不能由此对外承诺固定加速比。

原生三个设备两种精度均生成有效 MIDI。留出信号有音高起音 F1 均为 0.9840，严格程序 F1 均为 0，校准信号 AMD F32 的程序 F1 为 0.0963，其他原生路径为 0.2781。这提示应单独复查设备之间分组稳定性。应用引擎的实际 convert 命令跑通 F16 CPU 钢琴 12 秒 28 个输出音符和 AMD Vulkan 2 秒 4 个输出音符。第一次 41 秒 AMD 尝试发现设备列表多带 integrated 后缀，校验拒绝，已修正后用 2 秒复验。41 秒跨段现场重试、Intel 实机、隔离显存、整机长时间稳定性尚无结果。

| 资源 | 已校验 ZIP 字节 | 展开字节 |
|---|---:|---:|
| 原生程序、许可、清单 | 14718180 | 46941929 |
| 增加 F16 的离线包 | 71782115 | 120627605 |

单独的 F16 和 F32 分别 73685536 与 130002560 字节。原内置九项资源清单为 112835037 字节，不含外围运行环境。实验包为用户主动选装的增量，没有更改默认安装策略或删减 Torch。未构建或发布整机安装包。

```powershell
node scripts/dettato-native-package.cjs pack BUILD_ROOT NEW_ZIP f16
node scripts/dettato-native-package.cjs check NEW_ZIP f16
```

构建根目录内源码分别置于 cpp、ggml、Vulkan-Headers、Vulkan-Loader 和 SPIRV-Headers，两个 CLI 位于 cpu 和 vk 各自的 tools/Release，GGUF 放在构建根目录。可将 f16 换成 cli 或 f32。每个文件都用锁定清单复核。不同编译产物需重新校验后更新锁定版本。

## E6 与 J3　增量复核

- 留出信号在 300M 旧 probe 下严格程序 0.2034、弱声匹配 11，手动组为 0.2471 和 11，但漏音从 13 增至 22。adaptive 与不限定结果在本次指标上相同。不据此默认加硬约束。
- 实际候选 MIDI 使用 frontend/src/core/creation/instrument-match.js 对照。按 65 毫秒同音高、区间重叠与接近度做一对一匹配，96 声部以内解最大权分配，超出时按音高索引只取互为最优。少于 3 个匹配、F1 低于 0.75、平均重叠低于 0.4 或领先幅度小于 0.08 均标疑点。局部选区不应改轨外部、混合程序、特殊 bank、鼓和锁定音符。
- 留出信号用 300M adaptive 对照自适应 Dettato，得到 3 条配对，只有原本相同的低音程序通过置信条件。另比 100M adaptive、300M probe 和 1.3B probe。两份样本共 8 个组合在该保守假设下均没有安全的程序变更，不能宣传复核提高 F1。
- 独立扰动以留出音源加入 620 毫秒前静音，或通过重采样升 25 音分并同步缩放标注。CPU Dettato 分别得到严格程序 0.7234、0.7204，漏 / 多 / 错分分别 3 / 6 / 24 与 4 / 6 / 24。耗时 63.209 和 63.575 秒。尚无同环境 CPU 未扰动对照，实测只作鲁棒性观察。没有证据支持自动改调或重写泛音。分离复核、真实重复乐句、装饰音、转调及听评仍待独立授权曲库验证。

## J3、J4　专项来源与适用边界

以下为上游说明核查。代码许可不自动授予权重再发行权。专项候选的安装状态以资源中心实际文件为准，本表不移除已有入口，也不代表已经运行下列所有模型。

| 来源 | 评测用途和限制 |
|---|---|
| [Tsumugi](https://github.com/anime-song/tsumugi) | 代码 MIT。分离后分别评估贝斯、吉他、其他、人声、鼓，需区分原始分离误差与后处理误差。较新的 Torch 依赖需单独隔离。 |
| [GAME](https://github.com/openvpi/GAME) | 代码 MIT。[ONNX 接口](https://github.com/openvpi/GAME/blob/main/ONNX.md) 将波形编码、边界分割、音高估计分开，适合作单旋律音符边界对照。 |
| [ROSVOT](https://github.com/RickyL-2000/ROSVOT) / [STARS](https://github.com/BurAndBY/STARS) | 项目 MIT。先校准歌声起止点、音高及字音边界，不虚构歌词。STARS 文档的 Python 3.10 和 Torch 2.4 组合不能当作当前运行环境验证结果。 |
| [Audio-to-Midi 0.7.0](https://github.com/kasper0406/audio-to-midi) / [SFT-CRNN](https://github.com/WX-Wei/AMT-optimal-transport) | JAX 检查点与 PyTorch 流程分别评估。尚未确认这两项完整代码和权重的再发行授权。 |
| [D3RM](https://github.com/hanshounsu/d3rm) | README 标注 MIT，依赖旧版 natten。需验证 Windows 推理、迭代成本和踏板，未确认权重再发行许可。 |
| [MR-MT3](https://github.com/gudgud96/MR-MT3) / [OaFS](https://github.com/TomokiMatsunaga/OaFS) | 代码 MIT。前者观察跨窗声部记忆，后者比较多轨起音和帧。[OaFS 权重](https://huggingface.co/tmatsu11/OaFS) 与代码分开核验。 |
| [ADT_STR](https://github.com/pier-maker92/ADT_STR/blob/main/LICENSE) / [ADTOF](https://github.com/MZehren/ADTOF/blob/master/LICENSE) | 项目分别标注 CC BY-SA 4.0 和 CC BY-NC-SA 4.0。要独立核实鼓类别、训练资料与权重适用条件，不混同整曲程序分类。 |
| [STRAdi](https://github.com/seingreen/STRAdi) / [VioPTT](https://github.com/y10ab1/VioPTT) | 项目 Apache-2.0。独奏小提琴流式事件及技巧标签分别评估。示例音频、数据和模型条款独立处理。 |
