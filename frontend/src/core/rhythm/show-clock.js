// Presentation data only. Do not depend on requestAnimationFrame cadence,
// controller latency, the number of drawn frames or the game's PRNG.
import {beatNumber,clamp,lowerBound} from './score.js';

export const SHOWS=Object.freeze(['theme','classic','theatre','prism']);
export const PROJECTIONS=Object.freeze(['auto','flat','depth','arc']);
export const QUALITIES=Object.freeze(['fast','balanced','fine']);
export const enhanced=feel=>!!feel&&SHOWS.indexOf(feel.production)>0;
const memo=new WeakMap();
// Keep labels together in capture order across the quick picker and settings.
export const productionNames=t=>({theme:t('原版主题'),classic:t('经典竞技'),theatre:t('剧院演出'),prism:t('未来光域')});
export const projectionNames=t=>({auto:t('随演出切换'),flat:t('平面'),depth:t('轻透视'),arc:t('弧形')});
export const qualityNames=t=>({fast:t('性能'),balanced:t('均衡'),fine:t('精美')});
const bound=x=>clamp(x,0,1);
const smooth=x=>x*x*(3-2*x);
export function projection(feel){
  return feel.projection && PROJECTIONS.includes(feel.projection) && feel.projection!=='auto' ? feel.projection :
    ({classic:'flat',theatre:'arc',prism:'depth'})[feel.production]||'flat';
}
export function showLayout(w,h,feel){
  const view=projection(feel),arc=view==='arc';
  const floor=Math.max(h*.61,h-Math.max(56,Math.min(118,h*.142))-(feel.line||0));
  const top=Math.min(floor*.36,Math.max(56,h*.122));
  const width=Math.min(w*(w<780?.923:arc?.795:.745),h*(arc?1.61:1.4))*(feel.width||1);
  const slot=width/6,mid=w*.5;
  const taper=view==='depth'?.31:arc?.43:0;
  const gap=clamp(feel.gap??.1,.02,.32);
  const radius=Math.min(slot*.215,h*.04);
  const spread=q=>1-(1-q)*taper;
  const x=(i,q=1)=>mid+slot*(i-2.5)*spread(q);
  const lift=i=>arc?((i-2.5)**2-.25)*Math.min(h*.011,slot*.044):0;
  const y=(i,q=1)=>top+(floor-top-lift(i))*(q-taper*.46*q*(1-q));
  const breadth=(q=1)=>slot*(1-gap)*spread(q);
  return {width,slot,mid,top,floor,radius,x,y,h,arc,breadth,spread,fan:!!taper,fanAmount:taper,straight:()=>!taper};
}

// Only retain per-bar statistics. A long chart never creates another copy of
// its note stream. Notes in this structure have already been warped to the BGM.
export function scoreDynamics(music){
  const previous=memo.get(music);
  if(previous&&previous.notes===music.notes&&previous.bars===music.bars)return previous;
  const bars=music.bars||[], notes=music.notes||[],n=bars.length;
  const power=new Float32Array(n),texture=new Float32Array(n),phrase=new Float32Array(n);
  const sustainedUntil=new Float64Array(n);let sustain=-Infinity;
  let j=0,peak=.001;
  const parts=new Set();
  for(let i=0;i<n;i++){
    const bar=bars[i],until=bars[i+1]?.at??bar.end??music.length;
    sustainedUntil[i]=sustain;
    let weight=0,attacks=0,last=-Infinity,count=0;
    parts.clear();
    while(j<notes.length&&notes[j].at<until){
      const note=notes[j++];
      const v=bound((note.vel??75)/127);
      weight+=v*v*(note.drum?.76:1);
      if(!note.drum)sustain=Math.max(sustain,note.end??note.at);
      if(note.at-last>24){attacks++;last=note.at;}
      parts.add(note.track);count++;
    }
    const beats=Math.max(1,bar.num||4);
    const measure=bound(.44*Math.sqrt(weight/Math.max(count,1))+
      .24*Math.min(1,attacks/(beats*2))+.19*Math.min(1,count/(beats*4))+
      .13*Math.min(1,parts.size/5));
    power[i]=measure;
    texture[i]=Math.min(parts.size,8)/8;
    peak=Math.max(peak,measure);
  }
  for(let i=0;i<n;i++){
    const near=k=>power[clamp(i+k,0,n-1)];
    const envelope=(near(-2)+2*near(-1)+4*near(0)+2*near(1)+near(2))*.1;
    phrase[i]=bound(envelope/peak)*Math.min(1,peak*1.63);
  }
  const result={power,phrase,texture,sustainedUntil,bars,notes};
  memo.set(music,result);
  return result;
}

export function performanceAt(sim,now,quiet=false){
  const {music,show={}}=sim;
  const {phrase,power,texture,sustainedUntil}=scoreDynamics(music);
  const notes=music.notes||[],bars=music.bars||[];
  const index=Math.max(0,lowerBound(bars,now+.001)-1);
  const bar=bars[index]||{at:0,num:4,beat:500};
  const beat=beatNumber(bar,now);
  const phase=beat-Math.floor(beat);
  const q=bound((now-bar.at)/Math.max(1,(bars[index+1]?.at??bar.end??music.length)-bar.at));
  const interpolate=src=>{
    const x=src[index]||0;
    return x+((src[index+1]??x)-x)*smooth(q);
  };
  const rate=sim.options.speed||1;
  const end=music.length||1;
  const first=notes[0]?.at||0;
  const last=notes.at(-1)?.at??end;
  const ending=Math.max(0,Math.min(end-last,bar.beat*2));
  const opening=bound(1-(now-first+500)/Math.min(2400,Math.max(900,bar.beat*4)));
  const close=smooth(bound((now-end+ending+bar.beat)/Math.max(1,ending+bar.beat)));
  const activity=interpolate(phrase),part=interpolate(texture);
  let pressure=0,together=0,held=sustainedUntil[index]>now,hitAt=null;
  const cursor=lowerBound(notes,now+.01);
  for(let j=cursor-1;j>=Math.max(0,cursor-36);j--){
    const note=notes[j],age=(now-note.at)/rate;
    if(note.end>=now)held=true;
    if(age>1400)break;
    const v=bound((note.vel??72)/127);
    pressure=Math.max(pressure,v*Math.exp(-age/260));
    if(hitAt==null)hitAt=note.at;
    if(hitAt-note.at<=20)together++;
  }
  // An earlier held note can span a dense burst of short attacks. The
  // prefix maximum covers previous bars; inspect the bar only after a
  // gap, outside the hot attack path, to catch a same-bar sustain.
  if(!held&&pressure<.04)for(let j=cursor-1;j>=0&&notes[j].at>=bar.at;j--){
    if(!notes[j].drum&&notes[j].end>now){held=true;break;}
  }
  const empty=(!held&&pressure<.04&&(!notes[cursor]||notes[cursor].at-now>bar.beat*.82));
  const emphasis=hitAt==null?0:bound((together-1)*.24)*Math.exp(-(now-hitAt)/(190*rate));
  const bright=empty?activity*.17:bound(.62*activity+.21*(power[index]||0)+.17*part);
  const section=close>.14?'coda':opening>.13?'opening':empty?'rest':bright>.68?'peak':'verse';
  const swing=Math.cos(phase*Math.PI*2);
  const beatGlow=quiet||empty||now<first?0:Math.pow((swing+1)*.5,6)*pressure*(Math.floor(beat)===0?1:.62);
  const pulse=quiet||empty?0:bound(.46*pressure+.36*beatGlow+.4*emphasis);
  const authored=show.camera==='left'?-1:show.camera==='right'?1:0;
  const pan=quiet?0:Math.sin(now/6730)*(.3+part*.24)+authored*.3;
  return {section,activity:bright,pulse,beat:phase,beatGlow,emphasis:quiet?0:emphasis,
    time:quiet?0:now/1000,part,pan,close:quiet?0:close,opening:quiet?0:opening,empty,index,
    camera:show.camera,fx:show.effect,scene:show.scene,quiet};
}

export function showBudget(feel={},count=0,lag=0,quiet=false){
  const quality=Math.max(0,QUALITIES.indexOf(feel.quality||'balanced'));
  const strain=(lag>=12?2:lag>=5?1:0)+(count>80?2:count>34?1:0);
  const tier=Math.max(0,quality-strain);
  return {tier,sky:quiet?0:tier,fragments:quiet?0:[0,4,8][tier],beams:quiet?0:[0,3,6][tier],
    ripples:quiet?0:[0,5,10][tier],resolution:[1,1.25,1.65][quality]};
}
