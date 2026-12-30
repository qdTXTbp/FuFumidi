import { barAt, beatTime, beatNumber, clamp, lowerBound, sorted, uid } from './score.js';
import { nearestNote, sortEvents, chartIssues, adapt, ACTIONS, LANES } from './chart.js';

export const STAGE=['scene','effect','actor','camera','caption','backdrop'];
export const LOGIC=['mode','ensemble','branch','end'];
export const laneFor=(x,count=LANES)=>x.type?(STAGE.includes(x.type)?count:count+1):x.lane;
export const inRange=(rows,start,end)=>rows.slice(lowerBound(rows,start),lowerBound(rows,end));
export const partOf=(chart,id)=>chart.variants.find(v=>v.id===id)||chart;

export function snapTime(music,ms,divisions=4,allowEnd=false){
  const last=allowEnd?music.length:Math.max(0,music.length-1);
  const at=clamp(ms,0,last);
  if(!divisions)return Math.round(at);
  const bar=barAt(music,at);
  const value=beatTime(bar,Math.round(beatNumber(bar,at)*divisions)/divisions);
  return clamp(Math.round(Math.min(value,bar.end)),0,last);
}
export function bindNote(music,item,track=-1,tolerance=90){
  const ref=nearestNote(music,item.at,track,tolerance);
  const n=music.notes[ref];
  return {...item,pitch:n?.pitch??item.pitch,refs:n?[ref]:[],extra:!n};
}
export function newAction(music,at,lane,kind,track=-1){
  const bar=barAt(music,at);
  const end=kind==='hold'?Math.min(music.length,beatTime(bar,beatNumber(bar,at)+1)):at;
  const item={kind,lane,pitch:60+lane,at,end,refs:[],extra:true,lock:false,optional:false,route:''};
  return kind==='pedal'?item:bindNote(music,item,track);
}
export function newCue(type,at,options={}){
  if(type==='branch')return {type,at,route:'',condition:'accuracy',threshold:75,yes:'encore',no:'return'};
  return {type,at,route:'',value:({
    mode:'conduct',caption:options.caption||'',scene:'night',effect:'stars',camera:'close',
    actor:'wave',ensemble:'all',backdrop:options.backdrop||'',end:'encore'
  })[type]};
}
// Use the same snapped, clamped displacement for a drag preview and the saved chart.
export function chartShift(items,music,delta,rows=0,count=LANES){
  if(!items.length)return {dt:0,dy:0};
  let min=Infinity,max=-Infinity,lo=count-1,hi=0;
  for(const x of items){
    min=Math.min(min,x.at);max=Math.max(max,x.type?x.at:Math.max(x.at+1,x.end));
    if(!x.type){lo=Math.min(lo,x.lane);hi=Math.max(hi,x.lane);}
  }
  const dt=clamp(Math.round(delta),-min,music.length-max);
  const dy=items.some(x=>!x.type)?clamp(rows,-lo,count-1-hi):0;
  return {dt:dt||0,dy:dy||0};
}
export function nudgeTime(music,at,direction,divisions){
  if(!divisions)return clamp(at+direction,0,music.length-1);
  const bar=barAt(music,Math.max(0,at-(direction<0?1:0)));
  const index=beatNumber(bar,at)*divisions;
  const j=direction>0?Math.floor(index)+1:Math.ceil(index)-1;
  let next=beatTime(bar,j/divisions);
  // A prior subdivision may round into the current millisecond in fast or uneven bars.
  if((next-at)*direction<=0)next=beatTime(bar,(j+direction)/divisions);
  return clamp(next,bar.at,Math.min(music.length-1,bar.end));
}
export function moveItems(items,music,delta,rows=0,track=-1,count=LANES){
  const {dt,dy}=chartShift(items,music,delta,rows,count);
  return items.map(x=>{
    if(x.type)return {...x,at:x.at+dt};
    const item={...x,at:x.at+dt,end:x.end+dt,lane:x.lane+dy};
    return dt&&!x.extra?bindNote(music,item,track):item;
  });
}
export function routes(part){
  const all=new Set();
  for(const e of part.events)if(e.type==='branch'){
    if(e.yes)all.add(e.yes);
    if(e.no)all.add(e.no);
  }
  return [...all];
}
// Keep only the path that reaches this fork. Other choices still follow the performance.
export function traceBranch(events,fork,side){
  if(side!=='yes'&&side!=='no')throw Error('badFork');
  const paths=new Map();
  for(const e of sortEvents(events.filter(e=>e.type==='branch'))){
    const prev=e.route?paths.get(e.route):null;
    if(e.route&&!prev)throw Error('unreachable');
    if(e===fork){
      const decisions=new Map([[e.at,side]]);
      for(let link=prev;link;link=link.prev)decisions.set(link.at,link.side);
      return decisions;
    }
    if(e.route)paths.delete(e.route);else paths.clear();
    paths.set(e.yes,{at:e.at,side:'yes',prev});
    paths.set(e.no,{at:e.at,side:'no',prev});
  }
  throw Error('badFork');
}
export function review(chart,music,opts){
  const issues=new Set(chartIssues(chart,music));
  const parts=[chart,...chart.variants];
  const failures=[];
  const seen=new Set();
  for(const part of parts){
    if(part!==chart){
      for(const code of chartIssues({...chart,...part},music))issues.add(code);
      const key=[part.level,part.device].join('/');
      if(seen.has(key)||!part.level&&!part.device)issues.add('invalidChart');
      seen.add(key);
    }
    for(const t of part.targets){
      if(!ACTIONS.includes(t.kind))issues.add('invalidTarget');
    }
  }
  try{adapt(chart,opts);}catch(e){failures.push({code:e.message,bar:barAt(music,e.at||0).i+1});}
  if(!chart.title?.trim()||chart.goal<1||chart.goal>100||!Number.isInteger(chart.goal))issues.add('invalidChart');
  return {issues:[...issues],failures};
}

// Immutable pages share unedited targets, even when undoing a large batch.
export class ChartBook {
  constructor(chart){this.chart=chart;this.id='';this.undo=[];this.redo=[];}
  get part(){return partOf(this.chart,this.id);}
  commit(next,id=this.id){
    this.undo.push({chart:this.chart,id:this.id});
    if(this.undo.length>50)this.undo.shift();
    this.redo=[];this.chart=next;this.id=id;
  }
  travel(backward){
    const stack=backward?this.undo:this.redo;
    if(!stack.length)return;
    (backward?this.redo:this.undo).push({chart:this.chart,id:this.id});
    const before=stack.pop();this.chart=before.chart;this.id=before.id;
  }
  replace(before,after){
    const skip=new Set(before),part=this.part;
    const targets=part.targets.filter(x=>!skip.has(x)),events=part.events.filter(x=>!skip.has(x));
    for(const x of after)(x.type?events:targets).push(x);
    const next={...part,targets:sorted(targets),events:sortEvents(events)};
    this.commit(part===this.chart?next:{...this.chart,variants:this.chart.variants.map(v=>v===part?next:v)});
    return after;
  }
  variant(device,level,empty=false){
    if(level==='original'||!device&&!level||this.chart.variants.some(v=>v.device===device&&v.level===level)||this.chart.variants.length>=32)
      throw Error('invalidChart');
    const {targets,events}=this.part;
    const id=uid();
    const part={id,device,level,targets:empty?[]:targets.slice(),events:empty?[]:events.slice()};
    this.commit({...this.chart,variants:[...this.chart.variants,part]},id);
  }
  removeVariant(){
    if(!this.id)return;
    this.commit({...this.chart,variants:this.chart.variants.filter(v=>v.id!==this.id)},'');
  }
}
export function realign(chart,music,duration,shift=0){
  const factor=music.length/Math.max(1,duration);
  const at=n=>clamp(Math.round(n*factor+shift),0,music.length);
  const part=({targets,events})=>({
    targets:targets.map(x=>{
      const next={...x,at:at(x.at),end:at(x.end)};
      if(next.kind==='hold'&&next.at===next.end)next.kind='tap';
      return !x.extra?bindNote(music,next):next;
    }).filter(x=>x.at<music.length),
    events:events.map(x=>({...x,at:at(x.at)}))
  });
  return {...chart,...part(chart),source:'custom',version:1,musicKey:music.key,sequence:music.sequence,
    manualBpm:music.manualBpm,extras:[],variants:chart.variants.map(v=>({...v,...part(v)}))};
}
