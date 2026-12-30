import { encodeMidi } from '../midi.js';
import { barAt, lowerBound, beatNumber, clamp } from './score.js';
import { laneCount } from './six.js';
import { Playback } from './session.js';
import { roleOf, partnerEvent } from './ensemble.js';

const round=v=>Math.round(v*10)/10;
const meter=()=>({count:0,early:0,late:0,miss:0,release:0,holds:0,total:0,error:0});
function add(row,d){
  row.count++;row.total+=d.points;
  if(!d.points)row.miss++;
  else {row.early+=Number(d.delta < -16);row.late+=Number(d.delta>16);row.error+=d.delta;}
  if(d.release!=null){row.holds++;row.release+=d.release;}
}
function finish(row){
  return {...row,accuracy:round(100*(row.credit??row.total)/Math.max(1,row.count)),
    offset:round(row.error/Math.max(1,row.count-row.miss)),endOffset:round(row.release/Math.max(1,row.holds))};
}
// Only the currently held keys need a Map. A matching key-up always has
// a nonzero index, so a typed array can store even a negative playedAt.
function releaseIndices(events){
  const pressed=new Map(),releases=new Uint32Array(events.length);
  for(let i=0;i<events.length;i++){
    const e=events[i];
    if(e.kind==='down')pressed.set(e.token,i);
    else if(e.kind==='up'&&pressed.has(e.token)){
      releases[pressed.get(e.token)]=i;pressed.delete(e.token);
    }
  }
  return releases;
}
export function performanceReview(music,chart,replay,{summaryOnly=false}={}) {
  const lanes=Array.from({length:laneCount(chart)},()=>({...meter(),credit:0}));
  const releases=summaryOnly&&replay.options.noteMode==='hard'?null:releaseIndices(replay.events);
  const bars=new Map(),notes=[],actions=[],errors=[];
  const byIndex=new Map(),hands=laneCount(chart)/2;
  let hasNotes=false;
  const game=new Playback(music,chart,replay,{
    attack(t,e){
      const {input,at,index,player,mode,rule}=e;
      const release=releases?.[game.index-1];
      const up=release?replay.events[release]:null;
      const end=up?.playedAt??up?.at;
      byIndex.set(index,{end,velocity:input.velocity});
      if(!summaryOnly)actions.push({input,end,index});
      if(t.extra||t.kind==='pedal'||!t.refs.length)return;
      if(summaryOnly){
        hasNotes||=t.refs.some(i=>music.notes[i]);
        return;
      }
      const leader=t.refs.find(i=>music.notes[i]?.pitch===t.pitch)??t.refs[0];
      for(const ref of t.refs){
        const n=music.notes[ref];
        if(!n)continue;
        const played=mode==='perform'&&rule!=='rhythm'&&input.pitch!=null&&!n.drum&&ref===leader;
        const len=end!=null&&(played||t.kind==='hold'||t.refs.length===1)?Math.max(1,end-at):n.end-n.at;
        notes.push({at,end:at+len,pitch:played?input.pitch:n.pitch,vel:input.velocity&&t.refs.length===1?input.velocity:n.vel,
          ch:n.ch??(n.drum?9:0),program:n.program||0,bank:n.bank||0,ref,index,player,mode,offset:at-t.at});
      }
    },
    judge(detail,t,_session,credit){
      const d={...detail},bar=barAt(music,t.at);
      const attack=byIndex.get(d.index);
      byIndex.delete(d.index);
      if(attack?.end!=null&&t.kind==='hold'&&replay.options.noteMode!=='hard')d.release=Math.round((attack.end-t.end)/replay.options.speed);
      if(!bars.has(bar.i))bars.set(bar.i,{...meter(),bar:bar.i,at:bar.at,credit:0,syncopation:meter(),bass:meter(),
        dynamics:meter(),chords:meter(),combo:0,best:0});
      const b=bars.get(bar.i);
      // Use the actual dual-pitch credit for review accuracy. Keep the
      // timing-only challenge tallies and historical score format intact.
      b.credit+=credit;
      lanes[t.lane].credit+=credit;
      add(lanes[t.lane],d);add(b,d);
      b.combo=d.points?b.combo+1:0;b.best=Math.max(b.best,b.combo);
      const beat=beatNumber(bar,t.at);
      if(Math.abs(beat-Math.round(beat))>.08)add(b.syncopation,d);
      if(t.lane<hands)add(b.bass,d);
      if(attack?.velocity!=null){
        const goal=music.notes[t.refs[0]]?.vel??80;
        add(b.dynamics,{...d,points:d.points*Math.max(0,1-Math.abs(goal-attack.velocity)/64)});
      }
      if(t.refs.length>1||chart.targets[d.index-1]?.at===t.at||chart.targets[d.index+1]?.at===t.at)add(b.chords,d);
      if(!summaryOnly&&(!d.points||d.pitchCorrect===false))errors.push({at:t.at,lane:t.lane,index:d.index,bar:bar.i});
    }
  });
  const summary=game.result();
  const rows=[...bars.values()].sort((a,b)=>a.at-b.at).map(finish);
  const worst=rows.slice().sort((a,b)=>a.accuracy-b.accuracy||b.miss-a.miss).slice(0,12);
  const phrases=[];
  for(const row of rows){
    const i=Math.floor(row.bar/4);
    if(phrases.at(-1)?.id!==i)phrases.push({...meter(),id:i,bar:i*4});
    const item=phrases.at(-1);
    item.total+=row.credit;
    for(const key of ['count','miss','early','late','error','release','holds'])item[key]+=row[key];
  }
  return {summary,lanes:lanes.map(finish),bars:rows,worst,phrases:phrases.map(finish),
    ...(summaryOnly?{hasNotes}:{actions,notes,errors})};
}
export function challengeResult(report,goal,grade=1){
  const threshold=[65,82,94][clamp(grade,1,3)-1];
  let count=0,credit=0;
  for(const b of report.bars){
    if(goal==='combo'){count+=b.count;credit+=b.best;continue;}
    const stat=goal==='rhythm'?b:b[goal];
    count+=stat?.count||0;credit+=stat?.total||0;
  }
  const percent=count?round(100*credit/count):null;
  return {count,percent,threshold,passed:percent!=null&&percent>=threshold};
}

// The derived MIDI is never written over the source. For PPQ files preserve the
// original conductor map. For SMPTE use a linear millisecond time base.
export function performanceMidi(music,chart,replay,{quantize=false,player=0,report}={}){
  const take=report?.notes?report:performanceReview(music,chart,replay);
  const timing=music.timing||{division:1000,tempoMap:[{tick:0,us:1000000,sec:0}],sigMap:[{tick:0,num:4,den:4}]};
  const toTick=ms=>{
    const sec=Math.max(0,ms/1000);
    const tempo=timing.tempoMap[Math.max(0,lowerBound(timing.tempoMap,sec+1e-7,'sec')-1)];
    return Math.max(0,Math.round(tempo.tick+(sec-tempo.sec)*timing.division*1e6/tempo.us));
  };
  const grid=timing.division/4;
  const snapped=at=>quantize?Math.round(Math.round(at/grid)*grid):at;
  const tracks=new Map();
  function track(p,ch){
    const id=p*16+ch;
    if(!tracks.has(id))tracks.set(id,{name:'P'+p+' · '+replay.mode+' · '+(ch+1),ch,notes:[],events:[],ccs:[]});
    return tracks.get(id);
  }
  for(const n of take.notes){
    if(player&&player!==n.player)continue;
    const tr=track(n.player,n.ch),start=snapped(toTick(n.at)),end=Math.max(start+1,snapped(toTick(n.end)));
    if(tr.program!==n.program||tr.bank!==n.bank){
      tr.ccs.push({tick:start,ch:n.ch,cc:0,cv:n.bank});
      tr.events.push({tick:start,ch:n.ch,type:'program',program:n.program});
      tr.program=n.program;tr.bank=n.bank;
    }
    tr.notes.push({midi:n.pitch,vel:n.vel,ch:n.ch,start,end});
  }
  if(!tracks.size)throw Error('noNotes');
  const pedals=new Map();
  for(const e of replay.events){
    const down=e.kind==='down'&&e.lane===laneCount(chart),up=e.kind==='up'&&pedals.has(e.token);
    if(!down&&!up)continue;
    const p=down?(e.player||1):pedals.get(e.token);
    if(down)pedals.set(e.token,p);else pedals.delete(e.token);
    const ch=e.token.startsWith('p:')?Number(e.token.split(':')[1])%16:null;
    const parts=[...tracks].filter(([id])=>Math.floor(id/16)===p).map(([,tr])=>tr);
    const same=parts.filter(tr=>tr.ch===ch);
    for(const tr of same.length?same:parts)tr.ccs.push({tick:toTick(e.playedAt??e.at),cc:64,cv:down?127:0,ch:tr.ch});
  }
  const list=[...tracks.values()];
  list[0].events.push({type:'marker',tick:0,text:'FuFumidi '+replay.mode+' '+replay.hash+' '+(quantize?'grid':'take')+' '+(replay.calibration||0)+'ms'});
  return new Uint8Array(encodeMidi(list,timing));
}
export function companionTrack(music,chart,replay,split){
  const report=performanceReview(music,chart,replay);
  const rows=[];
  for(const {input,end,index} of report.actions){
    const t=chart.targets[index];
    if(roleOf(t,music,split)===2){
      const e=partnerEvent(input);
      rows.push(e,{at:end??Math.max(e.at+1,t.end),kind:'up',token:e.token});
    }
  }
  return rows.sort((a,b)=>a.at-b.at);
}
