// ============================================================
// 主进程音色工坊服务：SoundFont 库注册表、多源下载/进度、导入/删除/选择
// ============================================================
'use strict';
const Paths = require('./paths');
const DS = require('./download-source');
const createFastDownload = require('./fast-download');
const { SOUNDFONT_I18N } = require('./soundfont-i18n');

// 自定义目录（用户上传/下载的 SF2）在数据根目录的 soundfonts/ 下（默认位于工具目录旁，
// 不挤占 C 盘）；内置随包分发的（如 renderer/vendor/soundfonts/GeneralUser.sf2）由 soundfont:list 单独列出。
function registerSoundfontWorkshopIpc({ ipcMain, BrowserWindow, app, path, fs, net }) {
  // 统一高速下载器（规范入口，见 docs/DOWNLOADS.md）
  const FastDL = createFastDownload({ net, fs, path });
  // ---- 下载源镜像列表：GitHub 仓库搭配代理镜像加速（与模型下载一致的习惯）----
  // hosts[0] 优先尝试；后续为主仓库 / 镜像回退。
  const _ghHosts = [
    'https://gh.jasonzeng.dev/https://raw.githubusercontent.com',
    'https://raw.githubusercontent.com',
    'https://ghfast.top/https://raw.githubusercontent.com',
    'https://gh-proxy.com/https://raw.githubusercontent.com',
  ];
  // 自家音色库镜像仓库 Release 附件（配 gh.jasonzeng.dev 加速分发大文件）
  const _releaseBase = 'https://gh.jasonzeng.dev/https://github.com/monologue82/FuFumidiSoundFonts/releases/download/v1';
  // 已镜像到 CNB 的自有音色库文件（提交在 CNB 镜像仓库里，走 git raw 直读）；
  // 文件名与 GitHub 侧完全一致，按 basename 匹配即可
  const CNB_SF_FILES = new Set([
    'GeneralUser.GS.v1.471.sf2',
    'SGM_V2_01_part1.sf2', 'SGM_V2_01_part2.sf2', 'SGM_V2_01_part3.sf2',
  ]);
  // CNB 有两个不同的体积限制，别搞混：
  //   git 推送上限 256 MiB（pre-receive 拒绝，推不上去）
  //   git raw 读取上限 100 MiB（推得上去但读不出来：errcode 2000033
  //   "raw file size xxx MiB exceeded 100 MiB"）
  // 所以凡是需要 raw 直读的文件都必须 ≤100 MiB；超限的一律作为 Release 资产（对象存储）分发。
  // ★ 单文件加载上限：`file:readSoundFont`（main/dialogs.js）与前端 `MAX_SF2`
  //   （frontend/src/core/synth.js）都是 512MB —— 超限的文件在渲染进程里读不进来，
  //   界面上必须据此**禁用启用**并说明原因，而不是让用户点下去只看到“加载失败”。
  const SF2_LOAD_LIMIT = 512 * 1024 * 1024;
  const CNB_SF_RELEASE_FILES = new Set([
    'Salamander_Grand_Piano_SF2_V3_20200602_6L.sf2', // 449.7MB（6 力度层精简版）
    'FluidR3_GM.sf2',                                // 141.5MB
    'Arachno_SoundFont_Version_1.0.sf2',             // 148.2MB
    'allvoice.sf2',                                  // 480.5MB · Allvoice（2026-10-18 镜像到 CNB）
  ]);
  /** 自有镜像文件补一条 CNB 直链，并按下载源偏好把候选地址排序（国内优先 CNB 打头） */
  function orderSfUrls(urls) {
    const list = (urls || []).filter(Boolean);
    let cnb = null;
    for (const u of list) {
      const seg = String(u).split('?')[0].split('/').pop() || '';
      let base = seg;
      try { base = decodeURIComponent(seg); } catch (e) { /* 非法百分号编码就按原样比 */ }
      if (CNB_SF_RELEASE_FILES.has(base)) {
        cnb = DS.cnbRepoReleaseUrl(DS.CNB_MIRROR_REPOS.fufumidi, 'soundfonts-v1', base);
        break;
      }
      if (CNB_SF_FILES.has(base)) { cnb = DS.cnbRepoRawUrl(DS.CNB_MIRROR_REPOS.soundfonts, 'main', base); break; }
    }
    return DS.orderUrls(cnb, list);
  }

  // ---- 音色库注册表：内置可一键下载的音色库 ----
  // 字段：
  //   id        唯一标识
  //   name      显示名
  //   desc      简单易懂的中文简介（帮助用户选择）
  //   size      预计大小（用于 UI 展示）
  //   license   许可证摘要
  //   minSize   判定“已下载完整”的最小字节数
  //   fromRepo  主仓库 author/repo（用于 GitHub raw 派生镜像路径）
  //   path      若为首个内置仓库（GeneralUser GS 已在 renderer/vendor/soundfonts），visited
  //   bundledPath 随应用内置分发的相对路径（如 'renderer/vendor/soundfonts/GeneralUser.sf2'），存在则无需下载
  //   pre(挂)   选择后用途说明（播放时音色倾向）
  const REGISTRY = [
    {
      id: 'generaluser_gs',
      name: 'GeneralUser GS',
      version: 'v1.471',
      desc: '均衡通用的 General MIDI 音色，体积小巧、兼容性极好，适合绝大多数 MIDI 的日常聆听与试听。',
      size: 38000000,
      license: 'CC BY 3.0 · 可免费用于个人/商用，见包内许可证',
      minSize: 25000000,
      fromRepo: 'ROCKNIX/generaluser-gs',
      repoFile: 'GeneralUser GS v1.471.sf2',
      urls: [
        _releaseBase + '/GeneralUser.GS.v1.471.sf2',   // 自家镜像仓库（Release 附件，经 gh.jasonzeng.dev 加速）
      ],
      bundledPath: 'renderer/vendor/soundfonts/GeneralUser.sf2',   // 内置随包分发，无需下载
    },
    {
      id: 'fluidr3',
      name: 'FluidR3_GM',
      version: '3.1',
      desc: '经典 Fluid R3 通用音色，动态丰满、乐器范围广，是许多音乐软件默认使用的免费音色。',
      size: 148000000,
      license: 'MIT · 可自由使用/分发（保留署名）',
      minSize: 90000000,
      fromRepo: 'pianobooster/fluid-soundfont',
      repoFile: null, // FluidR3 以 GitHub Release 附件形式分发（仓库内无 raw 文件）
      urls: [
        _releaseBase + '/FluidR3_GM.sf2',   // 自家镜像仓库（优先，经 gh.jasonzeng.dev 加速）
        'https://sourceforge.net/projects/androidframe/files/soundfonts/FluidR3_GM.sf2/download', // 官方回退
      ],
      bundledPath: null,
    },
    {
      // MuseScore General：MuseScore 官方默认 GM 音色（FluidR3Mono 派生 + S. Christian Collins
      // 补录，MIT，见官方 MuseScore_General_License.md）。管弦乐编制最齐（木管/铜管/弦乐/
      // 打击乐/竖琴/钟琴/管钟都有），SF3 压缩后仅 ~38MB —— 「变谱」出来的总谱用它试听，
      // 比内置 GeneralUser 的管弦乐音色更接近原曲（用户实测：「部分音色对不上 / 音色缺失」）。
      // 唯一官方分发点：https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/
      id: 'mscore_general',
      name: 'MuseScore General',
      version: '0.2 (2020-05-13)',
      fileName: 'MuseScore_General.sf3',
      desc: 'MuseScore 官方默认通用音色（MIT）：木管 / 铜管 / 弦乐 / 打击乐 / 竖琴 / 钟琴 / 管钟齐全，管弦乐总谱还原度高，SF3 压缩仅约 38MB。',
      size: 39900972,
      license: 'MIT · 可自由使用/分发（FluidR3 © Frank Wen · 适配 © S. Christian Collins）',
      minSize: 30000000,
      maxSize: 60000000,
      fromRepo: null,
      repoFile: null,
      bundledPath: null,
      category: '通用音色库',
      urls: [
        'https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf3',
      ],
    },
    {
      // Allvoice（2026-10-18 用户指定）：以 Timbres of Heaven (XGM) 4.00 为基底，
      // 把 ToH 全部预设 + 多个开源音色库的补充预设合并成一个「音色最全」的大包。
      // 实测：517 个预设 / 4164 采样 / 保留 4306 条 pmod+imod 调制器；
      //   bank0 GM 128 个全来自 ToH，bank128 鼓组也是 ToH，其余 bank 是 XG/GS 扩展；
      //   480.5MB < 应用 512MB 单文件读取上限（libfluidsynth 实测加载 591ms，129/129 音色有声）。
      // 许可：ToH 原库条款默认禁止再分发；本项目**已拿到作者书面授权**（用户 2026-10-18 确认），
      //   因此 allvoice.sf2 可公开分发（GitHub / CNB 两个 Release 都保留）；授权凭证随项目档案保管。
      id: 'allvoice',
      name: 'Allvoice (ToH 基底 · 最全)',
      version: '2.0',
      desc: '以 Timbres of Heaven (XGM) 4.00 为基底、再合并多个开源音色库而成的大综合音色库：517 个预设 / 4164 个采样（480MB），完整保留 ToH 的调制器与 GM/XG 扩展音色，管弦乐与合奏细节最完整。',
      size: 503881454,
      license: 'ToH 派生 · 已获作者书面授权，可再分发（授权凭证见项目档案）',
      minSize: 500000000,
      maxSize: 520000000,
      fileName: 'allvoice.sf2',
      fromRepo: null,
      repoFile: null,
      bundledPath: null,
      category: '通用音色库',
      urls: [
        // 本机实测（2026-10-18）：直连 github.com 不可达、gh.jasonzeng.dev DNS 失败，
        // ghfast.top 可用（HEAD 200 / Content-Length=503881454）→ 它排第一。
        'https://ghfast.top/https://github.com/qdTXTbp/FuFumidi/releases/download/soundfonts-v1/allvoice.sf2',
        'https://gh.jasonzeng.dev/https://github.com/qdTXTbp/FuFumidi/releases/download/soundfonts-v1/allvoice.sf2',
        'https://github.com/qdTXTbp/FuFumidi/releases/download/soundfonts-v1/allvoice.sf2',
      ],
    },
    {
      // Sonatina Symphonic Orchestra：纯管弦乐 SF2 合集（弦乐/木管/铜管/打击/竖琴），
      // 官方只分发 ZIP（417MB），工具内不解压 → 标记 manual：界面给「前往官网」+ 手动导入。
      // 管弦乐总谱用它，音色匹配度比通用 GM 高一档（Sonatina 是 CC0 系列采样库）。
      id: 'sonatina',
      name: 'Sonatina Symphonic Orchestra',
      version: 'SF2 (2.0)',
      desc: '纯管弦乐音色合集（弦乐 / 木管 / 铜管 / 打击乐 / 竖琴，约 417MB）。官方只提供 ZIP 压缩包：请前往官网下载、解压后把 .sf2 用「导入音色」加进来。',
      size: 417656133,
      license: '免费使用（Sonatina 采样库，详见包内许可）',
      minSize: 300000000,
      fromRepo: null,
      repoFile: null,
      bundledPath: null,
      manual: true,
      officialUrl: 'https://ftp.osuosl.org/pub/musescore/soundfont/',
    },
    {
      // Arachno：上游仓库该文件为 Git LFS（raw 直链只返回 134 字节指针），必须走
      // media.githubusercontent.com 真身；gh.jasonzeng.dev 可代理该域名做国内加速。
      id: 'arachno',
      name: 'Arachno SoundFont',
      version: '1.0',
      desc: '游戏/怀旧风格浓重的精调音色，乐器辨识度极高，适合游戏音乐和历史 MIDI 的还原试听。',
      size: 155000000,
      license: '免费可自由使用（官方许可）',
      minSize: 90000000,
      fromRepo: null,
      repoFile: null,
      bundledPath: null,
      urls: [
        // 主源：自家 soundfonts-v1 Release（prerelease）经 ghfast/gh.jasonzeng 加速——
        // 上游该文件是 Git LFS，raw 直链只回 134 字节指针，直连 media CDN 从国内又极易中断
        'https://gh.jasonzeng.dev/https://github.com/qdTXTbp/FuFumidi/releases/download/soundfonts-v1/Arachno_SoundFont_Version_1.0.sf2',
        'https://ghfast.top/https://github.com/qdTXTbp/FuFumidi/releases/download/soundfonts-v1/Arachno_SoundFont_Version_1.0.sf2',
        'https://github.com/qdTXTbp/FuFumidi/releases/download/soundfonts-v1/Arachno_SoundFont_Version_1.0.sf2',
        // 回退：LFS 真身（无加速，不稳定）+ archive.org 裸 SF2
        'https://media.githubusercontent.com/media/rwtnb/Drumsthesia/main/Arachno%20SoundFont%20-%20Version%201.0.sf2',
        'https://archive.org/download/free-soundfonts-sf2-2019-04/Arachno_SoundFont_Version_1.0.sf2',
      ],
    },
    {
      // Timbres of Heaven：作者许可条款禁止未经书面授权再分发（只能链官方页），且官方
      // 分发为 .7z 压缩包（工具内无解包运行时）→ 标记 manual，UI 显示「前往官网」+ 手动导入。
      id: 'timbres',
      name: 'Timbres of Heaven',
      version: '4.0 (XGM)',
      desc: '高品质全能 GM/XGM 音色库（约 370MB），乐器还原自然耐听。受作者许可条款限制不提供自动下载，请前往官网下载解压后导入。',
      size: 370000000,
      license: '免费使用 · 不可再分发（Don Allen / Midkar 授权条款）',
      minSize: 180000000,
      fromRepo: null,
      repoFile: null,
      bundledPath: null,
      manual: true,
      officialUrl: 'https://midkar.com/SoundFonts/index.html',
    },
    {
      // SGM-V2.01 官方按 GitHub 100MB 限制拆为 3 个独立 SF2 分发（乐器号互补，均为完整合法音色库）。
      // 应用内提供三份独立下载/启用；一份覆盖不全 GM 时按需搭配。
      id: 'sgm_v2_part1',
      name: 'SGM-V2.01 (Part 1)',
      version: '2.01',
      desc: '高品质多采样 GM 音色之一：含钢琴/风琴/吉他等前 31 号乐器（Program 0–30）。',
      size: 101600000,
      license: '免费个人/商用（SGM 许可条款）',
      minSize: 90000000,
      fromRepo: null,
      repoFile: null,
      urls: [
        _releaseBase + '/SGM_V2_01_part1.sf2',   // 自家镜像仓库（Release 附件，经 gh.jasonzeng.dev 加速）
      ],
      bundledPath: null,
    },
    {
      id: 'sgm_v2_part2',
      name: 'SGM-V2.01 (Part 2)',
      version: '2.01',
      desc: '高品质多采样 GM 音色之一：含贝斯/弦乐/铜管/木管等中段乐器（Program 31–79）。',
      size: 104400000,
      license: '免费个人/商用（SGM 许可条款）',
      minSize: 90000000,
      fromRepo: null,
      repoFile: null,
      urls: [
        _releaseBase + '/SGM_V2_01_part2.sf2',   // 自家镜像仓库（Release 附件，经 gh.jasonzeng.dev 加速）
      ],
      bundledPath: null,
    },
    {
      id: 'sgm_v2_part3',
      name: 'SGM-V2.01 (Part 3)',
      version: '2.01',
      desc: '高品质多采样 GM 音色之一：含合成音色/SFX 与全部鼓组（Program 80–127 + 鼓）。',
      size: 99500000,
      license: '免费个人/商用（SGM 许可条款）',
      minSize: 90000000,
      fromRepo: null,
      repoFile: null,
      urls: [
        _releaseBase + '/SGM_V2_01_part3.sf2',   // 自家镜像仓库（Release 附件，经 gh.jasonzeng.dev 加速）
      ],
      bundledPath: null,
    },
    {
      // Aspirin-DX：上游 NeoSoundFonts 持续维护（libre 重制版），直接链其 Release 附件，
      // 走 gh.jasonzeng.dev / ghfast 代理加速 + 官方直连回退。
      id: 'aspirin_dx',
      name: 'Aspirin-DX Soundbank',
      version: '2026-07-08',
      desc: 'FM 合成器风格的 GM 音色库（Fairytale Edition，libre 重制版），复古电子乐与合成器音色出彩。',
      size: 69000000,
      license: 'libre 开源重制（NeoSoundFonts 维护）',
      minSize: 60000000,
      fromRepo: null,
      repoFile: null,
      bundledPath: null,
      urls: [
        'https://gh.jasonzeng.dev/https://github.com/NeoSoundFonts/Aspirin-DX-Soundbank/releases/download/2026-07-08/Version-20260708.sf2',
        'https://ghfast.top/https://github.com/NeoSoundFonts/Aspirin-DX-Soundbank/releases/download/2026-07-08/Version-20260708.sf2',
        'https://github.com/NeoSoundFonts/Aspirin-DX-Soundbank/releases/download/2026-07-08/Version-20260708.sf2',
      ],
    },
    {
      // Salamander：上游 FreePats 只分发 tar.xz 压缩包（工具内无法解包）且无 GitHub 托管的
      // 裸 SF2 → 解包后随自家 soundfonts-v1 Release（prerelease）分发，CC-BY-3.0 允许再分发。
      //
      // ★ 为什么是 6 力度层而不是原始 16 层（2026-10-04）：
      //   原始 SF2 是 1.18GB。本应用的合成器是 libfluidsynth 的 **wasm** 构建，
      //   emscripten 把堆上限写死在 2GiB（vendor 里的 getHeapMax），而载入一个大音色
      //   需要同时容纳：MEMFS 副本 + FluidSynth 解码后的采样数据 —— 1.18GB 无论如何塞不进，
      //   所以它在应用里**结构上不可用**（不是上限设小了）。
      //   用 scripts/sf2-subset.py 保留全部 30 个采样键（覆盖 88 键音域）与 48kHz/16bit
      //   原始采样，只把 16 个力度层抽成 6 个，并把丢掉力度区间并给相邻保留层
      //   （1..127 每个力度都有声音）。体积降到 449.7MB，实测在 wasm 里 0.9 秒载入、
      //   实时播放与离线导出都正常。
      id: 'salamander',
      name: 'Salamander Grand Piano',
      version: '3+20200602 (6 力度层)',
      desc: '单件三角钢琴多力度采样音色（Yamaha C5，原始 16 力度层精简为 6 层，48kHz 采样未改动），专为钢琴曲目设计，音色纯净自然。',
      // 真实大小 471,555,050 B（449.7MB）；上限 512MB，留了余量
      size: 471555050,
      // minSize 取略小于真实值的整数：截断到 400MB 的坏文件不该被判成“已下载完整”
      minSize: 440000000,
      // ★ 本地文件名带上 6L：beta.1 时代下载的是**同名**的 1.18GB 文件（`Salamander Grand Piano.sf2`），
      //   沿用同名会让旧文件顶掉新文件 —— 界面上「下载」按钮直接消失，用户以为已经装好了。
      fileName: 'Salamander Grand Piano 6L.sf2',
      // ★ 上界：只判 `size >= minSize` 时，1.18GB 的旧文件同样会被判成“已下载完整”，
      //   于是点「启用」才撞上 512MB 读取上限（正是这条音色过去不可用的表象）。
      maxSize: 500000000,   // 471,555,050 < 500,000,000 < 512MB 读取上限
      license: 'CC BY 3.0（使用需署名原钢琴录音艺术家）',
      fromRepo: null,
      repoFile: null,
      bundledPath: null,
      urls: [
        'https://gh.jasonzeng.dev/https://github.com/qdTXTbp/FuFumidi/releases/download/soundfonts-v1/Salamander_Grand_Piano_SF2_V3_20200602_6L.sf2',
        'https://ghfast.top/https://github.com/qdTXTbp/FuFumidi/releases/download/soundfonts-v1/Salamander_Grand_Piano_SF2_V3_20200602_6L.sf2',
        'https://github.com/qdTXTbp/FuFumidi/releases/download/soundfonts-v1/Salamander_Grand_Piano_SF2_V3_20200602_6L.sf2',
      ],
    },

    // ---------- 以下 8 款与手机端 FuMiVoice「音色库」目录保持一致 ----------
    // 源速度：jsDelivr 实测约 2.6MB/s，但对单文件限 20MB、对单仓库限 50MB；
    // 雅马哈三角钢琴 / Galaxy 电钢 / Supersaw / GIGA FM 体积超限只能走第三方 GitHub Pages，
    // 实测仅约 24KB/s —— 这几项标 slow，由界面提前告知用户“较慢”，避免误以为卡住。
    {
      id: 'fluidr3_mono',
      name: 'FluidR3 Mono GM',
      version: '3.1 (mono)',
      fileName: 'FluidR3Mono_GM.sf3',
      desc: '完整 128 音色 + 鼓组，音色均衡自然，日常聆听首选；单声道 SF3 体积仅约 14MB，载入很快。',
      size: 14563174,
      license: 'CC BY 3.0 · 可自由使用（保留署名）',
      minSize: 9000000,
      fromRepo: null,
      repoFile: null,
      bundledPath: null,
      category: '通用音色库',
      urls: ['https://cdn.jsdelivr.net/gh/musescore/MuseScore@2.1/share/sound/FluidR3Mono_GM.sf3'],
    },
    {
      id: 'fm_gm_mini',
      name: 'FM/GM 紧凑版',
      fileName: 'FM_GM_SoundFont_mini.sf2',
      desc: '完整 GM，FM 合成味道，复古游戏机听感，兼容 GS/XG/GM2 别名。',
      size: 14337918,
      license: 'GPL-3.0',
      minSize: 9000000,
      fromRepo: null,
      repoFile: null,
      bundledPath: null,
      category: '通用音色库',
      urls: ['https://cdn.jsdelivr.net/gh/zeittresor/opensoundfont@main/FM_GM_SoundFont_v0_2_1_mini.sf2'],
    },
    {
      id: 'giga_fm_gm',
      name: 'GIGA FM GM',
      fileName: 'giga-hq-fm-gm.sf2',
      desc: '完整 GM，FM 合成味道更重，复古游戏机听感。',
      size: 20575222,
      license: 'CC BY 4.0',
      minSize: 13000000,
      fromRepo: null,
      repoFile: null,
      bundledPath: null,
      category: '通用音色库',
      slow: true,
      urls: ['https://smpldsnds.github.io/soundfonts/soundfonts/giga-hq-fm-gm.sf2'],
    },
    {
      id: 'yamaha_grand',
      name: '雅马哈 C5 三角钢琴',
      fileName: 'yamaha-grand-lite.sf2',
      desc: '单独强化的钢琴音色，弹钢琴曲首选。',
      size: 21782810,
      license: 'GPL-3.0',
      minSize: 14000000,
      fromRepo: null,
      repoFile: null,
      bundledPath: null,
      category: '单音色强化',
      slow: true,
      urls: ['https://smpldsnds.github.io/soundfonts/soundfonts/yamaha-grand-lite.sf2'],
    },
    {
      id: 'galaxy_ep',
      name: 'Galaxy 电钢琴',
      fileName: 'galaxy-electric-pianos.sf2',
      desc: '电钢琴合集，适合流行与爵士。',
      size: 30299302,
      license: 'GPL-3.0',
      minSize: 19000000,
      fromRepo: null,
      repoFile: null,
      bundledPath: null,
      category: '单音色强化',
      slow: true,
      urls: ['https://smpldsnds.github.io/soundfonts/soundfonts/galaxy-electric-pianos.sf2'],
    },
    {
      id: 'supersaw',
      name: 'Supersaw 合成音色',
      fileName: 'supersaw-collection.sf2',
      desc: '60 个锯齿波音色，电子舞曲风格。',
      size: 56358642,
      license: 'GPL-3.0',
      minSize: 35000000,
      fromRepo: null,
      repoFile: null,
      bundledPath: null,
      category: '合成与电子',
      slow: true,
      urls: ['https://smpldsnds.github.io/soundfonts/soundfonts/supersaw-collection.sf2'],
    },
    {
      id: 'florestan',
      name: 'Florestan 轻量 GM',
      fileName: 'florestan-subset.sf2',
      desc: '约 0.5MB 的极简 GM 子集，秒下秒加载，适合快速试听。',
      size: 531786,
      license: '公共素材',
      minSize: 330000,
      fromRepo: null,
      repoFile: null,
      bundledPath: null,
      category: '轻量音色库',
      urls: ['https://cdn.jsdelivr.net/gh/schellingb/TinySoundFont@master/examples/florestan-subset.sf2'],
    },
    {
      id: 'vintage_dreams',
      name: 'Vintage Dreams Waves',
      fileName: 'VintageDreamsWaves-v2.sf2',
      desc: '约 0.3MB 的复古合成波形，怀旧电子音色。',
      size: 314640,
      license: '公共素材',
      minSize: 200000,
      fromRepo: null,
      repoFile: null,
      bundledPath: null,
      category: '轻量音色库',
      urls: ['https://cdn.jsdelivr.net/gh/FluidSynth/fluidsynth@master/sf2/VintageDreamsWaves-v2.sf2'],
    },
  ];

  const sfDir = () => Paths.soundfontsDir();
  // 内置随包 SF 目录（soundfont:list 已扫描），这里作为“已内置可用”的判定来源
  const bundledDir = () => path.join(__dirname, '..', 'renderer', 'vendor', 'soundfonts');

  // 已完成下载判定：registry 目标文件存在且 ≥ minSize
  function localFilePath(item) {
    if (item.bundledPath) return path.join(__dirname, '..', item.bundledPath);
    return path.join(sfDir(), sfFileName(item));
  }
  // 仓库内的目标文件名：优先显式 fileName（与手机端同名，便于跨端对应），
  // 其次 repoFile，最后从显示名派生
  function sfFileName(item) {
    if (item.fileName) return item.fileName;
    if (item.repoFile) return item.repoFile;
    return item.name.replace(/[^a-zA-Z0-9._ -]/g, '').trim() + '.sf2';
  }

  // ★ 完成判定要同时看上下界：过期/过大/截断的文件都不能算“已下载完整”。
  //   `maxSize` 缺省时只判下界（老条目的行为不变）。
  function isCompleteSf(it, size) {
    if (!(size >= it.minSize)) return false;
    if (it.maxSize && size > it.maxSize) return false;
    return true;
  }

  async function statFile(p) {
    try {
      const st = await fs.promises.stat(p);
      return st.isFile() ? st.size : 0;
    } catch (e) { return 0; }
  }

  // GitHub raw 候选 URL 列表（对 fromRepo+repoFile 派生镜像路径）
  function githubRawCandidates(item) {
    if (!item.fromRepo || !item.repoFile) return [];
    const enc = item.repoFile.split('/').map(x => encodeURIComponent(x)).join('/');
    return _ghHosts.map(h => `${h}/${item.fromRepo}/main/${enc}`);
  }

  // 汇总：registry 中每个库的存在状态 + 用户自定义 SF2 列表
  ipcMain.handle('sf-workshop:list', async () => {
    const out = [];
    for (const it of REGISTRY) {
      const p = localFilePath(it);
      const size = await statFile(p);
      const complete = isCompleteSf(it, size);
      const isBuiltin = !!it.bundledPath && complete;
      out.push({
        id: it.id, name: it.name, version: it.version, desc: it.desc,
        i18n: SOUNDFONT_I18N[it.id] || null,
        size, expected: it.size, license: it.license,
        downloaded: complete,
        builtin: isBuiltin,
        // ★ 来源的**单一事实**：随包内置 / 从精选下载 / 还没装（curated）。
        //   界面一律按这个字段出标签，不再拿 downloaded 猜 —— 那正是"来源分不清"的根因。
        source: isBuiltin ? 'builtin' : (complete ? 'downloaded' : 'curated'),
        // ★ 磁盘上有文件但不合格（旧版本 / 截断 / 过大）：界面据此提示“需重新下载”并放开「删除」。
        stale: size > 0 && !complete,
        manual: !!it.manual, officialUrl: it.officialUrl || '',
        path: p,
        sources: (githubRawCandidates(it).length ? ['github'] : []) ,
        category: it.category || '内置精选',
        slow: !!it.slow,
        // ★ 超出加载上限的条目：界面据此禁用「启用」并说明原因
        overLimit: !!it.overLimit,
      });
    }
    // 用户自定义 SF2（拷贝到 userData/fufumidi/soundfonts，非注册表项）
    const customs = [];
    try {
      fs.mkdirSync(sfDir(), { recursive: true });
      // ★ 精选音色**下载下来也落在这个目录里**，所以必须按路径把它们排除掉 ——
      //   不排除的话「我的音色」会把「内置精选」整个再列一遍（用户实测报告过的缺陷：
      //   "我的音色和内置精选音色库部分重叠，下载下来的音色也进入了我的音色库"）。
      //   手动从官网下载、再经「导入 .sf2」放进来的精选音色**同样**被排除：
      //   那正是注册表条目该有的归宿（注册表按体积判定"已装好"，与文档流程一致）。
      const curatedPaths = new Set(REGISTRY.map((it) => path.resolve(localFilePath(it))));
      for (const f of fs.readdirSync(sfDir())) {
        if (!/\.(sf2|sf3)$/i.test(f)) continue;
        // sf3→sf2 的转换缓存（见 main/dialogs.js readSoundFont 的同名 .conv.sf2），
        // 不是用户导入的音色：不排除就会在「我的音色」里多出一条重复项
        if (/\.conv\.sf2$/i.test(f)) continue;
        const p = path.join(sfDir(), f);
        if (curatedPaths.has(path.resolve(p))) continue;
        const size = await statFile(p);
        customs.push({ id: 'custom:' + f, name: f.replace(/\.[^.]+$/, ''), desc: '用户导入的音色库', size, downloaded: size > 0, builtin: false, source: 'imported', category: '我的音色', custom: true, path: p, overLimit: size > SF2_LOAD_LIMIT });
      }
      // 稳定顺序：按名字排，免得每次刷新顺序乱跳（用户自定义排序由 usermeta 的 order 决定）
      customs.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh'));
    } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    return { registry: out, customs, dir: sfDir() };
  });

  // 下载进度缓存：供取消
  const _aborts = new Map();
  function clearCompletedSoundfont(it, file) {
    // Curated slots only. Never touch bundled banks, user imports or links.
    if (it.manual || it.bundledPath || path.dirname(file) !== sfDir()) return;
    try {
      if (fs.lstatSync(sfDir()).isDirectory() && fs.lstatSync(file).isFile())
        FastDL.cleanDownloadParts?.(file);
    } catch { /* A locked sidecar can be retried on the next check. */ }
  }

  ipcMain.handle('sf-workshop:download', async (_e, id) => {
    const it = REGISTRY.find(x => x.id === id);
    if (!it) return { ok: false, error: '未知音色库: ' + id };
    // 许可受限音色（如 Timbres of Heaven）：不提供自动下载，引导官网获取后手动导入
    if (it.manual) return { ok: false, manual: true, officialUrl: it.officialUrl || '', error: '该音色受作者许可条款限制，不提供自动下载。请前往官网下载并解压，再通过「导入 .sf2 音色」导入。' };
    const win = BrowserWindow.fromWebContents(_e.sender);
    const send = (p) => { if (win && !win.isDestroyed()) win.webContents.send('sf-workshop:progress', p); };
    // 已存在完整 → 直接返回
    const cur = await statFile(localFilePath(it));
    if (_aborts.has(id)) return { ok:false, active:true, error:'音色库正在下载' };
    if (isCompleteSf(it, cur)) {
      clearCompletedSoundfont(it,localFilePath(it));
      send({ id, received:cur, total:cur, percent:100, done:true });
      return { ok:true, existed:true };
    }
    // Leave an old soundfont in place during transfer. FastDL publishes
    // only a completed replacement, so canceling cannot destroy its source.
    const existing = fs.lstatSync(localFilePath(it),{throwIfNoEntry:false});
    if (existing && (!existing.isFile() || existing.nlink > 1 || it.bundledPath))
      return {ok:false,error:'音色库文件位置已被占用'};
    fs.mkdirSync(sfDir(), { recursive: true });
    const out = localFilePath(it);
    // 候选 URL 列表：仓库 raw 镜像 + 自有 Release 镜像（按下载源偏好排序，国内优先时 CNB 打头）
    const candidates = orderSfUrls([...githubRawCandidates(it), ...(it.urls || [])]);
    const source = DS.currentSource();
    const preferredUrl = source === 'cnb' ? candidates.find(url => url.startsWith('https://cnb.cool/'))
      : source === 'github' ? (candidates.find(url => /^https:\/\/(?:github\.com|raw\.githubusercontent\.com)\//i.test(url))
        || candidates.find(url => !url.startsWith('https://cnb.cool/'))) : '';

    // 下载字节统一交给 main/fast-download.js：
    //   多源并发测速 → 分段/单连接 → 断点续传（沿用同名 .part）→ 停滞看门狗 → 低速轮换 → 大小校验。
    // 旧实现是「按固定顺序单连接 + 25 秒无字节才换源」：只要排第一的源只是**慢**而不是断，
    // 看门狗永不触发，就会一路以几百 KB/s 爬完几百 MB —— 这正是「有时飞快、有时龟速」的来源。
    const entry = { ctrl: null, isUserAbort: false, cancelRequested: false };
    const ctrl = new AbortController();
    entry.ctrl = ctrl;   // 取消可能早于第一轮请求到达，先把控制器挂上
    _aborts.set(id, entry);
    let lastReceived = await statFile(out + '.part');
    try {
      await FastDL.downloadFast({
        urls: candidates, preferredUrl,
        dest: out, maxSize: it.maxSize || 0,
        minSize: it.minSize,
        headers: { 'user-agent': 'FuFumidi' },
        isUserAbort: entry,
        ctrl,
        label: it.name || id,
        onProgress: (p) => {
          if (p.done) return;
          if (p.retry) {
            // 换源/续传是正常过程，不是「出错」：用 retrying 上报，进度条原地保留不清零
            const total = it.size || 0;
            send({
              id, received: lastReceived, total: total || undefined,
              percent: total ? Math.min(99, Math.round(lastReceived / total * 100)) : 0,
              done: false, retrying: true, round: p.retry,
              notice: '第 ' + p.retry + ' 轮未完成（' + (p.error || '') + '），正在换源/续传…',
            });
            return;
          }
          lastReceived = p.received || lastReceived;
          const total = p.total || it.size || 0;
          send({
            id, received: lastReceived, total: total || undefined,
            percent: total ? Math.min(99, Math.round(lastReceived / total * 100)) : 99,
            bytesDone: lastReceived, speed: p.speed || 0, done: false,
          });
        },
      });
      const fin = await statFile(out);
      // 完整性：注册表给了体积区间，落在区间外的一律当半成品删掉，避免「假音色库」
      if (!isCompleteSf(it, fin)) {
        try { fs.rmSync(out, { force: true }); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
        return { ok: false, error: '文件不完整（' + fin + ' 字节不在 ' + it.minSize + '..' + (it.maxSize || '∞') + ' 之间），可能被代理拦截，请重试或手动导入' };
      }
      clearCompletedSoundfont(it,out);
      send({ id, received: fin, total: fin, percent: 100, done: true });
      return { ok: true, path: out, size: fin };
    } catch (e) {
      if (entry.isUserAbort || entry.cancelRequested) return { ok: false, cancelled: true, error: '已取消' };
      const have = await statFile(out + '.part');
      const tail = have > 0 ? '。已有 ' + Math.round(have / 1048576) + 'MB 断点，再次点击下载将从断点继续。' : '。也可在「我的音色」手动导入。';
      return { ok: false, error: '自动下载失败：' + String((e && e.message) || e) + tail };
    } finally {
      _aborts.delete(id);
    }
  });

  ipcMain.handle('sf-workshop:cancel', async (_e, id) => {
    const c = _aborts.get(id);
    if (!c) return { ok: false, error: '该音色当前没有进行中的下载' };
    // ★ 先立标记（下载循环在每轮开始前会看它），再尽量中断当前流。
    //   `ctrl` 可能是 null（取消早于第一轮 fetch）—— 那种情况靠标记兜住，
    //   不能因为 abort 不了就谎报 `ok: true`。
    c.isUserAbort = true;
    c.cancelRequested = true;
    let aborted = false;
    try { if (c.ctrl) { c.ctrl.abort(); aborted = true; } } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    return { ok: true, aborted };
  });

  // 导入本地 .sf2：原生文件对话框 → 拷贝到 userData soundfonts 目录
  ipcMain.handle('sf-workshop:import', async (_e) => {
    const { dialog } = require('electron');
    const r = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'SoundFont (SF2/SF3)', extensions: ['sf2', 'sf3'] }],
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    const src = r.filePaths[0];
    try {
      const { name, ext, base } = path.parse(src);
      if (!/^\.(sf2|sf3)$/i.test(ext)) throw new Error('请选择 SF2 或 SF3 音色文件');
      const input = await fs.promises.open(src, 'r');
      try {
        const stat = await input.stat();
        const header = Buffer.alloc(12);
        if (!stat.isFile() || (await input.read(header, 0, 12, 0)).bytesRead !== 12 ||
            header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'sfbk' ||
            header.readUInt32LE(4) <= 4 || header.readUInt32LE(4) + 8 > stat.size) {
          throw new Error('音色文件损坏或仍在压缩包内，请先完整解压');
        }
      } finally { await input.close(); }
      const dir = sfDir();
      await fs.promises.mkdir(dir, { recursive: true });
      // Preserve an existing import, including when the user selected the copy
      // in their own library. Download slots and conversion caches are reserved.
      const original = path.join(dir, base);
      if (!path.relative(original, src)) return { ok: true, path: src, name: base };
      const reserved = new Set(REGISTRY.filter(it => !it.manual && !it.bundledPath)
        .map(it => sfFileName(it).toLowerCase()));
      for (let i = 1; i <= 1000; i++) {
        const filename = i === 1 ? base : name + ' (' + i + ')' + ext;
        if (reserved.has(filename.toLowerCase()) || /\.conv\.sf2$/i.test(filename)) continue;
        const dst = path.join(dir, filename);
        try {
          await fs.promises.copyFile(src, dst, fs.constants.COPYFILE_EXCL);
          return { ok: true, path: dst, name: filename };
        } catch (e) {
          if (e.code !== 'EEXIST') throw e;
        }
      }
      throw new Error('同名音色过多，请换一个文件名');
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  });

  // 删除（自定义音色或已下载的注册表库）
  ipcMain.handle('sf-workshop:delete', async (_e, id) => {
    try {
      const target = REGISTRY.find(x => x.id === id);
      let p = null;
      if (target) p = localFilePath(target);
      else if (id && id.startsWith('custom:')) p = path.join(sfDir(), id.slice('custom:'.length));
      if (!p || !fs.existsSync(p)) return { ok: false, error: 'not found' };
      fs.rmSync(p, { force: true });
      return { ok: true };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  // 打开音色目录（管理自定义文件）
  ipcMain.handle('sf-workshop:openDir', async () => {
    try {
      fs.mkdirSync(sfDir(), { recursive: true });
      const { shell } = require('electron');
      shell.openPath(sfDir());
      return { ok: true };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  // ---- 导出 sfDir 供主进程其它模块/设置使用 ----
  return { sfDir, REGISTRY };
}

module.exports = { registerSoundfontWorkshopIpc };
