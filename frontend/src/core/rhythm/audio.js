import { playerInstrument } from './performance-options.js';
import { activeHand } from './ensemble.js';
import { playVoice, presetFromMode } from '../synth.js';
import { RhythmBank, rhythmSoundfont } from './soundfont.js';
import { feel, feedback } from './feel.js';
import { decodeTap } from './tap-sfx.js';
import { clamp, lowerBound } from './score.js';
import { Recording } from './recording.js';
import { outputTime } from './calibration.js';

// Final safety curve is exactly linear at ordinary levels, with no limiter
// lookahead on the low-latency feedback path.
function peakGuard(ctx){
  if(!ctx.createWaveShaper)return ctx.createGain();
  const node=ctx.createWaveShaper();
  node.curve=Float32Array.from({length:2049},(_,i)=>{
    const x=i/1024-1,a=Math.abs(x);
    return a<=.76?x:Math.sign(x)*(.76+.2*Math.tanh((a-.76)/.2));
  });
  return node;
}

// A calibrated recording cannot silently switch to another physical output:
// the old device's timing offset would be applied to the new speaker.
function watchRecordingOutput(ctx,devices,output,lost){
  let active=true,request=0;
  const check=()=>{
    if(active && (ctx.state==='closed' || ctx.state==='running' && typeof ctx.sinkId==='string' && ctx.sinkId!==output))lost();
  };
  async function scan(){
    const token=++request;
    if(!active || ctx.state!=='running' || !devices?.enumerateDevices)return;
    try {
      const rows=await devices.enumerateDevices();
      if(active && token===request && ctx.state==='running' &&
          !rows.some(d=>d.kind==='audiooutput' && d.deviceId===output))lost();
    }catch{} // A failed query isn't evidence of hardware removal.
  }
  ctx.addEventListener?.('sinkchange',check);
  ctx.addEventListener?.('statechange',check);
  devices?.addEventListener?.('devicechange',scan);
  check();
  return ()=>{
    active=false;
    ctx.removeEventListener?.('sinkchange',check);
    ctx.removeEventListener?.('statechange',check);
    devices?.removeEventListener?.('devicechange',scan);
  };
}

// Independent graph: game voices never mute an entire channel in the editor.
// The clock is always expressed in song ms, including the lead-in and pauses.
export class MusicClock {
  constructor(music,chart,o,{context,samples,tapSfx,output,devices=globalThis.navigator?.mediaDevices,recordingOptions,feedback:preference,source=rhythmSoundfont,bankFactory=(ctx,out)=>new RhythmBank(ctx,out)}={}) {
    this.music=music;this.chart=chart;this.o=o;
    this.feel=feel(preference);
    this.ctx=context||new AudioContext({latencyHint:this.feel.lowLatency?'interactive':'balanced'});
    this.own=!context;this.enabled=true;
    this.bank=null;this.bankUnavailable=false;
    this.source=source;this.bankFactory=bankFactory;
    this.samples=samples;this.output=output;this.devices=devices;this.outputIssue=null;
    this.tapSfx=tapSfx;this.tapUnavailable=false;this.tapError=null;
    this.live=[];this.suspended=[];this.pedals=new Set();this.mix=this.ctx.createGain();
    this.limiter=this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value=-8;this.limiter.ratio.value=10;
    this.master=this.ctx.createGain();this.guard=peakGuard(this.ctx);
    this.fxMix=this.ctx.createGain();
    this.mix.connect(this.limiter);this.limiter.connect(this.master);
    this.fxMix.connect(this.feel.lowLatency?this.master:this.limiter);
    this.master.connect(this.guard);this.guard.connect(this.ctx.destination);
    this.mix.gain.value=this.fxMix.gain.value=.31;
    this.master.gain.value=clamp(o.volume,0,1);
    this.backing=music.recording ? new Recording(music.recording,this.ctx,this.master,{...recordingOptions,volume:this.feel.backing}) : null;
    this.fx=feedback(this.ctx,this.fxMix,()=>this.feel);
    this.events=music.controls||[];this.eventCursor=0;this.bankMessage='';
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
    const explicit=this.output && this.output!=='default';
    if(explicit && (this.backing || this.ctx.setSinkId)){
      try{await this.ctx.setSinkId(this.output);}catch{throw Error('noDevice');}
    }
    if(!this.enabled)return;
    if(this.ctx.state!=='running')await this.ctx.resume();
    if(this.ctx.state!=='running')throw Error('soundUnavailable');
    let sample;
    if(this.tapSfx!=null){
      try{sample=await decodeTap(this.ctx,this.tapSfx);}
      catch(e){this.tapUnavailable=true;this.tapError=e;}
    }
    if(!this.enabled)return;
    this.fx.prepare(sample);
    if(this.backing){
      await this.backing.prepare();
      if(!this.enabled)return;
      if(explicit){
        this.unwatchOutput=watchRecordingOutput(this.ctx,this.devices,this.output,()=>{
          if(this.outputIssue || !this.enabled)return;
          this.outputIssue=Error('noDevice');
          if(!this.muted)this.freeze();
        });
        if(this.outputIssue)throw this.outputIssue;
      }
      return;
    }
    if(this.music.notes.length || this.chart.extras.length){
      let bank;
      try {
        const source=await this.source();
        if(!this.enabled)return;
        if(source){
          bank=this.bankFactory(this.ctx,this.mix);
          const ready=await bank.load(source);
          if(!this.enabled || !ready){
            this.bankMessage=bank.error||'';
            bank.close();
            if(!this.enabled)return;
            this.bankUnavailable=true;
          }else this.bank=bank;
        }
      }catch{
        bank?.close();
        if(!this.enabled)return;
        this.bankUnavailable=true;
      }
      if(this.ctx.state!=='running')throw Error('soundUnavailable');
    }
    if(this.samples?.byteLength){
      try {this.sampleNode=await this.ctx.decodeAudioData(this.samples.slice(0));}
      catch {this.sampleNode=null;this.sampleUnavailable=true;}
    }
  }
  volume(value){
    const gain=this.master.gain,at=this.ctx.currentTime;
    gain.cancelAndHoldAtTime(at);
    gain.linearRampToValueAtTime(clamp(value,0,1),at+.005);
  }
  get position(){
    if(this.frozen!==null)return this.frozen;
    const lead=this.masterTime+(this.ctx.currentTime-this.zero)*1000*this.o.speed;
    return this.backing ? this.backing.position(lead) : lead;
  }
  // Schedule ahead on the render clock; judge and draw on the output clock.
  audibleAt(timeStamp){
    if(this.frozen!=null)return this.frozen;
    const {seconds,synced}=outputTime(this.ctx,performance.now(),timeStamp);
    this.synced=synced;
    if(this.backing)return this.position+(seconds-this.ctx.currentTime)*1000*this.o.speed;
    return this.masterTime+(seconds-this.zero)*1000*this.o.speed;
  }
  stamp(timeStamp) {
    return Math.round(this.audibleAt(timeStamp)-(this.o.offset||0)*this.o.speed);
  }
  seek(ms,first=ms){
    if(this.outputIssue||!this.enabled)return;
    this.flush();this.pedals.clear();
    this.suspended=[];this.frozen=null;this.masterTime=ms;this.zero=this.ctx.currentTime;
    const start=Math.max(ms,first);
    this.backing?.start(ms,start,this.o.speed);
    this.cursor=this.streams.map(rows=>lowerBound(rows,start));
    this.restoreControllers(start);
    this.budgetStart=-1000;this.spawned=0;
    this.nextTick=ms;this.muted=false;
    if(start>0)for(const [k,rows] of this.streams.entries()){
      for(let j=this.cursor[k]-1;j>=0&&j>=this.cursor[k]-512;j--){
        if(rows[j].end>start)this.voice(rows[j],start,.7);
      }
    }
  }
  restoreControllers(ms){
    if(!this.bank?.control)return;
    this.eventCursor=lowerBound(this.events,ms);
    // Fold preceding state once per seek. Do not replay an hour of controller
    // events into the audio graph when practising the closing phrase.
    const state=new Map();
    for(let i=0;i<this.eventCursor;i++){
      const c=this.events[i];
      state.set(c.ch*128+(c.cc??127),c);
    }
    for(const c of state.values())this.bank.control(c,this.ctx.currentTime);
  }
  freeze(at=this.position,waiting=false){
    if(this.frozen!==null&&this.muted)return;
    this.frozen=at;
    this.backing?.pause();
    // A wait for a chord freezes transport only. Notes already struck by
    // the player must still be audible while the other fingers catch up.
    if(waiting)return;
    // A synth voice can own several oscillators. Capture one resume entry
    // per attack, including any attacks already scheduled in the lookahead.
    this.suspended=[...new Set(this.live.filter(x=>x.tStop>this.ctx.currentTime).map(x=>x.attack))]
      .filter(x=>x&&!x.released&&x.n.end>at);
    this.flush({preserveStreak:true});this.muted=true;
  }
  resume(){
    if(this.frozen===null||this.outputIssue||!this.enabled)return;
    this.masterTime=this.frozen;this.zero=this.ctx.currentTime;
    this.frozen=null;this.muted=false;
    this.backing?.start(this.masterTime,this.backing.first??this.masterTime,this.o.speed);
    this.restoreControllers(this.masterTime);
    const saved=this.suspended;
    this.suspended=[];
    for(const v of saved)if(!v.released)this.voice(v.n,Math.max(this.masterTime,v.at),v.factor,v.playedPitch,v.token,v.sustain);
  }
  flush(options){
    this.fx.stop(options);this.bank?.flush();
    for(const n of this.live){try{n.o.stop();}catch{/* already ended */}}
    this.live=[];
  }
  close(){
    if(!this.enabled)return;
    this.unwatchOutput?.();
    this.backing?.close();
    this.enabled=false;this.suspended=[];this.flush();this.bank?.close();this.bank=null;this.mix.disconnect();this.limiter.disconnect();
    this.fxMix.disconnect();this.master.disconnect();this.guard.disconnect();
    if(this.own && this.ctx.state!=='closed')this.ctx.close().catch(()=>{});
  }
  voice(n,at,factor=1,playedPitch=null,token='',sustain=''){
    if(this.backing && !n.cue)return;
    if(!this.enabled || this.live.length>(token||n.cue?244:220))return;
    const time=this.ctx.currentTime+Math.max(0,at-this.position)/1000/this.o.speed;
    const until=time+Math.max(.04,(n.end-Math.max(n.at,at))/1000/this.o.speed);
    if(token)n=playerInstrument(n,this.feel.instrument);
    const pitch=playedPitch??n.pitch;
    const level=n.cue?this.feel.click:token?this.feel.player:this.feel.backing;
    if(!level||!factor)return;
    const vel=clamp(Math.round(n.vel*factor*level),1,127);
    const start=this.live.length;
    if(this.sampleNode && !n.drum && token){
      if(!this.feel.sample)return;
      const src=this.ctx.createBufferSource(), gain=this.ctx.createGain();
      src.buffer=this.sampleNode;src.playbackRate.value=2**((pitch-60)/12);
      src.connect(gain);gain.connect(this.mix);
      gain.gain.value=vel/127*this.feel.sample;gain.gain.setTargetAtTime(.0001,until,.02);
      src.start(time);src.stop(until+.1);this.live.push({o:src,tStop:until+.1});
    }else if(this.bank && !n.cue){
      const handle=this.bank.play(n,pitch,vel,time,until,!!token);
      this.live.push({o:handle,tStop:until});
    }else playVoice(this.ctx,time,pitch,vel,presetFromMode('auto',n.program,n.drum),
      this.mix,until,this.live);
    const attack={n,at,factor,playedPitch,token,sustain};
    for(let j=start;j<this.live.length;j++){
      this.live[j].attack=attack;
      if(token)this.live[j].token=token;
    }
  }
  click(strong=false,at=this.position) {
    this.voice({cue:true,pitch:strong?76:72,at,end:at+50,program:12,vel:strong?105:64},at);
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
  hit(t,ok,pitch,sim,token='auto',velocity=null){
    if(t.extra || !t.refs.length){
      if(ok)this.click(t.kind==='cue'||t.kind==='accent');return;
    }
    if(sim.sound==='follow'||sim.options.auto)return;
    for(const [k,j] of t.refs.entries()){
      const n=this.music.notes[j];if(!n)continue;
      const ownPitch=sim.mode==='perform'&&sim.rule!=='rhythm'&&pitch!=null&&!n.drum&&(t.refs.length===1||n.pitch===t.pitch||k===0&&!t.refs.some(ref=>this.music.notes[ref]?.pitch===t.pitch));
      const start=this.position;
      const duration=ownPitch&&token.startsWith('m:')?Math.max(n.end-n.at,8000*this.o.speed):n.end-n.at;
      this.voice({...n,...(velocity&&t.refs.length===1?{vel:velocity}:{}),at:start,end:start+duration},start,1,ownPitch?pitch:null,token);
    }
  }
  tick(sim) {
    if(!this.enabled||this.outputIssue)return;
    this.live=this.live.filter(n=>n.tStop>this.ctx.currentTime);
    if(sim.waiting){
      if(this.frozen===null)this.freeze(sim.now,true);
      return;
    }
    if(this.frozen!==null)this.resume();
    const at=this.position;
    if(this.muted)return;
    const step=sim.countIn/2||500*this.o.speed;
    while(this.nextTick<sim.start-1 && this.nextTick<=at+45*this.o.speed){
      if(this.nextTick>=at-100*this.o.speed)this.click(sim.start-this.nextTick<=step+1,this.nextTick);
      this.nextTick+=step;
    }
    if(this.backing)return;
    let nextBranch;
    for(let i=sim.eventIndex;i<sim.chart.events.length&&sim.chart.events[i].at<=at+95*this.o.speed;i++){
      const e=sim.chart.events[i];
      if(e.type==='branch'||e.type==='ensemble'){nextBranch=e;break;}
    }
    let horizon=Math.min(sim.end,at+(sim.sound==='wait'?12:95)*this.o.speed);
    if(sim.nextBoundary!=null)horizon=Math.min(horizon,sim.nextBoundary);
    if(nextBranch)horizon=Math.min(horizon,nextBranch.at);
    if(sim.sound==='wait' && sim.next)horizon=Math.min(horizon,sim.next.at);
    while(this.bank?.control&&this.eventCursor<this.events.length&&this.events[this.eventCursor].at<horizon){
      const c=this.events[this.eventCursor++];
      this.bank.control(c,this.ctx.currentTime+Math.max(0,c.at-at)/1000/this.o.speed);
    }
    for(const [k,rows] of this.streams.entries()){
      let j=this.cursor[k];
      while(j<rows.length&&rows[j].at<horizon){
        const n=rows[j],index=j++;
        if(n.end<at)continue;
        if(n.at-this.budgetStart>=32){this.spawned=0;this.budgetStart=n.at;}
        // Keep a reserve for audible targets in dense orchestral attacks.
        // Skipping directly to the next window used to lose the lead.
        const important=!k&&this.owners.has(index);
        if(this.spawned>=(important?24:16))continue;
        if(!k && !sim.options.auto && sim.sound!=='follow' && this.owners.has(index)){
          // Already played, missed or still expected notes are all owned. A simplified
          // or inactive branch is always played by the accompaniment.
          const owner=this.owners.get(index).find(i=>{
            const t=sim.chart.targets[i];
            return activeHand(t,sim.options.hand)&&(!t.route || t.route===sim.route) && sim.difficulty[i]!==2 && i>=sim.begin && i<sim.limit;
          });
          if(owner!=null)continue;
        }
        const focus=sim.show.ensemble;
        const factor=(focus==='all'||String(n.track)===focus?1:.62)*(sim.dynamics||1);
        // In follow/auto the owned attack lives in the sequencer, in live
        // mode it is produced by hit(). Never rewrite unrelated backing parts.
        const scheduled=!k&&this.owners.has(index)?playerInstrument(n,this.feel.instrument):n;
        this.voice(scheduled,n.at,factor*(sim.response==='calm'?.82:1));this.spawned++;
        if(sim.response==='bloom'&&n.track===this.music.lead&&!n.drum&&n.pitch>=36&&this.spawned<16){
          // Octave doubling uses the exact original tempo and note length. Let
          // sounding voices ring through a change of scene, never stop a part.
          this.voice({...n,pitch:n.pitch-12},n.at,factor*.32);this.spawned++;
        }
      }
      this.cursor[k]=j;
    }
  }
}
