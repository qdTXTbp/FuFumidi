import {spawnSync} from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
export function start(a,duration=6000,fps=30){
 if(process.env.FU_RECORD!=='1')return async()=>{};
 const file=(k)=>path.join(a.dataRoot,k);
 fs.writeFileSync(file('record.json'),JSON.stringify({duration,fps}));
 return async name=>{
  if(!/^[\w-]+$/.test(name))throw Error('Invalid clip name');
  const until=Date.now()+duration+10000;
  while(fs.existsSync(file('record.json'))){
    if(Date.now()>until)throw Error('Recording deadline exceeded');
    await new Promise(res=>setTimeout(res,70));
  }
  if(fs.existsSync(file('record-error.txt')))throw Error(fs.readFileSync(file('record-error.txt'),'utf8'));
  const frames=JSON.parse(fs.readFileSync(file('frames.json'),'utf8'));
  if(!frames.length)throw Error('no recorded frames')
  fs.writeFileSync(file('cut.txt'),frames.map((t,i)=>"file 'frame"+i+".jpg'\noption framerate 1000\nduration "+Math.max(1,(frames[i+1]||duration)-t)/1000).join('\n')+"\nfile 'frame"+(frames.length-1)+".jpg'\noption framerate 1000\n");
  const p=spawnSync('ffmpeg',['-loglevel','error','-y','-f','concat','-safe','0','-i','cut.txt','-vf','fps='+fps+',format=yuv420p','-c:v','libx264','-threads','4','-preset','veryfast','-crf','18','-movflags','+faststart',path.join(a.evidence,name+'.mp4')],{cwd:a.dataRoot,windowsHide:true});
  if(p.status)throw Error(p.stderr?.toString())
  fs.writeFileSync(path.join(a.evidence,name+'.json'),JSON.stringify({duration,fps,frames}));
  console.log('video',name,frames.length,duration);
  frames.forEach((_,i)=>fs.unlinkSync(file('frame'+i+'.jpg')))
 }
}
