// "Sun over the Arcade" — original deterministic engineering étude for these scenes.
// 0–4 s piano, 4–8 orchestral peak, 8–12 5/4 runs and percussion, 12–16 release.
import { encodeMidi, parseMidi, buildSong } from '../../frontend/src/core/midi.js';
export const title='Sun over the Arcade';
export const cues=[1.25,5.25,9.2,13.5];
export function stageMusic(repeats=1) {
  const tracks=[
    ['Piano',0,0],['Cello',1,42],['Viola',2,41],['Flute',3,73],
    ['Harp',4,46],['Echo',0,0],['Percussion',9,0],
  ].map(([name,ch,program])=>({name,ch,program,notes:[],ccs:[]}));
  const tempoMap=[],sigMap=[];
  const tick=t=>Math.round(t*480);
  for(let k=0;k<repeats;k++) {
    const base=k*34;
    const play=(tr,p,t,len,v)=>tracks[tr].notes.push({midi:p,start:tick(base+t),end:tick(base+t+len),vel:v});
    for(const [b,us,num] of [[0,500000,4],[16,400000,5],[26,500000,4]]){
      tempoMap.push({tick:tick(base+b),us});
      sigMap.push({tick:tick(base+b),num,den:4});
    }
    const pedal=(b,cv)=>tracks[0].ccs.push({cc:64,tick:tick(base+b),ch:0,cv});
    pedal(.45,127);pedal(3.875,0);pedal(4,112);pedal(7.86,0);
    const top=[62,69,73,76,78,74,69,65,64,72,79,76,71,67,64];
    for(let j=0;j<top.length;j++)play(0,top[j],.5+.5*j,j===8?.62:.38,36+(j*13)%28);
    for(const [b,p] of [[.5,38],[2.5,45],[4.5,40],[6.5,43]])play(0,p,b,1.36,39);
    for(let m=0;m<4;m++){
      const b=8+m*2,r=[38,34,43,41][m];
      play(1,r,b,1.84,97);
      play(1,r+12,b+1,.76,82);
      play(2,r+19,b,1.48,94);
      play(2,r+22,b+1.5,.43,81);
      play(3,[81,76,79,84][m],b,1.26,105);
      play(3,[78,74,74,81][m],b+1.5,.36,91);
      for(const a of [24,28,31,35])play(0,r+a,b,.87,106+m*5);
      for(let j=0;j<4;j++){
        play(4,r+[12,19,24,28][j],b+j*.5,.43,77+j*6);
        if(j!==0)play(5,r+[0,33,31,30][j],b+j*.5,.37,65+j*7);
      }
      play(6,36,b,.2,117);play(6,38,b+1,.12,85);
    }
    pedal(16,127);pedal(20.75,0);pedal(21,127);pedal(25.9,0);
    for(let j=0;j<10;j++){
      const b=16+j,r=[38,38,41,43,46,45,45,48,43,40][j];
      play(1,r,b,.94,101);
      for(const n of [12,19,22])play(2,r+n,b,.82,72+j%3*9);
      play(3,r+36,b,.46,85);play(3,r+38,b+.5,.42,90);
      for(let i=0;i<4;i++){
        play(0,r+24+[0,3,7,10,12,10,7,3][(4*j+i)%8],b+.25*i,.197,96-i*6);
        play(4,r+[7,15,19,24][i],b+.25*i,.23,64+i*4);
        if(i%2===0)play(6,i===0?(j%2?38:36):42,b+i*.25,.1,i===0?98:59);
      }
      play(5,r+17,b,.21,83);play(5,r+17,b+.5,.21,70);
    }
    pedal(26,127);pedal(32.98,0);
    for(let i=0;i<6;i++){
      play(0,[74,69,64,62,57,54][i],26+i,.89,72-i*6);
      if(i<4)play(4,[57,52,50,45][i],26+i+.5,1.12,53-i*3);
    }
    play(1,38,26,6.6,66);play(2,57,26,3,60);play(3,78,26,1.85,69);
    for(const n of [50,57,61,64])play(0,n,32,1,45);
  }
  return encodeMidi(tracks,{division:480,format:1,tempoMap,sigMap});
}
export function stageSong(repeats=1){return buildSong(parseMidi(stageMusic(repeats)),{name:title});}
