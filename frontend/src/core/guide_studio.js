// Extra exercises are keyed to existing lesson IDs. Replaying a lab never
// changes saved answers, the actual project, audio devices or downloads.
export const studioLabs = {
  library: {
    title: '从零开始 · 第一份统一工程',
    route: 'views?tab=edit',
    steps: [
      '先保存手头的工程。在首页或工作台点「新建工程」，命名为「晨光练习」。从第一条空白 MIDI 轨开始，在卷帘里依次画出 C4、E4、G4，每个音占一拍。',
      '在工程栏点「鼓组轨」，给第一拍加一个底鼓。点「空白伴奏轨」保留位置，等有伴奏文件后再点「添加音频」。可再加普通 MIDI 轨写低音。',
      '点「保存工程」，另存一份 .fufumidi。关闭后用「打开工程」重新读入，核对音符、鼓组和空白轨。只想分享演奏事件时再导出 MIDI。',
    ],
    task: '选出需要的三类轨道，分别放可编辑的旋律、鼓点和待补的伴奏。',
    choices: ['MIDI 轨', '歌声轨', '鼓组轨', '空白伴奏轨'],
    target: [0, 2, 3],
    feedback: '歌声轨留给声库。普通旋律和鼓点用 MIDI 事件，伴奏轨可以先留空。',
  },
  edit: {
    title: '录一条节奏素材',
    route: 'views?tab=edit',
    steps: [
      '在已保存的练习工程中新建「空白音频轨」。戴好耳机，点「录音」并选对输入设备。确认周围没有需要保密的谈话。',
      '点「开始录音」，拍两声手，留一点尾音再点「停止录音」。先复听，确认没有削波和明显底噪。',
      '点「保存录音并入轨」，使用新文件名，再保存工程。若没有设备，用「添加音频」选择自己有权使用的短素材。',
    ],
    task: '选出同时保留录音和可继续编辑的工程所需的两次保存。',
    choices: ['导出 MIDI', '保存录音并入轨', '保存工程'],
    target: [1, 2],
    feedback: 'MIDI 文件只保留音乐事件。先让录音落到对应音轨，再保存工程状态。',
  },
  arrange: {
    title: '音 MAD · 用一段拍手声编八步节奏',
    route: 'views?tab=arrange',
    steps: [
      '在「编排」点「音 MAD 采样」，选择已绑定文件的音频轨或伴奏轨。拖选含两次拍手的波形，先试「按起音切分」。单击选区可手动补切点。',
      '按打击垫标出的字母键试听。选一个干净的切片，依次点击第 1、4、5、7 步。填错时再点一次清空，右键选步可调音。重新拖选或自动切分会重排步进。',
      '打开步进提示音检查节奏，确定起始拍。点「另存 WAV 并加入新轨」，用新名字保存。独奏新轨并检查前导静音，最后保存工程。',
    ],
    task: '点亮第 1、4、5、7 步，其余留空。再点一次可取消。',
    choices: ['1', '2', '3', '4', '5', '6', '7', '8'],
    target: [0, 3, 4, 6],
    feedback: '第 4、5 步形成连击。提示音只在试听时出现，写入 WAV 时保留起始拍的位置。',
  },
  singer: {
    title: '旋律送入歌声轨 · 检查声库',
    route: 'resources?tab=model&m=ds',
    steps: [
      '在「资源 → 模型管理 → 调教」按来源和状态查找 DiffSinger 声库，核对许可，安装所需组件并点「试听」。通用声码器会尝试匹配音频参数，自带声码器优先。',
      '回到工作台选择单声部旋律，点「复制到新歌声轨」。已有这条旋律时无须在资源页重复新建歌声轨。选择刚试听的歌手，逐字填入歌词。',
      '先渲染一句。需要伴奏时可勾选「混入工程 MIDI」，对照歌声起点，留意旋律是否被重复播放。修改原旋律后复核歌声轨，复制出的音符独立编辑。',
    ],
    task: '没有人声录音，想让授权的 DiffSinger 歌手唱出一句新旋律。选出所需输入。',
    choices: ['旋律与歌词', 'RVC 模型', 'DiffSinger 声库与匹配的声码器', 'Worldline v11 谐波分离模型'],
    target: [0, 2],
    feedback: 'Worldline v11 用于 OpenUtau。它的模型缺失时可在调教模型卡片点「修复模型」，修复后再启用。',
  },
  pitch: {
    title: '乐句试听和整轨交付',
    route: 'transcode?tab=singer',
    steps: [
      '在同一首工程里先完整渲染一次。记下需要修正的两个字，听清前一字的收尾和后一字的起音。',
      '只改一个长音的音高或颤音，先试听该句及相邻音，确认没有断口。局部试听方便比较细节，整轨成品仍需重新生成。',
      '检查歌手、速度和声码器后再整轨渲染。对比修改前后，确认伴奏同步、尾音完整，再导出所需文件。',
    ],
    task: '修改第二句后，哪些动作可以帮助发现接缝并交付最新版本？',
    choices: ['试听相邻音', '直接交付改动前的成品', '重新渲染并复核整轨'],
    target: [0, 2],
    feedback: '先检查局部衔接，再听整轨。更换歌手、速度、模型后，尤其要复核整段。',
  },
  cover: {
    title: '翻唱前的素材与授权检查',
    route: 'resources?tab=model&m=rvc',
    steps: [
      '在「资源 → 模型管理 → 调教 → RVC 模型」导入已获许可的音色。确认录音和音色都允许变声处理，并记录对公开发布的限制。',
      '回到翻唱页选人声和对应模型。先生成短试听，逐一比较原唱、转换后的干声和混音。若资源是歌声合成声库，改到调教页使用。',
      '完整生成后在「整曲」与「试听片段」间核对，确认当前成品的时长。保存翻唱草稿，另外保留输入素材与输出 WAV。',
    ],
    task: '选出适合一段已获变声许可的干声进行 RVC 翻唱的素材。',
    choices: ['授权干声', '只许可歌声合成的声库', '获准用于该作品的 RVC 音色'],
    target: [0, 2],
    feedback: 'Ria 的作者明确限制 RVC、SVC 等变声处理。声库和音色的使用范围要分别核对。',
  },
};

export function matchesLab(lab, picks) {
  return !!lab && lab.target.length === picks.length && lab.target.every(i => picks.includes(i));
}

// Search the shortcut labels as actually shown, including changes made in Settings.
export function lessonMatches(lesson, stage, query, keys) {
  const normalize = s => s.normalize('NFKC').toLowerCase().trim();
  const term = normalize(query);
  if (!term) return true;
  const lab = studioLabs[lesson.id];
  const labels = [lesson.title, lesson.where, lesson.caption, lesson.help, lesson.check,
    lesson.question, stage, ...lesson.steps.map(step => explainShortcut(step, keys)),
    lab?.title, ...(lab?.steps || []), lab?.task];
  return normalize(labels.join(' ')).includes(term);
}

export function explainShortcut(text, keys) {
  const resume = keys.guide ? '按 ' + keys.guide + ' 回到这节课。' : '点击帮助返回本课。';
  const reopen = keys.tabReopen ? '也可按 ' + keys.tabReopen + '。' : '。';
  return text.replace('按 F1 回到这节课。', resume)
    .replace('，默认也可按 Ctrl+Shift+T。', keys.tabReopen ? '，' + reopen : reopen);
}
