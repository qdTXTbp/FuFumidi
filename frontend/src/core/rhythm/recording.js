import {decodeErrorCode} from '../media-library/decode-errors.js';

// Only this object owns the linked media URL. No AudioBuffer copy, MIDI
// sound bank, wall-clock transport or secondary ticker. The context covers
// count-in and the judgement tail, where the recording has no samples.
export class Recording {
  constructor(record,ctx,out,{bridge=globalThis.window?.fuBridge?.localAudio,media=()=>new Audio(),volume=1}={}) {
    this.volume=Number.isFinite(volume)?Math.min(1,Math.max(0,volume)):1;
    this.record=record;
    this.ctx=ctx; this.out=out; this.api=bridge; this.media=media;
    this.active=true; this.serial=0; this.elapsed=null;
    this.issue=null; this.opening=false;
  }
  async prepare() {
    if (!this.api || !this.record.audioId) throw Error('linkChanged');
    for (const force of [false,true]) {
      this.opening=true;
      const item=await this.api.open(this.record.audioId,force,'rhythm').finally(()=>{this.opening=false;});
      if (!item?.url) throw Error(this.active?(decodeErrorCode(item)||'recordingUnavailable'):'canceled');
      this.url=item.url;
      if (!this.active) { this.release(); throw Error('canceled'); }
      try {
        const el=this.el=this.media();
        el.crossOrigin='anonymous'; el.preload='auto'; el.preservesPitch=true;
        await new Promise((resolve,reject)=>{
          const finish=error=>{
            el.oncanplay=el.onerror=null; clearTimeout(timer); this.abort=null;
            if (error) reject(error); else resolve();
          };
          const timer=setTimeout(()=>finish(Error('recordingUnavailable')),18000);
          this.abort=()=>finish(Error('canceled'));
          el.oncanplay=()=>finish();
          el.onerror=()=>finish(Error('recordingUnavailable'));
          el.src=item.url;
        });
        if(!this.active) throw Error('canceled');
        if(!Number.isFinite(el.duration) || !(el.duration>0) ||
           Math.abs(el.duration-this.record.audioDuration)>.25)throw Error('linkChanged');
        this.node=this.ctx.createMediaElementSource(el);
        this.gain=this.ctx.createGain();
        this.gain.gain.value=.85*this.volume;
        this.node.connect(this.gain);this.gain.connect(this.out);
        el.onerror=()=>{this.issue=Error('recordingUnavailable');};
        return;
      } catch(e) {
        this.release();
        if (!this.active || item.decoded || force || e.message==='linkChanged') throw e;
      }
    }
  }
  start(ms,first,speed) {
    const el=this.el;
    if (!el || !this.active) return;
    this.serial++;
    el.pause();
    this.first=Math.max(ms,first,0);this.speed=speed;
    this.tail=null; this.started=false; this.elapsed=null;
    // Calling HTMLMediaElement.play() at EOF rewinds it. A paused judgement
    // tail or a seek past the last sample must stay on the context clock.
    this.tailOnly=this.first>=Math.min(el.duration,this.record.audioDuration)*1000;
    if(this.tailOnly)return;
    this.lastCheck=this.ctx.currentTime;
    el.playbackRate=speed;
    const initial=Math.min(el.duration,this.first/1000);
    if (Math.abs(initial-el.currentTime)>.0005 || el.ended) el.currentTime=initial;
    if (ms>=this.first) this.play();
  }
  play() {
    if (!this.active || this.started || this.tailOnly || !this.el) return;
    this.started=true;
    const serial=this.serial;
    this.lastCheck=this.ctx.currentTime;
    this.el.play().catch(()=>{
      if (this.active && serial===this.serial) this.issue=Error('recordingUnavailable');
    });
  }
  get time() {return this.ctx.currentTime;}
  position(lead) {
    const el=this.el;
    if (!this.active || !el || this.first==null || this.tailOnly) return lead;
    if (!this.started) {
      if (lead<this.first) return lead;
      this.play();
    }
    if (el.ended && !el.seeking) {
      this.tail??=this.time;
      return this.record.audioDuration*1000+(this.time-this.tail)*1000*this.speed;
    }
    const seconds=el.currentTime;
    if (this.elapsed!==seconds) {this.elapsed=seconds;this.lastCheck=this.time;}
    else if (this.time-this.lastCheck>15) this.issue=Error('recordingUnavailable');
    // No extrapolation when a seek, device stall or disk read is pending.
    return el.seeking ? this.first : seconds*1000;
  }
  pause() {this.serial++; this.el?.pause();}
  release() {
    this.node?.disconnect();this.gain?.disconnect();
    this.node=this.gain=null;
    if(this.el){
      this.el.onerror=this.el.oncanplay=null;
      this.el.pause();this.el.removeAttribute('src');this.el.load();
      this.el=null;
    }
    if (this.url) { void this.api.close(this.url).catch(()=>{}); this.url=''; }
  }
  close() {
    if(!this.active)return;
    this.active=false; this.serial++; this.abort?.();
    if(this.opening)void this.api.cancel('rhythm').catch(()=>{});
    this.release();
  }
}
