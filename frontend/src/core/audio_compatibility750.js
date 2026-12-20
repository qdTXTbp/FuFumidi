// This is the capability of the application UI, not a list of formats that an
// external host might support. A protocol parser alone does not imply device I/O.
export const platforms = ['Windows', 'macOS', 'Linux'];
export const states = {
  supported: '支持',
  offline: '仅离线',
  external: '需外部工具',
  unsupported: '不支持',
};

export const audioFormats = [
  {
    name: 'VST3 · FX',
    state: 'offline', macOS: 'external', Linux: 'external',
    note: '仅支持可信的单文件 .vst3 效果器。可处理 WAV 或加入导出效果链，不支持实时监听、目录包或虚拟乐器。',
    action: 'wav', secondary: 'edit', host: true,
  },
  {
    name: 'VST3 · Instrument / VSTi',
    state: 'external',
    note: '先导出 MIDI，在外部宿主选择乐器和预设。按工程起点导出 WAV，再添加到空白音频轨。',
    action: 'midi', secondary: 'edit',
  },
  {
    name: 'CLAP',
    state: 'external',
    note: '应用不加载 .clap。乐器用 MIDI 驱动，效果器用 WAV 处理，在兼容宿主导出音频。',
    action: 'midi', secondary: 'wav',
  },
  {
    name: 'AU / AUv3',
    state: 'unsupported', macOS: 'external',
    note: '没有内置 Audio Unit 宿主。通过兼容的 Apple 设备和宿主渲染，再导入 WAV。',
    action: 'edit', secondary: 'midi',
  },
  {
    name: 'AAX',
    state: 'external', Linux: 'unsupported',
    note: '在兼容的 Pro Tools 环境处理 MIDI 或 WAV，导出对齐的音频分轨。插件预设留在原工程。',
    action: 'wav', secondary: 'midi',
  },
  {
    name: 'LV2',
    state: 'external',
    note: '请在支持 LV2 的外部宿主处理分轨，保持采样率和起始位置一致，再导入工程。',
    action: 'wav', secondary: 'edit',
  },
  {
    name: 'MIDI 2.0 / UMP',
    state: 'unsupported',
    note: '内部协议处理不等于设备支持。没有原生 UMP 端口或无损 MIDI 2.0 交换。请先转换为传统 MIDI，另存音频保留表现细节。',
    action: 'midi', secondary: 'wav',
  },
  {
    name: 'MIDI · .mid',
    state: 'supported',
    note: '编辑器可另行导出 MIDI。音符和控制事件不包含采样、录音或音源，换设备后需重新选音色。',
    action: 'midi', secondary: 'sf',
  },
  {
    name: 'MPE',
    state: 'supported',
    note: '音符检查器可调整单音弯音，使用内置合成器复听。此处不承诺硬件 MPE 输出或逐音控制完整往返。',
    action: 'midi',
  },
  {
    name: 'SoundFont · SF2 / SF3',
    state: 'supported',
    note: '在音色工坊导入并试听，优先选择 SF2。SF3 需要转换，注意解压后的文件大小。',
    action: 'sf', secondary: 'sources',
  },
  {
    name: 'UTAU / DiffSinger',
    state: 'offline',
    note: '旋律和歌词驱动歌手。UTAU 需要匹配的声库与渲染器，DiffSinger 需要声学模型、时长模型和兼容声码器。',
    action: 'singer', secondary: 'voices',
  },
  {
    name: 'RVC',
    state: 'offline',
    note: '使用获准变声的干声和可信任的 RVC 权重。先检查模型和运行环境，再制作短试听。',
    action: 'cover', secondary: 'rvc',
  },
  {
    name: 'DDSP-SVC',
    state: 'external',
    note: '可识别部分 DDSP 目录，不能在这里推理。请在对应引擎中使用配套配置与权重，再把生成的 WAV 加入工程。',
    action: 'edit', secondary: 'cover',
  },
  {
    name: 'so-vits-svc',
    state: 'external',
    note: '没有内置推理入口。请使用与模型版本匹配的外部工具处理获准使用的人声。不要把 .pth 当作通用 RVC 权重。',
    action: 'edit', secondary: 'cover',
  },
  {
    name: 'DAWproject',
    state: 'offline',
    note: '仅导出音符轨、初始速度和拍号等信息。插件、音频、后续变速及混音状态需另存。接收端请复核轨道和时间线。',
    action: 'daw', secondary: 'wav',
  },
  {
    name: 'WAV',
    state: 'supported',
    note: '在转换页导出音频，或在工作台新建空白音频轨并添加 WAV。交换分轨时统一起点，避免每轨单独裁掉静音。',
    action: 'wav', secondary: 'edit',
  },
  {
    name: 'FuFumidi · .fufumidi',
    state: 'supported',
    note: '用保存工程保留可编辑版本。迁移时保留原始素材、声库和模型清单，再用打开工程复核资源。',
    action: 'edit',
  },
];

export function platformState(item, platform) {
  return item[platform] || item.state;
}
