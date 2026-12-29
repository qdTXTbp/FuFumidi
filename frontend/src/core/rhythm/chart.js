import { gradedChart } from './graded-chart.js';
import { LEGACY_LEVELS, levelOf } from './difficulty.js';
import { modifiers, modifierFlags } from './performance-options.js';
import { practiceOptions } from './ensemble.js';
import { MODES, DEVICES, LEVELS, RULES, SOUNDS, MAX_NOTES, beatTime, clamp, sorted, lowerBound, digest } from './score.js';

import { laneCount, sixOptions, matchesLaneSpec, arrangeCuePulses, createSixWriter } from './six.js';

export const ACTIONS=['tap','hold','accent','cue','cut','echo','step','pedal'];
export const EVENTS=['scene','camera','effect','actor','mode','branch','end','caption','backdrop','ensemble'];
export const SCENES=['sky','sail','rain','night','citrus','glass','reed','pixel','radio','beam','storm','tide'];
export const EFFECTS=['none','ripple','stars','wind','pulse'];
export const ACTORS=['idle','wave','jump','bow','conduct'];
export const CAMERA=['wide','close','left','right'];
export const CONDITIONS=['accuracy','combo','miss','lane','last'];
export const CHART_VERSION=1;
export const LANES=6;

export function settings(raw={}) {
  if(raw.lanes!=null&&raw.lanes!==LANES)throw Error('invalidChart');
  const choose=(a,v,f)=>a.includes(v)?v:f;
  const mode=choose(MODES,raw.mode,'fall');
  return {
    ...modifiers(raw),
    ...sixOptions(raw),...practiceOptions(raw),
    mode, device:choose(DEVICES,raw.device,'keyboard'),
    // Preserve v1 tokens only on old replays and explicit author previews.
    level:Object.hasOwn(LEGACY_LEVELS,raw.level)?raw.level:String(levelOf(raw.level)),
    ...(raw.rawNotes===true?{rawNotes:true}:raw.adaptive===true&&raw.entry!=='ranked'?{adaptive:true}:{}),
    entry:choose(['free','ranked','voyage'],raw.entry,'free'),
    sound:choose(SOUNDS,raw.sound,mode==='perform'?'live':'follow'),
    rule:choose(RULES,raw.rule,mode==='perform'?'dual':'rhythm'),
    speed:clamp(Number(raw.speed)||1,.25,2),
    offset:clamp(Math.round(Number(raw.offset)||0),-500,500),
    track:Number.isInteger(raw.track)?raw.track:-1,
    expand:raw.expand!==false,
    arrange:['rhythm','bass','full'].includes(raw.arrange)?raw.arrange:'off',
    sameOctave:!!raw.sameOctave,
    reduceMotion:!!raw.reduceMotion,
    octave:clamp(Math.round(Number(raw.octave)||0),raw.device==='pad'?-5:-4,5),
    volume:clamp(Number(raw.volume??.65)||0,0,1),
    from:Math.max(0,Math.round(raw.from)||0),to:Math.max(0,Math.round(raw.to)||0),
    loop:!!raw.loop, audition:!!raw.audition,
    guide:!!raw.guide, auto:!!raw.auto,
    hidden:!!raw.hidden,
    variant:String(raw.variant||'').slice(0,64)
  };
}

export function blankChart(music,mode,source='custom') {
  return {...sixOptions(),schema:CHART_VERSION,source,musicKey:music.key,title:music.title,author:'',version:1,mode,
    description:'',scene:'sky',targets:[],events:[],variants:[],media:[],sequence:music.sequence,
    manualBpm:music.manualBpm||0,extras:[],goal:60};
}
export function noteTarget(n,index,lane,kind='tap',end=0) {
  return {at:n.at,end:end>n.at?end:n.at,lane,pitch:n.pitch,kind,refs:[index]};
}
export function barNotes(music,bar,track=-1) {
  const a=[];
  for(let j=lowerBound(music.notes,bar.at);j<music.notes.length;j++){
    const n=music.notes[j];
    if(n.at>=bar.end)break;
    if(track===-1||n.track===track)a.push(j);
  }
  return a;
}
export function nearestNote(music,at,track=-1,window=70) {
  let best=-1,d=window+1;
  for(let j=lowerBound(music.notes,at-window);j<music.notes.length;j++){
    const n=music.notes[j];
    if(n.at>at+window)break;
    const diff=Math.abs(n.at-at);
    if((track<0||n.track===track) && (diff<d || (diff===d&&n.vel>music.notes[best]?.vel))) {best=j;d=diff;}
  }
  return best;
}
export function density(targets){
  let peak=0,chord=0,simultaneous=0,prior=-1;
  for(let i=0,left=0;i<targets.length;i++){
    const at=targets[i].at;
    while(targets[left].at<=at-1000)left++;
    simultaneous=prior===at?simultaneous+1:1;
    prior=at;chord=Math.max(chord,simultaneous);peak=Math.max(peak,i-left+1);
  }
  return {peak,chord};
}

function chordFor(notes,indices) {
  const weights=Array(12).fill(0);
  for(const i of indices) {
    const n=notes[i];if(n.drum)continue;
    weights[n.pitch%12]+=Math.min(1600,n.end-n.at)*n.vel;
  }
  if(weights.filter(v=>v>0).length<2)return null;
  let best=null,score=0;
  for(let p=0;p<12;p++)for(const third of [3,4]){
    const w=[weights[p],weights[(p+third)%12],weights[(p+7)%12]];
    const s=w[0]+w[1]*.88+w[2]*.82;
    if(w[0]>0 && (w[1]>0||w[2]>0) && s>score){best=[p,third];score=s;}
  }
  return best;
}
function background(music,bar,indices,kind,out){
  if(kind==='off' || !indices.length)return;
  const chord=chordFor(music.notes,indices);
  const step=bar.num>=6 && bar.num%3===0 && bar.den===8 ? 3:1;
  let soundingUntil=0;
  for(const j of indices)soundingUntil=Math.max(soundingUntil,music.notes[j].end);
  const push=(pitch,program,at,len,vel,drum=false)=>out.push({pitch,program,at,
    end:Math.min(at+Math.max(1,Math.round(len)),bar.end,soundingUntil),vel,drum,track:-2});
  for(let i=0; i<bar.num; i+=step) {
    const at=beatTime(bar,i),unit=Math.max(1,beatTime(bar,i+step)-at);
    if(at>=bar.end || at>=music.length||at>=soundingUntil)break;
    if(!indices.some(j=>music.notes[j].at<=at+25 && music.notes[j].end>at))continue;
    push((i/step)%2?37:36,0,at,100,43,true);
    if(!chord || kind==='rhythm')continue;
    const root=36+chord[0];
    if(i===0||i===step*2)push(root,32,at,unit*.85,58);
    if(kind==='full' && i===step)for(const n of [12,12+chord[1],19])push(root+n,4,at,unit*.62,42);
  }
}

// Rank accents and melodic continuity per local phrase. Every selected attack owns
// its actual source note(s); pure gestures never take an instrument out of the mix.
export async function autoChart(music,options,progress=async()=>{},generation=2) {
  const o=settings(options), {notes,bars}=music;
  const chart=blankChart(music,o.mode,'auto');
  if(LEVELS.includes(o.level)){
    if(generation===2&&!o.rawNotes&&o.mode!=='conduct')chart.version=2;
    await gradedChart(music,o,chart,progress,(bar,silent)=>{
      const ids=barNotes(music,bar);
      background(music,bar,silent?.size?ids.filter(id=>!silent.has(id)):ids,o.arrange,chart.extras);
    });
    if(o.mode==='story'&&bars.length>=2&&!o.rawNotes)
      addFork(chart,bars[Math.floor(bars.length*.5)].at,music.length,'encore','harbour',true);
    await progress(100);return chart;
  }
  // Previous-generation automatic charts are reproduced solely for v1 replays.
  const original=o.level==='original', easy=o.level==='easy', drum=music.stems.every(s=>s.drum);
  const lead=o.track>=0?o.track:o.mode==='perform'&&!drum&&!original?music.lead:-1;
  const six=o.mode!=='conduct'||original?createSixWriter(music,o,chart):null;
  const gap=(easy?245:96)*o.speed;
  let played=0,last=-Infinity;
  let lane=0;
  const add=t=>{chart.targets.push(t);last=t.at;played++;};
  for(const bar of bars) {
    if(bar.i%128===0)await progress(Math.floor(99*bar.i/bars.length));
    const indices=barNotes(music,bar,lead);
    if(!original&&o.arrange!=='off')background(music,bar,barNotes(music,bar),o.arrange,chart.extras);
    if(six){six(bar,indices);continue;}
    if(!indices.length)continue;
    // Preserve the four-beat conductor gesture cycle for six-lane replays.
    const before=played;
    {
      const unit=bar.den===8&&bar.num%3===0&&bar.num>=6?3:easy&&bar.num>=4?2:1;
      let soundingUntil=0;
      for(const j of indices)soundingUntil=Math.max(soundingUntil,notes[j].end);
      for(let k=0;k<bar.num;k+=unit){
        const at=beatTime(bar,k);
        if(at>=bar.end||at>=soundingUntil||at-last<gap)continue;
        const ref=nearestNote(music,at,lead,Math.min(105,bar.beat/4));
        if(ref<0 && (!o.expand||music.timed||!indices.some(j=>notes[j].at<at&&notes[j].end>at)))continue;
        const n=notes[ref]||notes[indices[0]];
        add({at,end:at,lane:(k/unit)%4,kind:k?'step':'cue',pitch:n.pitch,refs:ref>=0?[ref]:[],extra:ref<0});
      }
      if(before===played){
        const k=indices[0];if(notes[k].at-last>=gap)add(noteTarget(notes[k],k,lane++%4,'cue'));
      }
      continue;
    }
  }
  sorted(chart.targets);
  if(!chart.targets.length)throw Error('noNotes');
  if(o.mode==='story'&&bars.length>=2&&!original){
    const at=bars[Math.floor(bars.length*.5)].at;
    addFork(chart,at,music.length);
  }
  if(!original && o.mode==='conduct')chart.events.push({at:0,type:'actor',value:'conduct'});
  await progress(100);
  return six?chart:arrangeCuePulses(chart,o);
}

export function addFork(chart,at,end,yes='encore',no='harbour',preserveLanes=false){
  chart.events.push({at,type:'branch',condition:'accuracy',threshold:72,yes,no},
    {at,type:'effect',value:'stars',route:yes},{at,type:'actor',value:'wave',route:yes},
    {at,type:'camera',value:'close',route:yes},{at,type:'actor',value:'idle',route:no},
    {at:end,type:'end',value:yes,route:yes},{at:end,type:'end',value:no,route:no});
  const options=chart.targets.filter(t=>t.at>at+500 && !t.route && !t.lock);
  if(options.length>=2) {
    for (const t of options.slice(0,4)) {
      t.route=no;
      // Keep six-lane holds on the same finger across alternative routes.
      chart.targets.push({...t,kind:t.kind==='hold'?'hold':'accent',lane:t.lane,route:yes,lock:true});
    }
  }
  sorted(chart.targets);
  sortEvents(chart.events);
}
export function sortEvents(events) {
  return events.sort((a,b)=>a.at-b.at || Number(b.type==='branch')-Number(a.type==='branch'));
}

export function chartIssues(chart, music){
  const issues=new Set();
  const cues={mode:MODES,scene:SCENES,effect:EFFECTS,camera:CAMERA,actor:ACTORS};
  if(!chart||!matchesLaneSpec(chart)||chart.schema!==1||!MODES.includes(chart.mode)||!Array.isArray(chart.events)||!Array.isArray(chart.targets)||
     chart.targets.length>MAX_NOTES||chart.events.length>12000||!Array.isArray(chart.extras)||chart.extras.length>MAX_NOTES)
    return ['invalidChart'];
  if(chart.targets.some(x=>!x||typeof x!=='object')||chart.events.some(x=>!x||typeof x!=='object')||
     chart.extras.some(x=>!x||typeof x!=='object'))return ['invalidChart'];
  if(!chart.targets.length)issues.add('noTargets');
  if(chart.musicKey!==music.key)issues.add('mismatch');
  const valid=n=>Number.isSafeInteger(n)&&n>=0&&n<=music.length+50;
  const reachable=new Set(['']);
  let lastFork=-1;
  const pending=sortEvents([...chart.events]);
  const routeOk=r=>!r || (typeof r==='string'&&r.length<=48&&reachable.has(r));
  let j=0;
  const testRoutes=at=>{
    while(j<pending.length&&pending[j].at<=at){
      const e=pending[j++];
      if(!valid(e.at)||!EVENTS.includes(e.type)||typeof e.value==='object'||String(e.value||'').length>240)issues.add('invalidEvent');
      if(!routeOk(e.route))issues.add('unreachable');
      if(Object.hasOwn(cues,e.type)&&!cues[e.type].includes(e.value))issues.add('invalidEvent');
      if(e.type==='ensemble'&&e.value!=='all'&&(!/^\d{1,5}$/.test(e.value)||
        music.stems&&!music.stems.some(x=>String(x.track)===e.value)))issues.add('invalidEvent');
      if(e.type==='backdrop'&&e.value!==''&&!/^[a-f0-9]{64}$/.test(e.value))issues.add('invalidEvent');
      if(['end','caption'].includes(e.type)&&(!e.value||typeof e.value!=='string'))issues.add('invalidEvent');
      if(e.type==='branch'){
        if(e.at===lastFork||!CONDITIONS.includes(e.condition)||!Number.isFinite(e.threshold)||e.threshold<0||
           (['accuracy','last'].includes(e.condition)?e.threshold>100:!Number.isInteger(e.threshold))||
           (e.condition==='lane'&&e.threshold>=laneCount(chart))||
           ![e.yes,e.no].every(x=>typeof x==='string'&&x.trim()&&x.length<=48)||e.yes===e.no)issues.add('badFork');
        lastFork=e.at;
        if(e.route)reachable.delete(e.route);else reachable.clear();
        reachable.add(e.yes);reachable.add(e.no);
      }
    }
  };
  for(const t of sorted([...chart.targets])){
    testRoutes(t.at);
    if(!routeOk(t.route))issues.add('unreachable');
    if(!valid(t.at)||t.at>=music.length||!valid(t.end)||t.end<t.at||(t.kind==='hold'&&t.end===t.at)||
       !Number.isInteger(t.lane)||t.lane<0||t.lane>=laneCount(chart)||!ACTIONS.includes(t.kind)||
       !Number.isInteger(t.pitch)||t.pitch<0||t.pitch>127||!Array.isArray(t.refs)||
       (t.extra&&t.refs.length>0)||
       t.refs.some(j=>!Number.isInteger(j)||j<0||j>=(music.notes?.length??music.noteCount??0)))issues.add('invalidTarget');
  }
  testRoutes(Infinity);
  let past=-1;
  for(const x of chart.extras){
    if(!valid(x.at)||x.at<past||!Number.isSafeInteger(x.end)||x.end<=x.at||x.end>music.length+5000||
      !Number.isInteger(x.pitch)||x.pitch<0||x.pitch>127||!Number.isFinite(x.vel)||x.vel<1||x.vel>127||
      !Number.isInteger(x.program)||x.program<0||x.program>127)issues.add('invalidTarget');
    past=x.at;
  }
  return [...issues];
}
export function variantFor(chart,o) {
  return (chart.variants||[]).filter(v=>(!v.device||v.device===o.device)&&(!v.level||v.level===o.level||LEVELS.includes(o.level)&&v.level===(o.adaptive?'adaptive':levelOf(o.level)<=6?'easy':'hard')))
    .sort((a,b)=>(Number(!!b.device)+Number(!!b.level))-(Number(!!a.device)+Number(!!a.level))||Number(b.level===o.level)-Number(a.level===o.level))[0];
}

// A physical action can trigger multiple backing notes. Never discard a protected goal.
export function adapt(chart,o) {
  const specific=o.level==='original'||o.rawNotes?null:variantFor(chart,o);
  const input=specific||chart;
  const result={...chart,targets:[],events:sortEvents([...(input.events||chart.events)]),variant:specific?.id||'',adapted:false};
  if((o.level==='original'||o.rawNotes)&&!specific){
    result.targets=sorted([...chart.targets]);return result;
  }
  const occupied=new Map(),removed=new Set();
  const blocked=at=>{throw Object.assign(Error('incompatible'),{at});};
  const pointer=o.device==='pointer';
  for(const t of sorted([...input.targets])){
    if(!specific&&(o.level==='easy'||chart.source==='custom'&&levelOf(o.level)<=3)&&t.optional&&!t.lock&&input.targets.length>3){result.adapted=true;continue;}
    const copy={...t,refs:[...t.refs]};
    // A shared hold conflicts with every matching branch. Mutually exclusive
    // routes can safely reuse the same key at the same time.
    const finger=pointer?'mouse':t.kind==='pedal'?laneCount(chart):t.lane;
    const active=(occupied.get(finger)||[]).filter(x=>!removed.has(x)&&(x.at===t.at||x.kind==='hold'&&x.end>t.at));
    const overlap=active.filter(x=>!t.route||!x.route||x.route===t.route);
    let keep=true;
    if(specific){
      // Author's mouse variant may use separate left and right attacks.
      if(pointer&&overlap.some((x,i)=>overlap.slice(i+1).some(y=>!x.route||!y.route||x.route===y.route)))blocked(t.at);
    }else for(const prev of overlap){
      if(t.lock&&prev.lock)blocked(t.at);
      if(prev.lock){keep=false;result.adapted=true;break;}
      if(prev.at===t.at){
        if(!t.lock&&(prev.route||'')===(t.route||'')&&!!prev.extra===!!t.extra){
          prev.refs.push(...copy.refs);
          prev.optional=!!prev.optional&&!!copy.optional;
          keep=false;
        }else if(!t.lock&&!prev.route&&t.route)keep=false;
        else removed.add(prev);
      }else{
        prev.end=prev.at;prev.kind='tap';
      }
      result.adapted=true;
      if(!keep)break;
    }
    if(!keep)continue;
    active.push(copy);occupied.set(finger,active);result.targets.push(copy);
  }
  if(removed.size)result.targets=result.targets.filter(t=>!removed.has(t));
  if(!result.targets.length&&input.targets.length)result.targets.push({...input.targets[0]});
  return result;
}
export async function chartHash(chart){
  // Visual-only cues, title, file path and player controls deliberately do not split leaderboards.
  const notes=chart.targets.map(t=>[t.at,t.end,t.pitch,t.lane,t.kind,t.refs,t.route||'',!!t.optional,!!t.lock,!!t.extra]);
  const branches=chart.events.filter(e=>['branch','mode'].includes(e.type)).map(e=>
    [e.at,e.type,e.route||'',e.value||'',e.condition||'',e.threshold??null,e.yes||'',e.no||'']);
  const extras=chart.extras.map(n=>[n.at,n.end,n.pitch,n.vel,n.program,!!n.drum]);
  const payload=[chart.musicKey,chart.mode,notes,branches,extras,chart.goal];
  if(!matchesLaneSpec(chart))throw Error('invalidChart');
  payload.push(6,chart.algorithm,chart.strategy);
  if(chart.source==='auto'&&chart.version===2)payload.push('melody2');
  return digest(JSON.stringify(payload));
}
export function boardKey(hash,o){
  const rule=o.rule;
  return [hash,o.level,rule,o.speed,o.sameOctave&&rule!=='rhythm'?'octave':'exact',o.hidden?'bonus':'main',
    ...(o.duet?['duet',o.duet]:[]),...(o.hand?[o.hand]:[]),...(o.challenge?[o.challenge,o.grade]:[]),...(o.dynamic?['dynamic']:[]),
    ...(o.rawNotes?['raw']:o.adaptive?['adaptive']:[]),...modifierFlags(o)].join('/');
}
export function sliceChart(chart,from,to){
  const events=chart.events.filter(e=>e.at<=to);
  return {...chart,targets:chart.targets.filter(t=>t.at>=from&&t.at<to),events};
}
