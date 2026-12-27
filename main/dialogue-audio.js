'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const INVALID = '请选择有效的 WAV 音频';
const MAX_LINE = 32 * 1024 * 1024;
function fileKey(p) {
  const s = fs.lstatSync(p, { bigint: true });
  if (!s.isFile()) throw Error(INVALID);
  return [s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join('/');
}

// Read only the chunk headers during discovery. A LIST chunk can precede data.
function inspect(file, reference = false) {
  const stamp = fileKey(file);
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    if (size > MAX_LINE || size < 44) throw Error(INVALID);
    const b = Buffer.alloc(16);
    const read = (at,n) => {
      if (fs.readSync(fd,b,0,n,at)!==n) throw Error(INVALID);
      return b.toString('ascii',0,4);
    };
    if (read(0,12)!=='RIFF' || b.toString('ascii',8,12)!=='WAVE') throw Error(INVALID);
    const end = b.readUInt32LE(4)+8;
    if (end>size || end<44) throw Error(INVALID);
    let channels, rate, bytes, offset, length;
    for (let at=12, i=0; at+8<=end && i<128; i++) {
      const tag = read(at,8);
      const n = b.readUInt32LE(4);
      at+=8;
      if (at+n>end) throw Error(INVALID);
      if (tag==='fmt ') {
        if (channels || n<16) throw Error(INVALID);
        read(at,16);
        let fmt = b.readUInt16LE(0);
        channels = b.readUInt16LE(2);
        rate = b.readUInt32LE(4);
        bytes = b.readUInt16LE(14)/8;
        if (fmt===0xfffe && n>=40) { read(at+24,2); fmt=b.readUInt16LE(0); }
        if (rate < 8000 || rate > 192000 || ![1,2].includes(channels) ||
            !((fmt===1 && [1,2,3,4].includes(bytes)) || (fmt===3 && bytes===4))) throw Error(INVALID);
      } else if (tag==='data') {
        if (offset) throw Error(INVALID);
        offset = at;
        length = n;
      }
      at+=n+(n&1);
    }
    const frames = length/(channels*bytes);
    if (!Number.isInteger(frames) || frames<1) throw Error(INVALID);
    if (reference) {
      if (frames<rate*3 || frames>rate*10) throw Error('参考音需为 3 至 10 秒 WAV');
    } else if (channels!==1 || bytes!==2 || rate>96000 || frames>rate*300) {
      throw Error('合成结果无效');
    }
    return { file, stamp, frames, rate, offset, length, durationMs: Math.round(frames*1000/rate) };
  } finally { fs.closeSync(fd); }
}
async function readClip(clip) {
  if (!clip || fileKey(clip.file)!==clip.stamp) throw Error('音频已变化，请重新选择');
  const fd = await fs.promises.open(clip.file, 'r');
  try {
    if ((await fd.stat()).size>MAX_LINE) throw Error(INVALID);
    const data = await fd.readFile();
    if (fileKey(clip.file)!==clip.stamp || data.length<clip.offset+clip.length) throw Error(INVALID);
    return data;
  } finally { await fd.close(); }
}

function header(rate, frames) {
  const h = Buffer.alloc(44);
  h.write('RIFF'); h.writeUInt32LE(36+frames*2,4); h.write('WAVEfmt ',8); h.writeUInt32LE(16,16);
  h.writeUInt16LE(1,20); h.writeUInt16LE(1,22); h.writeUInt32LE(rate,24); h.writeUInt32LE(rate*2,28);
  h.writeUInt16LE(2,32); h.writeUInt16LE(16,34); h.write('data',36); h.writeUInt32LE(frames*2,40);
  return h;
}

// Mixed-model scripts can combine 32 kHz and 48 kHz voices. Only upsample,
// retaining every sample at the highest native rate. Cache windowed sinc phases.
async function* resample(bytes, clip, rate) {
  const pcm=bytes.subarray(clip.offset,clip.offset+clip.length);
  if (clip.rate===rate) { yield pcm; return; }
  const phases=new Map(), count=Math.round(clip.frames*rate/clip.rate);
  for (let start=0;start<count;start+=16384) {
    const buffer=Buffer.allocUnsafe(Math.min(16384,count-start)*2);
    for (let i=0;i<buffer.length/2;i++) {
      const x=(start+i)*clip.rate, k=Math.floor(x/rate), phase=x%rate;
      let kernel=phases.get(phase);
      if (!kernel) {
        kernel=Array.from({length:32},(_,j)=>{
          const a=Math.PI*(j-15-phase/rate);
          return a===0 ? 1 : (Math.sin(a)/a)*(.5+.5*Math.cos(a/16));
        });
        const sum=kernel.reduce((a,b)=>a+b,0);
        kernel=kernel.map(v=>v/sum);
        phases.set(phase,kernel);
      }
      let v=0;
      for (let j=0;j<32;j++) {
        const pos=k+j-15;
        if (pos>=0 && pos<clip.frames) v+=kernel[j]*pcm.readInt16LE(pos*2);
      }
      buffer.writeInt16LE(Math.min(32767,Math.max(-32768,Math.round(v))),i*2);
    }
    yield buffer;
  }
}

function existing(dest) {
  try { return fileKey(dest); }
  catch (e) { if (e.code==='ENOENT') return ''; throw e; }
}
async function save(clips, gapMs, dest, allowReplace = false, check = () => {}) {
  if (!clips?.length || clips.length>100 || clips.some(c=>!c) ||
    !Number.isInteger(gapMs) || gapMs<0 || gapMs>5000) throw Error('请选择已合成的台词');
  if (path.extname(dest).toLowerCase()!=='.wav') throw Error('请使用 .wav 扩展名');
  const version=existing(dest);
  if (version && (!allowReplace || clips.some(c=>c.stamp===version))) throw Error('请另选保存位置');
  const rate=Math.max(...clips.map(c=>c.rate));
  const gap=Math.round(rate*gapMs/1000);
  const frames=clips.reduce((n,c)=>n+Math.round(c.frames*rate/c.rate),gap*(clips.length-1));
  if (frames*2>0xffffffff-36) throw Error('音频过长，请分批导出');
  const stage=path.join(path.dirname(dest),'.dialogue-'+randomUUID()+'.part');
  const out=await fs.promises.open(stage,'wx');
  try {
    await out.writeFile(header(rate,frames));
    for (const [i,clip] of clips.entries()) {
      check();
      if (i && gap) await out.writeFile(Buffer.alloc(gap*2));
      const data=await readClip(clip);
      for await (const block of resample(data,clip,rate)) { check(); await out.writeFile(block); }
    }
    if ((await out.stat()).size!==44+frames*2) throw Error('保存失败');
    await out.close();
    if (existing(dest)!==version) throw Error('目标文件已变化，请重新选择');
    check();
    await fs.promises.rename(stage,dest);
    return { ok:true, path:dest, fileName:path.basename(dest), durationMs:Math.round(1000*frames/rate) };
  } finally {
    await out.close().catch(()=>{});
    await fs.promises.unlink(stage).catch(()=>{});
  }
}

module.exports={ inspect, readClip, save, header, fileKey };
