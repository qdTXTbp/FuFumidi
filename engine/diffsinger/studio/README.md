# DiffSinger 本地声库制作

桌面端将任务写入单次 JSON 请求，调用隔离的训练解释器。引擎只处理本地文件。安装、声库目录变更与撤销归桌面主进程管理。

```text
python -I -B -u engine/diffsinger/studio/cli.py --request <absolute-request.json>
```

输出为逐行 UTF-8。进度行以 `###PROGRESS ` 开始，终态以 `###RESULT ` 开始。退出码 0 表示成功，1 表示失败，130 表示取消。

## 从小样开始

1. 用 `action=probe` 检查 Python、依赖、设备与 `repo` 指向的 [OpenVPI DiffSinger](https://github.com/openvpi/DiffSinger/blob/main/docs/GettingStarted.md)。训练源码必须可信。训练依赖和应用推理环境分开管理。
2. 选择 `source` 与独立的 `workspace`。只使用获准用于训练的素材，填写 `origin`、`language`、`material` 和 `authorized`。各路径均使用绝对路径。运行 `inspect` 后检查报告的分组、时长、音域、音素和排除原因。
3. 在向导中点“预估训练空间”（`estimate`）。该操作读取所选配置和标注，保留质检缓存和报告，按通过质检的录音计算训练副本、特征和模型预留，在生成训练副本之前返回，不启动训练。安装下载量由单独的环境清单提供。实际训练和 `prepare` 都会重新检查空间，空间不足时不写训练副本。`prepare` 生成独立数据副本并预处理。采样率、帧移、FFT、窗长、mel 维度和频带跟随配置。声码器所在目录应提供 `vocoder.yaml` 与其指定的 ONNX。禁止用推理 ONNX 恢复训练。
4. 命令行 `train` 未指定设备时使用 CPU。向导优先使用 CUDA，内置 CPU 环境以实际选择为准。诊断建议先用 `smoke=true`、`mode=scratch`、`target=acoustic`、`steps=2`，并指定 `vocoder`。此路径使用小网络，可添加首尾静音、合并静音与未覆盖的换气标记，自动训练配套时长模型，导出后通过 FuFumidi 做单字推理。诊断结果不可直接安装。
5. 正式训练关闭 `smoke`，指定 `steps` 与保存间隔 `interval`，可选 `device=cuda`、`autoExport`、`autoDuration`。步数是目标总步数。取消时由调用方创建该任务的 `cancelFile`。续跑使用新的取消路径与 `resume=true`。用 `export` 可从匹配的上次检查点单独导出。用 `validate` 对 `bank` 运行实际推理。

## 原始录音与标注

- 读取源目录或其 `wavs/` 下的单声道 WAV。原始采样率须高于 32 kHz、至少 16 位。建议先切成 0.25–45 秒的独唱干声，避免削波、过低电平、环境噪声或伴奏。
- 在源目录提供可选的 `recordings.csv`，表头为 `name,groupId,material,origin,authorized,language,split`。文件名不含扩展名。同一录音切成的片段必须指定相同 `groupId`，至少两组独立录音。无显式分组时用去除末尾数字片段编号的名字推断，请人工核对。按整组划分训练和验证。
- `split` 可留空，也可指定 `train`、`valid`、`test`。同组只要有一个片段声明用途就应用于整组。冲突时停止，避免泄漏。留作盲听的 `test` 组不做标注、不计入有效时长、不生成训练副本。质检按采样率和解码后的单声道样本检查重复，能识别相同样本换文件头或无损重封装。剪辑、重新采样或加效果的版本仍须人工核对分组。没有训练授权的文件请放在训练目录之外。
- 高级参数的录音缓存上限为每个工作区 0–64 GiB，初始建议值 4 GiB。0 关闭读写并保留旧文件。质检、对齐与重采样共享上限。超过上限的记录可直接处理，仍会写入独立训练副本。仅在正式预处理或训练需要空间时，按写入时间清理超过 7 天、带本工具归属标记和匹配校验值的录音缓存。旧版无标记文件、链接和改动过的文件不自动清理。预估、诊断和单独质检均不执行淘汰。
- 训练二值化结果、声码器特征、数据集、环境和检查点独立于录音缓存。上限不代表整个工作目录的大小。预估按冷缓存计算，缓存启用时最多额外计入所选上限。实际回收字节数、跳过写入次数和回收后磁盘剩余量写入任务报告。
- 预处理前使用当前采样率、帧移和 mel 维度估算 PCM 副本、特征、训练与检查点空间，空间不足时中止。估算按冷缓存计算，实际占用随上游模型和缓存复用变化。
- 材料声明为 `singing` 才可能通过检查。`speech`、`mixed`、`choir`、`reverb` 和 `unknown` 不进入训练。声学检查只评估电平、周期性、一致性等线索，无法证明来源、演唱身份、无伴奏或使用权。
- 正式声学导出可在高级参数选择同语言的时长或方差导出目录，需包含本工具写出的 `studio-manifest.json`。确认使用权后点击“预估训练空间”，检查子包、采样率、帧移和复制量。若要使用该包中的时长模型，关闭“配套训练时长模型”。单独导出与自动导出走同一复制和校验路径。诊断模型、缺失文件或校验失败均终止，不会改写所选目录。
- 按实际 ONNX 端口组装 `dsdur/`、`dspitch/`、`dsvariance/`，各自保留音素与语言表。附带方差时必须覆盖声学模型要求的参数。安装前以本地 CPU 执行小样推理；存在音高包时还要独立执行音高预测，清单保留来源版本、数据指纹和校验值。与 OpenUtau 的实机兼容性须另验。
- 优先读取 `transcriptions.csv` 的 `name,ph_seq,ph_dur`。时长训练另需 `ph_num`，音高训练另需 `note_seq,note_dur`。时长以秒为单位。可用同名 HTK 计时 `.lab` 或含 phones 与 words 层的 MFA 长格式 TextGrid。多说话人和边界不一致的记录进入复核。可参考 [MakeDiffSinger](https://github.com/openvpi/MakeDiffSinger/tree/main/acoustic_forced_alignment)。
- `autoAlign` 默认开启。已知音素或同名 `.txt`、未计时 `.lab` 可使用独立元音的有声段测量，较复杂的发音需要 `dictionary` 和本地 [SOFA](https://github.com/openvpi/SOFA/blob/main/onnx_infer.py) 的 `sofaModel` 与同目录 `config.yaml`。未内置歌词识别。建议检查自动生成的音素边界。
- 音高训练缺少音符时仅接受边界明确的稳定音高。复杂滑音或连奏需校正标注，或在副本上用 [SOME](https://github.com/openvpi/SOME) 补充。训练 F0 提取器由 `pe` 指定，选 [RMVPE](https://github.com/Dream-High/RMVPE) 时另需 `peCheckpoint`。这些外部模型须分别取得授权。

## 训练与导出

- `mode=finetune` 需选择同架构、授权的 `pretrained` 训练检查点及匹配的 `config`。禁止跨用声学、时长和方差检查点。开启 `autoDuration` 时配套时长模型从头训练或使用独立的匹配检查点。
- `mode=vocoder`、`target=vocoder` 采用 [SingingVocoders](https://github.com/openvpi/SingingVocoders) 的 `vocoderRepo`、授权 PC-NSF-HiFiGAN 训练检查点与匹配配置。每个显示步包括一次生成器和一次判别器更新。
- `reports/` 保存诊断记录与上游日志，`cache/` 和 `datasets/` 可重建。每次训练按模型类型和运行 ID 独立保存最近三个有效自动检查点。配置、源码、数据与底模指纹匹配才续训。校验失败尝试更早的有效检查点。
- `exports/` 保存版本化候选包与 SHA-256 文件清单。完整声学包包括声学 ONNX、配套 `dsdur/`、音素表、词典、声码器引用及配置。单独的音高、方差、时长或声码器导出件不能直接作为歌手安装。
- `verified=true` 只说明该推理探针通过。另需用未参加训练的授权词谱试听，核查读音、漏字、高低音、长音、换气、连音、滑音、颤音、音色稳定性和耗时。OpenUtau 兼容性与不同设备性能须单独实测。

## 独立测试

```text
python -B -m unittest discover -s engine/diffsinger/studio/tests -p "test*.py" -v
```

使用临时文件与合成测试信号。真实上游训练与声库安装验证需另外运行。
