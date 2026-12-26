import {t} from '../i18n.js';

export function explanation(key){
  return ({
    invalidProject:t('工程结构异常，请从有效备份重新导入。'),
    projectChanged:t('工程已在其他窗口更新，请重新打开后再编辑。'),
    projectStorage:t('写入失败，已保留原版本。请检查存储空间后重试。'),
    missing:t('找不到素材。请在素材关系中重新定位原文件。'),
    checksum:t('文件与记录的校验值不一致。请选择原件或另一份备份。'),
    tooLarge:t('超过本地处理上限。请缩短选段或拆分素材。'),
    midiRequired:t('请先选择 MIDI 曲目。'),
    locked:t('该音符或轨道已锁定，请先解锁。'),
    smpte:t('固定帧率的 MIDI 不支持拖动拍点。'),
    noHistory:t('已到达当前分支的边界。'),
    incompatible:t('时间基准或轨道不兼容，请检查所选版本。'),
    range:t('请检查选段或数值范围。'),
    fewNotes:t('当前范围没有足够的音符，请扩大选段或切换声部。'),
    tooManyBars:t('一次最多分析 8192 小节。请拆分长谱。'),
    clipRange:t('复核需选取原音频内不超过 180 秒、96 MiB 的片段。'),
    invalidClip:t('无法解码该片段，请先转为 WAV。'),
    channels:t('没有可用的 MIDI 通道。请减少编配声部。'),
    chord:t('请输入和弦名或调性，例如 Am、Cmaj7、G7。'),
    tempoRange:t('拍点不能交叉。请将速度保持在 10 至 480 BPM。'),
    model:t('无法完成复核。请检查本地模型或切换引擎。'),
    noNotes:t('选段内没有可演奏的音符'),
    noPitched:t('乐谱需要旋律声部。请取消乐谱格式或更换选段。'),
    selectFormat:t('请选择至少一种成品格式。'),
    stemsLimit:t('一次最多导出 128 条分轨。请先静音部分轨道。'),
    alignment:t('音频长度或分轨起点不一致，已停止导出。'),
    flacDepth:t('FLAC 仅支持 16 或 24 位。请选择相应位深。'),
    frames:t('视频帧数异常或超过 18 万帧。请缩短选段或降低帧率。'),
    pages:t('乐谱排版中断。请缩短选段后重试。'),
    codec:t('编码或回读失败，请检查剩余空间及编码器。'),
    noEncoder:t('找不到内置编码器。请使用完整安装包修复。'),
    daw:t('DAWproject 回读不一致，已停止导出'),
    permission:t('请先核对素材授权及署名。'),
    ENOSPC:t('可用磁盘空间不足，请选择其他目录。'),
    folder:t('输出目录已变化，请重新选择。'),
    changed:t('输出目录中出现未列出的文件，请重新导出。'),
    busy:t('已有任务在运行，请稍后重试。'),
    canceled:t('已取消'),
  })[key]||String(key||'');
}
export function labels(){
  return {
    review:t('音符复核'),tempo:t('速度地图'),arrange:t('和声与编配'),expression:t('演奏表达'),versions:t('版本对照'),
    assets:t('素材关系'),publish:t('作品发布'),recipes:t('批处理配方'),
    overlap:t('同音重叠'),repeat:t('重复起音'),short:t('短音'),offGrid:t('节奏偏差'),low:t('低可信度'),gap:t('疑似漏音'),
    key:t('调性'),chord:t('和弦'),phrase:t('乐句'),section:t('段落'),
    bass:t('低音'),arp:t('琶音'),chords:t('和声'),drums:t('鼓组'),
    chamber:t('室内乐'),acoustic:t('原声'),electric:t('电子'),
    velocity:t('力度'),humanize:t('人性化'),bend:t('弯音'),vibrato:t('颤音'),slide:t('滑音'),pressure:t('通道触后'),
    modulation:t('调制'),pedal:t('延音踏板'),volume:t('音量'),pan:t('声像'),
    add:t('新增'),delete:t('删除'),change:t('修改'),cc:t('控制器'),track:t('音轨'),event:t('事件'),meter:t('拍号'),marker:t('标记'),
    midi:t('音高'),start:t('起点'),end:t('终点'),vel:t('力度'),ch:t('通道'),staff:t('谱表'),locked:t('已锁定'),
    audio:t('音频'),video:t('视频'),score:t('乐谱'),export:t('成品'),chart:t('音游谱面'),theme:t('谱面主题'),input:t('输入文件'),
    output:t('输出文件'),source:t('原声'),both:t('叠合'),unknown:t('未提供'),
  };
}
export const seconds=sec=>{
  const n=Math.max(0,Math.round(sec*100));
  return Math.floor(n/6000)+':'+String(Math.floor(n/100)%60).padStart(2,'0')+'.'+String(n%100).padStart(2,'0');
};
