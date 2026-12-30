import { clamp, randomAt, smooth, mix } from './timeline.js';
import { tau, shade, fill, linear, halo, oval, polygon, palette } from './court-palette.js';

// A seamless strip of billowing vapour, prelit from the upper left. Keep
// density and light separate so a day transition never regenerates noise.
function volume(w,h) {
  const table=new Float32Array(128*128);
  for(let i=0;i<table.length;i++)table[i]=randomAt(i,221);
  function noise(x,y,period) {
    const a=Math.floor(x), b=Math.floor(y), t=smooth(x-a), u=smooth(y-b);
    const left=a&(period-1), right=(a+1)&(period-1), lo=(b&127)*128, hi=((b+1)&127)*128;
    return mix(mix(table[left+lo],table[right+lo],t),mix(table[left+hi],table[right+hi],t),u);
  }
  const d=new Float32Array(w*h);
  for(let j=0;j<h;j++)for(let i=0;i<w;i++){
    const x=i/w, y=j/h;
    const mass=.62*noise(x*8,y*1.84+12,8)+.32*noise(x*16,y*3.1,16)
      +.18*noise(x*32,y*6.3,32)+.1*noise(x*64,y*12.4,64)+.055*noise(x*128,y*28,128);
    const centre=.54+.18*(noise(x*4,13,4)-.5);
    d[i+j*w]=smooth((mass-.415-Math.abs(y-centre)*1.06)*5.4);
  }
  const light=new Float32Array(w*h);
  for(let j=0;j<h;j++)for(let i=0;i<w;i++){
    let shadow=0;
    for(const z of [1,2,4,8,16,32])if(j>z)shadow+=d[((i-z+w)%w)+(j-z)*w];
    light[i+j*w]=clamp(1.03-shadow*.094-.3*j/h);
  }
  return {d,light};
}
function surface(c,w,h) {
  if(typeof OffscreenCanvas==='function')return new OffscreenCanvas(w,h);
  if(typeof document!=='undefined'){
    const cv=document.createElement('canvas');
    cv.width=w;cv.height=h;return cv;
  }
  if(c.canvas?.getContext&&c.canvas.constructor!==Object)return new c.canvas.constructor(w,h);
  return null;
}
function layer(cv,field,p) {
  const g=cv.getContext('2d');
  if(!g)return null;
  const image=g.createImageData(cv.width,cv.height);
  const ramp=Array.from({length:256},(_,i)=>parseInt(shade(p.rain,p.cloud,i/255).slice(1),16));
  for(let i=0;i<field.d.length;i++){
    const color=ramp[Math.round(field.light[i]*255)];
    image.data[4*i]=color>>>16;
    image.data[4*i+1]=(color>>>8)&255;
    image.data[4*i+2]=color&255;
    image.data[4*i+3]=Math.round(field.d[i]*248);
  }
  g.putImageData(image,0,0);
  return cv;
}
export function createClouds() {
  const w=768,h=144, tiles=[];
  let field=null;
  function tile(c,k) {
    if(tiles[k]&&!tiles[k].getContext('2d')?.isContextLost?.())return tiles[k];
    const cv=surface(c,w,h);
    if(!cv)return null;
    field ||= volume(w,h);
    return tiles[k]=layer(cv,field,palette(k));
  }
  return {
    paint(c,W,k,y,height,offset,strength,scale=1) {
      const width=1280*scale, start=((offset%width)+width)%width-width;
      const i=Math.floor(k), t=k-i;
      c.save();
      // Layer crossfades are continuous at both ends, even on a seek.
      const alpha=c.globalAlpha*strength;
      for(const index of t?[i,i+1]:[i]){
        const img=tile(c,index);
        if(!img)continue;
        c.globalAlpha=alpha*(index===i?1-t:t);
        for(let x=start;x<W;x+=width)c.drawImage(img,x,y-height/2,width,height);
      }
      c.restore();
    },
    dispose() {
      for(const cv of tiles)if(cv)cv.width=cv.height=1;
      tiles.length=0;field=null;
    },
  };
}
function mountains(c,W,y,amp,seed,delta,face,lit,air,detail) {
  const step=detail?6:13;
  const ridge=[];
  for(let i=-5;i<W/step+7;i++){
    const x=i*step;
    const wave=(s,ph)=>.5+Math.cos(x/s+ph+seed)*.5;
    const crags=wave(73,2)*.37+wave(42,2.2)*.27+wave(23,3.3)*.24+wave(11,4)*.12;
    const alt=(.36+.72*wave(158,1))*crags+randomAt(i,seed)*.075;
    ridge.push([x+delta,y-amp*alt]);
  }
  const foot=y+amp*.24;
  polygon(c,linear(c,0,y-amp,0,foot,face,face,air),[ridge[0][0],foot],...ridge,[ridge.at(-1)[0],foot]);
  const light=linear(c,0,y-amp,0,y,lit,lit+'77',lit+'00');
  c.beginPath();
  for(let i=1;i<ridge.length;i++){
    const [x0,y0]=ridge[i-1], [x1,y1]=ridge[i];
    if(y1>y0)continue;
    const h=Math.min(foot-y1,(y0-y1)*2.7+6);
    c.moveTo(x0,y0);c.lineTo(x1,y1);c.lineTo(x1-h*.23,y1+h*.45);
    c.lineTo(x1-h*.79,y1+h);c.lineTo(x0-h*.32,y0+h*.42);
    c.closePath();
  }
  c.fillStyle=light;c.fill();
  fill(c,-12,y-amp*.36,W+24,amp*.62,linear(c,0,y-amp*.36,0,foot,air+'00',air));
}
function starry(c,W,alpha,t,lod) {
  c.save();
  for(let i=1;i<lod*75;i++){
    const x=randomAt(i,3)*W, y=randomAt(i,4)*320, r=.28+randomAt(i,5)*1.15;
    c.globalAlpha=alpha*(.58+.23*Math.sin(t*1.4+i))*(1-y/340);
    oval(c,x,y,r,r,'#e3f7ff');
    if(i%19===0){
      fill(c,x-3*r,y-.3,r*6,.6,'#cbf6ff');fill(c,x-.3,y-4*r,.6,r*8,'#d8fbff');
    }
  }
  c.restore();
}
export function sky(c,W,p,k,t,pan,lod,clouds){
  const stars=smooth(k-2), high=1-Math.abs(clamp(k,0,2)-1);
  const x=W*(.29+high*.14)+pan*.05, y=175-high*91-stars*56;
  const r=34+Math.abs(k-1)*8;
  fill(c,0,0,W,900,linear(c,0,0,0,540,p.blue,p.mid,p.haze,p.air));
  if(stars>0)starry(c,W,stars,t,lod);
  halo(c,x,y,495,p.haze+'a9',p.haze+'00');
  halo(c,x,y,170,p.rim+'ed',p.rim+'00');
  oval(c,x,y,r,r,p.rim);
  if(lod>1) {
    c.save();c.globalAlpha=.19;
    c.beginPath();c.arc(x,y,r+9,0,tau);c.lineWidth=.9;c.strokeStyle=p.rim;c.stroke();
    c.restore();
  }
  clouds.paint(c,W,k,118,168,-250+t*2.3+pan*.08,.35,1.45);
  mountains(c,W,346,159,5,pan*.1,p.far,p.haze,p.air,lod>1);
  clouds.paint(c,W,k,326,117,810+t*3.51+pan*.14,.73);
  mountains(c,W,422,189,9,pan*.27,p.ridge,p.haze,p.air,lod>1);
  // Directional shafts emerge from the same point as the stone rim light.
  if(lod>1)for(let i=0;i<7;i++){
    const dx=100+i*112+Math.sin(i*4.71+t*.05)*47;
    const color=linear(c,0,y,0,561,p.rim+'24',p.haze+'10',p.haze+'00');
    polygon(c,color,[x-r*.7,y],[x+r*.8,y],[x+dx+42,561],[x+dx-25,561]);
  }
  fill(c,0,364,W,536,linear(c,0,364,0,900,p.air+'00',p.air,p.rain,p.ridge));
  clouds.paint(c,W,k,432,322,624+t*6+pan*.33,.91,1.32);
}
