# 7.8.6 模型来源与安装核查 · D1 至 D3

核对基准为 [mason369/music-to-midi 固定提交](https://github.com/mason369/music-to-midi/tree/2ace2041f78e7bc180cb24d26b427fc886c614df)。只比较公开的代码、清单和本地获准的模型，未从参考工程移入预置包、样曲或录音。参考项目的 [第三方说明](https://github.com/mason369/music-to-midi/blob/2ace2041f78e7bc180cb24d26b427fc886c614df/THIRD_PARTY_NOTICES.md) 用来追溯上游，不能替代 FuFumidi 获得的授权。

## 七条既有路径、附加版与节拍模型

| 功能 | 获取、运行与差异 | 分发约束 |
| --- | --- | --- |
| MuScriptor Small、Medium、Large | 三条模型分别固定摘要。本地由 `main/models.js` 经 `monologue82/Models` 分卷聚合，参考工程直接使用下表 Hugging Face 版本。沿用 FuFumidi 的 0.3.0 补丁，不全局切换 0.4.0 | [上游代码](https://github.com/muscriptor/muscriptor/tree/8a1ef88672cc23c26619adaff37ec48d82c0b906) MIT。三组权重标注 CC BY-NC 4.0，另有访问条款。已有镜像不证明获得再分发权，不放入基础安装包 |
| 钢琴 Piano Transcription | [ByteDance 原始权重](https://zenodo.org/records/4034264)，`piano-transcription-inference 0.0.6`，打包锁定 `note_F1=0.9677_pedal_F1=0.9186.pth` | 参考项目列代码 MIT、权重 CC BY 4.0，保留原作者、DOI 和修改说明。仍应核对当前成品署名 |
| Aria-AMT | [aria-amt 源码](https://github.com/EleutherAI/aria-amt/tree/a1ab73fc901d1759ec3bc173c146b3c6a3040261) 与 [aria-utils](https://github.com/EleutherAI/aria-utils/tree/7c815755c6889a784b6a1b3343e9e8daa3e7d128) 两个版本均为 0.0.1。参考版另有 +mtm.1 打包修订。本地使用 `AEmotionStudio/aria-amt-models@40d88f4041baefb3ded07fa8d9f5df96522dd542`，比对同名 `piano-medium-double-1.0.safetensors` | 代码 Apache-2.0。[原权重](https://huggingface.co/datasets/loubb/aria-midi/tree/8cc4cf5c83b47f2689ac256a947b2a57c17a4c8b) 标注 CC BY-NC-SA 4.0。资源页只显示代码许可会误导，应补权重条件，不随包附送 |
| TransKun V2 No Ext | `transkun==2.0.1` 自带 `pretrained/2.0.pt`、`2.0.conf`。原始按键时值，适用于独立处理踏板 | [官方包与模型卡](https://github.com/Yujia-Yan/Transkun#model-cards) 属 MIT 项目。沿用原包内文件与许可 |
| Dettato | [2.0.1 wheel](https://pypi.org/project/dettato/2.0.1/) 及 [四段模型起点](https://huggingface.co/kobimusic/dettato)。四组版本、八个配置与权重的 URL、长度、摘要和参考清单一致。加 71,547 B wheel 共 112,835,037 B | Apache-2.0，随包带 LICENSE、NOTICE 及模型卡。逐件见 [锁定清单](../engine/dettato-lock.json) 和 [来源](../build/notices/dettato/cards.json) |
| TransKun V2 Aug（新增） | [作者模型卡](https://github.com/Yujia-Yan/Transkun#model-cards) 指向单独归档。选择 `transkun_v2_aug` 才传入独立权重及配置，模型已预测延音 | 参考项目按 MIT 项目发布物处理。未单独确认镜像授权，保留上游直连和本地导入 |
| Beat This!（依赖） | [1.1.0](https://github.com/CPJKU/beat_this)，[final0.ckpt](https://cloud.cp.jku.at/public.php/dav/files/7ik4RrBKTS273gp/final0.ckpt) 对应本地 `hub/checkpoints/beat_this-final0.ckpt`。与 MuScriptor 权重分开校验 | 参考项目记录代码与权重 MIT。时间网格处理与主模型设备分开核验 |

下表为参考项目与本仓库清单的匹配结果。V2 和 Aug 各自的两份解包文件已经逐字节重算 SHA-256。其余行比对清单，未重新下载、读取全部大权重或证明镜像在线。Piano 对照 `scripts/runtime-weights-lock.json`，其余对照 `buildModelRegistry()` 和 `engine/dettato-lock.json`。

| ID | 字节 | SHA-256 |
| --- | ---: | --- |
| piano_transcription | 171,966,578 | `c3fa9730725bf4a762f1c14bc80cd5986eacda01b026f5a4a2525cd607876141` |
| aria_amt | 446,577,344 | `089d3129dbe93246aeda55efe668c8a48af08afaf9dd15c64cef0a07c0fb30a4` |
| transkun_pt | 56,408,978 | `50a80010effc2a59ffcd068a95cd2b29bd7f23a27a3515bc3ccd209c89a3d44c` |
| transkun_conf | 782 | `d3d989214eb148230ee5df476d994dcde6af595904d3f968f1221d2e3bea5ac6` |
| transkun_v2_aug | 50,694,377 | `f61ebf6467d89081fde9728b659895a3e3d65b4c89516964178967167fae6590` |
| aug_pt | 56,423,254 | `8bd6b4b5ddf9ce8c5f296a57859eec9f166cd337c35245ec2a2576d90be68c4c` |
| aug_conf | 782 | `d3d989214eb148230ee5df476d994dcde6af595904d3f968f1221d2e3bea5ac6` |
| beat_this | 81,058,141 | `8c328b45f59d8dd3dff219253ff6a8d6482be57d0133a29140e2febbf8eb8331` |
| muscriptor_small | 411,888,600 | `bbd482c786b895cf7d8f44185073d951adae2ebb8a66f82ca84cd1f84569549c` |
| muscriptor_medium | 1,228,144,472 | `ac80adbdf85d87231735fd948af7013441c0afced316c4e9067fd5d8a7fb97ec` |
| muscriptor_large | 5,465,642,136 | `ac4eb6ea87dfc26b6ca6b954c6b967ab87ad4c7d08e078b25214f13ed051f397` |

安装时须先核对层级。下载归档比对 `transkun_v2_aug`，解包后逐件比对 `aug_pt`、`aug_conf`。已有校验通过的文件可重用，断点续传完成后仍须校验整件，不能因目录存在就标为可用。

## MuScriptor 配置与输出

| 权重固定版本 | 维度 / 注意力头 / 层数 / 词表 | 参考配置 SHA-256 | 本地生成配置 SHA-256 |
| --- | --- | --- | --- |
| [small](https://huggingface.co/MuScriptor/muscriptor-small/tree/8c127f603b807520fa465c838e9bfee8a91ada4e) | 768 / 12 / 14 / 1393 | 124 B `3008fc481e4a1cd978e337eb3759260c270892204db5039235ac939e1f42aeb2` | 71 B `25530a5b1b96f37843c50e57a0249c7feb91275b50dc76790b5a40a6822d114c` |
| [medium](https://huggingface.co/MuScriptor/muscriptor-medium/tree/f32236969308476e01fd3aae67357de5feb05a2d) | 1024 / 16 / 24 / 1395 | 126 B `43e13a70fc9ae0af36b7447c06f3eac2282daeb69d79c1ff840ede7fdaa26a3b` | 72 B `db109dd30a0c9d578b239e701e690a1a098be686a76e2114a616a0ecde504d0a` |
| [large](https://huggingface.co/MuScriptor/muscriptor-large/tree/8809fdfbed2affa7ade94a7059e746e3880720e7) | 1536 / 24 / 48 / 1395 | 125 B `16bedd02b18770e43740419b0d5777f231047e96e8987f498e8a1123c39c9852` | 72 B `a8cb13c80d3be10e6afe916a824293699e9566d6c21dc1c372af2011a5099dbf` |

- 本机三份配置解析出的四个数字与参考版内置架构相同。原始 JSON 字节不同，不能标作已通过上游配置文件原件校验。当前 `engine/engine_muscriptor.py` 只为缺失项生成配置，损坏的现有配置应单独诊断。
- 对 [参考运行库](https://github.com/muscriptor/muscriptor/tree/8a1ef88672cc23c26619adaff37ec48d82c0b906) 比较 LF 规范化源码。两版 `tokenizer/mt3.py` 的 Git blob 均为 `c056a483e652759cefd96d393ebe9171a65d2793`，支持 `forbidden_token_ids`。但 `tokenizer/notes.py`、`transcription_model.py` 及 `events.py` 不同。已装事件模块与本仓库补丁 SHA-256 均为 `aa74a1693c3a686386aaa6b5cebd2b36441538629386f7df284a2cc49e589774`。
- 参考版以确定性解码为默认，显式检查 `BeatGrid.with_onset_delay`、乐器屏蔽与新 MIDI 写出接口。本地可选采样模式温度默认 0.9，保留原录音零点并按本地时序、速度图与后处理交付 MIDI。相同权重不能推出输出逐音一致。更换运行库前应用同段音频核对首音、末尾、悬挂音、乐器 program 与速度事件。
- Aria 上游依赖声明含不固定的 ariautils 和较旧 torchaudio 上限。Windows CPU 装配先指定配套 Torch 版本，再对两个固定提交校验源码 ZIP 并独立安装，避免改写 ABI。摘要在 [装配脚本](../scripts/bundle-python312.js)。

## D2 和 D3 安装与执行边界

**TransKun** 在 `main/models.js` 校验归档及两个成员，`main/model-install.js` 发布临时目录。运行时再次校验 `checkpointMSimplerAug/checkpoint.pt` 和 `model.conf`，向同一个 CLI 传入 `--weight` 与 `--conf`，音频预解码为 44.1 kHz。换回 No Ext 时无需移动 Aug 文件。仍要实操验证占用、撤销、卸载后默认版可用、重击和跨分段长踏板没有二次延音。

**原音和弦** 使用 [Tsumugi-Chords](https://github.com/anime-song/Tsumugi-Chords) 与 [SheetSage2-Refined](https://github.com/anime-song/SheetSage2-Refined)。代码 MIT，[和弦权重](https://huggingface.co/anime-song/Tsumugi-Chords) 与 [节拍及调性权重](https://huggingface.co/anime-song/SheetSage2-Refined) 标注 CC BY-NC 4.0。通过资源页明确同意后按需获取，基础安装包不带这批权重。

| 子树 | 固定版本 | 件数 | 字节 |
| --- | --- | ---: | ---: |
| Tsumugi-Chords | `755b1e2a3838853c66321dfe29a5fc2c7bf0c325` | 17 | 184,940 |
| SheetSage2-Refined | `edb9e7562be134aac92d1eadf5bfe868453d9386` | 22 | 247,179 |
| chords | `a6731e1eea7353773188421702ff67049a84ce7a` | 6 | 68,611,321 |
| keys | `e36ce4fc3c355e7a4e740ef1797275107b7ea257` | 10 | 2,778,933,215 |

[本地 55 项](../engine/tsumugi-assets.json) 的相对路径、来源版本、下载地址和摘要与[参考清单](https://github.com/mason369/music-to-midi/blob/2ace2041f78e7bc180cb24d26b427fc886c614df/resources/tsumugi-chords.json) 逐项匹配。另核对 Hugging Face 固定版本 16 项长度和 8 项 LFS SHA-256。总计 2,847,976,655 B，约 2.85 GB 或 2.65 GiB，安装界面以缺件合计为准。最大文件 `keys/sheetsage2/model.safetensors` 为 2,708,194,940 B，要验证超过 2 GiB 的分片续传与校验，避免 32 位有符号截断。

`main/model-packs.js` 要求确认条款，`main/models.js` 在主进程拒绝未确认请求。普通转录勾选原音和弦且资源可用时才请求分析。`engine/engine_chords.py` 每次校验 55 项，只把校验成功的代码复制到临时目录，在独立 CPU 进程指定两组本地权重并关闭 Hugging Face 联网。参考版使用单张 CUDA，本地选 CPU 并限制线程，900 秒超时。四组时间轴各最多 8192 项，截断会返回标识，不写入音符。待独立核实的项目包括缺件重试、CPU 高峰、长曲截断提示及取消后基础转录交付。

## 已有执行证据及未验收范围

- 同机 QA 的 `d4-keyset.json` 中三档 MuScriptor、Piano、Aria、TransKun 默认版与 Dettato 均返回 CUDA、退出 0，各 12 个音符。`d4-aug.json` 中 Aug 的 CUDA 和 CPU 分别为 23,128 ms 和 19,490 ms，各 12 个音符。短片结果包含冷启动和准备阶段，不能用于断言加速比。Beat This! 的独立设备没有实测记录。
- `h345/model-sources.json` 留存 11 项权重或归档比对、三组配置、四个运行库源码差异、八个 Dettato 文件与 55 项清单核验。复核命令为 `node <QA>/h345/verify-model-sources.cjs <已授权本地模型目录>`，使用固定版本的只读摘要快照。
- 后续 d3-stage.jsonl 记录非缓存安装校验通过，共 55 项、2,847,976,655 字节，耗时 311,505 ms。d3-ensemble.json 对应 29 秒样本，39 拍、5 段，其中 3 段为无和弦标记 N。该记录仅证明这次本机执行，未据此推定识别准确率或额外分发权，未把该模型加入基础安装包。
