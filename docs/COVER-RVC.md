# 翻唱：RVC 变声 + 导入模型（取代 GPT-SoVITS / DiffSinger 接 RVC）

> 一句话：**一首歌进去，分离出人声，用你导入的模型把人声换成目标音色，混回伴奏，成品出来。**
>
> 与旧链路最大的三处不同：
>
> 1. **不再有 GPT-SoVITS**（纯 TTS 硬凑旋律那套）和 **DiffSinger 接 RVC**（先合成再变声）；
>    翻唱只有一条音色路线：**RVC 变声转换**。
> 2. **扒谱与歌词环节整段删除**：RVC 是「把原唱的人声换成另一个音色」，旋律、节奏、咬字
>    本来就来自原唱，不需要知道歌词也不需要音符表（`cover_notes.py` 仍在，调教/扒谱自己用）。
> 3. **应用不内置模型、不代下载**（授权见下），音色由用户**导入**。
>
> 引擎：`engine/engine_rvc.py`（变声）+ `engine/engine_cover.py`（编排）。
> 界面：导航「翻唱」（`ViewCover.vue`）+ 模型管理「翻唱模型」分类（`components/cover/RvcModelPanel.vue`）。

## 四步工作区

1. **导入与分离**。整曲可选择已安装的分离模型，单独导出人声和伴奏。已有干声可直接试唱，也可配对一份从同一时刻开始的伴奏。音轨文件保留在本机。
2. **选声试唱**。选择有使用授权的本地 RVC 音色，设置移调、检索、辅音保护和变声比例。点放大镜可按名称、架构或标签查找并置顶音色。每个音色可添加 12 条本地参考录音，也可将干声选区绑定为参考。点击圆点选择对照人声。参考录音仅在本机用于听感比较，不参与推理或随草稿导出。
3. **分句修整**。单击波形定位，拖选后可循环试听，或用 A、B 标记范围。试听按原曲时间截取 0.1 至 15 秒。按“设为乐句”添加至少 0.25 秒的区间，可指定主唱、合唱和半音数。没有分段时转换整曲，有分段时仅转换所列区间。点分段旁的「试唱」生成单句，长于 15 秒时试听前 15 秒。通过时间轴下方的「A 原句」「B 转换后」切换同一段人声，「参考」单独播放已绑定的录音。切换原曲、原始人声、翻唱人声、伴奏和混音时保留播放位置。超出片段范围时回到该片段起点。
4. **混音导出**。有伴奏时，导出混音、干声、原始人声和伴奏四份 WAV。单独人声只导出干声。变声比例在转换后调整，混音改动可复用变声缓存。同名结果自动编号。试听和整曲各保留最近 12 条历史记录。另存草稿会保存音频引用、分段、试听时长、混音参数和历史记录。重新打开后需要重新确认授权。

## 链路

```
源音频 ─┬─ 分离（music2midi.py separate，与「音频处理」面板同一个入口）→ vocals / instrumental
        │
        ├─ 变声（engine_rvc.py convert：导入的 RVC 模型整轨转换）→ rvc/dry.wav
        │
        └─ 混音（engine/cover_mix.py：能量配平 + 吐字 EQ + 压缩 + 混响）→ <名称>.wav
```

命令行等价物：

```bash
python engine_cover.py all 歌曲.flac --outdir 输出目录 --rvc-model <模型 id> \
    --transpose 0 --f0-method rmvpe --index-rate 0.3 --device auto
```

子命令：`analyze`（只分离）/ `convert`（只变声）/ `mix`（只混音）/ `all`。

## 模型从哪来：导入（不内置、不代下载）

### 授权：**CC-BY-NC-4.0**

两个社区仓库都是 CC-BY-NC-4.0（**禁止商用**、**必须署名训练者**）：

| 仓库 | 内容 | 状态 |
|---|---|---|
| <https://www.modelscope.cn/models/aihobbyist/RVC_Model_Collection> | RVC 裸权重：959 个角色（`48k（新版）/作品/{中文\|英语\|日语\|韩语}/角色/` + `40k（旧版）`） | **已接入目录** |
| <https://www.modelscope.cn/models/aihobbyist/ACG-DDSP-Model> | DDSP：255 个 **`.sf_pkg`**（SVC-Fusion 专用封装） | **挂起**：不是裸权重，见下 |

所以应用**不做一键下载**：目录只做索引（把用户送到 ModelScope），下载由用户自己完成，
再「导入」进应用。界面顶部常驻授权提示条；成品目录里的 `说明.md` 也写明许可与署名。

### 目录快照（`main/rvc-catalog.json`）

`scripts/build-rvc-catalog.js` 拉 ModelScope 文件树，产出精简索引（1214 条 / 433 KB）：

```
{ id, name（角色）, work（作品）, lang（语言）, sr, gen, engine, pth, pthSize, index, indexSize }
```

- 内置快照 → 打开即有、可离线浏览；「刷新目录」才联网重写缓存（`<数据根>/rvc-catalog.json`）。
- 界面按**语言**（中文 222 / 英语 211 / 日语 202 / 韩语 140 / 未标语言 184）+ 作品筛选 + 搜索。

### 导入三种形态

| 形态 | 行为 | 说明 |
|---|---|---|
| 选文件夹 | **登记引用，不复制** | 权重 + index 近 180MB/角色，复制纯属浪费磁盘 |
| 逐个选文件 | 复制到 `<模型目录>/rvc/<id>/` | 元数据手填（扩展名先自动归类） |
| 导入 zip | 解压到应用目录再识别 | 散文件没有可引用的家 |

★ **引用式导入删除时只注销条目，不动用户的原文件** —— 那可能是他的下载目录
（`main/rvc.js` 的 `remove()` 只在 `dir` 位于 `rvcRoot` 之下时才物理删除）。

每个模型一份 `model.json`：

```json
{ "id": "rvc-nene", "name": "ねね", "engine": "rvc", "version": "v2", "sr": 40000,
  "dir": "D:/…/下载/ねね", "files": { "model": "nene.pth", "index": "added_IVF….index" },
  "defaults": { "transpose": 0, "indexRate": 0.3, "rmsMixRate": 0.25,
                "protect": 0.33, "f0Method": "rmvpe", "chunkSec": 60 },
  "source": "folder", "lang": "日语", "work": "原神", "importedAt": "…" }
```

★ **探测值只是候选**：权重里真正写着什么只有加载才知道。`engine_rvc.py probe`
用 torch 读出真实的 `version` / `f0` / `tgt_sr`，**与清单不一致就回写清单**（界面「校正」按钮）。

## 参数（界面：常用 + 高级折叠）

常用：变调（半音）、f0 算法、index 检索比例、清晰度（混音配平 dB）、设备。

高级（默认折叠）：

| 参数 | 默认 | 说明 |
|---|---|---|
| `rmsMixRate` | 0.25 | 包络混入（1 = 完全用原唱包络） |
| `protect` | 0.33 | 保护清辅音/气声（0.5 最保险，低了电音、高了哑） |
| `chunkSec` | 60 | 分块秒数（长歌分块转换，防显存爆） |

★ **上游没有的参数就不给旋钮**：老版 RVC 的 `filterRadius`（中值滤波半径）在当前上游
`infer/vc/pipeline.py` 里已经不存在，所以界面/CLI/清单里都**没有**这一项 ——
留一个点了没反应的参数比不留更糟（`tests/test_rvc_vendor.py` 会盯着上游，
哪天它回来了我们再补）。

## 7.1 翻唱推理资源

翻唱页的「高级 → 推理资源目录」可以指定可信的本地资源。选择父目录，其中应有 hubert_base 文件夹，包含 config.json、预处理配置和 HuBERT 权重。选择 RMVPE 时还需同级 rmvpe.pt。PM 使用 Praat 的音高分析，缺失 RMVPE 时可手动切换。此版本引擎只提供这两项，旧预设里的 Harvest 或 Crepe 在读取时改用 RMVPE 并提示，其他参数保留。

未指定目录时，分别查找编码器与音高模型。先检查音色目录中的 assets/hubert_base 和 assets/rmvpe.pt，也支持直接放在音色根目录的 rmvpe.pt。然后检查 FUFUMIDI_RVC_HUBERT 和 FUFUMIDI_RVC_RMVPE 指定的目录、RVC 推理包的 assets、模型根目录的 rvc/assets，最后检查引擎自带路径。手动选择的目录会优先于以上来源，恢复自动查找可取消覆盖。该设置不会写入可复用的音色预设。

推理包使用 kind=rvc，默认匹配 CPython 3.12。压缩包根目录应包含 site-packages，可附带 assets/hubert_base 和 assets/rmvpe.pt。当前上游在加载推理管线时直接导入 faiss 和 parselmouth，两者都应打入依赖包。还需要可用的 torch、transformers 4.x、librosa、scipy、soundfile、soxr 和 numpy。RVC 专用依赖只供翻唱进程使用。角色权重由用户导入，本次验证未分发任何真实音色。

## 引擎：`engine_rvc.py` + `engine/rvc/adapter.py` + vendor

```
probe   --model <dir>            读权重实际 version / f0 / 采样率
convert <in.wav> --model <dir> --out <wav> …   整轨变声
```

进度/结果协议与全引擎一致：`###PROG {json}` / `###RESULT {json}`（失败 = `ok:false` + 退出码 0）。

**推理照搬上游**：`engine/rvc/vendor/rvc/` 是 RVC 官方仓库 `main @ 81eed5e`（2026-08-04，MIT）
的**原样副本**（10 个 .py，约 2.9k 行），`engine/rvc/adapter.py` 只做薄适配：

1. 参数翻译成上游 `Pipeline.pipeline(...)` 的入参；
2. 长音频按**低能量点**切段（思路照搬上游 `opt_ts` 的选点方式），避免整首一次性进出显存；
3. 用 soundfile 做 IO（不搬上游 `infer/audio.py`，它依赖 ffmpeg + PyAV）。

模型加载逐行照搬上游 `get_vc`：`tgt_sr=config[-1]`、`config[-3]=emb_g.weight.shape[0]`、
`(version, if_f0)` → 四类合成器、`del net_g.enc_q`、`load_state_dict(strict=False)`。
`tests/test_rvc_vendor.py` 与上游源码**逐字节**比对 vendor 文件，并比对合成器映射表、
`x_pad/x_query/x_center/x_max` 取值；上游源码不在时 SKIP（不假装通过）。

DDSP 本轮只留接口（清单能存 `engine:"ddsp"`、界面能显示，选了会提示「尚未支持」）。

## 断点续跑（沿用既有机制）

| 步骤 | 产物 | 复用条件 |
|---|---|---|
| 分离 | `sep/src_Vocals.wav`、`src_Instrumental.wav` | 文件在（`--vocals/--instrumental` 可外部指定） |
| 变声 | `rvc/dry.wav` + `rvc/dry.meta.json` | 音色、编码器、所用音高权重、人声、推理代码和参数一致，且成品摘要匹配 |

`--no-resume` 强制重算；`state.json` 记录进度。

### 分段、缓存与恢复

- 人声输入按块读取，使用连续重采样与绝对采样位置拼接。相邻推理块保留上下文并交叉淡化，写入前检查时长和无效采样。完整暂存文件校验通过后才替换干声。
- 同一任务连续使用同一音色时，复用已加载的网络和编码器。切换音色后只保留当前网络。相同输出的分段缓存可以跨任务复用。合唱会分别计算两个声部，命中数按声部计，音色加载次数只计本次读入的网络。
- 开始分离前检查所需音色及合唱权重。重新导入后刷新列表，原有区间和参数仍可编辑。重试时可以只改一个区间，同名成品自动编号。
- 发布检查使用 scripts/check-rvc-bundle.cjs，可传入 app.asar.unpacked/engine 路径。对照上游时把 RVC_TEST_UPSTREAM 设为固定版本的参考目录。参考文件和运行库均不进入源码快照。

## 已经删掉的（GPT-SoVITS 全套）

`engine/engine_gpt_sovits.py`、`engine/gsv_env.py`、`engine/gsv_align.py`、
`engine/tests/test_gsv_channel.py`、`main/gpt-sovits.js`；
`main/cover.js` / `main/models.js` / `ViewCover.vue` / `ViewModels.vue` / `preload.js` /
`types/ipc.ts` / i18n 里的 GSV 分支与文案；模型管理的「GPT-SoVITS 音色」分类。
`engine_cover.py` 的 `--voicebank` / `--gsv-*` / `--lyrics` / `--bpm` / `--steps` 一并移除。

## 相关文件

| 文件 | 作用 |
|---|---|
| `engine/engine_cover.py` | 编排 + 进度/结果协议 + 断点续跑 |
| `engine/engine_rvc.py` | RVC 推理（probe / convert，含依赖自检） |
| `engine/rvc/adapter.py` | 薄适配层：参数翻译 + 低能量点切段 + soundfile IO |
| `engine/rvc/vendor/rvc/` | 上游 RVC 推理代码（MIT，**一行未改**，见同目录 README） |
| `main/rvc.js` | 模型注册表：导入 / 列出 / 删除 / probe / 目录 |
| `main/rvc-catalog.json` | 目录快照（`scripts/build-rvc-catalog.js` 生成） |
| `main/cover.js` | 翻唱 IPC（选歌、跑、取消） |
| `frontend/src/views/ViewCover.vue` | 翻唱页 |
| `frontend/src/components/cover/RvcModelPanel.vue` | 翻唱模型：导入 + 已导入 + 在线目录 |
| `frontend/src/views/ViewModels.vue` | 模型管理（新增「翻唱模型」分类） |
