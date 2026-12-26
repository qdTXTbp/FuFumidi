// A concert collection adapted in code from the supplied score previews.
// Keep source numbers stable: existing projects already store values 0–24.
import { RHYTHM_CONCERT_COLORS } from '../palette.js';

export const FIRST_CONCERT=25;
export const DEFAULT_THEME_SOURCE=34;
// IDs and line emblems are also used in the HUD and versioned custom themes.
const instruments=[
  ['轮变的蚀焰','lotus','bloom','M2 9Q8 10 12 21Q2 16 2 9ZM22 9Q16 10 12 21Q22 16 22 9ZM7 10L12 3L17 10M12 9V15'],
  ['幻戏瑰意','cat','streak','M3 16L5 3L10 8H14L19 3L21 16Q12 26 3 16ZM7 14Q12 18 17 14M10 16L12 19L14 16'],
  ['静思浮梦','clover','bloom','M12 2Q16 4 16 8Q20 8 22 12Q20 16 16 16Q16 20 12 22Q8 20 8 16Q4 16 2 12Q4 8 8 8Q8 4 12 2ZM12 7V17M7 12H17'],
  ['韬玉天星','jade','prism','M1 12L12 1L23 12L12 23ZM7 9L4 12L7 15M17 9L20 12L17 15M9 7L12 4L15 7M9 17L12 20L15 17M8 12L12 8L16 12L12 16Z'],
  ['疏影引蝶映梅红','blossom','bloom','M12 6C18 -3 21 6 18 10C26 13 20 19 16 17C16 25 8 25 8 17C4 19 -2 13 6 10C3 6 6 -3 12 6ZM9 12H15M12 9V15'],
  ['诉理明谕','balance','ripple','M12 2A10 10 0 0 0 12 22A10 10 0 0 0 12 2ZM13 3C3 9 21 13 10 21M3 10C-4 12 10 19 22 12'],
  ['流连欢宴','pudding','bloom','M3 17H21L17 7H7ZM5 17L7 21H17L19 17M9 7Q12 -1 15 7M6 11C12 15 14 8 18 11'],
  ['谧海的冰牙','fang','prism','M3 4H18V8L21 12L18 15V18H5V10L3 8ZM5 9L11 11L18 8M8 18V21M12 18V21M16 18V21'],
  ['风与自由','wind','ripple','M10 5Q4 13 2 8Q2 18 10 15L12 20L14 15Q22 18 22 8Q20 13 14 5M7 11Q12 11 12 15Q12 11 17 11'],
  ['岩与契约','contract','prism','M12 2L22 12L12 22L2 12ZM5 9L12 16L16 12L12 8L9 11L12 14M19 15L13 9'],
  ['雷与永恒','storm','ripple','M12 2A10 10 0 0 0 12 22A10 10 0 0 0 12 2ZM12 12Q5 3 3 14M12 12Q23 11 14 3M12 12Q8 22 19 18'],
  ['草与智慧','heart','bloom','M12 21C-6 10 5 3 10 8L12 2L14 8C19 3 30 10 12 21ZM12 17Q3 9 12 12Q21 9 12 17Z'],
  ['水与正义','fountain','ripple','M19 17A9 9 0 1 0 5 17Q12 24 17 17C23 10 11 3 7 10C16 7 17 15 12 16Q9 16 11 13M6 13H6.5'],
  ['火与战争','blaze','streak','M6 6L8 8L12 2L16 8L18 6Q23 14 19 18C13 25 -3 21 6 6ZM12 10Q13 14 16 14Q13 21 9 17Q8 14 12 10Z'],
  ['天青之诗','lily','bloom','M12 2Q17 5 16 9Q23 8 20 15Q22 21 15 18L12 22L9 18Q2 21 4 15Q1 8 8 9Q7 5 12 2ZM12 6V13L7 16M12 13L17 16'],
  ['曜火焚晦','sun','prism','M12 1L15 6L20 4L18 9L23 12L18 15L20 20L15 18L12 23L9 18L4 20L6 15L1 12L6 9L4 4L9 6ZM12 9A3 3 0 1 0 12.01 9'],
  ['无念恒梦','dream','streak','M12 2L15.3 8.5L22 10L17 15L18 22L12 18L6 22L7 15L2 10L8.7 8.5Z'],
  ['炽烈的隼翼','hawk','streak','M22 8Q16 9 12 13Q16 18 20 13Q18 21 7 21L10 19Q1 17 4 8L6 11Q7 1 22 8ZM16 7Q12 7 11 10'],
  ['慧心霜樱','sakura','bloom','M12 2C18 -1 19 6 17 8C25 4 25 16 18 15C21 23 13 24 12 19C11 24 3 23 6 15C-1 16 -1 4 7 8C5 6 6 -1 12 2ZM12 8V16M8 12H16'],
  ['焮艳节拍','beat','ripple','M12 2A10 10 0 1 0 12.01 2ZM12 6A6 6 0 1 0 12.01 6ZM12 10A2 2 0 1 0 12.01 10'],
  ['月与乐园','garden','ripple','M12 2A10 10 0 1 0 12.01 2ZM12 6A6 6 0 1 1 6 12C8 22 22 10 12 6Z'],
  ['镜烟的白星','seal','bloom','M3 11Q12 0 21 11Q21 20 12 21Q3 20 3 11ZM7 12H8M16 12H17M10 16L12 17L14 16'],
  ['斩魔的烈风','aegis','prism','M12 2Q15 8 22 7Q22 16 12 22Q2 16 2 7Q9 8 12 2ZM6 9L12 14L18 9M12 8V18'],
  ['鸽羽月露','moon','ripple','M10 2A10 10 0 1 1 5 19Q15 22 16 12Q17 5 10 2Z'],
  ['聆泉浮莲','bloom','bloom','M12 7Q14 2 17 2Q17 7 22 7Q22 10 17 12Q22 14 22 17Q17 17 17 22Q14 22 12 17Q10 22 7 22Q7 17 2 17Q2 14 7 12Q2 10 2 7Q7 7 7 2Q10 2 12 7Z'],
  ['霜月的祷言','frost','bloom','M12 2L16 6H21L20 11L23 15L18 17L16 22L12 19L8 22L6 17L1 15L4 11L3 6H8ZM12 6C2 11 15 21 17 10Q11 14 12 6Z']
];
export const CONCERTS=instruments.map(([name,id,burst,path],n)=>{
  const [top,mid,foot,tap,hold,beam,spark]=RHYTHM_CONCERT_COLORS[n];
  return Object.freeze({index:n+FIRST_CONCERT,name,id,path,burst,shape:'signature',layout:'line',tail:'ribbon',
    family:'concert',top,mid,foot,tap,hold,beam,spark});
});
export const concert=index=>CONCERTS[index-FIRST_CONCERT];
export const isRecitalSkin=index=>Number.isInteger(index)&&!!concert(index);

// Recolour the shell only for an edited design. The original emblem and
// note palettes are kept independent from the user's photograph or video.
export function scoreSkin(theme){
  const skin=concert(theme.source);
  if(!skin||theme.base===skin.top&&theme.fade===skin.foot)return skin;
  return {...skin,top:theme.base,foot:theme.fade};
}
