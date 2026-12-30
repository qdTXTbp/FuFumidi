// Presentation data only. Do not depend on requestAnimationFrame cadence,
// controller latency, the number of drawn frames or the game's PRNG.
import {beatNumber,beatTime,clamp,lowerBound} from './score.js';

export const SHOWS=Object.freeze(['theme','classic','theatre','prism']);
export const PROJECTIONS=Object.freeze(['auto','flat','depth','arc']);
export const QUALITIES=Object.freeze(['fast','balanced','fine']);
export const enhanced=feel=>!!feel&&SHOWS.indexOf(feel.production)>0;
// Use one output sample for the whole frame. Waiting explicitly stops the
// transport on a target, independent of the player's device calibration.
export function stageTime(sim,audible){
  return sim.waiting||!Number.isFinite(audible)?sim.now:audible;
}
// A large negative input calibration can finish judgement before the final
// audio sample. Wait only for playback, without extending any hit window.
export function stageFinished(sim,audible){
  return sim.complete&&(sim.failed||audible>=sim.end);
}
export function beatDuration(bar,at){
  if(!bar.ramp)return bar.beat;
  const unit=Math.floor(beatNumber(bar,at));
  return Math.max(1,beatTime(bar,unit+1)-beatTime(bar,unit));
}

// Play visual cues on the audible timeline. A branch is owned by Session:
// never predict it, re-run its condition, or reveal an unchosen route.
// The cursor is local to a playback pass and rewinds with the song.
export function stageCues(sim){
  const events=sim.chart.events;
  let previous=Infinity,cursor,choice,phrase,route,show,effectAt,ensembleAt;
  // Conduct inputs have their own audible timestamps. They can be received
  // early or out of order. Keep the latest cue per instant, including cuts.
  const live=[];
  let received=0;
  function after(at){
    let lo=0,hi=live.length;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(live[mid].at<=at)lo=mid+1;
      else hi=mid;
    }
    return lo;
  }
  function ensembleAtTime(ms){
    const gestures=sim.gestures;
    if(!gestures)return null;
    if(gestures.length<received){live.length=0;received=0;}
    while(received<gestures.length){
      const {at,index}=gestures[received++];
      const target=sim.chart.targets[index];
      if(!Number.isFinite(at)||!target||!['cue','cut'].includes(target.kind))continue;
      const ensemble=target.kind==='cut'?'all':String(sim.music.notes[target.refs[0]]?.track??'all');
      const i=after(at);
      if(i&&live[i-1].at===at)live[i-1].ensemble=ensemble;
      else live.splice(i,0,{at,ensemble});
    }
    return live[after(ms)-1];
  }
  return ms=>{
    if(ms<previous){
      cursor=choice=phrase=0;route='';effectAt=ensembleAt=-Infinity;
      show={scene:sim.chart.scene,camera:'wide',effect:'none',actor:'idle',caption:'',backdrop:null,ensemble:'all'};
    }
    previous=ms;
    while(cursor<events.length&&events[cursor].at<=ms){
      const e=events[cursor];
      if(e.route&&e.route!==route){cursor++;continue;}
      if(e.type==='branch'){
        const decision=sim.choices[choice];
        if(!decision||decision.at!==e.at)break;
        route=decision.route;choice++;
      }else if(Object.hasOwn(show,e.type)){
        if(e.type==='actor')show.actorAt=e.at;
        if(e.type==='effect')effectAt=e.at;
        if(e.type==='ensemble')ensembleAt=e.at;
        show[e.type]=e.value;
      }
      cursor++;
    }
    // Phrase effects are decided at the boundary, before authored effects
    // at that timestamp. Delayed decisions must not replace a newer cue.
    while(phrase<sim.phrases.length&&sim.phrases[phrase].at<=ms){
      const {at,voice}=sim.phrases[phrase++];
      if(at<=effectAt)continue;
      effectAt=at;
      show.effect=voice==='bloom'?'stars':voice==='calm'?'none':'ripple';
    }
    const conducted=ensembleAtTime(ms);
    return conducted && conducted.at>=ensembleAt ? {...show,ensemble:conducted.ensemble} : {...show};
  };
}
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

// Keep per-bar statistics and one sustain maximum per 64 onsets. No second
// note stream. These onsets have already been mapped to the backing track.
export function scoreDynamics(music){
  const previous=memo.get(music);
  if(previous&&previous.notes===music.notes&&previous.bars===music.bars&&previous.stems===music.stems)return previous;
  const bars=music.bars||[], notes=music.notes||[],n=bars.length;
  const power=new Float32Array(n),texture=new Float32Array(n),phrase=new Float32Array(n);
  // Give each audible part a fixed place across the rear of the stage.
  // The per-bar centre of energy then follows the active instruments, even
  // across a change of tempo. Authored ensemble cues can take over directly.
  const balance=new Float32Array(n),seats=new Map();
  const stems=music.stems||[];
  for(let i=0;i<stems.length;i++)seats.set(stems[i].track,stems.length>1?2*i/(stems.length-1)-1:0);
  const sustainedUntil=new Float64Array(Math.floor(notes.length/64)+1);
  let sustain=sustainedUntil[0]=-Infinity;
  let j=0,peak=.001;
  const parts=new Set();
  for(let i=0;i<n;i++){
    const bar=bars[i],until=bars[i+1]?.at??bar.end??music.length;
    let weight=0,direction=0,attacks=0,last=-Infinity,count=0;
    parts.clear();
    while(j<notes.length&&notes[j].at<until){
      const note=notes[j++];
      const v=bound((note.vel??75)/127);
      const strength=v*v*(note.drum?.76:1);
      weight+=strength;
      direction+=strength*(seats.get(note.track)??0);
      if(!note.drum)sustain=Math.max(sustain,note.end??note.at);
      if(j%64===0)sustainedUntil[j/64]=sustain;
      if(note.at-last>24){attacks++;last=note.at;}
      parts.add(note.track);count++;
    }
    const beats=Math.max(1,bar.num||4);
    const measure=bound(.44*Math.sqrt(weight/Math.max(count,1))+
      .24*Math.min(1,attacks/(beats*2))+.19*Math.min(1,count/(beats*4))+
      .13*Math.min(1,parts.size/5));
    power[i]=measure;
    balance[i]=weight?direction/weight:0;
    texture[i]=Math.min(parts.size,8)/8;
    peak=Math.max(peak,measure);
  }
  for(let i=0;i<n;i++){
    const near=k=>power[clamp(i+k,0,n-1)];
    const envelope=(near(-2)+2*near(-1)+4*near(0)+2*near(1)+near(2))*.1;
    phrase[i]=bound(envelope/peak)*Math.min(1,peak*1.63);
  }
  const result={power,phrase,texture,balance,seats,sustainedUntil,bars,notes,stems:music.stems};
  memo.set(music,result);
  return result;
}

export function performanceAt(sim,now,quiet=false,show=sim.show||{}){
  const {music}=sim;
  const {phrase,power,texture,balance,seats,sustainedUntil}=scoreDynamics(music);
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
  const start=sim.start??0,end=sim.end??(music.length||1);
  const first=notes[start?lowerBound(notes,start):0]?.at??start;
  const last=notes[end===music.length?notes.length-1:lowerBound(notes,end)-1]?.at??end;
  const duration=beatDuration(bar,now);
  const ending=Math.max(0,Math.min(end-last,duration*2));
  const opening=bound(1-(now-first+500)/Math.min(2400,Math.max(900,duration*4)));
  const close=smooth(bound((now-end+ending+duration)/Math.max(1,ending+duration)));
  const activity=interpolate(phrase),part=interpolate(texture);
  const cursor=lowerBound(notes,now+.01);
  const block=Math.floor(cursor/64);
  let pressure=0,together=0,held=sustainedUntil[block]>now,hitAt=null;
  for(let j=cursor-1;j>=Math.max(0,cursor-36);j--){
    const note=notes[j],age=(now-note.at)/rate;
    if(note.end>=now)held=true;
    if(age>1400)break;
    const v=bound((note.vel??72)/127);
    pressure=Math.max(pressure,v*Math.exp(-age/260));
    if(hitAt==null)hitAt=note.at;
    if(hitAt-note.at<=20)together++;
  }
  // An earlier hold can span a dense burst. Check only the partial block,
  // even if one bar contains thousands of onsets followed by a long rest.
  if(!held&&pressure<.04)for(let j=cursor-1;j>=block*64;j--){
    if(!notes[j].drum&&notes[j].end>now){held=true;break;}
  }
  const empty=now<start||(!held&&pressure<.04&&(!notes[cursor]||notes[cursor].at-now>duration*.82));
  const emphasis=hitAt==null?0:bound((together-1)*.24)*Math.exp(-(now-hitAt)/(190*rate));
  const bright=empty?activity*.17:bound(.62*activity+.21*(power[index]||0)+.17*part);
  const section=close>.14?'coda':opening>.13?'opening':empty?'rest':bright>.68?'peak':'verse';
  const swing=Math.cos(phase*Math.PI*2);
  const beatGlow=quiet||empty||now<first?0:Math.pow((swing+1)*.5,6)*pressure*(Math.floor(beat)===0?1:.62);
  const pulse=quiet||empty?0:bound(.46*pressure+.36*beatGlow+.4*emphasis);
  const authored=show.camera==='left'?-1:show.camera==='right'?1:0;
  const pan=quiet?0:Math.sin(now/6730)*(.3+part*.24)+authored*.3;
  const selected=show.ensemble!=null&&show.ensemble!=='all'?seats.get(Number(show.ensemble)):undefined;
  const voice=quiet||empty?0:selected??interpolate(balance);
  return {section,activity:bright,pulse,beat:phase,beatGlow,emphasis:quiet?0:emphasis,
    time:quiet?0:now/1000,part,pan,voice,close:quiet?0:close,opening:quiet?0:opening,empty,index,
    camera:show.camera,fx:show.effect,scene:show.scene,quiet};
}

export function showBudget(feel={},count=0,lag=0,quiet=false){
  const quality=Math.max(0,QUALITIES.indexOf(feel.quality||'balanced'));
  const strain=(lag>=12?2:lag>=5?1:0)+(count>80?2:count>34?1:0);
  const tier=Math.max(0,quality-strain);
  return {tier,sky:quiet?0:tier,fragments:quiet?0:[0,4,8][tier],beams:quiet?0:[0,3,6][tier],
    ripples:quiet?0:[0,5,10][tier],resolution:[1,1.25,1.65][quality]};
}
