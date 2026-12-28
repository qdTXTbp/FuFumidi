// All motion is sampled from the existing transport. No timers, random
// particles, feedback queues or writes to the chart are needed on a seek.
import { RHYTHM_INK as ink } from '../palette.js';
import { TAU, mix, oval, glow, spark } from './concert-ink.js';
import { visibility } from './note-assists.js';

// The tail fades into the score, carries a pale reflection and strengthens
// towards contact. Fold both masks into these stops: a mask must never turn
// the whole ribbon into one flat colour or reveal it inside the blind zone.
export function ribbonFill(c,top,bottom,h,tint,held,veil,entry=0,media=false){
  const height=bottom-top;
  if(height<=0)return tint;
  const g=c.createLinearGradient(0,top,0,bottom);
  const opacity=held?.89:media?.59:.74;
  const stop=t=>{
    const y=top+height*t;
    const reveal=entry?Math.max(0,Math.min(1,(y/h-entry)/.071)):1;
    const shade=visibility(y,h,veil)*reveal;
    const shine=Math.max(0,1-Math.abs(t-.8)*3);
    const alpha=opacity*(.4+.56*t+.14*shine)*shade;
    const color=mix(tint,ink.noteWhite,(held?.31:.18)*shine);
    g.addColorStop(t,color+Math.round(alpha*255).toString(16).padStart(2,'0'));
  };
  stop(0);stop(.46);stop(.8);stop(1);
  const mask=y=>{if(y>top&&y<bottom)stop((y-top)/height);};
  if(entry){mask(entry*h);mask((entry+.071)*h);}
  if(veil)for(const p of [.295,.316,.338,.359,.38,.60,.621,.642,.664,.685])mask(p*h);
  return g;
}

// A continuous halo exists only while this exact note is being held.
// The outer arc tracks the remaining fraction. The note and any key name
// at its centre remain unobstructed, even in small lane previews.
export function holdBloom(c,x,y,r,tint,remaining,quiet,amount,particles){
  if(!(r>0))return;
  const rim=mix(tint,ink.noteWhite,.52),width=Math.max(1,r*.057);
  c.save();c.translate(x,y);
  if(quiet){
    oval(c,0,0,r*1.18,r*1.18,null,rim,width);
    c.restore();return;
  }
  const progress=Math.min(1,Math.max(0,remaining)),sweep=TAU*(1-progress);
  const radius=r*(1.32+.13*Math.sin(progress*Math.PI));
  if(amount>0){
    c.save();c.globalAlpha*=amount;
    glow(c,0,0,r*2.24,r*2.24,tint+'af');
    glow(c,0,0,r*2.11,r*.35,rim+'9f');
    c.restore();
  }
  oval(c,0,0,r*1.1,r*1.1,null,rim+'c7',width);
  oval(c,0,0,radius,radius,null,tint+'81',width);
  c.lineCap='round';c.strokeStyle=ink.noteWhite;c.lineWidth=width*1.36;
  c.beginPath();c.arc(0,0,radius,sweep-Math.PI/2,TAU-Math.PI/2);c.stroke();
  c.rotate(sweep);
  for(let i=0;i<Math.min(4,particles);i++){
    spark(c,0,-radius,r*(i?.125:.23),i?rim:ink.noteWhite);
    c.rotate(TAU/4);
  }
  c.restore();
}

// The core disappears before the expanding outer ring. Small streaks travel
// sideways, below incoming targets, and have a bounded lifetime and count.
export function impactCore(c,x,y,r,tint,p,amount,particles){
  if(!(r>0)||p<0||p>=.76)return;
  c.save();c.translate(x,y);
  const heat=Math.max(0,1-p/.43),travel=1-(1-p)**3;
  if(heat>0&&amount>0){
    c.save();c.globalAlpha*=heat*amount;
    glow(c,0,0,r*1.68,r*1.68,tint+'e6');
    glow(c,0,0,r*2.35,r*.26,ink.noteWhite+'b0');
    oval(c,0,0,r*(.14+.39*heat),r*(.14+.39*heat),ink.noteWhite);
    c.restore();
  }
  c.globalAlpha*=(1-p/.76);
  c.lineCap='round';
  for(let i=0;i<Math.min(8,particles);i++){
    const side=i%2?-1:1,angle=((i*7)%13-6)*.112;
    const reach=r*(.52+travel*(1.08+.13*(i%4)));
    const dx=side*Math.cos(angle),dy=Math.sin(angle);
    const xx=reach*dx,yy=reach*dy+r*.48*p*p;
    c.beginPath();
    c.moveTo(xx-dx*r*.38*heat,yy-dy*r*.38*heat);c.lineTo(xx,yy);
    c.strokeStyle=tint;c.lineWidth=Math.max(.8,r*.064);c.stroke();
    spark(c,xx,yy,r*(.12+.08*heat),i%3?tint:ink.noteWhite,angle);
  }
  c.restore();
}

// Edge light falls off well before the reading area. Its time base is the
// actual judgement, not a visual lead or a frame counter.
export function edgeLight(c,w,h,last,elapsed,left,right,amount){
  if(!last?.points||elapsed<0||elapsed>=270||!(amount>0))return;
  c.save();c.globalAlpha*=amount*(1-elapsed/270)**2;
  const span=Math.min(w*.23,h*.43);
  c.globalCompositeOperation='screen';
  glow(c,0,h,span,h*.33,left+'a7');
  glow(c,w,h,span,h*.33,right+'a7');
  c.restore();
}
