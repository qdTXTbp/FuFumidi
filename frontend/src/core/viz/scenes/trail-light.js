// Procedural lighting only; no imported textures or mutable particle state.
import { clamp, randomAt } from './timeline.js';

export const TAU=2*Math.PI;
export const tint=(rgb,lift=0)=>rgb.map(c=>Math.round(255*(lift+(1-lift)*c))).join(',');
export const color=(rgb,alpha=1)=>'rgba('+rgb+','+clamp(alpha)+')';

export function glow(ctx,x,y,r,light,alpha,flat=1){
  if(r<0.1 || alpha<0.002)return;
  ctx.save();
  ctx.translate(x,y);ctx.scale(1,flat);
  const g=ctx.createRadialGradient(0,0,0,0,0,r);
  g.addColorStop(0,color(light,alpha));
  g.addColorStop(0.16,color(light,alpha*0.58));
  g.addColorStop(0.43,color(light,alpha*0.19));
  g.addColorStop(0.72,color(light,alpha*0.05));
  g.addColorStop(1,color(light,0));
  ctx.fillStyle=g;ctx.fillRect(-r,-r,2*r,2*r);
  ctx.restore();
}

export function glint(ctx,x,y,size,light,alpha,squash=1){
  const k=size*0.12;
  ctx.fillStyle=color(light,alpha);ctx.beginPath();
  ctx.moveTo(x-size,y);
  ctx.quadraticCurveTo(x-k,y-k,x,y-size*squash);
  ctx.quadraticCurveTo(x+k,y-k,x+size,y);
  ctx.quadraticCurveTo(x+k,y+k,x,y+size*squash);
  ctx.quadraticCurveTo(x-k,y+k,x-size,y);
  ctx.fill();
}

// Compute the sky once in native pixels. Repeated low-alpha fills with
// sub-byte alpha produce visible stippling and banding on dark video.
function radiance(ctx,w,h,galaxy){
  const span=Math.ceil(w*1.2)+2,rows=Math.min(h,Math.ceil(h*0.61));
  const ribbon=new Float32Array(span),cloud=new Float32Array(span);
  const rays=new Float32Array(span),mist=new Float32Array(span);
  const image=ctx.createImageData(w,rows),data=image.data;
  for(let i=0;i<span;i++){
    const x=i/w;
    ribbon[i]=galaxy?0.41-0.34*x+0.047*Math.sin(x*6)+0.028*Math.cos(x*16):
      0.225+0.09*Math.sin(x*6-0.62)+0.046*Math.sin(x*11-1.32)+0.012*Math.sin(x*36);
    cloud[i]=galaxy?ribbon[i]+0.043*Math.cos(x*23)+0.015*Math.sin(x*47):
      0.147+0.059*Math.sin(7*x+1.41)+0.029*Math.cos(x*21.3);
    const fold=0.5+0.5*Math.cos(21*x-2*Math.sin(11*x));
    rays[i]=(0.25+0.75*fold)*(0.86+0.035*Math.sin(i/w*931)+0.07*Math.sin(286*x)+0.065*Math.sin(168*x+4));
    mist[i]=0.68+0.24*Math.sin(x*10)+0.08*Math.cos(x*59);
  }
  for(let j=0;j<rows;j++){
    const y=j/h,i0=Math.round(y*w*0.18),i1=Math.round((0.62-y)*w*0.24);
    const coverage=clamp((0.61-y)*8);
    for(let i=0,p=4*j*w;i<w;i++,p+=4){
      const d=y-ribbon[i+i0],k=y-cloud[i+i1];
      const a=d/(galaxy?0.107:d<0?0.182:0.032),b=k/(galaxy?0.051:k<0?0.092:0.026);
      const u=rays[i+i0]/((1+a*a)*(1+a*a));
      const v=mist[i+i1]/((1+b*b)*(1+b*b));
      const alpha=(u+v)*coverage;
      data[p]=galaxy?124:35;
      data[p+1]=galaxy?78:171+58*u-39*v;
      data[p+2]=galaxy?188+40*u:201+42*v;
      data[p+3]=(galaxy?55:56)*alpha;
    }
  }
  // Keep the RGB surface opaque below the light. Avoid pixel read-back or
  // perturbing the host's transform when using a caller-supplied background.
  const layer=new OffscreenCanvas(w,rows);
  layer.getContext('2d').putImageData(image,0,0);
  ctx.drawImage(layer,0,0);
  layer.width=layer.height=1;
}

function milkyWay(ctx,w,h,unit,seed){
  for(let i=0;i<1990;i++){
    const x=randomAt(seed+3,i);
    const noise=randomAt(seed+4,i)+randomAt(seed+5,i)-1;
    const y=0.39-0.34*x+0.065*Math.sin(x*6)+noise*0.22;
    const size=(0.36+randomAt(seed+6,i))*unit;
    ctx.fillStyle=color(i%4?'170,204,255':'232,218,247',0.14+0.33*randomAt(seed+7,i));
    ctx.fillRect(x*w,y*h,size,size);
  }
}

function planes(ctx,w,h){
  const g=ctx.createLinearGradient(0,0,0,h*0.58);
  g.addColorStop(0,'rgba(121,177,238,0.047)');
  g.addColorStop(1,'rgba(79,138,227,0)');
  for(let i=0;i<22;i++){
    const x=w*(randomAt(147,i)*1.6-0.3),y=h*(0.22+0.38*randomAt(173,i));
    ctx.fillStyle=g;
    ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x+h*0.18,0);
    ctx.lineTo(x-y*0.52,y);ctx.closePath();ctx.fill();
  }
}

// A one-entry cache uses native output pixels. It is never a scaled-up copy
// of a fixed landscape render target.
function sky(ctx,w,h,style,quality,dust) {
  const galaxy=style==='galaxy',crystal=style==='crystal';
  const unit=Math.min(w,h)/720,base=ctx.createLinearGradient(0,0,0,h);
  base.addColorStop(0,galaxy?'#070919':crystal?'#081324':'#030915');
  base.addColorStop(0.57,galaxy?'#15132a':crystal?'#0f2033':'#0a1b2b');
  base.addColorStop(0.8,galaxy?'#0c0b1c':'#060f1e');
  base.addColorStop(1,'#030610');
  ctx.fillStyle=base;ctx.fillRect(0,0,w,h);
  if(!crystal && quality!=='low' && typeof OffscreenCanvas!=='undefined' && ctx.canvas instanceof OffscreenCanvas &&
    w*h<=16777216)radiance(ctx,w,h,galaxy);
  if(galaxy)milkyWay(ctx,w,h,unit,3191);
  else if(crystal)planes(ctx,w,h);
  const horizon=galaxy?'134,84,181':crystal?'53,155,200':'39,114,158';
  glow(ctx,w*0.52,h*0.59,w*0.68,horizon,0.12,h/w*0.32);
  glow(ctx,w*0.5,h*0.59,w*0.57,horizon,0.113,h/w*0.065);
  const count=(quality==='low'?120:galaxy?530:310)*(dust?1:0.35);
  for(let i=0;i<count;i++){
    const x=randomAt(832,i)*w,y=randomAt(512,i)*h;
    const scale=randomAt(529,i)**5;
    const size=Math.max(0.5,unit*(0.48+1.35*scale));
    const light=i%5?'151,210,252':'249,216,171';
    ctx.fillStyle=color(light,0.09+0.51*scale);
    ctx.beginPath();ctx.arc(x,y,size/2,0,TAU);ctx.fill();
    if(scale>0.89 && quality!=='low'){
      glint(ctx,x,y,size*2,light,0.48,1.2);
      glow(ctx,x,y,size*6,light,0.09);
    }
  }
  const shade=ctx.createRadialGradient(w*0.5,h*0.54,0,w*0.5,h*0.54,Math.hypot(w,h)*0.55);
  shade.addColorStop(0.36,'rgba(0,2,10,0)');shade.addColorStop(1,'rgba(0,2,10,0.67)');
  ctx.fillStyle=shade;ctx.fillRect(0,0,w,h);
}

export function createSky(){
  let cache=null,layer=null,key='';
  function release(){
    if(cache)cache.width=cache.height=1;
    cache=layer=null;key='';
  }
  return {
    draw(ctx,w,h,style,quality,dust){
      const id=[w,h,style,quality,dust].join('/');
      if(id!==key||layer?.isContextLost?.()){
        release();
        if(typeof OffscreenCanvas!=='undefined' && w*h<=16777216){
          try{
            cache=new OffscreenCanvas(w,h);
            layer=cache.getContext('2d',{alpha:false});
            if(layer&&!layer.isContextLost?.()){sky(layer,w,h,style,quality,dust);key=id;}
            else release();
          }catch{release();}
        }
      }
      if(cache)ctx.drawImage(cache,0,0);
      else sky(ctx,w,h,style,quality,dust);
    },
    dispose:release,
  };
}
