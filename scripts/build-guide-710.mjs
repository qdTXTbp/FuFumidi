// Regenerate the offline manual, printable exercises and MIDI from the in-app curriculum.
import { existsSync, writeFileSync, readFileSync } from 'node:fs';
import { lessons, morning, stages, stageOf } from '../frontend/src/core/guide_lessons.js';

import { studioLabs } from '../frontend/src/core/guide_studio.js';

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const reference = [
  ['选择曲库与播放源', [
    ['按目标上手', '第一次打开时，选一个想完成的目标，跟着提示操作。可以先跳过，稍后打开帮助继续。试搜「转完了找不到」「显卡没跑」或「制库」。在练习副本上校对音符不会改动你的曲目。'],
    ['转录第一段录音', '在「创作 → 转录」拖入一小段授权录音。内置 Dettato 2.0.1 可以离线运行。完成后点「校对与编排」，先核对起音和声部，再对比原演奏和智能编排。默认两个版本归在同一曲目下。'],
    ['核对计算设备', '打开本次任务的运行日志，查看推理阶段用的是 CUDA 还是 CPU。解码和写出可以由 CPU 完成。若加速组件缺失，在资源中心查看诊断，按提示修复，再转录一小段核对。'],
    ['弹琴与制库', '在「音乐 → 可视化 → 瀑布流」点按琴键，或按住左键滑过琴键。在「视效 → 光影、粒子与手弹」调节白键亮度。要用自己的授权演唱录音训练歌手，请进入桌面版「工作台 → 调教 → 声库制作」。'],
    ['看懂视频导出进度', '在「创作 → 渲染」选择可视化模板。勾选「进度条」会把时间线画进成片。导出时，按钮下方和任务中心显示的是本次任务进度。封装期间请完成保存对话框，选择尚未使用的文件名。保存成功才会到 100%。'],
    ['本地播放', '在音乐页选择 MIDI 曲库或音频曲库。浏览时不会自动切换声音。普通音频默认引用原路径，只在本机管理，文件移动后请重新定位。'],
    ['MIDI 联动', '先选录音与对应 MIDI，试听起音，按需要设置偏移和锚点。确认关联和用途后，音频发声，MIDI 驱动画面或谱面。'],
    ['关闭主窗口', '默认每次询问。选最小化到托盘或退出应用时可以记住选择。在设置中搜索「关闭主窗口时」可恢复每次询问。']
  ]],
  ['音游 · 用一首曲子学会跟拍和写谱', [
    ['从第一拍开始', '从左侧「音游」进入选曲。在精选歌单点《别夜寻月》，先看演示，再选下落式和普通难度。默认六键为左手 A、S、D 和右手 J、K、L，可在设置中改键。长音按住到尾端。开启困难音符后，松键时机也计入判定。空格或 Esc 暂停。'],
    ['切曲与反馈', '新曲的舞台默认跟随封面配色。有自选背景或谱师背景时会保留原设置。到「谱面外观 → 背景」可改回「封面配色」。在「详细设置」切换音符键名。选择难度后开始演奏，听一听单击、长按和松键的区别。结算时查看完成率与判定分布。需要减少动画时，在音游设置里打开「减弱动效」。'],
    ['听出自己漏了哪个音', '切换到沉浸演奏，选等待演奏和严格演奏。提示 C4 时按 Q。故意试一次 W，听一听演奏停在哪里。换成真实演奏后练同一段，注意漏弹时其余伴奏仍在。'],
    ['导入和练习', '从资料库选择一首 MIDI 或点「导入 MIDI」。多个独立乐段可分别试听。在「声部与制谱」先独奏一个声部，密集时降低难度，稀疏时试听智能扩展和可选伴奏。打开练习范围，循环最难的两个小节。'],
    ['离线专辑与回放', '19 首精选和 13 张专辑共 150 首。完成率达到 50%、70%、90%、100% 依次得到余音绕梁、声动梁尘、高遏行云、大师天籁。完成内置曲可获取千音币并兑换主题。成绩与回放页可查看演奏记录。'],
    ['写出一条分支', '在谱面工坊复制当前谱。框选两小节，确认动作能按出来。下一小节加条件分支，设定准确率门槛。在之后的动作上选择所属路线，给两个结果各加一条不同的字幕。到「分支路线」分别试玩，确认两边都能继续后保存版本。'],
    ['独立分享', '轻量谱面要求对方自备相同 MIDI。标准关卡包含 MIDI，豪华关卡另有素材分卷。仅分发有权分享的内容。在社区关卡中导入主文件和分卷，断网再试一次。']
  ]],
  [
    '统一工程 · 从空白工作台到混音',
    [
      ['建立工程', '先保存进行中的项目。在首页点「新建工程」，或到「工作台 → 编辑」点顶栏「工程 → 新建工程」，填写标题。第一轨可以直接画音符，无需导入 MIDI。点顶栏保存图标保存工程。直接编辑曲库 MIDI 时可能写回原文件，需要保留原件时先用「工程 → 另存为工程」。切回曲库后，点「返回工程」继续。'],
      ['选择轨道', '普通 MIDI 轨记录音高、时值、力度和控制事件。鼓组轨按键位选择打击乐器。空白音频轨、空白伴奏轨先预留位置，绑定录音或文件后才会有声音。要唱出旋律，选择旋律轨并点「复制到新歌声轨」，再选歌手。'],
      ['工作台的五个标签', '「编辑」默认显示大钢琴卷帘，在这里写旋律、对齐歌词和安排片段。「分析」检查音域和节奏密度。「调教」用 DiffSinger 合成歌声，「翻唱」用 RVC 转换已有录音，「台词合成」用 GPT-SoVITS 给文字配音。'],
      ['从音符切到片段', '点「编辑」顶栏的「编排」，在「时间线」移动片段、加标记和区间，切到「校对」逐段试听。双击可编辑的 MIDI 片段，卷帘会选中对应范围的音符。也可直接点「钢琴卷帘」返回。音频切片在「编排 → 工具 → 音 MAD 采样」。导出前核对静音和独奏，点「编排 → 工具 → 导出编排 MIDI」，用新文件名保存。'],
      ['工程与交付', '要继续编辑，保存新版 .fufu 工程。旧格式无法打开，请保留原文件和导出的素材。MIDI 用于交换演奏事件，录音和人声成品另导音频。需要迁移时保留原始素材、声库与模型的来源和版本，先独立重开工程再清理临时目录。'],
    ],
  ],
  [
    '录音、切片和歌声的排错顺序',
    [
      ['没有输入', '在空白轨点「录音」，核对设备和麦克风权限。做两秒试录，停止后再决定是否保存入轨。无意收录他人谈话时丢弃重录。设备未接入时可直接添加已有音频。'],
      ['采样出现爆音或节奏错位', '在「音 MAD 采样」先缩短选区，留意波形起点。给切片加少量淡入淡出，降低增益。核对起始拍、步长、重复次数。启用「颗粒拉伸至步长」后比较瞬态，短打击声可先关闭。试听跳过前导静音，输出文件按工程起始拍对齐。'],
      ['资源已装，歌手仍然无声', '在「资源 → 模型管理 → 声库 · DiffSinger」检查歌手与声码器并试听。回到「工作台 → 调教」选择已安装的歌手，先试听一句，再从「工具」打开渲染选项。首次使用 RVC 翻唱，在「设置 → GPU」安装 RVC 推理包。可用 CPU 运行。再到资源页选择获准使用的音色和推理资源。'],
      ['三种结果不要混淆', '局部试听用于判断一句的衔接。整轨渲染用于确认完整发音。混音时再决定是否勾选「混入工程 MIDI」。若旋律被重复播放，核对工程 MIDI 与伴奏文件是否含同一声部。'],
      ['许可与署名', 'Ria 支持粤语、日语、普通话。按作者规范，公开音频须注明声库名，禁止用于 RVC、SVC 等变声处理。其他声库和录音逐项核对训练、变声、发布和商用权限。'],
    ],
  ],
  [
    "从手头的素材出发",
    [
      [
        "MIDI 或卡拉 OK 事件文件",
        "想听效果先导入曲库，去「音乐」选音源。要改音高、节奏、力度或控制器，进「工作台 → 编辑」。要交给只会播放音频的设备，最后到「创作 → 转换」渲染。MIDI 保存演奏指令，换一套音源可能听起来完全不同。"
      ],
      [
        "一段录音",
        "想得到音符就用「转录」，想保留原唱的时值和气息、改变音色就用「翻唱」。已经拿到纯人声时先跳过分离。把人声加入调教工程作音频参考，仍需准备可编辑的旋律和歌词才能驱动歌手。"
      ],
      [
        "翻唱草稿与素材迁移",
        "在翻唱页选择「另存草稿」，每个版本使用新文件名。草稿以 .fufucover 保存试听起点、分段、音色标识、变调和混音参数。选择「打开草稿」继续编辑。它包含本机音频路径，分享前请核对隐私和授权。单独保存源曲、人声、伴奏及成品。换电脑后重新导入获授权的音色，逐个重新关联缺失的音频，核对片段时长和输出目录。重新关联保留分段，另选一首音频会重置分段。有改动时先另存草稿再更新应用。关闭草稿不会删除文件。"
      ],
      [
        "主唱和合唱的配比",
        "在一个区间内选择两种不同的音色，再调节合唱电平。0 dB 表示两路等量混合，−6 dB 时合唱的振幅权重约为主唱的一半。可降到 −24 dB。只要主唱时，关闭这一段的合唱。只改合唱电平，其他输入和推理参数不变时，可复用已缓存的声部。"
      ],
      [
        "谱面图片、PDF 或 MusicXML",
        "扫描件和图片从「创作 → 变谱」识别。已有结构化谱面优先直接导入。只想看已有 MIDI 的谱子，选「音乐 → 乐谱」。分清读谱、识谱和制谱可省掉重复转换。"
      ],
      [
        "歌词或一个想法",
        "写好歌词要配唱，从调教的声部轨开始。没有旋律，可以先用编辑器画四个音，或在启用助手后生成候选 MIDI。把候选保存在独立文件，保留自己修改前的版本。"
      ]
    ]
  ],
  [
    "第一次打开与日常操作",
    [
      [
        "桌面和导航",
        "第一次进入先选界面语言。左侧入口依次是首页、音乐、音游、工作台、创作和资源。顶栏切换曲目标签，底栏看进度、播放和速度。文件导入后看顶栏当前曲目，再执行编辑、转换或调教，避免对错曲目操作。"
      ],
      [
        "学习方式",
        "按 F1 打开帮助。可搜索功能、按章重播或从上次停下的步骤继续。点「音乐工坊」进入中文课程。点击「界面导览」查看分区高亮，方向键浏览。课程按关键词检索，答题正确记录一次。点「前往实操」关闭工坊并进入对应区域，完成后按 F1 返回。"
      ],
      [
        "音频提示",
        "每课都有文字提示。包含录音的版本可按「听讲解」点播或暂停。未附录音时，直接阅读本课提示，在「试听四拍」旁调节音量。音量滑块只控制讲解与课内四拍试听。「演奏」和「编辑」相关课程可试听操作前后的差别。主播放器正在播放时先暂停音乐。切课、离开或恢复播放会停止讲解。语音基于本地参考录音合成，字幕和步骤可独立使用。"
      ],
      [
        "资源准备",
        "普通 MIDI 练习可使用已有音源。钢琴转录、分离、识谱、歌声渲染和变声所需资源各不相同。按当前任务查看模型管理、音色工坊、资源管理或调教的声库页。下载结束后再确认可用状态。只安装当前需要的组件。"
      ],
      [
        "后台任务",
        "从底部任务摘要进入任务中心。先确认输入、状态、阶段和输出位置。长时间没有变化时记录阶段与最后几行日志，检查可用磁盘和资源。能取消时先取消，等待任务结束后再重试，避免两个任务同时写同一个文件。"
      ]
    ]
  ],
  [
    "编辑、制谱与创作参数",
    [
      [
        "音高与节奏",
        "MIDI 音高编号每加 1 提高半音，增加 12 提高八度。移调整段时先排除鼓轨，检查最低、最高音。拍内时间以 tick 记录，固定速度时，秒数等于 tick 数除以每拍 tick 数再乘以 60/BPM。变速曲需按速度段分别计算。"
      ],
      [
        "量化和力度",
        "量化把起点或时值往节拍网格移动。先用选区和预览看变化，连音、切分、倚音可能需要保留原始偏移。力度影响起音表现，未必等同于音量。CC7 常用于通道音量，CC11 控制表情，CC64 控制延音踏板。"
      ],
      [
        "曲谱与分轨",
        "钢琴卷帘可看实际起音和时长。记谱会用附点、休止、连音表达节奏。相同演奏在两种视图里可能外观不同。分谱优先检查旋律范围，总谱检查跨轨对齐、速度和拍号。想继续制谱时优先交换 MusicXML。"
      ],
      [
        "调教工程",
        "先固定工程速度、伴奏起点和声部，再改歌词与音素。歌手与引擎按轨设置。检查声库可唱语言和音域。制作声库前先备份有使用许可的原始录音，保留采样标注和发音对应表。少量音素验证后再扩大采样范围。"
      ],
      [
        "人声诊断",
        "爆破音太靠前先查辅音时长。长音发抖先关掉额外颤音。只有句尾被切断时听独奏，再查下一音的重叠和分段边界。整句都晚检查音频偏移，越唱越晚则检查工程速度与原伴奏是否一致。"
      ],
      [
        "交付选择",
        "MIDI 便于再编辑。工程和引用素材用于继续制作。WAV 适合保留音频母版，分轨用于后期，MP4 适合带画面播放。音频响度目标只在相应导出选项里生效。渲染后独立重开成品，检查左右声道、强拍、尾音和总时长。"
      ]
    ]
  ],
  [
    "平台、维护与故障恢复",
    [
      [
        "选择助手入口",
        "在「设置 → AI 接入」选择本地程序、对话兼容接口或专用 MIDI 接口。先检查配置，再按需启用「允许 AI 生成」。配置检查不会连接服务。可信本地适配程序会以当前用户权限运行。平台方式会把提示词及选定的音频发送到所配服务。首次提交用无个人信息的短片段，先核对授权、计费和数据保留。"
      ],
      [
        "平台参数",
        "@platform 需要支持相应输入与结构化返回的模型，音频为 WAV 或 MP3，上限 12 MiB。@midi-api 使用专用接口，音频上限 64 MiB。外部平台地址使用 HTTPS。密钥保留在启动环境，避免写进提示词、截图、URL 或日志。接口细节见仓库 docs/ai-workflows.md。"
      ],
      [
        "模型慢或任务中断",
        "先把素材缩到可复现的最短片段，记录引擎、采样率、时长和设备。只跑一个重任务，关闭多余动态背景和高分辨率预览。显存紧张时优先缩短分段，使用引擎实际提供的设备选项。保存成功结果后再处理失败项。"
      ],
      [
        "存储、备份与更新",
        "把源文件、编辑副本、工程、外部素材、成品分目录存放。在另一位置保存可验证的备份。清理前区分可重建缓存和模型、声库等资产。差分包依赖相应旧版本，不能随意解压覆盖。更新异常时记录当前和目标版本、错误阶段及日志，保留备份与回滚材料。"
      ],
      [
        "求助时提供什么",
        "附应用版本、系统、使用的引擎与模型版本、最短复现步骤、预期和实际结果。优先用《晨光》或可公开的短样本复现。删去账户、令牌、个人目录、私有服务地址和未获许可的录音后再分享。"
      ]
    ]
  ]
];
const shortcuts = [
  ['F1 / Esc', '打开帮助 / 退出引导'],
  ['空格 / ← →', '播放或暂停 / 向前后定位'],
  ['L / M', '循环 / 节拍器。轨道上的 M 按钮表示静音。'],
  ['N / P / O', '下一曲 / 上一曲 / 切换播放模式'],
  ['= / -', '提高 / 降低播放速度'],
  ['Ctrl + K', '打开应用命令面板。编辑器自己的命令面板用 Ctrl + Shift + P。'],
  ['Ctrl + T / Ctrl + W', '新建曲目标签 / 关闭标签'],
  ['Ctrl + Shift + T', '恢复最近关闭的曲目标签'],
  ['Ctrl + Tab / Ctrl + Shift + Tab', '下一标签 / 上一标签'],
  ['Ctrl + 1 至 5', '切换首页、音乐、工作台、创作、资源'],
  ['Ctrl + 6 / 7 / 8 / 9', '工作台调教、工作台翻唱、插件中心、音游'],
  ['音游六键', '默认按 A、S、D、J、K、L。沉浸演奏按提示音高和键位演奏。'],
  ['Ctrl + S', '编辑器中保存工程。直接编辑曲库 MIDI 时可能写回原文件。'],
  ['Ctrl + Shift + S', '在编辑器中导出 MIDI，建议选择新文件名'],
];
const esc = text => String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const number = i => String(i + 1).padStart(2,'0');
const time = lessons.reduce((sum, l) => sum + l.min, 0);
const midi = Buffer.from(morning());
const nav = reference.map(([title], i) => '<a href="#ref'+i+'">'+title+'</a>').join('');
const chapters = reference.map(([title,rows],i) => `<section id="ref${i}"><h2>${title}</h2>${rows.map(([label,body]) =>
  `<h3>${esc(label)}</h3><p>${esc(body)}</p>`).join('')}</section>`).join('\n');
const index = lessons.map((l,i) => (i && stageOf(i-1) === stageOf(i) ? '' : '<strong>'+stages[stageOf(i)]+'</strong>') +
  `<a href="#${l.id}">${number(i)}　${esc(l.title)}</a>`).join('\n');
const labHtml = id => {
  const lab = studioLabs[id];
  if (!lab) return '';
  return '<h3>进阶练习 · '+esc(lab.title)+'</h3><ol>'+lab.steps.map(s=>'<li>'+esc(s)+'</li>').join('')+
    '</ol><details><summary>'+esc(lab.task)+'</summary><p>'+esc(lab.target.map(i=>lab.choices[i]).join('、'))+
    '　'+esc(lab.feedback)+'</p></details>';
};
const labSheet = id => {
  const lab = studioLabs[id];
  if (!lab) return '';
  return ['### 进阶练习 · '+lab.title, lab.steps.map(step=>'- [ ] '+step).join('\n'), lab.task,
    lab.choices.map(item=>'- [ ] '+item).join('\n')].join('\n\n')+'\n\n';
};
// Keep the single-track and long-score walkthroughs in both offline formats.
const scorePractice = [
  [
    "把同一段旋律改成练习谱",
    "在「音乐 → 乐谱」选旋律轨，切到简谱。先核对小节、节奏线和高低八度点，再试听有连音的片段。为吉他或贝斯读谱时，尽量选对应的单件乐器轨。",
    "切到吉他六线谱或贝斯四线谱，按实琴选择定弦。吉他使用变调夹时填入夹位。检查跨弦和大跳能否实际按到，必要时调整把位后再导出。"
  ],
  [
    "一条钢琴轨如何分手练习",
    "选「五线谱 → 自动分谱」。同时有旋律和低音时，上谱表显示右手，下谱表显示左手。若曲子是轮流弹奏或有交叉手，可改用「双手大谱表」，再到「显示」选分界键。分界键及以上划给右手，更低的音给左手。自动判断可能与实际指法不同。",
    "选择「只看左手」或「只看右手」，用「导出 → 当前分谱 · XML」保存单手练习谱。「完整乐谱」保留完整声部。切换分手不会改变原 MIDI 或让另一只手静音。缩放在小节导航右侧，导出限制和历史在「导出」菜单里。"
  ],
  [
    "读长谱与选段练习",
    "用「显示」切换紧凑、标准、宽松三档间距。可打开按拍连符、节拍网格、小节光标和纸张底色。有轻微抢拍或拖拍的录音可试「整理节奏」，检查谱面后再导出。原始演奏不受影响。",
    "点音符定位，按住 Shift 点另一小节选定练习范围，再按「循环选区」。要看更多行，请选「专注读谱」，用 Ctrl 加滚轮缩放，按 Esc 返回。长曲会分批显示，预览、PDF 和分页 PNG 包仍包含全部页面。"
  ],
];
const scoreHtml = scorePractice.map(([title, body, tip]) =>
  '\n  <h3>'+esc(title)+'</h3><p>'+esc(body)+'</p>\n  <p>'+esc(tip)+'</p>').join('');
const scoreSheet = scorePractice.map(([title, body, tip]) =>
  '### '+title+'\n\n'+body+'\n\n'+tip+'\n\n').join('');
const content = lessons.map((l,i) => `<section class="lesson" id="${l.id}">
  <small>${stages[stageOf(i)]}　 /　 ${number(i)}　 ·　 ${l.min} 分钟</small>
  <h2>${esc(l.title)}</h2><b>${esc(l.where)}</b>
  <blockquote>${esc(l.caption)}</blockquote>
  <ol>${l.steps.map(s=>'<li>'+esc(s)+'</li>').join('')}</ol>
${labHtml(l.id)}${l.id === 'score' ? scoreHtml : ''}
  <h3>完成标准</h3><p>${esc(l.check)}</p>
  <h3>遇到问题</h3><p>${esc(l.help)}</p>
  <details><summary>${esc(l.question)}</summary><p><b>${esc(l.answers[l.correct])}</b>　${esc(l.why)}</p></details>
  <div class="notes">操作记录　______________________________________________________</div>
  <a class="back" href="#top">回到目录 ↑</a>
</section>`).join('\n');
const chart = '<svg viewBox="0 0 640 100" aria-hidden="true">' +
  [60,64,67,69,67,64,62,60,62,65,69,67,64,62,60,55].map((pitch,i) =>
    `<rect x="${i * 40 + (i === 1 ? 5 : 0)}" y="${(69-pitch)*5+4}" width="30" height="10" rx="4" fill="${i === 1 ? '#eaa934' : '#31a99c'}"/>`).join('') +
  [0,1,2,3].map(i=>`<rect x="${i*160}" y="88" width="150" height="6" rx="3" fill="#749cc8"/>`).join('') + '</svg>';
const manual = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>FuFumidi ${version} 使用说明书与实操课</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f6fa;color:#142849;font:16px/1.8 "Segoe UI","Microsoft YaHei",sans-serif}
body>div{display:grid;grid-template-columns:16rem minmax(0,1fr);max-width:1180px;margin:auto}
nav{padding:2rem 1rem;max-height:100vh;position:sticky;top:0;overflow:auto;font-size:.88rem}
a{text-decoration:none;color:#105986}a:hover{text-decoration:underline}nav a,nav strong{display:block;padding:.26rem .4rem}
nav strong{color:#546584;margin-top:1rem}main{padding:2rem}header,section{padding:2.2rem 3rem;margin-bottom:1.5rem;background:white;border-radius:14px}
header{color:white;background:#15345a}header a{color:#fff;background:#096355;padding:.6rem .9rem;display:inline-block;border-radius:7px}
h1,h2,h3{line-height:1.35;margin:.5em 0}h1{font-size:2rem}h2{font-size:1.6rem}h3{font-size:1.08rem;color:#145985;margin-top:1.4rem}
p{margin:.65em 0}small{font-weight:bold;letter-spacing:.08em;color:#18695c}header small{color:#aee5da}
li{padding:.3rem 0 .3rem .4rem}li::marker{font-weight:bold;color:#126a60}blockquote,details{background:#eff6f8;margin:1rem 0;padding:.8rem 1rem;border-left:3px solid #187565}
summary{cursor:pointer;font-weight:bold}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.6rem;border-bottom:1px solid #d2dfed}th{width:34%}.back{font-size:.9rem}
@media(max-width:800px){body>div{display:block}nav{position:static;max-height:36vh}main,header,section{padding:1rem}}
header svg{display:block;margin:1.5rem 0;width:100%}.toc,.notes{display:none}
@page{size:A4;margin:18mm 20mm 19mm;@bottom-left{content:"FUFUMIDI    /    ${version}     +     音乐工坊";font:9pt "Microsoft YaHei";color:#46627a}@bottom-right{content:counter(page)"  /  "counter(pages);font:9pt Arial;color:#46627a}}
@media print{.notes{display:block;color:#456273;margin-top:2.5rem;font-size:10pt}.toc{display:block;columns:2;column-gap:2rem;margin-top:2rem}.toc strong,.toc a{display:block;line-height:1.65;font-size:10.5pt}.toc strong{margin-top:.6rem;break-after:avoid}.lesson{font-size:12pt}.lesson h2{font-size:22pt}.lesson li{padding:.55rem 0}.lesson h3{margin-top:2rem}header{border-top:4pt solid #15345a!important;padding-top:6mm!important}header svg{max-width:130mm}body{background:white;font-size:11pt;color:#111}body>div{display:block}nav,.back,header a{display:none}main,header,section{margin:0;padding:0;background:none;color:#111}section{break-before:page}h2,h3{break-after:avoid}p,li,details{break-inside:avoid}header small{color:#111}details:not([open])>*:not(summary){display:block}details::details-content{content-visibility:visible}}
</style>
<div id="top"><nav aria-label="目录"><strong>使用说明书</strong>${nav}<a href="#keys">快捷键与课程路线</a>${index}</nav>
<main><header><small>FUFUMIDI　/　${version}　·　桌面版</small><h1>从第一颗音符到一支短片</h1>
<p>使用说明书与 ${lessons.length} 节实操课　·　另附 6 个进阶练习　·　基础课约 ${time} 分钟</p>
<p>初次使用请从第 1 课开始。按目录或 Ctrl + F 查功能，按 Ctrl + P 打印。配套练习曲可从桌面版的「帮助 → 音乐工坊」或离线网页版保存。</p>
<a download="Morning.mid" href="data:audio/midi;base64,${midi.toString('base64')}">保存配套练习曲《晨光》 ↓</a>
${chart}<p>双轨 · 八小节 · 100 BPM　第二个音故意晚了 60 tick，留给你在第 8 课修正。</p></header><div class="toc"><strong>使用说明书</strong>${nav}<a href="#keys">快捷键与课程路线</a>${index}</div>
${chapters}
<section id="keys"><h2>常用快捷键</h2><p>下表为默认操作。自定义快捷键、文本框和编辑器焦点会改变部分按键的行为。</p>
<table>${shortcuts.map(([k,v])=>'<tr><th scope="row">'+esc(k)+'</th><td>'+esc(v)+'</td></tr>').join('')}</table>
<h3>按目标选择课程</h3><ul><li>第一次做短片，依次学 1、4、5、8、22、26。</li>
<li>从空白工程开始，到第 1、8、11 课完成建轨、录音与切片，再到第 14、15、17 课练习配唱与翻唱。</li>
<li>想学制谱，先看第 6 课，手头有录音先试 12，有纸谱先试 13。</li>
<li>做歌声合成或翻唱，先练 8 和 9，再进入 14 到 18。</li>
<li>接入助手，先读平台要求，再学 20、21。维护与更新看 23 到 25。</li></ul>
<p>石阶创意由音跃Animato 提供，光尾创意由 Maple-Kaede 提供。使用第三方素材、声库或插件时请核对许可。</p></section>
${content}</main></div></html>\n`;
const workbook = `# FuFumidi ${version} 实操课程与练习册

桌面版 · ${lessons.length} 课与 6 个进阶练习 · 约 ${time} 分钟。配套 [使用说明书](./FuFumidi-manual.html) 和 [原创练习曲《晨光》](./Morning.mid)。

默认按 F1 或点击左侧问号打开帮助。选择音乐工坊，先做每课的三步练习，再答题。第 1、8、11、14、15、17 课附进阶操作，另计练习时间。软件只记录答题进度。请在此处勾选实操成果，并在自己的目录保留阶段文件。第 12 至 21 课中，有些步骤需要额外的引擎、获准使用的音频或可选平台。没有这些条件可先练习判断与排错，实际操作留到条件齐备后再验收。

## 选修练习

- [ ] 打开音游，先跟精选歌单中的《别夜寻月》完成一局，再用沉浸演奏练同一曲。记录两个结果的差异。
- [ ] 复制到谱面工坊，写入两条路线并分别预览。保留一个能从本机重新导入的关卡。详见[工坊指南](./RHYTHM.md)。
- [ ] 打开「设置 → AI 接入」，用[四音示例](./AI-ACCESS.md)生成 C4、E4、G4、A4，送到工作台编辑。没有服务时可仅检查配置。

## 课程进度

${lessons.map((l,i)=>`- [ ] ${number(i)}　[${l.title}](#lesson-${i+1}) · ${l.min} 分钟`).join('\n')}

${lessons.map((l,i)=>`<a id="lesson-${i+1}"></a>

## ${number(i)}　${l.title}

${stages[stageOf(i)]} · ${l.where} · ${l.min} 分钟

> ${l.caption}

${l.steps.map((s,k)=> (k+1)+'. '+s).join('\n')}

${labSheet(l.id)}${l.id === 'score' ? scoreSheet : ''}**实操自查**　${l.check}

**排错**　${l.help}

**随堂题**　${l.question}

${l.answers.map((a,n)=>'- '+ 'ABC'[n] +'. '+a).join('\n')}`).join('\n\n')}

## 毕业作品检查表

- [ ] 保存原始素材与工作稿，记录所用音源、模型和授权范围。
- [ ] 重新打开 MIDI，第二个音从 480 tick 开始，两个声部完整。
- [ ] 四个字与前四拍对应，第五小节八个音都能听清。
- [ ] 视频可在独立播放器播放，开头、最密段、结尾均已核对。
- [ ] 进阶配唱另交纯人声和混音对照，注明实际完成与未做项目。

## 进阶练习核对

${lessons.filter(l=>studioLabs[l.id]).map(({id})=> {
  const lab = studioLabs[id];
  return '- **'+lab.title+'**　'+lab.target.map(i=>lab.choices[i]).join('、')+'。'+lab.feedback;
}).join('\n')}

## 答案与解析

${lessons.map((l,i)=>`${i+1}. **${'ABC'[l.correct]}　${l.answers[l.correct]}**　${l.why}`).join('\n')}
`;
for (const [name, data] of [['Morning.mid', midi], ['FuFumidi-manual.html', manual], ['FuFumidi-course.md', workbook]]) {
  const file = new URL('../docs/' + name, import.meta.url);
  if (process.argv.includes('--check')) {
    if (!readFileSync(file).equals(Buffer.from(data))) throw new Error('Regenerate ' + name);
  } else if (!existsSync(file) || !readFileSync(file).equals(Buffer.from(data))) writeFileSync(file, data);
}
