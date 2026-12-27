import { beatNumber, beatTime, lowerBound, MAX_NOTES, clamp } from './score.js';
import { levelProfile } from './difficulty.js';
import { sixOptions } from './six.js';
import { melodyPlan, audibleSource } from './melody.js';

// Times and refs always belong to this performance. A chord is a set of
// simultaneous attacks. Arpeggios keep their timing even at the highest tier.
function voiceOrder(ids,notes,lead,prior,preferred){
  const rank=i=>{
    const n=notes[i];
    const tune=n.drum?([35,36,38,40].includes(n.pitch)?26:0):
      n.pitch*.54+Math.min(12,(n.end-n.at)/55)+(prior==null?0:Math.max(0,10-Math.abs(prior-n.pitch)));
    return n.vel*.31+tune+(n.track===lead?17:0);
  };
  const first=preferred??ids.reduce((a,b)=>rank(a)>=rank(b)?a:b);
  const root=ids.reduce((a,b)=>notes[a].pitch<=notes[b].pitch?a:b);
  const distinct=new Set(),result=[];
  const add=id=>{
    const key=notes[id].pitch;
    if(!distinct.has(key)){
      distinct.add(key);result.push(id);
    }
  };
  add(first);add(root);
  if(ids.length>2||preferred!=null&&result.length<ids.length)for(const i of ids.slice().sort((a,b)=>rank(b)-rank(a)||a-b)){
    add(i);if(result.length===6)break;
  }
  return result;
}

function metric(bar,at){
  const b=beatNumber(bar,at);
  const pulse=bar.den===8&&bar.num>=6&&bar.num%3===0?3:1;
  const phase=b/pulse;
  if(Math.abs(b)<.065)return 5;
  if(Math.abs(phase-Math.round(phase))<.06)return 4;
  if(Math.abs(b*2-Math.round(b*2))<.085)return 3;
  if(Math.abs(b*3-Math.round(b*3))<.105)return 2;
  return Math.abs(b*4-Math.round(b*4))<.125?1:0;
}
function collect(music,o,melody){
  const {notes}=music,conduct=o.mode==='conduct';
  let prior=null,carried=null,last=-Infinity,solo=null;
  return (bar,indices)=>{
    const groups=[];
    let sum=0;
    for(const id of indices)sum+=notes[id].vel;
    const average=sum/(indices.length||1);
    for(let i=0;i<indices.length;){
      const start=i,at=notes[indices[i]].at;
      while(i<indices.length&&notes[indices[i]].at===at)i++;
      let ids=indices.slice(start,i);
      const line=melody?.get(at);
      if(line&&o.mode==='perform'){
        // Only own the selected part. The backing (including a drum with
        // the same MIDI number) stays on its own original playback clock.
        const main=notes[line.id];
        ids=ids.filter(id=>{
          const n=notes[id];
          return n.track===main.track&&n.ch===main.ch&&n.drum===main.drum;
        });
      }
      const voices=voiceOrder(ids,notes,music.lead,prior,line?.id);
      const head=notes[voices[0]],pulse=metric(bar,at);
      const pause=at-last>=Math.min(480,bar.beat*.95);
      const phrase=line?.phrase||start===0||pause;
      const weight=pulse*(conduct?28:10)+(phrase?17:0)+(pause?24:0)+
        (head.track===music.lead?11:0)+clamp((head.vel-average)*.55,-12,18)+
        Math.min(14,14*(head.end-at)/Math.max(1,bar.beat))+Math.min(9,ids.length*2);
      const group={at,ids,voices,pulse,phrase,weight,tiers:[]};
      if(melody){
        const unit=bar.den===8&&bar.num>=6&&bar.num%3===0?3:1;
        group.beat=bar.i+'/'+Math.floor(beatNumber(bar,at)/unit+.045);
        group.lead=!!line;
        group.primary=!!line?.foreground;
        // Give a held or recently attacked melody room before asking for
        // a jump into the accompaniment. Later levels unlock that hand.
        if(line)solo=head;
        else if(solo&&!solo.drum&&at<Math.max(solo.end,solo.at+bar.beat))
          group.under=head.drum||solo.pitch-head.pitch>=15;
        // A strong off-beat in the melody outranks an accented backing beat.
        // Non-melodic onsets enter later tiers without moving the original.
        group.weight=(line?90+line.weight*6+(line.phrase?38:0):0)+
          (group.primary?28:0)+pulse*4+(pause?10:0)+clamp((head.vel-average)*.22,-8,9)+
          Math.min(13,13*(head.end-at)/Math.max(1,bar.beat))+
          (head.drum&&[35,36,38,40].includes(head.pitch)?12:0);
      }
      // For a single-track arrangement, let a sustained voice stand out
      // over concurrent bass attacks. Only rank the already chosen line,
      // never switch to a higher ornament to collect this bonus.
      if(line&&music.stems.length===1&&ids.length>1&&!head.drum){
        let bass=head.pitch;
        for(const j of ids)if(!notes[j].drum)bass=Math.min(bass,notes[j].pitch);
        group.weight+=6*Math.min(1,(head.pitch-bass)/12)*Math.min(1,(head.end-at)/Math.max(1,bar.beat));
      }
      groups.push(group);
      prior=head.pitch;last=at;
    }
    // Beat gestures are silent, restricted to an actual sustained source note,
    // never placed in a rest or used to replace a real attack at that beat.
    if((!melody||o.arrange!=='off')&&!o.rawNotes&&o.expand&&!music.timed&&o.mode!=='perform'&&(conduct||groups.length<2)){
      let next=0;
      const step=bar.den===8&&bar.num>=6&&bar.num%3===0?3:1;
      for(let k=0;k<bar.num;k+=step){
        const at=beatTime(bar,k);
        if(at>=bar.end||at>=music.length)break;
        while(next<indices.length&&notes[indices[next]].at<=at){
          const n=notes[indices[next++]];
          if(!carried||n.end>carried.end)carried=n;
        }
        if(!carried||carried.drum||at-carried.at<120||carried.end<=at+45)continue;
        const j=lowerBound(groups,at-100);
        if(groups[j]?.at<=at+100)continue;
        groups.splice(j,0,{at,ids:[],voices:[],pitch:carried.pitch,pulse:k?4:5,phrase:false,
          weight:conduct?69:1,tiers:[],gesture:true});
      }
    }
    for(const id of indices)if(!carried||notes[id].end>carried.end)carried=notes[id];
    return groups;
  };
}

// Insert one action only if *every* window spanning it can accommodate
// the action. A bare per-bar or past-only limit allows bursts at bar lines
// and can erase an already learned downbeat in the following phrase.
function fits(times,index,at,span,limit){
  if(!Number.isFinite(limit)||times.length<limit)return true;
  for(let start=Math.max(0,index-limit);start<=Math.min(index,times.length-limit);start++){
    if(Math.max(at,times[start+limit-1])-Math.min(at,times[start])<span)return false;
  }
  return true;
}
function claim(times,g,p){
  const at=g.at;
  let i=0;
  while(i<times.length&&times[i]<at)i++;
  if(!g.tiers.length&&((i>0&&at-times[i-1]<p.gap)||(i<times.length&&times[i]-at<p.gap)))return false;
  if(!fits(times,i,at,1000*p.speed,p.peak)||!fits(times,i,at,p.repeat,p.lanes))return false;
  times.splice(i,0,at);g.tiers.push(p.level);return true;
}

function select(blocks,options,limit){
  if(limit.raw){
    for(const {groups} of blocks)for(const g of groups)g.tiers=Array(Math.min(g.voices.length,limit.chord)).fill(1);
    return;
  }
  // An attack once admitted also exists at every more difficult level.
  // Rank each phrase once, with one salient attack per pulse before ornaments.
  for(const block of blocks){
    const cells=new Set();
    block.ranked=block.groups.slice().sort((a,b)=>b.weight-a.weight||a.at-b.at);
    for(const g of block.ranked){
      const cell=g.beat??Math.floor(g.at/(480*limit.speed));
      g.anchor=!cells.has(cell);cells.add(cell);
    }
    block.ranked.sort((a,b)=>Number(!!b.lead)-Number(!!a.lead)||Number(b.anchor)-Number(a.anchor)||b.weight-a.weight||a.at-b.at);
    block.melodic=block.ranked.filter(g=>g.lead).length;
    block.chords=block.ranked.filter(g=>g.voices.length>1);
  }
  for(let tier=1;tier<=limit.level;tier++){
    const p=levelProfile(tier,options);
    for(let i=0;i<blocks.length;i++){
      const block=blocks[i],times=[];
      const radius=1000*p.speed;
      // Blocks are at least 4 s of wall time. Only neighbours can interfere.
      for(let j=Math.max(0,i-1);j<=Math.min(i+1,blocks.length-1);j++){
        for(const g of blocks[j].groups){
          if(g.at<block.start-radius||g.at>=block.end+radius)continue;
          for(let n=0;n<g.tiers.length;n++)times.push(g.at);
        }
      }
      const share=options.mode==='conduct'&&tier<15?p.share*.85:p.share;
      let quota=Math.ceil(block.ranked.length*share);
      if(block.melodic){
        const lead=Math.ceil(block.melodic*Math.min(1,share*1.8));
        const backing=Math.ceil((block.ranked.length-block.melodic)*Math.max(0,(tier-4)/11));
        quota=lead+backing;
      }
      let want=quota-block.groups.reduce((n,g)=>n+Number(!!g.tiers.length),0);
      for(const g of block.ranked){
        if(want<=0)break;
        if(tier<=4&&g.lead===false||tier<=6&&g.under)continue;
        if(g.tiers.length||g.gesture&&tier<(options.mode==='conduct'?2:6))continue;
        if(claim(times,g,p))want--;
      }
      for(let voice=1;voice<p.chord;voice++){
        const unlocked=[0,5,9,12,14,15][voice];
        const fraction=(tier-unlocked+1)/(16-unlocked);
        const eligible=block.chords.filter(g=>g.voices.length>voice&&g.tiers.length>=voice);
        let allowance=Math.ceil(eligible.length*fraction)-eligible.filter(g=>g.tiers.length>voice).length;
        for(const g of eligible){
          if(allowance<=0)break;
          if(g.tiers.length===voice&&claim(times,g,p))allowance--;
        }
      }
    }
  }
}

const plans=new Map();
function layouts(available,size){
  const id=available*8+size;
  if(!plans.has(id)){
    const rows=[];
    for(let bits=available;bits;bits=(bits-1)&available){
      const row=[];
      for(let k=0;k<6;k++)if(bits&(1<<k))row.push(k);
      if(row.length===size)rows.push(row);
    }
    plans.set(id,rows.reverse());
  }
  return plans.get(id);
}
const DRUMS={35:0,36:0,37:.2,38:.32,40:.32,42:.57,44:.57,46:.75,49:1,51:1};
function lanePlanner(music,p,silent){
  const {lanes}=p,half=lanes/2;
  const last=Array(lanes).fill(null),load=Array(lanes).fill(0),hand=[null,null];
  const pitchBins=new Uint32Array(128);
  for(let i=0;i<music.notes.length;i++)if(!silent?.has(i))pitchBins[music.notes[i].pitch]++;
  function quantile(q){
    let count=(music.notes.length-(silent?.size??0))*q;
    for(let k=0;k<128;k++)if((count-=pitchBins[k])<=0)return k;
    return 127;
  }
  const min=quantile(.08),range=Math.max(12,quantile(.92)-min);
  let prev=null,prevSide=1,streak=0;
  // At most twenty possible fingerings for a six-key chord. Evaluate them
  // together so the low voice cannot steal the only reachable melody lane.
  return (g,tones)=>{
    let available=0;
    for(let k=0;k<lanes;k++)if(!last[k]||g.at-last[k].at>=p.repeat)available|=1<<k;
    const rows=layouts(available,tones.length);
    const desired=tones.map(({n},i)=>{
      if(n.drum&&DRUMS[n.pitch]!=null)return Math.round(DRUMS[n.pitch]*(lanes-1));
      const register=clamp((n.pitch-min)/range,0,1);
      return (tones.length>1 ? .45*register+.55*i/(tones.length-1):register)*(lanes-1);
    });
    let best=Infinity,choice;
    for(const row of rows){
      let cost=0;
      if(row.length>1&&(row[0]<half)===(row.at(-1)<half))cost+=10;
      for(let i=0;i<row.length;i++){
        const k=row[i],side=Number(k>=half),n=tones[i].n,prior=last[k];
        cost+=Math.abs(k-desired[i])*(n.drum?6:p.level<4 ? .72:1.1);
        cost+=load[k]*.74;
        if(prior){
          const dt=(g.at-prior.at)/p.speed;
          cost+=Math.max(0,350-dt)/78;
          if(prior.end>g.at-p.release)cost+=5;
          if(dt>=390&&prior.pitch===n.pitch)cost-=.6;
        }
        const h=hand[side];
        if(h&&g.at-h.at<100*p.speed&&Math.abs(k-h.lane)>=half-1&&
          (k-h.lane)*(n.pitch-h.pitch)<0)cost+=7;
        if(row.length===1&&prev){
          const dt=(g.at-prev.at)/p.speed;
          if(side===prevSide&&dt<700)cost+=(dt<220?3.5:1.1)+Math.min(4,streak*.86);
          if((k-prev.lane)*(n.pitch-prev.pitch)<0)cost+=1.4;
          if(dt<260&&Math.abs(k-prev.lane)===lanes-1)cost+=1.2;
        }
      }
      if(cost<best){choice=row;best=cost;}
    }
    if(!choice)throw Error('incompatible');
    for(let k=0;k<lanes;k++)load[k]*=.91;
    for(let i=0;i<choice.length;i++){
      const k=choice[i],side=Number(k>=half);
      load[k]++;
      last[k]=hand[side]=prev={...tones[i].n,lane:k,at:g.at};
      streak=prevSide===side?streak+1:1;prevSide=side;
    }
    return choice;
  };
}
function materialize(blocks,music,o,p,chart){
  const primary=chart.version===2?new Set():null;
  const choose=lanePlanner(music,p,primary?audibleSource(music).silent:null),targets=chart.targets;
  for(const {groups} of blocks)for(const g of groups){
    const count=g.tiers.length;
    if(!count)continue;
    const tones=g.gesture?[{n:{pitch:g.pitch,end:g.at},refs:[],voice:0}]:
      g.voices.slice(0,count).map((id,voice)=>({n:music.notes[id],refs:[],voice}));
    tones.sort((a,b)=>a.n.pitch-b.n.pitch);
    for(const id of g.ids){
      const n=music.notes[id];
      let tone=tones.find(t=>t.n.pitch===n.pitch&&(!primary||!!t.n.drum===!!n.drum));
      if(!tone&&(p.raw||o.strategy==='simple'||o.device==='pointer')){
        tone=tones.reduce((a,b)=>Math.abs(a.n.pitch-n.pitch)<=Math.abs(b.n.pitch-n.pitch)?a:b);
      }
      if(tone&&tone.refs.length<MAX_NOTES&&(!primary||!!tone.n.drum===!!n.drum))tone.refs.push(id);
    }
    const lanes=choose(g,tones);
    for(let i=0;i<count;i++){
      const {voice,n,refs}=tones[i],{at}=g;
      const kind=o.mode==='conduct'&&!p.raw?(g.phrase||g.pulse===5?'cue':'step'):
        g.gesture?'step':o.mode==='story'&&!p.raw?'echo':g.pulse>=4?'accent':'tap';
      const t={at,end:at,lane:lanes[i],pitch:n.pitch,kind,refs};
      if(!n.drum&&!g.gesture&&o.mode!=='conduct'&&n.end-at>=p.hold)t.end=Math.min(n.end,music.length);
      if(g.gesture)t.extra=true;
      if(voice>0||g.gesture||(!g.lead&&!g.phrase&&g.pulse<4&&g.tiers[voice]>Math.max(2,p.level-4)))t.optional=true;
      if(g.lead&&voice===0&&t.end>t.at)primary?.add(t);
      targets.push(t);
      if(targets.length>MAX_NOTES)throw Error('tooBig');
    }
  }
  // Resolve holds after all fingers are known. Preserve each next attack,
  // leaving a real release gap. A shortened gesture never cuts the MIDI audio.
  const next=Array(p.lanes).fill(Infinity);
  const single=o.device==='pointer'||o.strategy==='simple'||p.level<=4&&!p.raw;
  for(let i=targets.length-1;i>=0;i--){
    const t=targets[i];
    const bound=single?(targets[i+1]?.at??Infinity):next[t.lane];
    const end=Math.min(t.end,bound-p.release);
    if(end-t.at>=p.hold&&end>t.at){
      t.kind='hold';t.end=end;
    }else t.end=t.at;
    next[t.lane]=t.at;
  }
  if(!p.raw)shapeHolds(targets,p,primary);
}

// Recorded piano files frequently contain long, overlapping pedal tails. Do
// not interpret all of those as a demand for a sustained finger. Reserve room
// for melody attacks, prefer the longest voice, and let quiet phrases breathe.
function shapeHolds(targets,p,primary){
  const allowance=p.level<5 ? .12:p.level<9 ? .17:p.level<13 ? .22:.27;
  const spacing=p.speed*Math.max(470,1670-80*p.level);
  const limit=p.level<9?1:p.lanes===6&&p.level>=13?3:2;
  let credit=1,active=[],last=-Infinity;
  for(let i=0;i<targets.length;){
    const at=targets[i].at,start=i;
    active=active.filter(t=>t.end+p.release>at);
    let best;
    while(i<targets.length&&targets[i].at===at){
      const t=targets[i++];
      if(t.kind!=='hold')continue;
      if(!best||primary?.has(t)||!primary?.has(best)&&t.end>best.end)best=t;
    }
    credit=Math.min(1,credit+(i-start)*allowance);
    let keep=best&&credit>=1&&at-last>=spacing&&active.length<limit;
    // Early levels teach isolated holds before layering two-hand patterns.
    if(keep&&p.level<5&&targets[i]?.at<best.end+p.release)keep=false;
    if(keep){credit-=1;last=at;active.push(best);}
    for(let j=start;j<i;j++){
      const t=targets[j];
      if(t.kind==='hold'&&(!keep||t!==best)){
        t.kind='tap';t.end=t.at;
      }
    }
  }
}

// Build directly from the tempo map. Sustains may cross bars. The source
// bytes and all source note positions remain immutable.
export async function gradedChart(music,o,chart,progress,arrange){
  const p=levelProfile(o.level,o),blocks=[];
  if(p.lanes===6)Object.assign(chart,sixOptions(o));
  const modern=chart.version===2&&!p.raw&&o.mode!=='conduct';
  const track=o.track>=0?o.track:!modern&&o.mode==='perform'&&!p.raw&&!music.stems.every(s=>s.drum)?music.lead:-1;
  const path=modern?melodyPlan(music,track):null;
  const source=modern?audibleSource(music):null;
  const pitched=track===-1?source?.pitched.size:source?.pitched.has(track);
  const consume=collect(music,o,path);
  const span=Math.round(6000*p.speed);
  let block=null;
  for(const bar of music.bars){
    if(bar.i%128===0)await progress(Math.floor(50*bar.i/music.bars.length));
    const ids=[];
    for(let j=lowerBound(music.notes,bar.at);j<music.notes.length&&music.notes[j].at<bar.end;j++)
      if((track===-1||music.notes[j].track===track)&&!source?.silent.has(j))ids.push(j);
    if(!p.raw&&o.arrange!=='off')arrange(bar,source?.silent);
    for(const g of consume(bar,ids)){
      if(modern&&o.mode==='perform'&&(!g.lead||pitched&&music.notes[g.voices[0]].drum))continue;
      if(!block||g.at>=block.end){
        const start=Math.floor(g.at/span)*span;
        block={groups:[],start,end:start+span};blocks.push(block);
      }
      block.groups.push(g);
    }
  }
  if(!blocks.length)throw Error('noNotes');
  await progress(52);
  select(blocks,o,p);
  await progress(86);
  materialize(blocks,music,o,p,chart);
  if(!chart.targets.length)throw Error('noNotes');
  if(o.mode==='conduct')chart.events.push({at:0,type:'actor',value:'conduct'});
  return chart;
}
