# FuFumidi 7.8 · DiffSinger 声库核对

核对日期为 2026-12-27。打开「资源中心 → 模型管理 → DiffSinger」。先检查引擎，展开歌手卡的「来源与许可」，再决定是否下载。软件不附带这些声库、角色音频或 OpenUtau 插件。

| 界面 | 能做什么 |
| --- | --- |
| 下载、修复 | 由主进程按清单获取原包，检查文件长度和 SHA-256。需要独立声码器时显示合计下载量。 |
| 已安装 | 本地可以找到必需文件和匹配的声码器。检查不加载全部 ONNX，也不核验用户手动导入包的来源。 |
| 试听 | 用本地引擎合成一个音节。检查发声无需新建工程。单音通过只说明这套组合能完成该次推理。 |
| 更多配布 | 前往作者或社区页面。需自行查阅条款、选择对应版本并导入，页面链接不计入直装包数。 |

## 原创歌手

下表覆盖计划的 15 位歌手。单音实测采用 CPU，在独立测试目录完成。表中许可只列使用前应优先核对的事项，具体以对应版本随包条款及发布者说明为准。

| 歌手和条款 | 获取与核对结果 | 使用要点 |
| --- | --- | --- |
| [CHiAKi 1.8.3](https://chiaki.ch/en/character/chiaki) | 直装，含声码器，单音通过 | 发布标注 CHiAKi，不单独转发声库。 |
| [绮萱 Qixuan 2.7.0](https://github.com/yqzhishen/qixuan-diffsinger/blob/main/terms_of_use/Terms_of_Use.zh-CN.md) | 直装，配装 2025.02，单音通过 | 公开标注 AI 合成、绮萱和 DiffSinger。不得把合成音频用于训练或采样库。 |
| [浅律 Asaritsu 2.0](https://github.com/KakaruHayate/Asaritsu4Diffsinger#readme) | 直装，含声码器，单音通过 | 声库采用 CC BY-NC-SA 4.0。另有禁止模型蒸馏等要求。 |
| [试作音Demo 4.5.1](https://github.com/tuskinekinase/shisakunedemo_ds/blob/HEAD/LICENSE_zh) | 直装，含声码器，已核包并安装 | 公开标注 AI 合成、歌手和 DiffSinger。线下活动及商业使用先核对授权。 |
| [柠檬君 Alemon 3.5](https://github.com/tuskinekinase/alemon_ds/blob/HEAD/LICENSE_zh) | 直装，含声码器，已核包并安装 | 公开标注 AI 合成、歌手和 DiffSinger。与试作音一样，不得将合成音频用于训练或采样。 |
| [狸安 Ria 0.4 TPSE](https://github.com/RibosomeK/RiaDiffSinger#readme) | 直装，配装 2024.02，单音通过 | 发布署名 Ria 或狸安，禁止送入 RVC、SVC 等变声器。 |
| [闇音レンリ Renri Beta](https://github.com/colstone/Yamine_Renri_DiffSinger/releases/tag/Beta_Version) | 直装 Normal hop512，配装 2024.02，单音通过 | 配置只写通用名称。两版共存时本次实测选中 2025.02。[音源守则](https://renri-voice.xxxx.jp/guideline.html)限制再分发，商用须咨询作者。 |
| [波音リツ Ritsu 1.0.1](https://www.canon-voice.com/voicebanks/) | 直装，配装 2024.02，日语单音通过 | 输出按[作者规定](https://www.canon-voice.com/terms/)使用。基于模型重新发布时按包内 readme 注明来源。 |
| [东方栀子](https://dongfangzhizi.top/) | 来源入口 | 本次未核实具体版本、许可或声码器。 |
| [レウィ Lewi](https://kimimaron.wixsite.com/kimimarochan/%E3%83%AC%E3%82%A6%E3%82%A3-diffsinger) | 作者入口 | 选择 OpenUtau 用 DiffSinger 包，先读随包条款。 |
| [危険音激しい](https://booth.pm/en/items/6736488) | BOOTH 入口 | 日语 DiffSinger 版，商品页另附授权说明。 |
| [Kaiz AI](https://www.printmov.com/kaiz) | 作者入口 | 查看 For DiffSinger 栏的版本与授权。 |
| [霖漓](https://www.bilibili.com/video/BV1vCdaYFEmh/) | 配布视频入口 | 本次未核实附件及许可。 |
| [韶羽](https://www.bilibili.com/video/BV1Sm7MzPEVi/) | 配布视频入口 | 本次未核实附件及许可。 |
| [西蓮ガルド Nishiren Gard 2.1](https://github.com/Gardanana/Nishiren-AI-Diffsinger/releases/tag/v2.1) | 作者入口，优先核对 Legacy | 该版与标准版的时长模型不同，未确认标准版适配。 |

**声库索引**可从 [DiffSinger 中文社区](https://www.diffsinger.com/)、[社区声库汇总](https://docs.qq.com/sheet/DQXNDY0pPaEpOc3JN)、[UtauDB](https://utaudb.cc/search.php?software=diffsinger&view=list) 和 [VCPedia](https://vcpedia.cn/DiffSinger) 继续查找。四个索引均不提供统一授权。本次未读取到社区表格内容。

## 角色声库

[ModelScope 发布者目录](https://www.modelscope.cn/models/aihobbyist/ACG-DiffSinger-VoiceDB/files)的[本地快照](../main/diffsinger-ms-catalog.js)生成于 2026-12-27 03:31 UTC。原始记录 171 条，经[安装清单](../main/diffsinger-packages.js)筛选后可按角色请求 160 包。仅对下列两个样本做了完整包校验、安装和 CPU 单音测试，其余条目只核对清单字段。

| 类别与条款 | 可请求 | 单音实测 | 排除项 |
| --- | ---: | --- | --- |
| [原神](https://www.ai-hobbyist.com/thread-829-1-1.html) | 89 | 芙宁娜 | 97 条中有 8 个占位包 |
| [崩坏：星穹铁道](https://www.ai-hobbyist.com/thread-884-1-1.html) | 71 | 花火 | 74 条中的可可利亚、帕姆、昔涟缺少共用声学模型 |

上述同人声库按发布者要求限非商业二次创作，禁止二次配布，发布视频注明模型训练者。[流浪者 · 朔](https://www.bilibili.com/video/BV11m421L7SH/)是独立日语来源入口，未计入这 160 包。本次未核实其附件或授权，需单独确认。

## 其他配布包的兼容提示

以下四包仅核对压缩包目录、配置与随包说明，未加载权重或试听。作者提供的多个发行版可能不同。

- [琅](https://github.com/BaiShuoQwQ/DiffSinger_VoiceBanks_release/releases/tag/lang_V1.0)有 power、soft 两种音色，内含 2025.02 声码器。[齑](https://github.com/BaiShuoQwQ/DiffSinger_VoiceBanks_release/releases/tag/ji_V1.0)需外置 2024.02。两者均有中日词典，随包 `LICENCES-zh-250112-NC-NS.txt` 限个人非商业使用，要求公开标明 AI、歌手和 DiffSinger，禁止二次配布、提供合成服务、模型蒸馏和将合成波形送去变声。
- [TIGER DS v106](https://github.com/spicytigermeat/tiger_diffsinger/releases/tag/v106)有两层压缩。打开外层包，取出 `Voice Library/TIGER_DS_v106.zip` 再导入。内层有 7 个音色和专用声码器。无需在 FuFumidi 运行外层 DLL。先查看内层 `extra/LICENSE.md`，商用需另购授权。
- [Yoko 0814（謡子）](https://github.com/BaiShuoQwQ/DiffSinger_VoiceBanks_release/releases/tag/Yoko_V2.0)有中日词典，内含 2025.02 声码器。随包 `LICENCES-zh-250112-NC.txt` 要求非商业使用及公开署名，允许将合成波形用于变声。完整免费分发另有原始来源、获取途径和许可提示等条件，不能照搬琅、齑的规则。

## 离线检查与复核

1. **组件未就绪**时先在联网环境安装缺失组件。已有完整本地声库和运行环境后，试听走本机推理。目录可离线读取，在线修复与打开外部来源仍需网络。
2. **声库缺件**时核对根目录与 `dsdur` 的 `dsconfig.yaml`、声学/语言/时长模型、音素表、词典及配置引用的语言表和音色文件。引用可指向声库内的上级目录。手动导入成功后仍应试听验证。
3. **声码器缺件**时可导入原始 `.oudep`。两个 OpenVPI 版本均为 44.1 kHz、步长 512、128 个梅尔频带。若声库已声明自带声码器，须修复其 `dsvocoder`，安装外置包无法补齐损坏的自带模型。
4. **校验不符**时重新获取对应版本。主进程先核对精确长度和 SHA-256，再解压到临时目录，确认结构后安装。来源更新导致摘要改变时需重新核对清单。手动导入没有已知摘要可比对，务必核实来源。

本次按[歌手清单](../main/diffsinger-singers.json)、角色快照及[依赖清单](../main/diffsinger-deps.json)复算 8 个原创声库、2 个角色样本和 2 个声码器的原包摘要及长度，12 项均匹配。可在仓库根目录运行 `node --test test/diffsinger-audit.test.js test/diffsinger-install.test.js`，离线检查清单、空目录状态及临时测试包的校验、缺件、取消与并发处理。该命令不会下载声库，也不会复测真实歌手的推理效果。
