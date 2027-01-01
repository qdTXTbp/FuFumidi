import { intervalTree, nextLive, visitWindow } from '../event-window.js';
import {sourceIndex,indexedWindow} from '../midi-index.js';
import { ensurePm, noise, pedalRelease, vizTrackColor } from '../viz.js';
import { frameColorResolver, mixHex } from './state/colors.js';
import { keyCentre, keyMotion, clip } from './piano.js';

// Keep *all* attacks even on repeated or overlapping keys. The prefix max lets
// us seek past old polyphony without losing a long note under a later short one.
export function indexPerformance(song,pedal,bounds=null) {
  const result = new Map();
  if (!song?.tracks) return result;
  const sustain = pedal && !bounds ? pedalRelease(song) : null;
  const melodic = song.tracks.filter(t => t.notes?.length);
  song.tracks.forEach((track,i) => {
    if (!track.notes?.length) return;
    const trackIndex = melodic.length > 1 ? melodic.indexOf(track) : undefined;
    const color = vizTrackColor(song,i);
    const derived=bounds?sourceIndex(track.notes):null;
    function add(n,j) {
      const pitch=n.midi;
      if (!Number.isInteger(pitch) || pitch<21 || pitch>108 || n.muted || n.vel===0 || !(n.end>n.start)) return;
      if (!result.has(pitch)) result.set(pitch,[]);
      const start=song.baseSec(n.start), up=song.baseSec(n.end);
      const release=pedal&&derived?.sustained?derived.sustained[j]:sustain?sustain(n,track):n.end;
      result.get(pitch).push({pitch, trackIndex, channel:(n.ch??track.ch??0)&15, color, vel:n.vel??90, tick:n.start,
        upTick:n.end, start, up, end:release===n.end?up:song.baseSec(release)});
    }
    if(derived)indexedWindow(track.notes,derived,pedal,bounds.from,bounds.to,add);
    else track.notes.forEach(add);
  });
  for (const list of result.values()) {
    list.sort((a,b)=>a.start-b.start || (a.trackIndex??0)-(b.trackIndex??0));
    const nextStrike=new Map();
    for(let i=list.length-1;i>=0;i--){
      const item=list[i];
      item.end=Math.max(item.up,Math.min(item.end,nextStrike.get(item.channel)??Infinity));
      nextStrike.set(item.channel,item.start);
    }
    Object.defineProperty(list,'windowIndex',{value:intervalTree(list)});
  }
  return result;
}
export function firstVisible(list, time) {
  return nextLive(list,list.windowIndex,time,0,true);
}

function shape(ctx,x,y,w,h,cut,style) {
  ctx.beginPath();
  if (style==='crystal' || style==='ember') {
    const a=Math.min(cut,h*.5), b=Math.min(h*.5,style==='ember'?w*.9:cut);
    ctx.moveTo(x+cut,y); ctx.lineTo(x+w-cut,y);
    ctx.lineTo(x+w,y+b); ctx.lineTo(x+w,y+h-a); ctx.lineTo(x+w-cut,y+h);
    ctx.lineTo(x+cut,y+h); ctx.lineTo(x,y+h-a); ctx.lineTo(x,y+b);
    ctx.closePath();
  } else {
    const r=Math.min(h/2,w/2,style==='ribbon'?w*.48:w*.29);
    ctx.moveTo(x+r,y); ctx.arcTo(x+w,y,x+w,y+h,r);
    ctx.arcTo(x+w,y+h,x,y+h,r); ctx.arcTo(x,y+h,x,y,r); ctx.arcTo(x,y,x+w,y,r);
    ctx.closePath();
  }
}

function drawBar(ctx,x,top,bottom,w,color,style,fx,tier,age,vel,seed,column) {
  const h=bottom-top;
  if (h<.25) return;
  const left=x-w/2;
  ctx.save();
  ctx.globalAlpha=clip(fx.noteAlpha??1,.05,1);
  shape(ctx,left,top,w,h,Math.min(w*.32,8),style);
  if (tier && fx.gloss!==false) {
    ctx.strokeStyle='rgba(13,16,33,.52)';
    ctx.lineWidth=2.2;
    ctx.stroke();
    let grad=column.gradient;
    if(!grad) {
      grad=ctx.createLinearGradient(left,top,left+w,style==='aurora'?bottom:top);
      const inside=style==='crystal'?mixHex(color,'#ffffff',.27):color;
      const edge=mixHex(color,'#0e1434',.23);
      grad.addColorStop(0,edge);
      grad.addColorStop(.16,mixHex(color,'#ffffff',.35));
      grad.addColorStop(.38,inside);
      grad.addColorStop(.68,style==='aurora'?mixHex(color,'#67f7ff',.58):inside);
      grad.addColorStop(1,edge);
      // All notes on this key share x and width. Aurora is diagonal.
      if(style!=='aurora')column.gradient=grad;
    }
    ctx.fillStyle=grad;
  } else ctx.fillStyle=color;
  ctx.fill();
  if (fx.gloss!==false) {
    ctx.lineWidth=Math.min(1.45,w*.19);
    ctx.strokeStyle='rgba(255,255,255,.93)';
    ctx.stroke();
    // A faceted glint can be cut analytically instead of constructing a
    // separate antialiased clip mask on every note in a dense passage.
    if(style==='crystal'){
      const cut=Math.min(w*.32,8),rise=Math.min(cut,h*.5);
      const l=w*.11,r=w*.23;
      const inset=u=>rise*Math.max(0,1-u/cut);
      ctx.fillStyle='rgba(255,255,255,'+(.14+.12*vel)+')';
      ctx.beginPath();
      ctx.moveTo(left+l,top+inset(l));
      if(cut<r)ctx.lineTo(left+cut,top);
      ctx.lineTo(left+r,top+inset(r));
      ctx.lineTo(left+r,bottom-inset(r));
      if(cut<r)ctx.lineTo(left+cut,bottom);
      ctx.lineTo(left+l,bottom-inset(l));
      ctx.fill();ctx.restore();
      return;
    }
    ctx.clip();
    if (style==='dust' && tier) {
      ctx.fillStyle='rgba(255,255,255,.73)';
      for(let k=0;k<Math.min(24,h*.55);k++) ctx.fillRect(left+w*noise(k+seed),top+h*noise(k*11+seed),1.1,1.1);
    } else if (style==='ribbon' || style==='aurora') {
      const offset=fx.calm ? .5:((age*.95%1+1)%1);
      const y=top+offset*h;
      const glow=ctx.createLinearGradient(0,y-24,0,y+24);
      glow.addColorStop(0,'rgba(255,255,255,0)');
      glow.addColorStop(.5,'rgba(255,255,255,.78)');
      glow.addColorStop(1,'rgba(255,255,255,0)');
      ctx.fillStyle=glow; ctx.fillRect(x-w*.28,top,w*.56,h);
    } else if (style==='ember') {
      ctx.fillStyle='rgba(255,246,165,.72)';
      ctx.beginPath();ctx.moveTo(x-w*.28,bottom);ctx.lineTo(x,top+h*.26);ctx.lineTo(x+w*.28,bottom);ctx.fill();
    }
    ctx.fillStyle='rgba(255,255,255,'+(.14+.12*vel)+')';
    ctx.fillRect(left+w*.11,top,w*.12,h);
  }
  ctx.restore();
}

function impact(ctx, e, top, fx, tier, style, budget, scale) {
  const { x, age, w, color, vel, seed, duration, light }=e;
  const life=fx.calm?0:(fx.trailMs??240)*.001;
  const attack=fx.calm?0:Math.max(0,1-age/.32);
  const flash=(fx.flash??.7)*attack*vel;
  const size=Math.min(34,Math.max(8,w));
  const bloom=fx.keys3d && fx.keysOn!==false ? 0 : (fx.bloom??.55)*Math.max(0,light+.4-(fx.bloomThr??.5));
  ctx.save();
  if (fx.beams!==false && light>.01) {
    const height=(18+size*2.1)*(fx.glow??1);
    const shaft=ctx.createLinearGradient(0,top-height,0,top);
    shaft.addColorStop(0,color+'00');shaft.addColorStop(1,color+'bb');
    ctx.globalAlpha=Math.min(1,light*.7)*scale;
    ctx.fillStyle=shaft;
    ctx.fillRect(x-w/2,top-height,w,height);
  }
  if (bloom>0 || flash>.01) {
    const r=size*(1.4+bloom+.8*flash);
    const halo=ctx.createRadialGradient(x,top,0,x,top,r);
    halo.addColorStop(0,'#ffffff');halo.addColorStop(.35,color+'aa');halo.addColorStop(1,color+'00');
    ctx.fillStyle=halo;
    ctx.globalAlpha=Math.min(1,bloom+flash)*scale;
    ctx.fillRect(x-r,top-r,r*2,r*2);
  }
  if (fx.rings!==false && attack>0) {
    const r=size*(.4+(1.1+vel)*(1-attack));
    ctx.globalAlpha=attack*(.32+vel*.55)*scale;
    ctx.beginPath();ctx.ellipse(x,top,r,r*(style==='ribbon' ? .32:1),0,Math.PI,2*Math.PI);
    ctx.strokeStyle='#fff';ctx.lineWidth=1.06;ctx.stroke();
  }
  if (fx.particles!==false && !fx.calm && fx.partScale!==0 && budget>0) {
    const ttl=.13+life;
    // Only sample emissions whose lifetime intersects this frame. No frame-
    // driven simulation, so a seek, offline render or pause is reproducible.
    const n=Math.min(budget, Math.floor([9,21,38][tier]*(fx.partScale??1)*(.4+vel*.6)));
    let used=0;
    for(let j=0;j<n;j++) {
      const id=seed+j*73.131;
      const offset=j<n*.65?0:noise(id+1)*.23;
      const birth=j<n*.65?0:Math.floor((Math.min(age,duration)-offset)/.23)*.23+offset;
      const t=age-birth;
      if (birth<0 || t<0 || t>=ttl) continue;
      const u=t/ttl, drift=noise(id)-.5;
      const px=x+drift*(w*.7+u*(style==='aurora'?115:67));
      const py=top-(.49+noise(id+2))*(38+116*life)*(.57+.77*vel)*u+u*u*(style==='ember'?46:22);
      const r=(.62+noise(id+5)*(style==='dust' ? .83:1.55))*(1-u*.57);
      ctx.globalAlpha=(1-u)*(.48+.52*vel)*scale;
      ctx.fillStyle=j%3?color:'#ffffff';
      if (style==='crystal') {
        ctx.beginPath();ctx.moveTo(px,py-r*1.8);ctx.lineTo(px+r,py);
        ctx.lineTo(px,py+r*1.8);ctx.lineTo(px-r,py);ctx.fill();
      } else ctx.fillRect(px-r*.5,py,r,style==='ember'?r*3:r);
      used++;
    }
    budget-=used;
  }
  ctx.restore();
  return budget;
}

export function performanceFrame(ctx,layout,index,song,tick,seconds,speed,fx,opts) {
  const {top, gap, width}=layout;
  const style=fx.waterfallStyle||'crystal';
  const keys=new Map(), impacts=[];
  const tier=opts.tier??2;
  const useTicks=song?.tpb>0 && song?.secToTick && !song?.smpte;
  const ppq=clip(+fx.scrollSpeed||1,.25,4)*top/10;
  const atTick=useTicks?song.secToTick(seconds):tick;
  const horizon=useTicks?song.baseSec(atTick+(top/ppq)*song.tpb):seconds+top/speed;
  const colorFor=frameColorResolver(fx);
  const byVelocity=(fx.colorMode||fx.colorBy)==='vel';
  function event(n,now,column,manual=false) {
    const {pitch,start}=n;
    const x=keyCentre(pitch,layout);
    if (x<0 || x>width) return;
    const w=Math.max(2,Math.min(42,gap*((fx.columnWidth??78)/100)*(ensurePm()[pitch].isBlack ? .67 : 1)));
    const age=now-start, duration=(n.up??n.end)-start;
    const vel=clip((n.vel??90)/127,0,1);
    const seed=manual?pitch*31:pitch*31+start*793+(n.trackIndex??0)*13;
    // Cache only within the current pitch and frame. Track identity and
    // velocity colour changes still take effect at the exact event time.
    if(!column.color || column.track!==n.trackIndex || column.base!==n.color || (byVelocity && column.vel!==n.vel)) {
      column.color=colorFor(n);
      column.track=n.trackIndex;
      column.base=n.color;
      column.vel=n.vel;
      column.gradient=null;
    }
    const color=column.color;
    if (age>=0) {
      const {press,light}=keyMotion(age,duration,n.vel,(fx.afterglow??160)/1000,manual ? 0 : Math.max(0,n.end-n.up));
      const old=keys.get(pitch);
      if (light>0 || press>0) keys.set(pitch,{
        color:old && old.light>light?old.color:color, light:fx.keyLight===false ? 0 : Math.max(old?.light||0,light), press:Math.max(old?.press||0,press)
      });
      if (light>0 || age<1) impacts.push({x,age,w,color,vel,seed,duration,light});
    }
    if (manual || n.up<seconds) return;
    const yBottom=top-(useTicks?(n.tick-atTick)/song.tpb*ppq:(start-seconds)*speed);
    const yTop=top-(useTicks?(n.upTick-atTick)/song.tpb*ppq:(n.up-seconds)*speed);
    drawBar(ctx,x,Math.max(-top,Math.min(yTop,yBottom-1.2)),
      Math.min(top,yBottom),w,color,style,fx,tier,age,vel,seed,column);
  }
  ctx.save();
  ctx.beginPath();ctx.rect(0,0,width,top);ctx.clip();
  for(const [m,list] of index) {
    const x=keyCentre(m,layout);
    if (x<0 || x>width) continue;
    const column={};
    visitWindow(list,list.windowIndex,seconds-1.1,horizon,n=>event(n,seconds,column));
  }
  const hand=opts.hand;
  if (hand) for (const item of hand.gestures) event(item,hand.time,{},true);
  ctx.globalCompositeOperation='lighter';
  let budget=[150,420,850][tier];
  const scale=Math.min(1,Math.sqrt(6/Math.max(1,impacts.length)));
  for(const e of impacts) budget=impact(ctx,e,top,fx,tier,style,budget,scale);
  ctx.restore();
  return keys;
}
