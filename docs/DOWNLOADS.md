# DOWNLOADS —— 资源下载的唯一入口（规范）

> **一句话规则：FuFumidi 里任何"从网络取文件字节"的代码，都必须走 `main/fast-download.js`。**
> 不许在别处再写 `net.fetch` + `createWriteStream` 的下载循环。新增下载点必须同时补
> `scripts/test-fast-download.mjs` 的用例 —— 没用例的下载点算未完成。

这条规则是踩出来的，不是审美偏好。

---

## 7.8.2 下载、升级与清理

- 模型、GPU 增强包、音源、声库、识谱组件、壁纸、场景、插件和应用更新共用 FastDL。自动模式按可用来源测速，明确选择的线路优先。受限地址和带凭据的链接不交给第三方中转。
- 稳定版与测试版独立检查。清单优先请求首选地址，等待 300 ms 后逐步增加备用请求，每组同时最多 3 个。错误版本、文件名和异常大小均不能作为更新包依据。增量包无法应用时单独验证完整包。
- 有固定摘要的大包可在分段内续传。自动模式中，若单个分段连续 12 秒低于 96 KiB/s、剩余至少 2 MiB 且有其他来源，保留进度并尝试换源。每个分段最多因低速切换一次。安装前仍校验实际文件和签名。
- 安装成功后清理本次使用的暂存文件。「资源 → 存储治理」默认每天空闲时检查，支持每 3 天、每周或关闭。可选 3、7、14、30 天保留期，默认 7 天。可识别的旧会话短期临时文件至少保留 24 小时。正在使用的资源、工程、用户导出、恢复文件和待升级的新版本保留。
- 下载速度取决于来源、区域和实时负载。测试分段时需同时检查断点、最终摘要、安装结果和残留文件。

## 1. 为什么要收敛成一个入口

历史上每个模块各写了一份下载器，每份只解决了自己踩到的那个坑：

| 模块 | 自己解决了 | 缺的 |
| --- | --- | --- |
| `main/models.js` | 多源测速 + 分段 | 低速轮换；分卷缺完整性校验 |
| `main/diffsinger.js` | 测速 + 分段 + 续传 | （已迁 FastDL） |
| `main/soundfonts.js` | 停滞看门狗 + 续传 | 无测速：排第一的源只要"慢而不断"就一路走完 |
| `main/utau.js` | 轮换 + 续传 | 无测速、无分段 |
| `main/wallpaper.js` | 无 | 连断点续传都没有，断了从 0 重来 |
| `main/update.js` | 多镜像轮换 | 无测速、无分段（143MB 安装包单连接） |

同一种故障因此在不同页面反复出现：**"有时 50MB/s、有时几百 KB"**、**"下一半就断"**、
**"下到 100% 又说校验失败，重试还是卡在同一处"**。

---

## 2. 三条实测事实（决定了现在的策略，改策略前先重测）

测量脚本：`node scripts/bench-download.mjs`（真实分卷，非模拟）。

1. **CNB 的 git raw 端点不支持 Range、也不返回 `content-length`**（`transfer-encoding: chunked`）：
   - 带 `Range: bytes=0-1023` 请求仍然返回 **200 + 整个文件**；
   - 因此 **走它的单文件无法分段、也无法用 Range 续传**，单连接实测约 **6.7 MB/s**；
   - 它还会返回错误的 `content-type`（`.ckpt.part01` 报 `application/zip`）—— 别信这个头。
   - → 走 CNB 的大文件**提速只能靠"多文件/多分卷并发"**，不能靠"单文件多分段"。
1. **传输层比什么都重要：Electron 的 `net.fetch` 走 HTTP/2，在 CNB 上慢 93 倍。**
   同一台机器、同一批分卷、同样 12 路并发，在 Electron 33 主进程里实测：

   | 传输层 | 协议 | 聚合吞吐 |
   | --- | --- | --- |
   | `net.fetch`（Chromium 网络栈） | HTTP/2（`cnb.cool` 的 ALPN 协商结果是 `h2`） | **0.28 MB/s** |
   | `globalThis.fetch`（Node / undici） | HTTP/1.1 | **26.01 MB/s** |

   这正是「资源中心下载龟速、下一半就断」的真身：以前所有资源下载都走 `net.fetch`。
   1.7 GB 的模型在 0.28 MB/s 下要一个多小时，任何一次抖动都会前功尽弃。

   **因此 `fast-download.js` 的传输层顺序是「Node 优先、Chromium 兜底」**：
   Node 的 fetch 不读 Windows 系统代理，企业代理环境下可能连不通，所以保留 Chromium ——
   某条通道连续失败 3 次就换顺序（会话内记住）。
   → 新增下载点别自己调 `net.fetch` 取正文；也别拿 `net.fetch` 去判断「这条路通不通」——
   通不通与快不快是两件事。

2. **分卷并发是主要提速杠杆**（每个分卷一个连接，实测聚合吞吐）：

   | 并行分卷 | 2 | 4 | 8 | **12** | 16 | 20 | 24 |
   | --- | --- | --- | --- | --- | --- | --- | --- |
   | 聚合 MB/s | 9.6 | 13.8 | 18.5 | **24.5** | 28.3 | 33.5 | 35.9 |

   收益递减且要顾及镜像压力，默认取 **12 路**（`FastDL.PARTS_CONCURRENCY`）。
3. **Models 仓库的分卷是固定 25 MiB 切片**，最后一卷是余数：
   `expectedPartSize(total, parts, i) = min(25MiB, total - (i-1)*25MiB)`。
   已用 muscriptor/small（16 卷）、vr/1_hp_uvr（5 卷）、htdemucs4（4 卷）核对，
   推导值与实际字节数逐一相符，且各卷求和 == manifest 的 `size`。
   → **每卷的期望字节数可以零成本推导**，这是分卷下载能做完整性校验的基础。

其他候选源在本机的实测（2026-10）：`ghfast.top` 4 路 ≈ 2.8 MB/s；
`raw.githubusercontent.com` / `gh-proxy.com` 吞吐 ≈ 0（1 字节 Range 探测仍可用，
所以"探长度"能过、"下正文"不能，别把探测成功当成可用）。

---

## 2.5 自托管模型仓库：国内 / 国外双端（2026-12-31 统一）

资源中心里所有模型（`main/models.js` 内置条目、MuScriptor / MSST 分卷、`model-packs` 的
Dettato / piano_onnx / notelia / SCNet / GPT-SoVITS）的文件都托管在**同一组自托管模型仓库**，
明确分成两组；地址构造与分组排序全部收在 `main/model-sources.js`，别在别处手拼：

| 分组 | 仓库 | 前缀 |
| --- | --- | --- |
| 国内 | CNB `FuFuCloud-mirror/Models` | `https://cnb.cool/FuFuCloud-mirror/Models/-/`
| 国外 | GitHub `monologue82/Models` | `https://github.com/monologue82/Models/` / `https://raw.githubusercontent.com/monologue82/Models/` |

两种存放通道（两端同名同字节）：

- **Git raw**（≤100 MiB 的小文件：`manifest.json`、分卷、`beat_this`）：
  `ModelSources.rawUrls(relPath)` / `ModelSources.selfHostedRaw(relPath)`
- **Release 资产**（>100 MiB 或打包文件）：
  `ModelSources.releaseUrls(tag, asset)` / `ModelSources.selfHostedRelease(tag, asset)`

**模型包资产约定**：统一 release tag `model-packs-v1`，资产名 =
`ModelSources.packAssetName(packId, path)` = `<packId>__<包内相对路径，/ → __>`，
再把 `[A-Za-z0-9._-]` 以外的字符统一换成 `.`（GitHub Release 的资产名归一化规则，
实测 `=` 会落库成 `.`，如 `...epoch=12-step=...` → `...epoch.12-step...`；先归一化再上传，
两端资产名与客户端拼出的 URL 才一致），例如 `dettato__dettato__config.json`、
`gsv_v4__gsv-v4-pretrained__s2Gv4.pth`。
`main/model-packs.js` 的 `packDownloadUrls(spec, part, { source, channel })` 已封装好：
自托管双端在前（自动 / 国内 → CNB 先，全球 → GitHub 先），原上游（HuggingFace / PyPI /
ZFTurbo 等）与 hf-mirror / 清华 / 阿里云镜像垫后兜底。
**自托管仓库里尚未上传的资产会探测失败并自动回落到上游，不会因此下不动。**

排序规则（`ModelSources.mirrorUrls(spec, { source })`）：

1. 先收集三组：国内自托管组 / 国外自托管组 + GitHub 加速镜像 / 第三方兜底组；
   给条目任意一端的自托管地址（CNB 或 GitHub、raw 或 Release）都会**自动补齐另一端**。
2. 按 `download_source` 决定两组谁在前：`auto` / `cnb` → 国内先；`github` → 国外先。
3. 第三方上游地址**永远垫底**。`spec.selfHosted = { tag, asset }` 可显式声明自托管资产
   （用于 `piano_transcription` 这类只有第三方直链的旧条目）。
4. 例外：RVC 社区音色（`main/rvc-packs.js`）仍走 `installTools({ selfHosted: false })`，
   保持 HuggingFace / ModelScope 上游直连 + hf-mirror，不套模型包通道。

**资产清单与上传状态**：`node scripts/model-mirror-manifest.mjs` 生成
`docs/model-mirror-manifest.json`（28 个模型包 / 59 份资产 / 合计约 7.6 GiB；每行给出
`asset`、`size`、`sha256`、原上游 `sourceUrl` 与双端下载 URL）。
**2027-01-01 已将 59 份资产全部上传到两端 `model-packs-v1` Release**（CNB 与 GitHub
各 59/59，大小逐一与清单一致，合计 7,794.7 MiB），客户端默认优先命中自托管；后续新增资产
按同一 `asset` 规则补传到两端即可，未上传的资产会自动回落上游。

内置条目（不在 `model-packs` 注册表，直接写在各条目 `url / mirrors` 或 `selfHosted`）：
- raw 通道（两端已有）：`manifest.json`、`muscriptor/*`、`vocal|multi|single|vr/*`、`beat_this/beat_this-final0.ckpt`
- Release 通道：`models-extra-v1/{hft-transformer-ismir2023.zip,audio-tagger-20240415.zip}`、
  `miros-v1/miros-runtime-20261021.z01..z06`、`yourmt3-v1/yourmt3-runtime-20261020.zip`
  （后两者目前只在 CNB 有资产；GitHub `monologue82/Models` 上建同名 tag 上传后自动双端生效）
- `aria_amt`（HF 整仓）：`model-packs-v1/aria_amt__<文件>`；旧 CNB `FuFuMIDI` 仓库的
  `models-extra-v1/piano-medium-double-1.0.safetensors` 保留为兜底
- `piano_transcription`：`model-packs-v1/piano_transcription__model.pth`（Zenodo 原件兜底）

回归用例：`scripts/test-model-sources.mjs`（双端互推、pack 资产唯一性、国内外顺序、第三方垫底）。

---

## 3. 适用范围与例外

**必须走 FastDL**：模型权重（含 HuggingFace 整仓）、分卷仓库（MuScriptor / MSST 分离模型 / VR）、
DiffSinger 声库与声码器、UTAU 声库归档、音色库 SF2/SF3、动态壁纸视频、GPU 增强组件、更新安装包、
**识谱增强组件**（Audiveris MSI、homr 权重、超分辨率 zip）及插件 ZIP。

插件市场的下载接口会统计请求次数。小型 ZIP 由 `main/plugin-install.js` 调用 `FastDL.downloadBuffer`，通过受保护的读取器分块读取，不额外探测 Range。响应声明和累计读取都执行 20 MiB 上限，接收正文期间也可取消。主进程在 `main/plugins.js` 将下载、确认安装、版本回滚分开登记。下载完成只生成当前窗口的预览凭证，任务记录不含该凭证。

识谱这一块的下载点（全部在 `main/omr.js`，都用 FastDL 的 `downloadAny` + 渠道回退）：

| 资源 | 大小 | minSize | 通道顺序（实测） |
| --- | --- | --- | --- |
| Audiveris MSI | ~158 MB | 有 | 见 `MSI_URLS` |
| homr 三个 ONNX 权重 | 各 45~55 MB | 1 MB | gh-proxy.com → gh.jasonzeng → ghfast → 直链 |
| **超分辨率（waifu2x-ncnn-vulkan）zip** | 35.5 MB | **20 MB** | gh-proxy.com（实测 8 s / 峰值 4 MB/s）→ ghfast → ghproxy.net → 直链 |

**例外一**：**元数据**（manifest.json、HF 的 /api/models/.../tree、Release API 的 JSON、缩略图）
可以用 net.fetch 直接取，但必须：只读小响应、带超时、带渠道回退。

**例外二（2026-10-15 加）：音频处理模型的配置文件（KB 级的 *.yaml）。**
用户这轮的决定是「模型要做到下载时把配置文件也下载和配置好，而不是直接内置到工具里」，
于是这些 yaml 改成模型下载完成时从上游 configs/ 取（main/models.js 的
fetchConfigsToCache / ensureSepConfig，落在 <数据根>/models/_configs/）。
它们**必须**用 net.fetch 直取，理由实测：

| 文件 | FastDL 结果 | net.fetch 结果 |
| --- | --- | --- |
| config_drumsep.yaml (1555 B) | 「大小不符 1555/794」，轮换 8 轮全失败 | 一次拿到 1555 B |
| config_apollo.yaml (561 B) | 「大小不符 561/334」 | 一次拿到 561 B |
| 42 个配置整批 | 只落地 18 个 | 42 个全部落地、0 失败 |

原因：FastDL 的「探测 + 断点续传 + 低速轮换」是为几十 MB~GB 的权重设计的，在 1~5 KB 的文件上
会把 .part 的续传长度与 content-length 对错（同一个 URL 用 net.fetch 拿到的 content-length
与字节数完全一致，且无 content-encoding）。
**大文件（模型权重、分卷、安装包）仍然全部走 FastDL** —— 这里只是 KB 级配置模板这一类。

---

## 4. FastDL 提供的能力（调用方直接拿到，不要重造）

```js
const createFastDownload = require('./fast-download');
const FastDL = createFastDownload({ net, fs, path });
```

| 能力 | API | 说明 |
| --- | --- | --- |
| ① 多源并发测速 | `rankMirrors(urls, ctrl)` | 各源取一小段实测，按速度降序；结果缓存 5 分钟 |
| ② 源顺序复用 | `hostRankOf(ranked)` + `hostRank` 选项 | 同一批文件只测速一次（66 卷的模型省掉 65 次测速） |
| ③ 分段并发 | `downloadFast`（源支持 206 时自动） | 慢源(<12MB/s)开 8 段、快源开 4 段，最多 8 段/8 并发 |
| ④ 多文件并发 | `downloadMany(items, {concurrency})` | 分卷/整仓；聚合进度 `{bytesDone, bytesTotal, overallPercent}` |
| ⑤ 断点续传 | 单连接路径 `.part` + Range；分段路径每段独立落盘 | 取消/暂停**不清**断点 |
| ⑥ 停滞看门狗 | 内置（按实收字节计时） | N 秒无字节即中止当前连接换源 |
| ⑦ 低速轮换 | 内置（`LOW_BPS` + 12s 热身） | 慢源主动放弃，"有时几百 KB"的解法 |
| ⑧ 完整性 | `expectSize` / 远端长度 / `minSize` 三重校验 + 调用方 SHA-256 | 不符即抛错并丢弃，**绝不把半成品当成功** |
| ⑨ 磁盘预检 | `checkDiskSpace(dest, needBytes)` | 空间不够动手前就报，不等到 90% |
| ⑩ 取消 / 暂停 | `isUserAbort`（对象，`.aborted`/`.isUserAbort`）+ `ctrl` | 中止时抛 `err.cancelled = true` |

### 单文件

```js
const r = await FastDL.downloadFast({
  urls,                       // 候选源（自己按下载源偏好排好序，FastDL 会再实测覆盖）
  dest,                       // 最终路径；内部用 dest + '.part' 续传
  minSize: spec.minSize,      // 过小 → 抛错（多半是被代理返回的错误页）
  expectSize: spec.size || 0, // 已知确切字节数就给，给了就强校验
  headers: { 'user-agent': 'FuFumidi' },
  isUserAbort: guardOf(id),   // { get aborted() { … } }：每读一块问一次
  ctrl,                       // 取消/暂停时由 handler abort
  label: spec.name,           // 出错信息与进度里带上名字
  onProgress: (p) => send(p), // {received,total,percent,speed,segmented,retry,done}
});
// r = { size, total, host, segments }
```

### 多文件 / 分卷

```js
const hostRank = FastDL.hostRankOf(await FastDL.rankMirrors(partUrls(partName(1)), ctrl));
await FastDL.downloadMany(
  jobs.map((j) => ({
    urls: partUrls(j.name), dest: j.dest,
    expectSize: FastDL.expectedPartSize(total, parts, j.index),  // 25MiB 切片推导
    minSize: 1024, singleStream: true,                            // 分卷级并发已吃满，卷内不再分段
    label: j.name,
  })),
  { concurrency: FastDL.PARTS_CONCURRENCY, hostRank, ctrl, isUserAbort: guardOf(id), onProgress: send }
);
```

### 分卷下载的三条硬要求（`downloadSplitRepo` 已实现，照抄）

1. **复用前先验长度**：分卷长度 ≠ 推导值 → 删掉重下。复用半截分卷会让 SHA 校验在 100% 处失败。
2. **先验每卷、再验总量、最后算 SHA**：让错误在最早、最便宜的地方暴露。
3. **SHA 失败 = 分卷整体不可信** → 连 `.parts` 一起丢弃重下。
   只删成品文件会造成"每次都卡在同一处、重试永远失败"的死循环（这正是"模型下一半就中断"的真身）。

---

## 4.5 任务层：所有下载统一登记到任务中心（2026-11-08）

传输层统一之后，**任务层**长期各写一套：8 个下载模块各有自己的进度 IPC 事件名、
取消表和进度字段，`main/taskcenter.js` 里预留的 `download/model/update/omr` 分类
一直是死代码（`main.js` 只把 `center` 注入了转录队列和导出）。

现在的做法（`main/download-registry.js`）：

- **纯加法**：各模块原有的事件名 / 字段 / 返回值一律不动（`App.vue`、
  `ViewResources.vue`、`ViewModels.vue`、`ViewTranscribe.vue` 四处都在消费
  `model:progress`，改字段会同时打破它们）。
- `main.js` 在 `browser-window-created` 时给 `webContents.send` 挂一层旁路，
  `DownloadRegistry.observe(channel, payload)` 按白名单把进度登记成任务；
  `task:update` 等无关通道直接忽略，不会递归。
- 进度字段归一化：`percent 0..100` / `progress 0..1` / `received+total` / `done`
  统一成 `0..1`（见 `normalize`），文本只在变化时写日志，避免刷屏。
- **不接管取消**：桥接任务 `cancelable:false`，断点仍由各资源页自己的
  `abort` 表掌握（挂错会把 `.part` 断点丢掉）；业务自己报的
  `canceled/paused` 用 `center.markCanceled(id)` 如实终态化。
- 模块也可以主动 `DL.start({domain,key,title,onCancel})` 拿到
  `ctrl` / `isUserAbort` 直接喂给 FastDL，并让任务中心的取消按钮真正生效。
- 回归：`scripts/test-download-registry.mjs`（并入 `npm run test:download`）。
- ADR：官方/第三方包装同样**不改事件**（第三方 README：不添加去重、短音符
  过滤、力度平滑、复音限制或 NoteEvent 重建）；转录侧的乐器组锁定走
  官方 `transcribe(instruments=...)`，不是后处理，见
  `docs/plans/2026-10-18-muscriptor-preset-ab.md`。

---

## 5. 禁止的写法（代码评审直接打回）

- `net.fetch` 之后自己 `createWriteStream` 写正文；`http/https` 模块自己收流。
- 下载结束后**不比对字节数**就 `rename` 成正式文件。
- 把"能连上/探测成功"当作"源可用"（本机 GitHub raw 就是探得通、下不动）。
- 失败时删掉 `.part`（等于把用户的断点扔掉）。
- 在非下载模块里再长出一份 `rankMirrors` / `downloadSingleFast`。

---

## 6. 新增一个资源下载点的清单

1. 候选 URL 用 `main/download-source.js` 的 `orderUrls` / `githubMirrorCandidates` 拼接（按用户下载源偏好）。
   **模型类条目别自己拼** —— 统一走「自托管模型仓库双端」（见 §2.5）：
   单文件 / raw 条目用 `ModelSources.mirrorUrls(spec, { source })`（自动补齐 CNB ↔ GitHub 另一端），
   分卷 / HF 整仓用 `ModelSources.rawUrls(relPath)` / `ModelSources.expandUrl(url)`，
   模型包用 `model-packs.js` 的 `packDownloadUrls(spec, part, { source, channel })`。
   排序永远是「国内自托管组 / 国外自托管组按下载源排先后 → 第三方上游兜底」，
   回归用例：`scripts/test-model-sources.mjs`。
2. 调 `FastDL.downloadFast` 或 `downloadMany`；`label` 必填。
3. 给出 `minSize`；能拿到确切大小就给 `expectSize`；有官方 SHA-256 就校验。
4. 大文件先 `checkDiskSpace`。
5. 取消/暂停用 `isUserAbort` + `ctrl`，并按 `err.cancelled` 区分"用户取消"与"网络失败"。
6. 进度按 `phase` 上报，**换源重试不许把百分比打回 0**（用 `retrying`/`retry` 相位说明）。
7. 补 `scripts/test-fast-download.mjs` 用例；跑 `npm run test:download`。

---

## 7. 回归与基准

```powershell
npm run test:download     # 纯逻辑 + 本地 HTTP 服务端到端（分段/续传/完整性/取消/并发）
node scripts/bench-download.mjs    # 真实分卷吞吐基准（会联网，输出 Markdown 表）
```

`test:download` 用本地 HTTP 服务覆盖：分段路径字节一致、忽略 Range 的源自动退回单连接、
预置断点能续传、声明长度不足必须抛错、取消保断点、多文件并发聚合进度正确。
**这些用例不联网**，所以 CI 里可以稳定跑。

---

## 8. 相邻通道：热补丁

热补丁（`docs/HOTPATCH.md`）也复用 `fast-download.js`，但它**不走 release 资产**：

- 清单与补丁包放在两个仓库 **`master` 分支的 `patches/`**，用 raw 地址取（CNB / ghfast / raw 三候选）；
- 清单必须 Ed25519 验签、逐文件校验 size/sha256，体积上限 16 MiB；
- 因为包很小，会先对 3 个候选源做 Range 测速（各 ≤256KB），所以一次成功的下载通常是
  **4 次 zip 请求 = 3 探测 + 1 完整下载**，这不是重复下载。

新增「可以被热补丁覆盖的文件」时，除了本节 §6 的清单，还要同步 `main/hotpatch_manifest.js`
的路径白名单；否则客户端会拒绝。
