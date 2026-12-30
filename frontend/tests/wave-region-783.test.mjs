import test from 'node:test';
import assert from 'node:assert/strict';
import { regionPreview, coverDropPath, dialoguePeaks } from '../src/core/wave_region.js';
const interval=Object.freeze({start:3,end:4});
test('loop edges stop at zero, end and the other edge without inversion',()=>{
  assert.deepEqual(regionPreview(10,interval,'start',2.9,-9),{range:{start:0,end:4}});
  assert.deepEqual(regionPreview(10,interval,'end',4.1,1),{range:{start:3,end:3.1}});
  assert.deepEqual(regionPreview(10,interval,'end',4,15),{range:{start:3,end:10}});
  assert.deepEqual(regionPreview(10,interval,'start',3,4),{range:{start:3.9,end:4}});
  assert.equal(regionPreview(0,interval,'move',0,1),null);
  assert.equal(regionPreview(10,{start:4,end:3},'move',0,1),null);
  assert.equal(regionPreview(10,interval,'end',0,NaN),null);
});
test('a moved selection keeps duration and rejects stale or unavailable ranges',()=>{
  assert.deepEqual(regionPreview(10,interval,'move',3.7,6.13),{range:{start:5.43,end:6.43}});
  assert.deepEqual(regionPreview(10,interval,'move',3.7,12),{range:{start:9,end:10}});
  assert.deepEqual(regionPreview(10,interval,'move',3.7,-7),{range:{start:0,end:1}});
  assert.equal(regionPreview(2,interval,'move',.5,1),null);
});
test('grabbing either edge of the playhead preserves its offset, while timebar clicks are absolute',()=>{
  assert.deepEqual(regionPreview(10,null,'seek',4.2,4.2,.2),{seek:4});
  assert.deepEqual(regionPreview(10,null,'seek',3.8,5,-.2),{seek:5.2});
  assert.deepEqual(regionPreview(10,null,'seek',3.8,5),{seek:5});
  assert.deepEqual(regionPreview(10,null,'seek',4.2,0,.2),{seek:0});
  assert.equal(regionPreview(10,null,'seek',4.2,5,NaN),null);
});
test('backwards drawing, taps, and playhead seek resolve in local seconds',()=>{
  assert.deepEqual(regionPreview(10,null,'new',4,2),{range:{start:2,end:4}});
  assert.deepEqual(regionPreview(10,null,'new',2,2.05),{seek:2.05});
  assert.deepEqual(regionPreview(10,interval,'seek',.1,12),{seek:10});
});
test('drop requires exactly one real local audio path from preload',()=>{
  const f={name:'声部.WAV',size:3};
  const good='E:\\项目\\声部.WAV';
  assert.equal(coverDropPath([f],file=>file===f?good:''),good);
  assert.equal(coverDropPath([f,f],()=>good),'');
  assert.equal(coverDropPath([{...f,size:0}],()=>good),'');
  assert.equal(coverDropPath([f],null),'');
  for(const path of ['file:///D:/声部.WAV','../声部.WAV','E:/../声部.WAV','\\\\srv\\x\\声部.WAV','E:/a:stream/声部.WAV','E:/file.mp3'])
    assert.equal(coverDropPath([f],()=>path),'');
  assert.equal(coverDropPath([{name:'fake.pth',size:4}],()=>'E:/fake.pth'),'');
});

function wav({format=1,bits=16,channels=1,values=[0,32767,-32768,0],junk=0}={}) {
  const stride=bits/8,size=values.length*stride;
  const meta=junk?8+junk+(junk%2):0;
  const b=Buffer.alloc(44+meta+size);
  b.write('RIFF'); b.writeUInt32LE(b.length-8,4); b.write('WAVEfmt ',8); b.writeUInt32LE(16,16);
  b.writeUInt16LE(format,20); b.writeUInt16LE(channels,22); b.writeUInt32LE(44100,24);
  b.writeUInt16LE(bits,34);
  if(junk){b.write('LIST',36);b.writeUInt32LE(junk,40);}
  b.write('data',36+meta);b.writeUInt32LE(size,40+meta);
  values.forEach((v,i)=>{
    const at=44+meta+i*stride;
    if(format===3)b.writeFloatLE(v,at);
    else if(bits===8)b.writeUInt8(v,at);
    else b.writeIntLE(v,at,stride);
  });
  return b;
}
test('bounded, real PCM preview handles metadata, stereo, non-zero byte offsets and signed samples',()=>{
  const bytes=wav({junk:7,channels:2});
  const sliced=Buffer.concat([Buffer.alloc(3),bytes]).subarray(3);
  const info=dialoguePeaks(sliced);
  assert.equal(info.duration,2/44100);
  assert.deepEqual(info.peaks,[32767/32768,1]);
  for (const bits of [16,24,32]) {
    const preview=dialoguePeaks(wav({bits,values:[0,2**(bits-2),-(2**(bits-1)),0]}),2);
    assert.deepEqual(preview.peaks,[.5,1]);
  }
  assert.deepEqual(dialoguePeaks(wav({bits:8,values:[128,0,64,128]}),2).peaks,[1,.5]);
  assert.deepEqual(dialoguePeaks(wav({bits:32,format:3,values:[NaN,Infinity,.45,-.5]}),2).peaks,[0,.5]);
});
test('bad or truncated waveforms produce no peaks and a long take stays bounded',()=>{
  assert.equal(dialoguePeaks(wav().subarray(0,-1)),null);
  assert.equal(dialoguePeaks(wav({format:4})),null);
  assert.equal(dialoguePeaks(wav({channels:3})),null);
  const invalid=wav();invalid.writeUInt32LE(0xffffffff,40);
  assert.equal(dialoguePeaks(invalid),null);
  assert.equal(dialoguePeaks(wav({values:new Array(5000).fill(1)}),100000).peaks.length,1024);
});
