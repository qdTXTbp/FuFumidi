import { widen } from '../../../src/core/rhythm/six.js';
import { MODES, sorted } from '../../../src/core/rhythm/score.js';
import { ACTIONS, addFork, blankChart, barNotes, nearestNote, sortEvents } from '../../../src/core/rhythm/chart.js';
import { AREAS, LIBRARY } from './repertoire.js';
import { BRIEFS } from './briefs.js';

// Each voice has an authored part. Coordinates are bar index and quarter-note offset.
// Taps bound to a played voice keep their original attack time, including swing.
function pen(music, chart) {
  const bars=music.bars;
  function tick(b,q=0) {
    const bar=bars[b];
    return bar ? Math.min(music.length, Math.round(bar.at+q*bar.beat*bar.den/4)) : music.length;
  }
  function fx(b,type,value,q=0,route='') {
    chart.events.push({at:tick(b,q),type,value,route});
  }
  function point(b,q,lane,kind='tap',tr=0,dur=0,optional=false,lock=false) {
    if(!bars[b] || tick(b,q)>=bars[b].end || tick(b,q)>=music.length)return;
    let at=tick(b,q);
    const ref=nearestNote(music,at,tr,30);
    const n=music.notes[ref];
    if(n)at=n.at;
    const end=dur>0?tick(b,q+dur):at;
    chart.targets.push({at,end:Math.max(at,end),kind:end>at?'hold':kind,lane:lane%4,
      pitch:n?.pitch??60+lane%4,refs:n?[ref]:[],optional,lock,extra:!n});
  }
  function strand(b,tr,lanes,hold=0,filter=()=>true,kind='tap',light=0){
    const notes=barNotes(music,bars[b],tr);
    let j=0,prev;
    for(const ref of notes){
      const n=music.notes[ref];
      if(!filter(n,j))continue;
      if(prev?.at===n.at){prev.refs.push(ref);continue;}
      const lane=Number(lanes[j%lanes.length]);
      const long=hold>0 && n.end-n.at>=hold;
      prev={at:n.at,end:long?n.end:n.at,kind:long?'hold':kind,pitch:n.pitch,lane,
        refs:[ref],optional:!!light&&j%light!==0,lock:false};
      chart.targets.push(prev);j++;
    }
  }
  function strokes(b,offsets,lanes,kind='cue',tr=-1) {
    offsets.forEach((q,i)=>point(b,q,Number(lanes[i%lanes.length]),kind,tr,0,i>0&&kind==='step'));
  }
  function entry(b,q,lane,track) {
    point(b,q,lane,'cue',track,0,false,true);
    fx(b,'ensemble',String(track),q);
  }
  function exchange(b,track,pattern) {
    strand(b,track,pattern,0,()=>true,'echo',2);
    fx(b,'actor','wave');
    if(b>0)fx(b-1,'actor','conduct');
  }
  function hook(b,branch) {
    if(!bars[b])return;
    addFork(chart,tick(b),music.length,branch,'return');
    fx(b,'caption',branch,0,branch);
    fx(b,'ensemble','all',0,branch);
  }
  const every=(fn)=>bars.forEach((_,i)=>fn(i));
  return {tick,point,strand,fx,every,strokes,entry,exchange,hook,bars,chart};
}

// Four independent sets of gestures per song. These do not call the automatic mapper.
const PARTS={
  dawn:[
    ({strand,every,fx})=>{
      every(b=>strand(b,0,b===4?'01230123':b%2?'3210':'0123',1200));
      fx(4,'effect','stars');fx(7,'camera','wide');
    },
    ({strand,every,fx})=>{
      every(b=>strand(b,0,['0123','2100','1232','2100'][b%4],900));
      fx(2,'actor','idle');fx(4,'camera','close');fx(7,'actor','bow');
    },
    ({entry,strokes,point,fx})=>{
      entry(0,0,0,0);entry(1,0,2,1);strokes(2,[0,2],'13');entry(4,0,1,0);
      strokes(5,[0,1,2,3],'0123','step');entry(6,0,2,1);point(7,3.5,0,'cut',-1,0,false,true);
      fx(7,'actor','bow',3.5);
    },
    ({exchange,point,hook,fx})=>{
      exchange(1,0,'0123');exchange(3,0,'2100');exchange(5,0,'0123');
      hook(6,'neighbours');point(7,0,1,'hold',0,4,false,true);fx(7,'effect','ripple');
    },
  ],
  post:[
    ({every,strokes,fx})=>{
      every(b=>strokes(b,b>=8&&b<11?[0,.5,1,1.5,2,2.5]:[0,1.5],b%2?'3210':'0123','accent',0));
      fx(8,'effect','wind');fx(11,'camera','wide');
    },
    ({every,strand,fx})=>{
      every(b=>strand(b,0,'012132',0,(_,j)=>b>=2||j===0||j===1,'tap',3));
      fx(2,'camera','right');fx(8,'effect','ripple');
    },
    ({every,entry,point,fx})=>{
      every(b=>{entry(b,0,0,0);if(b%2)entry(b,1.5,3,1);else point(b,1.5,2,'step',0);});
      fx(5,'actor','wave');fx(6,'actor','conduct');
    },
    ({exchange,strokes,hook,fx})=>{
      strokes(1,[1.5,2,2.5],'012','echo',1);exchange(3,1,'321');
      strokes(5,[0,1.5,2,2.5],'0321','echo');hook(6,'pier');
      exchange(7,1,'123');exchange(9,1,'301');exchange(11,1,'210');fx(11,'actor','bow');
    },
  ],
  alley:[
    ({every,strand,fx})=>{
      every(b=>strand(b,3,'0312',0,n=>[36,38].includes(n.pitch),'accent',2));
      fx(3,'camera','close',3);fx(4,'camera','wide');fx(8,'effect','pulse');
    },
    ({every,strand,fx})=>{
      every(b=>strand(b,0,b%2?'32102103':'01231210',0,()=>true,'tap',2));
      fx(4,'actor','jump');fx(7,'effect','none',3);fx(8,'effect','ripple');
    },
    ({every,entry,point,fx})=>{
      every(b=>{entry(b,0,b%2?1:0,3);
        if(b===3||b===7)point(b,3,3,'cut',-1,0,false,true);
        else point(b,2.75,2,'cue',1);});
      fx(4,'effect','pulse');fx(8,'ensemble','all');
    },
    ({strokes,hook,fx})=>{
      for(const b of [1,3,5,7,9,11]){
        strokes(b,[0,1,1.75,2.5],'0132','echo',3);fx(b,'actor','jump');
        if(b>7)strokes(b,[3,3.5],'21','echo');
      }hook(8,'rooftop');
    },
  ],
  express:[
    ({every,strand,fx})=>{
      every(b=>strand(b,b%2,b%2?'32120123':'01232101',0,()=>true,'tap',2));
      fx(10,'effect','stars');fx(11,'camera','close');
    },
    ({strand,fx})=>{
      for(const b of [1,3,5,7,9,11]){
        strand(b,1,'01232010',0,()=>true,'tap',2);fx(b,'camera','left');if(b<11)fx(b+1,'camera','right');
      }
    },
    ({entry,strokes,point,fx})=>{
      entry(0,0,0,2);entry(0,1,3,3);
      for(const b of [1,3,5,7,9]){entry(b,0,1,1);strokes(b,[1,1+2/3,3],'232','step',3);}
      entry(10,0,2,0);point(11,0,1,'cue',1);point(11,3.5,0,'cut');
      fx(9,'effect','wind',3);
    },
    ({strokes,hook,fx})=>{
      for(const b of [1,4,7,10]){
        strokes(b,[0,2/3,1,2,2+2/3,3],b===7?'212301':'010321','echo',b%2);
        fx(b,'camera','left');fx(b+1,'camera','right');
      }hook(8,'platform');
    },
  ],
  orange:[
    ({every,strokes,fx})=>{
      every(b=>{strokes(b,[0,2],'01','accent',1);strokes(b,[1.5,3.5],'23','tap',0);});
      fx(6,'camera','right');fx(10,'effect','stars');
    },
    ({every,strand,fx})=>{
      every(b=>{strand(b,1,'01',430);strand(b,0,b%2?'3232':'2323',0,()=>true,'tap',2);});
      fx(4,'effect','ripple');fx(9,'camera','wide');
    },
    ({every,entry,point,fx})=>{
      every(b=>{entry(b,0,0,3);entry(b,1.5,2,0);if(b%2)point(b,3,3,'cue',2);});
      fx(4,'ensemble','2');fx(8,'actor','wave');
    },
    ({strokes,fx,hook})=>{
      for(const b of [1,3,5,7,9,11]){
        strokes(b,b%4===1?[0,1.5,3]:[0,.75,1.5,3],b%4===1?'023':'1301','echo',2);
        fx(b,'actor','wave');
      }hook(6,'beach');
    },
  ],
  glass:[
    ({every,point,fx})=>{
      every(b=>{for(let j=0;j<6;j++){
        const accent=j%(b<6?2:3)===0;
        point(b,j*.5,Number((b<6?'012321':'012210')[j]),accent?'accent':'tap',0,0,!accent);
      }});fx(6,'camera','close');fx(6,'effect','ripple');
    },
    ({every,strand,fx})=>{
      every(b=>strand(b,1,b<6?'022':'012132',0,()=>true,'tap',b<6?1:3));
      fx(6,'camera','right');
    },
    ({every,strokes,fx})=>{
      every(b=>strokes(b,b<6?[0,1,2]:[0,1.5],b<6?'021':'03','cue',0));
      fx(6,'effect','stars');fx(6,'actor','conduct');
    },
    ({strokes,hook,fx})=>{
      for (const b of [1,3,5,6,8,10,11]) {
        strokes(b,b<6?[0,1,2]:[0,1.5],b<6?'120':'21','step',1);fx(b,'actor','jump');
      }hook(8,'mirror');
    },
  ],
  reed:[
    ({every,point,fx})=>{
      every(b=>{point(b,0,b%2?1:0,'hold',0,1.5);if(b!==3)point(b,2,b%2?3:2,'hold',0,1.5);});
      fx(3,'effect','none',2);fx(4,'effect','wind');
    },
    ({every,strand,fx})=>{
      every(b=>strand(b,0,b%2?'321':'012',550));fx(4,'camera','close');
    },
    ({every,entry,point,fx})=>{
      every(b=>{entry(b,0,0,0);entry(b,1.5,3,1);if(b===3)point(b,2.5,1,'cut');});
      fx(4,'ensemble','all');fx(6,'actor','wave');
    },
    ({strokes,hook,fx})=>{
      for(const b of [1,3,5,7]){strokes(b,[1.5,1.75,2],b===5?'321':'012','echo',1);fx(b,'effect','wind');}
      hook(4,'bamboo');
    },
  ],
  pixel:[
    ({every,strand,fx})=>{
      every(b=>strand(b,0,b<6?'01012323':'32321010',0,()=>true,'tap',2));
      fx(6,'camera','left');fx(8,'camera','right');
    },
    ({every,strand,fx})=>{
      every(b=>strand(b,0,'00123321',0,()=>true,'accent',2));
      fx(4,'effect','pulse');fx(8,'camera','close');
    },
    ({every,entry,point,fx})=>{
      every(b=>{entry(b,0,0,0);entry(b,2,2,1);if(b%4===3)point(b,3.5,3,'cut',0);});
      fx(8,'ensemble','all');
    },
    ({strokes,fx,hook})=>{
      ['0312','1023','2310','1203','3210','3201'].forEach((pat,i)=>{
        fx(i*2,'camera',i%2?'right':'left');
        strokes(i*2+1,[0,1,2,3],pat,'echo',0);
      });hook(8,'shortcut');
    },
  ],
  radio:[
    ({every,strand,fx})=>{
      every(b=>strand(b,b<7?1:b===7?3:2,b<7?'0102':'32321',0,()=>true,'accent',b===7?3:1));
      fx(7,'camera','close');fx(8,'effect','pulse');
    },
    ({every,strand,fx})=>{
      every(b=>{if(b!==7)strand(b,0,'0123',600);});fx(7,'camera','wide');fx(8,'ensemble','0');
    },
    ({entry,point,strokes,fx})=>{
      for(const b of [0,2,4,6]){entry(b,0,0,1);entry(b,1.5,1,0);}
      point(6,3.5,2,'cut');entry(7,0,3,3);strokes(7,[2,2.5,3,3.5],'3210','step',3);
      entry(8,0,0,2);entry(9,0,2,0);entry(11,0,3,1);fx(8,'ensemble','all');
    },
    ({strokes,hook,fx})=>{
      for(const b of [2,5,8,11]){
        strokes(b,[0,.5,1,1.5],b===11?'3210':'0123','echo',0);
        fx(b,'actor','jump');
      }hook(7,'onair');
    },
  ],
  relay:[
    ({every,strand,fx})=>{
      every(b=>{const g=Math.floor(b/2)%3;strand(b,b===11?0:g,['0123','1230','2301'][g],1200);});
      fx(4,'effect','stars');fx(8,'camera','wide');
    },
    ({every,strand,point,fx})=>{
      every(b=>{const g=Math.floor(b/2)%3;strand(b,b===11?2:g,'0123',g===1?520:1000);
        if(b%2 && b<11)point(b,3.5,2,'cue',(g+1)%3);});
      fx(6,'effect','ripple');
    },
    ({entry,point,fx})=>{
      for(const b of [0,2,4,6,8,10]){const g=b/2%3;entry(b,0,g,g);entry(b,2,3,3);}
      point(11,3.5,3,'cut',-1,0,false,true);fx(11,'actor','bow',3.5);
    },
    ({strokes,fx,hook})=>{
      for(const b of [1,3,5,7,9,10]){
        strokes(b,[0,1,2,3],['0123','1230','2301'][Math.floor(b/2)%3],'echo');
        fx(b,'camera','close');
      }hook(8,'beacon');fx(10,'ensemble','2',0,'beacon');
    },
  ],
  storm:[
    ({every,strand,fx})=>{
      every(b=>strand(b,3,'03120312',0,n=>n.pitch!==42,'accent',b<4?1:2));
      fx(4,'effect','wind');fx(8,'camera','wide');fx(12,'effect','stars');
    },
    ({every,strand,fx})=>{
      every(b=>strand(b,0,'01232100',0,()=>true,'tap',2));fx(4,'camera','close');fx(12,'camera','wide');
    },
    ({every,entry,point,fx})=>{
      every(b=>{entry(b,0,0,1);point(b,2,2,'step',0);if(b===7||b===11)point(b,3,3,'cut');});
      fx(8,'ensemble','3');fx(12,'ensemble','all');
    },
    ({strokes,fx,hook})=>{
      for(const b of [1,3,5,8,10,12,14,15]){
        strokes(b,b<4?[0,2]:[0,1,1.75,2.5,3],'01231','echo',3);
        fx(b,'camera','close');fx(b,'actor','wave');
      }hook(12,'eye');
    },
  ],
  tide:[
    ({every,strand,fx})=>{
      every(b=>{if(b===12)return;
        const tr=b>=4&&b<8?4:0;
        strand(b,tr,b<4?'0123':b<8?'0312':b<10?'01012323':'3210',1000,
          n=>tr!==4||n.pitch!==42,'accent',b===2||b===14?2:1);
      });fx(4,'scene','rain');fx(8,'scene','pixel');fx(13,'scene','tide');
    },
    ({every,strand,fx})=>{
      every(b=>{if(b!==12)strand(b,0,b<4?'0123':b<13?'3210':'0321',950,()=>true,'tap',2);});
      fx(4,'ensemble','1');fx(13,'ensemble','all');
    },
    ({entry,point,strokes,fx})=>{
      entry(0,0,0,0);entry(2,0,1,3);entry(4,0,2,1);entry(6,0,3,4);
      entry(8,0,0,0);entry(9,0,1,3);strokes(10,[0,1,2],'021','cue',2);point(11,2,3,'cut',0);
      entry(13,0,2,2);entry(14,0,0,0);point(15,3.5,1,'cut',-1,0,false,true);
      fx(13,'effect','stars');fx(15,'actor','bow');
    },
    ({strokes,fx,point,hook,chart})=>{
      for(const [b,pattern] of [[1,'0123'],[5,'0312'],[9,'0101']]){
        fx(b-1,'actor','conduct');strokes(b,[0,1,2,3],pattern,'echo');fx(b,'actor','wave');
      }
      point(13,0,0,'accent',0,0,false,true);
      strokes(14,[0,1,2,3],'0123','echo',0);point(15,0,2,'hold',0,4,false,true);hook(14,'finale');
      chart.events.find(e=>e.type==='branch').condition='last';
    },
  ],
};

export function officialChart(music,id,mode,options={}) {
  const {hidden=false}=options;
  const e=LIBRARY.find(r=>r.id===id);
  const m=MODES.indexOf(mode);
  if(!e||m<0)throw Error('unknownSong');
  const chart=blankChart(music,mode,'official');
  const [description,staging]=BRIEFS[e.i][m];
  Object.assign(chart,{scene:e.scene,id,description,staging,author:'FuFumidi',goal:[60,58,65,56][m]});
  const p=pen(music,chart);
  p.fx(0,'scene',e.scene);
  p.fx(0,'actor',['jump','idle','conduct','wave'][m]);
  p.fx(0,'effect',['ripple','none','wind','stars'][m]);
  PARTS[id][m](p);
  if(hidden) {
    // A regional coda is opt-in, with a separate score and no official pair.
    chart.bonus=e.area;
    chart.title=AREAS[e.area][1];
    chart.goal=78;
    const half=p.bars[Math.floor(p.bars.length/2)].at;
    for(const [i,t] of chart.targets.entries()){
      if(t.at<half)continue;
      t.lane=[[2,3,0,1],[3,2,1,0],[1,3,0,2],[1,2,3,0]][e.area][t.lane];
      t.optional=false;
      if(i%3===0)t.lock=true;
    }
    p.fx(Math.floor(p.bars.length/2),'effect',['pulse','ripple','wind','stars'][e.area]);
  }
  chart.targets=sorted(chart.targets.filter(t=>ACTIONS.includes(t.kind)));
  sortEvents(chart.events);
  return options.lanes===6?widen(chart,options):chart;
}
