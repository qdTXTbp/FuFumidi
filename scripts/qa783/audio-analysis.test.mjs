// Optional end-to-end matrix uses the same FU_AUDIO_FIXTURES and
// FU_AUDIO_FFMPEG as audio-local.test.mjs. No music, network or writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {analyzeAudio,analyzeFrames} from '../../main/audio-analysis.js';
import {inspect,createAudioProbe,fingerprint} from '../../main/audio-probe.js';

const rate=48000;
// A real local path exercises the production identity checks. The in-memory
// decoder below deliberately replaces its contents with synthetic test signals.
const stubRow={path:fileURLToPath(new URL('../../frontend/src/assets/sfx/fu-click.wav',import.meta.url))};
const near=(a,b,tolerance=1e-6)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=tolerance,a+' vs '+b);
function signal(duration,generate) {
  const pcm=Buffer.alloc(Math.round(duration*rate)*8);
  for(let i=0;i<pcm.length/8;i++){
    const [left,right]=generate(i,i/rate);
    pcm.writeFloatLE(left,i*8);
    pcm.writeFloatLE(right,i*8+4);
  }
  return pcm;
}
function chunks(pcm) {
  return async(_,args,{onData})=>{
    assert.equal(args.at(-1),'pipe:1');
    for(let offset=0;offset<pcm.length;offset+=14041)onData(pcm.subarray(offset,offset+14041));
  };
}

test('reject invalid paths, stale identities, malformed clips, unsupported seek and oversized requests',async()=>{
  const ffmpeg=()=>assert.fail('decoder must not run');
  for(const file of [null,'../bad.wav','https://invalid.example/1.wav','//host/file.wav','file:///x.wav',stubRow.path+'.m3u8']){
    await assert.rejects(analyzeAudio({path:file},{ffmpeg}),/AUDIO_PATH/);
  }
  for(const range of [{startSec:-1},{startSec:2,endSec:1},{dur:3,endSec:4},{duration:0},{startSec:Infinity}]){
    await assert.rejects(analyzeAudio({...stubRow,...range},{ffmpeg}),/AUDIO_CUE/);
  }
  for(const bad of [{duration:0},{duration:11},{fps:0},{fps:121},{fps:NaN},{startSec:-2},{startSec:Infinity}]){
    await assert.rejects(analyzeFrames(stubRow,{ffmpeg,...bad}),/AUDIO_RANGE/);
  }
  await assert.rejects(analyzeFrames({...stubRow,startSec:1,endSec:2},{ffmpeg,startSec:1}),/AUDIO_RANGE/);
  await assert.rejects(analyzeAudio({...stubRow,size:1},{ffmpeg}),/AUDIO_CHANGED/);
  await assert.rejects(analyzeAudio(stubRow,{ffmpeg:'relative.exe'}),/AUDIO_FFMPEG/);
  const api=createAudioProbe({ffmpeg:'unused'});
  for(const seekSec of [-1,Infinity,'0.5',1e30]){
    await assert.rejects(api.processAudio(stubRow.path,[],{seekSec}),/AUDIO_SEEK/);
  }
});

test('streaming PCM crosses byte boundaries and still preserves extrema, transients and progress',async()=>{
  const starts=[0.143,0.619,0.712,1.517,1.929];
  const input=signal(2,(_,t)=>{
    const dt=t-starts.findLast(start=>start<=t);
    const amp=dt<0.025?Math.sin(2*Math.PI*1000*dt)*0.8:0;
    return [amp,-amp];
  });
  const progress=[];
  // Simulate a wildly underestimated VBR header. PCM still controls duration.
  const a=await analyzeAudio({...stubRow,duration:0.01},{ffmpeg:chunks(input),onProgress:t=>progress.push(t)});
  assert.deepEqual(Object.keys(a).sort(),['duration','onsets','peaks']);
  near(a.duration,2);
  assert.ok(a.peaks.length>100 && a.peaks.length<=4096);
  near(Math.max(...a.peaks.map(pair=>pair[1])),0.8);
  near(Math.min(...a.peaks.map(pair=>pair[0])),-0.8);
  assert.equal(a.onsets.length,starts.length);
  starts.forEach((t,i)=>near(a.onsets[i],t,0.005));
  assert.equal(progress[0],0);assert.equal(progress.at(-1),1);
  assert.ok(progress.every((v,i)=>i===0 || v>progress[i-1]));
});

test('silence, sustained antiphase stereo tone and logarithmic bands preserve real signal levels',async()=>{
  const silent=await analyzeFrames(stubRow,{ffmpeg:chunks(Buffer.alloc(rate*8)),fps:24,duration:1});
  assert.equal(silent.length,24);
  assert.ok(silent.every(f=>f.rms===0 && f.beat===0 && !f.bands.some(Boolean)));
  const tone=signal(1,(_,t)=>{
    const v=0.5*Math.cos(2*Math.PI*1500*t);
    return [v,-v];
  });
  const frames=await analyzeFrames(stubRow,{ffmpeg:chunks(tone),fps:60,duration:1});
  const frame=frames[30];
  near(frame.time,0.5);
  near(frame.rms,0.5/Math.SQRT2);
  assert.ok(frame.left instanceof Float32Array && frame.right instanceof Float32Array && frame.bands instanceof Float32Array);
  assert.equal(frame.left.length,256);assert.equal(frame.right.length,256);assert.equal(frame.bands.length,64);
  near(frame.left[128],0.5);near(frame.right[128],-0.5);
  assert.ok(frame.bands.every(x=>x>=0 && x<=1));
  const band=Math.floor(64*Math.log(1500/40)/Math.log(400));
  near(frame.bands[band],1+Math.log10(0.5)/4);
  assert.equal(frame.bands[band],Math.max(...frame.bands));
  assert.ok(frames.every(f=>f.beat===0));
});

test('only stable measured intervals can trigger beat feedback, with no pulses during subsequent rest',async()=>{
  const input=signal(3,(i,t)=>{
    const active=i>=4800 && i<102000 && (i-4800)%19200<960;
    return [active?0.5*Math.sin(2*Math.PI*880*t):0,0];
  });
  const frames=await analyzeFrames(stubRow,{ffmpeg:chunks(input),fps:50,duration:3});
  assert.ok(frames.filter(f=>f.time<1.7).every(f=>f.beat===0));
  assert.ok(frames[86].beat>0.5 && frames[86].beat<1);
  assert.ok(frames[87].beat<frames[86].beat);
  assert.ok(frames.filter(f=>f.time>=2.4).every(f=>f.beat===0));
});

test('abort during decoding or FFT and reject incomplete or non-finite PCM',async()=>{
  const stopped=new AbortController();stopped.abort();
  await assert.rejects(analyzeAudio(stubRow,{signal:stopped.signal}),{name:'AbortError'});
  for(const fn of [analyzeAudio,analyzeFrames]){
    const controller=new AbortController();
    await assert.rejects(fn({...stubRow,duration:1},{
      ffmpeg:chunks(Buffer.alloc(rate*8)),signal:controller.signal,
      onProgress:p=>{if(p>=(fn===analyzeAudio?0.1:0.4))controller.abort();},
    }),{name:'AbortError'});
  }
  for(const b of [Buffer.alloc(0),Buffer.alloc(23)]){
    await assert.rejects(analyzeAudio(stubRow,{ffmpeg:chunks(b)}),/AUDIO_INCOMPLETE/);
  }
  const invalid=Buffer.alloc(8);invalid.writeFloatLE(NaN);
  await assert.rejects(analyzeAudio(stubRow,{ffmpeg:chunks(invalid)}),/AUDIO_INVALID/);
  await assert.rejects(analyzeAudio({...stubRow,endSec:0.001},{ffmpeg:chunks(Buffer.alloc(1024))}),/AUDIO_LIMIT/);
});

const {FU_AUDIO_FIXTURES:folder,FU_AUDIO_FFMPEG:exe}=process.env;
if(folder && exe){
  const ffmpeg=createAudioProbe({ffmpeg:exe});
  const data=JSON.parse(await readFile(path.resolve(folder,'manifest.json'),'utf8'));
  async function source(file) {
    const st=await inspect(path.resolve(folder,file));
    return {...st,...await ffmpeg.probe(st.path)};
  }
  test('actual PCM pulses, partial CUE tracks, input seek, cancellation and unchanged file',async()=>{
    const row=await source('pair/pulse.wav');
    const expected=data.source.onsetsMs.map(x=>x/1000);
    const all=await analyzeAudio(row,{ffmpeg:exe});
    near(all.duration,12);
    assert.equal(all.onsets.length,expected.length);
    expected.forEach((t,i)=>near(t,all.onsets[i],0.005));
    for(const [startSec,endSec] of [[0,4.2],[4.2,8.2],[8.2,undefined]]){
      const slice={...row,startSec,endSec};
      const part=await analyzeAudio(slice,{ffmpeg:ffmpeg.processAudio});
      near(part.duration,(endSec??12)-startSec);
      assert.deepEqual(part.onsets.map(t=>Math.round((t+startSec)*rate)),
        all.onsets.filter(t=>t>=startSec && t<(endSec??12)).map(t=>Math.round(t*rate)));
      const frames=await analyzeFrames(slice,{ffmpeg,startSec:0.01,duration:5,fps:60});
      assert.equal(frames.length,Math.ceil((part.duration-0.01)*60-1e-9));
      near(frames[0].time,0.01);
      assert.ok(frames.every(x=>x.time<part.duration && x.beat===0));
    }
    const controller=new AbortController();
    await assert.rejects(analyzeAudio(row,{ffmpeg,signal:controller.signal,
      onProgress:p=>{if(p>0)controller.abort();}}),{name:'AbortError'});
    assert.equal(await fingerprint(row.path),data.media.find(r=>r.file==='pair/pulse.wav').sha256);
  });

  test('decoder matrix matches measured attacks and overlapping PCM/FFT frames on independent seeks',async t=>{
    let tested=0,maxError=0;
    for(const item of data.media.filter(r=>r.decoderOnsetsMs?.length===data.source.onsetsMs.length)){
      const row=await source(item.file);
      const a=await analyzeAudio(row,{ffmpeg});
      assert.equal(a.onsets.length,item.decoderOnsetsMs.length,item.file);
      item.decoderOnsetsMs.forEach((expected,i)=>{
        const error=Math.abs(a.onsets[i]*1000-expected);
        maxError=Math.max(error,maxError);
        assert.ok(error<=5,item.file+' attack '+i+' error '+error+' ms');
      });
      assert.ok(a.peaks.length>0 && a.peaks.length<=4096);
      const whole=await analyzeFrames(row,{ffmpeg,startSec:7.5,duration:2,fps:30});
      const part=await analyzeFrames(row,{ffmpeg,startSec:8,duration:1.5,fps:30});
      assert.equal(part.length,45);
      for(let i=0;i<part.length;i++){
        const x=whole[i+15],y=part[i];
        near(x.time,y.time);near(x.rms,y.rms);near(x.beat,y.beat);
        for(const key of ['left','right','bands']){
          assert.ok(x[key].every((v,j)=>Math.abs(v-y[key][j])<1e-5),item.file+' '+key+' frame '+i);
        }
      }
      tested++;
    }
    assert.ok(tested);
    t.diagnostic(tested+' input files. Maximum onset error '+maxError.toFixed(3)+' ms');
  });
}
