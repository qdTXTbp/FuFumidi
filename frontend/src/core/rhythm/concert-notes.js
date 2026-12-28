// Original vector score stamps based on the user's supplied references.
// No bitmaps or fonts are needed. High-DPI stamps are pooled across the
// performance, the gallery and the editor, with a fixed memory budget.
import { TAU, snow, navy, ivory, mix, glow, oval, paint, path, spark, gradient, rotate, rng } from './concert-ink.js';
import { RHYTHM_INK as ink } from '../palette.js';

const disc='M0 -48A48 48 0 1 0 0 48A48 48 0 1 0 0 -48Z';
const outlines={
  lotus:'M0 44Q-41 22 -52 -9L-42 -15L-42 -31L-29 -32L-17 -43L0 -28L17 -43L29 -32L42 -31L42 -15L52 -9Q41 22 0 44Z',
  cat:'M-46 10L-38 -9L-35 -38Q-34 -49 -23 -41L-9 -27H9L23 -41Q34 -49 35 -38L38 -9L46 10Q41 42 0 46Q-41 42 -46 10Z',
  clover:'M0 -51Q20 -42 25 -25Q42 -20 51 0Q42 20 25 25Q20 42 0 51Q-20 42 -25 25Q-42 20 -51 0Q-42 -20 -25 -25Q-20 -42 0 -51Z',
  jade:'M-53 -3L-3 -53Q0 -56 3 -53L53 -3Q56 0 53 3L3 53Q0 56 -3 53L-53 3Q-56 0 -53 -3Z',
  blossom:'M0 -43C22 -53 28 -31 24 -17C55 -18 58 18 30 22C36 48 10 54 0 35C-15 54 -37 45 -30 22C-56 19 -55 -18 -25 -17C-30 -33 -19 -53 0 -43Z',
  pudding:'M-45 27L-41 20L-32 -14Q-30 -20 -26 -20Q-26 -28 -18 -32C-16 -50 13 -54 18 -32Q27 -28 26 -20Q31 -20 32 -14L41 20L47 26L33 34L29 44H-29L-33 34Z',
  fang:'M-35 -44H34Q40 -44 40 -36V-22L47 -5L44 1L49 14L34 24V32H26V43H-23V38H-31V28H-43V13L-39 9V-19L-44 -24V-36Q-44 -44 -35 -44Z',
  contract:'M0 -50Q30 -27 50 0Q30 27 0 50Q-30 27 -50 0Q-30 -27 0 -50Z',
  heart:'M0 -49Q9 -46 13 -36C38 -47 60 -16 45 8Q35 25 0 49Q-35 25 -45 8C-60 -16 -38 -47 -13 -36Q-9 -46 0 -49Z',
  blaze:'M0 -50L17 -30L22 -35Q55 10 29 35C15 51 -15 51 -29 35Q-55 10 -22 -35L-17 -30Z',
  lily:'M0 -49Q17 -43 21 -26Q34 -27 42 -20Q42 -10 36 -3Q46 9 46 28Q34 36 22 35Q13 47 0 49Q-13 47 -22 35Q-34 36 -46 28Q-46 9 -36 -3Q-42 -10 -42 -20Q-34 -27 -21 -26Q-17 -43 0 -49Z',
  dream:'M0 -46L12 -33L25 -35L28 -23L44 -15L39 -2L44 10L32 17L28 38L11 36L0 46L-11 36L-28 38L-32 17L-44 10L-39 -2L-44 -15L-28 -23L-25 -35L-12 -33Z',
  sakura:'M0 -40C6 -48 20 -37 19 -25C31 -28 45 -19 39 -9C48 -3 40 9 29 10C37 21 32 35 22 32C17 42 6 42 0 31C-6 42 -17 42 -22 32C-32 35 -37 21 -29 10C-40 9 -48 -3 -39 -9C-45 -19 -31 -28 -19 -25C-20 -37 -6 -48 0 -40Z',
  frost:'M-9 -43Q0 -53 9 -43L14 -34L25 -36Q42 -33 40 -14L38 -8L46 0Q51 10 39 17L34 19Q35 39 21 39L10 37Q0 54 -10 37L-21 39Q-35 39 -34 19L-39 17Q-51 10 -46 0L-38 -8L-40 -14Q-42 -33 -25 -36L-14 -34Z',
  seal:'M-40 0Q-52 -6 -40 -20Q0 -64 40 -20Q52 -6 40 0Q35 39 0 42Q-35 39 -40 0Z',
  aegis:'M0 -50Q10 -31 29 -33Q28 -13 47 -15Q40 28 0 49Q-40 28 -47 -15Q-28 -13 -29 -33Q-10 -31 0 -50Z',
  bloom:'M0 -37L18 -46L26 -26L46 -18L37 0L46 18L26 26L18 46L0 37L-18 46L-26 26L-46 18L-37 0L-46 -18L-26 -26L-18 -46Z'
};
const foil=new Set(['lotus','jade','clover','pudding','fang','sun','dream','hawk','beat','garden','frost','seal','aegis','moon','bloom']);
const grain=(c,id,outline,tint)=>{
  const random=rng(id.length*17+id.charCodeAt(2));
  c.save();c.clip(path(outline));c.fillStyle=tint+'53';
  for(let i=0;i<275;i++){
    const x=random()*106-53,y=random()*106-53,d=random()*1.6+.23;
    c.fillRect(x,y,d,d*.8);
  }
  c.restore();
};
const scale=(c,s,fn)=>{c.save();c.scale(s,s);fn();c.restore();};
const palette=(skin,tint,hold)=>{
  const light=mix(tint,snow,.85),shade=mix(tint,skin.top,.38);
  let inner=hold?mix(skin.beam,ivory,.57):mix(tint,ivory,.57);
  if(skin.id==='lotus')inner=mix(tint,hold?ivory:snow,.74);
  if(skin.id==='cat')inner=mix(tint,ivory,.67);
  if(skin.id==='lily')inner=hold?light:mix(skin.spark,ivory,.7);
  if(skin.id==='hawk'||skin.id==='sun')inner=hold?mix(tint,skin.mid,.36):mix(tint,skin.spark,.89);
  if(skin.id==='seal')inner=mix(ivory,snow,.42);
  if(skin.id==='sakura')inner=mix(tint,ivory,.69);
  return {inner,light,shade};
};

function symbol(c,skin,tint,hold,plain,contrast){
  const id=skin.id,outline=outlines[id]||disc;
  if((id==='hawk'||id==='sun')&&hold)tint=mix(tint,skin.beam,.6);
  const {inner,light,shade}=palette(skin,tint,hold);
  const pale=mix(snow,ivory,.5),edge=mix(tint,skin.top,.73);
  const g=(a,b,d)=>gradient(c,0,-48,0,48,a,b,d);
  const v=(p,fill,stroke,lw)=>paint(c,p,fill,stroke,lw);
  const circle=(r,fill,stroke,lw,x=0,y=0)=>oval(c,x,y,r,r,fill,stroke,lw);
  c.lineJoin='round';c.lineCap='round';
  const rim=contrast?navy:edge+'ac';
  v(outline,contrast?tint:g(mix(tint,skin.top,.21),tint,mix(tint,inner,.48)),rim,contrast?8:6);
  if(contrast||plain){
    v(outline,tint,pale,3.5);
    if(plain)return;
    c.save();c.globalAlpha=.88;
  }
  const sides=fn=>{fn();c.save();c.scale(-1,1);fn();c.restore();};
  const face=(factor=.88,fill=inner,stroke=null,lw=1)=>scale(c,factor,()=>v(outline,fill,stroke,lw));
  switch(id){
    case 'lotus':
      face(.96,g(tint,mix(tint,inner,.5),inner));
      v('M-42 -6L-18 -34L0 -19L18 -34L42 -6Q23 23 0 34Q-23 23 -42 -6Z',shade+'5a');
      sides(()=>v('M0 31Q-16 17 -32 0L-16 -21L0 -10Z',inner+'b0'));
      spark(c,0,3,24,pale);break;
    case 'cat':
      face(.93,g(mix(skin.spark,tint,.56),inner,tint));
      face(.83,mix(tint,skin.top,.16));face(.74,g(inner,mix(inner,ivory,.34),inner));
      v('M-30 10Q0 20 30 10Q0 49 -30 10Z',ivory,shade,2.8);
      v('M-22 14L-12 24L-7 16L0 28L7 16L12 24L22 14',null,mix(tint,shade,.52),2.4);break;
    case 'clover':
      face(.92,light);face(.82,tint);
      rotate(c,4,()=>{v('M0 -36Q-19 -18 0 -6Q19 -18 0 -36',inner);v('M0 -30Q-8 -18 0 -12Q8 -18 0 -30',pale+'66');});
      spark(c,0,0,14,tint);circle(3,inner);break;
    case 'jade':
      face(.98,inner);face(.89,tint);face(.79,mix(inner,ivory,.24));
      rotate(c,4,()=>v('M-18 -24L0 -42L18 -24L10 -15L0 -25L-10 -15Z',tint,inner,1.3));
      v('M0 -21L21 0L0 21L-21 0Z',inner,tint,3);break;
    case 'blossom':
      face(.91,g(mix(tint,skin.spark,.48),tint,inner));
      rotate(c,5,()=>{v('M0 2Q-27 -26 0 -37Q27 -26 0 2Z',inner+'ae');v('M0 1V-18',null,pale,2.4);circle(2.8,pale,null,0,0,-18);});
      circle(5,skin.spark);break;
    case 'balance':
      circle(43,g(mix(skin.spark,tint,.45),tint,inner),light,3);
      v('M10 -41C-33 -30 -10 -6 1 7Q9 19 -6 39C23 29 17 3 7 -11Q-3 -24 10 -41Z',light,tint,1.4);
      v('M-23 27C-26 -1 20 9 25 -15Q27 -23 18 -30',null,inner,3);
      v('M-42 -10C-100 0 -36 26 49 8C76 3 76 -4 46 -8',null,mix(light,tint,.42),3.7);
      v('M4 -36C-15 -27 -2 -9 8 8',null,tint,1.8);break;
    case 'pudding':
      face(.92,g(mix(light,tint,.5),tint,inner));
      v('M-26 -16H26L33 14H-33Z',hold?mix(skin.beam,snow,.62):mix(skin.spark,ivory,.48),light,2.2);
      v('M-11 -16L-16 14M14 -16L18 14',null,tint,3.5);
      if(hold)v('M-27 -15C-17 -21 -12 3 -2 -4C14 -17 18 -7 29 -6L26 -19H-26Z',light);
      v('M-17 -23Q-22 -34 0 -37Q21 -36 17 -23Z',light);
      oval(c,0,-36,9,6,hold?tint:mix(skin.spark,skin.hold,.37));
      v('M-37 23H37L27 33H-27Z',pale+'b9');break;
    case 'fang':
      v('M-39 -38H35V-20L-4 -10L-38 -20Z',light);
      v('M-32 -17L-6 -8L30 -17V6H-32Z',inner);
      v('M-40 10H29V23H-40ZM-23 27H-10V36H-23ZM-5 27H7V39H-5ZM11 27H23V36H11Z',light);
      v('M35 -16L45 -6L35 2ZM35 5L44 12L35 19Z',inner);break;
    case 'wind':
      circle(42,mix(inner,tint,.43),pale,4);
      sides(()=>{
        v('M-12 -31C-27 -24 -31 -5 -12 -6C-5 -5 -4 1 0 6C1 -3 -18 -5 -12 -31Z',pale,tint,1.6);
        v('M-31 -16Q-28 -3 -14 -2Q-4 -1 -5 7Q-9 2 -20 4Q-35 4 -31 -16Z',pale,tint,1.7);
        v('M-30 2Q-23 9 -15 6Q-4 5 -9 15Q-11 11 -18 15Q-26 17 -30 2Z',pale,tint,1.6);
      });
      v('M0 5L11 16L0 28L-11 16Z',pale,tint,1.6);spark(c,0,16,6,tint);break;
    case 'contract':
      face(.91,mix(inner,ivory,.35));face(.81,tint);
      v('M-29 -7L0 24L24 0L0 -24L-13 -11L0 2L6 -4',null,inner,8);
      v('M-19 -18L0 -37L36 0L4 33',null,inner,4.1);break;
    case 'storm':
      circle(43,mix(tint,inner,.19),inner,2);
      rotate(c,3,()=>v('M-4 -4C-22 -19 -39 -1 -36 14Q-47 -18 -14 -33Q-22 -25 -19 -25Q-7 -35 7 -27Q14 -18 8 -11Q-5 -19 -4 -4Z',pale+'ee'));
      circle(6,tint);break;
    case 'heart':
      face(.89,pale);face(.79,g(mix(tint,skin.spark,.28),tint,inner));
      v('M0 27C-35 11 -28 -15 -13 -15Q-5 -16 0 -5Q5 -16 13 -15C28 -15 35 11 0 27Z',pale);
      sides(()=>v('M0 20Q0 -5 -16 -1Q-10 -11 0 0Z',tint));
      v('M0 -40Q-13 -27 0 -18Q13 -27 0 -40Z',tint,pale,3);break;
    case 'fountain':
      circle(42,tint,pale,3.6);
      v('M-28 -16C-15 -39 25 -36 30 -7C21 -23 -3 -24 -17 -12Q-25 -7 -28 -16Z',pale);
      v('M-13 -6C9 -27 37 2 25 18Q15 33 -10 26Q15 26 14 12Q12 0 -5 2Q-17 4 -13 -6Z',pale);
      v('M-1 5Q14 5 6 15Q4 10 0 16Q-9 10 -1 5Z',pale);
      circle(4,pale,null,0,-25,4);circle(2.7,pale,null,0,-20,18);break;
    case 'blaze':
      face(.92,g(inner,tint,mix(skin.spark,inner,.72)));face(.8,g(tint,mix(tint,inner,.39),skin.spark));
      v('M0 -27C-1 -11 -22 -9 -12 9Q-12 3 -8 2Q-4 6 -8 13C-10 23 7 22 6 12Q8 5 -1 0C23 8 11 27 0 27C-15 26 -26 12 -21 1Q-34 15 -20 28C9 50 33 21 22 3Q13 -10 15 -13Q11 -7 10 -2Q10 -11 0 -27Z',mix(tint,skin.mid,.24));break;
    case 'lily':
      face(.92,pale);face(.8,g(tint,mix(tint,skin.spark,.34),tint));
      rotate(c,3,()=>{v('M0 -36Q-22 -20 0 5Q22 -20 0 -36Z',hold?light:inner);v('M0 -17L-3 2H3Z',hold?skin.beam:mix(skin.spark,tint,.41));});
      spark(c,0,0,7,ivory);break;
    case 'sun':
      circle(42,hold?mix(tint,skin.spark,.68):tint,inner,2.6);
      rotate(c,8,()=>v('M-8 -19L0 -34L8 -19Z',inner));
      circle(21,inner);circle(13,hold?tint:mix(tint,skin.spark,.26));circle(7,inner);break;
    case 'dream':
      face(.95,g(tint,inner,mix(tint,inner,.25)));
      rotate(c,5,()=>v('M0 -32L8 -4L0 2L-8 -4Z',pale+'e9'));spark(c,0,0,11,pale);break;
    case 'hawk':
      circle(42,tint,inner+'cd',2);
      v('M-17 -36Q-7 -32 5 -31Q20 -29 31 -11Q18 -21 9 -20Q-9 -21 -17 -36ZM15 -17C-7 -12 -4 5 8 3Q14 2 15 -6Q29 -1 30 7Q20 2 15 11Q0 19 -6 12C-4 29 25 28 29 12Q23 37 -1 34Q-24 34 -27 5L-33 12Q-38 -7 -21 -23Q-11 -14 15 -17Z',inner);break;
    case 'sakura':
      face(.91,g(mix(inner,tint,.83),inner,mix(inner,tint,.47)));
      rotate(c,5,()=>v('M0 4C-23 -11 -9 -32 0 -24C9 -32 23 -11 0 4Z',pale+'51'));
      rotate(c,12,i=>{const y=i%2?-15:-12;v('M0 0V-13',null,pale,1.2);circle(1.9,pale,null,0,0,y);});break;
    case 'beat':
      circle(43,mix(inner,tint,.45),ivory+'ba',2);circle(34,tint,light,1.6);
      rotate(c,8,()=>v('M-11 -30L0 -21L11 -30Z',shade+'4b'));
      circle(20,mix(tint,skin.mid,.13));circle(9,tint,inner,2);break;
    case 'garden':
      circle(43,light,pale,2);
      circle(39,mix(inner,light,.39),tint,2.1);
      circle(33,mix(tint,light,.32),pale,2.5);
      v('M-19 -28Q6 -39 26 -20Q44 7 18 26C1 40 -28 33 -30 10C-23 38 16 32 16 7Q16 -20 -19 -28Z',mix(tint,shade,.08));
      v('M-25 -21Q-8 -34 10 -16Q-10 -22 -15 0Q-21 18 -1 22C-29 26 -37 -6 -25 -21Z',pale);
      circle(14,light,tint,2,4,2);break;
    case 'frost':
      face(.91,g(inner,mix(inner,tint,.47),light));
      rotate(c,6,()=>{
        v('M0 -43Q19 -28 0 -6Q-19 -28 0 -43Z',mix(tint,shade,.1),pale,1.3);
        v('M0 -35L6 -23L0 -10L-6 -23Z',mix(tint,light,.74));
        v('M0 -29V-5',null,pale,1.9);
      });
      circle(11,pale,tint,1.4);
      v('M-4 -7A9 9 0 1 0 8 1A7 7 0 0 1 -4 -7Z',hold?skin.spark:tint);break;
    case 'seal':
      face(.94,inner);face(.83,pale,tint,2.5);
      sides(()=>{
        if(hold)v('M-8 -11L-18 -4L-8 1',null,tint,4.5);else circle(6,pale,tint,3,-12,-7);
        v('M-18 6L-7 8L-12 15Z',tint);
        v('M-21 -21L-28 -12',null,tint,2.7);
      });break;
    case 'aegis':
      face(.88,inner);face(.79,hold?mix(inner,skin.tap,.12):light);
      sides(()=>v('M0 33L-6 11Q-14 17 -20 8Q-8 10 -11 2Q-12 -3 -25 -6L-12 -9L-16 -22L0 -5L-5 5Z',tint));
      v('M0 -28L6 -18L0 -9L-6 -18Z',tint);break;
    case 'moon':
      circle(45,g(mix(hold?skin.beam:tint,snow,.18),tint,mix(tint,light,.22)),light,2.8);
      v('M-42 -6A43 43 0 1 1 -31 30C-1 40 32 25 19 -9Q6 -39 -28 -26Z',light);
      for(let j=0;j<5;j++)oval(c,-5,0,34+j*2,37+j*1.5,null,tint+'7a',.65,j*.53);break;
    case 'bloom':
      rotate(c,8,()=>{v('M0 -41Q22 -19 0 -2Q-22 -19 0 -41Z',mix(inner,tint,.37));v('M0 -29Q13 -19 0 3Q-13 -19 0 -29Z',light);},TAU/16);
      circle(4,tint);break;
  }
  if(contrast){c.restore();return;}
  if(foil.has(id))grain(c,id,outline,light);
  // Cut the reflection into the actual skin silhouette, once per cached
  // stamp. Cool and rose edges distinguish taps from the warm sustain rim
  // without replacing the user's chosen note colours or any key label.
  const upper=mix(tint,hold?ivory:ink.laneA,.62);
  const lower=mix(tint,hold?ink.gold:ink.laneD,.58);
  v(outline,null,gradient(c,-26,-40,25,41,upper,pale+'e2',tint+'47',lower),2.5);
  c.save();c.clip(path(outline));
  v('M-54 -57H54V-28Q-6 -31 -48 5Z',gradient(c,-24,-47,-4,-7,pale+'91',upper+'32',pale+'00'));
  c.restore();
}
const atlas=new Map();
const pixels=240;
function stamp(skin,tint,hold,plain,high){
  const key=[skin.id,skin.top,tint,hold,plain,high].join(':');
  if(atlas.has(key))return atlas.get(key);
  const cv=document.createElement('canvas');cv.width=cv.height=pixels;
  const c=cv.getContext('2d');c.translate(pixels*.5,pixels*.5);c.scale(1.6,1.6);
  symbol(c,skin,tint,hold,plain,high);
  if(atlas.size>=64)atlas.delete(atlas.keys().next().value);
  atlas.set(key,cv);return cv;
}
export function concertNote(c,skin,x,y,r,tint,hold,key,glowAmount,high){
  const d=r*3;
  if(glowAmount>.05)glow(c,x,y,r*1.42,r*1.42,tint+(glowAmount>.7?'88':'47'));
  c.drawImage(stamp(skin,tint,hold,!!key,high),x-d/2,y-d/2,d,d);
  if(key){
    c.save();c.fillStyle=navy;c.textAlign='center';c.textBaseline='middle';
    c.font='700 '+Math.max(9,Math.round(r*.82))+'px system-ui';
    c.fillText(key,x,y,r*1.62);c.restore();
  }
}
