import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {waveInfo,probeWave} from '../../main/audio-wave-info.js';
import {createAudioProbe} from '../../main/audio-probe.js';

function chunk(id,body) {
  const out=Buffer.alloc(8+body.length+(body.length&1));
  out.write(id);out.writeUInt32LE(body.length,4);body.copy(out,8);
  return out;
}
function pcm({bits=16,channels=2,hz=48000,format=1,extra=[],after=[],frames=2400,n=null}={}) {
  const block=channels*bits/8, fmt=Buffer.alloc(format===65534?40:16);
  fmt.writeUInt16LE(format);fmt.writeUInt16LE(channels,2);
  fmt.writeUInt32LE(hz,4);fmt.writeUInt32LE(hz*block,8);
  fmt.writeUInt16LE(block,12);fmt.writeUInt16LE(bits,14);
  if(format===65534) {
    fmt.writeUInt16LE(22,16);fmt.writeUInt16LE(bits,18);fmt.writeUInt32LE(channels===2?3:4,20);
    fmt.write('0100000000001000800000aa00389b71',24,'hex');
  }
  const out=Buffer.concat([Buffer.from('RIFF----WAVE'),chunk('fmt ',fmt),...extra,
    chunk('data',Buffer.alloc(n??frames*block)),...after]);
  out.writeUInt32LE(out.length-8,4);
  return out;
}
const parse=b=>waveInfo(b.subarray(0,4096),b.length);

test('RIFF fast path respects declared integer PCM layout and exact frame count',()=>{
  for(const channels of [1,2])for(const bits of [8,16,24,32])for(const format of [1,65534]) {
    const value=parse(pcm({bits,channels,format,hz:96000,frames:2401,extra:[chunk('JUNK',Buffer.alloc(3))]}));
    assert.equal(value.dur,2401/96000);
    assert.equal(value.channels,channels);
    assert.equal(value.bits,bits);
    assert.equal(value.sampleRate,96000);
    assert.equal(value.codec,bits===8?'pcm_u8':'pcm_s'+bits+'le');
  }
});

test('tagged, non-PCM, ambiguous and malformed containers defer to FFmpeg',()=>{
  for(const tag of ['LIST','ID3 ','id3 ','iXML','bext','cue ','fmt ','data']) {
    for(const pos of ['extra','after'])assert.equal(parse(pcm({[pos]:[chunk(tag,Buffer.from('metadata'))]})),null);
  }
  for(const input of [pcm({format:3}),pcm({format:17}),pcm({channels:6}),pcm({hz:100}),
    pcm({n:15}),pcm({frames:0}),pcm({extra:[chunk('JUNK',Buffer.alloc(8192))]}),
    pcm({extra:[chunk('fact',Buffer.alloc(4))]})])assert.equal(parse(input),null);
  for(const offset of [0,4,8,12,16,20,22,24,28,32,34,36,40,44,60,64]) {
    const changed=pcm({format:65534});
    changed[offset]^=0xff;
    assert.equal(parse(changed),null,'mutated header at '+offset);
  }
  const compressed=pcm();
  compressed.writeUInt32BE(0x7ffe8001,44);
  assert.equal(parse(compressed),null);
  const valid=pcm();
  for(let stop=0;stop<48;stop++)assert.equal(waveInfo(valid.subarray(0,stop),valid.length),null);
  assert.equal(waveInfo(valid,valid.length+1),null);
});

test('container comes from signature, not extension. Cancellable without FFmpeg',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pcm-fast-'));
  const source=path.join(dir,'辨识.mp3');
  t.after(async()=>{await fs.unlink(source);await fs.rmdir(dir);});
  const wave=pcm();
  await fs.writeFile(source,wave,{flag:'wx'});
  const api=createAudioProbe({resolvePython(){throw Error('fallback');}});
  assert.equal((await api.probe(source)).container,'wav');
  await assert.rejects(probeWave(source,AbortSignal.abort()),{name:'AbortError'});
  assert.deepEqual(await fs.readFile(source),wave);
  await fs.writeFile(source,pcm({after:[chunk('LIST',Buffer.from('INFO'))]}));
  await assert.rejects(api.probe(source),/fallback/);
});
