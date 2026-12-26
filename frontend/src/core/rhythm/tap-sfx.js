// The local tap is a one-shot UI preference. Never embed it in a chart,
// dispatch it to another machine or re-pitch it as an instrument sample.
export const TAP_MAX_BYTES=2*1024*1024;
export const TAP_MAX_SECONDS=3;
export const TAP_EXTENSIONS='.wav,.ogg,.mp3';

function isAudio(data){
  const signature=(at,str)=>[...str].every((c,j)=>data[at+j]===c.charCodeAt(0));
  if(signature(0,'RIFF')&&signature(8,'WAVE'))return true;
  if(signature(0,'OggS')){
    const start=27+data[26];
    return signature(start,'OpusHead')||signature(start,'\x01vorbis');
  }
  return signature(0,'ID3')||data[0]===255&&(data[1]&0xe6)===0xe2;
}

export async function readTapFile(file){
  if(!file||!/\.(?:wav|ogg|mp3)$/i.test(file.name)||!file.size)throw Error('tapFormat');
  if(file.size>TAP_MAX_BYTES)throw Error('tapSize');
  return {name:file.name.slice(-150),bytes:new Uint8Array(await file.arrayBuffer())};
}

export async function decodeTap(ctx,bytes){
  if(!(bytes instanceof Uint8Array)||!bytes.length||!isAudio(bytes))throw Error('tapFormat');
  if(bytes.byteLength>TAP_MAX_BYTES)throw Error('tapSize');
  // The decoder can detach its argument. Persistence and future games still
  // need the original bytes, which may be a slice of a larger buffer.
  let source;
  try{source=await ctx.decodeAudioData(new Uint8Array(bytes).buffer);}
  catch{throw Error('tapFormat');}
  if(!source.length||source.numberOfChannels>2)throw Error('tapFormat');
  if(source.duration>TAP_MAX_SECONDS)throw Error('tapDuration');

  // Remove codec padding and leading silence from the playback copy only.
  // Use the same crop and gain on both channels to preserve the stereo image.
  const channels=Array.from({length:source.numberOfChannels},(_,i)=>source.getChannelData(i));
  let peak=0;
  for(const ch of channels)for(const sample of ch)peak=Math.max(peak,Math.abs(sample));
  if(!Number.isFinite(peak)||peak<1e-5)throw Error('tapSilent');
  const edge=peak*.02,rate=source.sampleRate;
  let start=source.length;
  for(const ch of channels){
    for(let i=0;i<start;i++)if(Math.abs(ch[i])>edge){start=i;break;}
  }
  start=Math.max(0,start-Math.floor(rate*.0005));
  const length=source.length-start,buffer=ctx.createBuffer(channels.length,length,rate);
  const gain=Math.min(2,.8/peak);
  for(const [c,ch] of channels.entries()){
    const out=buffer.getChannelData(c);
    for(let i=0;i<length;i++){
      const ramp=Math.min(1,i/(rate*.0004),(length-1-i)/(rate*.006));
      out[i]=ch[i+start]*gain*ramp;
    }
  }
  return buffer;
}
