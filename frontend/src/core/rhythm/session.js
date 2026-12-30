import { completionUnits, ratingOf } from './evaluation.js';
import { NOTE_WINDOWS, timingGrade } from './performance-options.js';
import { roleOf, activeHand, phraseResponse, conductGesture } from './ensemble.js';
import { laneCount, sixOptions, matchesLaneSpec } from './six.js';
// Deterministic simulation. Only transport time, not frame cadence or the audio lookahead,
// moves this machine. It is also used to recompute imported performances.
import { lowerBound, clamp, RULES, SOUNDS } from './score.js';
import { CONDITIONS, settings, boardKey } from './chart.js';

export const WINDOWS=NOTE_WINDOWS.standard;
const BADGE=['miss','ok','good','perfect'];
const WEIGHT=[0,.42,.78,1];
const PENDING=0,HELD=1,DONE=2,SKIPPED=3;
const clean=x=>Math.round(x*100)/100;
const missing=(p,rule)=>p!=='perform'||rule==='rhythm';
const accuracy=s=>s.total ? 100*s.credit/s.total : 0;
function stats() {
  return {total:0,credit:0,pitchTotal:0,pitchCorrect:0,timing:0,combo:0,best:0,
    perfect:0,good:0,ok:0,miss:0,early:0,late:0,offset:0};
}
export function passes(e,s,previous) {
  if(!CONDITIONS.includes(e.condition)||!s.total)return false;
  if(e.condition==='miss')return s.miss<=e.threshold;
  if(e.condition==='combo')return s.best>=e.threshold;
  if(e.condition==='lane')return previous?.lane===e.threshold&&previous?.points>0;
  if(e.condition==='last')return (previous?.points||0)*100>=e.threshold;
  return accuracy(s)>=e.threshold;
}
export function choice(e,s,last,{entry,guide},override) {
  if(entry==='ranked')return e.no;
  const side=guide&&(typeof override==='string'?override:override?.get?.(e.at));
  if(side==='yes'||side==='no')return e[side];
  return passes(e,s,last)?e.yes:e.no;
}
export const isDown = i=>i.kind==='down';
export function qualifying(o){
  return !(o.duet||o.hand||o.challenge||o.auto||o.loop||o.from||o.to||o.guide||o.sameOctave||o.adaptive||o.level==='adaptive'||
    o.sound==='wait'||o.sound==='assist');
}
export class Session {
  constructor(music,chart,options={},callbacks={}) {
    if(!matchesLaneSpec(chart)||options?.lanes!=null&&options.lanes!==6)throw Error('invalidChart');
    this.lanes=laneCount(chart);
    this.options=settings({...options,lanes:this.lanes,...sixOptions(chart)});
    const o=this.options;
    this.chart=chart;
    this.music=music;
    this.start=o.from;this.end=o.to?Math.min(o.to,music.length):music.length;
    if(!Number.isSafeInteger(this.start)||this.start<0||this.start>=this.end)throw Error('noTargets');
    // Keep the audible lead-in at four half-second pulses at every practice speed.
    this.now=this.start-Math.round((callbacks.countIn??2000)*o.speed);
    this.countIn=this.start-this.now;
    this.skipped=0;
    this.players=[stats(),stats()];this.gestures=[];this.phrases=[];
    this.phrase=stats();this.response='sail';this.dynamics=1;
    this.boundary=o.dynamic?(Math.floor(Math.max(0,lowerBound(music.bars,this.start+.01)-1)/4)+1)*4:Infinity;
    this.nextBoundary=music.bars?.[this.boundary]?.at??Infinity;
    this.releaseInfo=new Map();
    this.handlers=callbacks;
    this.mode=chart.mode;this.rule=o.rule;this.sound=o.sound;
    this.windows=NOTE_WINDOWS[o.noteMode]||WINDOWS;
    this.window=Math.round(this.windows[2]*o.speed);
    this.tailRequired=o.noteMode==='hard';
    this.tails={total:0,perfect:0,good:0,ok:0,miss:0,offset:0};
    this.failed=false;
    this.status=new Uint8Array(chart.targets.length);
    this.difficulty=new Uint8Array(chart.targets.length);
    this.begin=this.first=this.decision=lowerBound(chart.targets,this.start);
    this.limit=o.to?lowerBound(chart.targets,this.end):chart.targets.length;
    this.eventIndex=0;
    this.timeLimit=this.end+Math.max(450,this.window+180);
    this.route='';this.ending='';
    this.choices=[];this.inputs=[];this.adaptation=[];
    this.stats=stats();this.section=stats();this.recent=[];
    this.holds=new Map();this.keys=new Set();
    this.waiting=false;this.complete=false;this.last=null;this.firstMiss=-1;
    this.changes=[];this.ranked=o.entry==='ranked'&&qualifying(o);
    this.segments=[{start:this.start,rule:o.rule,sound:o.sound,stats:stats()}];
    this.show={scene:chart.scene,camera:'wide',effect:'none',actor:'idle',ensemble:'all',caption:'',backdrop:''};
    this.reduced=false;
    this.provisional=!!callbacks.preview;
    this.skipRecording=!!callbacks.skipRecording;
    this.override=callbacks.override;
    this.hits=[];
    this.reaction={miss:-Infinity,jump:-Infinity,milestone:-Infinity};
    // At most one unfinished visual sustain per lane, independent of frame
    // cadence. Dense chords can evict a long note from hits before the draw.
    this.sustainHits=new Map();
  }
  active(i){
    const t=this.chart.targets[i];
    return i>=this.begin && i<this.limit && this.status[i]<DONE && this.difficulty[i]!==2 &&
      activeHand(t,this.options.hand)&&(!t.route || t.route===this.route);
  }
  expected(){
    let i=this.first;
    while(i<this.limit&&(!this.active(i)||this.status[i]===HELD))i++;
    return i;
  }
  get expectedTotal(){return Math.max(0,this.limit-this.begin-this.skipped);}
  get completion(){return completionUnits(this.stats,this.expectedTotal)/10;}
  get score(){
    // Count earned points against the full route. Discard alternate routes
    // as they pass so a perfect first attack is not an instant million.
    return Math.round(this.stats.credit*1e6/Math.max(1,this.expectedTotal));
  }
  get next(){const i=this.expected();return i<this.limit?this.chart.targets[i]:null;}
  upcoming(count=8) {
    const targets=[];
    for(let i=this.first;i<this.limit&&targets.length<count;i++){
      if(this.chart.targets[i].at-this.now>4000)break;
      if(this.status[i]===PENDING&&this.active(i))targets.push(this.chart.targets[i]);
    }
    return targets;
  }
  visualAt(i){
    if(i<this.begin||i>=this.limit||this.status[i]>=DONE||this.difficulty[i]===2)return false;
    const t=this.chart.targets[i];
    if(!activeHand(t,this.options.hand))return false;
    if(!t.route)return true;
    // Don't disclose an alternate chart before the choice has been made.
    for(let j=this.eventIndex;j<this.chart.events.length && this.chart.events[j].at<=t.at;j++){
      if(this.chart.events[j].type==='branch')return false;
    }
    return this.route===t.route;
  }
  event(e) {
    if(e.route&&e.route!==this.route)return;
    if(e.type==='branch'){
      const selected=choice(e,this.section,this.last,this.options,this.override);
      this.route=selected;
      this.choices.push({at:e.at,route:selected,pass:selected===e.yes});
      this.section=stats();
    }else if(e.type==='end')this.ending=e.value;
    else if(e.type==='mode')this.mode=e.value;
    else if(Object.hasOwn(this.show,e.type)){
      this.show[e.type]=e.value;
      if(e.type==='actor')this.actorAt=e.at;
    }
    this.handlers.cue?.(e,this);
  }
  // Commit dynamic changes before an action becomes visible. Committed targets never move.
  decide(i){
    const t=this.chart.targets[i];
    if((this.options.level!=='adaptive'&&!this.options.adaptive)||t.lock||!t.optional)return;
    const recent=this.recent;
    const average=recent.reduce((n,v)=>n+v,0)/Math.max(1,recent.length);
    // Numeric charts recover only after a stronger run. A single borderline
    // hit cannot switch optional notes on and off repeatedly. v1 replays
    // must still use their original threshold on every decision.
    const legacy=this.options.level==='adaptive';
    const reduced=legacy?recent.length<4||average<.69:
      recent.length<4||average<(this.reduced===false ? .64 : .84)||
      recent.at(-1)===0&&recent.at(-2)===0;
    this.difficulty[i]=reduced?2:1;
    if(reduced!==this.reduced){
      this.reduced=reduced;
      this.adaptation.push([i,Number(reduced)]);
    }
  }
  resolve(index,grade,delta=0,pitchCorrect=null,at=this.now,playedPitch=null,rule=this.rule,segment=this.segments.at(-1)){
    if(this.status[index]>=DONE)return;
    this.status[index]=DONE;
    const t=this.chart.targets[index];
    const points=WEIGHT[grade];
    const detail={index,at:Math.round(at),delta:Math.round(delta),points,pitchCorrect,playedPitch,
      grade:BADGE[grade],lane:t.lane,pitch:t.pitch,kind:t.kind};
    if(this.options.duet)detail.player=roleOf(t,this.music,this.options.duet);
    if(this.releaseInfo.has(index)){
      detail.release=this.releaseInfo.get(index);
      this.releaseInfo.delete(index);
    }
    this.last=detail;
    let credit=points;
    if(pitchCorrect===false && rule==='dual')credit*=.6;
    if(pitchCorrect===false&&this.firstMiss<0)this.firstMiss=t.at;
    const groups=[this.stats,this.section,segment.stats];
    if(this.options.dynamic)groups.push(this.phrase);
    if(detail.player)groups.push(this.players[detail.player-1]);
    for(const s of groups){
      s.total++;s[BADGE[grade]]++;
      s.credit+=credit;s.timing+=points;
      if(pitchCorrect!==null){s.pitchTotal++;if(pitchCorrect)s.pitchCorrect++;}
      if(grade===0)s.combo=0;
      else {s.combo++;s.best=Math.max(s.best,s.combo);s.offset+=delta;if(delta<-16)s.early++;if(delta>16)s.late++;}
    }
    if(grade===0 && this.firstMiss<0)this.firstMiss=t.at;
    // Latch the actual milestone. A slow frame may contain many hits after
    // it, and the renderer must not move this reaction to the latest note.
    if(!grade&&detail.at-this.reaction.miss>1450)this.reaction.miss=detail.at;
    if(grade&&this.stats.combo%12===0)this.reaction.jump=detail.at;
    // A chord may move straight from 24 to 30 before the next paint.
    if(!grade)this.reaction.milestone=-Infinity;
    else if(this.stats.combo%25===0)this.reaction.milestone=detail.at;
    this.recent.push(credit);
    if(this.recent.length>8)this.recent.shift();
    this.hits.push(detail);
    if(this.hits.length>24)this.hits.shift();
    if(t.kind==='hold'&&(!grade||this.options.auto)&&t.end>at&&t.lane>=0&&t.lane<this.lanes)
      this.sustainHits.set(t.lane,detail);
    // Stop before processing any other note, even if a delayed frame crosses
    // several deadlines. A partial attempt cannot unlock or rank a song.
    if(grade===0&&this.options.noMiss){
      this.failed=this.complete=true;
      this.waiting=this.ranked=false;
    }
    this.handlers.judge?.(detail,t,this,credit);
  }
  prune(){
    while(this.first<this.limit && (this.status[this.first]>=DONE||this.status[this.first]===HELD))this.first++;
  }
  // Execute due operations in timestamp order even on a long frame or at 0.5×.
  advance(requested){
    if(this.complete||!Number.isFinite(requested))return this.now;
    const limit=Math.min(this.timeLimit,Math.max(this.now,Math.round(requested)));
    const list=this.chart.targets, events=this.chart.events;
    this.waiting=false;
    for(;;){
      if(this.complete)return this.now;
      this.prune();
      const eventAt=events[this.eventIndex]?.at??Infinity;
      const decisionAt=this.decision<this.limit?list[this.decision].at-1950*this.options.speed:Infinity;
      const tapAt=this.first<this.limit?list[this.first].at:Infinity;
      const due=tapAt+(this.sound==='wait'||this.options.auto?0:this.window+1);
      let release=Infinity,holdKey;
      for(const [key,h] of this.holds){
        if(h.deadline<release){release=h.deadline;holdKey=key;}
      }
      const at=Math.min(eventAt,decisionAt,due,release,this.nextBoundary);
      if(at>limit)break;
      this.now=Math.max(this.now,at);
      if(release===at){this.release(holdKey,this.now);continue;}
      if(this.nextBoundary===at){
        if(this.phrase.total){
          this.response=phraseResponse(this.phrase);
          this.phrases.push({at,voice:this.response,accuracy:clean(accuracy(this.phrase))});
          this.phrase=stats();
          this.show.effect=this.response==='bloom'?'stars':this.response==='calm'?'none':'ripple';
          this.handlers.phrase?.(this.response,this);
        }
        this.boundary+=4;this.nextBoundary=this.music.bars[this.boundary]?.at??Infinity;
        continue;
      }
      if(eventAt===at){this.event(events[this.eventIndex++]);continue;}
      if(decisionAt===at){this.decide(this.decision++);continue;}
      const i=this.first;
      if(!this.active(i)){this.status[i]=SKIPPED;this.skipped++;continue;}
      if(this.options.auto){
        const t=list[i];
        this.handlers.sound?.(t,true,t.pitch,this);
        this.resolve(i,3,0,null,this.now,t.pitch);
        continue;
      }
      if(this.sound==='wait'&&tapAt<this.end){
        this.waiting=true;
        return this.now;
      }
      this.resolve(i,0,0,missing(this.mode,this.rule)||list[i].extra?null:false);
    }
    this.now=limit;
    this.prune();
    this.complete=limit>=this.timeLimit;
    return this.now;
  }
  release(token,at){
    const h=this.holds.get(token);
    if(!h)return;
    this.holds.delete(token);
    const delta=(at-h.until)/this.options.speed;
    this.releaseInfo.set(h.i,Math.round(delta));
    // The normal rule automatically completes a held key at the end. Hard
    // notes need a real key-up. The earlier of the two grades cannot mask
    // a poor release, and a late key-up expires just outside the window.
    const short=at+Math.min(this.window,Math.max(25,(h.until-h.start)*.22))<h.until;
    const tail=timingGrade(delta,this.windows);
    if(this.tailRequired){
      this.tails.total++;this.tails[BADGE[tail]]++;
      if(tail>0)this.tails.offset+=delta;
    }
    const grade=this.tailRequired?Math.min(h.grade,tail):short?0:h.grade;
    this.resolve(h.i,grade,h.delta,h.correct,at,h.pitch,h.rule,h.segment);
    if(!token.startsWith('m:')||!this.keys.has(token))this.handlers.release?.(token);
  }
  change(kind,value) {
    if(!['rule','sound'].includes(kind))return false;
    if((kind==='rule'&&!RULES.includes(value))||(kind==='sound'&&!SOUNDS.includes(value)))return false;
    if(this[kind]===value)return false;
    if(kind==='rule'||['wait','assist'].includes(value))this.ranked=false;
    this[kind]=value;this.changes.push({at:this.now,kind,value});
    this.segments.push({start:this.now,rule:this.rule,sound:this.sound,stats:stats()});
    return true;
  }
  input(input){
    if(this.complete||this.options.auto||!Number.isFinite(input.at))return false;
    const at=clamp(Math.round(input.at),this.now-80,this.timeLimit);
    this.advance(at);
    if(this.complete)return false;
    const {kind,token}=input;
    if(kind==='rule'||kind==='sound'){
      if(!this.change(kind,input.value))return false;
      if(!this.skipRecording)this.inputs.push({kind,at:this.now,value:input.value});
      this.advance(this.now);
      return true;
    }
    if(!token||!['up','down'].includes(kind))return false;
    if(kind==='up'){
      if(!this.keys.delete(token))return false;
      const stamp=this.tailRequired&&!this.waiting?Math.min(this.now,this.skipRecording&&Number.isFinite(input.playedAt)?input.playedAt:at):this.now;
      if(!this.skipRecording)this.inputs.push({at:this.now,kind,token,...(stamp<this.now?{playedAt:stamp}:{})});
      if(token.startsWith('p:'))this.handlers.pedal?.(token,false);
      if(this.holds.has(token))this.release(token,stamp);
      else if(token.startsWith('m:'))this.handlers.release?.(token);
      return true;
    }
    if(this.keys.has(token))return false;
    const stamp=this.waiting?this.now:Math.min(this.now,this.skipRecording&&Number.isFinite(input.playedAt)?input.playedAt:at);
    this.keys.add(token);
    const pitch=Number.isInteger(input.pitch)?input.pitch:null;
    const lane=input.lane;
    const player=this.options.duet&&input.player===2?2:1;
    if(lane===this.lanes&&token.startsWith('p:'))this.handlers.pedal?.(token,true);
    if(!this.skipRecording)this.inputs.push({at:this.now,kind,token,lane,pitch,playedAt:stamp,...(this.options.duet?{player}:{}),...(input.velocity!=null?{velocity:clamp(Math.round(input.velocity)||90,1,127)}:{})});
    let best=-1,quality=Infinity,correct=null;
    for(let i=this.first;i<this.limit;i++){
      const t=this.chart.targets[i];
      if(t.at>stamp+this.window)break;
      if(this.status[i]!==PENDING||!this.active(i)||t.at<stamp-this.window)continue;
      if((t.kind==='pedal')!==!!(lane===this.lanes))continue;
      if(this.options.duet&&roleOf(t,this.music,this.options.duet)!==player)continue;
      const pitched=!missing(this.mode,this.rule)&&!t.extra&&t.kind!=='pedal';
      const ok=pitched?pitch!=null&&(pitch===t.pitch||this.options.sameOctave&&pitch%12===t.pitch%12):null;
      // In performance mode a wrong key is still an attempt. Other styles use lanes.
      if(!pitched && lane!==t.lane && lane!==this.lanes)continue;
      if(pitched&&pitch==null)continue;
      const q=Math.abs(t.at-stamp)+(ok===false?this.window*2:0);
      if(q<quality){best=i;quality=q;correct=ok;}
    }
    if(best===-1)return false;
    const t=this.chart.targets[best];
    if(this.sound==='wait'&&correct===false){
      this.handlers.wrong?.(t,pitch,this);
      return false;
    }
    const late=(stamp-t.at)/this.options.speed;
    const grade=this.rule==='strict'&&correct===false?0:Math.max(1,timingGrade(late,this.windows));
    if(this.mode==='conduct'&&!t.extra){
      const intent=conductGesture(t,input.velocity,grade);
      this.gestures.push({at:stamp,index:best,...intent});
      this.dynamics=intent.gain;
      if(t.kind==='cue')this.show.ensemble=String(this.music.notes[t.refs[0]]?.track??'all');
      else if(t.kind==='cut')this.show.ensemble='all';
    }
    this.handlers.attack?.(t,{input,at:stamp,grade,correct,index:best,player,mode:this.mode,rule:this.rule});
    if(grade>0 || correct===false)this.handlers.sound?.(t,grade>0,pitch,this,token,input.velocity);
    if(grade>0 && t.kind==='hold'&&(this.tailRequired?t.end>t.at:t.end>this.now+40)) {
      this.status[best]=HELD;
      const until=Math.min(this.end,t.end);
      const deadline=this.tailRequired?until+this.window+1:until;
      this.holds.set(token,{i:best,start:t.at,until,deadline,grade,delta:late,correct,pitch,rule:this.rule,segment:this.segments.at(-1)});
    }else this.resolve(best,grade,late,correct,this.now,pitch);
    this.prune();
    this.advance(this.now);
    return true;
  }
  summary(){
    const s=this.stats,acc=accuracy(s);
    const out={...s,expected:this.expectedTotal,completion:this.completion,accuracy:clean(acc),score:this.failed?this.score:Math.round(acc*10000),
      ...(this.failed?{failed:true}:{}),
      ...(this.tails.total?{tails:{...this.tails,offset:Math.round(this.tails.offset/Math.max(1,this.tails.total-this.tails.miss))}}:{}),
      pitchAccuracy:s.pitchTotal?clean(100*s.pitchCorrect/s.pitchTotal):null,
      beatAccuracy:s.total?clean(s.timing/s.total*100):0,
      offset:Math.round(s.offset/Math.max(1,s.total-s.miss)),firstMiss:this.firstMiss,
      cleared:this.complete&&!this.failed&&s.total>0&&acc>=(this.chart.goal??60),
      ...(this.options.duet?{players:this.players.map(s=>({total:s.total,accuracy:clean(accuracy(s)),best:s.best,miss:s.miss}))}:{}),
      ...(this.options.dynamic?{phrases:this.phrases.slice()}:{}),
      ...(this.gestures.length?{expression:Math.round(this.gestures.reduce((n,g)=>n+g.score,0)/this.gestures.length)}:{}),
      category:this.provisional||this.options.auto?'preview':this.failed?'practice':this.options.duet?'duet':this.options.hand||this.options.challenge?'practice':this.ranked?'ranked':
        this.options.from||this.options.to||this.options.loop||this.changes.some(c=>c.kind==='rule')?'practice':
        this.options.entry==='voyage'?'voyage':qualifying(this.options)&&!this.changes.some(c=>['assist','wait'].includes(c.value))?'free':'assisted',
      segments:this.segments.filter(x=>x.stats.total).map(x=>({start:x.start,rule:x.rule,sound:x.sound,
        total:x.stats.total,accuracy:clean(accuracy(x.stats))})),
      ending:this.ending||this.route,choices:this.choices.slice(),adaptation:this.adaptation.slice(),changes:this.changes.slice()};
    out.rating=ratingOf(out);
    return out;
  }
}

export function replayFrom(session,hash){
  const {options:o,chart}=session;
  return {format:'fu-replay',schema:1,hash,board:boardKey(hash,o),musicKey:chart.musicKey,
    mode:chart.mode,version:chart.version,options:{...o,volume:undefined,offset:0},
    calibration:o.offset,decisionLog:session.phrases.slice(),
    origin:chart.source==='official'?chart.id:chart.source==='auto'?'auto':'custom',
    manualBpm:chart.manualBpm||0,title:chart.title,events:session.inputs,summary:session.summary()};
}
export function validateReplay(r){
  if(r?.options?.lanes!==6||r.format!=='fu-replay'||r.schema!==1||!Array.isArray(r.events)||r.events.length>2500000||
    typeof r.hash!=='string'||typeof r.musicKey!=='string'||
    !/^[a-f0-9]{64}$/.test(r.hash)||!/^[a-f0-9]{64}\.\d{1,6}$/.test(r.musicKey)||
    typeof r.title!=='string'||r.title.length>120||!r.options||typeof r.options!=='object'||Array.isArray(r.options)||
    r.options.auto||r.options.guide||!Number.isSafeInteger(r.version)||r.version<1||
    typeof r.origin!=='string'||!/^[a-z]{1,16}$/.test(r.origin))throw Error('badReplay');
  const o=settings(r.options);
  if(['noteMode','noMiss','veil','adaptive','rawNotes'].some(k=>r.options[k]!=null&&o[k]!==r.options[k])||
     r.mode!==o.mode||r.board!==boardKey(r.hash,o)||o.from>86400000||o.to>86400000||
     (o.to&&o.to<=o.from)||(!Number.isFinite(r.manualBpm)||r.manualBpm!==0&&(r.manualBpm<20||r.manualBpm>400))||
     Object.keys(o).some(k=>k!=='volume'&&k!=='offset'&&o[k]!==r.options[k]))throw Error('badReplay');
  let last=-Infinity;
  const events=r.events.map(i=>{
    if(!i||!Number.isSafeInteger(i.at)||i.at < -5000||i.at>86401000||i.at<last)throw Error('badReplay');
    last=i.at;
    if(i.kind==='sound'&&SOUNDS.includes(i.value)||i.kind==='rule'&&RULES.includes(i.value))return {kind:i.kind,value:i.value,at:i.at};
    if(!['down','up'].includes(i.kind)||typeof i.token!=='string'||!/^[-A-Za-z0-9:.]{1,40}$/.test(i.token))throw Error('badReplay');
    if(i.playedAt!=null&&(!Number.isSafeInteger(i.playedAt)||i.playedAt<i.at-80||i.playedAt>i.at))throw Error('badReplay');
    if(i.kind==='up')return {kind:i.kind,token:i.token,at:i.at,...(o.noteMode==='hard'&&i.playedAt!=null?{playedAt:i.playedAt}:{})};
    if(!Number.isInteger(i.lane)||i.lane<0||i.lane>laneCount(o)||i.pitch!=null&&(!Number.isInteger(i.pitch)||i.pitch<0||i.pitch>127))throw Error('badReplay');
    if(i.player!=null&&(!o.duet||![1,2].includes(i.player)))throw Error('badReplay');
    if(i.velocity!=null&&(!Number.isInteger(i.velocity)||i.velocity<1||i.velocity>127))throw Error('badReplay');
    return {kind:i.kind,token:i.token,lane:i.lane,...(i.velocity!=null?{velocity:i.velocity}:{}),pitch:i.pitch??null,...(o.duet?{player:i.player||1}:{}),at:i.at,playedAt:clamp(i.playedAt??i.at,i.at-80,i.at)};
  });
  return {format:'fu-replay',schema:1,calibration:clamp(Math.round(Number(r.calibration))||0,-500,500),hash:r.hash,musicKey:r.musicKey,options:o,title:r.title,
    origin:r.origin,manualBpm:r.manualBpm,version:r.version,events,mode:o.mode,board:boardKey(r.hash,o)};
}
export class Playback {
  constructor(music,chart,replay,callbacks={}){
    this.index=0;this.replay=replay;
    this.sim=new Session(music,chart,replay.options,{...callbacks,skipRecording:true});
  }
  advance(at) {
    const {events}=this.replay;
    while(this.index<events.length&&events[this.index].at<=at){
      const input=events[this.index++];
      this.sim.advance(input.at);
      this.sim.input(input);
    }
    return this.sim.advance(at);
  }
  result(){
    this.advance(this.sim.timeLimit);
    if(!this.sim.complete)throw Error('badReplay');
    return this.sim.summary();
  }
}
