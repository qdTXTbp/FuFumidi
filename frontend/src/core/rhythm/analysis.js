// Each analysis owns its worker. The MIDI stays in that worker across difficulty
// changes. A cancellation terminates only this job, never another app analysis.
export class ScoreAnalysis {
  constructor(progress) {this.progress=progress;}
  async request(bytes,read,options) {
    this.cancel();
    const useWorker=()=>{
      if(this.bytes!==bytes || this.read!==read){this.dispose();this.bytes=bytes;this.read=read;}
      if(this.worker)return this.worker;
      const worker=new Worker(new URL('./analysis.worker.js',import.meta.url),{type:'module'});
      this.worker=worker;this.parsed=false;
      return worker;
    };
    const w=useWorker();
    return new Promise((resolve,reject)=>{
      this.abort=()=>reject(Error('canceled'));
      const fail=e=>{
        if(this.worker!==w)return;
        this.abort=null;this.dispose();reject(e);
      };
      w.onerror=e=>{e.preventDefault();fail(Error(e.message||'invalid'));};
      w.onmessage=({data})=>{
        if(this.worker!==w)return;
        if(data.error){fail(Error(data.error));return;}
        if(data.progress!=null){this.progress?.(data.progress);return;}
        if(data.music){this.parsed=true;this.music=data.music;}
        this.abort=null;resolve(data.music||data.chart);
      };
      try {
        if(!options)w.postMessage({bytes,options:read});
        else if(this.parsed)w.postMessage({options});
        else fail(Error('invalid'));
      } catch(e){fail(e);}
    });
  }
  pause(value){this.worker?.postMessage({pause:value});}
  cancel(){if(this.abort)this.dispose();}
  dispose(){
    this.worker?.terminate();this.worker=null;this.abort?.();this.abort=null;
    this.bytes=this.read=this.music=null;this.parsed=false;
  }
}
