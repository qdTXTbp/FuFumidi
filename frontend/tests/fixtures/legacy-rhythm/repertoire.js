// Original, reproducible SMF arrangements. Positions below are quarter notes, not seconds.
// Render to MIDI on demand so listening, exporting and playing use exactly the same score.
import { encodeMidi, parseMidi } from '../../../src/core/midi.js';
import { morning } from '../../../src/core/guide_lessons.js';

export const AREAS = [
  ['清晨出港','屋顶即兴'], ['沿岸舞会','镜厅回声'],
  ['穿越群岛','雾中电台'], ['灯塔之夜','星光返航'],
];
export const LIBRARY = [
  ['dawn','晨光','钢琴小品',100,'4/4','sky'],
  ['post','纸船邮差','木吉他民谣',92,'6/8','sail'],
  ['alley','雨巷鼓点','放克',108,'4/4','rain'],
  ['express','蓝调夜班车','摇摆爵士',126,'4/4','night'],
  ['orange','柑橘海岸','巴萨诺瓦',112,'4/4','citrus'],
  ['glass','玻璃海圆舞曲','古典舞曲',102,'3/4 → 6/8','glass'],
  ['reed','竹影渡口','国风器乐',76,'4/4','reed'],
  ['pixel','像素快艇','芯片音乐',136,'4/4','pixel'],
  ['radio','逆风电台','流行摇滚',128,'4/4','radio'],
  ['relay','灯塔接力','管弦乐',96,'4/4','beam'],
  ['storm','风暴眼','碎拍电子',170,'4/4','storm'],
  ['tide','潮汐终章','交响电子',114,'4/4 → 3/4 → 4/4','tide'],
].map(([id,title,style,bpm,meter,scene],i)=>({ id,title,style,bpm,meter,scene,i,area:Math.floor(i/3) }));

const PPQ=480;
function band(entry, instruments) {
  const tracks=instruments.map(([name,program],ch)=>({name,program,ch,notes:[]}));
  tracks.push({name:'Kit',program:0,ch:9,notes:[]});
  const tempoMap=[],sigMap=[];
  let tick=0, beats=4, drum=tracks.length-1, meter='',tempo=0;
  function bar(num=4,den=4,bpm=entry.bpm) {
    if (meter!==num+'/'+den) sigMap.push({tick,num,den});
    if (tempo!==bpm) tempoMap.push({tick,us:Math.round(60e6/bpm)});
    tempo=bpm;meter=num+'/'+den; beats=num*4/den;
    const startTick=tick;
    tick+=beats*PPQ;
    const play=(tr,pitch,beat=0,duration=.42,vel=85)=>{
      if (pitch==null||beat>=beats)return;
      if(Array.isArray(pitch)){for(const n of pitch)play(tr,n,beat,duration,vel);return;}
      const start=startTick+Math.round(beat*PPQ);
      tracks[tr].notes.push({midi:pitch,vel:Math.max(1,Math.min(127,Math.round(vel))),start,
        end:Math.min(tick,start+Math.max(1,Math.round(duration*PPQ))),ch:tracks[tr].ch});
    };
    const line=(tr,pitches,spacing=.5,dur=.42,vel=85,offset=0)=>{
      pitches.forEach((p,i)=>play(tr,p,offset+i*spacing,dur,vel+(i%4===0?9:i%2?-5:0)));
    };
    const kit=(pitch,beats,vel=84)=>beats.forEach((t,j)=>play(drum,pitch,t,.12,vel-(j%2)*11));
    return {play,line,kit};
  }
  return {bar,bytes:()=>new Uint8Array(encodeMidi(tracks.filter(t=>t.notes.length),{division:PPQ,
    tempoMap,sigMap,copyright:'FuFumidi · '+entry.id}))};
}
const triad=(root,minor=false)=>[root+12,root+(minor?15:16),root+19];
const pulse=(n,step=1,offset=0)=>Array.from({length:n},(_,i)=>i*step+offset);
const fifths=[48,45,41,43,40,45,38,43,48,41,43,48];
function dawn() {
  const src=parseMidi(morning());
  const n=src.tracks[0].notes[1];
  n.end-=n.start-PPQ;n.start=PPQ;
  return new Uint8Array(encodeMidi(src.tracks,{division:PPQ,tempoMap:[{tick:0,us:600000}],sigMap:[{tick:0,num:4,den:4}]}));
}
function post(e){
  const {bar,bytes}=band(e,[['Fingerstyle',24],['String reply',48],['Cello',42]]);
  const motifs=[[72,71,67],[69,67,64],[65,69,72],[71,67,62],[64,67,71],[72,69,64],
    [69,65,62],[62,67,71],[72,76,79],[77,76,72],[71,74,67],[72,67,60]];
  fifths.forEach((r,i)=>{
    const {line,play,kit}=bar(6,8,i===11?78:e.bpm);
    const [a,b,c]=triad(r,[1,4,5,6].includes(i));
    line(0,i===11?[r,a,b,c,b,a]:[r,b,c,r+7,c,a],.5,.47,80);
    if(i%2 || i>=8)line(1,motifs[i],.5,.49,69,1.5);
    else play(1,motifs[i][0],.5,.94,62);
    play(2,r-12,0,1.38,65);play(2,r-5,1.5,1.42,60);
    if(i>=4)kit(70,[0,1,1.5,2.5],39);
  });return bytes();
}
function alley(e){
  const {bar,bytes}=band(e,[['Funk bass',36],['Muted guitar',28],['Brass hits',61]]);
  const roots=[40,40,45,40,43,45,43,40,40,47,45,40];
  roots.forEach((r,i)=>{
    const {play,kit}=bar();
    const gap=i===3||i===7;
    const pairs=[[0,0],[.75,12],[1.25,7],[1.75,10],[2,12],[2.5,7],[3.25,3],[3.75,7]];
    for(const [j,[t,p]] of pairs.entries())if(!gap || t<3)play(0,r+p,t,j%2?.12:.23,j%2?74:106);
    for(const t of [.5,1.5,2.75,...(gap?[]:[3.5])])play(1,[r+15,r+22,r+26],t,.13,63);
    if(i%2===1)for(const t of [.75,1.5,2.5])play(2,[r+22,r+27],t,.22,78);
    kit(36,i%2?[0,1.75,2.5]:[0,.75,2,2.75],104);kit(38,gap?[1]:[1,3],100);
    kit(42,pulse(gap?6:8,.5),54);
  });return bytes();
}
function express(e) {
  const {bar,bytes}=band(e,[['Tenor sax',66],['Piano reply',0],['Upright bass',32]]);
  const leads=[[67,70,72,75,74,72,70,67],[65,63,62,60,62,65,67,70],
    [72,75,77,78,79,77,75,72],[70,67,65,63,62,60,58,60],
    [65,70,72,75,72,70,67,65],[63,62,60,62,63,67,70,72],
    [67,70,72,75,74,72,70,67],[63,60,58,55,58,60,63,65],
    [67,69,71,74,72,70,69,67],[65,68,72,75,72,70,68,65],
    [67,70,72,75,74,72,67,63],[62,65,63,60,58,55,60,null]];
  [36,41,36,36,41,41,36,45,38,43,36,36].forEach((r,i)=>{
    const {play,line,kit}=bar(4,4,i===11?86:i===10?110:e.bpm);
    leads[i].forEach((p,j)=>play(i%2,p,Math.floor(j/2)+(j%2)*2/3,j%2?.26:.59,89-(j%2)*12));
    line(2,[r,r+3,r+7,i===11?r:r+10],1,.86,68);
    kit(51,[0,1,1+2/3,2,3,3+2/3],46);kit(37,[1,3],62);
  });return bytes();
}
function orange(e) {
  const {bar,bytes}=band(e,[['Nylon guitar',24],['Bass',33],['Flute',73]]);
  const melody=[[76,74,72,71],[69,72,71,67],[65,69,72,76],[74,71,69,67]];
  fifths.forEach((r,i)=>{
    const {play,kit}=bar();
    const tones=triad(r,[1,4,5,6].includes(i));
    [0,1.5,2.5,3.5].forEach((t,j)=>play(0,[tones[1],tones[2],r+22],t,j===3?.5:.36,60+j*3));
    play(1,r-12,0,1.22,82);play(1,r-5,2,1.24,75);
    melody[i%4].forEach((p,j)=>play(2,p+(i===11?-7:0),[0,.75,1.5,3][j],[.69,.62,1.25,.89][j],82));
    kit(70,pulse(8,.5),44);kit(37,i%2?[1,2.5]:[0,1.5,3],54);
  });return bytes();
}
function glass(e) {
  const {bar,bytes}=band(e,[['Glass bells',10],['Waltz piano',0],['Dance strings',48]]);
  const phrases=[[72,76,79,81,79,76],[69,72,76,79,76,72],[65,69,72,76,72,69],
    [67,71,74,77,74,71],[64,67,71,72,71,67],[69,72,76,81,79,76],
    [74,72,69,65,69,72],[71,74,77,79,77,74],[72,76,79,84,83,79],
    [77,76,72,69,72,76],[74,71,67,62,67,71],[72,67,64,60,64,72]];
  fifths.forEach((r,i)=>{
    const compound=i>=6;
    const {play,line}=compound?bar(6,8):bar(3,4);
    const tri=triad(r,[1,4,5,6].includes(i));
    phrases[i].forEach((p,j)=>play(0,p,j*.5,.45,j%(compound?3:2)?64:98));
    if(compound)line(1,[r,tri[1],tri[2],r+7,tri[2],tri[0]],.5,.43,72);
    else {play(1,r,0,.9,90);play(1,tri,1,.64,63);play(1,tri,2,.64,61);}
    play(2,[r-12,r+7],0,2.94,48);
  });return bytes();
}
function reed(e) {
  const {bar,bytes}=band(e,[['Bamboo flute',75],['Plucked strings',107],['Sustained strings',49]]);
  const air=[[74,76,79],[81,79,76],[74,71,69],[67,69,74],[79,81,86],[83,81,76],[79,74,71],[69,71,74]];
  air.forEach(([a,b,c],i)=>{
    const {play,line}=bar(4,4,i===7?66:e.bpm);
    play(0,a,0,1.5,86);
    if(i!==3) {play(0,b,1.875,.125,62);play(0,c,2,1.5,79);}
    line(1,[a-12,b-12,c-12],.25,.21,65,1.5);
    play(2,[50,57],0,i===3?1.45:3.47,45);
  });return bytes();
}
function pixel(e) {
  const {bar,bytes}=band(e,[['Square lead',80],['Triangle reply',81],['Synth bass',38]]);
  const motifs=[[64,64,67,69,71,71,69,67],[67,67,71,72,74,74,72,71],
    [69,69,72,74,76,76,74,72],[71,71,74,76,79,79,76,74]];
  for(let i=0;i<12;i++){
    const {line,play,kit}=bar();
    const pitches=motifs[i%4].map(p=>p+(i>=4&&i<8?12:0));
    line(0,pitches,.5,.22,85);
    line(1,pitches.slice(4).map(p=>p-12),.5,.28,66,2);
    for (const beat of [0,1,2,3])play(2,[40,43,45,47][i%4]+(beat%2)*7,beat,.69,78);
    kit(36,[0,2],82);kit(40,[1,3],73);kit(42,pulse(8,.5,.25),41);
  }return bytes();
}
function radio(e) {
  const {bar,bytes}=band(e,[['Electric lead',30],['Electric bass',34],['Rhythm guitar',29]]);
  const roots=[40,43,45,48,40,43,45,47,48,43,45,40];
  roots.forEach((r,i)=>{
    const {play,line,kit}=bar();
    if(i===7){kit(38,pulse(4,.5),98);kit(45,pulse(8,.25,2),100);return;}
    line(1,[r,r+7,r+12,r+7],1,.74,84);
    if (i>=4)for(const t of [0,.5,1.5,2,3.5])play(2,[r+12,r+19,r+24],t,.38,71);
    const phrase=[r+24,r+27,r+31,r+29];
    line(0,phrase.slice(0,3),.5,.38,89);
    play(0,i===11?64:phrase[3],1.5,2.24,95);
    kit(36,[0,.75,2,2.5],104);kit(38,[1,3],95);kit(42,pulse(8,.5),56);
    if(i===8)kit(49,[0],95);
  });return bytes();
}
function relay(e) {
  const {bar,bytes}=band(e,[['Woodwinds',71],['Strings',48],['Brass',60],['Cellos',42]]);
  [0,2,4,5,7,9,7,5,4,2,7,0].forEach((shift,i)=>{
    const {play,line}=bar();
    const group=Math.floor(i/2)%3;
    if(i===11) {
      for(const [k,p] of [72,64,67,48].entries())play(k,p,0,3.9,73);
      return;
    }
    line(group,[60,64,67,69].map(p=>p+shift),1,[.42,.94,.75][group],91);
    play(3,36+shift,0,1.92,60);play(3,43+shift,2,1.92,62);
    if(i%2===1)play((group+1)%3,72+shift,3.5,.46,58);
  });return bytes();
}
function storm(e) {
  const {bar,bytes}=band(e,[['Arpeggiator',81],['Sub bass',39],['Atmosphere',89]]);
  for(let i=0;i<16;i++){
    const r=[38,41,43,45,38,48,43,45][i%8];
    const {play,line,kit}=bar();
    const cut=i===7||i===11;
    line(0,[24,27,31,36,31,27,...(cut?[]:[24,19])].map(p=>p+r),.5,.28,74);
    play(1,r,0,cut?2.95:3.91,95);
    play(2,[r+12,r+15],0,cut?2.97:3.87,44);
    if(i<4){kit(36,[0],104);kit(38,[2],90);}
    else {kit(36,[0,1.75,2.5],103);kit(38,cut?[1,2.75]:[1,1.5,3,3.75],90);}
    kit(42,pulse(cut?6:8,.5),55);
  }return bytes();
}
function tide(e) {
  const {bar,bytes}=band(e,[['Piano',0],['Violins',48],['Horn',60],['Bass',33]]);
  for(let i=0;i<16;i++) {
    const {play,line,kit}=bar(i===10||i===11?3:4,4,i>=13?124:e.bpm);
    if(i===12)continue; // full measure of silence before the return
    if(i===15) {
      for(const [k,p] of [72,64,67,36].entries())play(k,p,0,4,96);
      kit(49,[0],95);continue;
    }
    const r=[48,45,41,43][i%4], stop=i===7?3:i===10||i===11?3:4;
    if(i<4||i>=13)line(0,i===2||i===14?[60,62,64,65,67,69,71,72]:[60,64,67,69],i===2||i===14?.5:1,.47,94);
    else if(i<8) {
      line(1,[72,76,79,81].slice(0,stop),1,.68,85);
      play(0,r+24,.75,.38,82);play(0,r+19,2.5,.37,79);
    } else if(i<10)line(0,[64,64,67,69,71,71,69,67],.5,.28,82);
    else {line(2,[72,76,79],1,.89,85);line(0,[67,64,60],1,.81,80);}
    if(i>=13){play(2,67,0,3.91,71);play(1,[64,72],0,3.86,72);}
    play(3,r-12,0,stop-.08,75);
    kit(36,[0,2],94);kit(38,stop===3?[1]:[1,3],86);
  }return bytes();
}
const COMPOSITIONS={dawn,post,alley,express,orange,glass,reed,pixel,radio,relay,storm,tide};
export function officialMidi(id) {
  const entry=LIBRARY.find(e=>e.id===id);
  if(!entry)throw Error('unknownSong');
  return COMPOSITIONS[id](entry);
}
