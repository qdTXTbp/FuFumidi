import { beatNumber, beatTime, clamp, lowerBound } from './score.js';

// Inference consumes immutable source notes and returns their exact indices.
// It does not depend on layout, playback speed or selected difficulty.
const cache=new WeakMap(),sources=new WeakMap();
const leadName=/melody|\blead\b|vocal|solo|主旋律|主唱|旋律|歌声|メロディ/i;
const backingName=/accomp|ostinato|arpeggio|\bpad\b|chord|backing|counter.?melody|副旋律|伴奏|和弦|和声|琶音/i;
const bassName=/\bbass\b|contrabass|低音|贝斯/i;
const kickSnare=new Set([35,36,38,40]);
const duration=n=>n.end-n.at;
const part=n=>n.track*16+(n.ch??0);

// CC7 and CC11 independently gate each MIDI channel, including percussion.
// Do not mutate the note array: refs, replay ownership and exports use its indices.
export function audibleSource(music){
  if(sources.has(music))return sources.get(music);
  const muted=new Set(music.stems.filter(s=>s.muted).map(s=>s.track));
  const controls=music.controls||[],level=new Set(),expression=new Set();
  const silent=new Set(),pitched=new Set();
  let k=0;
  for(let i=0;i<music.notes.length;i++){
    const n=music.notes[i];
    while(k<controls.length&&controls[k].at<=n.at){
      const c=controls[k++];
      if(c.kind!=='cc'||(c.cc!==7&&c.cc!==11))continue;
      const set=c.cc===7?level:expression;
      if(c.val===0)set.add(c.ch);else set.delete(c.ch);
    }
    const ch=n.ch??(n.drum?9:0);
    if(muted.has(n.track)||n.muted||n.vel<=0||level.has(ch)||expression.has(ch))silent.add(i);
    else if(!n.drum)pitched.add(n.track);
  }
  const value={silent,pitched};
  sources.set(music,value);
  return value;
}

function nameWeight(name){
  if(backingName.test(name))return -3;
  // A GM program label alone is not evidence of an authored melody stem.
  if(leadName.test(name)&&!/^synth lead$/i.test(name))return 5.5;
  if(bassName.test(name))return -2.2;
  return /^voice$/i.test(name)?1.3:0;
}
function salience(n,beat){
  return clamp((n.pitch-48)/14,-1.2,2.2)+clamp((n.vel-70)/48,-1.1,.9)+
    Math.min(1.3,duration(n)/beat);
}

function profile(ids,notes,bias,span,beat,last){
  let prev,attacks=0,steps=0,repeated=0,pitch=0,vel=0,length=0;
  const shape=[];
  for(let i=0;i<ids.length;){
    let n=notes[ids[i++]];
    // MIDI chord order varies between writers. Infer the representative
    // voice before scoring a part, rather than using the first (often bass).
    while(i<ids.length&&notes[ids[i]].at===n.at){
      const candidate=notes[ids[i++]];
      if(salience(candidate,beat)>salience(n,beat))n=candidate;
    }
    if(prev){
      const leap=Math.abs(n.pitch-prev.pitch);
      if(leap===0)repeated++;
      if(leap>0&&leap<=7)steps++;
      if(shape.length<8)shape.push(n.pitch-prev.pitch);
    }
    prev=n;attacks++;
    pitch+=n.pitch;vel+=n.vel;
    length+=Math.min(duration(n),beat*1.5);
  }
  const contour=shape.join(','),loop=attacks>=4&&last===contour;
  const moves=Math.max(1,attacks-1);
  const score=bias+clamp((pitch/attacks-52)/9,-2,2)+
    clamp((vel/attacks-70)/45,-.85,.9)+1.35*Math.min(1,length/span)+
    1.4*Math.min(1,length/(attacks*beat))+1.55*steps/moves-1.1*repeated/moves-
    1.65*(1-attacks/ids.length)-Math.max(0,attacks*beat/span-2)*.9-(loop ? .95 : 0);
  return {score,contour,until:prev.end};
}

// A high sustained voice can span many arpeggio attacks. Do not force it
// to detour to each lower note, or let an isolated bass pickup pull the
// following chord away from its top line. No event is moved on the timeline.
function traceVoice(ids,notes,beat,result){
  let rows=[],ceiling;
  let poly=false;
  for(let k=1;k<ids.length&&!poly;k++){
    const n=notes[ids[k]],prior=notes[ids[k-1]];
    poly=n.at===prior.at||n.at<prior.end-beat*.25&&Math.abs(n.pitch-prior.pitch)>8;
  }
  function finish(){
    if(!rows.length)return;
    let node=rows.reduce((a,b)=>a.value>=b.value?a:b);
    while(node){
      const {id,prior,base}=node,n=notes[id];
      const phrase=!prior||n.at-notes[prior.id].at>beat*1.35;
      const body=clamp(duration(n)/beat,0,1);
      const foreground=base>=1.5||body>=.56||n.vel>=92;
      result.set(n.at,{id,phrase,weight:base+body,foreground});
      node=prior;
    }
    rows=[];ceiling=null;
  }
  for(let i=0;i<ids.length;){
    const at=notes[ids[i]].at;
    if(rows.length&&at-notes[rows[0].id].at>beat*2&&at>ceiling.end)finish();
    const chord=[];
    let top=-1,longest=0;
    while(i<ids.length&&notes[ids[i]].at===at){
      const id=ids[i++],n=notes[id];
      top=Math.max(top,n.pitch);
      longest=Math.max(longest,duration(n));
      const base=salience(n,beat);
      chord.push({id,base,value:base,prior:null});
    }
    // A simultaneous grace note must not take the lead purely because
    // of register. With no sustained alternative, keep staccato intact.
    if(chord.length>1&&longest>=beat*.65){
      const grace=Math.min(100,beat*.2);
      for(const node of chord)if(duration(notes[node.id])<grace){
        node.base-=3;
        node.value=node.base;
      }
    }
    if(chord.length>8)chord.sort((a,b)=>b.base-a.base||a.id-b.id).length=8;
    const peak=notes[chord.reduce((a,b)=>a.base>=b.base?a:b).id];
    const drop=ceiling?ceiling.pitch-top:0;
    // A solo line can overlap slightly at legato transitions.
    if(poly&&drop>=7&&ceiling.end-at>Math.min(.16*beat,duration(peak)*.45)&&
      (duration(peak)<duration(ceiling)*.78||duration(peak)<.6*beat||
        drop>=12&&peak.vel<=ceiling.vel+5&&at-ceiling.at<beat*1.3))continue;
    // Wide, quiet alternating leaps between two nearby high attacks are
    // normally the left hand. Bound look-ahead to keep dense files linear.
    if(poly&&(drop>=9&&at-ceiling.at<=beat*1.5||!ceiling)){
      let under=false;
      for(let j=i;j<ids.length&&j<i+16;j++){
        const next=notes[ids[j]];
        if(next.at-at>beat*(ceiling ? 1 : .32))break;
        if(next.pitch-top<10)continue;
        const weak=duration(peak)<.65*beat&&duration(next)>=duration(peak)*1.4&&duration(next)>.46*beat;
        const between=ceiling&&Math.abs(next.pitch-ceiling.pitch)<=9&&
          peak.vel<=(next.vel+ceiling.vel)/2+(drop>=14?3:-6);
        if(weak||between){under=true;break;}
      }
      if(under)continue;
    }
    for(const node of chord){
      if(notes[node.id].pitch===top)node.value+=.5;
      let best=-Infinity;
      for(const prev of rows){
        const dist=Math.abs(notes[prev.id].pitch-notes[node.id].pitch);
        const score=prev.value-.055*Math.min(12,dist)+(dist>0&&dist<=5 ? .32 : 0);
        if(score>best){best=score;node.prior=prev;}
      }
      if(node.prior)node.value+=best;
    }
    rows=chord;
    ceiling=notes[rows.reduce((a,b)=>a.value>=b.value?a:b).id];
  }
  finish();
}

export function melodyPlan(music,track=-1){
  if(track===-1&&cache.has(music))return cache.get(music);
  const {notes,bars}=music,{silent}=audibleSource(music);
  const names=new Map(music.stems.map(s=>[s.track,nameWeight(s.name||'')]));
  const choices=[],motifs=new Map(),result=new Map(),segments=[];
  let previous=new Map(),best=null;
  for(const bar of bars){
    const unit=bar.den===8&&bar.num%3===0?3:Math.max(1,Math.ceil(bar.num/2));
    const windows=new Map();
    for(let i=lowerBound(notes,bar.at);i<notes.length&&notes[i].at<bar.end;i++){
      const n=notes[i];
      if(silent.has(i)||track>=0&&n.track!==track)continue;
      const index=Math.floor(beatNumber(bar,n.at)/unit);
      if(!windows.has(index))windows.set(index,{pitched:new Map(),drums:[]});
      const w=windows.get(index);
      if(n.drum){w.drums.push(i);continue;}
      const key=part(n);
      if(!w.pitched.has(key))w.pitched.set(key,[]);
      w.pitched.get(key).push(i);
    }
    for(const [index,{pitched,drums}] of windows){
      const current=new Map();
      const start=beatTime(bar,index*unit);
      const units=Math.max(1,Math.min(unit,bar.num-index*unit));
      const span=Math.max(1,Math.min(bar.end,beatTime(bar,index*unit+units))-start);
      const beat=span/units;
      let winner=null;
      if(!pitched.size){
        for(const id of drums){
          const n=notes[id],weight=(kickSnare.has(n.pitch)?3:0)+n.vel/127;
          if(best?.until>n.at)continue;
          if(weight>(result.get(n.at)?.weight??-1))
            result.set(n.at,{id,weight,foreground:kickSnare.has(n.pitch),phrase:false});
        }
        continue;
      }
      // A resting finger on a sustained note remains a candidate through
      // the next window. A true new solo may still beat that continuation.
      if(best?.until>start&&!pitched.has(best.key)){
        const held=Math.min(1,(best.until-start)/span);
        winner={...best,ids:[],parent:best,value:best.value+held*(4.2+clamp(best.score*.45,0,4))};
        current.set(best.key,winner);
      }
      for(const [key,ids] of pitched){
        const first=notes[ids[0]];
        const obs=profile(ids,notes,names.get(first.track)||0,span,beat,motifs.get(key));
        motifs.set(key,obs.contour);
        const keep=previous.get(key);
        const continuity=keep&&first.at-keep.until<beat*1.35?1.15:0;
        const parent=keep&&keep.value+continuity>=best.value?keep:best;
        const value=obs.score+(parent?.value??0)+(parent===keep?continuity:0);
        const state={key,ids,value,parent,beat,score:obs.score,until:obs.until};
        current.set(key,state);
        if(!winner||value>winner.value)winner=state;
      }
      previous=current;best=winner;
    }
  }
  for(let state=best;state;state=state.parent)if(state.ids.length)choices.push(state);
  let active;
  for(const s of choices.reverse()){
    if(!active||s.key!==active.track||notes[s.ids[0]].at-active.until>s.beat*2){
      active={track:s.key,ids:[],beat:s.beat};segments.push(active);
    }
    active.until=s.until;
    for(const id of s.ids)active.ids.push(id);
  }
  for(const segment of segments)traceVoice(segment.ids,notes,segment.beat,result);
  if(track===-1)cache.set(music,result);
  return result;
}
