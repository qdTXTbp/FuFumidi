// Landing pages only. No external request until the user opens an author page.
// Keep original headings so the matching SF2 row is easy to find.
function sf(name, page, size, family) {
  return { kind: 'sf', name, author: 'FreePats', format: 'SF2', family, size,
    url: 'https://freepats.zenvoid.org/' + page + '.html' };
}

export const audioSources = [
  sf('FreePats General MIDI set', 'SoundSets/general-midi', '227 MiB', '综合音色'),
  sf('FreePats General MIDI percussion set', 'SoundSets/general-midi', '15 MiB', '打击乐'),
  sf('Upright Piano KW', 'Piano/acoustic-grand-piano', '5.8 / 6 / 27 MiB', '钢琴'),
  sf('YDP Grand Piano', 'Piano/acoustic-grand-piano', '36 MiB', '钢琴'),
  sf('Spanish classical guitar', 'Guitar/acoustic-guitar', '9.5 MiB', '原声吉他'),
  sf('FSS Steel-String Acoustic Guitar', 'Guitar/steel-acoustic-guitar', '2.7 / 12 MiB', '原声吉他'),
  sf('FSBS Electric Guitar Clean #1', 'ElectricGuitar/clean-electric-guitar', '6.3 / 129 MiB', '电吉他'),
  sf('FSBS Electric Guitar Clean #2 (Jazz)', 'ElectricGuitar/clean-electric-guitar', '5 / 66 MiB', '电吉他'),
  sf('FSBS Electric Guitar Direct', 'ElectricGuitar/clean-electric-guitar', '60 MiB', '电吉他'),
  sf('FSBS Electric Guitar Distorted #1', 'ElectricGuitar/distorted-electric-guitar', '317 MiB', '电吉他'),
  sf('FSBS Electric Guitar Distorted #2', 'ElectricGuitar/distorted-electric-guitar', '121 MiB', '电吉他'),
  sf('Church Organ Emulation', 'Organ/pipe-organ', '13 MiB', '管风琴'),
  sf('Drawbar organ emulation', 'Organ/electric-organ', '5.8 MiB', '电风琴'),
  sf('Percussive organ emulation', 'Organ/electric-organ', '12 MiB', '电风琴'),
  sf('Rock organ emulation', 'Organ/electric-organ', '12 MiB', '电风琴'),
  {
    kind: 'utau', name: 'つくよみちゃん UTAU', author: 'Rei Yumesaki', format: 'UTAU · ZIP', family: '日语声库',
    note: '选择官方 UTAU 音源压缩包。请按用途核对署名和发布要求。',
    url: 'https://tyc.rei-yumesaki.net/material/utau/',
  },
  {
    kind: 'ds', name: '琅 · DiffSinger_lang.zip', author: 'Bai_Shuo', format: 'DiffSinger · ZIP', family: '普通话与日语',
    note: '选择 DiffSinger_lang.zip。请阅读包内 LICENCES-zh-250112-NC-NS.txt，安装后检查兼容性。',
    url: 'https://github.com/BaiShuoQwQ/DiffSinger_VoiceBanks_release/releases/tag/lang_V1.0',
  },
  {
    kind: 'vocoder', name: 'PC-NSF-HiFiGAN · 2025.02', author: 'OpenVPI', format: 'DiffSinger · OUDEP', family: '声码器',
    note: '选择 .oudep 组件。适合匹配的 44.1 kHz、512 跳长、128 梅尔频带配置。声库自带声码器优先。',
    url: 'https://github.com/openvpi/vocoders/releases/tag/pc-nsf-hifigan-44.1k-hop512-128bin-2025.02',
  },
  {
    kind: 'rvc', name: 'つくよみちゃん RVC', author: 'Rei Yumesaki', format: 'RVC · PTH', family: '翻唱音色',
    note: '解压后一次选择一款音色和对应索引。须注明转换前的声音来源及官方 RVC 模型，另有用途限制。',
    url: 'https://tyc.rei-yumesaki.net/work/software/rvc/',
  },
];
