# FuFumidi 7.8 语音与翻唱资源

在「资源 → 模型管理」选择 GPT-SoVITS 合成台词，或选择 RVC 转换录好的人声。点击「来源页」会打开作者页面。只有列出具体下载项的版本支持在应用内安装。角色权重、检索索引和参考录音均不随应用分发。

| 资源 | 来源页 | 可按需安装 | 仅链接 |
| --- | ---: | --- | ---: |
| GPT-SoVITS | 26 | 11 个来源、13 套 GPT 与 SoVITS 权重 | 15 |
| RVC | 17 | 7 个来源、111 套权重与检索索引 | 10 |

**语音合成**　V2 有赛马娘和中野二乃 A。V2 Pro 有五条悟、小叽、昔涟和唐语歌。V2 Pro Plus 有流萤和[《孤独摇滚》](https://huggingface.co/lpkpaco/Bocchi-The-Rock-GPT-SoVITS-Models)三位角色，后者的 V4 仅在来源页查看。V5 Turbo 有中野梓和碧蓝航线，V5 Dev 有碧蓝航线。[碧蓝航线的 933 个训练音色 ID](https://huggingface.co/Moear/AzurLane-GPT-SoVITS-V5turbo)按版本共用权重。使用时请自备有权使用的参考音，并检查本地合成运行环境。缺少基础文件时选对应版本「补齐组件」。本地角色缺少 GPT 或 SoVITS 时，需补齐同一版本的两份权重。

**翻唱**　[Moear](https://huggingface.co/Moear/AzurLane-RVC-v2) 提供碧蓝航线日配 50 套，[mrmocciai](https://huggingface.co/mrmocciai/genshin-impact) 提供原神日配 48 套，[Cinnamomo](https://huggingface.co/Cinnamomo/rvc_models) 提供蔚蓝档案和原神 9 套，Richopera 提供鸣潮 4 套。另有 7 个基础音色和 RVC 专用的 HuBERT、RMVPE 组件。社区索引只供检索。下载的角色缺少索引或校验失败时，移除该项后重新下载。用户自行导入的音色沿用原有管理方式。

## 授权和待核实项

- 请先查看每个来源的使用条件。仓库许可证不能代替角色、声音和素材授权。例如[五条悟的作者说明](https://huggingface.co/abbuibuibui/gojosatoru)对 Apache-2.0 的适用范围另有说明。[Richopera](https://huggingface.co/Richopera/phrolova-en-rvc-v2/blob/main/LICENSE.md) 要求个人非商业使用并署名。[AI Hobbyist V2 汇总页](https://huggingface.co/AI-Hobbyist/GPT-SoVits-V2-models)另有禁止商用和二次分发的说明。
- 碧蓝航线两套语音权重与 50 套翻唱音色、中野梓和中野二乃 A 的授权范围仍需向作者核对。Cinnamomo 的语种未标明。请仅在已获授权且信任文件来源时下载。
- 部分论坛隐藏下载内容。[中野三玖](https://huggingface.co/Skttttt/GPT-SoVITS-Miku-Nakano-V3)需在原站申请访问。草薙宁宁的模型版本、ACGNAI 资源页和哥伦比娅的实际权重链接仍待核实。ArkanDash 日配与芙宁娜英配只有压缩包，未独立核验包内权重和索引。其余仅链接项目也未核验包内文件或完成试听。

2026-12-27 核对了 43 个来源页的公开信息、270 个文件的版本、字节数与原站 SHA-256 元数据，以及 6 份 JSON 的内容校验值。本次核对未运行角色权重。页面可访问不代表一定能取得模型或成功合成。

离线复核命令为 `node --test test/voice-sources-audit.test.js`。
