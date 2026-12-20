import { playVoice, presetFromMode } from '../synth.js';
import { clamp, lowerBound } from './score.js';

// Independent graph: game voices never mute an entire channel in the editor.
// The clock is always expressed in song ms, including the lead-in and pauses.
export class MusicClock {
  constructor(music,chart,o,{context,samples,output}={}) {
    this.music=music;this.chart=chart;this.o=o;
    this.ctx=context||new AudioContext({latencyHint:'interactive'});
    this.own=!context;this.enabled=true;
    this.samples=samples;this.output=output;
    this.live=[];this.suspended=[];this.pedals=new Set();this.mix=this.ctx.createGain();
    this.limiter=this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value=-8;this.limiter.ratio.value=10;
    this.mix.connect(this.limiter);this.limiter.connect(this.ctx.destination);
    this.mix.gain.value=o.volume*.31;
    this.owners=new Map();
    for(let i=0;i<chart.targets.length;i++)for(const j of chart.targets[i].refs){
      if(!this.owners.has(j))this.owners.set(j,[i]);
      else this.owners.get(j).push(i);
    }
    this.masterTime=0;this.zero=0;
    this.muted=true;this.frozen=null;this.nextTick=0;
    this.streams=[music.notes,chart.extras];
    this.cursor=[0,0];this.budgetStart=-1000;this.spawned=0;
    this.sampleNode=null;this.sampleUnavailable=false;
  }
  async prepare(){
    if(this.output&&this.output!=='default'&&this.ctx.setSinkId){
      try{await this.ctx.setSinkId(this.output);}catch{throw Error('noDevice');}
    }
    if(this.ctx.state!=='running')await this.ctx.resume();
    if(this.ctx.state!=='running')throw Error('soundUnavailable');
    if(this.samples?.byteLength){
      try {this.sampleNode=await this.ctx.decodeAudioData(this.samples.slice(0));}
      catch {this.sampleNode=null;this.sampleUnavailable=true;}
    }
  }
  volume(value){this.mix.gain.setTargetAtTime(clamp(value,0,1)*.31,this.ctx.currentTime,.012);}
  get position(){
    return this.frozen??(this.masterTime+(this.ctx.currentTime-this.zero)*1000*this.o.speed);
  }
  // DOM event timestamps share performance.now's origin. Compensate callback delivery lag.
  stamp(timeStamp) {
    const latency=clamp(performance.now()-(timeStamp||performance.now()),0,110);
    return Math.round(this.position-(latency+this.o.offset)*this.o.speed);
  }
  seek(ms,first=ms){
    this.flush();this.pedals.clear();
    this.suspended=[];this.frozen=null;this.masterTime=ms;this.zero=this.ctx.currentTime;
    const start=Math.max(ms,first);
    this.cursor=this.streams.map(rows=>lowerBound(rows,start));
    this.budgetStart=-1000;this.spawned=0;
    this.nextTick=ms;this.muted=false;
    if(start>0)for(const [k,rows] of this.streams.entries()){
      for(let j=this.cursor[k]-1;j>=0&&j>=this.cursor[k]-512;j--){
        if(rows[j].end>start)this.voice(rows[j],start,.7);
      }
    }
  }
  freeze(at=this.position,waiting=false){
    if(this.frozen!==null&&this.muted)return;
    this.frozen=at;
    // A wait for a chord freezes transport only. Notes already struck by
    // the player must still be audible while the other fingers catch up.
    if(waiting)return;
    // A synth voice can own several oscillators. Capture one resume entry
    // per attack, including any attacks already scheduled in the lookahead.
    this.suspended=[...new Set(this.live.filter(x=>x.tStop>this.ctx.currentTime).map(x=>x.attack))]
      .filter(x=>x&&!x.released&&x.n.end>at);
    this.flush();this.muted=true;
  }
  resume(){
    if(this.frozen===null)return;
    this.masterTime=this.frozen;this.zero=this.ctx.currentTime;
    this.frozen=null;this.muted=false;
    const saved=this.suspended;
    this.suspended=[];
    for(const v of saved)if(!v.released)this.voice(v.n,Math.max(this.masterTime,v.at),v.factor,v.playedPitch,v.token,v.sustain);
  }
  flush(){
    for(const n of this.live){try{n.o.stop();}catch{/* already ended */}}
    this.live=[];
  }
  close(){
    this.enabled=false;this.suspended=[];this.flush();this.mix.disconnect();this.limiter.disconnect();
    if(this.own && this.ctx.state!=='closed')this.ctx.close().catch(()=>{});
  }
  voice(n,at,factor=1,playedPitch=null,token='',sustain=''){
    if(!this.enabled || this.live.length>220)return;
    const time=this.ctx.currentTime+Math.max(0,at-this.position)/1000/this.o.speed;
    const until=time+Math.max(.04,(n.end-Math.max(n.at,at))/1000/this.o.speed);
    const pitch=playedPitch??n.pitch;
    const vel=clamp(Math.round(n.vel*factor),1,127);
    const start=this.live.length;
    if(this.sampleNode && !n.drum && token){
      const src=this.ctx.createBufferSource(), gain=this.ctx.createGain();
      src.buffer=this.sampleNode;src.playbackRate.value=2**((pitch-60)/12);
      src.connect(gain);gain.connect(this.mix);
      gain.gain.value=vel/127;gain.gain.setTargetAtTime(.0001,until,.02);
      src.start(time);src.stop(until+.1);this.live.push({o:src,tStop:until+.1});
    }else playVoice(this.ctx,time,pitch,vel,presetFromMode('auto',n.program,n.drum),
      this.mix,until,this.live);
    const attack={n,at,factor,playedPitch,token,sustain};
    for(let j=start;j<this.live.length;j++){
      this.live[j].attack=attack;
      if(token)this.live[j].token=token;
    }
  }
  click(strong=false,at=this.position) {
    this.voice({pitch:strong?76:72,at,end:at+50,program:12,vel:strong?105:64},at);
  }
  // CC64 applies to the physical MIDI channel, not the note in the backing
  // track. A second strike of a sustained pitch has its own release.
  pedal(token,down){
    if(down)this.pedals.add(token);
    else if(this.pedals.delete(token))this.stopWhere(a=>a.sustain===token);
  }
  stopWhere(matches){
    for(const a of this.suspended)if(matches(a))a.released=true;
    const time=this.ctx.currentTime+.018;
    const cut=new Set(this.live.map(node=>node.attack).filter(a=>a&&matches(a)));
    for(const node of this.live)if(cut.has(node.attack)){
      node.attack.released=true;
      node.tStop=Math.min(time,node.tStop);
      try{node.o.stop(node.tStop);}catch{/* expired oscillator */}
    }
  }
  lift(token){
    const channel=token.startsWith('m:')?'p:'+token.split(':')[1]:'';
    if(!this.pedals.has(channel)){
      this.stopWhere(a=>a.token===token&&!a.released);
      return;
    }
    for(const a of this.suspended)if(a.token===token&&!a.released)a.sustain=channel;
    for(const n of this.live)if(n.token===token&&!n.attack.released)n.attack.sustain=channel;
  }
  missed(t,sim){
    if(sim.sound!=='assist' || t.extra)return;
    for(const j of t.refs){
      const n=this.music.notes[j],now=this.position;
      if(n)this.voice({...n,at:now,end:now+Math.min(450,n.end-n.at)},now,.4);
    }
  }
  hit(t,ok,pitch,sim,token='auto'){
    if(t.extra || !t.refs.length){
      if(ok)this.click(t.kind==='cue'||t.kind==='accent');return;
    }
    if(sim.sound==='follow'||sim.options.auto)return;
    for(const [k,j] of t.refs.entries()){
      const n=this.music.notes[j];if(!n)continue;
      const ownPitch=sim.mode==='perform'&&sim.rule!=='rhythm'&&pitch!=null&&!n.drum&&k===0;
      const start=this.position;
      const duration=ownPitch&&token.startsWith('m:')?Math.max(n.end-n.at,8000*this.o.speed):n.end-n.at;
      this.voice({...n,at:start,end:start+duration},start,1,ownPitch?pitch:null,token);
    }
  }
  tick(sim) {
    if(!this.enabled)return;
    this.live=this.live.filter(n=>n.tStop>this.ctx.currentTime);
    if(sim.waiting){
      if(this.frozen===null)this.freeze(sim.now,true);
      return;
    }
    if(this.frozen!==null)this.resume();
    const at=this.position;
    if(this.muted)return;
    const step=500*this.o.speed;
    while(this.nextTick<sim.start-1 && this.nextTick<=at+45*this.o.speed){
      if(this.nextTick>=at-100*this.o.speed)this.click(sim.start-this.nextTick<=step+1,this.nextTick);
      this.nextTick+=step;
    }
    let nextBranch;
    for(let i=sim.eventIndex;i<sim.chart.events.length&&sim.chart.events[i].at<=at+95*this.o.speed;i++){
      const e=sim.chart.events[i];
      if(e.type==='branch'||e.type==='ensemble'){nextBranch=e;break;}
    }
    let horizon=Math.min(sim.end,at+(sim.sound==='wait'?12:95)*this.o.speed);
    if(nextBranch)horizon=Math.min(horizon,nextBranch.at);
    if(sim.sound==='wait' && sim.next)horizon=Math.min(horizon,sim.next.at);
    for(const [k,rows] of this.streams.entries()){
      let j=this.cursor[k];
      while(j<rows.length&&rows[j].at<horizon){
        const n=rows[j],index=j++;
        if(n.end<at)continue;
        if(n.at-this.budgetStart>=32){this.spawned=0;this.budgetStart=n.at;}
        if(this.spawned>=16){
          j=Math.max(j,lowerBound(rows,this.budgetStart+32));
          continue;
        }
        if(!k && !sim.options.auto && sim.sound!=='follow' && this.owners.has(index)){
          // Already played, missed or still expected notes are all owned. A simplified
          // or inactive branch is always played by the accompaniment.
          const owner=this.owners.get(index).find(i=>{
            const t=sim.chart.targets[i];
            return (!t.route || t.route===sim.route) && sim.difficulty[i]!==2 && i>=sim.begin && i<sim.limit;
          });
          if(owner!=null)continue;
        }
        const focus=sim.show.ensemble;
        const factor=focus==='all'||String(n.track)===focus?1:.62;
        this.voice(n,n.at,factor);this.spawned++;
      }
      this.cursor[k]=j;
    }
  }
}
