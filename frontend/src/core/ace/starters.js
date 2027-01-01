// 官方 ACE Music Studio 的「起手式」灵感词（人声 / 器乐 / 实验三组）。
// 模型偏好「配器 + 律动 + 空间 + 一条制作备注 + 速度」的写法；这里按中文界面整理，
// 点选后直接填入作曲台的风格描述（有歌词的一并带入）。

export const STARTERS = [
  /* 人声 */
  {
    id: 'jazz-vocal', title: '国语爵士', group: 'vocal',
    caption: '小编制爵士，钢琴加贝斯加刷鼓，女声气声靠近话筒，swing 摇摆，96 BPM，模拟磁带底噪',
    lyrics: '[Verse]\n雨停在这条街的尽头\n你没带伞 我也没说走\n\n[Chorus]\n再坐一会儿吧\n反正天还没亮透',
  },
  {
    id: 'folksong', title: '城市民谣', group: 'vocal',
    caption: '木吉他指弹，口琴间奏，男声中低音区轻唱，中速 4/4，像在公路上循环开夜车',
    lyrics: '[Verse]\n路灯一盏一盏往后退\n后备箱装着没说完的话\n\n[Chorus]\n再开一段就到家\n再开一段就不想了',
  },
  {
    id: 'bedroom', title: '卧室流行', group: 'vocal',
    caption: '轻柔合成器铺底，贴耳的人声，80 BPM，温暖饱和，副歌加一层和声',
    lyrics: '[Verse]\n窗帘没拉严 光漏进来\n\n[Chorus]\n就这样躺着 也不错',
  },
  {
    id: 'rap', title: '中文说唱', group: 'vocal',
    caption: '中文说唱，808 低音与军鼓三连音 flow，采样切碎的钢琴，140 BPM，人声压实不加混响',
    lyrics: '[Verse]\n凌晨三点的键盘还在响\n屏幕的光比天亮得早\n\n[Hook]\n先做完这一版\n再谈什么体面',
  },
  {
    id: 'opera-electronic', title: '戏曲电子', group: 'vocal',
    caption: '京剧韵白与电子节拍碰撞，京剧小锣与 808 交错，女声戏腔在高音区拉长，130 BPM',
    lyrics: '[Verse]\n一抬眼 是满城灯火\n\n[Chorus]\n唱到声断 才算唱过',
  },
  {
    id: 'ballad-duet', title: '男女对唱', group: 'vocal',
    caption: '钢琴与弦乐驱动的抒情对唱，男声第一段主歌，女声接副歌，最后一段双声部叠唱，68 BPM',
    lyrics: '[Verse 1 - Male]\n你说过会等这场雨停\n\n[Verse 2 - Female]\n雨停了 你却没在门口\n\n[Chorus - Duet]\n我们都学会了不回头',
  },
  /* 器乐 */
  {
    id: 'jazz', title: '深夜爵士', group: 'instrumental',
    caption: '温暖爵士钢琴三重奏，刷鼓，慢速贝斯线条，小场地混响，92 BPM，钢琴有即兴留白',
  },
  {
    id: 'lofi', title: 'Lo-fi 夜行', group: 'instrumental',
    caption: '低保真嘻哈节拍，黑胶噪点与磁带抖动，慵懒电钢琴和弦，鼓组松，75 BPM',
  },
  {
    id: 'postrock', title: '后摇堆叠', group: 'instrumental',
    caption: '缓慢渐强的后摇滚，延迟吉他分解和弦，弦乐铺底，鼓从军鼓滚奏推到全奏，纯器乐',
  },
  {
    id: 'piano-solo', title: '钢琴独白', group: 'instrumental',
    caption: '一架钢琴的独白，极简动机反复变形，踏板留长延音，自由速度，录音室近场拾音',
  },
  {
    id: 'baroque', title: '弦乐对位', group: 'instrumental',
    caption: '巴洛克风格弦乐四重奏，三声部严格对位，羽管键琴数字低音，中速庄严，小调',
  },
  {
    id: 'film-score', title: '电影配乐', group: 'instrumental',
    caption: '电影配乐，低频弦乐持续音打底，定音鼓渐入，铜管在 1 分钟后进入，宽广混响，悲壮',
  },
  {
    id: 'game', title: '游戏配乐', group: 'instrumental',
    caption: '8-bit 芯片音色与真实弦乐混合，冒险感，8 小节循环结构，明亮大调',
  },
  {
    id: 'bossa-tronica', title: 'Bossa 电子', group: 'instrumental',
    caption: '尼龙弦吉他 bossa nova 节奏型，配上侧链压缩的合成器 pad 与轻电子鼓，104 BPM，慵懒午后',
  },
  /* 实验 */
  {
    id: 'guofeng', title: '国风电子', group: 'experiment',
    caption: '古筝与合成器交织，五声音阶旋律，渐进式电子鼓点，空灵女声吟唱，留白多',
  },
  {
    id: 'garage', title: '车库摇滚', group: 'experiment',
    caption: '车库摇滚，失真吉他墙，快速鼓点，副歌大合唱，156 BPM，录音粗糙一点更好',
    lyrics: '[Verse]\n音箱开到会破音\n\n[Chorus]\n反正明天还要上班 今晚先不算',
  },
  {
    id: 'soul', title: '复古灵魂', group: 'experiment',
    caption: '70 年代灵魂乐，铜管组短促切分，电风琴，福音式和声，104 BPM，模拟录音质感',
  },
  {
    id: 'odd-meter', title: '5/4 怪拍', group: 'experiment',
    caption: '5/4 拍的数学摇滚，干净的电吉他点弦，紧实的鼓组强调切分，贝斯跟着鼓走，148 BPM',
  },
  {
    id: 'industrial', title: '工业噪音', group: 'experiment',
    caption: '工业噪音，金属敲击采样当鼓，失谐的合成器长音，无调性，缓慢压迫感，无明显旋律',
  },
  {
    id: 'bait-switch', title: '反差陷阱', group: 'experiment',
    caption: '前 60 秒是只有八音盒与呼吸声的摇篮曲，第 60 秒突然切进失真吉他墙与双踩鼓，情绪对撞',
  },
  {
    id: 'hook-30s', title: '30 秒钩子', group: 'experiment',
    caption: '只做副歌钩子的 30 秒片段，抓耳的四句旋律，合成器 pluck 与拍手，122 BPM，适合短视频',
    lyrics: '[Chorus]\n数到三就往前跑\n别回头看影子',
  },
];

export function startersFrom(offset, count = 3) {
  const n = STARTERS.length;
  const start = ((offset % n) + n) % n;
  return [...STARTERS.slice(start), ...STARTERS.slice(0, start)].slice(0, count);
}
