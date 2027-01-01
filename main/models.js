// ============================================================
// 主进程模型服务：模型注册表、下载/暂停/取消、目录监听
// ============================================================
'use strict';

const { spawn } = require('child_process');
const Paths = require('./paths');
const { inspectEntries, safeExtractFile } = require('./zip-safe');
const MSST_CATALOG = require('./models-msst-catalog');
const SepCommon = require('./separate-common');
const DS = require('./download-source');
const ModelSources = require('./model-sources');
const createFastDownload = require('./fast-download');
const RVC = require('./rvc');
const { modelFile } = require('./singing-resources');

// One static catalog for the resource center and the offline release audit.
function buildModelRegistry(path = require("node:path"), modelPacks = require("./model-packs")) {
  return {
    ...modelPacks.registry,
    ...require('./dettato-native').registry,
    piano_transcription: {
      id: 'piano_transcription',
      name: '钢琴转录模型',
      note: 'piano-transcription CRNN（含踏板检测）· 约 166 MB',
      kind: 'transcribe',
      arch: 'Piano-Transformer',
      use: '钢琴转录：和弦、旋律与踏板落音，适合纯钢琴曲快速转 MIDI',
      dest: path.join('piano_transcription', 'note_F1=0.9677_pedal_F1=0.9186.pth'),
      // 自托管双端（国外 GitHub / 国内 CNB · 模型包统一 tag）为主源；Zenodo 原件降级兜底
      selfHosted: { tag: ModelSources.PACKS_TAG, asset: ModelSources.packAssetName('piano_transcription', 'model.pth') },
      url: 'https://zenodo.org/record/4034264/files/CRNN_note_F1%3D0.9677_pedal_F1%3D0.9186.pth?download=1',
      minSize: 1.6e8, size: 171966578,
      sha256: 'c3fa9730725bf4a762f1c14bc80cd5986eacda01b026f5a4a2525cd607876141',
      downloadable: true,
      runtime: 'piano',
    },
    // hFT-Transformer（Sony ISMIR2023，MIT）：22 MB 权重，CPU 可跑；资源中心下载，不随安装包分发
    transkun_v2_aug: {
      "id": "transkun_v2_aug",
      "name": "TransKun V2 Aug",
      "note": "官方 V2 Aug · 已含踏板延长的音符，勿二次延音。默认版仍可独立使用。",
      "kind": "transcribe",
      "arch": "TransKun V2 · Aug",
      "use": "钢琴独奏 · 与内置 No Ext 版本比较音符时值",
      "dest": "transkun_v2_aug",
      "url": "https://drive.usercontent.google.com/download?id=1Hg5ua8vYdtg1Y-MnXD0mLyhRK9Srd7hm&export=download&confirm=t",
      "homepage": "https://github.com/Yujia-Yan/Transkun#model-cards",
      "unpack": true,
      "unpackMarker": "checkpointMSimplerAug/checkpoint.pt",
      "sha256": "f61ebf6467d89081fde9728b659895a3e3d65b4c89516964178967167fae6590",
      "size": 50694377,
      "minSize": 50694377,
      "downloadable": true,
      "archiveFiles": [
        {
          "name": "checkpointMSimplerAug/checkpoint.pt",
          "sha256": "8bd6b4b5ddf9ce8c5f296a57859eec9f166cd337c35245ec2a2576d90be68c4c",
          "size": 56423254
        },
        {
          "name": "checkpointMSimplerAug/model.conf",
          "size": 782,
          "sha256": "d3d989214eb148230ee5df476d994dcde6af595904d3f968f1221d2e3bea5ac6"
        }
      ]
    },
    hft_transformer: {
      id: 'hft_transformer',
      name: 'hFT-Transformer',
      note: '钢琴转录 · Sony ISMIR2023 · 5.5M 参数 · 约 22 MB · CPU 可跑',
      kind: 'transcribe',
      arch: 'hFT-Transformer',
      use: '钢琴专用：hFT 分层频时 Transformer，MAESTRO 权重；比 piano-transcription 更细的和弦/踏板，CPU 即可运行',
      dest: 'hft_transformer',
      // ★ 2026-10-24：改从**自有 models 仓库**的双端 Release 资产下载（原来直连
      //   github.com/sony/hFT-Transformer —— 国内经常连不通，且属于别人的仓库，
      //   上游一旦删 release 我们就下不到）。字节未改，sha256 与原来完全一致。
      url: 'https://github.com/monologue82/Models/releases/download/models-extra-v1/hft-transformer-ismir2023.zip',
      mirrors: ['https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/models-extra-v1/hft-transformer-ismir2023.zip'],
      unpack: true,
      unpackMarker: 'checkpoint/MAESTRO-V3/model_016_003.pkl',
      sha256: 'bb3c88758e4802e6b3881ccb6dc7927417fb43f76980df3739ab2bbc418d70c5',
      size: 20540269,
      minSize: 18000000,
      downloadable: true,
      runtime: 'piano',
    },
    // MIROS（2025 AMT Challenge 冠军）：运行时依赖 + 源码 + MusicFM + 4.0GB 权重，单包下载；不随安装包分发
    miros: {
      id: 'miros',
      name: 'MIROS',
      note: '通用多乐器转录 · 2025 AMT Challenge 冠军 · 运行时+权重约 5.0 GB',
      kind: 'transcribe',
      arch: 'MIROS (MusicFM + YourMT3+)',
      use: '通用多乐器转录：MIROS 冠军模型，MusicFM 编码器 + YourMT3+ 多通道解码；含独立 Python 运行时',
      dest: 'miros',
      type: 'parts',
      parts: [
        'https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/miros-v1/miros-runtime-20261021.z01',
        'https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/miros-v1/miros-runtime-20261021.z02',
        'https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/miros-v1/miros-runtime-20261021.z03',
        'https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/miros-v1/miros-runtime-20261021.z04',
        'https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/miros-v1/miros-runtime-20261021.z05',
        'https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/miros-v1/miros-runtime-20261021.z06',
      ],
      partDigests: [
        '2a535ba093aa0a31231632c11e4c533b8699110f54ae9d68c30db73dc0e8b15d',
        'e953faf5888197f30b931f846025962f4c30511b3bca2f2b0641df1fd905a713',
        '4054328c7441911786420e3a6bc05d31b3668091943e356c8daaf4737615b490',
        '4ef9785a1a9969703331c9823c5c083c636e19fcc7461ba8f22621983a6c2de4',
        '747a5bf3772a7e07ac21b03d8658ff59a16df88f2dbbe90fc1822a6534c7e15a',
        '7c1446ee452436d7fb2a74af7e0abc3ce9867efdc5c991f1ca20f1ea7d0cb10a',
      ],
      partSizes: [943718400, 943718400, 943718400, 943718400, 943718400, 645912192],
      unpack: true,
      unpackMarker: 'site/transformers/__init__.py',
      sha256: '6ee7a2d2b3181de7a9b26408a6a787ac4c81cc13d227872f7b02d7466487c844',
      size: 5364504192,
      minSize: 5000000000,
      downloadable: true,
      runtime: 'miros',
    },
    // YourMT3+（YPTF+Single）：运行时依赖 + 源码 + 361MB 权重，单包下载；不随安装包分发
    yourmt3: {
      id: 'yourmt3',
      name: 'YourMT3+',
      note: '通用多乐器转录 · YPTF+Single · 运行时+权重约 433 MB · CPU/GPU 均可',
      kind: 'transcribe',
      arch: 'YourMT3+ (YPTF.Single)',
      use: '通用多乐器转录：YourMT3+ YPTF+Single；含独立 Python 运行时，CPU 可跑',
      dest: 'yourmt3',
      url: 'https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/yourmt3-v1/yourmt3-runtime-20261020.zip',
      unpack: true,
      unpackMarker: 'amt/logs/2024/ptf_all_cross_rebal5_mirst_xk2_edr005_attend_c_full_plus_b100/checkpoints/model.ckpt',
      sha256: '82054845789bf380317cd3ab77dedc6622ee969e58216d7b8289691ae8011c46',
      size: 453848674,
      minSize: 300000000,
      downloadable: true,
      runtime: 'yourmt3',
    },
    // 通用多乐器转录（Kyutai MuScriptor，默认不随 Release 分发，需到资源中心下载）
    // 注意：MuScriptor 权重经 monologue82/Models 仓库分卷分发（gh.jasonzeng.dev 加速 + 多镜像回退，
    // 25MB part 并行下载 → 合并 → SHA256 校验）。镜像不改变上游许可与输入授权条件。
    muscriptor_small: {
      id: 'muscriptor_small',
      termsRequired:true, license:'CC BY-NC 4.0', homepage:'https://huggingface.co/MuScriptor/muscriptor-small',
      sha256: 'bbd482c786b895cf7d8f44185073d951adae2ebb8a66f82ca84cd1f84569549c',
      size: 411888600,
      name: 'MuScriptor Small',
      note: '多乐器转录 · 103M 参数 · 约 400 MB · CC BY-NC 4.0 · 仅限使用获授权的音频，须遵守作者访问条款',
      kind: 'transcribe',
      arch: 'MuScriptor',
      use: '通用多乐器转录：103M 参数，轻量快速，适合快速出草稿',
      type: 'ghsplit',
      sizeKey: 'small',
      repo: 'monologue82/Models',
      dest: path.join('muscriptor', 'small'),
      minSize: 5e7,
      downloadable: true,
      runtime: 'muscriptor',
    },
    muscriptor_medium: {
      id: 'muscriptor_medium',
      termsRequired:true, license:'CC BY-NC 4.0', homepage:'https://huggingface.co/MuScriptor/muscriptor-medium',
      sha256: 'ac80adbdf85d87231735fd948af7013441c0afced316c4e9067fd5d8a7fb97ec',
      size: 1228144472,
      name: 'MuScriptor Medium',
      note: '多乐器转录 · 307M 参数（推荐）· 约 1.2 GB · CC BY-NC 4.0 · 仅限使用获授权的音频，须遵守作者访问条款',
      kind: 'transcribe',
      arch: 'MuScriptor',
      use: '通用多乐器转录：307M 参数，精度与速度均衡（推荐）',
      type: 'ghsplit',
      sizeKey: 'medium',
      repo: 'monologue82/Models',
      dest: path.join('muscriptor', 'medium'),
      minSize: 2e8,
      downloadable: true,
      runtime: 'muscriptor',
    },
    muscriptor_large: {
      id: 'muscriptor_large',
      termsRequired:true, license:'CC BY-NC 4.0', homepage:'https://huggingface.co/MuScriptor/muscriptor-large',
      sha256: 'ac4eb6ea87dfc26b6ca6b954c6b967ab87ad4c7d08e078b25214f13ed051f397',
      size: 5465642136,
      name: 'MuScriptor Large',
      note: '多乐器转录 · 1.4B 参数 · 约 5.2 GB · CC BY-NC 4.0 · 仅限使用获授权的音频，须遵守作者访问条款',
      kind: 'transcribe',
      arch: 'MuScriptor',
      use: '通用多乐器转录：1.4B 参数，多轨精准，适合复杂编曲',
      type: 'ghsplit',
      sizeKey: 'large',
      repo: 'monologue82/Models',
      dest: path.join('muscriptor', 'large'),
      minSize: 9e8,
      downloadable: true,
      runtime: 'muscriptor',
    },
    // 节拍网格检测（Beat This!）：MuScriptor 转录做音符时值对齐的可选前处理权重。
    // 原版经 torch.hub 从 JKU 云盘下载并缓存到系统 ~/.cache/torch（可能截断/联网失败/落外部盘），
    // 这里纳入资源中心，落到软件 models 目录内的 hub/checkpoints 供 torch.hub 复用。
    //
    // ★ 2026-11-07：明确「自有仓库 · 国内 / 国外双端」，不再依赖 GitHub raw 一条腿：
    //   国外 = monologue82/Models 的 raw（字节未改，sha256 不变）
    //   国内 = CNB 整树镜像 FuFuCloud-mirror/Models（同一份文件，实测 13 s / 约 6.2 MB/s）
    //   国内端 git raw 不支持 Range（见 docs/DOWNLOADS.md 第 2 节），FastDL 会自动退回
    //   单连接；81 MB 走单连接足够快，不必为它切片。
    //   两条地址都过同一个 sha256，谁坏谁被丢。
    beat_this: {
      id: 'beat_this',
      name: '节拍网格检测（Beat This!）',
      note: 'MuScriptor 转录时值对齐 · final0 · 约 81 MB · 国内 CNB / 国外 GitHub 双源',
      kind: 'transcribe',
      arch: 'BeatThis',
      use: 'MuScriptor 转录可选前置：节拍网格检测，提升音符时值 / 对齐（未下载或失败时自动跳过）。'
        + '权重走自有仓库双端：国内 CNB、国外 GitHub，按「设置 → 下载源」自动选路。',
      dest: path.join('hub', 'checkpoints', 'beat_this-final0.ckpt'),
      // 国外：自有 GitHub 仓库（raw 在国内多为 0 吞吐，mirrorUrls 会把国内端排到前面）
      url: 'https://raw.githubusercontent.com/monologue82/Models/main/beat_this/beat_this-final0.ckpt',
      // 国内：自有 CNB 整树镜像（与上面同一份字节）
      mirrors: ['https://cnb.cool/FuFuCloud-mirror/Models/-/git/raw/main/beat_this/beat_this-final0.ckpt'],
      // 完整性校验（对已验证可用的 final0 权重计算）：分段并行下载后校验，防止镜像返回
      // 截断/被改写的文件被当成模型装进本地。国内镜像 2026-11-07 实测逐字节一致。
      sha256: '8c328b45f59d8dd3dff219253ff6a8d6482be57d0133a29140e2febbf8eb8331',
      // 确切字节数：给 FastDL 做 expectSize 强校验（截断在下完那一刻就报，不必等 sha256）
      size: 81058141,
      minSize: 7e7,
      downloadable: true,
      runtime: 'muscriptor',
    },
    // 乐器组标签模型（AudioSet zipformer-small，int8 ONNX）：MuScriptor「音色稳定」的探测器。
    // ★ 2026-10-24：以前只随包分发（resources/models/audio-tagger，27MB 压在 git 里），
    //   现在纳入统一下载/管理：解包到 <数据根>/models/audio-tagger，
    //   引擎侧 audio_tagger.find_model_dir() **优先用这里的下载副本**（允许更新/修复），
    //   随包那份保留作离线兜底 —— 所以「没下载」也不会让音色稳定失效，只是用不上最新的一份。
    // 双端存放：GitHub monologue82/Models 与 CNB FuFuCloud-mirror/Models 的
    //   Release 资产 models-extra-v1（20.8MB，压缩后远低于两端 git raw 上限）。
    audio_tagger: {
      id: 'audio_tagger',
      name: '乐器组标签模型（AudioSet）',
      note: 'MuScriptor 自动探测乐器组用 · 20.8 MB · CPU 约 0.3s/10s',
      kind: 'transcribe',
      arch: 'AudioSet zipformer-small (int8 ONNX)',
      use: '转录前按段自动探测「乐器组」的标签模型，不参与 MIDI 生成。没装时退回 MuScriptor 探测器（更慢），不影响转录结果的可听性。',
      dest: 'audio-tagger',
      // 随包也带了一份（resources/models/audio-tagger）：所以即使没下载，功能可用、
      // 界面也不会误报「未安装」；下载的是数据根里的更新副本，优先级更高。
      bundled: 'audio-tagger',
      url: 'https://github.com/monologue82/Models/releases/download/models-extra-v1/audio-tagger-20240415.zip',
      // 国内优先：mirrorUrls 会把 mirrors 排在 url 之前
      mirrors: ['https://cnb.cool/FuFuCloud-mirror/Models/-/releases/download/models-extra-v1/audio-tagger-20240415.zip'],
      unpack: true,
      unpackMarker: 'model.int8.onnx',
      sha256: 'e2fa9affc4d42bcf6f8400e4d0def0dcdefd95202819b1b90cf75d1123653295',
      size: 21820758,
      minSize: 19000000,
      downloadable: true,
      runtime: 'muscriptor',
    },
    // 钢琴转录（EleutherAI Aria-AMT）
    aria_amt: {
      id: 'aria_amt',
      name: 'Aria-AMT 钢琴',
      note: 'EleutherAI · 代码 Apache-2.0 · 原权重来源标注 CC BY-NC-SA 4.0 · 约 447 MB',
      termsRequired:true, license:'CC BY-NC-SA 4.0 (upstream dataset)', homepage:'https://huggingface.co/datasets/loubb/aria-midi',
      kind: 'transcribe',
      arch: 'Aria-AMT',
      use: '钢琴转录：Aria-AMT 强化模型，和弦与演奏细节更准',
      type: 'hf',
      repo: 'AEmotionStudio/aria-amt-models',
      revision: '40d88f4041baefb3ded07fa8d9f5df96522dd542',
      hfFiles: [{path:'piano-medium-double-1.0.safetensors', size:446577344,
        sha256:'089d3129dbe93246aeda55efe668c8a48af08afaf9dd15c64cef0a07c0fb30a4'}],
      size: 446577344,
      dest: path.join('aria_amt'),
      // 主体权重 426MB 已镜像到 CNB（Release 资产）：
      // huggingface.co 在国内连不通、hf-mirror.com 实测只有 2~3MB/s，
      // 而同一文件走 CNB 可达 20MB/s 以上。命中这条就直接取国内源，失败自动回落 HF 渠道。
      // 注意 CNB 的 git raw 上限 100MiB，426MB 只能走 Release 资产通道。
      cnbMirror: { tag: 'models-extra-v1', files: ['piano-medium-double-1.0.safetensors'] },
      minSize: 1e8,
      downloadable: true,
      runtime: 'aria',
    },
  };
}

function registerModelsIpc({ ipcMain, BrowserWindow, app, path, fs, net, modelsDir, engineDir, sha256File, readSettings, resolvePython }) {
  const _folderWatchers = new Map();

  // 本模块不再自带下载器：所有「取文件字节」的活统一交给 main/fast-download.js
  //（多源测速 / 分段并发 / 多文件并发 / 断点续传 / 停滞看门狗 / 低速轮换 / 完整性校验）。
  // 规范见 docs/DOWNLOADS.md —— 新增下载点必须走 FastDL，不许再写 fetch+写盘循环。

  // 内置模型注册表：本地模型清单 + 缺失模型官方源一键下载（带进度/取消）
  // 条目字段：
  //   url       单文件直链（可选，自动叠加 gh 镜像回退）
  //   repo      HuggingFace 仓库（type='hf'，走 HF 官方 / hf-mirror 双渠道，整仓递归下载）
  //   dest      本地相对路径（文件或目录）
  // 清除断链占位：安装器更新会整体替换 resources/models，指向旧内置模型的 junction
  // 目标随之消失，残留断链让 mkdir/statSync 报 ENOENT（「模型下载损坏 / 无法下载」的根因）。
  // 下载前对 modelsDir 顶层子项做一次清理，保证目标路径可正常创建。
  function healBrokenModelLinks() {
    try {
      const root = modelsDir();
      for (const name of fs.readdirSync(root)) {
        const p = path.join(root, name);
        // An I/O failure on a real model must never trigger recursive removal.
        if (!fs.lstatSync(p,{throwIfNoEntry:false})?.isSymbolicLink()) continue;
        try { fs.statSync(p); }
        catch (error) { if (error.code === 'ENOENT') fs.unlinkSync(p); }
      }
    } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
  }
  const modelPacks = require('./model-packs');
  const separationPacks = require('./separation-packs');
  const nativeDettato=require('./dettato-native');
  const MODEL_REGISTRY = buildModelRegistry(path, modelPacks);
  // ===================== MSST 分离模型清单（动态） =====================
  // 数据源：monologue82/Models 仓库 manifest.json（vocal/multi/single/vr 全部分类）+ 本地目录（models-msst-catalog.js，
  // 简介与 model_viewer.html 逐条一致）。manifest 首次拉取后缓存到 modelsDir/msst-manifest.json，离线可复用。
  const _msstRegistry = {};
  // 自托管模型仓库（国内 CNB FuFuCloud-mirror/Models / 国外 GitHub monologue82/Models）：
  // 地址构造与「国内组 / 国外组」排序全部收在 main/model-sources.js，这里只做薄封装。
  function modelSrcUrls(relPath, ref = 'main') {
    return ModelSources.rawUrls(relPath, { ref, source: DS.sourceOf(readSettings()) });
  }
  function inferMsstArch(name) {
    const n = String(name || '').toLowerCase();
    // ★ .pth/.pt 一律是 UVR(VR) 格式，**必须先判扩展名**：否则 "5_HP-Karaoke-UVR.pth"
    //   会被下面的 karaoke 分支吃掉、判成 Mel-Band Roformer，于是要求一份根本不存在、
    //   仓库里也没有的 .yaml（实测：这类模型白白被标成"缺配置"）。
    if (n.endsWith('.pth') || n.endsWith('.pt')) return 'UVR-VR';
    if (n.includes('mbr') || n.includes('reverb')) return n.includes('bs_') ? 'BS-Roformer' : 'Mel-Band Roformer';
    if (n.includes('mdx23c')) return 'MDX23C';
    if (n.includes('htdemucs') || n.includes('demucs')) return 'HTDemucs';
    if (n.includes('scnet')) return 'SCNet';
    if (n.includes('swin')) return 'Swin-UperNet';
    if (n.includes('apollo')) return 'Apollo';
    if (n.includes('segm')) return 'Segmentation';
    if (n.includes('bandit')) return 'Bandit';
    if (n.includes('drumsep')) return 'DrumSep';
    if (n.includes('bass')) return 'HTDemucs-FT Bass';
    if (n.includes('drums')) return 'HTDemucs-FT Drums';
    if (n.includes('vocals_official') || n.includes('vocals_htdemucs')) return 'HTDemucs Vocals';
    if (n.includes('roformer')) {
      // bs_roformer / bs-roformer / mel_band_roformer 等；按名称区分 Mel-Band 与 BS
      return (n.includes('mel') || n.includes('karaoke') || n.includes('band')) ? 'Mel-Band Roformer' : 'BS-Roformer';
    }
    if (n.includes('mel') || n.includes('v1e') || n.includes('beta5') || n.includes('crowd') || n.includes('karaoke')) return 'Mel-Band Roformer';
    if (n.endsWith('.pth')) return 'UVR-VR';
    return 'MSST';
  }
  function msstKind(cat) { return (cat === 'vocal' || cat === 'multi') ? 'separate' : 'other'; }
  /** 模型用途标注：把"这个模型到底能干什么/不能干什么"写清楚。
   *  2026-10-17 用户反馈：选 UVR-DeNoise / denoise_* 去现场录音，结果 clean 和原音一样 ——
   *  因为降噪模型只针对**稳态噪声**（底噪/嘶声/电流声），并不去观众声/混响，也不是人声分离。 */
  function sepUsageOf(file, cat) {
    const n = String(file || '').toLowerCase();
    if (n.includes('denoise')) {
      return { label: '降噪（仅稳态噪声：底噪 / 嘶声 / 电流声）',
        notFor: '不能去除现场观众声、混响或回声；也不会分离人声/伴奏' };
    }
    if (n.includes('dereverb') || n.includes('de_big_reverb') || n.includes('reverb')) {
      return { label: '去混响 / 去回声（场馆、房间混响）',
        notFor: '不分离人声与伴奏；也不是降噪（底噪请用 denoise 模型）' };
    }
    if (n.includes('crowd')) {
      return { label: '人群声分离（提取 / 去除现场观众声）',
        notFor: '不是通用降噪，也不分离人声与伴奏' };
    }
    if (n.includes('karaoke')) {
      return { label: '卡拉OK（去人声、出伴奏）', notFor: '' };
    }
    if (n.includes('drumsep') || n.includes('drum')) {
      return { label: '鼓组分离（单独提取鼓）', notFor: '' };
    }
    if (cat === 'multi') {
      return { label: '多音轨分离（人声 / 鼓 / 贝斯 / 其他等）', notFor: '' };
    }
    if (cat === 'vr') {
      if (n.includes('vocal') || n.includes('hp-uvr')) return { label: '人声分离（UVR 系列：出人声 / 伴奏）', notFor: '' };
      return { label: 'UVR 系列：人声 / 伴奏分离', notFor: '' };
    }
    if (n.includes('inst_v') || n.includes('instrumental') || n.includes('_inst.')) {
      return { label: '提取伴奏（乐器轨）', notFor: '' };
    }
    if (cat === 'vocal') {
      return { label: '人声 / 伴奏分离（出人声与伴奏两轨）', notFor: '' };
    }
    if (cat === 'single') {
      return { label: '单轨处理模型（只出一轨：干净声 / 目标声）', notFor: '' };
    }
    return { label: '音频分离', notFor: '' };
  }
  // Reuse one fresh, source-specific response when a download follows a
  // list refresh. Offline catalog data is never used to validate downloads.
  let recentManifest;
  async function remoteManifest(ctrl) {
    const urls = modelSrcUrls('manifest.json');
    const key = urls.join('\n');
    if (recentManifest?.key === key && Date.now() - recentManifest.at < 30000)
      return recentManifest.data;
    for (const url of urls) {
      if (ctrl?.signal.aborted) throw new Error('aborted');
      try {
        const timeout = AbortSignal.timeout(4500);
        const signal = ctrl ? AbortSignal.any([ctrl.signal,timeout]) : timeout;
        const r = await net.fetch(url, { headers:{'user-agent':'FuFumidi'}, signal });
        if (!r.ok) { await r.body?.cancel(); continue; }
        const data = await r.json();
        if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
        recentManifest = { key, data, at:Date.now() };
        return data;
      } catch { /* Continue with the next configured mirror. */ }
    }
    return null;
  }
  async function ensureMsstModels() {
    const manifestFile = path.join(modelsDir(), 'msst-manifest.json');
    let manifest = await remoteManifest();
    if (!manifest) {
      try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    } else {
      try { fs.writeFileSync(manifestFile, JSON.stringify(manifest), 'utf8'); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    }
    // 幂等重建注册表
    for (const k of Object.keys(_msstRegistry)) delete _msstRegistry[k];
    if (manifest && typeof manifest === 'object') {
      for (const cat of ['vocal', 'multi', 'single', 'vr']) {
        const seg = manifest[cat];
        if (!seg || typeof seg !== 'object') continue;
        for (const key of Object.keys(seg)) {
          const meta = seg[key] || {};
          const file = meta.model;
          const hit = file ? MSST_CATALOG.find(x => x[0] === file) : null;
          const desc = hit ? hit[1] : (meta.note || '');
          const catOf = hit ? hit[2] : cat;
          _msstRegistry[key] = {
            id: key,
            name: file ? String(file).replace(/\.[^.]+$/, '') : key,
            note: desc, use: desc, arch: inferMsstArch(file || key), best: hit ? (hit[3] || null) : null,
            ...sepUsageOf(file || key, catOf),
            kind: msstKind(catOf), type: 'ghsplit', splitCat: catOf, sizeKey: key,
            outName: file, repo: 'monologue82/Models', dest: path.join(catOf, key),
            minSize: Math.max(1, Math.floor((meta.size || 0) * 0.9)),
            size: meta.size || 0,
            parts: meta.parts, sha256: meta.sha256, downloadable: true, runtime: 'separate',
          };
        }
      }
    }
  }
  // HuggingFace 渠道：官方 / hf-mirror
  const HF_HOSTS = { huggingface: 'huggingface.co', 'hf-mirror': 'hf-mirror.com' };
  const _modelCancels = new Set();
  const _modelAborts = new Map();
  const _modelPause = new Set();
  // 进行中的下载集合：即便页面关闭/切换也保持，模型清单可据此标记「下载中」
  const _activeDownloads = new Set();
  // 统一高速下载器（规范入口，见 docs/DOWNLOADS.md）
  const FastDL = createFastDownload({ net, fs, path });
  const packs = modelPacks.installTools({ fs, FastDL, sha256File });

  // Keep resumable files out of model status and size checks. A partial
  // segmented transfer can be larger than a model's minimum size.
  function fileStamp(file) {
    const st = fs.statSync(file,{throwIfNoEntry:false});
    return st ? [st.ino,st.size,st.ctimeMs,st.mtimeMs].join('.') : '';
  }
  function installedBytes(file) {
    try {
      const st = fs.statSync(file);
      if (st.isFile()) return st.size;
      if (!st.isDirectory()) return 0;
      let bytes = 0;
      for (const entry of fs.readdirSync(file, { withFileTypes:true })) {
        if (entry.isSymbolicLink() || /\.(?:parts|tmp|part\d*|fs\d+)$/i.test(entry.name)) continue;
        bytes += installedBytes(path.join(file,entry.name));
      }
      return bytes;
    } catch { return 0; }
  }
  function ownedFolder(folder) {
    try {
      const base = modelsDir();
      const rel = path.relative(base,folder);
      return !path.isAbsolute(rel) && !rel.startsWith('..') &&
        fs.lstatSync(base).isDirectory() && fs.lstatSync(folder).isDirectory() &&
        !path.relative(path.resolve(fs.realpathSync(base),rel),fs.realpathSync(folder));
    } catch { return false; }
  }
  function completedFile(file) {
    try {
      if (ownedFolder(path.dirname(file)) && fs.lstatSync(file).isFile()) FastDL.cleanDownloadParts?.(file);
    } catch { /* Cleanup must not turn a successful installation into a failure. */ }
  }
  // A .parts directory can contain another model's resumable download.
  // Remove only the expected, completed volumes, then remove the folder if empty.
  function releaseVolumes(folder, names) {
    if (!ownedFolder(folder)) return;
    for (const {name,size} of names) {
      if (path.basename(name) !== name) continue;
      const file = path.join(folder,name);
      try {
        const st = fs.lstatSync(file,{throwIfNoEntry:false});
        if (!st?.isFile() || st.nlink !== 1 || (size && st.size !== size)) continue;
        FastDL.cleanDownloadParts?.(file);
        fs.unlinkSync(file);
      } catch { /* A file may still be open. */ }
    }
    try { fs.rmdirSync(folder); } catch { /* Preserve other files. */ }
  }
  // Stream volumes in order and hash exactly the bytes written. Await closing
  // the destination and verify its actual length before accepting the digest.
  // A failed merge leaves all source volumes available for the next attempt.
  function configFor(spec, dir) {
    if(!spec.id.startsWith('muscriptor_'))return null;
    const defaults = {
      small: { dim:768, num_heads:12, num_layers:14, card:1393 },
      medium: { dim:1024, num_heads:16, num_layers:24, card:1395 },
      large: { dim:1536, num_heads:24, num_layers:48, card:1395 },
    }[spec.sizeKey];
    if (!defaults) return null;
    let previous;
    try {previous=JSON.parse(fs.readFileSync(path.join(dir,'config.json'),'utf8'));} catch { /* missing or unreadable */ }
    if (previous && Object.entries(defaults).every(([k,v])=>Number(previous[k])===v)) return null;
    return {...(previous && typeof previous==='object'&&!Array.isArray(previous)?previous:{}), ...defaults};
  }
  async function mergeVolumes(files, dest, ctrl, sha256, digests) {
    const { pipeline } = require('node:stream/promises');
    const hash = sha256 && require('node:crypto').createHash('sha256');
    let written = 0, created = false;
    const output = fs.createWriteStream(dest, { flags: 'wx' });
    output.once('open', () => { created = true; });
    const pieces = async function *() {
      for (const [index,file] of files.entries()) {
        const expected=digests?.[index];
        const partHash=expected&&require('node:crypto').createHash('sha256');
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.nlink !== 1) throw new Error('模型分卷位置已被占用');
        for await (const chunk of fs.createReadStream(file, { highWaterMark: 256 * 1024 })) {
          if (ctrl.signal.aborted) throw new Error('aborted');
          if (hash) hash.update(chunk);
          if (partHash) partHash.update(chunk);
          written += chunk.length;
          yield chunk;
        }
        if(partHash && partHash.digest('hex')!==expected) {
          fs.unlinkSync(file);
          throw new Error('分卷 '+(index+1)+' 校验失败，重试仅下载损坏分卷');
        }
      }
    };
    try {
      await pipeline(pieces(), output, { signal: ctrl.signal });
      if (fs.statSync(dest).size !== written) throw new Error('合并后文件大小不符');
      return hash ? hash.digest('hex') : '';
    } catch (error) {
      if (created) try { fs.unlinkSync(dest); } catch { /* Keep the original error. */ }
      throw error;
    }
  }
  function releaseArchive(archive) {
    if (!ownedFolder(path.dirname(archive))) return;
    try {
      const st = fs.lstatSync(archive,{throwIfNoEntry:false});
      if (!st?.isFile() || st.nlink !== 1) return;
      FastDL.cleanDownloadParts?.(archive);
      fs.unlinkSync(archive);
    } catch { /* Do not affect user files or installation state. */ }
  }
  /** 取消 / 暂停的统一契约：FastDL 每读一块都会问一次，用户点了就立刻停 */
  const guardOf = (id) => ({ get aborted() { return _modelCancels.has(id) || _modelPause.has(id); } });

  ipcMain.handle('model:list', async () => {
    const dir = modelsDir();
    const items = [];
    // ★ 兜底：清单里任何一处抛都会让界面显示「模型全没了」（renderer 拿到 reject 就当空数组）。
    //   条目本身出问题只该跳过它自己 —— 所以整个收集过程包在 try 里，有多少返回多少。
    const guard = (fn) => { try { return fn(); } catch (e) { try { console.warn('[models] 列条目失败:', e && e.message); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } } };
    try { await ensureMsstModels(); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    // ★ 「已下载但跑不动」的**唯一判据处**：与 main/separate-common.js 同一份逻辑，
    //   界面里不许再另写一套。MSST 模型走下面第二个循环，两处都必须带上这个字段 ——
    //   漏一处就会出现「列表里显示已下载、一点就报缺少配置文件」（实测踩过）。
    const sepUsable = (m) => {
      if (!m || (m.type !== 'ghsplit' && !(m.kind === 'separate' && m.type === 'pack'))) return null;
      try {
        const r = resolveSeparateModel(m.id);
        if (!r) return null;
        if (m.type === 'pack' && !r.exists) return {ready:false, why:r.error};
        // 缺配置与"有没有下载"无关 —— 仓库里就没有它的 .yaml，下完也用不了，必须先说清楚
        if (SepCommon.archNeedsConfig(r.arch) && !r.configPath) {
          // roformer 两族的配置引擎能自己从权重推出来（生成后跑一次前向校验）→ 仍算可用
          if (SepCommon.archSelfConfigurable(r.arch)) return { ready: true, why: '', auto: true };
          return { ready: false, why: r.exists ? '缺少配置文件' : '缺少配置文件（下载后也用不了）' };
        }
        if (!r.exists) return { ready: false, why: '未下载' };
        return { ready: true, why: '' };
      } catch (e) { return null; }
    };
    const push = (name, p, note, extra) => {
      try {
        const st = fs.statSync(p);
        items.push(Object.assign({ name, path: p, size: st.size, exists: true, note: note || '' }, extra || {}));
      } catch (e) { items.push(Object.assign({ name, path: p, size: 0, exists: false, note: note || '' }, extra || {})); }
    };
    // 钢琴与扩展模型使用相同的大小、完整性与下载状态规则。
    // 扩展模型（MuScriptor / Aria-AMT 等）：整目录检查
    for (const k of Object.keys(MODEL_REGISTRY)) {
      const m = MODEL_REGISTRY[k];
      // ★ 外部门户没有本地落点（没有 dest）——这里必须跳过：
      //   path.join(dir, undefined) 会直接抛，而它在 try 之外，**整份模型清单会变成空的**
      //   （实测：资源中心 6 个分类的计数全变成 0）。它们单独在下面 push。
      if (m.type === 'link') continue;
      if (!m.dest) continue;   // 没有落点的条目（历史遗留）直接跳过，不许拖垮整份清单
      let dest = path.join(dir, m.dest);
      let builtin;
      // Check only the relevant package representation, avoiding a second runtime tree walk.
      let exists = false, size = 0, verified=false, identity='';
      let fromBundle = false;      // true = 随包自带（不是用户下载的）
      if (m.type==='native-cli' && !_activeDownloads.has(m.id)) {
        try{nativeDettato.recover(dest);}catch(e){builtin={installIssue:String(e.message)};}
      }
      if (m.type === 'pack'||m.type==='native-cli') {
        const base = m.builtin && path.join(Paths.bundledModelsDir(),m.dest);
        const state = await packs.inspect(m, dest, base);
        if (m.builtin) {
          fromBundle = true;
          if (state.bundleBytes === m.size) dest = base;
          builtin = { builtin:true, bundleBytes:state.bundleBytes, userBytes:state.size-state.bundleBytes,
            components:m.components.length, missing:state.missing.map(p=>p.path),
            downloadBytes:m.size-state.size };
        }
        size = state.size;
        exists = state.exists;
        verified = exists;
        if (m.type==='native-cli'&&!exists&&!m.components.some(c=>c.path.endsWith('.exe')&&fs.existsSync(path.join(dest,c.path))))size=0;
        if (exists) identity=state.files.map(file=>fileStamp(file)).join('-');
      } else if (m.type === 'hf' && m.hfFiles) {
          const state=await packs.inspect({...m,components:m.hfFiles},dest);
          size=state.size;
          exists=verified=state.exists;
          if(exists) identity=m.hfFiles.map(f=>fileStamp(path.join(dest,f.path))).join('-');
        } else if (m.type === 'ghsplit') {
        // 分卷下载：以最终合并产物为准，避免下载中的 .parts 被误判为「已就绪」
        const finalFile = path.join(dest, m.splitCat ? (m.outName || '') : 'model.safetensors');
        const stat = fs.lstatSync(finalFile,{throwIfNoEntry:false});
        if (stat?.isFile()) {
          size=stat.size;
          exists=(m.size ? size===m.size : size>=m.minSize) && !configFor(m,dest);
          verified=exists && !!m.sha256 && packs.verifiedState(finalFile,m)===true;
          identity=fileStamp(finalFile);
        }
      } else if (m.type === 'link') {
        // 外部门户：没有本地落点，永远显示「未安装」，卡片上给「打开来源」
        exists = false; size = 0;
      } else if (m.unpack) {
        // ★ 解包型（hFT / YourMT3+ / MIROS / hnsep）：统一按 unpackMarker 判「装没装好」。
        //   以前这里和普通条目混用 `dirSize >= minSize` —— 半截解包、错版结构都算「已安装」，
        //   用户一点开始才在引擎里报「未找到运行时」（这种不一致不报错，最难查）。
        const st = unpackEntryState(m, dest);
        exists = st.exists; size = st.size;
        if(m.archiveFiles && exists){
          identity=m.archiveFiles.map(f=>fileStamp(path.join(dest,f.name))).join('-');
          exists=verified=(await Promise.all(m.archiveFiles.map(f=>packs.valid(path.join(dest,f.name),f)))).every(Boolean);
        }
        if (st.bundled) fromBundle = true;
      } else {
        size = installedBytes(dest);
        exists = size >= m.minSize;
        if (m.sha256 && m.size && m.type!=='hf') {
          exists=exists && size===m.size;
          verified=exists && (m.runtime==='dettato-native'?await packs.valid(dest,m):packs.verifiedState(dest,m)===true);
          if(m.runtime==='dettato-native')exists=verified;
        }
      }
      // 音频处理（分离）「能不能真跑起来」：面板必须看得见「已下载但缺配置」这类模型 ——
      // 否则用户选中它、点了开始才在引擎里炸出「该模型缺少配置文件」（实测 UVR 家族就撞过）。
      // 判据与 main/separate-common.js 完全同一份，不在界面里另写一套。
      const sepInfo = m.kind === 'separate' && m.type === 'pack' && !exists
        ? { ready: false, why: size ? '模型文件不完整，请重新下载' : '未下载' } : sepUsable(m);
      items.push({
        id: m.id, name: m.name, path: dest, size, exists, verified,
        fingerprint:exists ? require('node:crypto').createHash('sha256').update(identity || fileStamp(m.unpackMarker?path.join(dest,m.unpackMarker):dest)).digest('hex').slice(0,24) : '',
        active: _activeDownloads.has(m.id), termsRequired:!!m.termsRequired, homepage:m.homepage, license:m.license,
        downloadable: m.downloadable !== false, downloadBytes: m.id===nativeDettato.cli ? nativeDettato.asset.bytes : m.size || (m.id==='piano_transcription'?171966578:0), splitCat: m.splitCat, note: m.note, kind: m.kind, arch: m.arch, use: m.use, type: m.type, repo: m.repo, gated: !!m.gated, runtime: m.runtime,
        // sepReady/sepWhy 是转录页的加速状态徽章在读的（b749152），GSV 的 group 已随路线删除
        sepReady: sepInfo ? sepInfo.ready : undefined, sepWhy: sepInfo ? sepInfo.why : undefined,        url: m.url || undefined, external: !!m.external,
        // 随包自带（如乐器组标签模型）：界面可显示「随包附带」，删除只删下载的副本
        bundled: fromBundle || undefined, ...builtin,
        needsRepair: !exists && (m.builtin || size>0 || ((m.checkOnnx || m.type==='pack' || m.unpack) && fs.existsSync(dest))) && !_activeDownloads.has(m.id) || undefined,
      });
    }
    // 翻唱模型（用户导入的 RVC 模型，见 main/rvc.js）：不下载、不更新，只列出与删除
    for (const m of RVC.list()) {
      items.push({
        id: 'rvc:' + m.id, name: m.name, path: m.dir, size: m.size || 0, exists: true,
        downloadable: false, kind: 'rvc', arch: RVC.archLabel(m), use: RVC.useLabel(m),
        note: RVC.noteLabel(m), type: 'rvc', imported: true,
        engine: m.engine, version: m.version || '', sr: m.sr || 0,
      });
    }
    // MSST 分离模型（动态注册的全部分类）
    for (const k of Object.keys(_msstRegistry)) {
      const m = _msstRegistry[k];
      if (!m || !m.dest) continue;
      const dest = path.join(dir, m.dest);
      const finalFile = path.join(dest, m.outName || '');
      let size = 0, exists = false;
      if (fs.existsSync(finalFile)) { size = fs.statSync(finalFile).size; exists = size >= m.minSize; }
      else { size = m.size || 0; }  // 未下载时展示清单总大小
      const sepInfo = m.kind === 'separate' && m.type === 'pack' && !exists
        ? { ready: false, why: size ? '模型文件不完整，请重新下载' : '未下载' } : sepUsable(m);
      items.push({
        id: m.id, name: m.name, path: dest, size, exists, active: _activeDownloads.has(m.id),
        downloadable: true, downloadBytes: m.size, splitCat: m.splitCat, note: m.note, kind: m.kind, arch: m.arch, use: m.use,
        type: m.type, repo: m.repo, runtime: m.runtime, parts: m.parts, group: 'msst', best: m.best || null,
        useLabel: m.label || '', useNotFor: m.notFor || '',
        sepReady: sepInfo ? sepInfo.ready : undefined, sepWhy: sepInfo ? sepInfo.why : undefined,
        sepAuto: sepInfo ? !!sepInfo.auto : undefined,
      });
    }
    return items;
  });
  ipcMain.handle('model:cancel', async (_e, id) => {
    if (id) { _modelCancels.add(id); try { const c = _modelAborts.get(id); if (c) c.abort(); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } } }
    return { ok: true };
  });
  ipcMain.handle('model:delete', async (_e, id) => {
    if (MODEL_REGISTRY[id]?.builtin) return {ok:false,error:'内置转录模型不可卸载'};
    try {
      if (_activeDownloads.has(id)) return { ok: false, error: '请先停止下载' };
      // 翻唱模型（用户导入的 RVC 模型）：只删它自己那个目录，不动别的
      if(nativeDettato.ids.includes(id)&&_activeDownloads.has(nativeDettato.cli))return {ok:false,error:'请先停止安装'};
      if(id===nativeDettato.cli)return await nativeDettato.uninstall(path.join(modelsDir(),nativeDettato.dir),{valid:packs.valid,active:_activeDownloads});
      if (String(id || '').startsWith('rvc:')) return RVC.remove(String(id).slice(4));
      let p = null;
      if (MODEL_REGISTRY[id]) p = path.join(modelsDir(), MODEL_REGISTRY[id].dest);
      else if (_msstRegistry[id]) p = path.join(modelsDir(), _msstRegistry[id].dest);
      if (!p || !fs.existsSync(p)) {
        const sp = MODEL_REGISTRY[id];
        if (sp && sp.bundled) return { ok: false, error: '该模型随包分发，没有下载副本可删' };
        return { ok: false, error: 'not found' };
      }
      // ★ 统一走 removeModelArtifacts：dest 之外连 `.oudep`（压缩包，MIROS 一个 5 GB）、
      //   `.parts`（分片目录）、`.tmp` / `.part`（半成品）一起清。
      //   以前失败一次下载就留几个 GB，而模型清单仍显示「未安装」，用户手动删目录也清不掉。
      removeModelArtifacts(p);
      return { ok: true };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  // 本地模型压缩包导入：自动识别 MuScriptor Small/Medium/Large、Aria-AMT、钢琴模型等
  const MODEL_DEST_MATCHERS = [
    { re: /muscriptor[\\/]small[\\/]/i, dest: 'muscriptor/small' },
    { re: /muscriptor[\\/]medium[\\/]/i, dest: 'muscriptor/medium' },
    { re: /muscriptor[\\/]large[\\/]/i, dest: 'muscriptor/large' },
    { re: /aria_amt[\\/]/i, dest: 'aria_amt' },
    { re: /piano_transcription[\\/]/i, dest: 'piano_transcription' },
  ];
  function walkFiles(dir, out = []) {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) walkFiles(p, out);
      else out.push(p);
    }
    return out;
  }
  // 分卷压缩包：把 .001/.002 等按顺序拼接回单文件（7z 分卷 zip/7z 均适用）
  async function combineSplitArchive(firstPart, outFile) {
    const dir = path.dirname(firstPart);
    const base = path.basename(firstPart).replace(/\.\d{3,}$/, '');
    const parts = [];
    for (let i = 1; ; i++) {
      const p = path.join(dir, base + '.' + String(i).padStart(3, '0'));
      if (fs.existsSync(p)) parts.push(p);
      else break;
    }
    if (parts.length < 2) return firstPart;
    const bytes=parts.reduce((total,file)=>total+fs.statSync(file).size,0);
    FastDL.checkDiskSpace(outFile,bytes);
    const { pipeline }=require('node:stream/promises');
    const pieces=async function*() {
      for(const file of parts)yield* fs.createReadStream(file);
    };
    await pipeline(pieces(),fs.createWriteStream(outFile,{flags:'wx'}));
    if(fs.statSync(outFile).size!==bytes)throw Error('本地分卷合并后长度不符');
    return outFile;
  }
  function checkUnpackSpace(file, outDir, options) {
    // Read the central directory only. A compressed length is not an
    // estimate of free space needed by a locally imported ZIP.
    const plan=inspectEntries(file,outDir,{...options,streamThreshold:1});
    if (!plan.ok)throw Error('压缩包安全校验未通过：'+plan.error);
    FastDL.checkDiskSpace(path.join(outDir,'extract'),plan.bytes);
    return plan.bytes;
  }
  async function extractLocalArchive(file, outDir) {
    const ext = path.extname(file).toLowerCase();
    // ★ `.oudep` 是 OpenUTAU 的依赖包扩展名，**内容就是 zip**（实测前 4 字节 50 4B 03 04），
    //   所以按 zip 走同一套安全解包；单独列出来是因为用户在资源中心拿到的就是这个名字。
    if (ext === '.zip' || ext === '.oudep') {
      checkUnpackSpace(file,outDir);
      const result=await safeExtractFile(file,outDir);
      if(!result.ok)throw Error(result.error);
      return;
    }
    // Non-ZIP extractors do not expose a trusted expanded size here.
    // Check a lower bound before unpacking and the actual tree on install.
    FastDL.checkDiskSpace(path.join(outDir,'extract'),fs.statSync(file).size);
    if (ext === '.7z') {
      const exe = (() => { try { return process.env.SEVENZIP || '7z'; } catch (e) { return '7z'; } })();
      return new Promise((resolve, reject) => {
        const p = spawn(exe, ['x', '-y', '-o' + outDir, file], { stdio: 'ignore', windowsHide: true });
        p.on('error', reject);
        p.on('close', code => code === 0 ? resolve() : reject(new Error('7z 解压失败，请确认系统已安装 7-Zip 或在 PATH 中')));
      });
    }
    if (ext === '.tar' || ext === '.gz' || ext === '.tgz' || ext === '.tar.gz' || ext === '.txz' || ext === '.tar.xz') {
      const args = ext === '.gz' || ext === '.tgz' || ext === '.tar.gz'
        ? ['-xzf', file, '-C', outDir]
        : ['-xf', file, '-C', outDir];
      return new Promise((resolve, reject) => {
        const p = spawn('tar', args, { stdio: 'ignore', windowsHide: true });
        p.on('error', reject);
        p.on('close', code => code === 0 ? resolve() : reject(new Error('tar 解压失败')));
      });
    }
    throw new Error('仅支持 .zip / .7z / .tar / .tar.gz 模型压缩包');
  }
  function detectModelDest(extractedDir, archiveName) {
    const files = walkFiles(extractedDir);
    for (const m of MODEL_DEST_MATCHERS) {
      if (files.some(f => m.re.test(f))) return m.dest;
    }
    const n = String(archiveName || '').toLowerCase();
    if (n.includes('muscriptor_small') || n.includes('muscriptor-small') || n.includes('muscriptor small')) return 'muscriptor/small';
    if (n.includes('muscriptor_medium') || n.includes('muscriptor-medium') || n.includes('muscriptor medium')) return 'muscriptor/medium';
    if (n.includes('muscriptor_large') || n.includes('muscriptor-large') || n.includes('muscriptor large')) return 'muscriptor/large';
    if (n.includes('aria_amt')) return 'aria_amt';
    if (n.includes('piano_transcription') || n.includes('piano transcription')) return 'piano_transcription';
    return null;
  }
  function findModelSourceDir(root, dest) {
    const parts = dest.split('/');
    const last = parts[parts.length - 1];
    const dirs = [];
    const walk = (dir) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!f.isDirectory()) continue;
        const p = path.join(dir, f.name);
        dirs.push(p);
        walk(p);
      }
    };
    walk(root);
    // 优先匹配完整路径（muscriptor/small 等）；退而求其次匹配目录名
    for (const d of dirs) {
      const rel = path.relative(root, d).split(path.sep).join('/');
      if (rel.toLowerCase() === dest.toLowerCase()) return d;
    }
    for (const d of dirs) {
      if (path.basename(d).toLowerCase() === last.toLowerCase() && d.toLowerCase().includes(parts[0].toLowerCase())) return d;
    }
    for (const d of dirs) {
      if (path.basename(d).toLowerCase() === last.toLowerCase()) return d;
    }
    return root;
  }
  ipcMain.handle('model:importLocal', async (_e, filePath, target) => {
    try {
      if(target===nativeDettato.cli){
        return await nativeDettato.install(filePath,path.join(modelsDir(),nativeDettato.dir),{
          valid:packs.valid,active:_activeDownloads,checkDiskSpace:FastDL.checkDiskSpace,
        });
      }
      if (!filePath || !fs.existsSync(filePath)) return { ok: false, error: '压缩包不存在' };
      const ext = path.extname(filePath).toLowerCase();
      const splitMatch = filePath.match(/\.(zip|7z|tar|gz|tgz|txz)\.[0-9]{3,}$/i);
      const isSplit = !!splitMatch;
      const validExt = isSplit ? '.' + splitMatch[1].toLowerCase() : ext;
      if (!['.zip', '.7z', '.tar', '.gz', '.tgz', '.tar.gz', '.txz', '.tar.xz'].includes(validExt)) return { ok: false, error: '不支持的压缩包格式' };
      const temp=Paths.tempDir();
      fs.mkdirSync(temp,{recursive:true});
      const tmp=fs.mkdtempSync(path.join(temp,'fufumidi-model-import-'));
      try {
        let archiveFile = filePath;
        if (isSplit) {
          const combinedName = path.join(tmp, 'combined' + validExt);
          archiveFile = await combineSplitArchive(filePath, combinedName);
        }
        const extracted=path.join(tmp,'payload');
        fs.mkdirSync(extracted);
        await extractLocalArchive(archiveFile, extracted);
        const aug=MODEL_REGISTRY.transkun_v2_aug;
        const augFound=fs.existsSync(path.join(extracted,aug.unpackMarker));
        const dest = augFound ? aug.dest : detectModelDest(extracted, path.basename(filePath));
        if (!dest) return { ok: false, error: '无法识别压缩包中的模型类型（MuScriptor / Aria-AMT / TransKun V2 Aug / 钢琴模型）' };
        const spec=Object.values(MODEL_REGISTRY).find(m=>m.dest===dest);
        if(spec && _activeDownloads.has(spec.id))throw Error('模型正在安装，请稍后重试');
        const srcDir = augFound?extracted:findModelSourceDir(extracted, dest);
        const destDir = path.join(modelsDir(), dest);
        if(augFound && !await packs.valid(archiveFile,aug))throw Error('请使用 TransKun 官方 V2 Aug 压缩包');
        if(spec)_activeDownloads.add(spec.id);
        try{
          const totalSize=await require('./model-install').installTree(srcDir,destDir,{
            parts:augFound?aug.archiveFiles:undefined,validate:packs.valid,
          });
          return { ok:true, path:destDir, size:totalSize, model:dest };
        }finally{if(spec)_activeDownloads.delete(spec.id);}
      } finally {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
      }
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('folder:setWatch', (_e, dir, enabled) => {
    try {
      const win = BrowserWindow.fromWebContents(_e.sender);
      const key = win ? win.id : 0;
      if (_folderWatchers.has(key)) { try { _folderWatchers.get(key).close(); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } } _folderWatchers.delete(key); }
      if (!enabled || !dir || !fs.existsSync(dir)) return { ok: true };
      const exts = new Set(['.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.wma', '.mp4', '.mkv', '.avi', '.mov', '.webm']);
      let timer = null;
      const w = fs.watch(dir, { persistent: false }, (_ev, filename) => {
        if (!filename) return;
        const full = path.join(dir, filename.toString());
        if (exts.has(path.extname(full).toLowerCase())) {
          clearTimeout(timer);
          timer = setTimeout(() => { if (win && !win.isDestroyed()) win.webContents.send('folder-watch:file', full); }, 300);
        }
      });
      _folderWatchers.set(key, w);
      return { ok: true };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('model:pause', async (_e, id) => {
    if (id) { _modelPause.add(id); try { const c = _modelAborts.get(id); if (c) c.abort(); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } } }
    return { ok: true };
  });
  // HuggingFace 整仓下载（MuScriptor / Aria-AMT）。
  // 官方 huggingface.co 在国内常遇网关错误（502/5xx），逐请求按「CNB 镜像 → 官方 → hf-mirror」回退；
  // 401/403（授权类）、取消/暂停不回退。
  // 文件字节一律交给 FastDL.downloadMany —— 多文件并发 + 断点续传 + 每文件大小校验，
  // 不再自己写「单文件单连接、逐个串行」的循环（那是整仓下载慢的主因）。
  async function downloadHfRepo(spec, channel, win, ctrl, token) {
    // 渠道序列：用户显式指定则优先该渠道，官方失败自动落到 hf-mirror
    const hosts = channel && HF_HOSTS[channel] && HF_HOSTS[channel] !== HF_HOSTS.huggingface
      ? [HF_HOSTS[channel], HF_HOSTS.huggingface, HF_HOSTS['hf-mirror']]
      : [HF_HOSTS.huggingface, HF_HOSTS['hf-mirror']];
    const destDir = path.join(modelsDir(), spec.dest);
    fs.mkdirSync(destDir, { recursive: true });
    const auth = {};
    if (spec.gated && token) auth.Authorization = 'Bearer ' + token;
    const headers = { 'user-agent': 'FuFumidi', ...auth };
    const isAuthErr = (code) => code === 401 || code === 403;
    // gated 模型未带 Token 时直接给出明确指引，避免下载到一半才 401
    if (spec.gated && !token) throw new Error('该模型需要 HuggingFace 授权：请先在 huggingface.co/' + spec.repo + ' 页面接受许可协议，并在上方填写 HF Token（huggingface.co/settings/tokens 创建）');
    // 自托管模型仓库（国内 CNB / 国外 GitHub）统一资产：model-packs-v1/<packId>__<包内路径>。
    // 这些仓库的文件普遍 >100MiB，超过 git raw 上限，所以一律走 Release 资产通道。
    // spec.cnbMirror 里列过的文件另有一条旧的 CNB FuFuMIDI 仓库镜像（已实际上传），
    // 保留在同侧候选中：自托管新资产尚未上传时由它 / HF 兜底，不会下不动。
    const source = DS.sourceOf(readSettings());
    const selfHostedUrls = (rel) => {
      const urls = ModelSources.packUrls(spec.id, rel, { source });
      const m = spec && spec.cnbMirror;
      if (m && m.tag && Array.isArray(m.files) && m.files.includes(rel)) {
        const legacy = DS.cnbRepoReleaseUrl(DS.CNB_MIRROR_REPOS.fufumidi, m.tag, path.basename(rel));
        if (!urls.includes(legacy)) {
          const at = urls.findIndex((u) => /^https:\/\/cnb\.cool\//i.test(u));
          if (source !== 'github' && at >= 0) urls.splice(at + 1, 0, legacy);
          else urls.push(legacy);
        }
      }
      return urls;
    };
    // 带渠道回退的 fetch：成功返回 {res, url}；全渠道失败抛最后错误
    const loadTree = async () => {
      let lastErr;
      for (const host of new Set(hosts)) {
        if (_modelCancels.has(spec.id) || _modelPause.has(spec.id)) throw FastDL.cancelledError();
        try {
          const r = await FastDL.downloadBuffer({
            url:'https://'+host+'/api/models/'+spec.repo+'/tree/main?recursive=true',
            headers,ctrl,maxBytes:8*1024*1024,connectMs:15000,stallMs:20000,
          });
          if (r.ok) return JSON.parse(r.bytes.toString('utf8'));
          lastErr = require('./download-policy').statusError(r);
          if (host === HF_HOSTS.huggingface && spec.gated && isAuthErr(r.status)) throw lastErr;
        } catch (e) {
          if (e.cancelled || (spec.gated && isAuthErr(e.status))) throw e;
          lastErr=e;
        }
      }
      throw lastErr || new Error('所有 HF 渠道均失败');
    };
    const tree = spec.hfFiles?.map(f=>({...f,type:'file',lfs:{oid:f.sha256,size:f.size}})) || await loadTree();
    const files = (tree || []).filter(f => f.type === 'file' && !/^\./.test(path.basename(f.path)));
    if (!files.length) throw new Error('仓库文件列表为空');
    // 每个文件一组候选地址：自托管模型仓库双端（按下载源偏好）打头，HuggingFace 渠道垫底；
    // FastDL 会实测选最快的，自托管资产尚未上传时自动落到 HF。
    const items = files.map((f) => {
      const rel = f.path;
      if (typeof rel!=='string' || /[\\:\0]/.test(rel) ||
          rel.split('/').some(part=>!part||part==='.'||part==='..'||/[. ]$/.test(part))) throw Error('仓库文件路径无效');
      const enc = rel.split('/').map(encodeURIComponent).join('/');
      const urls = [
        ...selfHostedUrls(rel),
        ...hosts.map((h) => 'https://' + h + '/' + spec.repo + '/resolve/' + (spec.revision || 'main') + '/' + enc),
      ];
      // 注意：**不**用 HF 清单里的 f.size 当 expectSize —— LFS 文件报的是指针大小还是实体大小
      // 各端点不一致，猜错会让本来能下的模型直接判失败。完整性交给两道更可靠的关卡：
      // downloadFast 内部比对响应 content-length，外层再校验整仓总大小 >= spec.minSize。
      const preferredUrl = channel === 'hf-mirror'
        ? urls.find(url => url.startsWith('https://' + HF_HOSTS[channel] + '/')) : preferredModelUrl(urls);
      const size=Number(f.lfs?.size || f.size);
      const known=Number.isSafeInteger(size)&&size>0?size:0;
      const resumeKey=/^[0-9a-f]{64}$/i.test(f.lfs?.oid||'')?f.lfs.oid:'';
      return { urls, preferredUrl, dest: path.join(destDir, rel)+'.pending', expectSize:known,
        resumeKey, minSize:known || 1, label:rel };
    });
    const transaction=require('./model-install').transaction(destDir,items.map(f=>f.label));
    transaction.checkPaths();
    transaction.recover();
    const check=()=>{if (ctrl.signal.aborted || guardOf(spec.id).aborted) throw FastDL.cancelledError();};
    const totalKnown = items.reduce((s, it) => s + (it.expectSize || 0), 0);
    FastDL.checkDiskSpace(path.join(destDir, 'placeholder'), totalKnown || spec.minSize || 0);
    await FastDL.downloadMany(items, {
      concurrency: 3,
      headers,
      ctrl,
      isUserAbort: guardOf(spec.id),
      onProgress: (p) => {
        if (!win || win.isDestroyed()) return;
        win.webContents.send('model:progress', {
          id: spec.id, received: p.bytesDone, total: p.bytesTotal || totalKnown,
          percent: p.overallPercent, done: false, speed: p.speed || 0,
          text: p.label ? ('正在下载 ' + p.label + '（已完成 ' + p.doneCount + '/' + p.count + '）') : '',
        });
      },
    });
    for (const file of items) {
      if (file.resumeKey && (await sha256File(file.dest)).toLowerCase()!==file.resumeKey.toLowerCase()) {
        fs.rmSync(file.dest,{force:true});
        throw new Error('仓库文件校验失败 · '+file.label);
      }
    }
    const size = items.reduce((sum,file) => sum + fs.statSync(file.dest).size,0);
    if (size < spec.minSize) throw new Error('下载文件不完整：' + size + ' bytes');
    transaction.commit(items.map(f=>f.label),check);
    for (const file of items) completedFile(file.dest);
    // ★ 音频处理（MSST）模型：**下载完就把配置备齐**（用户 2026-10-15 的决定 ——
    //   配置文件不内置到工具里，改成下载时从上游取 / 现场生成）。失败不阻断下载：
    //   分离前还有一次自愈（engine:separate 会 await ensureSepConfig），界面也会提示缺配置。
    try {
      const mm = _msstRegistry[spec.id];
      if (mm) {
        const got = await ensureSepConfig(spec.id, (t) => {
          if (win && !win.isDestroyed()) win.webContents.send('model:progress', { id: spec.id, text: t, received: size, total: size, percent: 99, done: false, speed: 0 });
        });
        if (got && win && !win.isDestroyed()) {
          win.webContents.send('model:progress', { id: spec.id, text: '配置就绪（' + got.from + '）', received: size, total: size, percent: 100, done: true, speed: 0 });
          return { ok: true, path: destDir, size, config: got.path, configFrom: got.from };
        }
      }
    } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    if (win && !win.isDestroyed()) win.webContents.send('model:progress', { id: spec.id, received: size, total: size, percent: 100, done: true, speed: 0 });
    return { ok: true, path: destDir, size };
  }


  /** 由原始 URL 推导候选下载源（自有 Models 仓库优先 CNB 镜像；GitHub 走加速镜像，其它源原样） */
  // Choose only among existing candidates. Automatic mode lets FastDL race
  // mirrors, manual mode probes the selected endpoint before falling back.
  function preferredModelUrl(urls) {
    const source = DS.sourceOf(readSettings?.());
    if (source === 'auto') return '';
    const host = source === 'cnb' ? /^https:\/\/cnb\.cool\//i
      : /^https:\/\/(?:github\.com|raw\.githubusercontent\.com|huggingface\.co)\//i;
    return urls.find(url => host.test(url)) || '';
  }

  function mirrorUrls(spec) {
    const source = DS.sourceOf(readSettings());
    if (spec.runtime==='dettato-native' && spec.mirrors?.length) return DS.orderUrls(spec.mirrors,[spec.url],source);
    return ModelSources.mirrorUrls(spec, { source });
  }

  // 测速（rankMirrors）、长度探测（remoteSize）、单文件高速下载（downloadSingleFast）
  // 都已收敛进 main/fast-download.js：本文件只保留「候选地址怎么拼」（mirrorUrls）。

  // GitHub Models 仓库分卷下载（MuScriptor / MSST 分离模型 / VR 等所有 gsplit 条目）
  // 流程：清单 → 复用校验过的分卷 → 一次测速 → 并发下载缺失分卷 → 合并 → 大小 + SHA256 校验
  // 三条硬要求，全部来自实测踩坑：
  //   ① 每卷的期望字节数是**推导**出来的（仓库固定 25 MiB 切片、末卷为余数，见 fast-download.js）。
  //      长度不符的分卷一律删掉重下，绝不复用 —— 复用半截分卷会让 SHA 校验在 100% 处失败并无限重来。
  //   ② 合并前先校验「每卷字节数」（downloadMany 用 expectSize 做），合并后再校验「总大小 == 清单 size」，
  //      最后核对流式计算的 SHA256，避免数 GB 权重再读一遍。
  //   ③ SHA256 失败 = 分卷整体不可信 → 连 .parts 一起丢弃重下；只删成品文件会让用户永远卡在同一处失败。
  async function downloadSplitRepo(spec, win, ctrl) {
    const _cat = spec.splitCat || 'muscriptor';   // 分卷仓库分类：muscriptor / vocal / multi / single / vr
    const base = _cat + '/' + spec.sizeKey;       // 仓库内相对路径（ref 由 modelSrcUrls 统一处理）
    const headers = { 'user-agent': 'FuFumidi' };
    // 1) 分卷清单（manifest.json）：parts 数 / 总大小 / SHA256
    const pinned = spec.id.startsWith('muscriptor_') && require('./muscriptor-parts.json')[spec.sizeKey];
    const manifest = pinned ? null : await remoteManifest(ctrl);
    const meta = pinned || (manifest && manifest[_cat] && manifest[_cat][spec.sizeKey]);
    if(meta && spec.sha256 && meta.sha256!==spec.sha256) throw Error('模型版本已变化，请刷新资源清单');
    if (!meta || !meta.parts) throw new Error('分卷清单获取失败：请确认 Models 仓库已发布 ' + spec.sizeKey + ' 分卷（manifest.json）');
    const parts = Number(meta.parts);
    if (!parts) throw new Error('分卷清单缺少 parts');
    const model = meta.model || 'model.safetensors';
    if (typeof model !== 'string' || /[\\/:]/.test(model) || model === '..' || model === '.' ||
        !Number.isSafeInteger(parts) || parts < 1 || parts > 10000) throw new Error('分卷清单无效');
    const total = Number(meta.size) || 0;
    if (!Number.isSafeInteger(total) || total < 0 ||
        (meta.sha256 && !/^[a-f0-9]{64}$/i.test(meta.sha256)) ||
        (meta.digests && (!Array.isArray(meta.digests) || meta.digests.length!==parts ||
          !meta.digests.every(d=>/^[a-f0-9]{64}$/i.test(d)))))throw Error('模型分卷版本或摘要清单无效，请刷新资源清单');
    const destDir = path.join(modelsDir(), spec.dest);
    fs.mkdirSync(destDir, { recursive: true });
    const outFile = path.join(destDir, model);
    const partName = (i) => model + '.part' + String(i).padStart(2, '0');
    const partsDir = path.join(destDir, '.parts');
    const layoutOk = FastDL.partsLayoutOk(total, parts);
    const expectBytes = (i) => (layoutOk ? FastDL.expectedPartSize(total, parts, i) : 0);
    const release = () => releaseVolumes(partsDir,Array.from({length:parts},(_,i) =>
      ({ name:partName(i+1), size:expectBytes(i+1) })));
    const partUrls = (name) => modelSrcUrls(base + '/' + name);
    const sendP = (p) => { if (win && !win.isDestroyed()) win.webContents.send('model:progress', Object.assign({ id: spec.id }, p)); };
    // 2) 已存在且完整 → 直接返回（避免重复下载）
    const knownFiles = pinned ? [model,'config.json'] : [model];
    const tx = require('./model-install').transaction(destDir, knownFiles);
    tx.recover();
    const check=()=>{if(ctrl.signal.aborted) throw FastDL.cancelledError();};
    const install = replace => {
      const files=replace?[model]:[];
      const cfg=configFor(spec,destDir);
      if(cfg) {
        const staged=path.join(destDir,'config.json.pending');
        const existing=fs.lstatSync(staged,{throwIfNoEntry:false});
        if(existing && (!existing.isFile() || existing.nlink!==1)) throw Error('配置路径冲突');
        fs.writeFileSync(staged,JSON.stringify(cfg,null,2),'utf8');
        files.push('config.json');
      }
      tx.commit(files,check);
    };
    if (fs.existsSync(outFile) && total && meta.sha256) {
      sendP({phase:'verify',received:0,total,percent:0,done:false});
      if (await packs.valid(outFile,meta)) {
        check();
        install(false);
        if(fs.existsSync(partsDir))release();
        sendP({phase:'verify',received:total,total,percent:100,done:true});
        return {ok:true,path:destDir,size:total,existed:true};
      }
    }
    check();
    fs.mkdirSync(partsDir, { recursive: true });
    if (!ownedFolder(partsDir)) throw new Error('模型分卷目录不能是链接');
    // 4) 复用「已下完且长度正确」的分卷；长度不对的一律删掉重下
    const jobs = [];
    let reuseBytes = 0, needBytes = 0;
    for (let i = 1; i <= parts; i++) {
      const dest = path.join(partsDir, partName(i));
      const want = expectBytes(i);
      let have = 0;
      const entry = fs.lstatSync(dest,{throwIfNoEntry:false});
      if (entry && (!entry.isFile() || entry.nlink !== 1)) throw new Error('模型分卷位置已被占用');
      have = entry?.size || 0;
      const digest=meta.digests?.[i-1];
      check();
      if (have>0 && (!want || have===want) && (digest ? await packs.valid(dest,{size:want || have,sha256:digest}) : !!meta.sha256)) {
        reuseBytes+=have;continue;
      }
      if (have > 0) { try { fs.rmSync(dest, { force: true }); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } }
      jobs.push({ urls: partUrls(partName(i)), dest, expectSize: want, resumeKey:digest, expectedSha256:digest, minSize: want || 1024, label: partName(i), singleStream: true });
      needBytes += want || (total ? Math.ceil(total / parts) : 0);
    }
    // 5) 磁盘预检：分卷 + 合并临时文件（不够就在动手前报，别等到 90%）
    FastDL.checkDiskSpace(outFile, needBytes + (total || needBytes + reuseBytes) + 64 * 1024 * 1024);
    // 6) 只测速一次，其余分卷复用同一份源顺序（省掉每卷一次测速）
    let hostRank = [];
    if (jobs.length) {
      const first = jobs[0];
      const primary = preferredModelUrl(first.urls);
      if (primary) hostRank = [new URL(primary).host];
      else try {
        hostRank = FastDL.hostRankOf(await FastDL.rankMirrors(first.urls, ctrl, {
          fastStart: true, expectSize: first.expectSize, minSize: first.minSize,
        }));
      } catch { /* A failed probe still leaves the original candidate order. */ }
    }
    const partsConcurrency = Math.min(FastDL.PARTS_CONCURRENCY, Math.max(1, jobs.length));
    const denom = total || (reuseBytes + needBytes);
    sendP({
      received: reuseBytes, total: denom, percent: denom ? Math.min(99, Math.round(reuseBytes / denom * 100)) : 0, done: false, speed: 0,
      text: '共 ' + parts + ' 个分卷（' + (meta.digests?'已校验 ':'待整包校验 ') + (parts - jobs.length) + ' 个）· 并行 ' + partsConcurrency + ' 路',
    });
    // 7) 并发下载缺失分卷（每卷一个连接；CNB 的 git raw 不支持 Range，提速只能靠多卷并行）
    if (jobs.length) {
      let spT = 0, spB = 0, spSpeed = 0;
      const speedOf = (received) => {
        const now = Date.now();
        if (!spT) { spT = now; spB = received; return 0; }
        if (now - spT >= 500) { spSpeed = ((received - spB) / (now - spT)) * 1000; spT = now; spB = received; }
        return spSpeed;
      };
      await FastDL.downloadMany(jobs, {
        concurrency: partsConcurrency,
        hostRank,
        headers,
        ctrl,
        isUserAbort: guardOf(spec.id),
        onProgress: (p) => {
          const received = reuseBytes + (p.bytesDone || 0);
          const pct = denom ? Math.min(99, Math.round(received / denom * 100)) : Math.round(((p.doneCount || 0) / Math.max(1, p.count)) * 100);
          sendP({
            received, total: denom, percent: pct, done: false, speed: speedOf(received),
            text: '分卷 ' + Math.min(p.count, (p.doneCount || 0) + 1) + '/' + p.count + ' · 并行 ' + partsConcurrency + ' 路',
          });
        },
      });
    }
    // 8) 按序合并（先写临时文件再原子重命名，中断不会留下半成品最终文件）
    const tmpOut = outFile + '.pending';
    try { fs.rmSync(tmpOut, { force: true }); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
    const files = Array.from({length:parts}, (_,i) => path.join(partsDir, partName(i + 1)));
    sendP({phase:'verify',received:total,total,percent:99,done:false});
    const mergedDigest = await mergeVolumes(files,tmpOut,ctrl,meta.sha256,meta.digests);
    const size = fs.statSync(tmpOut).size;
    if (total && size !== total) {
      try { fs.rmSync(tmpOut, { force: true }); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
      throw new Error('合并后大小不符：' + size + '/' + total + '（分卷不完整，已丢弃半成品；重试只补缺的卷）');
    }
    // 缺少独立摘要的旧分卷只能依赖整包校验，校验失败仅丢弃这些未验证缓存。
    if (meta.sha256) {
      const hash = mergedDigest;
      if (hash !== meta.sha256) {
        try { fs.rmSync(tmpOut, { force: true }); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
        if(!meta.digests)release();
        throw new Error('SHA256 校验失败，未替换原有模型');
      }
    }
    if (ctrl.signal.aborted) throw FastDL.cancelledError();
    if (size < (spec.minSize || 0)) throw new Error('下载文件不完整：' + size + ' bytes');
    sendP({phase:'install',received:size,total,percent:99,done:false});
    install(true);
    const finalSize = size;
    release();
    sendP({ received: finalSize, total: finalSize, percent: 100, done: true, speed: 0 });
    return { ok: true, path: destDir, size: finalSize };
  }

  /* ==================================================================
   * 可选引擎「运行时包」的统一安装通道（2026-10-21）
   * ==================================================================
   * 背景：hFT-Transformer / YourMT3+ / MIROS（以及 hnsep）都是「下一个压缩包、
   * 解开才算装好」的形态，此前每条目在 model:download 里各写一遍：
   *   · 分片分支（MIROS）解包后**不校验 unpackMarker** —— 包结构不对也报成功；
   *   · 失败时分片目录 `.parts` 与压缩包 `.oudep` 不清理，一次失败留几个 GB；
   *   · 进度事件字段不统一（有的带 segmented / speed，有的不带）。
   * 这里收敛成**一个**函数，四条条目全走它。契约：
   *   dest 是目录；压缩包与分片都是临时的；装好的唯一判据是 unpackMarker。
   * ================================================================== */

  /** 删除一个模型条目在磁盘上的全部痕迹（dest + 各类临时产物）。 */
  function removeModelArtifacts(p) {
    const st = (() => { try { return fs.statSync(p); } catch (e) { return null; } })();
    if (st && st.isDirectory()) fs.rmSync(p, { recursive: true, force: true });
    else if (st) fs.unlinkSync(p);
    // ★ 一并清掉临时产物：`.oudep`（压缩包，MIROS 一个就是 5 GB）、`.parts`（分片目录）、
    //   `.tmp` / `.part`（半成品）。以前只删 `.tmp`/`.part`，失败一次就留几个 GB 且
    //   模型清单仍显示「未安装」，用户手动删目录也清不掉。
    for (const suffix of ['.oudep', '.parts', '.tmp', '.part']) {
      try { fs.rmSync(p + suffix, { recursive: true, force: true }); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
    }
  }

  /** 随包模型目录（安装版 resources/models，开发期仓库 resources/models） */
  function bundledModelsDir() {
    const cands = [];
    try { if (process.resourcesPath) cands.push(path.join(process.resourcesPath, 'models')); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
    cands.push(path.join(__dirname, '..', 'resources', 'models'));
    for (const c of cands) {
      try { if (fs.statSync(c).isDirectory()) return c; } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
    }
    return '';
  }

  function unpackReady(spec, dest) {
    if (!spec.unpackMarker) return false;
    if (spec.checkOnnx) return !!modelFile(dest, spec.unpackMarker, spec.minSize);
    if (!fs.existsSync(path.join(dest, spec.unpackMarker))) return false;
    // The dependency directory is extracted before some checkpoints. A canceled
    // extraction must never short-circuit a repair on the next launch.
    const has = (rel, min = 1) => {
      const st = fs.lstatSync(path.join(dest, rel), { throwIfNoEntry: false });
      return st?.isFile() && st.size >= min;
    };
    if (spec.id === 'yourmt3' || spec.id === 'miros') {
      // Transformers is intentionally private to each model. Never put
      // one model's hub/tokenizers ahead of the bundled engine globally.
      const { requirements, checkIsolated } = require('./gpu-track');
      let files;
      try { files = fs.readdirSync(path.join(dest,'site')); } catch { return false; }
      if (files.some(file => /^transformers-.*\.dist-info$/i.test(file))) {
        const req = typeof engineDir === 'function' && path.join(engineDir(),'requirements-gpu-cuda.txt');
        if (req && fs.existsSync(req) && !requirements(fs.readFileSync(req,'utf8')).isolated
          .every(range => checkIsolated(files,range))) return false;
      }
    }
    if (spec.id === 'yourmt3') return has(spec.unpackMarker, 100 * 1024 ** 2)
      && has('amt/src/utils/audio.py') && has('site/transformers/__init__.py');
    if (spec.id === 'miros') {
      if (!has('repo/transcribe.py') || !has('repo/model/musicfm/data/pretrained_msd.pt', 100 * 1024 ** 2)) return false;
      const folders = rel => {
        try { return fs.readdirSync(path.join(dest, rel), { withFileTypes: true })
          .filter(item => item.isDirectory()).map(item => path.join(rel, item.name)); }
        catch { return []; }
      };
      return folders('repo/logs').some(exp => folders(exp).some(run =>
        has(path.join(run, 'checkpoints/last.ckpt'), 100 * 1024 ** 2)));
    }
    return true;
  }

  /** 资源目录、免下载判断和解包验收共用同一套文件规则。 */
  function unpackEntryState(m, dest) {
    // 数据根里没有、但**随包带了一份**（spec.bundled = resources/models 下的相对目录）：
    // 功能本身可用，不该显示「未安装」。典型：乐器组标签模型 27MB，随包兜底 + 可下载更新。
    if (m.bundled && m.unpackMarker && !fs.existsSync(path.join(dest, m.unpackMarker))) {
      const bd = bundledModelsDir();
      if (bd && fs.existsSync(path.join(bd, m.bundled, m.unpackMarker))) {
        const size = (() => { try { let s = 0; const walk = (q) => { const st = fs.statSync(q); if (st.isFile()) s += st.size; else for (const f of fs.readdirSync(q)) walk(path.join(q, f)); }; walk(path.join(bd, m.bundled)); return s; } catch (_) { return 0; } })();
        return { exists: true, size, bundled: true };
      }
    }
    if (unpackReady(m, dest)) return { exists:true, size:installedBytes(dest) };
    if (m.checkOnnx || m.unpackMarker) return { exists:false, size:0 };
    const size = installedBytes(dest);
    return { exists: size >= (m.minSize || 0), size };
  }

  /**
   * 安装一个「解包型」条目。支持两种来源：
   *   spec.parts  —— 分片包（CNB/GitHub 单资产上限 2 GiB，按序拼接后校验/解包）
   *   spec.url    —— 单文件（mirrorUrls 负责叠加 gh 镜像与 CNB 镜像）
   * 两条来源共用同一套：磁盘预检 → 下载 → 体积/SHA256 校验 → 安全解包 →
   * **marker 验收** → 清理本次已用完的文件。暂停或中断保留可续传分片。
   */
  async function installUnpackEntry(spec, win, ctrl) {
    const destDir = path.join(modelsDir(), spec.dest);
    const marker = spec.unpackMarker ? path.join(destDir, spec.unpackMarker) : '';
    const send = (p) => { if (win && !win.isDestroyed()) win.webContents.send('model:progress', Object.assign({ id: spec.id }, p)); };
    const label = spec.name || spec.id;
    const archive = destDir + '.oudep';
    const partsDir = destDir + '.parts';
    const partPlan = (spec.parts || []).map((_,i) =>
      ({name:String(i).padStart(3,'0') + '.part', size:spec.partSizes?.[i] || 0, sha256:spec.partDigests?.[i]}));
    const expectArchiveBytes = partPlan.length ? partPlan.reduce((sum,part) => sum + Number(part.size),0)
      : (Number(spec.size) || Number(spec.minSize) || 0);
    if(spec.archiveFiles?.length) {
      const names=spec.archiveFiles.map(f=>path.normalize(f.name)).sort();
      require('./model-install').transaction(destDir,names).recover();
    }
    if (unpackReady(spec, destDir) && (!spec.archiveFiles ||
        (await Promise.all(spec.archiveFiles.map(f=>packs.valid(path.join(destDir,f.name),f)))).every(Boolean))) {
      // Retry a post-install cleanup only for an exact, verified archive.
      try {
        const st = fs.lstatSync(archive,{throwIfNoEntry:false});
        if (st?.isFile() && st.size === expectArchiveBytes && spec.sha256 &&
            (await sha256File(archive)).toLowerCase() === spec.sha256.toLowerCase()) {
          releaseArchive(archive);
          releaseVolumes(partsDir,partPlan);
        }
      } catch { /* The installed model is unaffected. */ }
      send({ percent: 100, done: true, text: label + ' 已就绪' });
      return { ok: true, path: destDir, existed: true };
    }
    _modelCancels.delete(spec.id); _modelPause.delete(spec.id);
    _modelAborts.set(spec.id, ctrl);
    fs.mkdirSync(destDir, { recursive: true });
    let consumedParts = false, archiveOwned = false, stageDir;
    const extracted=spec.archiveFiles?.reduce((sum,f)=>sum+f.size,0);
    const checkAbort=()=>{if(ctrl.signal.aborted||guardOf(spec.id).aborted)throw Error('aborted');};
    // 解包**失败**时保留压缩包：包已通过体积/SHA256 校验，问题在解包这一侧（磁盘满、被杀进程…），
    // 重试时直接复用，不必再下几 GB（MIROS 一次 5 GB，此前失败即删，用户白下一次）。
    let keepArchive = false;
    try {
      // ---- 来源①：上次下好但没解开的包，按固定版本和摘要复用。----
      const existing = fs.lstatSync(archive,{throwIfNoEntry:false});
      if (existing && (!existing.isFile() || existing.nlink > 1)) throw new Error('模型临时文件位置已被占用');
      let fromCache = false, mergedDigest = '';
      if (fs.existsSync(archive)) {
        const have = (() => { try { return fs.statSync(archive).size; } catch (_) { return 0; } })();
        fromCache = have > 0 && (!expectArchiveBytes || have === expectArchiveBytes);
        if(fromCache && spec.sha256) {
          mergedDigest=(await sha256File(archive)).toLowerCase();
          fromCache=mergedDigest===spec.sha256.toLowerCase();
          if(!fromCache)mergedDigest='';
        }
        checkAbort();
        // Reject changed cached archives before trying extraction.
        if (!fromCache) {
          try { fs.rmSync(archive, { force: true }); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
        }
      }

      if (fromCache) {
        archiveOwned = true;
        send({ received: expectArchiveBytes, total: expectArchiveBytes, percent: 99, done: false, text: label + ' 复用已下载的压缩包…' });
      } else if (spec.parts && spec.parts.length) {
        // Download up to two missing volumes in parallel, each with at most
        // three range workers. Their final ordered archive is verified below.
        fs.mkdirSync(partsDir, { recursive: true });
        if (!ownedFolder(partsDir)) throw new Error('模型分片目录不能是链接');
        const partPaths = [], pending = [];
        let ready = 0;
        for (let i = 0; i < spec.parts.length; i++) {
          const pp = path.join(partsDir, partPlan[i].name);
          partPaths.push(pp);
          const expect = partPlan[i].size;
          const piece = fs.lstatSync(pp,{throwIfNoEntry:false});
          if (piece && (!piece.isFile() || piece.nlink > 1)) throw new Error('模型分片位置已被占用');
          if (piece?.size && (!expect || piece.size === expect) &&
            (partPlan[i].sha256 ? await packs.valid(pp,partPlan[i]) : !!spec.sha256)) {
            // A legacy archive has only a whole-package hash. Until that
            // check succeeds this volume is a candidate, never verified.
            if(!partPlan[i].sha256)send({phase:'verify',text:'旧版分卷将合并后校验整包',done:false});
            ready+=piece.size;
            continue;
          }
          // 分片按下载源偏好展开成自托管双端候选（CNB ↔ GitHub Release 互推）；
          // 首选按「国内 / 国外」取 urls[0]，探测失败由 FastDL 顺延到另一侧。
          const partUrls = ModelSources.expandUrl(spec.parts[i], { source: DS.sourceOf(readSettings()) });
          pending.push({
            urls: partUrls, dest: pp, minSize: expect, expectSize: expect, maxSize: expect,
            label: label + ' 分片 ' + (i + 1) + '/' + spec.parts.length,
            ...createFastDownload.pure.pinnedPlan(expect, partUrls[0], partPlan[i].sha256),
          });
        }
        const total = expectArchiveBytes || spec.size || 0;
        const pendingBytes=Math.max(0,total-ready);
        const expansion=extracted||expectArchiveBytes;
        // Merge and unpack are successive peaks. Both currently share
        // the model volume and the source pieces are kept through commit.
        FastDL.checkDiskSpace(archive,pendingBytes+total+expansion);
        const rates = new Map();
        if (pending.length) await FastDL.downloadMany(pending, {
          concurrency: 2, headers: { 'user-agent': 'FuFumidi' }, ctrl,
          isUserAbort: guardOf(spec.id),
          onProgress: p => {
            const received = ready + p.bytesDone;
            const now = Date.now();
            rates.set(p.index,{ at: now, rate: p.done ? 0 : (p.speed || 0) });
            let speed = 0;
            for (const r of rates.values()) if (now - r.at < 3000) speed += r.rate;
            send({ received, bytesDone: received, total, speed, done: false, text: p.label,
              percent: total ? Math.min(99, Math.round(received / total * 100)) : (p.overallPercent || 0) });
          },
        });
        const received = partPaths.reduce((sum,file) => sum + fs.statSync(file).size, 0);
        send({ received, total: total || received, percent: 99, done: false, speed: 0, text: label + ' 合并分片…' });
        mergedDigest = await mergeVolumes(partPaths,archive,ctrl,spec.sha256,spec.partDigests);
        archiveOwned = true;
      } else {
        // ---- 单文件：mirrorUrls 叠加镜像，FastDL 负责测速/分段/续传/看门狗 ----
        const urls = mirrorUrls(spec);
        if (!urls.length) throw new Error('该模型没有可用的下载地址');
        FastDL.checkDiskSpace(archive,expectArchiveBytes+Math.max(expectArchiveBytes,extracted||0));
        await FastDL.downloadFast({
          urls,
          dest: archive,
          measureRoutes: nativeDettato.ids.includes(id),
        preferredUrl: preferredModelUrl(urls), resumeKey: spec.sha256, expectedSha256:spec.sha256,
          minSize: spec.minSize,
          headers: { 'user-agent': 'FuFumidi' },
          isUserAbort: guardOf(spec.id),
          ctrl,
          expectSize: spec.size || 0,
          label,
          onProgress: (p) => {
            if (!win || win.isDestroyed()) return;
            send({
              id: spec.id, received: p.received || 0, total: p.total || spec.size || 0,
              percent: p.percent || 0, done: false, speed: p.speed || 0,
              segmented: p.segmented || 1, text: p.text || '',
            });
          },
        });
        archiveOwned = true;
      }
      // SHA256 统一在这里校验：三个来源（分片拼接 / 单文件下载 / 复用上次的包）
      // 都必须过同一道闸，失败即丢文件重来。
      // No complete archive exists on transport interruption, so keep all
      // reusable parts. A verified archive supersedes its exact source pieces.
      consumedParts = !fromCache && !spec.partDigests;
      if (spec.sha256) {
        send({ phase: 'verify', received: spec.size || 0, total: spec.size || 0, percent: 99, done: false });
        const hash = mergedDigest || await sha256File(archive);
        if (String(hash).toLowerCase() !== String(spec.sha256).toLowerCase()) {
          throw new Error('SHA256 校验失败：' + String(hash).slice(0, 16) + '…（期望 ' + String(spec.sha256).slice(0, 16) + '…）。文件已丢弃，请重试或换下载源。');
        }
      }
      send({ phase: 'extract', received: spec.size || 0, total: spec.size || 0, percent: 99, done: false, text: label + ' 解压…' });
      consumedParts = true;
      keepArchive=!!spec.sha256;
      checkAbort();
      stageDir=fs.mkdtempSync(destDir+'.unpack-');
      const bounds={maxEntries:80000,maxTotalBytes:16*1024**3};
      checkUnpackSpace(archive,stageDir,bounds);
      const zsafe = await safeExtractFile(archive, stageDir, {
        ...bounds,
        onProgress: (done2, total2) => {
          if (!win || win.isDestroyed() || !total2) return;
          send({
            received: spec.size || 0, total: spec.size || 0, percent: 99, done: false,
            phase: 'extract', text: label + ' 解压… ' + Math.min(99, Math.round(done2 / total2 * 100)) + '%',
          });
        },
      });
      if (!zsafe.ok) {
        // 校验不通过 = 包本身有问题 → 丢掉；解压失败 = 包是好的（SHA256 已过）→ 留着，重试不用再下
        keepArchive = zsafe.stage === 'extract';
        throw new Error(zsafe.stage === 'extract' ? zsafe.error : '压缩包安全校验未通过：' + zsafe.error);
      }
      // ★ marker 验收（分片分支以前漏了这一步：包结构不对也报"安装成功"）
      if (spec.checkOnnx && !unpackReady(spec, stageDir)) {
        throw new Error('配置或模型权重缺失，请修复后再使用。');
      }
      if (marker && !unpackReady(spec, stageDir)) {
        keepArchive = true;
        if (fs.existsSync(marker)) throw new Error(label + ' 解包不完整，缺少模型代码或权重，请重新安装（已保留校验通过的下载包）');
        throw new Error('解包后没找到 ' + spec.unpackMarker + '（包结构不对，请重试或换源）');
      }
      const finalSize=installedBytes(stageDir);
      if(finalSize < (spec.minSize || 0))throw Error('解包后体积不足：'+finalSize+'/'+spec.minSize+' bytes');
      keepArchive=true;
      await require('./model-install').installTree(stageDir,destDir,{check:checkAbort,parts:spec.archiveFiles,validate:packs.valid});
      keepArchive=false;
      send({ received: finalSize, total: finalSize, percent: 100, done: true, speed: 0, text: label + ' 就绪' });
      return { ok: true, path: destDir, size: finalSize, unpacked: true };
    } finally {
      if(stageDir)try{fs.rmSync(stageDir,{recursive:true,force:true});}catch{}
      if (archiveOwned && !keepArchive) releaseArchive(archive);
      if (consumedParts && partPlan.length) releaseVolumes(partsDir,partPlan);
    }
  }

  ipcMain.handle('model:download', async (evt, id, channel, accepted) => {
    const spec = MODEL_REGISTRY[id] || _msstRegistry[id];
    if (!spec || !spec.downloadable) return { ok: false, error: 'unknown model: ' + id };
    if(nativeDettato.ids.includes(id)&&_activeDownloads.has(nativeDettato.cli))return {ok:false,error:'原生组件正在安装，请稍后重试'};
    if (spec.termsRequired && accepted !== true) return { ok:false, error:'请先确认上游使用条款' };
    healBrokenModelLinks(); // 清除断链（junction 目标被安装器替换后残留），否则 mkdir ENOENT
    const win = BrowserWindow.fromWebContents(evt.sender);
    // 同一模型已在下载中：阻止重复开启（页面切换/刷新后再进入也不会开第二份）
    if (_activeDownloads.has(id)) return { ok: false, error: '模型下载已在进行中，请稍候', active: true };
    if(id===nativeDettato.cli && nativeDettato.ids.some(k=>_activeDownloads.has(k)))
      return {ok:false,error:'原生组件正在安装，请稍后重试'};
    _activeDownloads.add(id);
    if (spec.type === 'pack' || id===nativeDettato.cli) {
      _modelCancels.delete(id);
      _modelPause.delete(id);
      const ctrl = new AbortController();
      _modelAborts.set(id, ctrl);
      const report = p => {
        if (win && !win.isDestroyed()) win.webContents.send('model:progress', p);
      };
      try {
        if(id===nativeDettato.cli)return await nativeDettato.download(path.join(modelsDir(),spec.dest),
          {FastDL,valid:packs.valid,ctrl,guard:guardOf(id),report});
        return await packs.download(spec, path.join(modelsDir(), spec.dest), ctrl, guardOf(id), report, channel,
          spec.builtin && path.join(Paths.bundledModelsDir(),spec.dest));
      } catch (e) {
        const result = { ok: false, error: String(e.message || e), canceled: _modelCancels.has(id), paused: _modelPause.has(id) };
        report({ id, ...result });
        return result;
      } finally {
        _modelAborts.delete(id);
        _modelCancels.delete(id);
        _modelPause.delete(id);
        _activeDownloads.delete(id);
      }
    }
    // HuggingFace 整仓下载（MuScriptor / Aria-AMT）
    if (spec.type === 'hf') {
      const destDir = path.join(modelsDir(), spec.dest);
      const state=spec.hfFiles && await packs.inspect({...spec,components:spec.hfFiles},destDir);
      const curSize = state?.size || 0;
      if (state?.exists) {
        _activeDownloads.delete(id);
        if (win && !win.isDestroyed()) win.webContents.send('model:progress', { id, received: curSize, total: curSize, percent: 100, done: true });
        return { ok: true, path: destDir, size: curSize, existed: true };
      }
      _modelCancels.delete(id); _modelPause.delete(id);
      const ctrl = new AbortController(); _modelAborts.set(id, ctrl);
      const hfToken = (readSettings && readSettings().hf_token) || '';
      try {
        return await downloadHfRepo(spec, channel || 'huggingface', win, ctrl, hfToken);
      } catch (e) {
        const msg = String((e && e.message) || e);
        if (win && !win.isDestroyed()) win.webContents.send('model:progress', { id, error: msg, canceled: _modelCancels.has(id), paused: _modelPause.has(id) });
        return { ok: false, error: msg, canceled: _modelCancels.has(id), paused: _modelPause.has(id) };
      } finally {
        _modelAborts.delete(id);
        _modelCancels.delete(id); _modelPause.delete(id); _activeDownloads.delete(id);
      }
    }
    // GitHub Models 仓库分卷下载（MuScriptor）
    if (spec.type === 'ghsplit') {
      _modelCancels.delete(id); _modelPause.delete(id);
      const ctrl = new AbortController(); _modelAborts.set(id, ctrl);
      try {
        return await downloadSplitRepo(spec, win, ctrl);
      } catch (e) {
        const msg = String((e && e.message) || e);
        if (win && !win.isDestroyed()) win.webContents.send('model:progress', { id, error: msg, canceled: _modelCancels.has(id), paused: _modelPause.has(id) });
        return { ok: false, error: msg, canceled: _modelCancels.has(id), paused: _modelPause.has(id) };
      } finally {
        _modelAborts.delete(id);
        _modelCancels.delete(id); _modelPause.delete(id); _activeDownloads.delete(id);
      }
    }
    // ---- 解包型（运行时包：下下来是压缩包，解开 + marker 验收才算装好）----
    //    统一走 installUnpackEntry：hFT-Transformer / YourMT3+ / MIROS / hnsep 全用它。
    //    与单文件分支的区别：dest 是**目录**，压缩包与分片都是临时的。
    if (spec.unpack) {
      _modelCancels.delete(id); _modelPause.delete(id);
      const uctrl = new AbortController(); _modelAborts.set(id, uctrl);
      try {
        return await installUnpackEntry(spec, win, uctrl);
      } catch (e) {
        const rawMsg = String((e && e.message) || e);
        const paused = _modelPause.has(id);
        const canceled = _modelCancels.has(id);
        const msg = (e && e.cancelled) || /aborted/i.test(rawMsg)
          ? (paused ? '已暂停（断点已保留，继续时会接着下）' : '下载中断（断点已保留，可稍后重试续传）')
          : rawMsg;
        console.log('[model] 运行时包安装失败：' + rawMsg);
        if (win && !win.isDestroyed()) win.webContents.send('model:progress', { id, error: msg, canceled, paused });
        return { ok: false, error: msg, canceled, paused };
      } finally {
        _modelAborts.delete(id);
        _modelCancels.delete(id); _modelPause.delete(id); _activeDownloads.delete(id);
      }
    }

    const dest = path.join(modelsDir(), spec.dest);
    if (fs.existsSync(dest) && fs.statSync(dest).size >= spec.minSize &&
        (!spec.sha256 || await packs.valid(dest,{...spec,size:spec.size||fs.statSync(dest).size}))) {
      completedFile(dest);
      _activeDownloads.delete(id);
      if (win && !win.isDestroyed()) win.webContents.send('model:progress', { id, received: fs.statSync(dest).size, total: fs.statSync(dest).size, percent: 100, done: true });
      return { ok: true, path: dest, size: fs.statSync(dest).size, existed: true };
    }
    _modelCancels.delete(id);
    _modelPause.delete(id);
    const ctrl = new AbortController();
    _modelAborts.set(id, ctrl);
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const urls = mirrorUrls(spec);
      if (!urls.length) throw new Error('该模型没有可用的下载地址');
      FastDL.checkDiskSpace(dest, spec.size || spec.minSize || 0);
      // 统一入口：多源测速 + 分段并发 + 断点续传 + 停滞看门狗 + 低速轮换 + 大小校验
      const staged=dest+'.pending';
      const r = await FastDL.downloadFast({
        urls,
        dest:staged,
        preferredUrl: preferredModelUrl(urls), resumeKey: spec.sha256, expectedSha256:spec.sha256,
        minSize: spec.minSize,
        headers: { 'user-agent': 'FuFumidi' },
        isUserAbort: guardOf(id),
        ctrl,
        expectSize: spec.size || 0,
        label: spec.name || id,
        onProgress: (p) => {
          if (!win || win.isDestroyed()) return;
          win.webContents.send('model:progress', {
            id, received: p.received || 0, total: p.total || spec.size || 0,
            percent: Math.min(99,p.percent ?? (p.total ? 100*(p.received||0)/p.total : 0)), done: false, speed: p.speed || 0,
            host:p.host, transport:p.transport, phase:p.phase,
            segmented: p.segmented || 1, text: p.text || p.error || '',
          });
        },
      });
      if (spec.sha256) {
        if(win&&!win.isDestroyed())win.webContents.send('model:progress',{id,phase:'verify',percent:99});
        const hash = await sha256File(staged);
        if (hash !== spec.sha256) {
          fs.rmSync(staged,{force:true});
          FastDL.cleanDownloadParts(staged);
          throw new Error('SHA256 校验失败，原文件已保留');
        }
      }
      if(ctrl.signal.aborted)throw FastDL.cancelledError();
      fs.renameSync(staged,dest);
      completedFile(staged);
      completedFile(dest);
      if (win && !win.isDestroyed()) win.webContents.send('model:progress', { id, received: r.size, total: r.size, percent: 100, done: true, speed: 0 });
      return { ok: true, path: dest, size: r.size, segments: r.segments };
    } catch (e) {
      const rawMsg = String((e && e.message) || e);
      const paused = _modelPause.has(id);
      const canceled = _modelCancels.has(id);
      const msg = (e && e.cancelled) || /aborted/i.test(rawMsg)
        ? (paused ? '已暂停（断点已保留，继续时会接着下）' : '下载中断（断点已保留，可稍后重试续传）')
        : rawMsg;
      console.log('[model] 单文件下载失败：' + rawMsg);
      if (win && !win.isDestroyed()) win.webContents.send('model:progress', { id, error: msg, canceled, paused });
      return { ok: false, error: msg, canceled, paused };
    } finally {
      // 取消 / 暂停不清 .part、不清分段：断点留着，下次点继续就能接着下
      _modelCancels.delete(id);
      _modelAborts.delete(id);
      _modelPause.delete(id);
      _activeDownloads.delete(id);
    }
  });


  function closeAll() {
    for (const w of _folderWatchers.values()) { try { w.close(); } catch {} }
    _folderWatchers.clear();
  }

  /* ------------------------------------------------------------------
   * 音频处理（MSST）模型的**配置**：下载时从上游取并配置好，不内置到工具里
   *
   * 用户 2026-10-15 的决定：「音频处理相关的模型要做到下载时把配置文件也下载和配置好，
   * 而不是直接内置到工具里」。
   *
   * 改前的实情（实测）：
   *   * engine/msst_configs/*.yaml 随应用分发（28 个），而**模型自己的目录里一个 yaml 都没有**
   *     （vocal/big_beta5e、vocal/bs_roformer_large、single/denoise_mel_band_roformer_* 实测）；
   *   * 28 个内置配置里只有 **12 个**能在上游一字不差地找到，其余是改过名字的。
   * 改后：模型下载完成时（以及分离前的自愈）按顺序把配置准备好 ——
   *   ① 模型目录自带的 yaml（HF 仓库随模型带配置的走这条）
   *   ② 共享缓存 <数据根>/models/_configs/（上游 configs/ 整目录拉，约 45 个文件 < 100 KB）
   *   ③ 上游现取（raw 直连 + gh 镜像，按名字精确 / 模糊匹配）
   *   ④ 仍没有 → engine/msst_autoconfig.py 现场生成（模板也从上面这个缓存取，离线可用）
   * 应用目录里的 msst_configs/ 只留 index.json（模型 → 配置名 / 架构的**元数据**），
   * 里面那份 yaml 只在旧安装上被读一次作兜底。
   * ------------------------------------------------------------------ */
  const MSST_CFG_REPOS = [
    { repo: 'ZFTurbo/Music-Source-Separation-Training', dir: 'configs' },
    { repo: 'Sucial/MSST-WebUI', dir: 'configs' },
  ];
  //: 取原始文件的通道。★ 实测（2026-10-15）：这些 yaml 只有 0.5~5 KB，**分段下载会踩坑** ——
  //: gh-proxy 对小文件的 Range 请求返回被截断的内容（561 字节只拿到 334，报「大小不符」），
  //: 所以下面每一条都配 singleStream:true 单流拉；通道顺序按实测可用性排（jsdelivr 是 CDN，最稳）。
  function cfgUrls(repo, dir, name) {
    const p = dir + '/' + encodeURIComponent(name);
    const raw = 'https://raw.githubusercontent.com/' + repo + '/main/' + p;
    return [
      'https://cdn.jsdelivr.net/gh/' + repo + '@main/' + p,
      'https://ghproxy.net/' + raw,
      'https://gh-proxy.com/' + raw,
      'https://ghfast.top/' + raw,
      raw,
    ];
  }
  /** 模型条目：既接受注册表 id（big_beta5e），也接受文件名（big_beta5e.ckpt）——两个调用点都用得上。 */
  function msstEntry(id) {
    if (_msstRegistry[id]) return _msstRegistry[id];
    const s = String(id || '');
    return Object.keys(_msstRegistry).map((k) => _msstRegistry[k])
      .find((x) => x && (x.outName === s || x.id === s)) || null;
  }
  function cfgCacheDir() { return path.join(modelsDir(), '_configs'); }
  /** msst_autoconfig 生成的配置落点（<数据根>/cache/msst_autocfg/） */
  function autocfgDir() {
    try { return path.join(Paths.cacheRoot ? Paths.cacheRoot() : path.join(Paths.dataRoot(), 'cache'), 'msst_autocfg'); }
    catch (e) { return path.join(modelsDir(), '_configs'); }
  }
  const normCfg = (n) => String(n || '').toLowerCase().replace(/\.ya?ml$/, '')
    .replace(/^config[_-]?/, '').replace(/[^a-z0-9]+/g, '');
  function listYml(dir) {
    try { return fs.readdirSync(dir).filter((f) => /\.ya?ml$/i.test(f)); } catch (e) { return []; }
  }
  /** 在一个目录里挑配置文件：先按期望名精确，再宽松包含，最后"只有一个就用它"。 */
  function pickYml(dir, want) {
    const files = listYml(dir);
    if (!files.length) return null;
    const w = normCfg(want);
    if (w) {
      const exact = files.find((f) => normCfg(f) === w);
      if (exact) return path.join(dir, exact);
      const loose = files.find((f) => { const n = normCfg(f); return n && (n.includes(w) || w.includes(n)); });
      if (loose) return path.join(dir, loose);
    }
    return files.length === 1 ? path.join(dir, files[0]) : null;
  }
  let _upstreamCfg = null;
  /** 上游 configs/ 目录清单（每个仓库列一次，进程内缓存） */
  async function upstreamCfgList() {
    if (_upstreamCfg) return _upstreamCfg;
    const out = [];
    for (const { repo, dir } of MSST_CFG_REPOS) {
      for (const host of ['https://api.github.com', 'https://gh-proxy.com/https://api.github.com']) {
        try {
          const r = await net.fetch(host + '/repos/' + repo + '/contents/' + dir,
            { headers: { 'user-agent': 'FuFumidi', accept: 'application/vnd.github+json' } });
          if (!r.ok) continue;
          const list = await r.json();
          for (const f of (Array.isArray(list) ? list : [])) {
            if (f.type === 'file' && /\.ya?ml$/i.test(f.name)) {
              out.push({ repo, dir, name: f.name, norm: normCfg(f.name) });
            }
          }
          break;
        } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
      }
    }
    _upstreamCfg = out;
    return out;
  }
  let _cfgFetchLast = { files: 0, failed: [] };
  /** 上游 configs/ 整目录拉到共享缓存（只补缺的；一次不到 100 KB） */
  async function fetchConfigsToCache(onText) {
    const list = await upstreamCfgList();
    _cfgFetchLast = { files: 0, failed: [] };
    if (!list.length) { _cfgFetchLast.failed.push('上游清单为空（api.github.com 没通）'); return 0; }
    const cache = cfgCacheDir();
    try { fs.mkdirSync(cache, { recursive: true }); } catch (e) { _cfgFetchLast.failed.push('建目录失败:' + String(e && e.message || e).slice(0, 80)); return 0; }
    const have = new Set(listYml(cache));
    const items = [];
    for (const f of list) {
      if (have.has(f.name)) continue;
      const dst = path.join(cache, f.name);
      // ★ noProbe + 先清 .part：这些小文件用"探测 + 断点续传"那套会自伤 ——
      //   上一次留下 2727 B 的 .part，续传时按 content-length 再核一次就变成"2727/1147 大小不符"
      //   （实测 42 个只落地 18 个，其余全卡在这一步）。单流、不探测、每次从头拉。
      try { fs.rmSync(dst + '.part', { force: true }); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
      items.push({
        urls: cfgUrls(f.repo, f.dir, f.name),
        singleStream: true, noProbe: true,
        dest: dst, expectSize: 0, minSize: 32, label: f.name,
      });
    }
    if (items.length) {
      if (onText) onText('下载配置模板 ' + items.length + ' 个…');
      // ★ 为什么这一类**不**走 FastDL（本仓库唯一的下载入口，规范见 docs/DOWNLOADS.md）：
      //   这些配置只有 1~5 KB，FastDL 的「探测 + 断点续传 + 低速轮换」在这条路径上实测会把文件
      //   **截断**：同一 URL「1555 字节只拿到 794」「561 只拿到 334」，报「大小不符」，
      //   轮换 8 轮全失败（42 个只落地 18 个）；而同一个 URL 用 net.fetch 一次就拿到完整的
      //   561/1555 字节，content-length 与字节数一致（net 侧无 content-encoding）。
      //   大文件（模型权重、分卷）仍然全部走 FastDL —— 这里只是「KB 级配置模板」这一类的例外，
      //   已在 docs/DOWNLOADS.md 备案。
      let got = 0;
      const queue = items.slice();
      const one = async (it) => {
        let lastErr = '';
        for (const u of it.urls) {
          try {
            const r = await net.fetch(u, { headers: { 'user-agent': 'FuFumidi' } });
            if (!r.ok) { lastErr = 'HTTP ' + r.status; continue; }
            const buf = Buffer.from(await r.arrayBuffer());
            const clen = Number(r.headers.get('content-length') || 0);
            if (buf.length < 32) { lastErr = '文件过小 ' + buf.length; continue; }
            if (clen && buf.length !== clen) { lastErr = '长度不符 ' + buf.length + '/' + clen; continue; }
            fs.mkdirSync(path.dirname(it.dest), { recursive: true });
            fs.writeFileSync(it.dest, buf);
            got++;
            return true;
          } catch (e) { lastErr = String((e && e.message) || e).slice(0, 70); }
        }
        _cfgFetchLast.failed.push(it.label + ' → ' + (lastErr || '全部通道失败'));
        return false;
      };
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
        for (;;) {
          const it = queue.shift();
          if (!it) return;
          if (onText) onText('下载配置 ' + it.label);
          await one(it);
        }
      }));
    }
    _cfgFetchLast.files = listYml(cache).length;
    return _cfgFetchLast.files;
  }
  /** 让某个 MSST 模型有一份可用的配置；返回 { path, from } 或 null。 */
  async function ensureSepConfig(id, onText) {
    if (Object.hasOwn(separationPacks.registry, id)) {
      const spec = separationPacks.registry[id];
      if (!(await packs.inspect(spec, path.join(modelsDir(), spec.dest))).exists) return null;
      const result = resolveSeparateModel(id);
      return result?.configPath ? {path:result.configPath, from:'model'} : null;
    }
    const m = msstEntry(id);
    if (!m || !m.outName || !m.dest) return null;
    // VR weights contain their own metadata. Never fetch the upstream YAML catalog for them.
    if (!SepCommon.archNeedsConfig(m.arch)) return null;
    const entry = msstConfigIndex()[m.outName] || {};
    const want = entry.config || '';
    const modelDirAbs = path.join(modelsDir(), m.dest);
    let hit = pickYml(modelDirAbs, want);
    if (hit) return { path: hit, from: 'model' };
    hit = pickYml(cfgCacheDir(), want);
    // ③ 我们自己的模型仓库：<分类>/<模型名>/<配置名>
    //   ★ 用户 2026-10-15 的决定：「找方法获取配置文件并放到仓库里，下载时同步下载并配置」——
    //     上游 configs/ 里没有、又推不出结构的模型（如 BS-Roformer_LargeV1），把它那份配置
    //     放在**模型自己的目录**里随模型一起取（不内置进安装包）。文件名与 index.json 对齐。
    if (!hit) {
      const rel = String(m.dest || '').replace(/\\/g, '/') + '/' + (want || (m.outName || 'model').replace(/\.[^.]+$/, '') + '.yaml');
      const dst = path.join(modelDirAbs, want || path.basename(rel));
      //  ★ 走 net.fetch 而不是 FastDL：这是 KB 级 yaml，FastDL 在这类小文件上实测会截断
      //    （见 docs/DOWNLOADS.md 例外二：1555→794、2727→1147）。大文件仍全走 FastDL。
      if (onText) onText('下载模型自带配置 ' + path.basename(rel));
      for (const u of modelSrcUrls(rel)) {
        try {
          const rr = await net.fetch(u, { headers: { 'user-agent': 'FuFumidi' } });
          if (!rr.ok) continue;
          const buf = Buffer.from(await rr.arrayBuffer());
          const clen = Number(rr.headers.get('content-length') || 0);
          if (buf.length < 200 || (clen && buf.length !== clen)) continue;
          fs.writeFileSync(dst, buf);
          break;
        } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
      }
      hit = pickYml(modelDirAbs, want);
      if (hit) return { path: hit, from: 'model-repo' };
      try { fs.rmSync(dst, { force: true }); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
    }
    if (!hit) {
      await fetchConfigsToCache(onText);
      hit = pickYml(cfgCacheDir(), want);
    }
    if (!hit) {
      // 按上游清单再模糊找一次（本地名与上游名不一致的 16 个走这条）
      const list = await upstreamCfgList();
      const w = normCfg(want);
      const cand = list.find((x) => x.name.toLowerCase() === String(want).toLowerCase())
        || (w ? list.find((x) => x.norm === w) : null)
        || (w ? list.find((x) => x.norm && (x.norm.includes(w) || w.includes(x.norm))) : null);
      if (cand) {
        const dst = path.join(cfgCacheDir(), cand.name);
        try { fs.mkdirSync(cfgCacheDir(), { recursive: true }); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
        try {
          if (onText) onText('下载配置 ' + cand.name);
          const urls = cfgUrls(cand.repo, cand.dir, cand.name);
          await FastDL.downloadFast({
            urls, preferredUrl: preferredModelUrl(urls), singleStream: true,
            dest: dst, expectSize: 0, minSize: 32,
            headers: { 'user-agent': 'FuFumidi' }, label: cand.name,
          });
          completedFile(dst);
          hit = pickYml(cfgCacheDir(), want) || dst;
        } catch (e) { try { fs.rmSync(dst, { force: true }); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } } }
      }
    }
    if (hit) return { path: hit, from: 'upstream' };
    // 生成（离线也能走）：模板同样从数据根缓存取
    try {
      const py = typeof resolvePython === 'function' ? resolvePython() : '';
      const script = path.join(engineDir(), 'msst_autoconfig.py');
      const model = path.join(modelDirAbs, m.outName);
      if (py && fs.existsSync(script) && fs.existsSync(model)) {
        if (onText) onText('生成配置 ' + (want || m.outName));
        const out = await new Promise((res) => {
          let buf = '';
          const ch = spawn(py, [script, model, m.arch || ''], { windowsHide: true, cwd: engineDir(),
            env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }) });
          ch.stdout.on('data', (d) => { buf += String(d); });
          ch.stderr.on('data', (d) => { buf += String(d); });
          ch.on('close', () => res(buf));
          ch.on('error', () => res(''));
        });
        // msst_autoconfig 把生成的 yaml 写在缓存目录（<数据根>/cache/msst_autocfg/），
        // 这里拷一份**到模型目录**：解析顺序因此只有"模型目录 → 共享缓存"两条，别再散第三处。
        const mm = /RESULT\s+(\S+)/.exec(out || '');
        if (mm && mm[1] && mm[1] !== 'None' && fs.existsSync(mm[1])) {
          const dst = path.join(modelDirAbs, want || path.basename(mm[1]));
          try { fs.copyFileSync(mm[1], dst); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
          if (fs.existsSync(dst)) return { path: dst, from: 'generated' };
          return { path: mm[1], from: 'generated' };
        }
        hit = pickYml(modelDirAbs, want) || pickYml(autocfgDir(), want);
        if (hit) return { path: hit, from: 'generated' };
      }
    } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    return null;
  }

  // 音频处理（MSST 分离）：按模型 id 解析 { modelPath, configPath, arch }
  let _msstConfigIndex = null;
  function msstConfigIndex() {
    if (_msstConfigIndex) return _msstConfigIndex;
    try {
      const idxPath = path.join(engineDir(), 'msst_configs', 'index.json');
      _msstConfigIndex = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    } catch (e) { _msstConfigIndex = {}; }
    return _msstConfigIndex;
  }
  function resolveSeparateModel(id) {
    if (Object.hasOwn(separationPacks.registry, id)) {
      return separationPacks.resolve(id, path.join(modelsDir(), separationPacks.registry[id].dest));
    }
    const m = msstEntry(id);
    if (!m || !m.outName || !m.dest) return null;
    const modelPath = path.join(modelsDir(), m.dest, m.outName);
    // ★ configPath 要**先算再判 exists**：否则"还没下载"的模型永远看不出它其实没有配置，
    //   界面就会鼓励用户去下一个下完也跑不起来的模型（实测：single/ 分类里有 50 个这种）。
    const entry = msstConfigIndex()[m.outName];
    let configPath = null;
    // 顺序：① 模型目录自带的 yaml（下载时拉下来的就在这儿）→ ② 数据根共享缓存
    //       → ③ 旧应用内置的那份（只在老安装上存在，新装包里已经不带 yaml 了）
    const dirAbs = path.join(modelsDir(), m.dest);
    configPath = pickYml(dirAbs, entry && entry.config);
    if (!configPath) configPath = pickYml(cfgCacheDir(), entry && entry.config);
    if (!configPath) configPath = pickYml(autocfgDir(), entry && entry.config);   // 现场生成的那份
    if (!configPath && entry && entry.config) {
      const c = path.join(engineDir(), 'msst_configs', entry.config);
      if (fs.existsSync(c)) configPath = c;                                       // 旧安装兜底
    }
    if (!fs.existsSync(modelPath)) return { modelPath, configPath, arch: m.arch, exists: false, error: '模型未下载，请先到模型管理下载' };
    return { modelPath, configPath, arch: m.arch, exists: true };
  }


  // 分离前的自愈入口（task-queue 在构造请求前 await 一次）
  ipcMain.handle('model:ensureConfig', async (_e, id) => {
    try { const r = await ensureSepConfig(id); return r ? { ok: true, ...r } : { ok: false, error: '没有找到可用的配置' }; }
    catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  return { closeAll, resolveSeparateModel, ensureSepConfig };
}

module.exports = { registerModelsIpc, buildModelRegistry };
