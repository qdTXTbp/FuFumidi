// Inspect only a video exported with piano-scenes.mjs through the desktop UI.
// node scripts/qa783/inspect-video.mjs FILE.mp4 [directory-for-frames]
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { scenes, fixtureTrack } from './piano-scenes.mjs';

const file=process.argv[2];
const folder=process.argv[3];
const tool=(name,args)=>execFileSync(name,['-v','error',...args],{maxBuffer:96*1024*1024,windowsHide:true});
const {streams}=JSON.parse(tool('ffprobe',['-show_entries','stream=codec_type,codec_name,width,height,r_frame_rate,start_time,duration,nb_frames,sample_rate','-of','json',file]));
const video=streams.find(x=>x.codec_type==='video'), audio=streams.find(x=>x.codec_type==='audio');
assert.deepEqual([video.width,video.height,video.r_frame_rate,+video.nb_frames],[1920,1080,'60/1',720]);
assert.ok(audio && Math.abs(+audio.duration-12)<1/60 && Math.abs(+video.duration-12)<1/60);
const decode=args=>tool('ffmpeg',['-i',file,...args,'pipe:1']);
const pcm=decode(['-map','0:a:0','-ac','1','-f','f32le']);
const signal=new Float32Array(pcm.buffer,pcm.byteOffset,pcm.length/4);
const sr=Number(audio.sample_rate);
const samples=Array.from({length:12000},(_,i)=>{
  let peak=0;
  for(let j=Math.round(sr*i/1000);j<Math.round(sr*(i+1)/1000);j++) peak=Math.max(peak,Math.abs(signal[j]||0));
  return peak;
});
// Sample the central octave just below the contact rail and near the front.
// The strip is small enough to stream all 720 frames through one decoder.
const strip=decode(['-vf','crop=384:10:720:910','-pix_fmt','rgb24','-f','rawvideo']);
assert.equal(strip.length,720*384*10*3);
const transfer=v=>v<=10?v/(255*12.92):((v/255+.055)/1.055)**2.4;
const table=Array.from({length:256},(_,i)=>transfer(i));
function luma(frame,x) {
  let sum=0;
  for (let y=0;y<10;y++) {
    const p=((frame*10+y)*384+Math.round(x)-720)*3;
    sum+=.2126*table[strip[p]]+.7152*table[strip[p+1]]+.0722*table[strip[p+2]];
  }
  return sum/10;
}
const r=x=>+x.toFixed(4);
const gain=(frame,x)=>luma(frame,x)-luma(0,x);
const center=24.5*1920/52;
const names=['normal','black','chord','soft','medium','forte','pedal','afterglow','repeated'];
const frames=[66,156,246,336,378,420,498,526,640];
const readings={};
for (const [i,name] of names.entries()) {
  const f=frames[i];
  const target=name==='black'?24*1920/52:center;
  readings[name]={frame:f,linearLuma:r(luma(f,target)),
    delta:[0,1,2,3,4].map(j=>r(gain(f,target-j*1920/52)))};
}
const onsets=scenes.slice(0,3).map(({name,start})=>{
  const i=Math.round(start*60/1000);
  const x=name==='black'?24*1920/52:name==='chord'?23.5*1920/52:center;
  const ms=samples.findIndex((v,k)=>k>=start-65 && k<start+120 && v>=.003);
  const frame=Array.from({length:12},(_,k)=>k+i-4).find(k=>gain(k,x)>.24);
  return {name,sourceMs:start,audioMs:ms,videoFrame:frame,deltaMs:ms>=0&&frame!=null?r(ms-frame*1000/60):null};
});
const repeat=fixtureTrack().notes.filter(n=>n.group==='repeat').map(n=>{
  const i=Math.ceil(n.start*60/1000);
  return {frame:i,delta:r(luma(i,center)-luma(i-1,center))};
});
if (folder) {
  mkdirSync(folder,{recursive:true});
  const numbers=[0,...frames];
  const select="select='"+numbers.map(i=>'eq(n,'+i+')').join('+')+"'";
  tool('ffmpeg',['-y','-i',file,'-vf',select,'-fps_mode','vfr','-start_number','0',join(folder,'frame-%02d.png')]);
  tool('ffmpeg',['-y','-i',file,'-vf',select+',crop=1920:254:0:826','-fps_mode','vfr','-start_number','0',join(folder,'keys-%02d.png')]);
}
console.log(JSON.stringify({video,audio,onsets,readings,repeat},null,2));
