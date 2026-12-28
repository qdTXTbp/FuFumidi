# FuFumidi 7.8.2 · DiffSinger 声库核对

截至 2026-12-28，资源中心可直接安装 **179 个声库**，包括 19 位原创歌手、89 个《原神》角色和 71 个《崩坏：星穹铁道》角色。本次增加 11 位原创歌手，米哈游角色数量不变。打开「资源中心 → 模型管理 → DiffSinger」，先检查引擎，展开歌手卡的「来源与许可」，再决定是否下载。软件不附带这些声库、角色音频或 OpenUtau 插件。

| 界面 | 能做什么 |
| --- | --- |
| 下载、修复 | 由主进程按清单获取原包，检查文件长度和 SHA-256。需要独立声码器时显示合计下载量。 |
| 已安装 | 本地可以找到必需文件和匹配的声码器。检查不加载全部 ONNX，也不核验用户手动导入包的来源。 |
| 试听 | 用本地引擎合成一个音节。检查发声无需新建工程。单音通过只说明这套组合能完成该次推理。 |
| 更多配布 | 前往作者或社区页面。需自行查阅条款、选择对应版本并导入，页面链接不计入直装包数。 |

## 7.8.2 新增直装歌手

在「原创歌手」中搜索歌手名即可找到下列版本。点击下载后，软件从作者的公开发布页获取原包。下表中的语言表示随包附有相应词典，合成效果取决于输入与声库。请先参考作者的使用规约。

**琅和齑禁止将合成结果送到 RVC、SVC 等变声工具，也禁止向他人提供声库使用接口或网络服务。** 两个声库只限个人非商业创作，公开发布应显著标明 AI 合成、歌手名和 DiffSinger。不得再分发声库、将输出用于训练或采样、修改权重或蒸馏模型。广告收入、政治宣传等限制详见原包 `LICENCES-zh-250112-NC-NS.txt`。

| 歌手与作者发布页 | 词典与声码器 | 使用要点 |
| --- | --- | --- |
| [琅 Lang 1.0](https://github.com/BaiShuoQwQ/DiffSinger_VoiceBanks_release/releases/tag/lang_V1.0) | 中、日，内置 2025.02 | power、soft 两种声线。禁止变声及对外提供合成接口。 |
| [齑 Ji 1.0](https://github.com/BaiShuoQwQ/DiffSinger_VoiceBanks_release/releases/tag/ji_V1.0) | 中、日，配装 2024.02 | 禁止变声及对外提供合成接口。 |
| [謡子 Yoko 0814](https://github.com/BaiShuoQwQ/DiffSinger_VoiceBanks_release/releases/tag/Yoko_V2.0) | 中、日，内置 2025.02 | 白烁免费发布的 V2.0，允许把合成波形用于变声。限非商业使用，公开时标明 AI 合成、歌手名和 DiffSinger。先读随包 `LICENCES-zh-250112-NC.txt`，再分发须遵守完整性、免费获取、来源和条款告知等要求。 |
| [翋呗 LaBei Rasubeku 1.1](https://github.com/KakaruHayate/LaBei4DiffSinger/releases/tag/v1.1.0.1) | 中文，配装 2024.02 | 请读[移植者的授权说明](https://github.com/KakaruHayate/LaBei4DiffSinger#readme)，遵循 UTAU 中华组公共规约。需要额外许可时联系原作者。 |

[Team BRAPA 的 i4 发布页](https://github.com/Team-BRAPA/diffsinger-models/releases/tag/i4)提供以下 7 包。每包均含中、日、英词典和 `tgm_hifigan_v110` 声码器。个人非商业使用须注明 Team BRAPA 和所用歌手，禁止非官方再配布和未经许可的模型训练。请查看[作者的条款指引](https://github.com/Team-BRAPA/diffsinger-models#terms-of-use)、各包 `tou.txt` 以及声码器的 CC BY-NC 4.0 许可。

| 歌手 | 声线数 | 要点 |
| --- | ---: | --- |
| Apollo 1.1.0 | 6 | 男中音。使用 Apollo Legacy 前还应阅读随包 `ToS.txt`，另有政治宣传等限制。 |
| Evelyn 1.1.0 | 1 | 成熟女声。 |
| Yohji 1.1.0 | 1 | 柔和内敛。 |
| Kyoumishii 1.2.0 | 4 | 明亮高音。 |
| REO 1.2.0 | 4 | 中性音色。 |
| Umidaji 1.2.0 | 7 | 轻柔音色。禁止成人内容及相关露骨视觉表现。 |
| Pururu 1.1.0 | 4 | 表现力丰富。禁止成人内容及相关露骨视觉表现。 |

## 7.8 原创歌手及作者入口

下表列出原有的 8 个直装包和 7 个作者入口。单音实测采用 CPU，在独立测试目录完成。表中许可只列使用前应优先核对的事项，具体以对应版本随包条款及发布者说明为准。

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

2026-12-28 通过 [ModelScope 发布者目录](https://www.modelscope.cn/models/aihobbyist/ACG-DiffSinger-VoiceDB/files) 的公开 API 复核，171 个 ZIP 的路径、长度和 SHA-256 都与[本地快照](../main/diffsinger-ms-catalog.js)一致。经[安装清单](../main/diffsinger-packages.js)筛选后可按角色请求 160 包。下列两个样本做过完整包校验、安装和 CPU 单音测试，其余条目只核对清单字段。

| 类别与条款 | 可请求 | 单音实测 | 排除项 |
| --- | ---: | --- | --- |
| [原神](https://www.ai-hobbyist.com/thread-829-1-1.html) | 89 | 芙宁娜 | 97 条中有 8 个占位包 |
| [崩坏：星穹铁道](https://www.ai-hobbyist.com/thread-884-1-1.html) | 71 | 花火 | 74 条中的可可利亚、帕姆、昔涟缺少共用声学模型 |

上述同人声库按发布者要求限非商业二次创作，禁止二次配布，发布视频注明模型训练者。[流浪者 · 朔](https://www.bilibili.com/video/BV11m421L7SH/)是独立日语来源入口，未计入这 160 包。本次未核实其附件或授权，需单独确认。

## 其他配布包的兼容提示

[TIGER DS v106](https://github.com/spicytigermeat/tiger_diffsinger/releases/tag/v106)有两层压缩。打开外层包，取出 `Voice Library/TIGER_DS_v106.zip` 再导入。内层有 7 个音色和专用声码器。无需在 FuFumidi 运行外层 DLL。先查看内层 `extra/LICENSE.md`，商用需另购授权。该版本仅核对目录、配置和说明，未试听。

## 离线检查与复核

1. **组件未就绪**时先在联网环境安装缺失组件。已有完整本地声库和运行环境后，试听走本机推理。目录可离线读取，在线修复与打开外部来源仍需网络。
2. **声库缺件**时核对根目录与 `dsdur` 的 `dsconfig.yaml`、声学/语言/时长模型、音素表、词典及配置引用的语言表和音色文件。引用可指向声库内的上级目录。时长、音高和表现参数模型可能各自附带同名的 `.emb` 音色文件，维度与声学模型也可能不同。请保留原包目录结构，避免将这些文件合并或互相覆盖。手动导入成功后仍应试听验证。
3. **声码器缺件**时可导入原始 `.oudep`。两个 OpenVPI 版本均为 44.1 kHz、步长 512、128 个梅尔频带。若声库已声明自带声码器，须修复其 `dsvocoder`，安装外置包无法补齐损坏的自带模型。
4. **校验不符**时重新获取对应版本。主进程先核对精确长度和 SHA-256，再解压到临时目录，确认结构后安装。来源更新导致摘要改变时需重新核对清单。手动导入没有已知摘要可比对，务必核实来源。

7.8 原有的 8 个原创声库、2 个角色样本和 2 个声码器均已复算原包摘要及长度，与[歌手清单](../main/diffsinger-singers.json)、角色快照及[依赖清单](../main/diffsinger-deps.json)相符。

7.8.2 新增的 11 包都核对了 ZIP 目录、配置文件、必需模型与词典引用和声码器依赖。对翋呗、琅、齑和謡子复算了整包 SHA-256，并补入[旧版手动导入识别表](../main/diffsinger-legacy-imports.json)。Team BRAPA 的 7 包采用作者发布页提供的 SHA-256 和文件大小，安装时再校验完整文件。文件核对不能保证每种语言、声线都能正常发声。

在仓库根目录运行 `node --test test/diffsinger-audit.test.js test/diffsinger-install.test.js test/diffsinger-singers-782.test.js` 可离线检查清单、条款提示、多声线目录及临时测试包的校验、缺件、取消与并发处理。该命令不会下载声库，也不会复测真实歌手的推理效果。
