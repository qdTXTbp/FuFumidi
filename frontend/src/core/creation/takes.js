import {clock,fromMidi,measures,toMidi} from './document.js';
import {withoutTakeMarker} from '../transcription-delivery.js';

export function takeOptions(cfg={}){
  const step=Number(cfg.arrangement_step),strength=Number(cfg.arrangement_strength);
  return {
    mode:['performance','arranged','dual'].includes(cfg.output_policy)?cfg.output_policy:'dual',
    step:[2,3,4,6,8].includes(step)?step:4,
    strength:Number.isFinite(strength)?Math.max(0,Math.min(100,Math.round(strength))):45,
  };
}

// Derive a notation-friendly take without imposing a new tempo, moving CC64 or inventing notes.
// Keep grace notes, independent timing within arpeggios, held boundaries and rapid repeats.
export function arrangedDocument(base,cfg={},{region,trackId}={}){
  const {step,strength}=takeOptions(cfg);
  if(!strength||base.smpte)return base;
  const bars=measures(base),time=clock(base),amount=strength/100;
  const grid=base.tpb/step;
  const tracks=base.tracks.map(tr=>{
    if(tr.locked||trackId&&tr.id!==trackId)return tr;
    const previous=new Map(),protect=new Set();
    const controls=[...tr.ccs.filter(c=>c.cc===64),...tr.events.filter(e=>['bend','program'].includes(e.type))].map(e=>e.tick).sort((a,b)=>a-b);
    const crosses=(a,b)=>{
      const lo=Math.min(a,b),hi=Math.max(a,b);
      let left=0,right=controls.length;
      while(left<right){const mid=(left+right)>>>1;if(controls[mid]<lo)left=mid+1;else right=mid;}
      return left<controls.length&&controls[left]<=hi;
    };
    let prev;
    for(const n of tr.notes){
      const key=(n.ch??tr.ch)*128+n.midi;
      const same=previous.get(key);
      if(same&&n.start-same.end<grid){protect.add(same);protect.add(n);}
      if(prev&&n.start!==prev.start&&time.sec(n.start)-time.sec(prev.start)<.055){
        protect.add(prev);protect.add(n);
      }
      previous.set(key,n);prev=n;
    }
    const notes=tr.notes.map(n=>{
      if(region&&(n.start<region.start||n.end>region.end))return n;
      if(protect.has(n)||n.locked||n.carried||n.end-n.start<Math.max(4,grid*.36))return n;
      const bar=bars.at(bars.indexAt(n.start));
      const move=(t,weight)=>{
        const local=t-bar.start;
        const straight=grid*Math.round(local/grid);
        const triplet=base.tpb/3*Math.round(local*3/base.tpb);
        const delta=(Math.abs(local-triplet)<grid*.10?triplet:straight)-local;
        if(Math.abs(delta)>grid*.38)return t;
        const at=Math.round(t+delta*weight);
        return at<bar.start||at>bar.end||region&&(at<region.start||at>region.end)||crosses(t,at)?t:at;
      };
      const start=move(n.start,amount);
      const end=n.end>=bar.end?n.end:move(n.end,amount*.75);
      if(start>=bar.end||end-start<Math.max(3,(n.end-n.start)*.6))return n;
      return {...n,start,end};
    }).sort((a,b)=>a.start-b.start||a.midi-b.midi);
    return {...tr,notes};
  });
  return {...base,tracks};
}
export function arrangeBytes(bytes,cfg){
  return toMidi(arrangedDocument(fromMidi(bytes),cfg));
}

export async function takeDigest(bytes){
  if(!globalThis.crypto?.subtle||!ArrayBuffer.isView(bytes))return '';
  const raw=await globalThis.crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(raw),v=>v.toString(16).padStart(2,'0')).join('');
}

export async function generateTakes({item,checked,cfg,bridge,validate,derive=arrangeBytes}){
  const d=item.delivery;
  const {mode,step,strength}=takeOptions(cfg);
  d.policy=mode;
  d.baseline ||= item.out;
  d.files ||= {};
  const raw=checked.checkedMidi.bytes;
  const sourceDigest=await takeDigest(raw);
  if(d.sourceDigest&&sourceDigest&&d.sourceDigest!==sourceDigest)throw Error('原演奏文件已被替换，已保留现有版本');
  if(sourceDigest)d.sourceDigest=sourceDigest;
  const outputs={};
  if(mode!=='arranged'){
    outputs.performance=checked;
    d.files.performance={path:d.baseline,notes:checked.quality.notes};
  }
  let issue='';
  if(mode!=='performance'){
    try{
      const old=d.files.arranged;
      let arranged;
      if(old&&old.step===step&&old.strength===strength){
        try{
          const stored=validate(await bridge.readBinary(old.path));
          if(stored.quality.notes===checked.quality.notes && old.digest &&
             old.digest===await takeDigest(stored.checkedMidi.bytes))arranged=stored;
        }catch{/* missing take can be rebuilt from the baseline */}
      }
      if(!arranged){
        const bytes=derive(raw,cfg);
        const output=validate(bytes);
        if(output.quality.notes!==checked.quality.notes)throw Error('编排前后音符数不一致');
        const path=(d.exportStem||withoutTakeMarker(d.baseline).replace(/\.midi?$/i,''))+'_智能编排.mid';
        const write=await bridge.writeBinary(path,bytes,'rename');
        if(!write?.ok||!write.path)throw Error(write?.error||'编排文件写入失败');
        arranged=validate(await bridge.readBinary(write.path));
        const saved=arranged.checkedMidi.bytes;
        if(saved.length!==bytes.length||!bytes.every((b,i)=>saved[i]===b))throw Error('编排文件校验失败');
        d.files.arranged={path:write.path,notes:arranged.quality.notes,step,strength,digest:await takeDigest(saved)};
      }
      outputs.arranged=arranged;
    }catch(e){issue=String(e.message||e).slice(0,200);}
  }
  d.arrangementError=issue;
  d.primary=outputs.performance?'performance':outputs.arranged?'arranged':'';
  item.out=d.primary?d.files[d.primary].path:d.baseline;
  return outputs;
}
