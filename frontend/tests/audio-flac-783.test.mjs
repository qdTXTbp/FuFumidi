import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectFlac} from '../src/core/media-library/flac-frames.js';

// 300 ms digitally generated silence, 48 kHz mono 16-bit, no tags.
// The last packet contains just 64 samples.
const silent=Buffer.from(
  '664c6143800000220400040000000b00000c0bb800f00000384054a0397ad63b7b1272f5ac87fa2ddde1'+
  'fff8aa0800ed0000002499fff8aa0801ea00000048e1fff8aa0802e3000000fc69fff8aa0803e40000009011'+
  'fff8aa0804f1000000157cfff8aa0805f60000007904fff8aa0806ff000000cd8cfff8aa0807f8000000a1f4'+
  'fff8aa0808d50000004753fff8aa0809d20000002b2bfff8aa080adb0000009fa3fff8aa080bdc000000f3db'+
  'fff8aa080cc900000076b6fff8aa080dce0000001acefff86a080e3f4c0000001e11','hex');
function fixture(){
  const signal=new AbortController(),records=[],reads=[];
  let closed=0;
  const api={
    EncodedAudioChunk:class {constructor(chunk){Object.assign(this,chunk);}},
    AudioDecoder:class {
      static isConfigSupported(config){
        assert.equal(config.description.length,42);
        assert.equal(config.description[4],128);
        return {supported:true};
      }
      constructor(opts){this.opts=opts;}
      configure(){}
      decode({type,data,timestamp}){
        assert.equal(type,'key');
        records.push(data[4]);
        this.opts.output({timestamp,numberOfChannels:1,sampleRate:48000,
          numberOfFrames:data[4]===14?64:1024,copyTo(to,{frameCount}){
            assert.equal(to.length,frameCount);to.fill(0);
          },close(){}});
      }
      flush(){}
      close(){closed++;this.state='closed';}
    },
  };
  const ctx={createBuffer:(_,n)=>({length:n,getChannelData:()=>new Float32Array(n)})};
  const open=(src=silent,hz=48000)=>inspectFlac('local',{size:src.length,channels:1},hz,signal.signal,
    async(_,start,count)=>{reads.push([start,count]);return src.subarray(start,start+count);},api);
  return {signal,api,open,records,reads,ctx,get closed(){return closed;}};
}
test('small real fixed-frame stream, exact last sample and discontiguous seeks',async()=>{
  const f=fixture(),item=await f.open();
  assert.equal(item.fmt.frames,14400);
  await item.decodeBlock(f.ctx,14399,1,f.signal.signal);
  await item.decodeBlock(f.ctx,1023,2,f.signal.signal);
  assert.deepEqual(f.records,[14,0,1]);assert.equal(f.closed,2);
  assert(f.reads.every(([,count])=>count<=256*1024));
});
test('embedded artwork is skipped, never copied into the decoder configuration',async()=>{
  const f=fixture();
  const block=Buffer.alloc(1024*1024+4);block[0]=134;block[1]=16;
  const copy=Buffer.concat([silent.subarray(0,42),block,silent.subarray(42)]);copy[4]=0;
  assert.ok(await f.open(copy));
  assert.deepEqual(f.reads,[[0,42],[42,4],[42+block.length,silent.length-42]]);
});
test('unsupported clocks, missing hardware APIs and malformed metadata decline the direct path',async()=>{
  const f=fixture();
  assert.equal(await f.open(silent,44100),null);
  for(const byte of [0,7,8,18]){
    const broken=Buffer.from(silent);broken[byte]^=1;
    assert.equal(await f.open(broken),null);
  }
  f.api.AudioDecoder=null;
  assert.equal(await f.open(),null);
});
test('bad frame CRCs, truncation, and cancelled reads release the decoder before playback',async()=>{
  const f=fixture();
  for(const byte of [20,42,47,49]){
    const broken=Buffer.from(silent);broken[byte]^=1;
    await assert.rejects(f.open(broken),/FLAC_FRAME/);
  }
  const cut=await f.open(silent.subarray(0,silent.length-1));
  await assert.rejects(cut.decodeBlock(f.ctx,14336,64,f.signal.signal),/FLAC_FRAME/);
  assert.equal(f.closed,1);
  const item=await f.open();
  f.signal.abort();
  await assert.rejects(item.decodeBlock(f.ctx,0,1,f.signal.signal),{name:'AbortError'});
  assert.equal(f.records.length,0);
});
