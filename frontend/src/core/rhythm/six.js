import { barAt, beatNumber, beatTime, lowerBound, sorted, clamp } from './score.js';

export const STRATEGIES=['smart','exact','simple'];
export const TEMPLATES=['first','dialogue','finale'];
export const laneCount=chart=>chart?.lanes===6?6:0;
export const sixOptions=o=>({lanes:6,algorithm:2,strategy:STRATEGIES.includes(o?.strategy)?o.strategy:'smart'});
export const matchesLaneSpec=c=>c?.lanes===6&&c.algorithm===2&&STRATEGIES.includes(c.strategy);
const sameRoute=(a,b)=>!a.route||!b.route||a.route===b.route;
const overlap=(a,b)=>sameRoute(a,b)&&(a.at===b.at||a.kind==='hold'&&a.end>b.at);
const DRUM={35:0,36:0,37:1,38:2,40:2,42:3,44:3,46:4,49:5,51:5};

// Greedy scheduling keeps held fingers busy until their real release, including
// across bar lines. Never stagger a chord to conceal excessive polyphony.
export function distributor() {
  const active=Array.from({length:6},()=>[]),recent=Array(6).fill(-Infinity);
  const choose=(t,preferred,guard=0)=>{
    let best=-1,cost=Infinity;
    for(let k=0;k<6;k++){
      const a=active[k];
      if(a.length)active[k]=a.filter(x=>x.at===t.at||x.kind==='hold'&&x.end>t.at);
      if(active[k].some(x=>overlap(x,t)))continue;
      const distance=Math.abs(k-preferred)+(Math.floor(k/3)===Math.floor(preferred/3)?0:1.8);
      const fatigue=recent[k]+guard>t.at?4:0;
      if(distance+fatigue<cost){cost=distance+fatigue;best=k;}
    }
    if(best>=0){active[best].push(t);recent[best]=t.at;}
    return best;
  };
  return choose;
}

export function createSixWriter(music,o,chart,template='') {
  Object.assign(chart,sixOptions(o));
  const {notes}=music, choose=distributor();
  const exact=o.strategy==='exact', simple=o.strategy==='simple', easy=o.level==='easy';
  const gap=(exact?0:easy?210:o.level==='original'?0:82)*o.speed;
  // A one-second sliding budget is independent of bar-line and tempo changes.
  // The original level opts out, but never overrides the physical lane limit.
  const budget=o.level==='original'?Infinity:easy?7:exact?24:simple?10:16;
  const attacks=[];
  let previous=-Infinity,hand=0,carry=null;
  return (bar,indices)=>{
    let count=0;
    for(let i=0;i<indices.length;){
      const at=notes[indices[i]].at, begin=i;
      while(i<indices.length&&notes[indices[i]].at===at)i++;
      if(at-previous<gap)continue;
      if(Number.isFinite(budget)){
        while(attacks.length&&attacks[0]<=at-1000*o.speed)attacks.shift();
        if(attacks.length>=budget)continue;
      }
      const beat=beatNumber(bar,at);
      const accent=Math.abs(beat-Math.round(beat))<.055;
      if(template==='first'&&!accent&&count)continue;
      const group=indices.slice(begin,i);
      const low=group.reduce((a,b)=>notes[a].pitch<=notes[b].pitch?a:b);
      const rank=k=>{
        const n=notes[k];
        return (n.track===music.lead?30:0)+(n.drum?n.vel*.35:n.pitch+n.vel*.08);
      };
      const lead=group.reduce((a,b)=>rank(a)>=rank(b)?a:b);
      // Preserve the lead and the root first, then prefer salient inner voices.
      const selected=[lead];
      if(!simple&&o.device!=='pointer'&&template!=='first'&&low!==lead)selected.push(low);
      if(exact&&o.device!=='pointer'){
        const other=group.filter(k=>!selected.includes(k)).sort((a,b)=>rank(b)-rank(a)||a-b);
        selected.push(...other.slice(0,6-selected.length));
      }
      const voices=selected.slice(0,budget-attacks.length).sort((a,b)=>notes[a].pitch-notes[b].pitch||a-b);
      let accepted=0;
      for(const [v,k] of voices.entries()){
        const n=notes[k],secondary=voices.length>1&&k===low;
        const hold=!n.drum&&n.end-at>=Math.max(420,bar.beat*.95)&&template!=='first'&&
          (template!=='dialogue'||secondary);
        const kind=hold?'hold':chart.mode==='story'?'echo':accent?'accent':'tap';
        const target={at,end:hold?n.end:at,kind,refs:simple?group:[k],pitch:n.pitch};
        // Left and right gestures are selected independently from the original
        // channel, program and duration, all of which remain in music.notes.
        let preferred=voices.length>1?Math.round(.6+3.8*v/(voices.length-1)):
          clamp(Math.floor((n.pitch-38)/9),0,5);
        if(voices.length===6)preferred=v;
        if(n.drum)preferred=DRUM[n.pitch]??n.pitch%6;
        if(template==='first'||template==='finale'&&!accent)preferred=(hand%2)*3+hand%3;
        if(template==='dialogue')preferred=secondary?hand%3:3+hand%3;
        target.lane=choose(target,preferred,Math.ceil(130*o.speed));
        if(target.lane<0)continue;
        if(o.level==='adaptive'&&secondary)target.optional=true;
        chart.targets.push(target);accepted++;hand++;
        if(Number.isFinite(budget))attacks.push(at);
        if(!carry||carry.end<n.end)carry=n;
      }
      if(accepted){previous=at;count++;}
    }
    if(count<2&&o.expand&&!music.timed&&o.level!=='original'&&chart.mode!=='perform'&&carry?.end>bar.at){
      for(let j=1;j<Math.min(4,bar.num);j++){
        const at=beatTime(bar,j);
        if(at>=Math.min(bar.end,music.length,carry.end)||at-previous<Math.max(gap,260))continue;
        const t={at,end:at,kind:'step',pitch:carry.pitch,refs:[],extra:true,optional:j>1};
        t.lane=choose(t,(hand++%2)*3+1);
        if(t.lane>=0&&attacks.length<budget){chart.targets.push(t);previous=at;if(Number.isFinite(budget))attacks.push(at);}
      }
    }
  };
}

// Preserve the authored choreography (including route locks and gestures).
// Route each cue onto a free finger without mutating the source.
export function arrangeCuePulses(chart,o={}) {
  if(chart.lanes!==6)throw Error('invalidChart');
  const spec=sixOptions(o);
  const convert=part=>{
    const choose=distributor(),out=[];
    let phrase=-1,pulse=0;
    for(const t of sorted([...part.targets])){
      if(phrase!==t.at){phrase=t.at;pulse++;}
      const lane=t.lane<2?t.lane+Number(pulse%3===0):t.lane+1+Number(pulse%3!==1);
      const copy={...t,refs:t.refs.slice()};
      if(t.kind==='pedal'){out.push(copy);continue;}
      copy.lane=choose(copy,lane,100);
      if(copy.lane<0){
        if(t.lock)throw Object.assign(Error('incompatible'),{at:t.at});
        continue;
      }
      out.push(copy);
    }
    return {...part,targets:sorted(out),events:part.events.map(x=>({...x}))};
  };
  return {...convert(chart),...spec,variants:(chart.variants||[]).map(convert)};
}

export function templateChart(music,which) {
  if(!TEMPLATES.includes(which))throw Error('invalidChart');
  const chart={schema:1,mode:'fall',source:'custom',musicKey:music.key,version:1,author:'',
    title:music.title,description:'',scene:['sky','glass','night'][TEMPLATES.indexOf(which)],
    targets:[],events:[],extras:[],media:[],variants:[],goal:60,sequence:music.sequence,manualBpm:music.manualBpm||0};
  const write=createSixWriter(music,{strategy:which==='first'?'simple':'smart',
    level:which==='first'?'easy':'hard',speed:1,expand:false},chart,which);
  for(const b of music.bars){
    const from=lowerBound(music.notes,b.at),to=lowerBound(music.notes,b.end);
    write(b,Array.from({length:to-from},(_,i)=>from+i));
  }
  sorted(chart.targets);return chart;
}

// One path at a time for peaks. At a fork a shared voice counts once, and
// mutually exclusive variations are never flagged as a simultaneous chord.
export function analyzeChart(chart,music) {
  const lanes=laneCount(chart),load=Array(lanes).fill(0),active=load.map(()=>[]),issues=[];
  const targets=sorted([...chart.targets]), used=new Set(), last=[null,null],bars=new Map();
  let peak=0,chord=0,violations=0,left=0,shared=0,routePeak=0,sim=0,simPeak=0,at=-1;
  const routes=new Map(),onset=new Map();
  for(let i=0;i<targets.length;i++){
    const t=targets[i],route=t.route||'';
    if(at!==t.at){at=t.at;sim=simPeak=0;onset.clear();}
    while(left<i&&targets[left].at<=at-1000){
      const r=targets[left++].route||'';
      if(!r)shared--;
      else{const n=routes.get(r)-1;if(n)routes.set(r,n);else routes.delete(r);
        if(n+1===routePeak)routePeak=Math.max(0,...routes.values());}
    }
    if(!route){shared++;sim++;}
    else{
      routes.set(route,(routes.get(route)||0)+1);routePeak=Math.max(routePeak,routes.get(route));
      onset.set(route,(onset.get(route)||0)+1);simPeak=Math.max(simPeak,onset.get(route));
    }
    peak=Math.max(peak,shared+routePeak);chord=Math.max(chord,sim+simPeak);
    for(const ref of t.refs)used.add(ref);
    const bar=barAt(music,t.at).i, k=t.lane;
    if(!bars.has(bar))bars.set(bar,{bar,at:music.bars[bar].at,left:0,right:0,peak:0});
    const section=bars.get(bar);section.peak=Math.max(section.peak,shared+routePeak);
    const flag=(code,suggested=-1)=>{
      violations++;
      if(issues.length<300)issues.push({code,bar,at:t.at,target:t,suggested});
    };
    if(k<0||k>=lanes){flag('range');continue;}
    if(t.kind==='pedal')continue;
    load[k]++;
    const h=Number(k>=lanes/2);
    section[h?'right':'left']++;
    active[k]=active[k].filter(x=>x.at===at||x.end>at);
    const conflict=active[k].find(x=>overlap(x,t));
    if(conflict)flag(conflict.at===t.at?'collision':'occupied',active.findIndex(row=>!row.some(x=>overlap(x,t))));
    if(!conflict||t.end>conflict.end)active[k].push(t);
    if(sim+simPeak===lanes+1)flag('impossible');
    const prior=last[h];
    if(prior&&sameRoute(prior,t)&&prior.at!==at&&at-prior.at<100&&
      Math.abs(k-prior.lane)>=lanes/2-1&&Math.sign(k-prior.lane)*Math.sign(t.pitch-prior.pitch)<0)flag('crossing');
    last[h]=t;
  }
  return {load,peak,chord,issues,violations,sections:[...bars.values()],assigned:used.size,
    backing:music.notes.length?Math.round(100*Math.max(0,1-used.size/music.notes.length)):0};
}
