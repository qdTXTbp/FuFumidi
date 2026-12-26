// Original sleeve illustrations. All coordinates are in 500-high
// engraving units so the artwork can expand horizontally without stretching.
// These are record covers only. Nothing here is assigned to the play stage.
import { RHYTHM_LIBRARY as ink, RHYTHM_INK as accent } from '../palette.js';
import { libraryIndex } from './library.js';

const plates = {
  sky:    ['ocean','sky','peach','sand','turquoise','steel','midnight'],
  sail:   ['steel','bay','surf','cream','mint','teal','spruce'],
  rain:   ['midnight','steel','mauve','peach','violet','midnight','ink'],
  night:  ['ink','midnight','ocean','rose','steel','midnight','ink'],
  citrus: ['plum','rose','ember','sand','coral','mauve','plum'],
  glass:  ['purple','evening','lilac','petal','evening','steel','midnight'],
  reed:   ['spruce','sage','mint','cream','surf','sage','spruce'],
  pixel:  ['midnight','purple','rose','peach','lilac','purple','midnight'],
  radio:  ['plum','purple','rose','lemon','rose','plum','ink'],
  beam:   ['ink','midnight','steel','peach','lilac','steel','ink'],
  storm:  ['ink','midnight','teal','surf','bay','steel','midnight'],
  tide:   ['midnight','ocean','sky','blush','surf','ocean','midnight'],
  polar:  ['ink','midnight','teal','surf','lilac','steel','midnight'],
  garden: ['sage','mint','sand','cream','mint','sage','spruce'],
  orbit:  ['ink','purple','evening','lilac','lilac','steel','midnight'],
  feather:['coral','peach','sand','cream','sage','teal','spruce'],
  chapel: ['evening','sky','lilac','cream','surf','steel','midnight'],
  serpent:['spruce','sage','ember','lemon','mint','teal','spruce'],
  harp:   ['plum','mauve','peach','sand','rose','evening','plum'],
  carnival:['steel','bay','sky','petal','sand','rose','plum']
};
const prints = {
  'selection-11':'polar','selection-13':'garden','selection-14':'orbit','selection-15':'feather',
  'selection-16':'chapel','selection-17':'serpent','selection-18':'harp','selection-19':'carnival'
};
const illustrations=Object.keys(plates);
export function sleeveScene(item){
  if (Object.hasOwn(prints,item.id)) return prints[item.id];
  // Step through every illustration before repeating it. Offset the sequence
  // between blocks so neighbours in a long playlist stay easy to distinguish.
  if(item.batch&&Number.isInteger(item.i)&&item.i>=19){
    const index=item.i-19;
    return illustrations[(index*7+Math.floor(index/illustrations.length)*3)%illustrations.length];
  }
  return Object.hasOwn(plates,item.scene) ? item.scene : illustrations[libraryIndex(item)%illustrations.length];
}
export const sleeveColors = scene => (plates[scene] || plates.sky).map(key => ink[key]);
export const libraryInk = Object.fromEntries(Object.entries(ink).map(([k,v]) => ['--lib-'+k,v]));

export function paintSleeve(c, width, height, scene = 'sky', identity = '') {
  const id = libraryIndex({key:identity || scene});
  const colors = sleeveColors(scene);
  if (identity.startsWith('song-')) {
    // Related pressings share the illustration. A second palette varies the
    // light in the sky while the ground and silhouettes retain their contrast.
    const tint=sleeveColors(illustrations[(id>>>9)%illustrations.length]);
    for(const i of [0,1,2,3]){
      const rgb=[1,3,5].map(at=>Math.round(parseInt(colors[i].slice(at,at+2),16)*.62+parseInt(tint[i].slice(at,at+2),16)*.38));
      colors[i]='#'+rgb.map(n=>n.toString(16).padStart(2,'0')).join('');
    }
  }
  const [zenith,blue,dusk,light,water,deep,dark]=colors;
  const { cream,lemon,honey,blush,ember,plum,coral,midnight,surf,teal,steel,sage,peach } = ink;
  const W = width * 500 / height, C = W / 2, Y = 325;
  const wide = W > 690, detail = width > 300;
  let seed = id % 2147483646 + 1;
  const rand = () => ((seed = seed * 48271 % 2147483647) / 2147483647);
  c.save();
  c.scale(height / 500, height / 500);
  c.lineJoin = c.lineCap = 'round';
  function path(d,color,stroke,size=1) {
    const p = new Path2D(d);
    if (color) { c.fillStyle = color; c.fill(p); }
    if (stroke) { c.strokeStyle = stroke; c.lineWidth = size; c.stroke(p); }
  }
  function shape(x,y,s,draw,angle=0) {
    c.save(); c.translate(x,y); c.scale(s,s); c.rotate(angle); draw(); c.restore();
  }
  function rect(x,y,w,h,color) { c.fillStyle=color; c.fillRect(x,y,w,h); }
  function line(x,y,u,v,color,size=1) {
    c.beginPath(); c.moveTo(x,y); c.lineTo(u,v);
    c.strokeStyle=color; c.lineWidth=size; c.stroke();
  }
  function dot(x,y,r,color,ry=r,angle=0) {
    c.beginPath(); c.ellipse(x,y,r,ry,angle,0,Math.PI*2);
    c.fillStyle=color; c.fill();
  }
  function gradient(x,y,u,v,...stops) {
    const g=c.createLinearGradient(x,y,u,v);
    stops.forEach((s,i) => g.addColorStop(i/(stops.length-1),s)); return g;
  }
  function glow(x,y,r,color,alpha=.8) {
    const g=c.createRadialGradient(x,y,0,x,y,r);
    g.addColorStop(0,color); g.addColorStop(1,color+'00');
    c.save(); c.globalAlpha *= alpha; dot(x,y,r,g); c.restore();
  }
  function star(x,y,r,color=cream) {
    shape(x,y,r,() => path('M-1 0Q-.08-.08 0-1.58Q.08-.08 1 0Q.08.08 0 1.58Q-.08.08-1 0',color));
  }
  function waterline(x,y,s,color) {
    for (let i=0;i<6;i++) {
      const t=(i+1)*s, a=t*3+rand()*18;
      rect(x-a,y+i*2.5*s,2*a,.55*s,color);
    }
  }
  function goldBird(x,y,s) {
    shape(x,y,s,() => path('M-19-3Q-8-4-1 3Q5-7 22-10Q5-4 0 7Q-6 0-19-3',cream));
  }
  function boat(x,y,s) {
    shape(x,y,s,()=>{
      path('M-39 0L42-4L25 7H-27Z',dark);
      line(0,1,0,-82,dark,2);
      path('M-3-74Q-16-27-38-5L-3-7Z',cream);
      path('M3-64L32-11L4-10Z',light);
      path('M-3-74Q-8-27-20-6L-3-7Z',blush+'88');
      path('M1-81L22-74L1-72Z',coral);
      line(-26,2,26,0,ember,1.4);
      waterline(0,9,1.2,cream+'99');
    });
  }
  const sunX = C + (wide ? W*.087 : 38);
  const sunY = scene==='night' || scene==='beam' ? 128 : 184;
  const sunR = scene==='storm'?68:scene==='radio'||scene==='citrus'?83:53;
  rect(0,0,W,Y+2,gradient(0,-70,0,Y,zenith,blue,dusk,light));
  if (scene==='tide' || scene==='beam') {
    const g=gradient(0,0,0,260,ink.mint+'00',surf+'70',ink.lilac+'00');
    path('M-5 130Q170 80 259 123T549 120T863 86T1450 70V-30H-5Z',g);
  }
  for(let i=0;i<(detail?165:65);i++) {
    const x=rand()*W, y=rand()*288;
    dot(x,y,.4+rand()*.95,cream+'ae');
    if(i%17===0)star(x,y,1+rand()*3.5);
  }
  glow(sunX,sunY,sunR*3.9,light,.64);
  dot(sunX,sunY,sunR,gradient(sunX,sunY-sunR,sunX,sunY+sunR,cream,light));
  if (scene==='night' || scene==='beam') {
    dot(sunX-13,sunY-12,sunR*.96,gradient(0,56,0,192,zenith,blue));
  }
  // Soft cumulus banks. Lit and shaded contours share the same silhouette.
  for (let i=0;i<(wide?21:12);i++) {
    const x=rand()*W, y=35+rand()*218, s=.32+rand()*.77;
    if (Math.abs(x-sunX)<sunR*.9) continue;
    shape(x,y,s,()=>{
      const d='M-115 0L-75-4Q-67-17-43-12Q-36-30-14-27Q1-64 30-26Q49-26 59-10Q77-17 88-6L134-1L41 2Z';
      path(d,light+'68'); c.translate(1,5); path(d,blue+'5a');
      line(7,7,107,7,cream+'7d',2); line(-122,-1,-87,-1,cream+'7d',1.5);
    });
  }
  function ridge(y,amplitude,color) {
    let d='M-10 '+y;
    for(let x=0;x<W+65;x+=22) {
      const dy=(.43+Math.sin(x/77+amplitude)*.17+Math.cos(x/37)*.13+rand()*.45)*amplitude;
      d+='L'+x+' '+(y-dy);
    }
    path(d+'V'+(y+4)+'H-10Z',color);
  }
  ridge(Y,100,deep+'5e'); ridge(Y,65,dark+'51'); ridge(Y,38,deep+'aa');
  rect(0,Y,W,176,gradient(0,Y,0,505,water,deep,dark));
  line(0,Y,W,Y,cream+'91',1.4);
  for(let i=0;i<(detail?440:180);i++) {
    const x=rand()*W, depth=rand(), y=Y+depth*175;
    const lit=Math.abs(x-sunX)<(sunR*.43+depth*83)*rand();
    rect(x,y,rand()*(9+depth*28),rand()*(.8+depth*2.1)+.25,lit?cream+'c7':i%3===0?blue+'6c':cream+'42');
  }
  function skyline(y,scale,shade) {
    let x=-4;
    while(x<W) {
      const w=(19+rand()*31)*scale, h=(31+rand()*123)*scale;
      rect(x,y-h,w,h,shade);
      if(rand()>.53) {
        rect(x+w*.28,y-h-7,w*.38,7,shade);
        line(x+w*.46,y-h-7,x+w*.46,y-h-30,shade,1.5);
      }
      for(let j=6;j<h-4;j+=10*scale)for(let k=4;k<w-4;k+=7*scale) {
        if(rand()>.5)rect(x+k,y-h+j,3*scale,4*scale,(rand()>.32?light:surf)+'a2');
      }
      for(let i=0;i<5;i++)rect(x+rand()*w,y+rand()*74,1+rand()*5,2+rand()*26,light+'54');
      x+=w+.4;
    }
  }
  function coastTown(x,y,scale,direction=1) {
    shape(x,y,scale,()=>{
      c.scale(direction,1);
      path('M-10-140Q54-115 77-77T177-28L265 8L-10 16Z',teal);
      for(let i=0;i<54;i++) {
        const x=rand()*194, y=-rand()*Math.max(3,121-x*.63);
        dot(x,y,7+rand()*18,rand()>.5?sage:teal,6+rand()*15);
      }
      for(let i=0;i<17;i++) {
        const x=rand()*198, y=-rand()*Math.max(3,72-x*.41);
        shape(x,y,.36+rand()*.46,()=>{
          rect(-24,-25,47,25,cream); rect(-24,-25,19,25,ink.blush);
          path('M-31-25L-12-44H14L32-25Z',i%3===0?coral:ink.clay);
          path('M-6-25H29L13-41Z',ink.ember);
          rect(-17,-17,7,8,teal); rect(5,-15,8,15,ink.plum);
        });
      }
      for(let i=0;i<5;i++) {
        const dx=rand()*163;
        dot(dx,-29,5+rand()*4,dark,39+rand()*24);
      }
      path('M-3 4Q124-4 261 8Q188 16 62 16L-5 19Z',dark);
      line(22,19,207,11,lemon,1);
    });
  }
  function terrace() {
    rect(0,402,W,110,gradient(0,402,0,510,dark,ink.ink));
    rect(0,400,W,2,light);
    for(let x=0;x<W+35;x+=31) {
      rect(x,345,3,56,dark); rect(x-2,393,7,5,dark); dot(x+2,345,3,light);
      line(x,405,C+(x-C)*1.7,502,ink.steel+'98');
    }
    rect(0,343,W,3,dark); rect(0,367,W,2,dark);
    line(0,342,W,342,light,2);
    for(const y of [413,436,475]) line(0,y,W,y,ink.steel+'88');
  }
  function piano(x,y,s) {
    shape(x,y,s,()=>{
      dot(-2,0,143,midnight+'70',13);
      for(const dx of [-88,-9,90]) {
        path('M'+(dx-7)+'-78h14l-4 72h-6Z',dark);
        line(dx-5,-68,dx-2,-10,ink.brass,1.4);
        dot(dx,-5,4,ink.brass);
      }
      path('M-106-103Q-55-106-18-104L93-105Q129-93 118-75Q102-65 60-67L-98-67Z',gradient(0,-104,0,-66,ink.steel,midnight,ink.ink),dark,2);
      path('M-93-105L99-191Q128-192 130-172Q117-126 76-110L-64-101Z',gradient(0,-192,0,-100,ink.midnight,ink.steel,ink.midnight),dark,2);
      path('M-89-105L98-189Q123-190 130-175L104-182L-74-103Z',ink.brass);
      line(61,-103,93,-176,dark,4);
      line(-98,-69,110,-71,ember,1.5);
      path('M-122-94H-26L-17-78H-128Z',dark,ink.honey,1.2);
      path('M-121-92H-29L-21-83H-125Z',cream);
      for(let j=0;j<22;j++) {
        const dx=-118+j*4;
        line(dx,-92,dx-1,-85,dark,j%3?2:1);
      }
      path('M-90-104L-94-129Q-75-134-65-126Q-48-135-35-130L-37-105H-90Z',cream,ink.brass);
      for(let j=0;j<4;j++) {
        line(-88,-124+j*4,-69,-122+j*4,ink.steel);
        line(-60,-122+j*4,-42,-125+j*4,ink.steel);
      }
      rect(-142,-52,55,10,dark);rect(-139,-42,5,37,dark);rect(-99,-42,5,37,dark);
      line(-142,-52,-90,-52,ink.rose,3);
      star(-100,-105,5);
    });
  }
  if(scene==='sky') {
    coastTown(W,304,.95,-1);coastTown(0,337,.94);
    boat(C+157,361,.71); boat(C+72,340,.31);
    terrace(); piano(C-(wide?75:15),416,wide?1.2:1);
    for(const side of [0,W])shape(side,0,1,()=>{
      c.scale(side===0?1:-1,1);
      path('M-4-2H132Q138 104 27 237Q90 348 46 463L-5 486Z',cream+'9c');
      path('M0 0H112Q111 143 16 236Q58 361 18 451H0Z',peach+'cb');
      path('M112 0Q113 96 24 228Q61 307 46 443',null,cream,4);
      path('M43 0Q69 104 15 222L0 249V0Z',cream+'b7');
      path('M0 246L36 228L39 244L0 256Z',ink.brass);
      line(33,236,51,283,honey,2); dot(51,284,4,honey,10);
    });
    for (let j=0;j<3;j++) goldBird(C-86-j*33,111+Math.sin(j*5)*23,.94-j*.18);
  }
  if(scene==='sail') {
    boat(C-176,339,.42);boat(C+180,327,.34);
    shape(C,340,wide?1.32:1,()=>{
      dot(2,36,140,dark+'56',9);
      path('M-156-62L-92-59L-33-128L25-96L70-119L97-55L160-66L85 26L-86 30Z',ink.brass);
      path('M-141-58L-83-57L-30-125L24-95L96-53L160-66L83 25L-81 28Z',blush);
      path('M-81-26L-30-125L23-93L52-34Z',cream);
      path('M-156-62L30-25L-84 31Z',cream);
      path('M-84 31L159-65L83 26Z',accent.ice);
      path('M-84 31L159-65L73-18Z',ink.sky+'57');
      path('M30-73L70-118L96-50Z',ink.peach);
      line(-151,-60,-84,27,light,3);
      waterline(-5,34,4,cream+'9e');star(156,-65,7);
    });
    for(let i=0;i<3;i++)shape(C-131+i*35,108-i*17,.7-i*.1,()=>{
      path('M-43-5L54-20L-18 22L-18 4Z',cream);path('M-18 4L54-20L-14 14Z',ink.sky);
    });
    path('M-22 60Q170 298 '+C+' 46T'+W+' 67',null,cream+'91',1.5);
  }
  if (['rain','radio','night'].includes(scene)) skyline(Y,.85,dark);
  if (scene==='rain') {
    rect(0,382,W,118,gradient(0,382,0,500,ink.steel,midnight));
    for (let j=0;j<180;j++) {
      const x=rand()*W,y=385+rand()*112;
      line(x,y,x+rand()*58,y,rand()<.4?ink.lilac+'80':peach+'36',1+rand()*2);
    }
    for(const x of [C-164,C+170]) {
      const y=x<C?149:213;
      rect(x-3,y,6,403-y,dark);rect(x-7,381,14,20,dark);
      glow(x,y,78,lemon,.85);
      shape(x,y,1,()=>{
        path('M-21-23H21L12 24H-12Z',cream,midnight,4);
        path('M-26-23L0-46L26-23Z',midnight);
        line(0,-21,0,24,dark,2);
      });
    }
    shape(C,304,wide?1.25:1,()=>{
      c.rotate(-.2);
      path('M0-130V75Q0 104 21 97Q30 93 26 78',null,ink.ink,7);
      path('M-138 0Q-110-108 0-119Q110-108 138 0Q112-15 80 0Q30-22 0 0Q-35-23-80 0Q-113-16-138 0',ink.clay);
      path('M-138 0Q-105-108 0-119Q-66-77-80 0Q-113-16-138 0',ink.ember);
      path('M-80 0Q-66-81 0-119V0Q-35-23-80 0',ink.coral);
      path('M0 0V-119Q75-79 80 0Q30-22 0 0',ink.rose);
      path('M-138 0Q-110-108 0-119Q110-108 138 0',null,blush,3);
      for(const dx of [-138,-80,0,80,138])dot(dx,0,2.9,cream);
      star(0,-118,6);
    });
    for(let n=0;n<290;n++) {
      const x=rand()*W,y=rand()*500;line(x,y,x-6,y+18,cream+'65',rand()*1.4);
    }
  }
  if(scene==='night') {
    for(let x=-90;x<W;x+=149) {
      path('M'+x+' 384v-98h152v99h-24q-52-136-107 0Z',dark);
      line(x,191,x,286,dark,4);line(x-3,201,x+93,201,dark,4);
    }
    line(0,191,W,191,dark,1.5);
    rect(0,274,W,18,midnight);line(0,282,W,282,peach,2);
    const front=C+136;
    for(let j=0;j<Math.ceil(W/132);j++)shape(front-j*138,232,1,()=>{
      path(j===0?'M-123-20H-8Q6-20 34 14Q43 29 16 32H-127Z':'M-133-20H-2V32H-133Z',ink.parchment);
      path(j===0?'M-128 9H28L36 25H-128Z':'M-133 9H-2V25H-133Z',ink.clay);
      for(let k=0;k<6;k++){
        const x=-119+k*19;
        rect(x,-12,15,17,ink.steel);rect(x+2,-11,12,15,k%4===3?ink.ink:ink.lemon);
        line(x+10,-11,x+10,4,ink.sand);
      }
      for(const x of [-101,-25]) {dot(x,35,7,dark);dot(x,35,3,ink.steel);}
      if(!j){
        path('M-3-15Q9-9 26 5H-3Z',dark);
        path('M29 18L226-8V73L33 26Z',cream+'54');
        glow(34,18,33,lemon);dot(32,17,4,cream);
      }
    });
    goldBird(C-143,106,.52);
  }
  if(scene==='citrus') {
    coastTown(0,326,1.18);boat(C+92,342,.67);boat(C+165,330,.28);
    for(let j=0;j<4;j++)goldBird(C-j*21,117+42*Math.sin(j),.68-j*.1);
    function branch(x,y,flip) {
      shape(x,y,1,()=>{
        c.scale(flip,1);
        path('M-15-8Q59 70 186 87Q96 86 46 155Q80 80-18 35Z',dark);
        for(let j=0;j<25;j++) {
          const dx=rand()*183,dy=dx/3+rand()*93-31;
          shape(dx,dy,.8+rand()*.64,()=>{
            path('M0 0Q-15-33 45-49Q35 0 0 0Z',j%3?sage:ink.spruce);
            line(2,-2,38,-44,lemon+'66',1.4);
          },rand()*Math.PI*.9-.8);
        }
        for(const [x,y,r] of [[81,104,44],[153,114,34],[36,155,28]]) {
          dot(x,y,r,gradient(x-r,y-r,x+r,y+r,lemon,ember,ink.clay));
          dot(x-13,y-8,r*.18,cream+'90',r*.08,-.45);
          shape(x,y-r+5,.63,()=>path('M-17 4L0-2L19 6L8-4L13-23L-2-8L-9-17L-8-8Z',sage));
          for(let j=0;j<24;j++)dot(x-14+rand()*26,y+rand()*r*.72,.65,lemon+'84');
        }
      });
    }
    branch(W,-6,-1);branch(0,-28,1);
    path('M0 449Q157 386 '+C+' 455T'+W+' 453V515H0Z',ink.plum);
    for(let j=0;j<44;j++) {
      const x=rand()*W;
      dot(x,434+rand()*47,rand()*24,rand()>.6?ink.teal:ink.spruce,rand()*46,rand()*3);
    }
  }
  if (scene==='glass') {
    for(let j=-Math.ceil(C/143);j<=Math.ceil(C/143);j++) {
      const x=C+j*143;
      shape(x,0,1,()=>{
        path('M-70 346V82Q-70 29 0-16Q70 29 70 82V346',gradient(0,10,0,350,ink.violet+'bd',ink.lilac+'80',ink.petal+'7c'),midnight,12);
        path('M-61 346V83Q-61 36 0-4Q61 36 61 83V346',null,cream,2);
        path('M-64 88Q0 30 64 88Q0 150-64 88M0 3L-30 88L0 165L30 88Z',null,cream+'c9',2.3);
        for(const x of [-33,0,33])line(x,121,x,346,ink.violet,3);
        rect(-76,70,17,11,ink.brass);rect(-75,317,11,44,midnight);
      });
    }
    rect(0,346,W,154,gradient(0,346,0,505,ink.lilac,midnight));
    for(let i=-6;i<=6;i++)path('M'+(C+i*104)+' 346l-34 0L'+(C+(i-.2)*228)+' 500H'+(C+i*228)+'Z',cream+'3e');
    shape(C,196,1,()=>{
      line(0,-196,0,-36,honey,5);
      for(const [i,y] of [[0,-53],[1,18],[2,90]]) {
        const radius=65+i*42;
        glow(0,y,155,lemon,.22);
        path('M-'+radius+' '+y+'Q0 '+(y+64)+' '+radius+' '+y,null,ink.brass,5);
        for(let j=-3;j<=3;j++) {
          const x=radius*j/3,cy=y+29*(1-(j/3)**2);
          line(x,cy-18,x,cy,cream,6);
          dot(x,cy-24,3,lemon,7);
          glow(x,cy-24,21,lemon,.8);
          line(x,cy,x,cy+20,honey,1.5);star(x,cy+24,5);
        }
        line(-radius,y,0,-139+i*72,lemon,1.5);line(radius,y,0,-139+i*72,lemon,1.5);
      }
    });
  }
  if (scene==='reed') {
    for(let i=0;i<9;i++)shape(rand()*W,Y,rand()*.59+.42,()=>{
      const h=136+rand()*148;
      path('M-72 0Q-41-57-28-'+h+'Q-5-'+(h+42)+' 25-'+h+'Q30-70 54 0Z',gradient(0,-h,0,0,teal,ink.sage+'48'));
    });
    shape(C+51,322,1,()=>{
      path('M-109 12L-82-15L-31-26L57-19L97 7Z',dark);
      rect(-30,-104,60,88,dark);
      line(0,-158,0,-99,dark,3);
      for(let i=0;i<3;i++)shape(0,-39-i*30,1-i*.11,()=>{
        rect(-44,-10,88,27,dark);rect(-28,0,56,15,ink.sand);
        for(let j=-2;j<=2;j++)rect(j*11-1.5,0,3,16,dark);
        path('M-65-15Q-38-4 0-40Q40-3 65-15Q51 0 0-2Q-51 0-65-15',dark,sage);
      });
      waterline(-15,16,3,cream);
    });
    for(const sign of [-1,1])shape(sign===1?0:W,0,1,()=>{
      c.scale(sign,1);
      for(let j=0;j<5;j++) {
        const x=j*23+3;
        for(let y=0;y<=510;y+=80) {
          const dx=x-y*.18;
          line(dx,y,dx-13,y+77,j%2?sage:dark,12-j);
          line(dx-8,y,dx+7,y,ink.mint,2);
          if(rand()>.68)continue;
          shape(dx,y,.82+rand()*.6,()=>{
            path('M0 0Q77-8 129 33',null,dark,2);
            for(let i=1;i<6;i++){
              shape(i*22,i*i,.72+rand()*.42,()=>path('M0 0Q30 8 39 53Q27 26 0 0',i%2?dark:sage),rand()*1.7-1.2);
            }
          });
        }
      }
    });
    boat(C-59,371,.45);
  }
  if (scene==='pixel') {
    for(let y=173;y<259;y+=14)rect(sunX-60,y,120,4,ink.purple+'a8');
    for(let x=0;x<W;x+=21){
      const h=21*(1+Math.floor(rand()*5));
      rect(x,Y-h,21,h,ink.midnight);rect(x,Y-h,18,3,ink.rose);
      for(let y=Y-h+7;y<Y-9;y+=9)rect(x+3,y,7,4,rand()>.43?surf:peach);
    }
    for(let x=-W;x<=2*W;x+=97)line(C+(x-C)*.22,Y,x,500,ink.lilac+'80',2);
    for(let y=Y;y<500;y+=3+(y-Y)/4)line(0,y,W,y,ink.lilac+'86',1.6);
    shape(C,291,9,()=>{
      rect(-13,-2,16,2,ink.charcoal);
      rect(-9,-5,9,3,cream);
      rect(-6,-8,5,3,ink.mint);
      rect(-6,-10,2,2,cream);
      for(let j=0;j<5;j++) {
        const x=(4-j)*2;
        rect(-16+x,-2+j,27,1,j===0?cream:j===1?honey:ink.coral);
        rect(-23+x,3+j,19-j*2,1,j%2?surf:cream);
      }
      for(const x of [-10,-5,0,5,10])rect(x,0,2,1,midnight);
      rect(-24,3,30,1,surf);
      rect(-8,-13,1,9,ink.midnight);rect(-7,-13,5,2,lemon);
      for(let i=0;i<11;i++)rect(-20+rand()*12,-1-rand()*3,1,1,cream);
    });
  }
  if(scene==='radio') {
    const x=C-42;
    shape(x,390,1,()=>{
      path('M-70 0L-26-144L-5-248L5-248L27-145L72 0H41L0-145L-40 0Z',midnight);
      for(let i=0;i<5;i++) {
        const top=-45*i;
        const w=58-i*11;
        line(-w,top,w-8,top-44,dark,7);
        line(w,top,-w+8,top-44,dark,7);
        line(-w,top,w,top,ink.rose,2);
      }
      rect(-31,-202,62,14,midnight);rect(-28,-199,56,3,lemon);
      line(0,-265,0,-246,dark,5);dot(0,-274,8,cream);glow(0,-274,48,honey,.94);
      for(let r=33;r<108;r+=27) {
        c.lineWidth=4.8-r*.018;c.strokeStyle=cream+'c9';
        for(const phase of [0,Math.PI]) {
          c.beginPath();c.arc(0,-274,r,-.81+phase,.81+phase);c.stroke();
        }
      }
      star(0,-274,11);
    });
    path('M0 402Q'+C+' 300 '+W+' 408V506H0Z',dark);
    for(let i=0;i<61;i++){
      const x=rand()*W;
      rect(x,420+rand()*51,rand()*7+2,3,rand()>.34?peach:ink.lilac);
    }
  }
  if (scene==='beam') {
    shape(C-31,365,1,()=>{
      path('M-187 10L-80-27L-23-61L64-37L116 0L172 23L30 18Z',dark);
      path('M-49-26L-22-189H22L50-26Z',cream);
      path('M2-190L23-189L50-27L6-25Z',ink.steel+'a0');
      for(let i=0;i<3;i++) {
        const w=25+i*9, y=-174+i*54;
        path('M-'+w+' '+(y+8)+'L'+w+' '+(y-12)+'l4 20L-'+(w+5)+' '+(y+28)+'Z',ink.clay);
      }
      rect(-31,-196,62,10,midnight);rect(-20,-235,40,39,light);
      for(let i=-1;i<2;i++)rect(i*18-2,-239,4,43,dark);
      path('M-32-235L0-264L32-235Z',ink.clay);
      line(0,-277,0,-263,dark,3);dot(0,-281,3,honey);
      path('M0-225L970-402V-184L0-213L-970-17V-216Z',gradient(-470,-200,470,-200,light+'00',cream+'a8',light+'00'));
      glow(0,-215,79,lemon,.92);star(0,-215,10);
      rect(-9,-65,18,39,midnight);rect(-7,-144,13,20,midnight);
      waterline(12,24,6,light+'9e');
    });
    boat(C+168,400,.37);
  }
  if (scene==='storm') {
    for(let i=0;i<8;i++) {
      const x=rand()*W;
      shape(x,323,.45+rand()*.53,()=>{
        path('M-84 14L0-194L102 14Z',dark);
        path('M0-194L102 14H17Z',deep);
        path('M-32-115L0-194L41-111L12-136L4-121L-10-151Z',accent.ice);
      });
    }
    for(let j=0;j<4;j++)shape(sunX-31+j*13,59+j*23,1,()=>{
      path('M-370-84Q-218 68-71 39Q138-18 216 39T464 41Q254 125 74 67Q-117 48-189 111Z',j%2?ink.steel+'97':midnight+'a8');
    });
    shape(C,108,1,()=>{
      path('M32 0L-69 131L-8 114L-87 260L44 88L-21 102Z',cream,surf,4);
      glow(0,113,108,surf,.55);star(-42,116,9);
    });
    for(let i=0;i<165;i++){
      const x=rand()*W,y=rand()*493;
      line(x,y,x-17,y+22,surf+'70',1.5);
    }
  }
  if(scene==='tide') {
    for(let x=0;x<W;x+=82)shape(x,126+rand()*68,1,()=>{
      path('M-45-62L0 0L-124-86Z',cream+'60');
      star(0,0,4.6);
    });
    shape(C+16,303,wide?1.2:.93,()=>{
      path('M-176-54Q-100-81-42-58Q-52-92-112-124Q-59-131 28-76C83-64 106-11 136-59Q158-102 182-74Q169-52 148-40Q172-41 180-15Q131 0 120-37Q45 65-92 43Q-149 38-176-54Z',gradient(0,-70,0,50,midnight,steel),accent.ice,1.5);
      path('M-176-54Q-119 3 29-22Q66-19 116-38Q51 58-92 43Q-149 38-176-54Z',ink.surf+'c0');
      path('M-162-42Q-97 10 24-15M-152-28Q-107 13 19-8M-145-18Q-78 29 19-2',null,cream+'91',1.6);
      path('M-63-18Q-42 82 46 96Q-10 28 3-14Z',deep,ink.sky,1.5);
      dot(-107,-41,5,accent.ice);dot(-107,-41,3,midnight);
      for(let j=0;j<31;j++)dot(-66+rand()*102,-32-rand()*24,rand()*2,surf+'ae');
      star(-23,-61,6);
    },-.11);
    boat(C-149,374,.46);
    for(let i=0;i<4;i++)goldBird(C+131+i*13,122-i*i*7,.46);
  }
  // Each second printing has a different focal object and its own plate.
  if(scene==='polar') {
    rect(0,0,W,324,gradient(0,0,0,325,zenith,blue,dusk,light));
    const glowLine=gradient(0,38,0,303,ink.mint+'00',ink.mint+'a9',surf+'10');
    for(let i=0;i<170;i++){
      const x=i*W/169;
      const y=86+Math.cos(x*.015)*39+Math.sin(x*.028)*18;
      line(x,y-90,x+47,y+105+rand()*45,glowLine,2.7);
    }
    for(let i=0;i<119;i++)star(rand()*W,rand()*210,.5+rand()*2);
    for(let i=0;i<6;i++){
      const p=[[-212,60],[-134,-13],[-54,5],[12,-43],[73,-39],[128,-5],[195,-55]];
      line(C+p[i][0],143+p[i][1],C+p[i+1][0],143+p[i+1][1],cream+'9e',1.4);
      star(C+p[i][0],143+p[i][1],4);
    }
    glow(C+12,100,100,surf);star(C+12,100,26);star(C+195,88,5);
    ridge(326,119,steel+'ad');ridge(351,93,deep);
    path('M-2 402Q'+C+' 322 '+(W+2)+' 410V510H-2Z',dark);
    shape(C-45,262,1.18,()=>{
      path('M-6 0L-74 99H-66L-3 17L-1 103H6L5 18L74 99H84L8 0Z',dark,honey,1);
      rect(-15,-3,32,11,ink.tobacco);
      shape(0,-11,1,()=>{
        path('M-96 5L-96-4L61-17V17Z',gradient(0,-17,0,15,midnight,honey,ink.tobacco),midnight,1.5);
        for(const x of [5,54,67])rect(x,-18,6,35,dark);
        rect(-116,-5,23,11,midnight);dot(73,0,5,cream,16);glow(81,-2,33,lemon,.6);
      },-.67);
      dot(0,0,11,dark);dot(0,0,5,honey);
    });
  }
  if(scene==='garden'){
    for(let j=0;j<3;j++)shape(C,265,1+j*.37,()=>{
      path('M-153 113V-34Q-151-132 0-211Q152-132 153-34V113',null,deep,7);
      path('M-144 113V-32Q-138-126 0-200Q138-126 144-32V113',null,cream,1.5);
    });
    for(let side of [-1,1])for(let i=0;i<46;i++) {
      const x=C+side*(128+rand()*(W*.55-127));
      const y=rand()*352;
      dot(x,y,9+rand()*21,i%3===0?water+'cd':i%2?deep:dark,3+rand()*13,side*(rand()-.6));
    }
    shape(C,311,1,()=>{
      path('M-140-5L-99-54L0-29L98-54L141-5L31 22Q0 36-31 22Z',dark,lemon,4);
      path('M0 14Q-48-9-127-9L-101-62Q-56-67 0-40Q59-70 101-62L127-9Q46-11 0 14Z',cream,ink.brass,2);
      path('M0 13V-41Q56-76 101-64L127-11Q70-26 0 13Z',ink.sand);
      for(let i=0;i<5;i++)for(const k of [-1,1])line(k*14,-36+i*7,k*(77+i*4),-55+i*8,ink.tobacco+'7d',1.3);
      path('M-8-28Q47-156 0-215Q-26-167 6-127Q6-107-8-28Z',ink.sage,deep,2);
      path('M-2-71Q-18-147-88-148Q-71-89-2-71Z',teal,cream,2);
      path('M0-96Q16-174 89-178Q68-120 0-96Z',water,deep,2);
      line(0,-69,-71,-132,cream,2);line(0,-96,66,-161,cream,2);
      for(let i=0;i<25;i++)star((rand()-.5)*264,-54-rand()*170,2+rand()*4,i%3?cream:lemon);
      glow(0,-34,92,lemon,.64);
    });
    for(let x=0;x<W;x+=22)dot(x,380+rand()*36,27,dark,11+rand()*13);
  }
  if(scene==='orbit'){
    rect(0,0,W,323,gradient(0,0,0,325,zenith,blue,dusk,light));
    const cx=C+14,cy=203;
    for(let i=0;i<180;i++)star(rand()*W,rand()*282,.6+rand()*2.5,cream);
    for(let i=0;i<5;i++){
      const y=46+i*23;
      line(0,y,cx+132,y+38,ink.lilac+'51',1.4);
    }
    glow(cx,cy,210,light,.45);
    shape(cx,cy,1,()=>{
      for(let i=0;i<2;i++) {
        c.beginPath();c.arc(0,0,148+i*7,0,Math.PI*2);c.strokeStyle=honey;c.lineWidth=i===0?1:2;c.stroke();
      }
      for(let j=0;j<48;j++)shape(0,0,1,()=>line(0,155,0,j%4===0?169:158,lemon,1.5),j*Math.PI/24);
      for(let i=0;i<6;i++)star(Math.sin(i*1.05)*149,Math.cos(i*1.05)*149,6,honey);
      path('M-175 3C-160-45 112-87 191-22',null,surf,3);
      dot(0,0,102,gradient(-65,-110,10,84,cream,surf,ink.sky,blue,zenith));
      path('M-86-56Q-46-16 90-43Q22-32-86-56M-96-29Q0 31 94-26Q53 37-96-29Z',cream+'80');
      path('M-177-5C-155 45 169 36 192-26Q214 48-18 47Q-178 42-177-5Z',gradient(-174,0,131,0,honey,cream,honey));
      dot(100,-90,18,cream);dot(106,-93,15,blue);star(-99,18,14);
    },-.39);
    ridge(351,81,deep+'aa');ridge(368,59,dark);
    for(const side of [-1,1])for(let x=196;x<C+69;x+=42)shape(C+side*x,382,.5+rand()*.39,()=>path('M-34 15L0-209L32 15Z',dark,ink.lilac,1));
  }
  if(scene==='feather'){
    const swing=C-6;
    for(const side of [-1,1])shape(swing,190,1,()=>{
      c.scale(side,1);
      path('M52-200Q199-152 177-50V174H203V-45Q206-157 75-200ZM209-200V-94L290-200Z',dark,honey,3);
      for(let j=0;j<5;j++){
        line(20+j*29,-211,20+j*29,-149+j%3*42,honey,2);
        star(20+j*29,-149+j%3*42,6+j%3*2,honey);
      }
      for(let i=0;i<50;i++)dot(169+rand()*(C-136),145+rand()*43,rand()*21,rand()>.5?dark:water,rand()*11,rand());
    });
    shape(swing,296,1.06,()=>{
      path('M-131 41Q26-41 152 28',null,dark,12);
      path('M-131 35Q26-45 150 24',null,honey,2);
      path('M-57-48Q-75-129-18-130Q15-135 32-98L70-90L36-79Q42-23-13-13L-77 48L-67-6L-138 26L-80-45Z',gradient(-41,-129,0,3,blush,coral,plum),ink.tobacco,2);
      path('M-51-90Q-80-27-129-14Q-43 14 2-68Q-12-96-51-90Z',gradient(-22,-45,-82,-26,teal,surf,dark),cream,2);
      path('M-41-82Q-57-50-111-24M-25-77Q-40-48-93-21M-8-77Q-23-41-68-24',null,cream+'95',2);
      dot(6,-103,7,dark);dot(5,-105,2,cream);
      path('M4-129Q8-160-33-177Q-14-149-10-129ZM-17-129Q-29-154-72-157Q-51-142-33-127Z',coral,cream,1);
      line(-18,-19,-12,-7,dark,3);line(-1,-26,7,-7,dark,3);
      for(let i=0;i<13;i++)dot(39+i*7,15-i*1.1,7,i%2?honey:cream,3+i%3,.81);
    });
  }
  if(scene==='chapel'){
    const cx=C-16;
    shape(cx,333,1,()=>{
      for(let j=0;j<8;j++)rect(-175-9*j,j*7,350+18*j,10,j%2?light:deep);
      for(const side of [-1,1])shape(0,0,1,()=>{
        c.scale(side,1);
        rect(2,-174,138,174,cream);
        rect(72,-173,24,173,light);
        rect(106,-173,30,173,dusk);
        path('M100-209L117-289L140-209V0H99Z',deep,honey,1.5);
        rect(105,-191,24,181,cream);rect(116,-191,12,181,dusk);
        path('M0-249L99-155H0Z',dusk,honey,4);
        for(let j=0;j<3;j++)path('M'+(27+j*23)+'-21v-76q7-22 14 0v76Z',deep,honey,2);
        for(let j=0;j<9;j++)shape(152+j*23,0,1.2-j%6*.14,()=>{
          path('M0 0Q-18-93 0-144Q18-71 0 0Z',j%2?dark:ink.sage);
        });
      });
      path('M-20 0V-68Q0-110 20-68V0Z',deep,lemon,2);
      dot(0,-150,42,midnight);dot(0,-150,37,ink.sky);
      for(let i=0;i<12;i++)shape(0,-150,1,()=>{
        dot(0,-23,6,i%2?blush:surf,13.2);
        line(0,-9,0,-35,cream,1);
      },Math.PI/6*i);
      glow(0,-150,76,lemon,.62);star(0,-150,18);
    });
    for(let j=0;j<7;j++)goldBird(C-208+j*25,117+Math.cos(j)*31,.85);
  }
  if(scene==='serpent'){
    ridge(356,174,plum+'9f');ridge(368,118,dark+'9a');
    for(let x=0;x<W;x+=46)shape(x,390,1,()=>{
      path('M-12 0L18-117L62 0Z',dark);line(4,-57,18,-117,honey,1.4);
    },rand()-.5);
    shape(C,255,1,()=>{
      const d='M-136 96C-23 208 105 98 44 42C-20-5-84 49-155-15C-241-96-122-173-28-147C54-127 45-85 86-64Q106-50 129-70';
      path(d,null,honey,49);
      path(d,null,ink.spruce,44);
      c.setLineDash([4,12]);path(d,null,ink.mint+'cb',33);c.setLineDash([]);
      path(d,null,teal,26);path(d,null,water,11);path(d,null,cream+'8d',3);
      shape(136,-68,1,()=>{
        path('M-35 4L-70-60L-26-38L-20-74L4-41L42-29L82-54L43-9L7 15L-12 49L-38 34Z',teal,honey,2.5);
        path('M-28-27Q18 6-9 37L28-4L22-27Z',dark);
        path('M-28-23Q-18 2-1-11Z',lemon);
        dot(-16,-16,1.7,midnight,5);
        path('M-14 45L-23 72L-39 83M-23 72L-18 88',null,coral,2);
      },.22);
      for(let j=0;j<26;j++)star((rand()-.5)*375,-153+rand()*312,rand()*5,honey);
    });
  }
  if(scene==='harp'){
    for(let x=0;x<W;x+=159) {
      const y=255+rand()*27;
      path('M'+x+' '+y+'Q'+(x+41)+' '+(y-120)+' '+(x+58)+' '+(y-45)+'L'+(x+170)+' '+(y+77)+'H'+x+'Z',deep+'88');
    }
    terrace();
    shape(C-8,359,1,()=>{
      dot(0,2,138,blue+'a9',12);
      path('M-82-257C-62-221 5-256 22-216C46-175 83-279 114-251Q89-157 65 5H23L-74-224Z',null,dark,13);
      for(let j=0;j<22;j++){
        const x=18+j*7, y=28+Math.cos(j*.34)*21;
        line(x-74,y-248,x-76,Math.min(-4,x*2.18-255),j%5===0?cream:lemon,1.4);
      }
      path('M-99-274Q-87-159 22 10H75L76-19L46-34L-69-271Z',gradient(-34,-155,-18,-179,dark,honey,cream),ink.tobacco,3);
      path('M-98-268Q-77-200-39-220C41-254 18-142 86-226L46-14L78-14L127-263Q102-277 72-245Q45-217 37-231C-9-292-48-216-98-268Z',ink.brass,cream,3);
      path('M88-214L62-37L102-232',null,lemon,6);
      dot(113,-255,15,dark);star(113,-255,9,honey);
      path('M-13-9Q52-23 98-9L110 7H-22Z',dark,honey,2);
      glow(-42,-232,69,cream,.55);star(-49,-234,12,cream);
    });
    for(let j=0;j<6;j++)goldBird(C+147+j*19,128+Math.sin(j*.9)*39,.81-j*.07);
  }
  if(scene==='carnival'){
    for(let x=0;x<W;x+=52)dot(x,343,58,plum,26);
    for(const side of [-1,1])for(let j=0;j<6;j++){
      const x=C+side*(149+rand()*(C-124)),y=40+rand()*186;
      line(x,y,C+side*222,350,cream+'c0');
      dot(x,y,23,[ink.mauve,lemon,ink.mint,coral][j%4],31,.24*side);
      dot(x+8,y-12,5,cream+'b5',8,.24*side);
    }
    shape(C,282,1,()=>{
      dot(0,108,183,midnight+'95',18);
      path('M-161 63V87Q-53 124 161 88V62Z',ink.ember,cream,2);
      rect(-157,64,314,13,ink.tobacco);rect(-133,-113,266,176,plum+'bb');
      for(let j=-2;j<=2;j++){
        const x=j*58;
        line(x,-119,x,68,honey,7);line(x+2,-119,x+2,67,cream,2);
        shape(x,-16+j%2*11,.84,()=>{
          path('M-29-18Q-7-12 5-22L15-47L34-40L31-31L21-33L16-15L26 5L35 13L31 16L3-1L-14-4L-36 8L-37 6L-27-7L-37-24Z',cream,honey,1.4);
          path('M-12-17L-10-5L-2-3L3-21Z',coral);dot(26,-39,2,midnight);
        });
      }
      for(let j=0;j<11;j++){
        const x=-173+j*31;
        path('M-12-205L'+x+'-102Q'+(x+16)+'-75 '+(x+32)+'-102L11-205Z',j%2?coral:cream,honey,2);
        dot(x+16,-101,4,lemon);
      }
      line(0,-204,0,-251,honey,4);
      path('M2-249L51-231L2-222Z',coral);star(0,-204,14,honey);
      for(let j=0;j<23;j++)dot(-153+j*14,71,3,lemon);
    });
    for(let i=0;i<68;i++)shape(rand()*W,rand()*300,1,()=>rect(0,0,3,8,i%3===0?lemon:i%2?coral:cream),rand()*3);
  }
  if(!['rain','glass','sky','citrus','radio','harp'].includes(scene)){
    for(let i=0;i<3;i++) {
      const y=414+i*39;
      path('M-20 '+y+'Q'+(C*.55)+' '+(y-59)+' '+C+' '+y+'T'+(W+30)+' '+(y-4)+'V550H-20Z',dark+'65',water+'86',2);
    }
  }
  // Small glints and a single foil stroke distinguish each imported press.
  if(identity) {
    const color = [surf,cream,peach,ink.mint,honey,ink.lilac][id % 6];
    const x=C+(id%5-2)*41;
    for(let j=0;j<9;j++)star(x+(rand()-.5)*248,52+rand()*120,2+rand()*5,color);
  }
  const edge = c.createRadialGradient(C,238,163,C,229,Math.max(370,C*1.25));
  edge.addColorStop(0,dark+'00');edge.addColorStop(1,midnight+'6c');
  rect(0,0,W,500,edge);
  c.restore();
}
