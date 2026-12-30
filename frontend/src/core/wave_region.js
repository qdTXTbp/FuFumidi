import { phraseRange } from './cover_timeline.js';

const centisecond = n => Math.round(n*100)/100;
const clamp = (n,lo,hi) => Math.min(hi,Math.max(lo,n));

export function regionPreview(duration, selection, action, anchor, now, grabOffset=0) {
  if (![duration,anchor,now,grabOffset].every(Number.isFinite) || duration<=0) return null;
  const seek = clamp(centisecond(now-grabOffset),0,duration);
  if (action==='seek') return {seek};
  if (action==='new') {
    const range = phraseRange(anchor,now,duration);
    return range && range.end>range.start ? {range} : {seek};
  }
  if (!selection) return null;
  const {start,end} = selection;
  if (![start,end].every(Number.isFinite) || start<0 || end>duration+1e-8 || end-start<.1-1e-8) return null;
  const delta = centisecond(now-anchor);
  if (action==='start') return {range:{start:clamp(centisecond(start+delta),0,end-.1),end}};
  if (action==='end') return {range:{start,end:clamp(centisecond(end+delta),start+.1,duration)}};
  if (action==='move') {
    const next = clamp(centisecond(start+delta),0,duration-(end-start));
    return {range:{start:next,end:Math.min(duration,next+(end-start))}};
  }
  return null;
}

// The preload resolves real dropped Files. A text URL, file name or a path
// injected into a synthetic transfer is never used to grant access.
export function coverDropPath(files,pathForFile) {
  if (files?.length!==1 || !files[0].size || !pathForFile) return '';
  const name=files[0].name;
  if(!/\.(wav|flac|mp3|m4a|ogg|opus|aac)$/i.test(name))return '';
  const path=pathForFile(files[0]);
  if(typeof path!=='string' || !/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(path)) return '';
  if(/[\u0000-\u001f]/.test(path) || /:/.test(path.slice(2)) || /(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(path)) return '';
  return path.split(/[\\/]/).at(-1)===name ? path : '';
}

/** Short dialogue clips are already checked by the main process. Read the
 * original PCM samples directly, without a second full-size decoded buffer. */
export function dialoguePeaks(bytes, columns=360) {
  if (!ArrayBuffer.isView(bytes) || bytes.byteLength<44 || bytes.byteLength>32*1024*1024) return null;
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u32=i=>data.getUint32(i,true),u16=i=>data.getUint16(i,true);
  if (data.getUint32(0)!==0x52494646 || data.getUint32(8)!==0x57415645) return null;
  const last=u32(4)+8;
  if (last>data.byteLength) return null;
  let channels, sampleBytes, rate, format, start, size;
  for (let i=12,j=0; i+8<=last && j<128; j++) {
    const id=data.getUint32(i), n=u32(i+4);
    i+=8;
    if (i+n>last) return null;
    if (id===0x666d7420 && n>=16) {
      channels=u16(i+2);
      rate=u32(i+4);
      sampleBytes=u16(i+14)/8;
      format=u16(i)===65534 && n>=40?u16(i+24):u16(i);
    } else if (id===0x64617461) {
      start=i;
      size=n;
    }
    i+=n+(n&1);
  }
  if(!start || !size || ![1,2].includes(channels) || !(rate>=8000 && rate<=192000) ||
     !(format===1 && [1,2,3,4].includes(sampleBytes) || format===3 && sampleBytes===4))return null;
  const frames=size/(sampleBytes*channels);
  if(!Number.isInteger(frames) || frames<1 || frames>rate*300) return null;
  const count=Math.min(frames,Math.min(1024,Math.max(1,Math.round(columns)||360)));
  const peaks=new Array(count).fill(0);
  const read=format===3 ? i=>data.getFloat32(i,true) :
    sampleBytes===1 ? i=>(data.getUint8(i)-128)/128 :
    sampleBytes===2 ? i=>data.getInt16(i,true)/32768 :
    sampleBytes===3 ? i=>(u16(i)+(data.getInt8(i+2)<<16))/8388608 :
    i=>data.getInt32(i,true)/2147483648;
  const stride=channels*sampleBytes;
  for(let k=0;k<count;k++) {
    const from=Math.floor(k*frames/count), to=Math.floor((k+1)*frames/count);
    let peak=0;
    for(let i=start+from*stride;i<start+to*stride;i+=sampleBytes) {
      const v=Math.abs(read(i));
      if(Number.isFinite(v) && v>peak)peak=v;
    }
    peaks[k]=Math.min(1,peak);
  }
  return {peaks,duration:frames/rate};
}
