'use strict';
const W=720,H=1280,BG='#e9e8e0';
const palette=['#c67d64','#ba6194','#bc946f','#d2af66','#bc6e9e','#75a286','#78a5aa','#a282aa','#93a27d','#dfb561'];
const names=['大提琴／低音提琴','大管','低音弦乐','小提琴','中提琴','长笛','双簧管','铜管','定音鼓','打击乐'];
const chapters=['试探','接力','狂舞','收束'];
const narration=[
 [0,'轻手轻脚，先试探几步','低弦拨奏，大管踏拍。'],
 [8,'角落里，有什么东西应了一声','主题悄悄交替。'],
 [16,'脚下一拐，又绕进一条暗道','低弦拾回主题，声部逐个进入。'],
 [26,'更多妖魔探出了头','主题叠起，脚步越跑越快。'],
 [36,'上面照明，下面忙起来','弦乐往前冲，管乐和打击乐加厚。'],
 [43,'群魔乱舞的盛宴','连续的短音，像踩着石砖飞奔。'],
 [50,'大的真的要来了','短促重拍，最后收束。']
];
const serif='"FuFuSerif","Noto Serif CJK SC","Songti SC",SimSun,serif';
const sans='system-ui,"Microsoft YaHei",sans-serif';
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const mix=(a,b,u)=>a+(b-a)*u;
function shade(c,k){return '#'+[1,3,5].map(i=>{const v=parseInt(c.slice(i,i+2),16);return clamp(Math.round(v+(k>0?(255-v)*k:v*k)),0,255).toString(16).padStart(2,'0')}).join('')}
function blend(a,b,u){
 u=clamp(u,0,1);
 return '#'+[1,3,5].map(i=>Math.round(mix(parseInt(a.slice(i,i+2),16),parseInt(b.slice(i,i+2),16),u)).toString(16).padStart(2,'0')).join('');
}
function poly(g,p,c){g.beginPath();g.moveTo(...p[0]);for(let i=1;i<p.length;i++)g.lineTo(...p[i]);g.closePath();g.fillStyle=c;g.fill()}
function line(g,x1,y1,x2,y2,c,w=1){g.beginPath();g.moveTo(x1,y1);g.lineTo(x2,y2);g.strokeStyle=c;g.lineWidth=w;g.stroke()}
function tx(g,s,x,y,size=30,col='#37333b',weight=400,f=serif,align='left'){g.fillStyle=col;g.font=weight+' '+size+'px '+f;g.textAlign=align;g.textBaseline='middle';g.fillText(s,x,y)}
function bt(s,t){if(!s.beats)return s.tempo.beat(t); const a=s.beats;if(t<a[0])return (t-a[0])/(a[1]-a[0]);let lo=0,hi=a.length-1;while(hi-lo>1){const m=(lo+hi)>>1;if(a[m]<=t)lo=m;else hi=m}return lo+(t-a[lo])/(a[hi]-a[lo])}
// Display lanes are parallel in scene space. Their bands never overlap under any camera.
const ORDER=[5,3,4,0,1,2,6,7,8,9], SLOT=[3,4,5,1,2,0,6,7,8,9];
const GAP=73,WIDTHS=[48,47,51,45,44,43,45,48,47,44],U=104,SLOPE=.574;
const BASE=[92,62,39,33,30,25,21,18,13,10],CENTERS=[47,47,35,65,63,74,43,51,35,49];
const TILE_MAX=.69,CHORD_TOL=.094,VIS_GAP=.087;
function prepLane(notes,k,s){
 const events=[];
 for(const n of notes){
   let group=events[events.length-1];
   if(!group||n.b-group.b>CHORD_TOL){
    group={b:n.b,e:n.e,lead:n,notes:[]};events.push(group);
   }
   group.notes.push(n.id);
   group.e=Math.max(group.e,n.e);
   // Strongest voice is the visible height; use median pitch if attacks tie.
   if(n.v>group.lead.v+.045||(Math.abs(n.v-group.lead.v)<.045&&n.p>group.lead.p&&n.p<group.lead.p+8))group.lead=n;
 }
 const tiles=[];
 for(let i=0;i<events.length;i++){
  const o=events[i],next=events[i+1],src=o.lead;
  // Keep a visible rest between chords. Long notes split into capped, separated tile segments.
  const boundary=Math.min(next?next.b:o.e,o.e),e=Math.max(o.b+.018,boundary-Math.min(VIS_GAP,(boundary-o.b)*.2));
  for(let l=o.b;l<e-.008;){
   const r=Math.min(e,l+TILE_MAX);
   const tone=Math.round(clamp((src.p-(s.custom?(s.centerPitch?.[k]??57):CENTERS[k]))/2,-4,6));
   const h=s.custom?Math.max(13,44+tone*7):Math.max(8,BASE[k]+tone*6);
   tiles.push({b:l,e:r,h,lead:src,notes:o.notes,k});
   l=r+VIS_GAP;
  }
 }
 return tiles;
}
function prepare(s){
 if(s.lanes&&s.tiles)return s;
 s.lanes=Array.from({length:s.laneCount??(s.custom?6:10)},()=>[]);
 s.notes.forEach((r,id)=>{const [t,dt,p,v,ch]=r,j=ch%s.lanes.length;s.lanes[j].push({b:bt(s,t),e:bt(s,t+dt),t,dt,p,v,id})});
 s.lanes.forEach(l=>l.sort((a,b)=>a.b-b.b||b.v-a.v||a.p-b.p));
 s.activeLanes=ORDER.filter(k=>s.lanes[k]?.length);
 if(s.custom){
  s.centerPitch=s.lanes.map(l=>{if(!l.length)return 57;const p=l.map(n=>n.p).sort((a,b)=>a-b);return p[p.length>>1]});
  s.slots=new Map(s.activeLanes.map((k,j)=>[k,j-(s.activeLanes.length-1)*.47]));
 }
 s.tiles=s.lanes.map((l,k)=>prepLane(l,k,s));
 return s;
}
function cameraTravel(s,b){
 if(s.mode==='mountain-king-full')return smooth(clamp((b-s.stageBeats[1])/(s.stageBeats[2]-s.stageBeats[1]),0,1));
 return clamp((b-24)/15,0,1);
}
/* Time-addressable framing. A broad, smooth beat-window tracks the active part of
 * the ensemble instead of chasing single notes. This also works for offline export
 * and for arbitrary backwards seeks without depending on the previous frame. */
function focusAt(s,b,frame){
 let sum=0,weightedSlot=0,weightedHeight=0,ensemble=0,attackDensity=0;const laneWeight=Array(10).fill(0);
 const span=6.25;
 for(const k of s.activeLanes){
  const lane=s.tiles[k];let laneSum=0;
  const slot=s.custom?(s.slots.get(k)??0):SLOT[k]-3;
  for(let i=visible(lane,b+span);i>=0;i--){
   const d=lane[i].b-b; if(d<-span)break;
   const tile=lane[i];if(tile.b-tile.lead.b>.001)continue;
   const q=1-Math.abs(d)/span;
   const power=q*q*(3-2*q)*(.58+.42*tile.lead.v);
   laneSum+=power; weightedHeight+=power*tile.h;
  }
  sum+=laneSum;weightedSlot+=laneSum*slot;
  laneWeight[k]=1-Math.exp(-laneSum*.59);ensemble+=laneWeight[k];
  attackDensity+=laneSum*.086;
 }
 const valid=smooth(clamp(sum/3,0,1)),crowd=smooth(clamp((ensemble+attackDensity*.38-1.3)/7.4,0,1));
 const slot=weightedSlot/Math.max(sum,1),height=weightedHeight/Math.max(sum,1);
 const wide=frame.wide, pull=valid*(.8+.2*(1-crowd));
 return {
  zoom:1+valid*mix(mix(.13,.28,wide),mix(-.045,-.14,wide),crowd),
  panX:clamp(-slot*GAP*pull,.0-frame.w*.108,frame.w*.108),
  panY:clamp((-slot*GAP*frame.slope+(height-38)*.56)*pull,-frame.h*.073,frame.h*.073),
  crowd,ensemble,laneWeight
 };
}
const portrait={w:W,h:H,wide:0,slope:SLOPE,bpmX:358,bpmY:1067};
function viewport(width,height,layout){
 const ratio=width/height,wide=layout==='portrait'?0:layout==='wide'?Math.max(.76,smooth(clamp((ratio-W/H)/(.98),0,1))):smooth(clamp((ratio-W/H)/(.98),0,1));
 const scale=ratio<W/H?width/W:height/mix(H,930,wide);
 const w=width/scale,h=height/scale;
 return {w,h,wide,slope:mix(SLOPE,.325,wide)*Math.min(1,2.35/ratio),scale,
  bpmX:mix(w*.497,w-137,wide),bpmY:mix(h*.8336,h-79,wide)};
}
function view(b,k,s,frame=portrait){
 const f=s.custom?0:cameraTravel(s,b),fr=frame.focus,zoom=(1-.14*f)*(fr?.zoom??1);
 const slot=s.custom?(s.slots?.get(k)??0):SLOT[k];
 const opening=s.mode==='mountain-king-full',end=opening?clamp((b-s.stageBeats[3])/(s.stageBeats[4]-s.stageBeats[3])*2.5,0,1):0;
 const x=mix(s.custom?356:171,186,f),y=mix(s.custom?760:729,670,f);
 return {lane:k,end,x:mix(x*frame.w/W,frame.w*(s.custom?.495:.453),frame.wide)+(fr?.panX??0),
    y:mix(y*frame.h/H,frame.h*(s.custom?.585:.595),frame.wide)+(fr?.panY??0),
    right:frame.w,slope:frame.slope,crowd:fr?.crowd??0,laneWeight:fr?.laneWeight[k]??0,
    lateralX:mix(mix(1,.87,f),1.085,frame.wide),v:(slot-(s.custom?0:3))*GAP*(1+frame.wide*.12),width:WIDTHS[k],zoom:zoom*(1+frame.wide*.075),depth:s.custom?.90:mix(1,k<2?.54:.67,f)};
}
// Orthographic camera basis; pitch axis Z is vertical, world XY lies on the floor.
function worldPoint(v,x,y,z){
 const L=v.lateralX,S=v.slope,q=v.zoom;
 return [v.x+q*(x+L*y),v.y+q*(S*(y-x)-z),q*(-L*x+y+S*(1+L)*z)];
}
function floorXY(v,sx,sy){
 const a=(sx-v.x)/v.zoom,b=(sy-v.y)/(v.zoom*v.slope);
 const y=(a+b)/(1+v.lateralX);
 return [y-b,y];
}
function project(b,v,u,l,z){return worldPoint(v,(u-b)*U,v.v+l,z).slice(0,2)}
function tileTop(tile,v){
 const accent=v.end>0&&[0,3,5,7].includes(v.lane)&&tile.lead.v>.65&&(tile.lead.p>=66||tile.lead.p<50)&&(tile.lead.e-tile.lead.b)>.67
   ?v.end*(18+(v.lane===5?Math.max(0,tile.lead.p-70)*1.3:0)):0;
 // Near-zero-duration MIDI attacks read as low sills, not tall knife-edge walls.
 const transient=clamp((tile.e-tile.b-.014)/.092,0,1);
 return Math.max(6, Math.round((mix(8,tile.h*v.depth+accent,transient))/4)*4)
}
const CUBE_FACES=[[0,3,2,1],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]];
const FACE_SHADE=[-.25,.22,-.12,-.24,-.16,-.25];
function area(pts){
 let a=0;for(let i=0;i<pts.length;i++){const p=pts[i],q=pts[(i+1)%pts.length];a+=p[0]*q[1]-q[0]*p[1]}
 return a;
}
function face(queue,pts,col,alpha=1,rule=0,cull=false){
 const a=area(pts);if(Math.abs(a)<1e-5||(cull&&a<0))return;
 if(a<0)pts=pts.slice().reverse();
 const p=pts[0];let q,r,d=0,x1,y1,x2,y2;
 for(let i=1;i<pts.length-1&&Math.abs(d)<1e-9;i++){
  q=pts[i];r=pts[i+1];x1=q[0]-p[0];y1=q[1]-p[1];x2=r[0]-p[0];y2=r[1]-p[1];d=x1*y2-x2*y1;
 }
 if(Math.abs(d)<1e-9)return;
 const z1=q[2]-p[2],z2=r[2]-p[2],dx=(z1*y2-z2*y1)/d,dy=(x1*z2-x2*z1)/d;
 const z=pts.map(p=>p[2]).sort((a,b)=>a-b);
 queue.push({pts,col,alpha,rule,dx,dy,dz:p[2]-dx*p[0]-dy*p[1],
   minX:Math.min(...pts.map(p=>p[0])),maxX:Math.max(...pts.map(p=>p[0])),
   minY:Math.min(...pts.map(p=>p[1])),maxY:Math.max(...pts.map(p=>p[1])),
   z0:z[0],z1:z[z.length-1],avg:z.reduce((a,b)=>a+b,0)/z.length,near:[],inDegree:0});
}
function paintFace(g,f){
 g.save();g.globalAlpha*=f.alpha;g.fillStyle=f.col;g.beginPath();g.moveTo(f.pts[0][0],f.pts[0][1]);
 for(let i=1;i<f.pts.length;i++)g.lineTo(f.pts[i][0],f.pts[i][1]);
 g.closePath();g.fill();g.restore();
}
function faceOverlap(a,b){
 let out=a.pts;
 for(let j=0;j<b.pts.length;j++){
  if(!out.length)return null;
  const p=b.pts[j],q=b.pts[(j+1)%b.pts.length],X=q[0]-p[0],Y=q[1]-p[1];
  const dist=([x,y])=>X*(y-p[1])-Y*(x-p[0]);
  const input=out;out=[];
  let prev=input[input.length-1],d0=dist(prev);
  for(const cur of input){
   const d1=dist(cur);
   if((d0>1e-7)!==(d1>1e-7)){const r=d0/(d0-d1);out.push([mix(prev[0],cur[0],r),mix(prev[1],cur[1],r)]);}
   if(d1>1e-7)out.push(cur);
   prev=cur;d0=d1;
  }
 }
 if(out.length<3||Math.abs(area(out))<.008)return null;
 const c=out.reduce(([x,y],p)=>[x+p[0],y+p[1]],[0,0]);
 return c.map(x=>x/out.length);
}
function paintWorld(g,queue){
 // Only nearby screen tiles can overlap. Compare depths at actual polygon intersections.
 const sorted=queue.slice().sort((a,b)=>a.avg-b.avg||a.rule-b.rule),buckets=new Map();
 for(const a of sorted){
  const nearby=new Set();
  for(let x=Math.floor(a.minX/110);x<=Math.floor(a.maxX/110);x++)
   for(let y=Math.floor(a.minY/110);y<=Math.floor(a.maxY/110);y++){
    const k=x+':'+y,ar=buckets.get(k);
    if(ar){for(const f of ar)nearby.add(f);ar.push(a)}else buckets.set(k,[a]);
   }
  for(const f of nearby){
    if(a.maxX<=f.minX||a.minX>=f.maxX||a.maxY<=f.minY||a.minY>=f.maxY)continue;
    let d;
    if(a.z0>=f.z1-1e-6)d=1;
    else if(a.z1<=f.z0+1e-6)d=-1;
    else{
     const p=faceOverlap(a,f);if(!p)continue;
     d=(a.dx-f.dx)*p[0]+(a.dy-f.dy)*p[1]+a.dz-f.dz;
    }
    if(Math.abs(d)<1e-5)d=a.rule-f.rule;
    if(d===0)continue;
    const back=d>0?f:a,front=d>0?a:f;back.near.push(front);front.inDegree++;
  }
 }
 // Draw farther faces first. On a rare painter cycle retain stable world-depth order.
 let left=sorted.length;
 while(left){
  let hit=false;
  for(const f of sorted){if(f.inDegree!==0)continue;f.inDegree=-1;left--;hit=true;paintFace(g,f);for(const n of f.near)if(n.inDegree>=0)n.inDegree--;}
  if(!hit){
   const f=sorted.find(f=>f.inDegree>=0);f.inDegree=-1;left--;paintFace(g,f);
   for(const n of f.near)if(n.inDegree>=0)n.inDegree--;
  }
 }
}
function mesh(queue,v,verts,col,alpha=1,tone=FACE_SHADE){
 const points=verts.map(p=>worldPoint(v,...p));
 CUBE_FACES.forEach((ids,i)=>face(queue,ids.map(j=>points[j]),shade(col,tone[i]),alpha,1,true));
 return points;
}
function prism(x1,x2,y1,y2,z1,z2){return [[x1,y1,z1],[x2,y1,z1],[x2,y2,z1],[x1,y2,z1],[x1,y1,z2],[x2,y1,z2],[x2,y2,z2],[x1,y2,z2]]}
function ellipsePlane(v,x,y,z,rx,ry,clip=null){
 const coords=[];for(let i=0;i<14;i++){
  const a=2*Math.PI*i/14,dx=x+rx*Math.cos(a);
  coords.push(worldPoint(v,clip?clamp(dx,clip[0],clip[1]):dx,y+ry*Math.sin(a),z));
 }
 return coords;
}
function tileLook(n,b,v){
 const delta=n.b-b,lead=n.lead,rel=b-lead.b;
 const horizon=Math.min(11,4+v.right/(U*v.zoom)*.34);
 const distance=smooth(clamp((Math.abs(delta)-3.8)/horizon,0,1));
 const attack=rel>=0&&rel<.36?Math.exp(-rel*7.4):0;
 const held=rel>=0&&b<=lead.e ? .105 : 0;
 const ink=held+attack*(.18+.09*lead.v);
 const stone=blend('#ddd9cf',BG,distance*.69);
 const front=blend(stone,palette[n.k],ink);
 return {front,tone:[-.25+distance*.17,.043-distance*.021,-.12+distance*.08,-.24+distance*.16,-.15+distance*.10,-.23+distance*.15],shadow:.075-distance*.042,ink};
}
function geom(queue,ground,n,b,v){
 const x=(n.b-b)*U,x2=(n.e-b)*U,h=tileTop(n,v),dy=v.width/2, y=v.v;
 const p=worldPoint(v,x,y-dy,0),q=worldPoint(v,x2,y+dy,0);
 if(q[0]<-45||p[0]>v.right+45)return;
 const look=tileLook(n,b,v),shotX=h*.10,shotY=h*.10;
 const shadow=prism(x-shotX,x2-shotX,y-dy+shotY,y+dy+shotY,0,0);
 ground.push({pts:shadow.slice(0,4).map(p=>worldPoint(v,...p)),color:'rgba(98,93,87,'+look.shadow.toFixed(3)+')'});
 mesh(queue,v,prism(x,x2,y-dy,y+dy,0,h),look.front,1,look.tone);
}
function terrace(queue,n,m,b,v){
 if(!m||m.b<=n.e||m.b-n.e>.42)return;
 const h1=tileTop(n,v),h2=tileTop(m,v),gap=m.b-n.e;
 if(Math.abs(h1-h2)>34||Math.max(h1,h2)>72)return;
 const w=v.width*.49,k=Math.min(gap*.34,.045),x=(n.e-k-b)*U,x2=(m.b+k-b)*U,y=v.v;
 const c1=h1-.8,c2=h2-.8, p0=worldPoint(v,x,y-w,c1),p1=worldPoint(v,x,y+w,c1),p2=worldPoint(v,x2,y+w,c2),p3=worldPoint(v,x2,y-w,c2);
 if(p2[0]<-50||p0[0]>v.right+50)return;
 if(!n.notes.some(id=>m.notes.includes(id))&&n.lead.e+gap<m.lead.b&&gap>.24)return;
 face(queue,[p1,p2,worldPoint(v,x2,y+w,c2-4.5),worldPoint(v,x,y+w,c1-4.5)],'#cfcac0');
 face(queue,[p0,p1,p2,p3],'#e7e4db');
}
function actorSupport(tiles,b){
 // Select one stable surface in the voice's own lane. Never span a gap.
 let lo=0,hi=tiles.length;
 while(lo<hi){const mid=(lo+hi)>>1;if(tiles[mid].b<=b)lo=mid+1;else hi=mid}
 const prev=tiles[lo-1];if(prev&&b-prev.e<=.145)return {tile:prev,idle:b>prev.e};
 return null;
}
const smooth=u=>u*u*(3-2*u);
const twice=u=>4*u*(1-u);
function anchor(n,f=.50){return mix(n.b,n.e,f)}
function actorPose(tiles,b,v){
 let lo=0,hi=tiles.length;
 while(lo<hi){const m=(lo+hi)>>1;if(tiles[m].b<=b+1e-9)lo=m+1;else hi=m}
 const prev=tiles[lo-1],next=tiles[lo];
 if(!prev)return null;
 const from=tileTop(prev,v),local=Math.max(0,b-prev.b),last=tiles[lo-2];
 const recentlyLanded=last&&prev.b-last.e<.87;
 // A short physical release belongs to this *pair* of note tiles, not to a timer.
 const gap=next?next.b-prev.e:Infinity,span=next?next.b-prev.b:Infinity;
 const continuation=next&&next.lead.id===prev.lead.id;
 const flight=next&&!continuation&&gap<.79&&span<1.47?Math.min(.54,span*.83):0;
 if(flight>0&&b>=next.b-flight){
   const f=clamp((b-next.b+flight)/flight,0,1),
     travel=f, arc=twice(f), toward=tileTop(next,v), jump=(34+prev.lead.v*19+Math.min(18,Math.abs(toward-from)*.28)+(v.zoom<.91?7:2))*v.zoom;
   const start=anchor(prev,.37+.13*smooth(clamp((next.b-flight-prev.b)/.15,0,1))),end=anchor(next,.37);
   const u=mix(start,end,travel),surface=[prev,next].find(t=>u>=t.b&&u<=t.e);
   return {mode:'flight',u,z:mix(from,toward,travel),lift:arc*jump,
      roll:(.52+Math.min(.21,gap*.31))*Math.sin(Math.PI*f),
      yaw:.13*Math.sin(Math.PI*f*1.55),squash:0, a:1,
      shadowU:u,shadowTile:surface,shadowZ:surface?tileTop(surface,v):0,liftPx:arc*jump*v.zoom,
      startU:start,endU:end,f,landBeat:next.b,from:prev,to:next};
 }
 if(local<=Math.max(.15,prev.e-prev.b)+.22||continuation&&(next.b-b)<.14){
  const rebound=recentlyLanded?Math.sin(Math.PI*clamp((local-.025)/.14,0,1))*8*Math.exp(-local*3.4):0;
  const squash=recentlyLanded?Math.max(0,1-local/.072)*.16:0;
  const leave=continuation?1:clamp(1-Math.max(0,b-prev.e-.045)/.175,0,1);
  const u=anchor(prev,mix(.37,.50,smooth(clamp(local/.15,0,1))));
  return {mode:rebound>.6?'rebound':'contact',u,z:from,lift:rebound,liftPx:rebound*v.zoom,
     shadowU:u,shadowTile:prev,shadowZ:from,roll:recentlyLanded?-.10*Math.sin(Math.PI*clamp(local/.18,0,1)):0,yaw:0,squash,a:leave,from:prev};
 }
 return null;
}
function cubeWorld(x,y,z,p,side){
 // Pose local model first, then translate lowest vertex to its exact support plane.
 const cr=Math.cos(p.roll??0),sr=Math.sin(p.roll??0),cz=Math.cos(p.yaw??0),sz=Math.sin(p.yaw??0),a=side*.5;
 const vertices=prism(-a,a,-a,a,-a,a);
 const rotated=vertices.map(([u,v,w])=>{
  const h=w*(1-(p.squash??0)),R=u*cr+h*sr,T=h*cr-u*sr;
  return [R*cz-v*sz,R*sz+v*cz,T];
 });
 const low=Math.min(...rotated.map(p=>p[2]));
 return rotated.map(([u,v,w])=>[x+u,y+v,z+w-low]);
}
function actorCube(queue,v,x,y,z,c,p,side){return mesh(queue,v,cubeWorld(x,y,z,p,side),c,p.a??1)}
function cymbals(queue,v,x,y,z,s,p){
 for(const [off,lean] of [[-s*.29,-.31],[s*.29,.30]]){
  const slope=lean+p.roll*.62,r=s*.57,tilt=Math.cos(slope),shift=Math.sin(slope);
  const facePts=(rr,delta)=>Array.from({length:12},(_,i)=>{
   const a=i*2*Math.PI/12,u=rr*Math.cos(a),w=rr*Math.sin(a);
   return worldPoint(v,x+off+u*shift+delta,y+u*tilt,z+r+w);
  });
  face(queue,facePts(r,0),'#9f7c42',p.a,1);
  face(queue,facePts(r*.87,-1.3),'#c6a363',p.a,2);
  face(queue,facePts(r*.21,-2.4),'#8c6d3d',p.a,3);
 }
}
function performer(queue,ground,l,k,b,s,v,markers){
 const p=actorPose(l,b,v);if(!p||p.a<.035)return;
 const d=Math.min(23.5/v.zoom,v.width*.43),x=(p.u-b)*U,y=v.v,z=p.z+p.lift,
   shadowX=(p.shadowU-b)*U,j=clamp(p.liftPx/61,0,1),sb=p.shadowTile;
 const clip=sb?[(sb.b-b)*U,(sb.e-b)*U]:null;
 const sh=ellipsePlane(v,shadowX,y,p.shadowZ+.20,d*(.71+j*.18),d*(.62+j*.10),clip);
 if(sb)face(queue,sh,'rgba(70,57,56,.36)',p.a*(.68-.51*j),3);
 else ground.push({pts:sh,color:'rgba(70,57,56,.065)'});
 if(k===9&&(s.mode==='mountain-king-full'||s.custom&&s.drumLane))cymbals(queue,v,x,y,z,d,p);
 else actorCube(queue,v,x,y,z,palette[k],p,d*mix(1.62,1.43,v.crowd));
 const cue=s.mode==='mountain-king-full'?(b<s.stageBeats[1]?s.motifCue(b):b<s.stageBeats[3]?3:5):b<8?0:b<19?1:b<49?3:5;
 const tag=s.tags?.[p.from.lead.id]??names[k],[xpx,ypx]=worldPoint(v,x,y,z+d*.82);
 if(p.a>.24&&xpx>=-4&&xpx<=v.right+4)markers.push({tag,k,x:xpx,y:ypx,r:d*v.zoom,a:p.a,motif:!s.custom&&k===cue,priority:.63*v.laneWeight+.24*p.from.lead.v+.13*p.a});
}
function collide(a,b,gap=0){
 return a.x<b.x+b.w+gap&&a.x+a.w+gap>b.x&&a.y<b.y+b.h+gap&&a.y+a.h+gap>b.y;
}
function drawMarkers(g,markers,frame,labelMode='auto'){
 const painted=[],avoid=hud(frame);
 const boxes=markers.map(m=>({x:m.x-m.r*.7,y:m.y-m.r*.53,w:m.r*1.4,h:m.r*1.05}));
 const cap=labelMode==='all'?10: frame.w<900?4:5;
 const ranked=markers.map((m,i)=>({...m,i})).sort((a,b)=>(b.motif-a.motif)||(b.priority-a.priority)||a.k-b.k);
 const sorted=labelMode==='all'||ranked.length<=cap+1?ranked.sort((a,b)=>a.k-b.k):ranked;

 for(const m of sorted){
  if(labelMode!=='all'&&ranked.length>cap+1&&painted.length>=cap)break;
  const type=clamp(12/(frame.scale??1),20,27),tag=fitText(g,m.tag,Math.min(153,frame.w*.26),type,600,sans);
  const w=g.measureText(tag).width+30,h=Math.max(31,type*1.47),d=m.r+12;
  const right=m.k%2===0?1:-1;
  const variants=[
   [right,-.70],[right,1.16],[-right,-.70],[-right,1.16],[0,-1.88],[0,1.88],
   [right,-2.1],[-right,-2.1],[right,2.18],[-right,2.18],[right,-3.30],[-right,-3.30],
   [right,3.35],[-right,3.35],[0,-4.2],[0,4.2]
  ];
  const choices=variants.map(([dir,rise])=>{
    return {x:clamp(m.x+(dir>0?d:dir<0?-d-w:-w/2),13,frame.w-w-13),y:clamp(m.y+rise*h,12,frame.h-h-12),w,h};
  });
  const best=choices.find(a=>!collide(a,avoid.avoid,3)&&!collide(a,avoid.bpm,4)&&!painted.some(b=>collide(a,b,5))&&!boxes.some(q=>collide(q,a,5)));
  if(!best)continue;
  const {x,y}=best,ax=clamp(m.x,x+2,x+w-2),ay=clamp(m.y,y+2,y+h-2);
  const dist=Math.hypot(ax-m.x,ay-m.y),fra=Math.min(.54,m.r*.72/Math.max(1,dist));
  g.save(); g.globalAlpha*=mix(.66,1,m.a);
  const c=palette[m.k];line(g,m.x+(ax-m.x)*fra,m.y+(ay-m.y)*fra,ax,ay,shade(c,-.31),1.75);
  g.fillStyle='rgba(247,244,235,.97)';g.fillRect(x,y,w,h);
  g.lineWidth=1.05;g.strokeStyle=shade(c,.14);g.strokeRect(x+.52,y+.52,w-1.04,h-1.04);
  g.beginPath();g.arc(x+10,y+h/2,m.motif?4.4:3.7,0,Math.PI*2);g.fillStyle=shade(c,-.12);g.fill();
  tx(g,tag,x+19,y+h/2,type,'#302c2f',600,sans);g.restore();
  painted.push({...best,label:tag,lane:m.k});
 }
 return painted;
}
function conductor(queue,ground,v,b,sx,sy){
 // The conductor does not jump. The black cube contacts the same world floor;
 // only the baton swings and its pivot stays attached to the cube.
 const [x,y]=floorXY(v,sx,sy),side=26/v.zoom;
 ground.push({pts:ellipsePlane(v,x,y,0,side*.72,side*.66),color:'rgba(59,53,52,.20)'});
 actorCube(queue,v,x,y,0,'#555152',{a:1},side);
 const w=Math.sin(2*Math.PI*b),a=side*.5, t0=[x+a*.53,y+a*.96,side*.29],
   t1=[x+side*(1.59+.14*w),y+side*(1.17+.18*w),side*(.34+.24*w)];
 const p0=worldPoint(v,...t0),p1=worldPoint(v,...t1),dr=1.95;
 face(queue,[[p0[0],p0[1]-dr,p0[2]],[p1[0],p1[1]-dr,p1[2]],[p1[0],p1[1]+dr,p1[2]],[p0[0],p0[1]+dr,p0[2]]],'#6c5646',1,1);
 const tip=Array.from({length:10},(_,i)=>[p1[0]+Math.cos(i*2*Math.PI/10)*2.7,p1[1]+Math.sin(i*2*Math.PI/10)*2.7,p1[2]+.1]);
 face(queue,tip,'#d6b17b',1,2);
}
const FULL_STORY=[
 [0,'轻手轻脚，先试探几步','低弦拨奏，大管踏拍。'],
 [13,'角落里，有什么东西应了一声','主题在管弦声部之间传递。'],
 [29,'脚下一拐，又绕进一条暗道','节拍渐紧，脚步依旧轻。'],
 [40,'暗处的声音，也跑了过来','短音轮换，旋律逐渐向前。'],
 [53,'这条路，又被踩了一遍','动机回来，句尾向下收。'],
 [61,'更多妖魔探出了头','主题叠起，脚步越跑越快。'],
 [74,'贴着墙跑，也藏不住脚步','弦乐交接，木管逐个加入。'],
 [85,'上面照明，下面忙起来','上方声部铺路，下面追赶。'],
 [98,'群魔乱舞的盛宴','弦乐密集重复，铜管打击乐加厚。'],
 [113,'乱舞变成了狂舞','原主题回来，重拍越来越逼近。'],
 [127.5,'大的真的要来了','重拍错落，最后齐奏收束。']
];
function fitText(g,text,max,size,weight=400,face=serif){
 g.font=weight+' '+size+'px '+face;
 if(g.measureText(text).width<=max)return text;
 const chars=Array.from(text);let a=0,b=chars.length;
 while(b-a>1){const m=(a+b)>>1;if(g.measureText(chars.slice(0,m).join('')+'…').width<=max)a=m;else b=m}
 return chars.slice(0,a).join('')+'…';
}
function hud(frame){
 const wide=frame.wide,dx=mix(0,8,wide),dy=mix(0,-77,wide),x=47+dx, width=Math.min(640,frame.w-x-36);
 return {dx,dy,x,width,avoid:{x:Math.max(0,x-17),y:93+dy,w:width,h:205},bpm:{x:frame.bpmX-133,y:frame.bpmY-39,w:252,h:82}};
}
function overlay(g,t,b,s,frame){
 const p=hud(frame);
 g.save();g.translate(p.dx,p.dy);
 // Keep the left caption legible when high lanes pass behind it, without obscuring the geometry on the right.
 const mask=g.createLinearGradient(0,0,p.width,0);mask.addColorStop(0,'rgba(233,232,224,.96)');mask.addColorStop(.66,'rgba(233,232,224,.84)');mask.addColorStop(1,'rgba(233,232,224,0)');
 g.save();g.fillStyle=mask;g.fillRect(0,90,p.width,213);g.restore();
 const xs=[51,277,420,531,584],durBeat=bt(s,s.duration),limits=s.chapters?s.chapters.map(x=>bt(s,x)):s.custom?[0,durBeat/4,durBeat/2,durBeat*.75,durBeat]:[0,20,34,50,57];
 let phase=0;for(let j=1;j<limits.length-1;j++)if(b>=limits[j])phase=j;
 tx(g,'FuFumidi · 交响可视化',47,118,23,'#403944',600,sans);
 if(!s.custom&&(b<-.35||s.mode==='mountain-king-full'&&t<2.25)){g.restore();return;}
 for(let i=0;i<4;i++){
  const x=xs[i],end=xs[i+1]-4;
  tx(g,s.custom?'段 '+(i+1):chapters[i],(x+end)/2,163,23,i===phase?'#403944':'#7d7772',i===phase?700:400,serif,'center');
  line(g,x,184,end,184,i===phase?'#403944':'#c7c3b9',i===phase?2.6:1.3);
  if(i===phase){const u=clamp((b-limits[i])/(limits[i+1]-limits[i]),0,1);g.fillStyle='#403944';g.beginPath();g.arc(x+2+(end-x-4)*u,184,2.7,0,Math.PI*2);g.fill()}
 }
 const story=s.mode==='mountain-king-full'?FULL_STORY:narration, counter=s.mode==='mountain-king-full'?t:b;let words=story[0];for(const n of story)if(counter>=n[0])words=n;
 tx(g,fitText(g,s.custom?s.title:words[1],p.width-47,37,700),48,225,37,'#39343c',700);
 tx(g,s.custom?'本地 MIDI · 音高、时值和速度实时映射。':words[2],49,275,29,'#5f5856');
 g.restore();
}
function endCard(g,t,s,frame){
 const w=618,h=646,x=(frame.w-w)/2,y=(frame.h-h)/2;
 g.fillStyle='#e2dfd5';g.fillRect(x,y,w,h);g.strokeStyle='#d4d0c5';g.lineWidth=1.2;g.strokeRect(x,y,w,h);
 const trim=[];
 for(let j=0;j<6;j++)for(const [dy,k] of [[33,j],[h-39,(j+5)%10]]){
  const v={x:x+48+j*102,y:y+dy,zoom:1,lateralX:1,slope:frame.slope};
  actorCube(trim,v,0,0,0,palette[k],{a:.57},12);
 }
 paintWorld(g,trim);
 tx(g,'山魔王的宫殿',x+44,y+194,54,'#352d31',800);
 tx(g,'In the Hall of the Mountain King',x+46,y+247,23,'#544d48');
 tx(g,'《培尔·金特》第一组曲',x+46,y+300,28,'#544d48');
 tx(g,'Op. 46, No. 4',x+46,y+334,24,'#544d48');
 tx(g,'格里格 作曲',x+w-44,y+430,29,'#544d48',700,serif,'right');
 tx(g,'FuFumidi · MIDI 动态可视化',x+w-44,y+481,24,'#544d48',400,serif,'right');
 tx(g,'独立编配与渲染',x+w-44,y+521,21,'#69615a',400,serif,'right');
}
function nowBpm(s,t,b){
 if(!s.beats)return Math.round(s.tempo.bpm(t));
 const a=s.beats,i=clamp(Math.floor(b),0,a.length-2),j=Math.min(a.length-2,i+1);
 return Math.round(mix(60/(a[i+1]-a[i]),60/(a[j+1]-a[j]),clamp(b-i,0,1)));
}
function visible(tiles,end){
 let lo=0,hi=tiles.length;while(lo<hi){const m=(lo+hi)>>1;if(tiles[m].b<=end)lo=m+1;else hi=m}
 return lo-1;
}
function render(g,t,s,frame=portrait,options={}){
 prepare(s);const b=bt(s,clamp(t,0,s.duration)),out=s.custom?0:s.mode==='mountain-king-full'?clamp((t-143.95)/1.35,0,1):clamp((t-(s.duration-3.75))/1.15,0,1);
 if(options.focus!==false)frame={...frame,focus:focusAt(s,b,frame)};
 const {w,h,wide}=frame;
 g.fillStyle=BG;g.fillRect(0,0,w,h);
 let labels=[];
 if(out<1){
 g.save();g.globalAlpha=1-out;
 const z=1-out*.62;g.translate(w*.50*(1-z),h*.52*(1-z));g.scale(z,z);
 const markers=[],queue=[],ground=[];
 const intro=s.mode==='mountain-king-full'?smooth(clamp((t-.75)/1.75,0,1)):1;
 for(const k of s.activeLanes){
   const l=s.tiles[k],v=view(b,k,s,frame);
   const offset=v.x+v.v*v.zoom*v.lateralX,vel=U*v.zoom;
   const near=b+(-145-offset)/vel,far=b+(w+145-offset)/vel;
   for(let i=visible(l,far);i>=0;i--){const n=l[i];if(n.e<near)break;if([2,5,6,8].includes(k)&&(!s.custom||s.terraces))terrace(queue,n,l[i+1],b,v);geom(queue,ground,n,b,v)}
   performer(queue,ground,l,k,b,s,v,markers);
 }
 const u=cameraTravel(s,b);
 if(!s.custom&&(s.mode!=='mountain-king-full'||t>=6)){
  const v=view(b,s.activeLanes[0]??0,s,frame);
  conductor(queue,ground,v,b,mix(s.custom?w*.79:mix(488,536,u),w*.81,wide),mix(s.custom?h*.767:mix(909,875,u)*h/H,h*.74,wide));
 }
 g.save();g.globalAlpha*=intro;
 for(const shadow of ground)poly(g,shadow.pts.map(p=>p.slice(0,2)),shadow.color);
 paintWorld(g,queue);
 if(options.labels!==false&&intro>.2)labels=drawMarkers(g,markers,frame,options.labels);
 g.restore();
 g.restore();
 g.save();g.globalAlpha=1-out;
 overlay(g,t,b,s,frame);
 const v=nowBpm(s,t,b),{bpmX:xx,bpmY:yy}=frame;
 if(wide>.1){const mask=g.createRadialGradient(xx,yy,24,xx,yy,149);mask.addColorStop(0,'rgba(233,232,224,.96)');mask.addColorStop(.52,'rgba(233,232,224,.79)');mask.addColorStop(1,'rgba(233,232,224,0)');g.fillStyle=mask;g.fillRect(xx-151,yy-93,302,186);}
 tx(g,'每分钟',xx-56,yy+1,23,'#69635e',400,serif,'right');tx(g,''+v,xx,yy,65,'#3f3941',700,serif,'center');tx(g,'BPM',xx+53,yy+3,24,'#5d5257');
 g.restore();
 }
 if(out>0){g.save();g.globalAlpha=out;endCard(g,t,s,frame);g.restore()}
 return {labelCount:labels.length,labels,viewport:{width:w,height:h},focus:frame.focus??null};
}
const num=(x,d)=>Number.isFinite(Number(x))?Number(x):d;
function tempoClock(values, fallbackBpm=120){
 const raw=Array.isArray(values)?values:[];
 const map=new Map([[0,clamp(fallbackBpm,1,1200)]]);
 for(const m of raw){
   if(!m||typeof m!=='object')continue;
   const t=Array.isArray(m)?num(m[0],NaN):num(m.time??m.start??m.startSec??m.seconds,NaN);
   const bpm=Array.isArray(m)?num(m[1],NaN):num(m.bpm??(m.microsecondsPerQuarter?6e7/m.microsecondsPerQuarter:undefined),NaN);
   if(t>=0&&bpm>0)map.set(t,clamp(bpm,1,1200));
 }
 const points=[...map].sort((a,b)=>a[0]-b[0]).map(([time,bpm])=>({time,bpm,beat:0}));
 for(let i=1;i<points.length;i++){const a=points[i-1],b=points[i];b.beat=a.beat+(b.time-a.time)*a.bpm/60}
 const point=t=>{let lo=0,hi=points.length;while(hi-lo>1){const i=(lo+hi)>>1;if(points[i].time<=t)lo=i;else hi=i}return points[lo];};
 return {bpm:t=>point(t).bpm,beat:t=>{const a=point(t);return a.beat+(t-a.time)*a.bpm/60},points};
}
function family(n,pitch,source){
 if(n.isDrum||n.channel===9)return pitch<43?8:9;
 if(n.program==null&&n.instrument==null)return source%6;
 const p=Math.round(num(n.program??n.instrument,0));
 if(p===47)return 8;
 if(p===45)return 0;
 if(p===42||p===43)return 2;
 if(p===40)return 3;
 if(p===41)return 4;
 if(p===70)return 1;
 if(p===73||p===72||p===74||p===75||p===76||p===77||p===78||p===79)return 5;
 if(p>=64&&p<80)return 6;
 if(p>=56&&p<64)return 7;
 if(p>=112&&p<=119)return p%2?8:9;
 if(p===48||p===49||p===50||p===51)return pitch<54?2:3;
 return [3,4,6,7,0,1][source%6];
}
const GM=[
 '钢琴','明亮钢琴','电三角钢琴','酒吧钢琴','电钢琴','合唱电钢琴','羽管键琴','击弦古钢琴',
 '钢片琴','钟琴','音乐盒','颤音琴','马林巴','木琴','管钟','扬琴',
 '拉杆风琴','打击风琴','摇滚风琴','教堂管风琴','簧风琴','手风琴','口琴','班多钮手风琴',
 '尼龙弦吉他','钢弦吉他','爵士电吉他','清音电吉他','闷音电吉他','过载吉他','失真吉他','吉他泛音',
 '原声贝斯','指弹电贝斯','拨片电贝斯','无品贝斯','击弦贝斯','勾弦贝斯','合成贝斯','合成贝斯 II',
 '小提琴','中提琴','大提琴','低音提琴','颤弓弦乐','拨弦弦乐','竖琴','定音鼓',
 '弦乐合奏','慢弦乐','合成弦乐','合成弦乐 II','合唱','人声','合成人声','管弦重音',
 '小号','长号','大号','弱音小号','圆号','铜管合奏','合成铜管','合成铜管 II',
 '高音萨克斯','中音萨克斯','次中音萨克斯','上低音萨克斯','双簧管','英国管','大管','单簧管',
 '短笛','长笛','竖笛','排箫','吹瓶','尺八','口哨','陶笛',
 '方波主音','锯齿主音','汽笛主音','颤音主音','琴音主音','人声主音','五度主音','低音主音',
 '新世纪音垫','暖音垫','复音垫','合唱音垫','弓弦音垫','金属音垫','光环音垫','扫频音垫',
 '雨声合成','音轨合成','晶莹合成','气氛合成','明亮合成','鬼魅合成','回声合成','科幻合成',
 '西塔琴','班卓琴','三味线','筝','卡林巴','风笛','民间提琴','唢呐',
 '铃铛','阿果果铃','钢鼓','木鱼','太鼓','嗵鼓','合成鼓','反向镲',
 '吉他擦弦','呼吸声','海浪','鸟鸣','电话铃','直升机','掌声','枪声'
];
const authoredNames=['低弦拨奏','大管','低音弦乐','小提琴','中提琴','长笛','双簧管','铜管','定音鼓','打击乐'];
const permittedLabel=(x)=>Array.from(String(x??'').replace(/[\x00-\x1f\x7f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,' ').trim().replace(/\s+/g,' ')).slice(0,27).join('');
function drumLabel(p){
 if(p===35||p===36)return '底鼓';
 if([37,38,39,40].includes(p))return p===39?'拍手':'军鼓';
 if([42,44,46].includes(p))return '踩镲';
 if([49,51,52,53,55,57,59].includes(p))return '镲片';
 if([41,43,45,47,48,50].includes(p))return '嗵鼓';
 if(p===54)return '铃鼓';
 if(p===56)return '牛铃';
 if(p>=60&&p<=64)return '手鼓';
 if(p===80||p===81)return '三角铁';
 return '打击乐';
}
function noteLabel(a,p,k,authored,tracks){
 if(a.isDrum===true||Number(a.channel)===9)return drumLabel(p);
 if(authored&&a.program==null)return authoredNames[k];
 const raw=a.program??a.instrumentProgram??a.instrument;
 if(raw!=null&&raw!==''&&Number.isInteger(Number(raw))&&GM[Number(raw)])return GM[Number(raw)];
 const tr=tracks.get(String(a.track??a.trackId??''));
 const label=permittedLabel(a.instrumentName??tr?.instrument??a.trackName??tr?.name);
 if(label)return label;
 if(a.channel!=null&&Number.isInteger(Number(a.channel)))return 'MIDI 通道 '+(Number(a.channel)+1);
 if(a.track!=null&&Number.isInteger(Number(a.track)))return '音轨 '+(Number(a.track)+1);
 return 'MIDI 音色';
}
function prepareOrchestraSong(song={},options={}){
 if(!song||typeof song!=='object')song={};
 const mode=String(song.preset??options.preset??'auto'), authored=(mode==='mountain-king'||mode==='mountain-king-full');
 const inputs=Array.isArray(song.notes)?song.notes:[];
 const tracks=new Map((Array.isArray(song.tracks)?song.tracks:[]).map((tr,i)=>[String(tr.index??tr.id??i),tr]));
 let drumLane=false;const notes=[],tags=[],sourceId=new Map(),sources=Array.from({length:10},()=>new Set());
 let duration=0;
 for(const n of inputs){
   if(!n||typeof n!=='object')continue;
   const a=Array.isArray(n)?{start:n[0],duration:n[1],pitch:n[2],velocity:n[3],lane:n[4]}:n;
   const t=num(a.start??a.time??a.startSec,-1),len=num(a.duration??a.durationSec, num(a.end??a.endSec,t)-t);
   if(t<0||len<=0)continue;
   const p=clamp(Math.round(num(a.pitch??a.note??a.midi,60)),0,127),rawV=num(a.velocity??a.vel,.78);
   if(rawV<=0)continue;
   const v=clamp(rawV>1?rawV/127:rawV,0,1);
   const key=String(a.track??a.trackId??'')+':'+String(a.channel??'');
   if(!sourceId.has(key))sourceId.set(key,sourceId.size);
   const k=a.lane!=null?clamp(Math.round(num(a.lane,0)),0,9):family(a,p,sourceId.get(key));
   notes.push([t,len,p,v,k]);tags.push(noteLabel(a,p,k,authored,tracks));if(k===9&&(a.isDrum||a.channel===9))drumLane=true;sources[k].add(key);duration=Math.max(duration,t+len);
 }
 const tt=tempoClock(song.tempoMap??song.tempos,num(song.bpm,120));
 const beats=Array.isArray(song.beats)&&song.beats.length>=2?song.beats.slice():null;
 const result={notes,tags,beats,tempo:tt,duration:Math.max(duration,num(song.duration??song.durationSec,0)),custom:!authored,mode,title:String(song.title??'本地 MIDI').slice(0,45),laneCount:10,sources,drumLane,terraces:options.terraces===true};
 result.duration=Math.max(result.duration,.05);
 if(mode==='mountain-king-full'){
   result.chapters=[0,61,98,127.5,144.5];
   result.stageBeats=result.chapters.map(t=>bt(result,t));
   result.motifCue=b=>[1,13,29,40,53].filter(t=>b>=bt(result,t)).length%2?0:1;
 }
 result.lanes=null;
 return prepare(result);
}
function drawOrchestra(ctx,seconds,prepared,width,height,options={}){
 const w=Number(width),h=Number(height);
 if(!(w>0&&h>0&&Number.isFinite(w+h)))return;
 const sw=options.layout==='portrait'?Math.min(w,h*W/H):w,sh=options.layout==='portrait'?Math.min(h,w*H/W):h;
 const frame=viewport(sw,sh,options.layout);
 ctx.save();
 try{
  if(!options.useCurrentTransform)ctx.setTransform(1,0,0,1,0,0);
  ctx.globalAlpha=1;
  ctx.beginPath();ctx.rect(0,0,w,h);ctx.clip();
  if(sw!==w||sh!==h){ctx.fillStyle=BG;ctx.fillRect(0,0,w,h);ctx.translate((w-sw)/2,(h-sh)/2);}
  ctx.scale(frame.scale,frame.scale);
  return render(ctx,clamp(num(seconds,0),0,prepared.duration),prepared,frame,options);
 }finally{ctx.restore()}
}
function createOrchestra(target,options={}){
 const ctx=target&&typeof target.getContext==='function'?target.getContext('2d'):target;
 if(!ctx||typeof ctx.fillRect!=='function'||!ctx.canvas)throw new TypeError('Orchestra requires a Canvas 2D target');
 const cn=ctx.canvas; let disposed=false,active=prepareOrchestraSong({},options),n=0;
 function setSong(song){if(disposed)return null;active=prepareOrchestraSong(song,options);return getState(0);}
 function resize(width,height,dpr=1){
  if(disposed)return;
  const r=clamp(num(dpr,1),.5,4),w=Math.round(num(width,cn.width)*r),h=Math.round(num(height,cn.height)*r);
  if(w>0&&h>0&&(cn.width!==w||cn.height!==h)){cn.width=w;cn.height=h;renderAt(n);}
 }
 function renderAt(seconds){
   if(disposed)return;
   n=clamp(num(seconds,0),0,active.duration);
   return drawOrchestra(ctx,n,active,cn.width,cn.height,options);
 }
 function getState(seconds=n){
    const t=clamp(num(seconds,n),0,active.duration),b=bt(active,t);
    const actors=[];
    for(let k=0;k<active.tiles.length;k++){
      const p=actorPose(active.tiles[k],b,view(b,k,active));
      if(p&&p.a>.03)actors.push({lane:k,phase:p.mode,lift:p.liftPx,roll:p.roll,label:active.tags[p.from.lead.id]});
    }
    return {time:t,beat:b,bpm:nowBpm(active,t,b),duration:active.duration,noteCount:active.notes.length,activeLanes:active.activeLanes.slice(),actors};
 }
 function destroy(){disposed=true;active=null;}
 return Object.freeze({setSong,renderAt,resize,getState:seconds=>disposed?null:getState(seconds),destroy});
}

export {createOrchestra,prepareOrchestraSong,drawOrchestra, worldPoint, floorXY, cubeWorld, viewport, focusAt, tileLook, W,H,bt,prepare,render,actorSupport,actorPose,view,project,tileTop,GAP,TILE_MAX};
