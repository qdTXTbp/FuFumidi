import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initialView,transformView,viewCSS,viewAngle,panelBounds,movePanel,sizePanel,
} from '../src/core/viz/view-motion.js';

test('inspection keeps the same point under the cursor through pan, zoom and rotation',()=>{
  const pose={x:.12,y:-.12,zoom:1.5,angle:30};
  const from={x:95,y:63},to={x:16,y:35};
  const next=transformView(pose,from,to,1.2,70,900,400);
  const local=(a,p)=>{
    const t=-p.angle*Math.PI/180,x=a.x-p.x*900,y=a.y-p.y*400;
    return [(x*Math.cos(t)-y*Math.sin(t))/p.zoom,(y*Math.cos(t)+x*Math.sin(t))/p.zoom];
  };
  const [ax,ay]=local(from,pose),[bx,by]=local(to,next);
  assert.ok(Math.hypot(bx-ax,by-ay)<1e-10);
  assert.equal(next.angle,100);
  assert.equal(viewAngle(375),15);
  assert.equal(viewAngle(-192),168);
  assert.deepEqual(pose,{x:.12,y:-.12,zoom:1.5,angle:30});
});

test('inspection is reversible with bounded scale and no write to the renderer',()=>{
  const zero={x:0,y:0};
  assert.equal(transformView(initialView(),zero,zero,17,0,640,480).zoom,5);
  assert.equal(transformView(initialView(),zero,zero,.01,0,640,480).zoom,.5);
  assert.equal(viewCSS(initialView()),'translate(0%,0%) rotate(0deg) scale(1)');
});

test('free panel snaps to the nearest edge, optional modifier bypasses magnetism',()=>{
  const a={x:210,y:95,w:400,h:330};
  assert.deepEqual(movePanel(a,-208,0,900,720),{x:8,y:95,w:400,h:330,dock:'left'});
  assert.equal(movePanel(a,281,0,900,720).dock,'right');
  assert.equal(movePanel(a,0,-79,900,720).dock,'top');
  assert.equal(movePanel(a,0,289,900,720).dock,'bottom');
  assert.equal(movePanel(a,0,289,900,720,false).dock,'free');
  assert.equal(movePanel(a,42,50,900,720).x,250);
});

test('docked resize keeps the attached edge and panel stays accessible after large DPI changes',()=>{
  const a=panelBounds({x:87,y:144,w:420,h:200,dock:'right'},1200,850);
  const b=sizePanel(a,-88,136,1200,850);
  assert.equal(a.x+a.w,b.x+b.w);
  assert.ok(b.w>a.w&&b.h>a.h);
  const c=panelBounds({...a,dock:'bottom'},1200,850);
  const d=sizePanel(c,0,-70,1200,850);
  assert.equal(d.h,c.h+70);
  assert.equal(d.y+d.h,c.y+c.h);
  for(const [w,h] of [[710,580],[320,350],[800,450],[1920,1080]]){
    const p=panelBounds(d,w,h);
    assert.ok(p.x>=8&&p.y>=8&&p.x+p.w<=w-8&&p.y+p.h<=h-8);
  }
  assert.equal(panelBounds({...a,dock:'bad'},912,789).dock,'free');
});
