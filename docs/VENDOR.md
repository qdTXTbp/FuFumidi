# 内置第三方二进制：版本、来源与指纹

这一页回答一个具体问题：**「这个 7MB 的 wasm / 30MB 的音色库，是哪个版本、从哪来的、改了没有？」**

仓库里有若干不经过 npm 的二进制/压缩 JS（离线可用的前提）。它们没有版本号可查，
一次「顺手更新一下 vendor」的提交就可能让音序器时钟或乐谱渲染静默失效。
所以：**改这些文件必须同时改这一页**（版本 + SHA-256），否则下次没人知道基线是什么。

## 清单（2026-10-06 实测）

| 文件 | 字节 | SHA-256（前 24 位） | 上游 | 版本 |
| --- | --- | --- | --- | --- |
| `frontend/public/vendor/verovio-toolkit-wasm.js` | 7,310,681 | `d794119cd5ea83a3e8358499` | [rism-digital/verovio](https://github.com/rism-digital/verovio) 的 wasm 构建 | **6.3.0** —— npm `verovio@6.3.0` 的 `dist/verovio-toolkit-wasm.js`，**逐字节相同**（2026-10-13 确定） |
| `frontend/public/vendor/js-synth/js-synthesizer.min.js` | 33,086 | `7b3137eb8ac367e996db95ee` | [json-schema-org/js-synthesizer](https://github.com/surikov/js-synthesizer) 1.13.0 | 1.13.0（**代码与上游逐字节相同，只有 CRLF**；见坑 1 末注） |
| `frontend/public/vendor/js-synth/js-synthesizer.worklet.min.js` | 30,283 | `a2afdec5b6ac793627d80624` | 同上 1.13.0，**本地打过补丁**（见下） | 1.13.0 + 补丁 |
| `frontend/public/vendor/js-synth/libfluidsynth-2.4.6-with-libsndfile.js` | 2,371,528 | `8f0cc693731da2d02f13e921` | js-synthesizer 附带的 libfluidsynth 2.4.6 构建（带 libsndfile） | 2.4.6 |
| `frontend/public/vendor/js-synth/fu-seq-clock.js` | 4,251 | `0a2658fb31608df568aa86b3` | **本项目自有**（AudioWorklet 音序时钟） | — |
| `renderer/vendor/soundfonts/GeneralUser.sf2` | 31,281,186 | `f45b6b4a68b6bf3d792fcbb6` | GeneralUser GS（S. Christian Collins） | v1.471（许可证 v2.0，见同目录 `GeneralUser.LICENSE.txt`） |
| `resources/models/audio-tagger/model.int8.onnx` | 27,038,066 | `69304b8a1b96bbe6b7d16c24` | [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 的 audio-tagging 模型（zipformer-small，AudioSet 527 类，int8 ONNX） | 2024-04-15 发布包；CPU 推理，用于自动乐器组探测（方案 B） |
| `resources/models/audio-tagger/class_labels_indices.csv` | 14,675 | — | 同上（AudioSet 标签表） | 同上 |
| `engine/singing/openutau/classic/data/mel.onnx` | 85,404 | `1493ffc868c6fb8b66104e2c` | [stakira/OpenUtau](https://github.com/stakira/OpenUtau)（源路径 `OpenUtau.Core/Classic/Data/mel.onnx`） | 上游 commit `4d26fa51a62effe586e5be036eb46fbe8d550a1b`（2025-11-28「update worldline-r2 model」） |
| `engine/singing/openutau/native/**` | 4.8 MB（6 个平台） | 逐文件映射见 `native/README.md` | [stakira/OpenUtau](https://github.com/stakira/OpenUtau)（MIT） | commit **`04c4e61005`**（2026-09-27，PR #2468 Rebuild Worldline）—— 2026-10-13 用 blob 比对确定 |

改这一页时用同一条命令重新取指纹：

```powershell
# 本机没有 pwsh；python 也不能用裸 python（那是应用别名）
Get-ChildItem frontend\public\vendor, renderer\vendor -Recurse -File |
  ForEach-Object { "{0} | {1} | {2}" -f $_.FullName, $_.Length, (Get-FileHash $_.FullName -Algorithm SHA256).Hash.Substring(0,24).ToLower() }
```

## 必须知道的三个「坑」

### 1. AudioWorklet 那份 js-synthesizer 是本地改过的，不能从 npm 覆盖

`js-synthesizer.worklet.min.js` 与 npm 上的 1.13.0 **不是同一个文件**（30,283 vs 30,300 字节，
不只是换行差异）。改动点在它的消息处理函数：把 `doCallFunction(...)` 的返回值**回传**，
而 `frontend/src/core/synth.js` 的 `callFunction('__fuSeqClockStart')` 依赖这个返回值（约第 564 行）。
用 npm 原版覆盖 → 音序器时钟拿不到返回值 → 播放调度出问题，而且**构建、类型检查、单测全绿**。

因此 `js-synthesizer` 已经**从 `frontend/package.json` 移除**：运行时用的是这份打过补丁的 vendor 文件，
再声明一个 npm 依赖只会让人以为「更新依赖就能更新它」。要升级就手工同步补丁，并在这一页记下新指纹。

**★ 2026-10-13 补充核对（两件事）**：

1. **`js-synthesizer.min.js` 并没有被打补丁** —— 它 33,086 B 对上上游 33,056 B 的那 30 B，
   **全部是 CRLF vs LF**（banner 30 行，每行多 1 字节）。归一化换行后与上游 1.13.0 **逐字节相同**。
   所以**按 SHA 核对会误判主文件也被改过**，要连换行一起归一化再比。
2. **npm 上 js-synthesizer 的最新版就是 1.13.0** —— 「升级到新版就不用打补丁」这条路**不存在**。
   把它移出 `package.json`、只留 vendor 文件是**正确决定**，不是临时绕过。
   worklet 的补丁实测是 4 个差异区块，实质一件事：上游 `,O(this._messaging,e.id,e.method,void 0`，
   我们去掉了 `void`（另有两处 `void ` 也去掉），**让返回值回传**。

### 2. verovio 没有版本串

**2026-10-13 已闭合。** `verovio-toolkit-wasm.js` 里既没有 banner 也没有 `VRV_VERSION` 之类的可读版本。

**确定方法（不下载 19 个版本也能定位）**：用 jsDelivr 的文件清单 API 一次拿到各版本
`dist/verovio-toolkit-wasm.js` 的**字节数**，先按大小筛，再只下载命中的那个核 SHA-256。
结果：**`verovio@6.3.0`**，字节数与哈希全部吻合。

```
https://data.jsdelivr.com/v1/packages/npm/verovio@<版本>?structure=flat
```

**下次动它之前**：先记下当前指纹与来源，再替换，然后把版本号补进表里。

### 3. OpenUtau 只记了「哪来的」，没记「哪一版」

**2026-10-13 已闭合。** `engine/singing/openutau/native/README.md` 给出了上游仓库、源码路径
（`runtimes/<rid>/native/`）与逐文件映射，但没有 tag/commit，`native_lib.py` 只按当前 RID 取目录，
升级上游时无法判断偏移量。

**确定方法（可复现，别再靠猜）**：`git clone --filter=blob:none --no-checkout` 拉上游，
对 6 个二进制逐个算 `git hash-object`，再遍历改动过该路径的 commit 取 `git rev-parse <sha>:<path>`，
**blob 哈希相同即字节相同**。结果：6 个文件全部唯一命中 `04c4e61005`（2026-09-27，PR #2468）。
这也把**移植基线**钉在了 2026-09-27。

### 4. 随包的 mel.onnx：许可证**已核实**（MIT，2026-10-13 取证）

**2026-10-13 记录与核实。** `classic/data/mel.onnx`（85,404 B，见上表）是 **Worldline v20** 的
编码器：WORLD 特征 → `mel [1,T,128]`，再喂 128bin/512hop 的 PC-NSF-HiFiGAN 声码器出波形。
它是 v20 唯一必须自带的东西（声码器用户可以从资源中心装），所以**随包**。

- 已验证可加载，签名 `f0 [1,T]` · `sp_env [1,T,1025]` · `ap [1,T,1025]` → `mel [1,T,128]`；
  帧数补到 16 的倍数后，输出样本数 = 补齐帧数 × 512（`engine/tests/test_worldline_r2.py` 盯着这条）。
- **许可证**：上游 `stakira/OpenUtau` 仓库里**没有根 `LICENSE` 文件**（只有 `OpenUtau.Core/Analysis/Crepe/LICENSE.txt`），
  所以曾按「未核实」标记。现在有可复现的证据把整个仓库（含 Worldline 重采样器与它的模型）定为 **MIT**（`api.github.com` 在本机不可达、代理返回的是限流响应，所以只认下面这条**可直接复现**的证据）：
  · NixOS nixpkgs 的 `pkgs/by-name/op/openutau/package.nix`：`license = lib.licenses.mit;`，
     且 `sourceProvenance` 里显式写着 `binaryNativeCode` 一行注释 **`# some deps and worldline resampler`** ——
     即 nixpkgs 维护者审过 Worldline 之后仍按 MIT 收；相关提交标题就是
     「openutau: clarify license situation with worldline again」与「fix/openutau-license」(PR #254823)。
- 该文件取自上述仓库的 commit `4d26fa51a62effe586e5be036eb46fbe8d550a1b`（2025-11-28「update worldline-r2 model」），
  与同一提交里的 `WorldlineRenderer.cs:150-175` 编排一起搬。

（同一提交 `4d26fa51` 也是上游那版 `WorldlineRenderer.cs:150-175` 的来源，编排照它写。）

## 与其它文档的关系## 与其它文档的关系

- 体积账与「为什么保留这些大文件」：`docs/HYGIENE.md`。
- 分层、契约、落点：`docs/FOUNDATION.md`。
- 依赖声明的正确姿势（Python 侧）：`engine/requirements-bundle.txt` 的注释说明了哪些是显式声明、哪些曾是隐式依赖。



## hFT-Transformer（vendored，MIT）

- 用途：钢琴专用可选引擎（engine/engine_hft.py）。
- 上游：https://github.com/sony/hFT-Transformer （MIT，Copyright (c) 2023 Sony Group Corporation）。
- vendored 文件：`engine/hft_model.py`（模型定义，原 `model/model_spec2midi.py`）、`engine/hft_amt.py`（推理/特征/写 MIDI，原 `model/amt.py`）。
- 权重不随包：资源中心 `hft_transformer` 下载 `checkpoint.zip`（20,540,269 B，SHA-256 `BB3C88758E4802E6B3881CCB6DC7927417FB43F76980DF3739AB2BBC418D70C5`），解包后 `checkpoint/MAESTRO-V3/model_016_003.pkl`。
- 推理：CPU，模型 5.5M 参数；无踏板检测。

## RVC 推理模块

`engine/rvc/vendor/rvc/tools/cuda_graph.py` 来自 [RVC-Project 固定提交](https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI/blob/81eed5e8f68b6bed1789f682fe78cdd324495afc/tools/cuda_graph.py)，MIT，沿用同目录上级的 LICENSE.upstream。文件共 7,721 字节，SHA-256 为 `e3b4ce4fc8a33a3a921e70f78ce6965440c770d79d3ce71fb9f215db3a2db1a2`。请保留 .gitignore 中的例外，CPU 也需要导入此文件。用 `node scripts/check-rvc-bundle.cjs` 核对源码，可加参数指定解包后的 engine 目录逐文件比较。

## HarmonyOS Sound Kit 音效采样（界面音效）

`frontend/src/assets/sfx/*.wav`（8 个，共 1,607,454 B）来自 [Site02/harmonyos-sound-kit](https://github.com/Site02/harmonyos-sound-kit)
commit `7be3b764d1242bb285645d1c1ec048fe6bdd0861` —— 华为 HarmonyOS 官方音效库
（<https://developer.huawei.com/consumer/cn/design/harmonyos-sound/>）的本地化整理。
仓库没有 SPDX 许可文件，README「许可」写明：音频版权归华为所有，本地化整理便于开发使用。
用途 / cue 映射见 `frontend/src/assets/sfx/NOTICE.md`，cue 定义在 `frontend/src/core/sfx.js` 的 `SFX_CUES`。

| 文件 | 字节 | SHA-256（前 24 位） | 上游 | 版本 |
| --- | ---: | --- | --- | --- |
| `ui_click_01.wav` | 189,676 | `4031813e8ba4fd8b33ea7bf0` | Site02/harmonyos-sound-kit | 7be3b76 |
| `ui_click_08.wav` | 140,750 | `ad1a4d906f25f3e190bb6afd` | Site02/harmonyos-sound-kit | 7be3b76 |
| `notification_operation_succeed_01.wav` | 302,898 | `fe9ec92a29d7698356c71a3d` | Site02/harmonyos-sound-kit | 7be3b76 |
| `notification_operation_succeed_02.wav` | 232,620 | `9c6fcd692b19dd27b8b26598` | Site02/harmonyos-sound-kit | 7be3b76 |
| `notification_operation_succeed_03.wav` | 194,098 | `1cf5535f827074e9840a4957` | Site02/harmonyos-sound-kit | 7be3b76 |
| `notification_wrong_01.wav` | 260,278 | `db606c870434163af31f51d3` | Site02/harmonyos-sound-kit | 7be3b76 |
| `notification_message_01.wav` | 157,286 | `67f8e0c923fadfcf362f9d6c` | Site02/harmonyos-sound-kit | 7be3b76 |
| `notification_sent_successfully_01.wav` | 129,848 | `3ead8107be20e43475044ce1` | Site02/harmonyos-sound-kit | 7be3b76 |
