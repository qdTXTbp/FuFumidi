import {surfaceSize} from './surface-scale.js';
// Procedural proscenia. The upper score field and the bottom scenery have
// separate lifetimes so a local photograph never gets replaced by a preset.
import { TAU, snow, ivory, mix, glow, gradient, paint, rotate, rng, oval, spark } from './concert-ink.js';

const cache=new Map();
const winter=new Set(['fang','sakura','seal','frost']);
const tidal=new Set(['balance','fountain','pudding','bloom']);
const embers=new Set(['hawk','sun','blaze','lotus']);
const floral=new Set(['heart','clover','sakura','blossom','lily','bloom']);

function sky(c,s){
  const {id,top,mid,foot,tap,spark:light}=s;
  const rand=rng(190+s.index);
  const mist=id==='cat'?mix(mid,s.beam,.15):mix(top,mid,.90);
  const body=id==='contract'?mix(mid,s.hold,.32):id==='cat'?mix(mid,s.beam,.42):
    id==='fang'?mix(mid,s.spark,.14):mix(mid,foot,.16);
  const bright=id==='cat'||id==='contract'?mix(foot,s.hold,.43):mix(foot,s.beam,.13);
  c.fillStyle=gradient(c,0,0,0,1000,top,[.345,mist],[.58,body],[.83,mix(body,bright,.67)],bright);
  c.fillRect(0,0,1600,1000);
  glow(c,800,940,1040,810,mid+'33');
  c.save();
  if(['wind','storm','pudding','hawk','clover','balance','cat','aegis','seal'].includes(id)){
    const span=(id==='wind'||id==='pudding')?60:94;
    for(let y=0;y<435;y+=span*.61)for(let x=0;x<1750;x+=span){
      const i=Math.round(y/(span*.61));
      c.save();c.translate(x-(i%2)*span/2,y);c.scale(span,span*1.22);
      c.globalAlpha=(.17+rand()*.71)*Math.max(0,1-y/350);
      paint(c,'M-.5 0L0 -.5L.5 0L0 .5Z',tap+(i===0?'30':'13'),light+'22',.0055);c.restore();
    }
  }else if(id==='blaze'||id==='beat'||id==='sun'){
    const unit=id==='beat'?96:id==='sun'?7.5:25;
    for(let x=unit*.5;x<1600;x+=unit){
      const depth=(Math.cos(6*x/1600)+1)*70+rand()*(170-unit*.8);
      for(let y=unit*.35;y<depth;y+=unit*.93){
        if(rand()<.36)continue;
        c.save();c.translate(x,y);c.scale(unit,unit);c.globalAlpha=.3*(1-y/depth);
        paint(c,'M-.31 -.31H.31L0 .29Z',id==='beat'?light+'68':foot);c.restore();
      }
    }
  }else if(id==='frost'){
    for(let j=0;j<19;j++){
      const xx=rand()*1600,z=62+rand()*252;
      c.save();c.translate(xx,0);c.globalAlpha=.24;
      c.fillStyle=gradient(c,0,0,0,z,tap+'73',tap+'09');
      c.beginPath();c.moveTo(-.8,0);c.lineTo(.8,0);c.lineTo(0,z);c.fill();
      flake(c,0,z,4+rand()*12,tap,rand()*TAU);
      c.restore();
    }
  }else if(id==='garden'||id==='moon'){
    for(const side of [-1,1]){
      c.save();c.translate(side===1?190:1430,130);c.scale(side,1);
      for(let i=0;i<12;i++){
        c.rotate(.022);c.scale(1.05,1.04);
        paint(c,'M-480 155C-290 110 -110 -171 65 -103C165 -73 86 6 52 -39C5 -89 3 19 176 12Q265 6 312 -142',null,tap+(i%2?'12':'19'),1);
      }
      c.restore();
    }
  }else if(id==='contract'){
    for(const x of [107,337,1176,1498]){
      c.save();c.translate(x,0);c.globalAlpha=.19;
      const length=24+rand()*130;
      paint(c,'M0 0V125',null,light+'57',1);
      c.translate(2,length);paint(c,'M-13 1L0 -12L13 1V49L0 62L-13 49ZM0 -6V27L-9 17M0 25L8 16M-10 37L0 46L10 37M0 43V74',null,foot,1.6);c.restore();
    }
  }else if(id==='jade'){
    for(let i=0;i<9;i++){
      c.save();c.translate(i<5?rand()*240:1360+rand()*240,rand()*890);
      c.rotate(rand()*.3);c.scale(.42+rand()*.85,.52+rand()*.86);
      paint(c,'M-10 -28H10M-18 -18H18M-6 -17V12L-15 2M9 -17V13L16 5M-14 20H14M-6 20L0 28L7 20',null,foot+'a5',3);c.restore();
    }
  }
  for(let j=0;j<100;j++){
    const x=rand()*1600,y=rand()*880;
    c.globalAlpha=rand()*(id==='lotus'?.6:.22);
    if(j%14===0)spark(c,x,y,7+rand()*6,light);
    else{c.fillStyle=light;c.fillRect(x,y,rand()*2+.5,1.6);}
  }
  if(winter.has(id)){
    for(let i=0;i<44;i++){
      c.globalAlpha=rand()*.13;
      flake(c,rand()*1600,rand()*240,7+rand()*28,light,rand()*TAU);
    }
  }
  c.restore();
}

function flower(c,x,y,r,color,petals=5,tilt=0){
  c.save();c.translate(x,y);c.rotate(tilt);c.scale(r,r);
  rotate(c,petals,()=>paint(c,'M0 0Q-.62 -.65 -.12 -.99L0 -.89L.12 -.99Q.62 -.65 0 0Z',color));
  c.restore();
}
function flake(c,x,y,r,tint,tilt){
  c.save();c.translate(x,y);c.rotate(tilt);c.scale(r,r);
  rotate(c,6,()=>paint(c,'M0 0L-.086 -.6L0 -1L.086 -.6ZM0 -.26L-.23 -.63L0 -.47L.23 -.63Z',tint));c.restore();
}
function gear(c,x,y,r,accent,bg){
  c.save();c.translate(x,y);c.scale(r/120,r/120);
  rotate(c,16,()=>paint(c,'M-9 -95L-7 -119H7L9 -95Z',accent));
  oval(c,0,0,98,98,bg,accent,12);oval(c,0,0,76,76,null,accent,2);
  rotate(c,8,()=>paint(c,'M-8 -83L-4 -18H4L8 -83Z',accent));
  oval(c,0,0,24,24,bg,accent,5);c.restore();
}
function architecture(c,s){
  const {id,foot,mid,spark:t,beam}=s;
  const dark=mix(foot,mid,.53),a=mix(foot,t,.47);
  const side=fn=>{c.save();fn(1);c.scale(-1,1);fn(-1);c.restore();};
  const v=(form,fill,stroke,lw)=>paint(c,form,fill,stroke,lw);
  const strip=(x,y,w,h,fill)=>{c.fillStyle=fill;c.fillRect(x,y,w,h);};
  c.save();c.translate(800,1000);
  const haze=gradient(c,0,-245,0,5,dark+'10',dark+'c5',dark+'32');
  const rays=gradient(c,0,-245,0,0,t+'07',t+'9f',t+'4b');
  const roof=(x,y,r,spire=false)=>{
    c.save();c.translate(x,y);c.scale(r,r);
    v('M-57 0V-72L0 -132L57 -72V0Z',dark+'b1',a+'95',2);
    if(spire){
      v('M0 -232L13 -175L24 -135L44 -100L68 -72H-68L-44 -100L-24 -135L-13 -175Z',dark+'d5',t+'8f',2);
      v('M0 -215V-82M-37 -81L0 -164L37 -81Z',null,t+'84',2);
      oval(c,0,-57,18,18,null,t+'aa',3);
      rotateWindow(c,0,-57,t);
    }else {
      v('M-95 -104Q-78 -85 -55 -92Q-13 -112 -8 -129H8Q13 -112 55 -92Q78 -85 95 -104L75 -78L0 -66L-75 -78Z',dark+'c4',a+'d6',2.2);
      v('M-88 -102Q-45 -93 0 -132Q45 -93 88 -102M-65 -70L0 -59L65 -70M0 -111L16 -96L0 -81L-16 -96Z',null,t+'83',1.8);
    }
    for(let i=-2;i<=2;i++)strip(i*18-3,-29,6,24,a+'91');
    c.restore();
  };
  function rotateWindow(ctx,x,y,col){
    ctx.save();ctx.translate(x,y);rotate(ctx,6,()=>paint(ctx,'M0 -15L3 -9L0 -2L-3 -9Z',col+'c8'));ctx.restore();
  }
  switch(id){
    case 'lotus':
      side(()=>{
        v('M0 4C-131 -78 -58 -169 -18 -224Q-11 -157 56 -132Q46 -170 57 -178C121 -64 76 -44 0 4Z',haze);
        v('M0 -126L33 -93L86 -95L76 -74L114 -72L0 12',dark+'93',a+'9f',4);
        v('M0 -103L38 -56L74 -61L0 -4',beam+'a4',a+'72',5);
      });break;
    case 'cat':
      side(()=>{
        c.save();c.rotate(.32);v('M130 -143L245 -222L414 -138L321 -5Z',null,a+'53',4);
        v('M350 -209L433 -260L555 -146L456 -70Z',dark+'30',a+'92',3);c.restore();
        v('M0 -25H242L237 -169L159 -129L112 -131L82 -167L45 -124H0Z',haze,a+'60',3);
        oval(c,66,-83,22,29,null,a+'6a',4);
      });
      strip(-210,-55,420,14,a+'82');strip(-179,-32,358,24,mid+'55');
      spark(c,0,-150,38,a+'bb');break;
    case 'clover':
      side(()=>{
        for(let i=0;i<4;i++){
          c.save();c.translate(178+i*289,0);
          v('M-150 0Q-128 -120 -61 -146Q-29 -176 0 -258Q29 -176 61 -146Q128 -120 150 0L139 0Q115 -124 0 -164Q-115 -124 -139 0Z',a+'40');
          v('M-88 0Q-71 -133 0 -201Q71 -133 88 0M-24 0Q-22 -98 0 -121Q22 -98 24 0',null,a+'40',7);
          c.restore();
        }
        v('M0 -10Q-50 -17 -40 -57Q-23 -80 0 -176Q23 -80 40 -57Q50 -17 0 -10Z',haze,t+'5d',3);
      });break;
    case 'jade':
      side(()=>{
        for(let i=0;i<5;i++){
          c.save();c.translate(131+126*i,-25-i*i*14);c.rotate(-i*.16-.2);
          v('M-13 -5V-53H59V-103H129V-53H170V-12H80V-27H65V-5Z',dark+'84',t+'62',3);
          c.restore();
        }
        v('M0 -140L46 -186L121 -113L29 -22L60 11L93 -22L51 -61L74 -88L123 -35L81 11H27L-11 -22L74 -110L49 -139L0 -95Z',dark+'d0',a+'4b',2);
      });break;
    case 'blossom':
      side(()=>{
        v('M0 0Q113 -125 14 -196Q65 -107 0 -93Q-37 -19 0 0M51 2Q158 -41 113 -128Q234 -30 80 4Z',dark+'96');
        for(let i=0;i<5;i++)flower(c,212+i*126,-30-i*i*6,30+i*4,i%2?a+'82':dark+'92',5,i);
      });break;
    case 'balance':
      side(()=>{
        v('M0 0V-136Q105 -69 100 -171Q195 -127 93 -63Q27 -11 64 8Z',haze,t+'57',3);
        v('M0 -127L173 -127L128 -84L202 -84L146 -21L90 -84H128L173 -127L200 -156H0',null,a+'5c',3);
        v('M0 -10Q51 -94 28 -122Q102 -74 43 -27Q30 -15 38 3Z',a+'75');
      });break;
    case 'pudding':
      side(()=>{
        for(const [x,y,r] of [[632,-40,121],[319,15,80],[158,-25,55]]){
          c.save();c.translate(x,y);c.scale(r/100,r/100);
          v('M-83 0V-154H-65Q-66 -213 0 -220Q66 -213 65 -154H83V0Z',haze,t+'6d',3);
          v('M-61 -154H61M-81 -103H81M-39 -154Q-39 -217 0 -220Q39 -217 39 -154',null,a+'66',4);
          for(let n=-2;n<=2;n++)strip(n*26-6,-84,12,65,t+'41');c.restore();
        }
      });gear(c,0,11,90,a+'a5',dark+'75');break;
    case 'fang':
      side(()=>{
        v('M0 12Q-9 -132 102 -166L86 -123L179 -107L153 -80L232 -65L169 -5M-3 -12Q-8 -122 93 -151L76 -108L134 -97',haze,t+'5d',3);
        v('M666 -226L381 -91L489 -124L383 -16L562 -61L713 -18L538 -97Z',beam+'60',snow+'47',3);
        v('M0 -44C10 -178 94 -65 46 -189C159 -104 89 -101 85 -40L96 0Z',dark+'b0',s.spark+'7c',2);
      });break;
    case 'wind':
      side(()=>{
        for(let i=0;i<5;i++)roof(i*79,-17,i===0?1:i===1?.68:.44,true);
        for(const [x,y] of [[262,-85],[327,-71],[415,-56]]){
          strip(x-1,y,3,-y,a+'92');c.save();c.translate(x,y);rotate(c,4,()=>v('M0 0L-3 -22L17 -26Z',t+'bf'),.25);c.restore();
        }
      });break;
    case 'contract':
      side(()=>{
        for(let j=0;j<3;j++)roof(268+j*125,22,[.77,.52,.35][j]);
        roof(131,-10,.93);roof(38,-75,.83);roof(53,-35,.94);
        for(const x of [170,219,420,638]){
          c.save();c.translate(x,0);c.rotate(.13);strip(-3,-141,5,130,dark+'a4');
          strip(-43,-141,88,5,dark+'90');
          v('M-37 -137H37L58 -17L0 -5L-38 -26Z',dark+'7c',a+'a4',2);
          for(let i=0;i<4;i++)strip(-35,-116+i*23,80+i*5,2,a+'b3');c.restore();
        }
      });
      v('M-172 -42L-159 -113L-189 -129H189L159 -113L172 -42H132V-104H-132V-42Z',dark+'91',a+'a3',2);
      v('M-36 -139L0 -175L36 -139L0 -103Z',dark+'91',t+'7c',3);break;
    case 'storm':
      side(()=>{
        roof(360,5,.49);roof(229,2,.74);roof(106,-7,.95);
        for(let j=0;j<4;j++){
          c.save();c.translate(391+95*j,-60-j*27);
          v('M0 0H118Q166 -7 139 -38H32Q-6 -35 16 -11H95',dark+'68',a+'68',5);c.restore();
        }
      });roof(0,-115,.72);roof(0,-65,.92);roof(0,0,1.14);break;
    case 'heart':
      side(()=>{
        for(let j=0;j<6;j++){
          c.save();c.translate(j*122,0);c.scale(1,1-j*.07);
          v('M-80 0V-36Q-77 -77 -43 -99Q-12 -133 0 -166Q12 -133 43 -99Q77 -77 80 -36V0ZM-71 -65H71',haze,a+'54',3);c.restore();
        }
        v('M0 -215L35 -162L20 -128L63 -93L31 -80L85 -47L47 0H0',dark+'66',t+'8b',3);
        v('M0 -116L42 -87L8 -77L52 -40L85 -49L126 -30L61 -1H0',null,t+'8a',6);
      });break;
    case 'fountain':
      side(()=>{
        strip(0,-106,496,101,dark+'8c');
        for(let i=0;i<11;i++)strip(34+40*i,-89,20,69,a+'71');
        gear(c,337,10,116,a+'ac',dark+'93');gear(c,644,-45,149,a+'77',dark+'77');
        v('M444 0L117 -131H72V-161H0V-39Q56 -45 49 4Z',haze,t+'78',4);
        v('M28 -15Q66 -81 121 -68L200 -33L257 -23',null,t+'9f',10);
      });break;
    case 'blaze':
      side(()=>{
        for(let i=0;i<3;i++){
          c.save();c.translate(166+i*59,8);c.scale(.92,1-i*.18);
          v('M-27 3V-90H-40V-123H-16V-109H0V-123H23V-109H32V-123H52V-90H36V3Z',haze,a+'8f',2);c.restore();
        }
        v('M0 19Q160 -37 62 -143Q72 -57 0 -111Q-21 -120 -4 -175Q-118 -74 0 19Z',dark+'91',a+'71',5);
      });gear(c,0,-42,70,dark+'76',a+'53');break;
    case 'lily':
      side(()=>{
        v('M-7 -4H-115L-70 -156Q-103 -125 -132 -162Q-73 -252 -39 -157L-84 -41H0M0 -136H-60V-151H0',haze,a+'af',4);
        for(let i=0;i<5;i++)strip(i*13,-145,4,103,a+'ae');
        for(const x of [135,420,585]){
          c.save();c.translate(x,-27);c.rotate((x%6)*.2);flower(c,0,0,57,t+'95',3);
          v('M-32 0Q-147 -129 -133 -162Q-121 -90 0 -31Z',t+'98');c.restore();
        }
      });break;
    case 'sun':
      side(()=>v('M-11 -13L-73 -151L-189 -181L-111 -67L-159 -25L-67 -45',dark+'6c',foot+'65',8));
      rotate(c,8,()=>v('M-45 -88L0 -152L45 -88Z',dark+'aa'));oval(c,0,0,102,102,null,dark+'77',17);oval(c,0,0,61,61,null,t+'66',9);break;
    case 'dream':
      side(()=>v('M-244 -111L-433 -139L-425 -161L-610 -223L-569 -174L-728 -188L-781 -258L-709 -218L-742 -217L-521 -163L-539 -197Z',a+'c4',t+'5f',4));
      c.save();c.translate(0,-20);rotate(c,3,()=>v('M0 -22C54 -127 133 -24 80 33Q83 -31 24 3Z',dark+'94',a+'70',2));c.restore();break;
    case 'hawk':
      side(()=>v('M0 0Q-115 -86 -119 -163Q-61 -122 -57 -127L-95 -224L-18 -146L0 -178L40 -76L6 -44L-2 -28Z',haze,t+'78',3));
      v('M-57 -140L-20 -118L0 -149L20 -118L57 -140L19 -92L0 -77L-19 -92Z',mid+'8a',t+'93',3);break;
    case 'sakura':
      c.save();c.translate(0,-8);c.rotate(-.2);
      for(let i=0;i<12;i++){
        c.save();c.rotate((i-5.5)*.209);
        v('M0 0L-19 -177L0 -187L19 -177Z',i%2?a+'68':t+'47',t+'81',2);v('M0 0V-136',null,snow+'ab',3);c.restore();
      }
      oval(c,0,0,32,32,a+'95',t+'a2',3);c.restore();break;
    case 'beat':
      side(()=>{
        v('M0 0L-41 -63L-174 -210L-324 -170L-510 -240L-425 -137L-610 -171L-581 -19',null,dark+'62',13);
        for(let i=0;i<20;i++){
          const z=18+Math.abs(Math.sin(i*1.56)*Math.cos(i*.23)*115);
          strip(i*36,-z,29,z,gradient(c,0,-z,0,0,snow+'cc',a+'c8',t+'b9'));
        }
        gear(c,146,-7,112,t+'a7',dark+'80');
      });break;
    case 'garden':
      side(()=>v('M0 0L-84 -96L-141 -52L-226 -130L-205 -33L-179 -63L-117 -39Z',dark+'84',a+'a6',3));
      gear(c,0,-27,124,a+'61',dark+'78');oval(c,0,-28,61,61,t+'88',a+'af',10);break;
    case 'frost':
      side(()=>{
        v('M0 -12L-139 -163Q-133 -94 -86 -61L-201 -88L-124 -27L-149 -4Z',haze,t+'c4',3);
        v('M0 -38Q-149 -175 -244 -160Q-116 -124 -80 -79L-228 -127L-81 -18Z',dark+'ca',a+'93',2);
        v('M0 -17L0 -194L-29 -169L-67 -190L-58 -137L-101 -123L-51 -64Z',rays,t+'8f',4);
        for(let i=0;i<5;i++){
          c.save();c.translate(149+i*115,-36);c.scale(.45+i*.14,.4+i*.19);
          v('M-39 -88Q12 -97 96 -212Q72 -110 2 -81Q51 -137 51 -149Q-19 -97 -39 -88',t+'94',a+'dc',1.4);
          c.restore();
        }
      });
      oval(c,0,-28,87,87,dark+'d0',a+'e5',4);
      oval(c,0,-28,78,78,null,t+'ad',2.6);
      v('M35 -98C-61 -106 -70 -5 -24 20Q-92 -43 -18 -89Q-86 -6 49 6C-14 1 -7 -92 35 -98Z',a+'f7',t+'c0',2);
      spark(c,26,-58,17,t);flake(c,-17,-107,23,snow+'dc',0);break;
    case 'seal':
      side(()=>{
        v('M0 0H98V-65Q168 -112 63 -137L0 -145Z',a+'b9',snow+'93',4);
        v('M21 -94L54 -71L25 -61M34 -36L57 -39L51 -27Z',null,dark+'d1',13);
        v('M126 -58L150 -92L179 -63L141 -41ZM157 -14L184 -30L199 -5Z',null,a+'c6',5);
      });break;
    case 'aegis':
      side(()=>{
        v('M0 0L71 -79L129 -190L120 -111L185 -168L123 -56L176 -76L51 -2Z',haze,t+'70',3);
        v('M-56 8L14 -87L108 -156L43 -89L68 -103L28 -48',null,snow+'92',13);
      });break;
    case 'moon':
      side(()=>v('M0 0L-96 -34Q-70 -36 -125 -87Q-49 -25 -42 -70L0 -104L-9 -144Q49 -118 41 -48Z',haze,t+'86',4));
      oval(c,0,-65,21,21,a+'ce',t+'e0',3);break;
    case 'bloom':
      side(()=>{
        v('M0 -208Q-70 -169 -137 -55Q-117 -59 -212 -68Q-134 -39 -101 -6H0Z',haze,a+'70',5);
        v('M0 0Q-47 -179 -97 -134Q-119 -65 -41 -6Z',a+'bb',t+'8f',3);
      });v('M0 0Q-78 -99 0 -167Q78 -99 0 0Z',rays,t+'91',4);break;
  }
  c.restore();
}

// Decorative water, ribbons, crystals and airborne motes are kept below the
// target line. Tall items appear only at the far sides of the playing field.
function wings(c,s){
  const {id,foot,mid,spark:t}=s;
  const rand=rng(330+s.index*13),flare=mix(t,snow,.3);
  c.save();
  for(let k=0;k<2;k++){
    c.save();c.translate(k===0?0:1600,1000);c.scale(k===0?1:-1,1);
    glow(c,20,-28,493,295,t+'8b');
    const glowColor=gradient(c,0,-90,685,0,flare+'cb',foot+'b7',t+'1f');
    const dim=gradient(c,0,-60,711,0,mid+'8e',foot+'bb',t+'10');
    if(embers.has(id)){
      for(let i=0;i<4;i++){
        c.save();c.translate(329*i,-4);c.scale(1-i*.13,1-i*.11);
        c.rotate(.05+rand()*.21);
        paint(c,'M-54 9C62 -28 48 -166 168 -192Q93 -140 167 -77Q184 -101 239 -128Q161 -43 227 -28C296 23 323 -197 417 -201C351 -163 413 -58 495 -67Q373 -56 281 -34Q203 36 -54 9Z',i%2?dim:glowColor,t+'67',2.4);c.restore();
      }
    }else if(id==='frost'){
      for(let i=0;i<5;i++){
        c.save();c.translate(137*i,0);c.scale(1-i*.12,1-i*.145);
        paint(c,'M-31 -253C4 -181 143 -90 350 -61C177 -44 16 -128 -18 -218Q134 -53 238 -61Q83 -48 41 -101Q-8 -152 -31 -253Z',i%2?dim:glowColor,t+'78',2);
        paint(c,'M31 -191C82 -230 126 -182 152 -153Q55 -150 31 -191ZM82 -136Q119 -124 135 -72Q91 -60 82 -136Z',t+'cc',snow+'b7',1.5);
        c.restore();
      }
    }else if(id==='jade'||id==='beat'){
      for(let i=0;i<3;i++){
        c.save();c.translate(117*i,-50);c.rotate(.32);
        paint(c,'M-86 -162L127 -183L83 -156L194 -83L94 -110L286 -5H0Z',i%2?glowColor:dim,t+'6a',3);c.restore();
      }
    }else if(floral.has(id)){
      for(let i=0;i<3;i++){
        c.save();c.translate(135*i,23);c.rotate(.22*i);
        paint(c,'M0 1Q45 -43 89 -235Q114 -153 62 -88Q197 -164 320 -123Q187 -106 127 -77Q191 -77 262 -18L165 -35L235 17Z',i%2?dim:glowColor,t+'69',2.4);
        c.restore();
      }
    }else if(tidal.has(id)){
      paint(c,'M-60 0C-5 -240 96 -192 80 -111C61 -202 5 -73 193 -25Q101 -84 152 -164Q163 -69 246 -72Q389 -81 436 14Z',glowColor,t+'68',3);
    }
    const layers=id==='moon'?9:id==='contract'?5:3;
    for(let j=0;j<layers;j++){
      const x=256+rand()*219,y=128+rand()*145;
      c.beginPath();c.moveTo(-70,-186+j*23);
      c.bezierCurveTo(96,-y+83,153,-53,x,-53-j*9);
      c.bezierCurveTo(551,-39-j*12,624,-97-j*12,751,27);
      c.bezierCurveTo(571,-61-j*11,x,-16-j*9,352,-18);
      c.quadraticCurveTo(50,9,-70,-145+j*23);
      c.fillStyle=j%2?dim:glowColor;c.globalAlpha=j%2?.49:.67;c.fill();
      c.strokeStyle=j%2?flare+'8c':flare+'cf';c.lineWidth=j===0?3.3:1.3;c.stroke();
    }
    for(let i=0;i<38;i++){
      const u=rand(),x=u*749,y=-(23+rand()*78+Math.pow(1-u,4)*rand()*304);
      c.globalAlpha=.32+rand()*.56;const size=2.6+rand()*16;
      if(i%3===0&&winter.has(id))flake(c,x,y,size*1.4,t,rand()*TAU);
      else if(i%5===0&&floral.has(id))flower(c,x,y,size*1.4,t,5,rand()*TAU);
      else if(i%4===0&&tidal.has(id)){
        oval(c,x,y,size,size,snow+'21',snow+'88',1.4);spark(c,x-size*.44,y-size*.55,size*.37,t);
      }else if((id==='beat'||id==='blaze')&&i%4===0){
        c.save();c.translate(x,y);c.rotate(rand()*5);c.scale(size,size);
        paint(c,'M0 -1L.86 .5H-.86Z',i%2?t:flare,foot,.17);c.restore();
      }else if(i%3===0)spark(c,x,y,size*(id==='aegis'?2.51:1),flare,(rand()-.5)*.48);
      else if(i%4===0||id==='contract')oval(c,x,y,size*.54,size*.16,flare,null,0,rand()*1.4);
      else oval(c,x,y,size*.16,size*.16,t);
    }
    c.restore();
  }
  c.fillStyle=gradient(c,0,876,0,1000,foot+'00',foot+'41',t+'b0');c.fillRect(0,876,1600,124);
  c.restore();
}
function surface(skin,base,width,height){
  const name=[skin.id,skin.top,skin.foot,base,width,height].join('-');
  if(cache.has(name))return cache.get(name);
  // The foreground drawing occupies only the lower half. Cropping the
  // cache avoids allocating and blending an empty layer over the whole sky.
  const cv=document.createElement('canvas');cv.width=width;cv.height=base?height:Math.ceil(height/2);
  const c=cv.getContext('2d');c.translate(0,cv.height-height);
  c.scale(width/1600,height/1000);c.lineJoin='round';c.lineCap='round';
  if(base)sky(c,skin);
  else {
    c.fillStyle=gradient(c,0,640,0,1000,skin.foot+'00',skin.foot+'39',skin.foot+'ca');
    c.fillRect(0,640,1600,360);
    architecture(c,skin);wings(c,skin);
  }
  if(cache.size>=4)cache.delete(cache.keys().next().value);
  cache.set(name,cv);return cv;
}
function paintSurface(c,w,h,s,base){
  // Cards are painted straight into the thumbnail. A large backing store
  // lives only for the current view. Screen resizing never grows the cache.
  if(w<=500&&h<=300){
    c.save();c.scale(w/1600,h/1000);c.lineJoin='round';c.lineCap='round';
    if(base)sky(c,s);
    else {
      c.fillStyle=gradient(c,0,620,0,1000,s.foot+'00',s.foot+'68',s.foot+'ed');
      c.fillRect(0,620,1600,380);architecture(c,s);wings(c,s);
    }
    c.restore();return;
  }
  const {w:ww,h:hh}=surfaceSize(w,h,1.12);
  const layer=surface(s,base,ww,hh),height=h*layer.height/hh;
  c.drawImage(layer,0,h-height,w,height);
}
export function scoreSky(c,w,h,skin){paintSurface(c,w,h,skin,true);}
export function scoreGround(c,w,h,s,ms,simple,media,override,bright){
  c.save();const strength=c.globalAlpha*(media?.79:1);
  c.globalAlpha=strength;
  paintSurface(c,w,h,s,false);
  if(override||bright){
    c.globalCompositeOperation='screen';
    glow(c,w*.5,h*1.1,w*.86,h*.32,(override||s.spark)+(override?'cb':'54'));
  }
  if(!simple)for(let i=0;i<18;i++){
    const p=((ms*.000124+i*.613)%1+1)%1;
    const pos=(i*137.83%769)/1600;
    const x=w*(i%2?pos:1-pos)+Math.sin(p*4+i)*h*.047;
    const y=h*(1.04-p*(.13+.3*(1-pos*1.72)));
    const r=h*(.003+.0016*(i%8));
    c.globalAlpha=strength*Math.sin(p*Math.PI)*.94;
    if(winter.has(s.id))flake(c,x,y,r,s.spark,p);
    else if(embers.has(s.id)||floral.has(s.id))oval(c,x,y,r,r*.32,s.spark,null,0,p*2+3*i);
    else if(tidal.has(s.id)){oval(c,x,y,r,r,snow+'24',s.spark+'ad',1.3);spark(c,x-r*.46,y-r*.56,r*.35,snow);}
    else spark(c,x,y,r,s.spark,p*1.34);
  }
  c.restore();
}
