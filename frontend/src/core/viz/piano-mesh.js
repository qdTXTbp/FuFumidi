// The instrument is 52 keys across. X is measured in white-key pitches,
// Y (back to front) and Z (height) in lengths of a white key. Vertices,
// light occluders and pointer picking use the same physical dimensions.
import { WHITE_MIDI } from '../viz.js';
export const dimensions = Object.freeze({
  whiteLength:150, whitePitch:23.5, blackLength:100, blackHeight:13,
  whiteTravel:9.5, blackTravel:8.5, blackHalfWidth:.289, blackTop:.251,
  whiteHalfWidth:.485, shoulder:.202,
});
const D=dimensions;
export const keyAngle = black => Math.asin(black ? D.blackTravel/D.blackLength : D.whiteTravel/D.whiteLength);
export const blackTip = D.blackLength/D.whiteLength;
export const blackRise = D.blackHeight/D.whiteLength;
export function pianoGroups() {
  const groups=Array.from({length:5},()=>[]);
  WHITE_MIDI.forEach((m,i)=>{
    const left=m-WHITE_MIDI[i-1]===2, right=WHITE_MIDI[i+1]-m===2;
    const mask=+left+2*right;
    groups[mask].push(m,i+.5,0,mask);
    if(right) groups[4].push(m+1,i+1,1,0);
  });
  return groups.filter(g=>g.length).map(info=>({
    instances:new Float32Array(info), vertices:keyMesh(info[2]===1,info[3]),
  }));
}

// Tessellate each distinct cap profile just once. The shoulder is the cutout
// beside an accidental. Longitudinal rails continue over the rounded lip.
function keyMesh(black,mask) {
  const out=[];
  const top=black?blackRise:0;
  const bottom=black?-.002:-.083;
  const end=black?blackTip:.999;
  const half=black?D.blackTop:D.whiteHalfWidth;
  const bevel=black?.044:.024;
  const round=black?.026:.009;
  const left=(mask&1)?-D.shoulder:-half, right=(mask&2)?D.shoulder:half;
  const endOfNotch=blackTip+.008;
  function face(a,b,c,d) { out.push(...a,...b,...c,...a,...c,...d); }
  function row(l,r,y,z,angle,cut=0) {
    const a=l+cut,b=r-cut, nz=Math.cos(angle),ny=Math.sin(angle);
    const vertex=(x,drop,nx)=>[x,y,z-drop,nx,ny*Math.sqrt(1-nx*nx),nz*Math.sqrt(1-nx*nx)];
    const rail=(side,u)=>[vertex(u,bevel*.147,side*.93),
      vertex(u-side*bevel*.28,bevel*.05,side*.61),vertex(u-side*bevel,0,0)];
    const flare=black?D.blackHalfWidth-D.blackTop:0;
    return [[a-flare,y,bottom,-1,0,0],...rail(-1,a),...rail(1,b).reverse(),[b+flare,y,bottom,1,0,0]];
  }
  function strip(a,b){
    for(let j=0;j<a.length-1;j++) face(a[j],a[j+1],b[j+1],b[j]);
  }
  let last=row(left,right,0,top,0);
  if (!black) {
    const back=row(left,right,endOfNotch,top,0);
    strip(last,back);
    last=row(-half,half,endOfNotch,top,0);
    // Inner walls at the step are revealed when the neighbouring key moves.
    for(const side of [-1,1]) {
      if(!(mask&(side<0?1:2)))continue;
      const wall=(x,z)=>[side*x,endOfNotch,z,0,-1,0];
      face(wall(D.shoulder,bottom),wall(half,bottom),wall(half,top),wall(D.shoulder,top));
    }
  }
  const edge=row(-half,half,end-round,top,0);
  strip(last,edge);last=edge;
  for(let j=1;j<=8;j++){
    const angle=j*Math.PI/16;
    const r=1-Math.cos(angle);
    const next=row(-half,half,end-round+round*Math.sin(angle),top-round*r,angle,(black?.033:.018)*r);
    strip(last,next);last=next;
  }
  const lip=(x,y,z)=>[x,y,z,0,1,0];
  const a=black?D.blackHalfWidth:half, b=last.at(-2)[0];
  face(lip(-b,end,top-round),lip(b,end,top-round),lip(a,end,bottom),lip(-a,end,bottom));
  return new Float32Array(out);
}
