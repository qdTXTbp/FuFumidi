import { CONCERTS } from './concert.js';
// Application-owned emblems use a 24x24 grid. The music hall and user media
// are independent of themes and are never part of a theme package.

// A face uses a 100-unit diameter. A bezel is a radial repeat centred
// on the upper pole of that face. A score-line stamp is 32 units tall.
// These paths stay in application code: imported themes can choose a
// preset and adjust safe controls, never submit executable/vector data.
const motifs=[
  // 潮汐月光 · scalloped pearl, wave comb, crossing ripples
  ['M0 -50C30 -50 50 -32 50 -4Q50 14 40 22Q23 33 18 44Q0 56 -18 44Q-23 33 -40 22Q-50 14 -50 -4C-50 -32 -30 -50 0 -50Z',
    'M-35 -45Q-22 -50 -12 -55Q1 -62 11 -54Q26 -44 38 -49M-25 -47Q-12 -49 0 -53Q11 -57 20 -51M-4 -62L0 -67L4 -62',4,
    'M0 -16C-12 -7 12 7 0 16M0 -9C8 -6 -8 6 0 9','pearl',.42],
  // 星轨夜航 · compass, flared orbit, paired beacons
  ['M0 -59Q8 -44 27 -37L36 -36L39 -24Q41 -12 59 0Q41 12 39 24L36 36L27 37Q8 44 0 59Q-8 44 -27 37L-36 36L-39 24Q-41 12 -59 0Q-41 -12 -39 -24L-36 -36L-27 -37Q-8 -44 0 -59Z',
    'M-39 -47Q-19 -45 0 -67Q19 -45 39 -47M-22 -49L0 -56L22 -49M-3 -70L0 -76L3 -70',4,
    'M0 -15Q0 -4 8 0Q0 4 0 15Q0 4 -8 0Q0 -4 0 -15ZM7 -13V-10M-7 10V13','crystal',-.86],
  // 琥珀琴厅 · bevel-cut amber, architectural cornice
  ['M-4 -57H4L57 -4V4L4 57H-4L-57 4V-4Z',
    'M-31 -35L0 -67L31 -35M-17 -41L0 -58L17 -41M-5 -53L0 -48L5 -53M-6 -66L0 -72L6 -66',4,
    'M0 -16L8 -2L0 12L-8 -2ZM0 -8L4 -2L0 4L-4 -2Z','crystal',.25],
  // 樱雪来信 · five-petal bloom with notched tips
  ['M0 -45Q-20 -66 -28 -29Q-61 -27 -43 -11Q-64 4 -31 18Q-39 51 -16 39Q-8 61 6 34Q38 54 36 31Q61 19 35 2Q57 -26 35 -29Q32 -55 0 -45Z',
    'M-31 -49Q-22 -39 0 -60Q22 -39 31 -49M-14 -50Q-14 -67 0 -62Q14 -67 14 -50M0 -68V-72',5,
    'M0 -14Q19 -7 0 0Q-19 7 0 14Q7 4 0 0Q-7 -4 0 -14Z','silk',1.02],
  // 霓虹脉冲 · scan lines and capacitor strips
  ['M-51 -20L-35 -40H36L55 -21V20L35 41H-36L-51 25Z',
    'M-48 -33L-32 -49H-7M7 -49H32L48 -33M-19 -55H20M-6 -60H6M55 -19V19M61 -9V9',2,
    'M-9 -13H9M-9 -8H9M-9 -3H9M-4 5L0 10L4 5M-4 10L0 15L4 10','neon',-.12],
  // 纸上晨光 · folded corner, ink strokes
  ['M-46 -33Q-21 -51 33 -43L46 -30L41 41Q18 33 -22 47L-45 35Z',
    'M-50 -16V-46Q-23 -55 0 -51M-53 -11V-39L-42 -53M-7 -58Q-26 -60 -34 -56M5 -54H9',4,
    'M-7 -16L-7 6L0 13L7 6V-16M0 3L5 -5M0 -2L-5 -10','ink',.14],
  // 森间回响 · unfurling leaf and paired seeds
  ['M0 -60C-21 -40 -49 -32 -45 4Q-42 40 0 53Q42 40 45 4C49 -32 21 -40 0 -60Z',
    'M-42 -38Q-17 -47 0 -69Q17 -47 42 -38M-37 -41Q-29 -57 -16 -53Q-26 -39 -37 -41M37 -41Q29 -57 16 -53Q26 -39 37 -41M0 -74V-78',2,
    'M0 -16C-2 -7 16 -9 0 6Q-8 -5 0 -16ZM0 -2Q-16 0 0 16Q10 3 0 -2Z','silk',-.64],
  // 金箔之弦 · lyre ribs
  ['M-55 -8L-34 -44L0 -47L34 -44L55 -8L37 32L0 52L-37 32Z',
    'M-25 -50L0 -56L25 -50M-14 -58L0 -62L14 -58M0 -53V-43M-8 -54V-49M8 -54V-49',6,
    'M-8 -16V16M-3 -12V12M3 -12V12M8 -16V16M-10 -9H10','crystal',1.21],
  // 蝶影随拍 · paired winglets
  ['M0 -31C-48 -66 -75 -34 -43 -3Q-62 47 -21 39L0 32L21 39Q62 47 43 -3C75 -34 48 -66 0 -31Z',
    'M-54 0Q-75 -67 -20 -49L0 -41L20 -49Q75 -67 54 0M-17 -46L-4 -59M17 -46L4 -59M-57 -23L-54 -33M57 -23L54 -33',2,
    'M0 0Q-16 -21 -7 1Q-9 15 0 6Q9 15 7 1Q16 -21 0 0ZM0 -5V13','silk',-.4],
  // 眠云摇篮 · cloud curls
  ['M-40 -21Q-21 -60 13 -39Q44 -45 45 -14Q74 17 37 36Q3 43 -33 36Q-72 19 -47 -7Z',
    'M-53 -26Q-57 -45 -31 -42Q-11 -70 12 -48Q35 -60 54 -29M-24 -50Q-14 -36 -7 -49Q-6 -56 -13 -54M31 -51L38 -48',2,
    'M0 -16Q0 -9 7 -5C16 3 -1 6 3 -1M0 16Q0 9 -7 5C-16 -3 1 -6 -3 1','pearl',.23],
  // 假面返场 · stage masks and double-chevron marquee
  ['M-53 -34L0 -44L53 -34L46 13Q33 39 0 54Q-33 39 -46 13Z',
    'M-59 -16L-59 -43L-23 -50L0 -57L23 -50L59 -43L59 -16M-44 -50L-23 -57L0 -65L23 -57L44 -50M-6 -64L0 -70L6 -64',2,
    'M-8 -13L0 -6L8 -13M-8 -6L0 1L8 -6M-5 9L0 14L5 9','ink',-.27],
  // 蓝湾竖琴 · a bell drop, ribs of an arch
  ['M0 -59C-59 -18 -57 27 -23 44Q-8 50 0 45Q8 50 23 44C57 27 59 -18 0 -59Z',
    'M-43 -34Q-23 -47 0 -66Q23 -47 43 -34M-30 -40V-29M-21 -47V-35M-11 -52V-43M11 -52V-43M21 -47V-35M30 -40V-29',2,
    'M0 -15Q-15 4 0 12Q15 4 0 -15ZM0 -8V4M-10 -8V-1M10 -8V-1','pearl',.53],
  // 冰川独奏 · frozen hexagon, crystal barbs
  ['M0 -55L43 -29L49 15L27 39L0 55L-27 39L-49 15L-43 -29Z',
    'M-28 -46L0 -62L28 -46M-13 -59L0 -51L13 -59M-6 -65L0 -60L6 -65M0 -71V-47',6,
    'M0 -16L7 0L0 16L-7 0ZM-8 -9L0 -5L8 -9M-8 9L0 5L8 9','crystal',-.83],
  // 海盐华尔兹 · circlet
  ['M-52 -16L-49 -41L-22 -29L0 -54L22 -29L49 -41L52 -16L34 36Q0 54 -34 36Z',
    'M-53 -8L-46 -44L-18 -39L0 -64L18 -39L46 -44L53 -8M-36 -54L-23 -48M36 -54L23 -48M-5 -54L0 -50L5 -54',2,
    'M-8 -11L-5 6H5L8 -11L4 -4L0 -10L-4 -4ZM-5 12H5','pearl',1.3],
  // 长风与笛 · wind curls
  ['M-55 -13Q-42 -49 -12 -39Q20 -25 56 -43Q40 -25 55 -11Q47 26 16 41Q-23 37 -57 43Q-43 16 -55 -13Z',
    'M-63 11Q-67 -37 -23 -44Q27 -34 58 -52M-61 -12Q-50 -60 -14 -51M-20 -46Q0 -43 -4 -53Q-8 -58 -13 -54',2,
    'M0 -16Q-19 -2 0 0C14 2 13 -14 4 -8M0 16Q19 2 0 0C-14 -2 -13 14 -4 8','silk',1.38],
  // 落日铜号 · sunset medallion
  ['M-50 10A50 50 0 1 1 50 10L35 28L23 39H-23L-35 28Z',
    'M-17 -52L0 -55L17 -52M-10 -57L0 -68L10 -57M0 -61V-46',10,
    'M-9 -4Q0 -20 9 -4ZM-9 1H9M-7 6H7M-4 11H4','crystal',.57],
  // 紫电和声 · broken bolt
  ['M-58 22L-21 -42H12L22 -53L51 -40L41 -15L58 -19L22 39H-7L-28 52L-52 35L-42 17Z',
    'M-58 9L-25 -50H3L20 -61L55 -46M-54 -17L-33 -51M-10 -57H0M38 -41L26 -45',2,
    'M3 -16L-8 0L1 -2L-5 16L9 -5L0 -2Z','neon',-.66],
  // 绯红序奏 · embers
  ['M-44 -10L-40 -33L-21 -24L0 -58Q14 -40 25 -30L38 -40Q66 28 0 55Q-53 36 -44 -10Z',
    'M-54 1L-50 -40L-23 -35L0 -67L23 -35L50 -40L54 1M-45 -35L-32 -19M45 -35L32 -19M0 -58V-45',2,
    'M0 14Q-10 11 -6 -7L-3 -1L2 -15Q18 1 0 14ZM0 8L2 0','silk',-.96],
  // 凝霜八音盒 · cut-glass jewel
  ['M-58 -13L-32 -46H32L58 -13L5 53H-5Z',
    'M-57 -20L-35 -55H35L57 -20M-33 -48L-16 -36L0 -54L16 -36L33 -48M-14 -60H14',2,
    'M-8 -5L-4 -11H4L8 -5L0 10ZM-8 -5H8M-4 -5L0 10L4 -5','crystal',.9],
  // 律动电台 · equalizer
  ['M-53 -12Q-53 -38 -30 -38H30Q53 -38 53 -12V12Q53 38 30 38H-30Q-53 38 -53 12Z',
    'M-51 -31Q-45 -47 -31 -47H31Q45 -47 51 -31M-24 -53V-61M-12 -53V-58M0 -53V-65M12 -53V-58M24 -53V-61',2,
    'M-9 -3V3M-5 -7V7M0 -15V15M5 -9V9M9 -4V4','neon',.05],
  // 镜湖微星 · many-pointed star
  ['M0 -56L15 -36L39 -39L36 -15L56 0L36 15L39 39L15 36L0 56L-15 36L-39 39L-36 15L-56 0L-36 -15L-39 -39L-15 -36Z',
    'M-22 -55L0 -48L22 -55M-10 -49L0 -66L10 -49M0 -55V-48',8,
    'M0 -14L2 -7L9 -4L2 -1L0 6L-2 -1L-9 -4L-2 -7ZM-7 10H7M-3 14H3','pearl',-.46],
  // 月桂祈愿 · wreath, pointed lily
  ['M0 -54L19 -36Q44 -32 43 -12L51 6Q36 44 0 47Q-36 44 -51 6L-43 -12Q-44 -32 -19 -36Z',
    'M-26 -48Q-3 -67 8 -52Q-4 -44 -26 -48M-13 -51Q1 -37 20 -52M-24 -49L-10 -53',7,
    'M0 -16V16M0 -2Q-10 -4 -10 -14Q0 -12 0 -2ZM0 12Q10 10 10 0Q0 2 0 12Z','ink',1.14],
  // 环食之夜 · dark disk with a bright flared edge
  ['M-56 0Q-44 -11 -45 -21Q0 -76 45 -21Q44 -11 56 0Q44 11 45 21Q0 76 -45 21Q-44 11 -56 0Z',
    'M-56 0Q-56 -59 0 -59Q24 -59 41 -37M-38 -36Q-23 -58 14 -49M-15 -63L12 -63',2,
    'M5 -13C-9 -12 -15 11 6 13C-2 9 -3 -8 5 -13ZM6 2V6M4 4H8','neon',1.62],
  // 西风行板 · paper plane
  ['M-56 -31L52 -49L39 -9L21 41L-4 30L-31 50L-35 11Z',
    'M-54 -11L-64 -37L57 -57L48 -29M-32 -50L13 -57M-9 -46L-31 -33',2,
    'M-8 -6L9 -13L2 7L-2 1L-5 4L-4 -2ZM-4 -2L5 -9M-6 8L-8 14','ink',-.34],
  // 白羽夜曲 · filigree
  ['M-50 -24Q-26 -28 -12 -41L0 -50L12 -41Q26 -28 50 -24Q44 -6 50 5L40 6L44 17L28 20L23 36L0 49L-23 36L-28 20L-44 17L-40 6L-50 5Q-44 -6 -50 -24Z',
    'M-48 -23Q-12 -36 0 -62Q12 -36 48 -23M-39 -33Q-18 -38 -10 -58L-12 -43M39 -33Q18 -38 10 -58L12 -43',4,
    'M-7 14L6 -9M-5 10Q-14 -4 8 -15L9 -6L4 -3L7 -2Q8 5 -5 10Z','silk',.74]
].map(([face,bezel,repeat,thread,material,spin])=>Object.freeze({face,bezel,repeat,thread,material,spin}));
export const RECITALS=[
  // Name, seal, layout, hit effect, sustain, emblem
  ['潮汐月光','pearl','line','ripple','ribbon','M3 14Q7 7 12 13T21 11M4 18Q7 15 11 18T19 17M6 9Q9 3 15 5Q10 5 12 10'],
  ['星轨夜航','star','arc','streak','thread','M12 1Q13 10 22 12Q13 14 12 23Q10 14 2 12Q10 10 12 1ZM3 6L6 3M18 21L21 18'],
  ['琥珀琴厅','diamond','line','prism','ribbon','M3 12L12 3L21 12L12 21ZM7 12L12 7L17 12L12 17Z'],
  ['樱雪来信','petal','arc','bloom','lace','M12 15C4 14 3 8 5 4L10 6L12 2C17 8 15 11 12 15ZM4 21Q8 16 12 15Q20 16 21 8Q16 8 14 12'],
  ['霓虹脉冲','pulse','fan','streak','twin','M1 13L6 13L9 6L13 19L16 9L19 13L23 13'],
  ['纸上晨光','disk','line','ripple','thread','M6 19L18 5M5 15Q4 4 21 3L19 10L15 10L16 13Q11 17 5 15Z'],
  ['森间回响','bud','line','bloom','lace','M12 21L12 9M12 18Q3 18 3 8Q9 9 12 16Q15 9 21 8Q21 18 12 18M8 8L12 3L16 8'],
  ['金箔之弦','hex','arc','prism','thread','M5 4L7 15Q12 23 17 15L19 4M7 7H17M10 8V15M14 8V15M12 19V22'],
  ['蝶影随拍','petal','line','bloom','twin','M12 11Q3 0 3 6Q2 11 7 13C3 20 8 23 12 14C16 23 21 20 17 13Q22 11 21 6Q21 0 12 11ZM12 11V8'],
  ['眠云摇篮','pearl','arc','ripple','ribbon','M5 15C1 15 2 9 6 10C6 3 16 2 17 9C23 8 23 15 18 15ZM6 19Q13 21 15 18'],
  ['假面返场','diamond','fan','prism','twin','M3 6Q12 11 21 6Q21 18 12 20Q3 18 3 6ZM7 11L10 13M14 13L17 11M10 16H14'],
  ['蓝湾竖琴','bud','line','ripple','lace','M6 19Q2 8 7 5Q12 2 17 7Q23 11 17 13Q13 14 14 10M7 6L6 19L17 17L19 12M10 7V16'],
  ['冰川独奏','hex','line','prism','thread','M12 2V22M3 7L21 17M3 17L21 7M9 4L12 7L15 4M9 20L12 17L15 20M5 10V14M19 10V14'],
  ['海盐华尔兹','disk','arc','bloom','twin','M5 6Q8 18 12 17Q16 18 19 6L14 9L12 4L10 9ZM7 20H17'],
  ['长风与笛','petal','fan','streak','thread','M2 10H13Q21 10 19 6Q17 2 14 6M3 14H17Q22 14 19 18Q17 20 15 17M6 18H11'],
  ['落日铜号','star','line','streak','ribbon','M3 14H21M6 13C6 6 18 6 18 13M12 3V5M4 5L6 7M20 5L18 7M6 18H18M9 21H15'],
  ['紫电和声','pulse','line','prism','twin','M14 2L4 14L11 13L9 22L20 9L13 10Z'],
  ['绯红序奏','diamond','arc','bloom','ribbon','M12 21Q3 16 7 8L10 12L13 3Q25 19 12 21ZM12 21L13 15'],
  ['凝霜八音盒','hex','arc','ripple','lace','M4 9L8 4H16L20 9L12 20ZM4 9H20M8 9L12 4L16 9L12 20Z'],
  ['律动电台','disk','line','streak','twin','M4 16V9M8 18V5M12 14V10M16 19V4M20 16V7'],
  ['镜湖微星','star','fan','ripple','thread','M12 2L14 7L19 9L14 11L12 16L10 11L5 9L10 7ZM5 17L10 20M19 17L14 20'],
  ['月桂祈愿','bud','arc','bloom','lace','M12 3Q8 4 9 9Q10 14 16 12Q8 19 5 10Q4 4 12 3ZM7 20Q19 19 20 7M15 17L15 13M17 15L21 14'],
  ['环食之夜','pearl','line','prism','ribbon','M16 5C12 1 3 7 5 14C7 21 16 20 18 16C7 17 8 7 16 5ZM18 6V12M15 9H21'],
  ['西风行板','pulse','fan','streak','thread','M3 7L21 4L13 13L17 13L10 20L9 13L3 7ZM9 13L16 8'],
  ['白羽夜曲','petal','arc','ripple','lace','M4 19L17 6M6 15C3 9 10 3 21 3L19 10L15 10L17 12Q13 17 6 15M10 10V7']
].map(([name,shape,layout,burst,tail,path],index)=>Object.freeze({index,name,shape,layout,burst,tail,path,motif:motifs[index],family:index<7?'stage':'solo'})).concat(CONCERTS.map((v,i)=>Object.freeze({...v,motif:motifs[i%motifs.length]})));
export const recital=index=>RECITALS[index]||RECITALS[0];
export const LAYOUTS=['line','arc','fan'];
export const BURSTS=['ripple','bloom','prism','streak'];
export const TAILS=['ribbon','lace','twin','thread'];
