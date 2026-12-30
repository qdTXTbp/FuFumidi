// Isolated test events, generated locally. No song, recording or external sample.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
export const scenes = [
  { name:'single', start:1000, length:600, notes:[62], velocity:80 },
  { name:'black', start:2500, length:650, notes:[61], velocity:98 },
  { name:'chord', start:4000, length:800, notes:[36,40,43,48,55,60,64,67,72,76], velocity:110 },
  { name:'dynamics', start:5500, length:380, notes:[62], velocity:32, repeats:[80,120], step:700 },
  { name:'pedal', start:8200, length:320, notes:[62], velocity:93, pedal:1100 },
  { name:'repeat', start:10628, length:72, notes:[62], velocity:80, repeats:[94,104,90,117,63,115,84,99], step:100 }
];
export function fixtureTrack() {
  const notes=[], ccs=[];
  for (const {name,start,length,notes:pitches,velocity,repeats=[],step=0,pedal} of scenes) {
    [velocity,...repeats].forEach((vel,i)=>{
      for(const midi of pitches) notes.push({midi,vel,start:start+i*step,end:start+i*step+length,group:name});
    });
    if(pedal) ccs.push({cc:64,cv:127,tick:start-30},{cc:64,cv:0,tick:start+pedal});
  }
  return {ch:0,notes,ccs};
}
export function midiFixture() {
  // The last release at 11500 ms plus the player's single beat tail gives 12 seconds.
  // tpb=500 at 120 bpm gives one MIDI tick per ms.
  const {notes,ccs}=fixtureTrack();
  const events = [
    [0,255,81,3,7,161,32],[0,192,0],
    ...notes.flatMap(n=>[[n.start,144,n.midi,n.vel],[n.end,128,n.midi,0]]),
    ...ccs.map(c=>[c.tick,176,c.cc,c.cv]),[12000,255,47,0]
  ];
  const track=[];
  let last=0;
  for (const [tick,...msg] of events.sort((a,b)=>a[0]-b[0])) {
    const dt=tick-last;
    if(dt>=128)track.push(128|(dt>>7));
    track.push(dt&127,...msg);
    last=tick;
  }
  return Buffer.from([77,84,104,100,0,0,0,6,0,0,0,1,1,244,
    77,84,114,107,0,0,track.length>>8,track.length&255,...track]);
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  fs.writeFileSync(process.argv[2]||'piano-scenes.mid',midiFixture());
