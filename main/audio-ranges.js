'use strict';
// A local, seekable WAV representation for recordings too large to transcode
// in advance. The renderer requests ranges only within the declared size.
// The library owns the path, output format, seek parameters and process limits.
const {Readable}=require('node:stream');
const MiB=1024**2, CACHE_BYTES=2048*MiB, BLOCK_BYTES=2*MiB, HEADER=44;

// Keep the queue cancellable when another selection supersedes an open or
// when Chromium abandons one range to seek to another.
function permits(limit) {
  const waiting=[];
  let used=0;
  function release(){
    if(waiting.length)waiting.shift()();
    else used--;
  }
  return async signal=>{
    signal?.throwIfAborted();
    if(used<limit)used++;
    else await new Promise((resolve,reject)=>{
      const enter=()=>{
        signal?.removeEventListener('abort',cancel);
        resolve();
      };
      const cancel=()=>{
        const index=waiting.indexOf(enter);
        if(index!==-1)waiting.splice(index,1);
        reject(signal.reason);
      };
      waiting.push(enter);
      signal?.addEventListener('abort',cancel,{once:true});
    });
    return release;
  };
}

function fallbackPlan(row) {
  const start=row.startSec??0,end=row.endSec??row.dur;
  if(!Number.isFinite(start)||!Number.isFinite(end)||!Number.isFinite(row.dur)||
    start<0||end<=start||end>row.dur+.03||start>=row.dur)throw Error('AUDIO_CUE');
  const span=end-start,hz=Math.min(192000,row.sampleRate),channels=row.channels??0;
  if(!Number.isInteger(hz)||hz<1||!Number.isInteger(channels)||channels<0)throw Error('AUDIO_STREAM');
  // The CUE boundaries describe the actual output. duration may be absent
  // or describe the entire source on older records.
  const upper=8*MiB+Math.ceil(Math.ceil(span*hz)*Math.min(8,channels||8)*3.1);
  const exact=!row.codecStart && (
    (['wav','aiff','caf'].includes(row.container)&&
      /^pcm_(?:[su](?:8|(?:16|24|32)(?:le|be))|f(?:32|64)(?:le|be))$/.test(row.codec)) ||
    (row.container==='flac'&&row.codec==='flac') ||
    (['mov','caf'].includes(row.container)&&row.codec==='alac'));
  const eligible=exact && (channels===1||channels===2) && hz>=8000 && hz===row.sampleRate;
  const expensive=!Number.isSafeInteger(upper)||upper>CACHE_BYTES||end>=3*3600;
  // Avoid a multi-hour prefix scan even for a small, late CUE slice.
  if(!eligible){
    if(expensive || start>=3600)throw Error('AUDIO_LONG');
    return {start,span,hz,upper};
  }
  if(!expensive && start<60 && span<1800 && upper<=256*MiB)return {start,span,hz,upper};
  const bytes=row.bits>0&&row.bits<=16?2:3,align=bytes*channels;
  const first=Math.round(start*hz),frames=Math.round(end*hz)-first;
  if(!Number.isSafeInteger(first+frames)||frames<=0||frames*align+37>0xffffffff)
    throw Error('AUDIO_LONG');
  return {start,span,hz,upper,wave:{channels,bytes,align,first,frames}};
}

function waveHeader(hz,{channels,bytes,align},dataSize){
  const header=Buffer.alloc(HEADER);
  const riff=HEADER-8+dataSize+(dataSize%2);
  if(!Number.isSafeInteger(riff)||riff>0xffffffff)throw Error('AUDIO_LONG');
  header.write('RIFF');header.writeUInt32LE(riff,4);header.write('WAVEfmt ',8);
  header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);
  header.writeUInt16LE(channels,22);header.writeUInt32LE(hz,24);
  header.writeUInt32LE(hz*align,28);header.writeUInt16LE(align,32);
  header.writeUInt16LE(bytes*8,34);header.write('data',36);
  header.writeUInt32LE(dataSize,40);
  return header;
}

function createRangeDecoder(processAudio,verify) {
  const acquire=permits(2);
  // At most eight recent blocks across every media ticket, no more than
  // 16 MiB of retained PCM. Closing a ticket drops its blocks immediately.
  const recent=new Map();
  let newest=0;
  return async function open(row,{hz,wave},signal) {
    const {bytes,align,first}=wave;
    const blockFrames=Math.min(8*hz,Math.floor(BLOCK_BYTES/align));
    const prefix=String(++newest)+':';
    const acquireTicket=permits(1);
    const lifetime=new AbortController();
    let frames=wave.frames,closed=false;
    function done(){
      closed=true;
      lifetime.abort();
      for(const key of recent.keys())if(key.startsWith(prefix))recent.delete(key);
    }
    async function decode(start,count,abort) {
      abort?.throwIfAborted();
      if(closed)throw Error('AUDIO_CANCELLED');
      await verify(row);
      abort?.throwIfAborted();
      if(closed)throw Error('AUDIO_CANCELLED');
      // Seek the input to a whole second, then trim by the original sample
      // index. Adjacent blocks share a boundary, including fractional CUEs.
      const seekSec=Math.max(0,Math.floor(start/hz)-1),skip=start-seekSec*hz;
      const fmt=bytes===2?'s16le':'s24le';
      const filter='atrim=start_sample='+skip+':end_sample='+(skip+count)+',asetpts=N/SR/TB';
      const args=['-nostats','-map','0:a:0','-vn','-sn','-dn','-af',filter,
        '-ar',String(hz),'-ac',String(wave.channels),'-c:a','pcm_'+fmt,'-f',fmt,'pipe:1'];
      const result=await processAudio(row.path,args,{signal:abort,seekSec,max:count*align,timeout:10000});
      abort?.throwIfAborted();
      await verify(row);
      // Some demuxers log a failed seek and still produce a full pipe
      // starting at the wrong position, with a successful process exit.
      if(seekSec && /could not seek|failed to seek|seek failed|seeking is not supported/i.test(result.stderr||''))
        throw Error('AUDIO_LONG');
      if(!result.bytes.length||result.bytes.length%align||result.bytes.length>count*align)
        throw Error('AUDIO_LONG');
      return result.bytes;
    }
    // Probe output often reports hundredths of a second. Derive the exact
    // tail from a short seek before advertising a Content-Length to Chromium.
    if(row.endSec==null || row.endSec>=row.dur-.03){
      const release=await acquire(signal);
      try{
        const tail=Math.max(0,Math.floor(row.dur*hz)-hz);
        const data=await decode(tail,Math.ceil(row.dur*hz)-tail+Math.ceil(hz*.1),signal);
        const actual=tail+data.length/align;
        if(Math.abs(actual-row.dur*hz)>hz*.05||actual<=first)throw Error('AUDIO_LONG');
        frames=row.endSec==null?actual-first:Math.min(frames,actual-first);
      }finally{release();}
    }
    const dataSize=frames*align,header=waveHeader(hz,wave,dataSize);
    const size=HEADER+dataSize+dataSize%2;
    async function read(offset,length,abort){
      abort?.throwIfAborted();
      if(closed)throw Error('AUDIO_CANCELLED');
      if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||offset>=size||length<=0)
        throw Error('AUDIO_RANGE');
      if(offset<HEADER)return header.subarray(offset,Math.min(HEADER,offset+length));
      const at=offset-HEADER;
      if(at===dataSize)return Buffer.alloc(1); // RIFF word padding
      const begin=Math.floor(at/(blockFrames*align))*blockFrames;
      const key=prefix+begin;
      let block=recent.get(key);
      if(!block){
        // Multiple readers often overlap at a seek boundary. Queue them
        // behind one decoder for this URL, without consuming a global slot.
        abort=abort?AbortSignal.any([abort,lifetime.signal]):lifetime.signal;
        const leave=await acquireTicket(abort);
        let release;
        try{
          abort?.throwIfAborted();
          if(closed)throw Error('AUDIO_CANCELLED');
          block=recent.get(key);
          if(!block){
            release=await acquire(abort);
            const count=Math.min(blockFrames,frames-begin);
            const data=await decode(first+begin,count,abort);
            abort?.throwIfAborted();
            if(closed)throw Error('AUDIO_CANCELLED');
            if(data.length!==count*align)throw Error('AUDIO_INCOMPLETE');
            block=data;
            recent.set(key,block);
            if(recent.size>8)recent.delete(recent.keys().next().value);
          }
        }finally{release?.();leave();}
      }
      const from=at-begin*align;
      // A paused response must not pin an entire evicted PCM block.
      return Buffer.from(block.subarray(from,from+length));
    }
    // Validate and retain only the first block before committing a track
    // switch. Subsequent requests, including a resume near the end, are lazy.
    await read(HEADER,1,signal);
    return {size,read,done,duration:frames/hz};
  };
}

// Honor stream backpressure. A cancelled Range request aborts both a queued
// job and an active FFmpeg process without revoking a newer request's ticket.
function rangeStream(wave,{start,end,signal}) {
  const abort=new AbortController();
  let offset=start;
  return new Readable({highWaterMark:128*1024,signal,
    read(limit){
      if(offset>end){this.push(null);return;}
      const length=Math.min(limit,end-offset+1);
      wave.read(offset,length,abort.signal).then(data=>{
        if(this.destroyed)return;
        if(!data.length || data.length>length){this.destroy(Error('AUDIO_INCOMPLETE'));return;}
        offset+=data.length;this.push(data);
      },err=>this.destroy(err));
    },
    destroy(err,cb){abort.abort();cb(err);}
  });
}

module.exports={CACHE_BYTES,permits,fallbackPlan,createRangeDecoder,rangeStream};
