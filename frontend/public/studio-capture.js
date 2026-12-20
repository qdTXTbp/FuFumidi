// Capture dry mono PCM. No monitoring path back to speakers.
class StudioCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.frames = new Float32Array(8192);
    this.used = this.peak = 0;
    this.limit = Math.min(64 * 1024 * 1024, Math.floor(sampleRate * 1800));
    this.live = true;
    this.port.onmessage = ({ data }) => { if (data === 'stop') this.finish(); };
  }
  flush() {
    const pcm = this.frames;
    if (this.used) this.port.postMessage({ pcm, used:this.used, peak:this.peak }, [pcm.buffer]);
    this.used = this.peak = 0;
  }
  finish() {
    if (!this.live) return;
    this.live = false;
    this.flush();
    this.port.postMessage({done:true, full:!this.limit});
  }
  process(inputs) {
    if (!this.live) return false;
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (let i=0;i<channel.length;i++) {
      const v = channel[i];
      this.frames[this.used++] = v;
      this.peak = Math.max(this.peak,Math.abs(v));
      if (--this.limit === 0) { this.finish(); return false; }
      if (this.used === this.frames.length) {
        this.flush();
        this.frames = new Float32Array(8192);
      }
    }
    return true;
  }
}
registerProcessor('studio-capture', StudioCapture);
