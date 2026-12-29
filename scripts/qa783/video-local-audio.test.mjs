// Optional mux matrix: FU_AUDIO_FIXTURES from qa783, FU_AUDIO_FFMPEG,
// FU_AUDIO_FFPROBE (defaults to ffprobe on PATH). No downloads or app data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import Paths from '../../main/paths.js';
import {localAudioInput} from '../../main/video-local-audio.js';
import {inspect, createAudioProbe, fingerprint} from '../../main/audio-probe.js';
import {registerVideoIpc} from '../../main/video.js';
import {createIndex} from '../../main/audio-library.js';

const {FU_AUDIO_FIXTURES:fixtures, FU_AUDIO_FFMPEG:ffmpeg, FU_AUDIO_FFPROBE:ffprobe = 'ffprobe'} = process.env;
const original = fileURLToPath(new URL('../../frontend/src/assets/sfx/fu-click.wav',import.meta.url));
const fixtureId = 'audio:qa';
const localAudio = {id:fixtureId};
const opts = {localAudio, duration:1, fps:60};
const near = (actual, expected, epsilon) => assert.ok(Math.abs(actual-expected) <= epsilon, actual+' vs '+expected);

function sandbox(t, getAudioLibrary) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'Fu-video-qa-'));
  const previous = Paths.tempDir;
  Paths.tempDir = () => base;
  t.after(() => {
    Paths.tempDir = previous;
    assert.equal(path.dirname(base), path.resolve(os.tmpdir()));
    fs.rmSync(base, {recursive:true, force:true, maxRetries:3});
  });
  const handlers = new Map();
  registerVideoIpc({
    ipcMain:{handle:(name,fn) => handlers.set(name,fn)}, fs, path, getAudioLibrary,
    // Exercise the legacy mux command using the same local test executable.
    async runEngineInline(code) {
      const args=JSON.parse(code.match(/\[ff\] \+ (.+), capture_output=True/)[1]);
      exec(ffmpeg,args);
      return {out:'{"ok":true}'};
    }, parsePyJson:JSON.parse,
  });
  const call = (method,args) => handlers.get('video:export'+method)({},args);
  async function open(bytes=Buffer.alloc(16), container='h264',dimensions={}) {
    const s=await call('Begin',{container,...dimensions});
    assert.ok(s.ok,s.error);
    const write=await call('Write',{id:s.id,data:bytes});
    assert.equal(write.bytes,bytes.length);
    return s.id;
  }
  function empty() {
    assert.deepEqual(fs.readdirSync(path.join(base,'fufumidi-video')),[]);
    assert.deepEqual(fs.readdirSync(base).filter(file=>file.startsWith('.')),[]);
  }
  return {base,call,open,empty};
}

test('audio export rejects paths, mixed sources, unknown IDs, invalid input ranges and stale identities',async()=>{
  const signal=new AbortController().signal;
  const library={source:async id=>id===fixtureId ? {id,path:original,size:1}:null,
    probe:{processAudio:()=>assert.fail('no decode on invalid input')}};
  for (const values of [{audio:new Uint8Array(12)}, {audioOffset:0}, {fps:0}, {duration:NaN}, {duration:-1},
    ...[{path:original},{id:'../x'},{id:'https://example.test/a.mp3'},{id:'unknown'},{rate:4.1},
      {rate:0},{rate:'1'},{startSec:NaN},{startSec:-.01}].map(params=>({localAudio:{...localAudio,...params}}))]) {
    await assert.rejects(localAudioInput(library,{...opts,...values},signal),/AUDIO_(SOURCE|ID|RANGE|MISSING)/);
  }
  await assert.rejects(localAudioInput(library,opts,signal),/AUDIO_CHANGED/);
  await assert.rejects(localAudioInput(null,opts,signal),/AUDIO_UNAVAILABLE/);
});

test('CUE range uses integer samples, exact seek for PCM, compressed audio stays at origin',async()=>{
  const row={...await inspect(original),id:fixtureId,container:'wav',codec:'pcm_s16le',startSec:4.2,endSec:8.2};
  let seek;
  const service={source:async()=>row,probe:{processAudio:async(file,args,o)=>{seek=o.seekSec;}}};
  const build=async(rate)=>localAudioInput(service,{
    ...opts,duration:3.1,localAudio:{...localAudio,startSec:.125,rate},
  },new AbortController().signal);
  const direct=await build(1);
  await direct.mux([]);
  assert.equal(seek,3);
  assert.match(direct.args.join(' '), /atrim=start_sample=63600:end_sample=212400/);
  assert.doesNotMatch(direct.args.join(' '), /atempo/);
  row.codec='mp3'; row.container='mp3';
  const accelerated=await build(1.5);
  await accelerated.mux([]);
  assert.equal(seek,0);
  assert.match(accelerated.args.join(' '), /atrim=start_sample=207600:end_sample=393600/);
  assert.match(accelerated.args.join(' '), /atempo=1\.5.*apad=whole_len=148800/);
});

test('abort, concurrent end and existing destination leave sources and temp files intact',async t=>{
  const row={...await inspect(original),id:fixtureId};
  const hash=await fingerprint(original);
  let started;
  const running=new Promise(resolve=>{started=resolve;});
  const probe={processAudio:async(file,args,{signal})=>{
    fs.writeFileSync(args.at(-1),'partial');
    started();
    await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));
  }};
  const {base,open,call,empty}=sandbox(t,()=>({source:async()=>row,probe}));
  const targetPath=path.join(base,'local.mp4'), params={...opts,id:await open(),targetPath};
  const pending=call('End',params);
  await running;
  assert.equal((await call('End',params)).ok,false);
  assert.equal((await call('Write',{id:params.id,data:Buffer.alloc(1)})).ok,false);
  await call('Abort',{id:params.id});
  assert.deepEqual(await pending,{ok:false,canceled:true});
  assert.equal(fs.existsSync(targetPath),false);
  fs.writeFileSync(targetPath,'original');
  const collided=await call('End',{...params,id:await open()});
  assert.equal(collided.code,'FILE_EXISTS');
  assert.equal(fs.readFileSync(targetPath,'utf8'),'original');
  const sourcePath=await call('End',{...params,id:await open(),targetPath:original});
  assert.equal(sourcePath.ok,false);
  assert.equal(await fingerprint(original),hash);
  empty();
});

function exec(file,args) {
  return execFileSync(file,args,{maxBuffer:6*1024*1024,windowsHide:true,timeout:30000});
}
function video(frames,container='h264',size='160x90') {
  const codec=container==='h264'?['-c:v','libx264','-preset','ultrafast','-tune','zerolatency','-bf','0']:
    container==='webm'?['-c:v','libvpx-vp9','-deadline','realtime']:['-c:v','mjpeg'];
  return exec(ffmpeg,['-v','error','-f','lavfi','-i','color=c=black:size='+size+':rate=60',
    '-an','-threads','2','-frames:v',String(frames),...codec,'-f',container,'pipe:1']);
}
function checkMp4(out,frames,expected,tolerance,size='160x90') {
  const {streams,packets}=JSON.parse(exec(ffprobe,['-v','error','-show_streams','-show_packets',
    '-show_entries','packet=codec_type,pts_time,side_data_list:stream=codec_name,codec_type,start_time,duration,nb_frames,width,height',
    '-of','json',out]));
  assert.equal(streams.length,2);
  const picture=streams.find(s=>s.codec_type==='video');
  const sound=streams.find(s=>s.codec_type==='audio');
  assert.equal(picture.width+'x'+picture.height,size);
  assert.equal(sound.codec_name,'aac');
  assert.equal(Number(picture.nb_frames),frames);
  for(const s of streams) {
    near(+s.start_time,0,1/48000);
    near(+s.duration,frames/60,1/48000);
  }
  const ats=packets.filter(p=>p.codec_type==='audio');
  near(-Number(ats[0].pts_time),Number(ats[0].side_data_list[0].skip_samples)/48000,1/48000);
  const vts=packets.filter(p=>p.codec_type==='video').map(p=>Number(p.pts_time)).sort((a,b)=>a-b);
  vts.forEach((pts,i)=>near(pts,i/60,1/48000));
  const pcm=exec(ffmpeg,['-v','error','-i',out,'-map','0:a:0','-f','s16le','-ac','2','-ar','48000','pipe:1']);
  const actual=[];
  for(let i=0;i<pcm.length-3;i+=4) {
    if(Math.abs(pcm.readInt16LE(i))>300 || Math.abs(pcm.readInt16LE(i+2))>300) {
      actual.push(i/192000);
      i+=Math.round(tolerance*48000)*4;
    }
  }
  // Detect missing and unexpected pulses, including leaks across the CUE end.
  assert.equal(actual.length,expected.length,JSON.stringify({actual,expected}));
  const delta=actual.map((time,i)=>Math.abs(time-expected[i]));
  const max=Math.max(...delta);
  assert.ok(max<=1/60,JSON.stringify({max,actual,expected}));
  return max*1000;
}

test('real MP4 mux and PCM/PTS check from indexed audio, CUE, VBR, ALAC, legacy WAV and browser fallback',
  {skip:!(fixtures && ffmpeg),timeout:120000},async t=>{
    let index;
    const probe=createAudioProbe({ffmpeg});
    const {base,open,call,empty}=sandbox(t,()=>({source:id=>index.usable(id),probe}));
    index=createIndex({directory:path.join(base,'index'),probe});
    const onsets=JSON.parse(fs.readFileSync(path.join(fixtures,'manifest.json'),'utf8')).source.onsetsMs;
    const frames=180, duration=frames/60, h264=video(frames);
    const cases=[
      ['pair/pulse.wav',0,1],['pair/pulse.wav',.125,1,4.2,6.6],
      ['matrix/lossless.m4a',3.16,1],['tags/脉冲 VBR.mp3',6.325,1],
      ['pair/pulse.wav',.41,.25],['pair/pulse.wav',.21,.75],['pair/pulse.wav',.42,1.5],
      ['pair/pulse.wav',0,4],['pair/pulse.wav',10.32,1],
      ['pair/pulse.wav',0,1,0,null,'webm'],['pair/pulse.wav',0,1,0,null,'mjpeg'],
      ['pair/pulse.wav',0,1,0,null,'wav'],
    ];
    try {
      for(const [file,startSec,rate,begin=0,end=null,kind='h264'] of cases){
        const targetPath=path.join(base,'测试 '+kind+'.mp4');
        const input=path.join(fixtures,file),before=await fingerprint(input);
        const {row}=await index.add(input,begin?{startSec:begin,endSec:end}:{});
        const legacy=kind==='wav';
        const id=legacy||kind==='h264'?await open(h264):await open(video(frames,kind),kind);
        const source=legacy?{audio:fs.readFileSync(input)}:{localAudio:{id:row.id,startSec,rate}};
        const result=await call('End',{id,duration,fps:60,targetPath,...source});
        assert.ok(result.ok,JSON.stringify({file,rate,kind,result}));
        const expected=onsets.map(ms=>ms/1000).filter(s=>end===null||s<end)
          .map(s=>(s-begin-startSec)/rate).filter(s=>s>=0&&s<duration);
        const max=checkMp4(targetPath,frames,expected,.14/rate);
        t.diagnostic([kind,file,startSec,rate+'x',expected.length+' attacks',max.toFixed(3)+' ms'].join(' '));
        assert.equal(await fingerprint(input),before);
        fs.unlinkSync(targetPath);
        empty();
      }
    }finally{index.close();}
  });

test('invalid or oversized video requests fail before opening a job or allocating temp files',async t=>{
  const {base,call}=sandbox(t);
  for(const [width,height] of [[1920,1200],[1440,2560],[2560,1440],[3840,2160],[720,1922],[1080,undefined],
    [NaN,1080],['1920',1080],[0,0],[1280.5,720],[1920,1079]]) {
    const r=await call('Begin',{width,height});
    assert.equal(r.code,'VIDEO_RESOLUTION');
    assert.equal(r.ok,false);
  }
  assert.deepEqual(fs.readdirSync(base),[]);
});

test('real H.264 portrait, landscape and subtitle MP4 up to 1080p, resolution rejection and publish race',
  {skip:!(fixtures && ffmpeg),timeout:60000},async t=>{
    const row={...await inspect(path.join(fixtures,'pair/pulse.wav')),id:fixtureId};
    const probe=createAudioProbe({ffmpeg});
    const {base,open,call,empty}=sandbox(t,()=>({source:async()=>row,probe}));
    const frames=72,duration=frames/60,targetPath=path.join(base,'export.mp4');
    for(const size of ['1920x1080','1080x1920','1728x1080','1280x800','1280x720','720x1280']) {
      const [width,height]=size.split('x').map(Number);
      const id=await open(video(frames,'h264',size),'h264',{width,height});
      const saved=await call('End',{...opts,id,duration,targetPath});
      assert.ok(saved.ok,saved.error);
      assert.equal(saved.copy,true);
      const max=checkMp4(targetPath,frames,[.44,1.08],.14,size);
      t.diagnostic(size+' @ 60fps, '+frames+' frames, '+max.toFixed(3)+' ms');
      fs.unlinkSync(targetPath);
      empty();
    }
    // No declared size on older clients. Validate the muxed stream before publication.
    for (const size of ['2560x1440','3840x2160','2160x3840','1920x1200']) {
      const id=await open(video(6,'h264',size));
      const blocked=await call('End',{...opts,id,duration:6/60,targetPath});
      assert.equal(blocked.code,'VIDEO_RESOLUTION',blocked.error);
      assert.equal(fs.existsSync(targetPath),false);
      empty();
    }
    const stale=await open(video(frames),'h264',{width:1920,height:1080});
    const mismatch=await call('End',{...opts,id:stale,duration,targetPath});
    assert.equal(mismatch.code,'VIDEO_RESOLUTION');
    assert.equal(fs.existsSync(targetPath),false);
    empty();
    const short=await call('End',{...opts,id:await open(video(frames-1)),duration,targetPath});
    assert.match(short.error,/帧数/);
    assert.equal(fs.existsSync(targetPath),false);
    const mux=probe.processAudio;
    probe.processAudio=async(...args)=>{
      await mux(...args);
      fs.writeFileSync(targetPath,'claimed during mux');
    };
    const late=await call('End',{...opts,id:await open(video(frames)),duration,targetPath});
    assert.equal(late.code,'FILE_EXISTS');
    assert.equal(fs.readFileSync(targetPath,'utf8'),'claimed during mux');
    empty();
  });
