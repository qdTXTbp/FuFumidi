// Input is a scoped, range-readable local file. Only fixed-block FLAC with
// known boundaries is eligible; everything else remains on the native player.
// RFC 9639 §§8–9, https://www.w3.org/TR/webcodecs-flac-codec-registration/
const WINDOW=256*1024, MAX_FRAMES=128, MAX_MARKS=128;
const rates=[0,88200,176400,192000,8000,16000,22050,24000,32000,44100,48000,96000];
const widths=[0,8,12,0,16,20,24,32];
const be16=(b,p)=>(b[p]<<8)|b[p+1];
const be24=(b,p)=>(b[p]<<16)|be16(b,p+1);
const invalid=()=>{throw Error('FLAC_FRAME');};

function table(bits,poly) {
  return Uint16Array.from({length:256},(_,i)=>{
    let v=i<<(bits-8);
    for(let j=0;j<8;j++)v=(v<<1)^(v&(1<<(bits-1))?poly:0);
    return v&((1<<bits)-1);
  });
}
const crc8=table(8,0x07),crc16=table(16,0x8005);
function intact(b,start,end) {
  let crc=0;
  for(let p=start;p<end;p++)crc=((crc<<8)&65535)^crc16[(crc>>8)^b[p]];
  return !crc;
}

// Verify frame number and header CRC before trusting any seek result. Reject
// non-canonical numbers and channel, sample size, or clock changes.
function header(b,start,fmt) {
  if(b[start]!==255||b[start+1]!==248||start+6>b.length)return -1;
  const size=b[start+2]>>4,rate=b[start+2]&15,assignment=b[start+3]>>4,bits=b[start+3]>>1&7;
  if(!size||rate===15||assignment>10||b[start+3]&1||
    (assignment<8?assignment+1:2)!==fmt.channels||bits&&widths[bits]!==fmt.bits)return -1;
  let p=start+4,number=b[p++];
  if(number>=128) {
    let digits=0;
    while(number&(128>>digits))digits++;
    if(digits<2||digits>6)return -1;
    number&=127>>digits;
    for(let i=1;i<digits;i++) {
      if((b[p]&192)!==128)return -1;
      number=number*64+(b[p++]&63);
    }
    if(number<2**(digits===2?7:5*digits-4))return -1;
  }
  if(number*fmt.block>=fmt.frames)return -1;
  let count=size===1?192:size<6?144<<size:1<<size;
  if(size===6)count=b[p++]+1;
  if(size===7){count=be16(b,p)+1;p+=2;}
  if(count!==Math.min(fmt.block,fmt.frames-number*fmt.block))return -1;
  let hz=rate?rates[rate]:fmt.hz;
  if(rate===12)hz=b[p++]*1000;
  if(rate===13||rate===14){hz=be16(b,p)*(rate===13?1:10);p+=2;}
  if(hz!==fmt.hz || p>=b.length)return -1;
  let crc=0;
  for(let k=start;k<p;k++)crc=crc8[crc^b[k]];
  return crc===b[p]?number:-1;
}

async function metadata(url,row,rate,signal,read) {
  const bytes=await read(url,0,42,signal);
  if(bytes.length!==42 || bytes[0]!==102 || bytes[1]!==76 || bytes[2]!==97 || bytes[3]!==67 ||
    (bytes[4]&127)!==0 || be24(bytes,5)!==34)return null;
  const block=be16(bytes,8),max=be24(bytes,15),hz=be24(bytes,18)>>>4;
  const bits=((bytes[20]&1)<<4)+(bytes[21]>>4)+1,channels=((bytes[20]>>1)&7)+1;
  const frames=(bytes[21]&15)*4294967296 + new DataView(bytes.buffer,bytes.byteOffset,42).getUint32(22);
  if(block!==be16(bytes,10)||block<256||block>32768||hz!==rate||hz<8000||hz>192000||
    channels>2||channels!==row.channels||![16,24,32].includes(bits)||frames<hz/4||
    Math.ceil(hz/2/block)+1>MAX_FRAMES||max>WINDOW-32)return null;
  // Skip artwork, comments and padding without pulling them into JS memory.
  let last=!!(bytes[4]&128),begin=42;
  for(let n=0;!last;n++) {
    if(n>=128||begin+4>row.size)return null;
    const tag=await read(url,begin,4,signal);
    if(tag.length!==4||!(tag[0]&127)||(tag[0]&127)===127)return null;
    last=!!(tag[0]&128);
    begin+=4+be24(tag,1);
  }
  if(begin+8>row.size)return null;
  const description=Uint8Array.from(bytes);
  description[4]=128;
  return {hz,bits,channels,frames,begin,block,max:max||Math.min(WINDOW-32,block*channels*(1+bits/8)+1024),description};
}

// One compressed read window plus a small offset cache per queued track.
// Seek by byte bisection when the target block is not in our cache.
function frameReader(url,size,fmt,read) {
  const marks=new Map();
  let start=-1,cache;
  function mark(index,at) {
    if(marks.size>=MAX_MARKS)marks.delete(marks.keys().next().value);
    marks.set(index,at);
  }
  async function locate(index,signal) {
    if(index===0)return fmt.begin;
    if(marks.has(index))return marks.get(index);
    let low=fmt.begin,high=size;
    for(const [number,at] of marks) {
      if(number<index)low=Math.max(low,at+1);
      if(number>index)high=Math.min(high,at);
    }
    for(let i=0;i<54 && low<high;i++) {
      const mid=low+Math.floor((high-low-1)/2);
      const bytes=await read(url,mid,Math.min(fmt.max+20,size-mid),signal);
      let found=-1,k=0;
      for(;k<bytes.length;k++)if(bytes[k]===255&&(found=header(bytes,k,fmt))>=0)break;
      if(found===index)return mid+k;
      if(found<0||found>index)high=mid;
      else low=mid+k+1;
    }
    invalid();
  }
  return async(index,signal)=>{
    signal.throwIfAborted();
    const at=await locate(index,signal);
    const need=Math.min(size-at,fmt.max+20);
    if(!cache||at<start||at+need>start+cache.length) {
      const bytes=await read(url,at,Math.min(WINDOW,size-at),signal);
      signal.throwIfAborted();
      start=at;cache=bytes;
    }
    const local=at-start;
    if(header(cache,local,fmt)!==index)invalid();
    let end=size-start;
    if((index+1)*fmt.block<fmt.frames) {
      end=local+8;
      const limit=Math.min(cache.length-1,local+fmt.max);
      while(end<=limit&&(cache[end]!==255||header(cache,end,fmt)!==index+1))end++;
      if(end>limit)invalid();
    }
    if(end>cache.length||end-local>fmt.max||!intact(cache,local,end))invalid();
    mark(index,at);
    if(end+start<size)mark(index+1,start+end);
    return cache.subarray(local,end);
  };
}

// Give the decoder exactly one FLAC frame per chunk. Build at most one
// half-second PCM block and crop the edge packets at exact sample indices.
async function decode(ctx,fmt,packet,config,api,n,length,signal) {
  if(!Number.isSafeInteger(n)||n<0||!Number.isSafeInteger(length)||length<1||
    n+length>fmt.frames||length>Math.ceil(fmt.hz/2))invalid();
  const buffer=ctx.createBuffer(fmt.channels,length,fmt.hz);
  const first=Math.floor(n/fmt.block),last=Math.floor((n+length-1)/fmt.block);
  let expected=first,written=0,failure;
  function output(data) {
    try {
      const sample=expected*fmt.block;
      if(data.numberOfFrames!==Math.min(fmt.block,fmt.frames-sample)||data.sampleRate!==fmt.hz||
        data.numberOfChannels!==fmt.channels||Math.abs(data.timestamp-Math.round(sample*1e6/fmt.hz))>1)invalid();
      const offset=Math.max(0,n-sample),count=Math.min(data.numberOfFrames-offset,length-written);
      if(count<=0)invalid();
      for(let c=0;c<fmt.channels;c++){
        const target=buffer.getChannelData(c).subarray(written,written+count);
        data.copyTo(target,{planeIndex:c,format:'f32-planar',frameOffset:offset,frameCount:count});
      }
      written+=count;expected++;
    } catch(e){failure=e;}
    finally {data.close();}
  }
  signal.throwIfAborted();
  const decoder=new api.AudioDecoder({output,error:e=>{failure=e;}});
  function close(){if(decoder.state!=='closed')decoder.close();}
  signal.addEventListener('abort',close,{once:true});
  const deadline=setTimeout(close,3000);
  try {
    decoder.configure(config);
    for(let i=first;i<=last;i++) {
      const data=await packet(i,signal);
      signal.throwIfAborted();
      if(failure)throw failure;
      const timestamp=Math.round(i*fmt.block*1e6/fmt.hz);
      decoder.decode(new api.EncodedAudioChunk({type:'key',timestamp,data}));
    }
    await decoder.flush();
    signal.throwIfAborted();
    if(failure)throw failure;
    if(expected!==last+1||written!==length)invalid();
    return buffer;
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort',close);
    close();
  }
}

export async function inspectFlac(url,row,rate,signal,read,api=globalThis) {
  if(!api.AudioDecoder?.isConfigSupported||!api.EncodedAudioChunk||
    !Number.isSafeInteger(row.size)||row.size<50)return null;
  const fmt=await metadata(url,row,rate,signal,read);
  if(!fmt)return null;
  const config={codec:'flac',numberOfChannels:fmt.channels,sampleRate:rate,description:fmt.description};
  if(!(await api.AudioDecoder.isConfigSupported(config)).supported)return null;
  signal.throwIfAborted();
  const packet=frameReader(url,row.size,fmt,read);
  await packet(0,signal);
  return {url,row,fmt,
    decodeBlock:(ctx,n,length,token)=>decode(ctx,fmt,packet,config,api,n,length,token)};
}
