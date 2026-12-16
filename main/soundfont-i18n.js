'use strict';
// 音色工坊本地化文案。源文案仍在 soundfonts.js 的简体中文 name/desc/category，
// 本表只补 en / ja / zh-Hant；品牌专有名保留原写法。
// 所有 REGISTRY id 必须在这里有一条记录（frontend/tests/soundfont-i18n.test.js 守门）。
const I18N = {
  generaluser_gs: {
    en: { name: 'GeneralUser GS', desc: 'Balanced General MIDI sound set. Small, highly compatible, and a good everyday choice for most MIDI files.', category: 'General MIDI' },
    ja: { name: 'GeneralUser GS', desc: 'バランスの良い General MIDI 音源。軽量で互換性が高く、ほとんどの MIDI の日常的な再生に向いています。', category: 'General MIDI' },
    'zh-Hant': { name: 'GeneralUser GS', desc: '均衡通用的 General MIDI 音色，體積小巧、相容性極佳，適合絕大多數 MIDI 的日常聆聽與試聽。', category: '通用音色庫' }
  },
  fluidr3: {
    en: { name: 'FluidR3_GM', desc: 'Classic Fluid R3 General MIDI set with rich dynamics and broad instrument coverage; a free default in many music tools.', category: 'General MIDI' },
    ja: { name: 'FluidR3_GM', desc: '定番の Fluid R3 General MIDI 音源。ダイナミクスが豊かで楽器の幅が広く、多くの音楽ソフトで使われている無料音源です。', category: 'General MIDI' },
    'zh-Hant': { name: 'FluidR3_GM', desc: '經典 Fluid R3 通用音色，動態豐滿、樂器範圍廣，是許多音樂軟體預設使用的免費音色。', category: '通用音色庫' }
  },
  mscore_general: {
    en: { name: 'MuseScore General', desc: 'MuseScore\'s official General MIDI set (MIT): full woodwinds, brass, strings, percussion, harp and bells; strong for orchestral scores, about 38 MB as SF3.', category: 'General MIDI' },
    ja: { name: 'MuseScore General', desc: 'MuseScore 公式の General MIDI 音源（MIT）。木管・金管・弦・打楽器・ハープ・鐘が揃い、オーケストラ譜の再現に強く、SF3 で約 38MB です。', category: 'General MIDI' },
    'zh-Hant': { name: 'MuseScore General', desc: 'MuseScore 官方預設通用音色（MIT）：木管、銅管、弦樂、打擊、豎琴、鐘琴與管鐘齊全，管弦總譜還原度高，SF3 壓縮僅約 38MB。', category: '通用音色庫' }
  },
  allvoice: {
    en: { name: 'Allvoice (ToH base · most complete)', desc: 'A large combined library built on Timbres of Heaven (XGM) 4.00: 517 presets and 4,164 samples (about 480 MB), with full GM/XG coverage and detailed orchestral ensembles.', category: 'General MIDI' },
    ja: { name: 'Allvoice（ToH ベース・最大構成）', desc: 'Timbres of Heaven (XGM) 4.00 を土台に複数のオープン音源を統合した大型音源。517 プリセット／4,164 サンプル（約 480MB）で、GM/XG とオーケストラの表現が充実しています。', category: 'General MIDI' },
    'zh-Hant': { name: 'Allvoice（ToH 基底・最全）', desc: '以 Timbres of Heaven (XGM) 4.00 為基底、再合併多個開源音色庫而成的大綜合音色庫：517 個預設、4,164 個取樣（約 480MB），完整保留 ToH 的調制器與 GM/XG 擴展音色。', category: '通用音色庫' }
  },
  sonatina: {
    en: { name: 'Sonatina Symphonic Orchestra', desc: 'A pure orchestral collection (strings, woodwinds, brass, percussion and harp, about 417 MB). The official site provides a ZIP; download, unzip and import the .sf2.', category: 'Orchestral' },
    ja: { name: 'Sonatina Symphonic Orchestra', desc: '管弦楽専用の音源集（弦・木管・金管・打楽器・ハープ、約 417MB）。公式サイトは ZIP 配布なので、展開して .sf2 を読み込んでください。', category: 'オーケストラ' },
    'zh-Hant': { name: 'Sonatina Symphonic Orchestra', desc: '純管弦樂音色合集（弦樂、木管、銅管、打擊、豎琴，約 417MB）。官方只提供 ZIP：請下載解壓後把 .sf2 用「匯入音色」加入。', category: '管弦樂' }
  },
  arachno: {
    en: { name: 'Arachno SoundFont', desc: 'A carefully tuned set with a strong game and retro character; instruments are easy to pick out, great for game music and historical MIDI.', category: 'Game / Retro' },
    ja: { name: 'Arachno SoundFont', desc: 'ゲーム・レトロ色の強い調整済み音源。楽器の輪郭がはっきりしており、ゲーム音楽や往年の MIDI の再生に向いています。', category: 'ゲーム／レトロ' },
    'zh-Hant': { name: 'Arachno SoundFont', desc: '遊戲／懷舊風格濃厚的精調音色，樂器辨識度極高，適合遊戲音樂和歷史 MIDI 的還原試聽。', category: '遊戲／懷舊' }
  },
  timbres: {
    en: { name: 'Timbres of Heaven', desc: 'A high-quality GM/XGM library (about 370 MB) with natural, listenable instruments. The author\'s licence does not allow automatic download; get it from the official site and import it.', category: 'General MIDI' },
    ja: { name: 'Timbres of Heaven', desc: '高品質な GM/XGM 音源（約 370MB）。楽器の響きが自然で聴きやすい一方、作者の許諾条件により自動ダウンロードはできません。公式サイトから取得して読み込んでください。', category: 'General MIDI' },
    'zh-Hant': { name: 'Timbres of Heaven', desc: '高品質全能 GM/XGM 音色庫（約 370MB），樂器還原自然耐聽。受作者許可條款限制不提供自動下載，請前往官網下載解壓後匯入。', category: '通用音色庫' }
  },
  sgm_v2_part1: {
    en: { name: 'SGM-V2.01 (Part 1)', desc: 'High-quality multi-sample GM, part 1: pianos, organs, guitars and other programs 0–30.', category: 'General MIDI' },
    ja: { name: 'SGM-V2.01（Part 1）', desc: '高品質マルチサンプル GM の第 1 部。ピアノ、オルガン、ギターなど Program 0–30 を収録。', category: 'General MIDI' },
    'zh-Hant': { name: 'SGM-V2.01（Part 1）', desc: '高品質多取樣 GM 音色之一：含鋼琴、風琴、吉他等前 31 號樂器（Program 0–30）。', category: '通用音色庫' }
  },
  sgm_v2_part2: {
    en: { name: 'SGM-V2.01 (Part 2)', desc: 'High-quality multi-sample GM, part 2: basses, strings, brass and woodwinds, programs 31–79.', category: 'General MIDI' },
    ja: { name: 'SGM-V2.01（Part 2）', desc: '高品質マルチサンプル GM の第 2 部。ベース、弦、金管、木管など Program 31–79 を収録。', category: 'General MIDI' },
    'zh-Hant': { name: 'SGM-V2.01（Part 2）', desc: '高品質多取樣 GM 音色之一：含貝斯、弦樂、銅管、木管等中段樂器（Program 31–79）。', category: '通用音色庫' }
  },
  sgm_v2_part3: {
    en: { name: 'SGM-V2.01 (Part 3)', desc: 'High-quality multi-sample GM, part 3: synth leads/pads, sound effects and all drum kits, programs 80–127.', category: 'General MIDI' },
    ja: { name: 'SGM-V2.01（Part 3）', desc: '高品質マルチサンプル GM の第 3 部。シンセ音色、効果音、全ドラムキット（Program 80–127）を収録。', category: 'General MIDI' },
    'zh-Hant': { name: 'SGM-V2.01（Part 3）', desc: '高品質多取樣 GM 音色之一：含合成音色、SFX 與全部鼓組（Program 80–127 + 鼓）。', category: '通用音色庫' }
  },
  aspirin_dx: {
    en: { name: 'Aspirin-DX Soundbank', desc: 'An FM-synth-flavoured GM bank (Fairytale Edition, libre remake); especially good for retro electronic and synth timbres.', category: 'Synth / Electronic' },
    ja: { name: 'Aspirin-DX Soundbank', desc: 'FM シンセ系の GM 音源（Fairytale Edition、libre リメイク）。レトロな電子音やシンセ音色が得意です。', category: 'シンセ／電子音' },
    'zh-Hant': { name: 'Aspirin-DX Soundbank', desc: 'FM 合成器風格的 GM 音色庫（Fairytale Edition，libre 重製版），復古電子樂與合成器音色出色。', category: '合成與電子' }
  },
  salamander: {
    en: { name: 'Salamander Grand Piano', desc: 'A multi-velocity Yamaha C5 grand piano (16 layers reduced to 6, 48 kHz samples untouched), designed for piano pieces.', category: 'Single instrument' },
    ja: { name: 'Salamander Grand Piano', desc: 'Yamaha C5 の多重ベロシティ・グランドピアノ（16 層を 6 層に整理、48kHz サンプルは未加工）。ピアノ曲向けです。', category: '単一楽器' },
    'zh-Hant': { name: 'Salamander Grand Piano', desc: '單件三角鋼琴多力度取樣音色（Yamaha C5，原始 16 力度層精簡為 6 層，48kHz 取樣未改動），專為鋼琴曲目設計。', category: '單音色強化' }
  },
  fluidr3_mono: {
    en: { name: 'FluidR3 Mono GM', desc: 'Complete 128 GM programs plus drums in mono; balanced and natural, about 14 MB as SF3 and quick to load.', category: 'General MIDI' },
    ja: { name: 'FluidR3 Mono GM', desc: '128 音色とドラムを揃えたモノラル GM。バランスが良く自然な響きで、SF3 約 14MB と軽快に読み込めます。', category: 'General MIDI' },
    'zh-Hant': { name: 'FluidR3 Mono GM', desc: '完整 128 音色與鼓組，音色均衡自然，日常聆聽首選；單聲道 SF3 體積僅約 14MB，載入很快。', category: '通用音色庫' }
  },
  fm_gm_mini: {
    en: { name: 'FM/GM Compact', desc: 'Complete GM with an FM-synth character and a retro game-console feel; supports GS/XG/GM2 aliases.', category: 'Synth / Electronic' },
    ja: { name: 'FM/GM コンパクト', desc: '完全な GM を FM シンセの質感で収録。レトロゲーム機のような聴感で、GS/XG/GM2 の別名にも対応します。', category: 'シンセ／電子音' },
    'zh-Hant': { name: 'FM/GM 精簡版', desc: '完整 GM，FM 合成味道，復古遊戲機聽感，相容 GS/XG/GM2 別名。', category: '合成與電子' }
  },
  giga_fm_gm: {
    en: { name: 'GIGA FM GM', desc: 'Complete GM with a stronger FM-synth character and a retro game-console feel.', category: 'Synth / Electronic' },
    ja: { name: 'GIGA FM GM', desc: '完全な GM を、より強めの FM シンセ感とレトロゲーム機の聴感で収録。', category: 'シンセ／電子音' },
    'zh-Hant': { name: 'GIGA FM GM', desc: '完整 GM，FM 合成味道更重，復古遊戲機聽感。', category: '合成與電子' }
  },
  yamaha_grand: {
    en: { name: 'Yamaha C5 Grand', desc: 'A focused piano patch; a good first choice for piano pieces.', category: 'Single instrument' },
    ja: { name: 'Yamaha C5 Grand', desc: 'ピアノを強化した単一音色。ピアノ曲の第一候補です。', category: '単一楽器' },
    'zh-Hant': { name: 'Yamaha C5 三角鋼琴', desc: '單獨強化的鋼琴音色，彈鋼琴曲首選。', category: '單音色強化' }
  },
  galaxy_ep: {
    en: { name: 'Galaxy Electric Piano', desc: 'An electric-piano collection for pop and jazz.', category: 'Single instrument' },
    ja: { name: 'Galaxy Electric Piano', desc: 'ポップスやジャズ向けのエレクトリックピアノ集。', category: '単一楽器' },
    'zh-Hant': { name: 'Galaxy 電鋼琴', desc: '電鋼琴合集，適合流行與爵士。', category: '單音色強化' }
  },
  supersaw: {
    en: { name: 'Supersaw Synth', desc: '60 sawtooth-based synth sounds for electronic dance music.', category: 'Synth / Electronic' },
    ja: { name: 'Supersaw Synth', desc: '電子ダンス向けのノコギリ波系シンセ音色を 60 種収録。', category: 'シンセ／電子音' },
    'zh-Hant': { name: 'Supersaw 合成音色', desc: '60 個鋸齒波音色，電子舞曲風格。', category: '合成與電子' }
  },
  florestan: {
    en: { name: 'Florestan Light GM', desc: 'A minimal GM subset of about 0.5 MB; downloads and loads instantly, ideal for quick auditions.', category: 'Lightweight' },
    ja: { name: 'Florestan Light GM', desc: '約 0.5MB の最小限 GM サブセット。すぐにダウンロード・読み込みでき、手早い試聴に最適です。', category: '軽量' },
    'zh-Hant': { name: 'Florestan 輕量 GM', desc: '約 0.5MB 的極簡 GM 子集，秒下秒載入，適合快速試聽。', category: '輕量音色庫' }
  },
  vintage_dreams: {
    en: { name: 'Vintage Dreams Waves', desc: 'About 0.3 MB of retro synth waveforms with a nostalgic electronic character.', category: 'Lightweight' },
    ja: { name: 'Vintage Dreams Waves', desc: '約 0.3MB のレトロなシンセ波形。懐かしい電子音の質感があります。', category: '軽量' },
    'zh-Hant': { name: 'Vintage Dreams Waves', desc: '約 0.3MB 的復古合成波形，懷舊電子音色。', category: '輕量音色庫' }
  }
};
module.exports = { SOUNDFONT_I18N: I18N };
