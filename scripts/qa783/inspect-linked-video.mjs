// Numeric measurements only. Use the synthetic sweeps and alternating
// C2 / D2 diagnostic events in audio-fixtures.mjs. Never read a user song.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const [file,fixture,from='0',rate='1',mode='waterfall']=process.argv.slice(2);
const source=JSON.parse(readFileSync(fixture,'utf8'));
assert.equal(source.generation,'Local test chirps, no recorded music');
const run=(name,args)=>execFileSync(name,['-v','error',...args],{windowsHide:true,maxBuffer:12*1024*1024});
const {streams}=JSON.parse(run('ffprobe',['-show_streams','-of','json',file]));
const v=streams.find(s=>s.codec_type==='video'), a=streams.find(s=>s.codec_type==='audio');
assert.equal(streams.length,2);assert.ok(v&&a);
assert.ok(Math.max(v.width,v.height)<=1920 && Math.min(v.width,v.height)<=1080 && +v.duration<=25);
const [num,den]=v.avg_frame_rate.split('/').map(Number),fps=num/den,step=1000/fps;
const decode=args=>run('ffmpeg',['-i',file,...args,'pipe:1']);
const pcm=decode(['-map','0:a:0','-ar','48000','-ac','2','-f','f32le']);
const samples=new Float32Array(pcm.buffer,pcm.byteOffset,pcm.byteLength/4);
const frames=mode==='waterfall'?decode(['-vf','crop=iw:10:0:ih*0.85,scale=520:1:flags=area,format=gray','-f','rawvideo']):null;
const round=n=>Math.round(n*1000)/1000;
const events=[];
for(const [index,t] of source.source.onsetsMs.entries()){
  const target=(t-Number(from)*1000)/Number(rate);
  if(target<0 || target+30>Number(a.duration)*1000)continue;
  const onset=samples.subarray(Math.max(0,Math.round((target-45)*48))*2).findIndex(x=>Math.abs(x)>.04);
  assert.ok(onset>=0);
  const audio=Math.max(0,Math.round((target-45)*48))/48+Math.floor(onset/2)/48+Number(a.start_time)*1000;
  const record={target:round(target),audio:round(audio),audioError:round(audio-target)};
  if(frames){
    const col=index%2?105:95;
    let frame=Math.max(0,Math.round(target/step)-4);
    while(frame<Number(v.nb_frames) && frames[frame*520+col]<171)frame++;
    record.frame=frame;record.delta=round(frame*step+Number(v.start_time)*1000-audio);
  }
  events.push(record);
}
const peak=field=>Math.max(...events.map(e=>Math.abs(e[field])));
console.log(JSON.stringify({fps,count:events.length,step:round(step),maxAudio:peak('audioError'),maxSync:frames?peak('delta'):null,events}));
assert.ok(events.length && peak('audioError')<=step);
if(frames)assert.ok(peak('delta')<=step,'first illuminated frame must agree with audio within one frame');
