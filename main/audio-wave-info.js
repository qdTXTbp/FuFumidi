'use strict';
// Bounded WAVEFORMATEX / WAVEFORMATEXTENSIBLE reader. Return null on any
// uncertainty and let the existing external probe inspect tags or other codecs.
// https://learn.microsoft.com/windows/win32/api/mmeapi/ns-mmeapi-waveformatex
// https://learn.microsoft.com/windows/win32/api/mmreg/ns-mmreg-waveformatextensible
const fs = require('node:fs/promises');
const PCM = Buffer.from('0100000000001000800000aa00389b71','hex');
const codecByBits = {8:'pcm_u8',16:'pcm_s16le',24:'pcm_s24le',32:'pcm_s32le'};

function pcmFormat(h) {
  if (![16,18,40].includes(h.length)) return null;
  const type=h.readUInt16LE(0), channels=h.readUInt16LE(2), sampleRate=h.readUInt32LE(4);
  const rate=h.readUInt32LE(8), align=h.readUInt16LE(12), bits=h.readUInt16LE(14);
  if (channels<1 || channels>2 || sampleRate<8000 || sampleRate>384000 ||
      !codecByBits[bits] || align!==channels*bits/8 || rate!==sampleRate*align) return null;
  if (type===1) {
    if (h.length===40 || (h.length===18 && h.readUInt16LE(16)!==0)) return null;
  } else if (type===0xfffe && h.length===40) {
    // Avoid inferring valid bit depth, speaker layout, or codec from a
    // container size. In particular, 24 valid bits can occupy 32-bit slots.
    const mask=h.readUInt32LE(20);
    if (h.readUInt16LE(16)!==22 || bits!==h.readUInt16LE(18) ||
        (mask!==0 && mask!==(channels===2?3:4)) || !h.subarray(24).equals(PCM)) return null;
  } else return null;
  return {channels,sampleRate,bits,rate,align};
}

function waveInfo(head, size) {
  if (!Buffer.isBuffer(head) || head.length<44 || !Number.isSafeInteger(size) ||
      size<head.length || head.toString('latin1',0,4)!=='RIFF' ||
      head.readUInt32LE(4)!==size-8 || head.toString('latin1',8,12)!=='WAVE') return null;
  let fmt, frames;
  for (let pos=12;pos+8<=head.length;) {
    const id=head.toString('latin1',pos,pos+4), length=head.readUInt32LE(pos+4);
    const start=pos+8, end=start+length;
    pos=end+(length&1);
    if (pos>size) return null;
    if (id==='data') {
      // A final data chunk rules out a trailing LIST/ID3. Never omit tags.
      if (!fmt || pos!==size || !length || length%fmt.align ||
          (frames!==undefined && frames!==length/fmt.align)) return null;
      const {sampleRate,channels,bits,rate}=fmt;
      const dur=length/rate;
      if (dur<0.01 || start+4>head.length) return null;
      // Common encapsulated DTS / IEC 61937 bursts can claim PCM in fmt.
      if ([0x7ffe8001,0xfe7f0180,0x1fffe800,0xff1f00e8,0x72f81f4e,0xf8724e1f]
        .includes(head.readUInt32BE(start))) return null;
      return {container:'wav',codec:codecByBits[bits],channels,layout:channels===1?'mono':'stereo',
        sampleRate,bits,dur,bitrate:Math.trunc(size*8/dur/1000),codecStart:0,mime:'audio/wav',
        embedded:false,title:'',artist:'',album:'',genre:'',year:'',trackNumber:0,gain:0,peak:0,lyrics:''};
    }
    if (end>head.length) return null;
    if (id==='fmt ' && !fmt) {
      fmt=pcmFormat(head.subarray(start,end));
      if (!fmt) return null;
    } else if (id==='fact' && fmt && frames===undefined && length===4) {
      frames=head.readUInt32LE(start);
    } else if (id!=='JUNK' && id!=='PAD ') return null;
  }
  return null;
}

async function probeWave(file,signal) {
  signal?.throwIfAborted();
  const fd=await fs.open(file,'r');
  try {
    const data=Buffer.allocUnsafe(4096);
    const {bytesRead}=await fd.read(data,0,data.length,0);
    if (bytesRead<44 || data.toString('latin1',0,4)!=='RIFF') return null;
    const {size}=await fd.stat();
    signal?.throwIfAborted();
    return waveInfo(data.subarray(0,bytesRead),size);
  } finally { await fd.close(); }
}

module.exports={waveInfo,probeWave};
