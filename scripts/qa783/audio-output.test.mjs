// Isolated Web Audio scheduling and sample tests. No app, system volume or drivers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import {fadePlan,playbackGain,sinkController,stereoBalance,createOutput} from '../../frontend/src/core/media-library/output.js';
import {waveInfo,pcmBuffer,pcmEligible,createPcmDeck,inspectPcm,readRange} from '../../frontend/src/core/media-library/gapless.js';
import {createMediaService} from '../../main/audio-media.js';

function fakeContext(hz=48000) {
  const nodes=[],starts=[];
  const node=type=>{
    const n={type,links:new Set(),connect(dst){this.links.add(dst);return dst;},disconnect(dst){if(dst)this.links.delete(dst);else this.links.clear();},
      gain:{value:1,events:[],setValueAtTime(value,at){this.value=value;this.events.push([value,at]);},
        cancelScheduledValues(){this.events=[];},linearRampToValueAtTime(value,at){this.events.push([value,at]);},
        setTargetAtTime(value){this.value=value;}}};
    nodes.push(n);
    return n;
  };
  const ctx={nodes,starts,currentTime:0,sampleRate:hz,destination:node('device'),createGain:()=>node('gain'),
    createChannelSplitter:()=>node('split'),createChannelMerger:()=>node('merge'),createMediaElementSource:()=>node('media'),
    createBuffer(channels,frames,rate) {
      const data=Array.from({length:channels},()=>new Float32Array(frames));
      return {data,sampleRate:rate,length:frames,getChannelData:index=>data[index]};
    },
    createBufferSource(){
      return Object.assign(node('source'),{
        start(t) {this.frame=Math.round(t*hz);starts.push(this);},
        stop(){this.stopped=true;},
      });
    },
    async runBlock(){
      const source=starts.find(s=>s.onended && !s.stopped && !s.finished);
      if(!source)return null;
      source.finished=true;
      ctx.currentTime=(source.frame+source.buffer.length)/hz;
      source.onended();
      await tick();
      return source;
    },
  };
  return ctx;
}

test('ReplayGain honors the track gain, does not amplify unknown peaks and never crossfeeds',()=>{
  assert.equal(playbackGain({gain:6,peak:.8},true),1.25);
  assert.equal(playbackGain({gain:6,peak:0},true),1);
  assert.equal(playbackGain({gain:-4.5,peak:.5},true),10**(-4.5/20));
  assert.equal(playbackGain({gain:-4.5,peak:.5},false),1);
  assert.deepEqual(stereoBalance(-1),[1,0]);
  assert.deepEqual(stereoBalance(.25),[.75,1]);
  assert.deepEqual(stereoBalance(0),[1,1]);
});

test('the fade envelope follows seeks and play rate and cannot overlap itself on short media',()=>{
  assert.deepEqual(fadePlan(.5,8,1,1),{gain:.5,rise:.5,fall:6.5,end:7.5});
  assert.deepEqual(fadePlan(7,8,2,1),{gain:.5,rise:0,fall:0,end:.5});
  assert.equal(fadePlan(1,2,1,5).gain,1);
  assert.equal(fadePlan(0,2,1,0).gain,1);
  assert.equal(fadePlan(.5,Infinity,1,1).gain,1);
});

test('output switches between master and direct routes exclusively; mono upmix and cleanup stay local',async()=>{
  const ctx=fakeContext(),master=ctx.createGain();
  const media=Object.assign(new EventTarget(),{paused:true,duration:8,currentTime:.5,playbackRate:1});
  const branch=createOutput({ctx,synth:{master}});
  branch.attach(media);
  await branch.apply({}, {fade:1},.6);
  const fade=ctx.nodes.find(n=>n.links.has(master));
  assert.equal(fade.gain.value,.5);
  media.paused=false;
  media.dispatchEvent(new Event('playing'));
  assert.deepEqual(fade.gain.events,[[.5,0],[1,.5],[1,6.5],[0,7.5]]);
  media.dispatchEvent(new Event('waiting'));
  assert.equal(fade.gain.events.length,1);
  await branch.apply({}, {direct:true},.6);
  const direct=ctx.nodes.find(n=>n.links.has(ctx.destination));
  assert.equal(direct.gain.value,.6);
  assert.deepEqual([...fade.links],[direct]);
  assert.equal(master.gain.value,1);
  await branch.apply({}, {},.6);
  assert.deepEqual([...fade.links],[master]);
  branch.attach(null);branch.attach(media);
  assert.equal(ctx.nodes.filter(n=>n.type==='media').length,1);
  await branch.dispose();
  assert.ok(ctx.nodes.every(n=>n.links.size===0));
});

test('serialize rapid device requests, restore MIDI output, and fall back on denied or unplugged devices',async()=>{
  const events=new EventTarget();
  events.enumerateDevices=async()=>[{kind:'audioinput',deviceId:'usb'}];
  let failed=0,release;
  const calls=[],ctx={sinkId:'old',async setSinkId(id){
    calls.push(id);
    if(id==='broken')throw Error('not permitted');
    if(id==='slow')await new Promise(resolve=>{release=resolve;});
    this.sinkId=id;
  }};
  const sink=sinkController(ctx,events,()=>failed++);
  const first=sink.select('slow');
  await tick();
  const rapid=sink.select('skip');
  const last=sink.select('usb');
  release();
  await Promise.all([first,rapid,last]);
  assert.deepEqual(calls,['slow','usb']);
  events.dispatchEvent(new Event('devicechange'));
  await tick();
  assert.equal(ctx.sinkId,'');
  await sink.select('broken');
  assert.equal(failed,2);
  await sink.restore();
  assert.equal(ctx.sinkId,'old');
  events.dispatchEvent(new Event('devicechange'));
  await tick();
  assert.equal(ctx.sinkId,'old');
});

function fakeWav(hz=48000,frames=hz,channels=2,bits=24) {
  const step=bits*channels/8;
  const header=Buffer.alloc(44);
  header.write('RIFF');header.writeUInt32LE(36+frames*step,4);header.write('WAVEfmt ',8);
  header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(channels,22);
  header.writeUInt32LE(hz,24);header.writeUInt32LE(hz*step,28);header.writeUInt16LE(step,32);
  header.writeUInt16LE(bits,34);header.write('data',36);header.writeUInt32LE(frames*step,40);
  const row={id:'a',codec:'pcm_s24le',mime:'audio/wav',channels,size:44+frames*step,sampleRate:hz};
  return {header,row,url:'a',fmt:waveInfo(header,row.size)};
}
test('only verified native-rate PCM WAV is eligible. Reject unsafe reads and unknown RIFF variants',async()=>{
  const d=fakeWav();
  assert.ok(pcmEligible(d.row,{gapless:true},1,48000));
  assert.ok(!pcmEligible(d.row,{gapless:true},1,44100));
  assert.ok(!pcmEligible(d.row,{gapless:true},1.1,48000));
  assert.ok(!pcmEligible(d.row,{gapless:true,fade:1},1,48000));
  assert.equal(waveInfo(d.header,d.row.size-1),null);
  d.header.writeUInt16LE(7,20);
  assert.equal(waveInfo(d.header,d.row.size),null);
  assert.equal(waveInfo(fakeWav(48000,5000,6).header,500000),null);
  await assert.rejects(readRange('file:///private',0,1),/PCM_RANGE/);
  await assert.rejects(readRange('fufu-media://library/'+'a'.repeat(48),0,1024**2+1),/PCM_RANGE/);
  const raw=pcmBuffer(fakeContext(),d.fmt,Uint8Array.of(0,0,128,255,255,127));
  assert.equal(raw.data[0][0],-1);
  assert.equal(raw.data[1][0],8388607/8388608);
});

function queue(initial,overrides={}) {
  const ctx=fakeContext(),status=[],released=[],ids=[];
  let end=0,target='b',error=null;
  const player=createPcmDeck({ctx,input:ctx.createGain(),initial,
    gain:item=>item.id==='b'?.5:1,
    read:async(_url,_start,length)=>Buffer.alloc(length),
    nextId:()=>target,prepare:async()=>({...initial,url:'b',row:{...initial.row,id:'b'}}),
    release:url=>released.push(url),onStatus:s=>status.push(s),onEnd:()=>end++,
    onAdvance:d=>{ids.push(d.row.id);target=null;},onFail:(_,err)=>{error=err;},...overrides});
  return {ctx,status,ids,released,player,setNext:id=>{target=id;player.update();},get error(){return error;},get ended(){return end;}};
}

test('a one-hour WAV schedules at most three seconds. Seeks, pause and rapid replacement cannot leave a playing source',async()=>{
  const d=fakeWav(48000,48000*3600);
  let maxRead=0;
  const q=queue(d,{read:async(_uri,_at,n)=>{maxRead=Math.max(n,maxRead);return Buffer.alloc(n);}});
  await q.player.play();
  assert.equal(q.player.duration,3600);
  assert.ok(q.ctx.starts.length<=6 && maxRead<=144000);
  const head=q.ctx.starts.slice();
  q.player.currentTime=3599.999;
  await tick();
  assert.ok(head.every(src=>src.stopped));
  assert.ok(q.player.currentTime>=3599.998);
  assert.equal(q.status.at(-1),'armed');
  q.setNext(null);
  assert.deepEqual(q.released,['b']);
  q.player.pause();
  q.player.currentTime=0;
  await q.player.play();
  q.player.dispose();
  assert.ok(q.ctx.starts.every(src=>src.stopped));
  assert.equal(q.error,null);
});

test('aborted read and late next-track responses do not start a stale voice or retain its capability',async()=>{
  let unfreeze;
  const q=queue(fakeWav(),{prepare:()=>new Promise(resolve=>{unfreeze=resolve;})});
  const playing=q.player.play();
  await tick();
  q.player.pause();
  unfreeze({...fakeWav(),url:'late'});
  await playing;
  assert.deepEqual(q.released,['late']);
  assert.ok(q.ctx.starts.every(src=>src.stopped));
  assert.deepEqual(q.ids,[]);
  assert.equal(q.error,null);
  q.player.dispose();
});

test('two equal-rate clips meet on the same integer frame and end exactly once',async()=>{
  const d=fakeWav(48000,288960),q=queue(d);
  await q.player.play();
  while(await q.ctx.runBlock())assert.ok(q.ctx.starts.length<=26);
  const frames=q.ctx.starts;
  let cursor=frames[0].frame;
  for(const src of frames){assert.equal(src.frame,cursor);cursor+=src.buffer.length;}
  assert.equal(cursor-frames[0].frame,577920);
  assert.deepEqual(q.ids,['b']);
  assert.equal(q.ended,1);
  assert.equal(q.error,null);
  assert.ok(q.player.ended);
  q.player.dispose();
});

const source=process.env.FU_AUDIO_FIXTURES;
test('compare every scheduled stereo PCM frame to the original unsplit diagnostic sweep using bounded local ranges',
  {skip:!source},async t=>{
    const manifest=JSON.parse(fs.readFileSync(path.join(source,'manifest.json'),'utf8'));
    assert.equal(manifest.generation,'Local test chirps, no recorded music');
    assert.deepEqual(manifest.gapless.parts,['gapless/01.wav','gapless/02.wav']);
    const grants=createMediaService();
    const read=async(url,offset,length,signal)=>{
      const response=await grants.handle(new Request(url,{headers:{Range:'bytes='+offset+'-'+(offset+length-1)},signal}));
      assert.equal(response.status,206);
      assert.equal(Number(response.headers.get('content-length')),length);
      assert.ok(length<=144000);
      return new Uint8Array(await response.arrayBuffer());
    };
    async function issue(name,id) {
      const p=path.join(source,name),stat=fs.lstatSync(p);
      assert.ok(stat.isFile());
      const row={id,channels:2,size:stat.size,mtimeMs:stat.mtimeMs,path:p,mime:'audio/wav'};
      const uri=grants.issue(7,row);
      return inspectPcm(uri,row,48000,undefined,read);
    }
    try {
      const a=await issue('gapless/01.wav','a'),b=await issue('gapless/02.wav','b');
      const whole=await issue('pair/pulse.wav','reference');
      const q=queue(a,{read,prepare:async()=>b});
      await q.player.play();
      // The fake context provides the exact graph timestamps. Await each
      // asynchronous file refill before advancing the next simulated block.
      for(let i=0;i<28 && !q.ended;i++) {
        assert.ok(await q.ctx.runBlock());
        for(let wait=0;wait<100 && !q.ended && q.ctx.starts.filter(s=>!s.finished).length<4;wait++) {
          if(q.ctx.starts.length===25)break;
          await new Promise(resolve=>setTimeout(resolve,2));
        }
      }
      assert.equal(q.error,null);
      assert.equal(q.ended,1);
      let total=0;
      for(const src of q.ctx.starts) {
        assert.equal(src.frame-q.ctx.starts[0].frame,total);
        const bytes=await read(whole.url,whole.fmt.begin+total*whole.fmt.step,src.buffer.length*whole.fmt.step);
        const expected=pcmBuffer(q.ctx,whole.fmt,bytes);
        assert.ok(src.buffer.data[0].every((v,i)=>v===expected.data[0][i]));
        assert.ok(src.buffer.data[1].every((v,i)=>v===expected.data[1][i]));
        total+=src.buffer.length;
      }
      assert.equal(total,576000);
      t.diagnostic(total+' stereo frames, no dropped, duplicated or altered samples before the output graph');
      q.player.dispose();
    } finally {grants.close(7);}
  });

// Use the real frame reader and scheduler with a separate reference decoder.
// This verifies packet boundaries and samples. Desktop WebCodecs support is
// checked independently via the output dialog and the WebAudio graph.
test('24-bit FLAC sample boundaries and nonsequential seeks match the source PCM', {
  skip:!source || !process.env.FU_AUDIO_FFMPEG,
},async t=>{
  const {spawnSync}=await import('node:child_process');
  const {tmpdir}=await import('node:os');
  const {inspectFlac}=await import('../../frontend/src/core/media-library/flac-frames.js');
  const directory=fs.mkdtempSync(path.join(tmpdir(),'qa-local-flac-'));
  t.after(()=>{
    for(const name of ['a.flac','b.flac'])fs.rmSync(path.join(directory,name),{force:true});
    fs.rmdirSync(directory);
  });
  const manifest=JSON.parse(fs.readFileSync(path.join(source,'manifest.json'),'utf8'));
  assert.equal(manifest.generation,'Local test chirps, no recorded music');
  assert.deepEqual(manifest.gapless.parts,['gapless/01.wav','gapless/02.wav']);
  function run(args,input) {
    const result=spawnSync(process.env.FU_AUDIO_FFMPEG,['-nostdin','-v','error','-threads','1',...args],
      {input,windowsHide:true,maxBuffer:1024*1024,timeout:5000});
    assert.equal(result.status,0,String(result.stderr));
    return result.stdout;
  }
  const api={
    EncodedAudioChunk:class {constructor(init){Object.assign(this,init);}},
    AudioDecoder:class {
      static isConfigSupported(){return {supported:true};}
      constructor({output}){this.output=output;this.packets=[];}
      configure(config){this.config=config;}
      decode(chunk){this.packets.push(chunk);}
      close(){this.state='closed';}
      async flush(){
        const {description,sampleRate,numberOfChannels}=this.config;
        const block=new DataView(description.buffer).getUint16(8);
        const bytes=run(['-f','flac','-i','pipe:0','-f','f32le','pipe:1'],
          Buffer.concat([description,...this.packets.map(p=>p.data)]));
        let base=0;
        for(const {timestamp} of this.packets) {
          const numberOfFrames=Math.min(block,(bytes.length-base)/8);
          this.output({sampleRate,numberOfChannels,numberOfFrames,timestamp,close(){},
            copyTo(to,{frameOffset,frameCount,planeIndex}){
              assert.equal(to.length,frameCount);
              for(let i=0;i<frameCount;i++)to[i]=bytes.readFloatLE(base+8*(i+frameOffset)+planeIndex*4);
            }});
          base+=numberOfFrames*8;
        }
        assert.equal(base,bytes.length);
      }
    },
  };
  const requests=[];
  async function read(file,start,length,signal) {
    signal?.throwIfAborted();
    assert.ok(length>0&&length<=256*1024);
    requests.push(length);
    const fd=fs.openSync(file,'r'),data=Buffer.alloc(length);
    try {assert.equal(fs.readSync(fd,data,0,length,start),length);return data;}
    finally {fs.closeSync(fd);}
  }
  const token=new AbortController();
  async function part(index,id) {
    const file=path.join(directory,id+'.flac');
    run(['-i',path.join(source,manifest.gapless.parts[index]),'-c:a','flac','-frame_size','1024','-n',file]);
    const row={id,size:fs.statSync(file).size,mime:'audio/flac',channels:2,codec:'flac',sampleRate:48000};
    assert.ok(pcmEligible(row,{gapless:true},1,48000));
    assert.ok(!pcmEligible(row,{gapless:true},1,44100));
    const item=await inspectFlac(file,row,48000,token.signal,read,api);
    assert.ok(item);assert.equal(item.fmt.bits,24);
    return item;
  }
  const a=await part(0,'a'),b=await part(1,'b');
  const original=path.join(source,'pair/pulse.wav');
  const wav=waveInfo(await read(original,0,512),fs.statSync(original).size);
  const q=queue(a,{prepare:async()=>b});
  async function compare(block,start) {
    const expected=pcmBuffer(q.ctx,wav,await read(original,wav.begin+start*wav.step,block.length*wav.step));
    for(const [ch,values] of block.data.entries())assert.ok(values.every((v,i)=>v===expected.data[ch][i]));
  }
  for(const pos of [264072,101,160899,a.fmt.frames-7,133333]){
    const length=Math.min(1128,a.fmt.frames-pos);
    await compare(await a.decodeBlock(q.ctx,pos,length,token.signal),pos);
  }
  await q.player.play();
  for(let i=0;i<28&&!q.ended;i++)assert.ok(await q.ctx.runBlock());
  assert.equal(q.error,null);assert.equal(q.ended,1);
  let total=0;
  for(const src of q.ctx.starts){
    assert.equal(src.frame,q.ctx.starts[0].frame+total);
    await compare(src.buffer,total);total+=src.buffer.length;
  }
  assert.equal(total,576000);
  assert.deepEqual(q.ids,['b']);
  q.player.dispose();
  t.diagnostic(total+' stereo frames, 5 seek windows, max range '+Math.max(...requests)+' bytes');
});
