// Temporary viewport inspection lives outside the musical renderer. Nothing
// here changes the MIDI, the playback clock, or the exported frame geometry.
const clamp=(v,low,high)=>Math.min(high,Math.max(low,v));
const numeric=(v,otherwise=0)=>Number.isFinite(v)?v:otherwise;
export const initialView=()=>({x:0,y:0,zoom:1,angle:0});
export const viewAngle=angle=>((numeric(angle)%360+540)%360)-180;
export const viewZoom=value=>clamp(numeric(value,1),.5,5);
export function transformView(pose,origin,to,ratio,angle,width,height){
  // origin and to are viewport points measured from the centre in CSS pixels.
  // Apply the incremental transform around that point. The pointer remains
  // anchored even when the image was already translated, enlarged or rotated.
  const zoom=viewZoom(pose.zoom*ratio);
  const r=zoom/pose.zoom,a=viewAngle(angle)*Math.PI/180;
  const cos=r*Math.cos(a),sin=r*Math.sin(a);
  const dx=pose.x*width-origin.x,dy=pose.y*height-origin.y;
  const x=(to.x+dx*cos-dy*sin)/Math.max(1,width);
  const y=(to.y+dx*sin+dy*cos)/Math.max(1,height);
  const bound=Math.min(.42+zoom*.35,2);
  return {x:clamp(x,-bound,bound),y:clamp(y,-bound,bound),zoom,angle:viewAngle(pose.angle+angle)};
}
export function viewCSS(pose){
  return 'translate('+pose.x*100+'%,'+pose.y*100+'%) rotate('+pose.angle+'deg) scale('+pose.zoom+')';
}

const rim=8;
export const docked=value=>['left','right','top','bottom'].includes(value)?value:'free';
export function panelBounds(rect,width,height){
  const maxW=Math.max(1,Math.min(width-2*rim,width*.96));
  const maxH=Math.max(1,Math.min(height-2*rim,height*.86));
  const w=Math.round(clamp(numeric(rect.w,560),Math.min(330,maxW),maxW));
  const h=Math.round(clamp(numeric(rect.h,260),Math.min(162,maxH),maxH));
  const dock=docked(rect.dock);
  const x=dock==='left'?rim:dock==='right'?width-w-rim:numeric(rect.x);
  const y=dock==='top'?rim:dock==='bottom'?height-h-rim:numeric(rect.y);
  return {x:Math.round(clamp(x,rim,Math.max(rim,width-w-rim))),y:Math.round(clamp(y,rim,Math.max(rim,height-h-rim))),w,h,dock};
}
export function movePanel(rect,dx,dy,width,height,snap=true){
  const a=panelBounds({...rect,x:rect.x+dx,y:rect.y+dy,dock:'free'},width,height);
  if(!snap)return a;
  const distances=[
    ['left',a.x-rim],['right',width-rim-a.w-a.x],
    ['top',a.y-rim],['bottom',height-rim-a.h-a.y]
  ];
  const [edge,dist]=distances.sort((a,b)=>a[1]-b[1])[0];
  if(dist<13)a.dock=edge;
  const midX=(width-a.w)*.5,midY=(height-a.h)*.5;
  if(Math.abs(a.x-midX)<6)a.x=midX;
  if(Math.abs(a.y-midY)<6)a.y=midY;
  return panelBounds(a,width,height);
}
export function sizePanel(rect,dx,dy,width,height){
  const w=rect.dock==='right'?rect.w-dx:Math.min(rect.w+dx,width-rect.x-rim);
  const h=rect.dock==='bottom'?rect.h-dy:Math.min(rect.h+dy,height-rect.y-rim);
  return panelBounds({...rect,w,h},width,height);
}
