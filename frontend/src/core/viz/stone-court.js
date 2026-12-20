// A beat-space stage. The renderer never integrates elapsed wall time, so a
// seek, a paused repaint and an offline frame use exactly the same geometry.
import { gmDisplayName } from '../gmInstruments.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mix = (a, b, u) => a + (b - a) * u;
const fract = v => v - Math.floor(v);
const rand = i => fract(Math.sin(125.37 * i + 73.18) * 18435.76);
const ink = '#21394b';
const gems = [
  ['#ffc684','#ec713d','#ac4023'], ['#99e6df','#199eaa','#09627c'],
  ['#ffd976','#e59b22','#ab5919'], ['#d1b8f5','#8c67ce','#5943a2'],
  ['#ffa8bc','#dc476b','#9b204d'], ['#b6dc89','#63a459','#286855'],
];

function upper(events, beat) {
  let l = 0, r = events.length;
  while (l < r) {
    const m = (l + r) >>> 1;
    if (events[m].beat <= beat) l = m + 1;
    else r = m;
  }
  return l;
}

// Pack sounding parts into up to six rows. Chords keep their note count,
// strongest attack and full sustain. A low and a high voice never swap rows.
export function courtRows(notes, beatAt, byTrack) {
  const tones = new Map();
  const parts = new Map();
  for (const n of notes) {
    const key = byTrack ? n.track * 16 + n.channel : n.isDrum ? 16 : Math.floor((n.program ?? 0) / 8);
    if (!parts.has(key)) parts.set(key,{ notes:[], pitch:0 });
    const part = parts.get(key);
    part.notes.push(n);
    part.pitch += n.isDrum ? 0 : n.pitch;
  }
  const groups = [...parts.values()].sort((a,b) => b.pitch / b.notes.length - a.pitch / a.notes.length);
  const rows = Array.from({length:Math.min(6,groups.length)}, () => []);
  groups.forEach((part,i) => {
    const row = rows[Math.floor(i * rows.length / groups.length)];
    for (const n of part.notes) row.push(n);
  });
  return rows.map((row,i) => {
    const steps = [];
    row.sort((a,b) => a.start - b.start || b.velocity - a.velocity);
    let sum = 0, lastAttack = -Infinity;
    for (const n of row) {
      const beat = beatAt(n.start), end = beatAt(n.end);
      const prev = steps[steps.length-1];
      // A burst faster than a few display frames otherwise produces a
      // comb of subpixel treads. Bound the visual grouping in beats AND
      // seconds. Do not quantize normally spaced attacks or edit the MIDI.
      const rapid = prev && n.start-lastAttack < .022 &&
        n.start-prev.n.start < .125 && beat-prev.beat < .25;
      lastAttack = n.start;
      if (prev && (rapid || beat === prev.beat)) {
        prev.end = Math.max(end,prev.end);
        prev.velocity = Math.max(n.velocity,prev.velocity);
        prev.count++;
      } else {
        steps.push({beat,end,pitch:n.pitch,velocity:n.velocity,count:1,n});
        sum += n.pitch;
      }
    }
    const average = sum / steps.length;
    for (const s of steps) {
      s.height = clamp((s.pitch - average) / 14, -1, 1);
      const n = s.n;
      if (n.color) {
        // Keep the lit, front and shaded faces of the original court.
        if (!tones.has(n.color)) {
          const tint = target => '#' + [1,3,5].map(i =>
            Math.round(mix(parseInt(n.color.slice(i,i+2),16),target,.32)).toString(16).padStart(2,'0')).join('');
          tones.set(n.color, [tint(255),n.color,tint(0)]);
        }
        s.colors = tones.get(n.color);
      }
      s.label = n.isDrum ? (n.trackName || 'Drums') :
        n.program != null ? gmDisplayName(n.program) : (n.trackName || 'MIDI ' + (n.channel+1));
      delete s.n;
    }
    return {steps,colors:gems[i]};
  });
}

function poly(c, color, ...points) {
  c.fillStyle = color;
  c.beginPath();
  c.moveTo(...points[0]);
  for (let i=1;i<points.length;i++) c.lineTo(...points[i]);
  c.closePath();
  c.fill();
}
function rect(c, color, x, y, w, h) {
  c.fillStyle=color;
  c.fillRect(x,y,w,h);
}
function disc(c,color,x,y,r) {
  c.fillStyle=color;
  c.beginPath(); c.arc(x,y,r,0,Math.PI*2); c.fill();
}
function wash(c, y, d, ...colors) {
  const fill=c.createLinearGradient(0,y,0,y+d);
  colors.forEach((col,i)=>fill.addColorStop(i/(colors.length-1),col));
  return fill;
}

// Distant mountains and an aqueduct move at different fractions of the score
// speed. Each pier has a persistent world index, including after reverse seeks.
function scenery(c,w,h,b) {
  rect(c,wash(c,0,h,'#8cbad0','#ffe8c3','#eae5d9','#b1cdda'),0,0,w,h);
  const sunX=w*.735;
  const halo=c.createRadialGradient(sunX,h*.213,0,sunX,h*.213,h*.37);
  halo.addColorStop(0,'#fff6cb');halo.addColorStop(1,'#ffe5ba00');
  rect(c,halo,0,0,w,h);
  disc(c,'#fffae4',sunX,h*.213,h*.077);
  for(let layer=0;layer<3;layer++) {
    const step=h*(.21+layer*.095);
    const offset=b*(2+layer*2);
    const base=h*(.46+layer*.12);
    const top=i=>h*(.255+layer*.09-rand(i+layer*43)*.154);
    for (let i=Math.floor(offset/step);i<=(w+offset)/step;i++) {
      const x=i*step-offset, y=top(i), next=top(i+1);
      const mid=y*.4+next*.6+h*.054;
      poly(c,['#bad0d3','#94b5c4','#6392ab'][layer],[x-1,base],[x-1,y],[x+step*.6,mid],[x+step,next],[x+step,base]);
      poly(c,'#fff2ce50',[x,y],[x+step*.6,mid],[x+step*.34,base]);
      poly(c,'#f6f2e6a6',[x,y],[x+step*.22,mix(y,mid,.37)],[x+step*.06,y+h*.023],[x+step*.03,y+h*.035]);
    }
    rect(c,wash(c,base-h*.26,h*.26,'#ffeed200','#f7e8d2'),0,base-h*.26,w,h*.26+1);
  }
  for (let i=0;i<5;i++) {
    const x=w*(.53+rand(i+12)*.21), y=h*(.085+rand(i+17)*.074);
    const r=h*(.005+rand(i+35)*.008);
    poly(c,'#567483',[x-r,y-r*.33],[x,y],[x+r,y-r*.54],[x,y+r*.29]);
  }
  const span=h*.205, scroll=b*10;
  for (let j=Math.floor(scroll/span)-1;j<(w+scroll)/span+1;j++) {
    const x=span*j-scroll, y=h*.335;
    const lift=span*(.63+rand(j)*.31);
    if ((j%5+5)%5===2) {
      const tw=span*.42, t=y-lift;
      rect(c,'#8a9fa7',x-tw*.5,t,tw,lift);
      rect(c,'#d5c9b2',x,t,tw*.5,lift);
      rect(c,'#6f8896',x-tw*.6,t,tw*1.2,tw*.11);
      poly(c,'#4d7488',[x-tw*.61,t],[x,t-tw*.88],[x+tw*.61,t]);
      poly(c,'#7896a0',[x-tw*.61,t],[x,t-tw*.88],[x,t]);
      rect(c,'#b17946',x-.6,t-tw*1.2,1.2,tw*.42);
      poly(c,'#bd6249',[x,t-tw*1.2],[x+tw*.65,t-tw*1.07],[x,t-tw*.98]);
      for(let k=0;k<3;k++) {
        const px=x+tw*(k-1)*.29;
        rect(c,'#486273',px-tw*.05,t+tw*.35,tw*.1,tw*.42);
        disc(c,'#486273',px,t+tw*.35,tw*.05);
      }
    } else {
      for(let k=0;k<3;k++){
        const px=x+span*(.18*k-.23),ht=span*(.17+rand(j+k)*.38);
        poly(c,'#598287',[px-span*.053,y],[px,y-ht],[px+span*.053,y]);
      }
    }
    c.fillStyle='#708d9b';
    c.beginPath(); c.moveTo(x,y); c.lineTo(x+span+.5,y); c.lineTo(x+span+.5,h*.78);
    c.lineTo(x+.91*span,h*.78); c.lineTo(x+.91*span,y+span*.65);
    c.bezierCurveTo(x+span*.91,y+span*.02,x+span*.09,y+span*.02,x+span*.09,y+span*.65);
    c.lineTo(x+span*.09,h*.78); c.lineTo(x,h*.78); c.fill();
    rect(c,'#d7cdb8',x-span*.076,y,span*.09,h*.78-y);
    rect(c,'#f5e0bb',x-.5,y,span+1,span*.044);
    rect(c,'#526f83',x-.5,y+span*.044,span+1,span*.027);
  }
  rect(c,wash(c,.25*h,.55*h,'#fff5e000','#e0e9eae6','#c8dce6'),0,h*.25,w,h*.55);
  rect(c,wash(c,h*.8,h*.2,'#c8dce6','#91b6ca'),0,h*.8,w,h*.21);
}


// Orthographic camera. X follows time, depth points towards the viewer.
// Cubes roll about their lower edge and lift clear of the next tread.
function cube(c,x,y,size,roll,col,slope,alpha) {
  const sn=Math.sin(roll),cs=Math.cos(roll);
  function p(u,d,z) {
    const dx=((u-.5)*cs+(z-.5)*sn)*size;
    const dz=(-(u-.5)*sn+(z-.5)*cs+(cs+sn)*.5)*size;
    return [x+dx+(d-.5)*size*.62,y-dz+(d-.5)*size*.37-dx*slope];
  }
  c.save(); const opacity=c.globalAlpha*alpha; c.globalAlpha=opacity;
  const lid=(.37+.62*slope)*cs >= .62*sn ? 1 : 0;
  const top=[p(0,0,lid),p(1,0,lid),p(1,1,lid),p(0,1,lid)];
  const near=[p(0,1,0),p(1,1,0),p(1,1,1),p(0,1,1)];
  const face=[p(0,0,0),p(0,1,0),p(0,1,1),p(0,0,1)];
  poly(c,col[1],...near);
  poly(c,col[2],...face);
  c.globalAlpha*=sn;
  poly(c,col[0],...face);
  c.globalAlpha=opacity;
  poly(c,col[lid?0:2],...top);
  poly(c,'#ffffffaa',p(.28,1,.52),p(.5,1,.8),p(.72,1,.52),p(.5,1,.24));
  poly(c,col[1],p(.40,1,.52),p(.5,1,.65),p(.60,1,.52),p(.5,1,.39));
  c.restore();
}

function block(c,x,y,width,depth,height,slope,col,active,chord) {
  const dy=width*slope, d=depth*.62, z=depth*.37;
  const a=[x,y], b=[x+width,y-dy], f=[x+d,y+z], e=[x+width+d,y-dy+z];
  const down=(q,v)=>[q[0],q[1]+v];
  poly(c,'#718599',a,f,down(f,height),down(a,height));
  poly(c,'#a9b9c1',f,e,down(e,height),down(f,height));
  const band=height*.23;
  poly(c,active?col[1]:'#e0d6c1',f,e,down(e,band),down(f,band));
  poly(c,active?col[2]:'#a39581',a,f,down(f,band),down(a,band));
  poly(c,active?col[0]:'#f9f2da',a,b,e,f);
  const l=height*.06;
  poly(c,'#fffdf1',f,e,down(e,l),down(f,l));
  if (width>height*.56) {
    const n=Math.min(4,chord);
    for (let k=0;k<n;k++) {
      const u=(k+1)/(n+1);
      disc(c,active?'#fff':col[1],x+width*u+d*.5,y-dy*u+z*.5,Math.min(height*.07,width*.19/n));
    }
  }
}

// At most one marker per lane. The jump lands on the attack, including the
// first one after a rest. A sustained note follows the top of its own tread.
export function courtPose(steps,b,px,unit) {
  const i=upper(steps,b)-1;
  const prev=steps[i],next=steps[i+1];
  if (!prev && !next) return null;
  const hold=prev ? Math.min(prev.end, next?.beat ?? Infinity) : -Infinity;
  const gap=prev && next ? next.beat-prev.beat : Infinity;
  const jump=next? Math.min(.58,gap*.82) : 0;
  const until=next ? next.beat-b : Infinity;
  const last=prev?Math.max(0,b-hold):Infinity;
  if (last>.28 && until>=jump) return null;
  const joined=prev && next && next.beat-hold<jump+.28;
  const fly=until<jump && (joined || last>.28);
  const u=fly ? 1-until/jump : 0;
  const n=prev && (!fly||joined) ? prev : next;
  const height=n.height;
  const lift=fly ? (joined ? 4*u*(1-u) : 1-u*u) * unit*(.64+n.velocity*.47)*Math.min(1,jump/.42) : 0;
  const dx=fly ? (joined ? -Math.max(0,next.beat-jump-hold)*(1-u) : until) : -last;
  return {
    index:i, note:n, dx:dx*px, lift,
    height:fly?mix(height,next.height,u):height, roll:u*Math.PI*.5,
    alpha:fly?(joined?1:Math.min(1,u*3)):joined?1:clamp(1-last/.28,0,1),
    accent:prev ? Math.max(0,1-(b-prev.beat)/.38)*prev.velocity : 0,
  };
}

function paintRow(c,row,b,w,h,y0,unit,px,slope,ax,labels,reduced) {
  const {steps} = row;
  const first=Math.max(0,upper(steps,b-(ax+unit*3)/px)-1);
  const end=upper(steps,b+(w-ax+unit*3)/px);
  const level=(dx,p)=>y0-slope*dx-p*unit*.38;
  for(let i=end-1;i>=first;i--) {
    const s=steps[i],next=steps[i+1];
    const length=Math.min(next?next.beat-s.beat:Infinity,Math.max(s.end-s.beat,.32));
    const wide=length*px;
    const dx=(s.beat-b)*px;
    const depth=unit*1.4;
    const x=ax+dx-depth*.31-unit*.28;
    const y=level(dx,s.height)-depth*.185+unit*.28*slope;
    const front=next?.beat??Infinity;
    const active=s.beat<=b && b<Math.min(front,Math.max(s.end,s.beat+.13));
    if (wide>unit*.65) {
      const mid=Math.min(wide*.33,unit*.42);
      const post=unit*.29;
      const top=y+depth*.4+unit*.48;
      const foot=top+unit*(1.25+rand(i)*2.1);
      const face=wash(c,top,foot-top,'#7f949e','#99b0bc00');
      rect(c,face,x+mid,top,post*1.8,foot-top);
    }
    block(c,x,y,Math.max(.6,wide-Math.min(wide*.12,unit*.065)),depth,
      unit*(.52+rand(i*11)*.26),slope,s.colors || row.colors,active,s.count);
  }
  const actor=courtPose(steps,b,px,unit);
  if (!actor) return;
  const colors=actor.note.colors || row.colors;
  const x=ax+actor.dx, y=level(actor.dx,actor.height);
  const lift=reduced?0:actor.lift;
  const side=unit*(.71+.15*actor.note.velocity);
  c.save(); c.globalAlpha*=actor.alpha;
  c.beginPath(); c.ellipse(x,y+1,side*.68,side*.25,-.06,0,Math.PI*2);
  c.fillStyle='#2536484d'; c.fill();
  if (actor.accent>0 && !reduced) {
    c.strokeStyle=colors[1]; c.lineWidth=unit*.063*actor.accent;
    c.beginPath(); c.ellipse(x,y,unit*(1.44-actor.accent*.5),unit*.4,-.06,0,Math.PI*2); c.stroke();
  }
  cube(c,x,y-lift,side,reduced?0:actor.roll,colors,slope,1);
  c.restore();
  if (labels!=='off' && actor.alpha>.3 && (labels==='all'||actor.alpha>.7)) {
    const size=Math.min(unit*.55,19);
    c.font='600 '+size+'px "Segoe UI","Microsoft YaHei",sans-serif';
    const width=Math.min(c.measureText(actor.note.label).width+size*2,Math.min(w*.33,size*10));
    const left=x-side-width-size*.38, top=y-lift-side*.83-size*.65;
    c.save(); c.globalAlpha*=actor.alpha;
    rect(c,'#fffcf0ed',left,top,width,size*1.65);
    rect(c,colors[1],left,top,size*.24,size*1.65);
    c.fillStyle=ink; c.textBaseline='middle'; c.textAlign='left';
    c.fillText(actor.note.label,left+size*.78,top+size*.8,width-size*1.3);
    c.restore();
  }
}

export function createCourt(mapped,song,meter,opts) {
  const tpb=song.tpb || 480;
  const beatAt=typeof song.secToTick==='function' ? t=>song.secToTick(t)/tpb : t=>t*2;
  const rows=courtRows(mapped.notes,beatAt,opts.aVoices);
  const tempos=mapped.tempoMap.map(t=>({beat:beatAt(t.time),bpm:t.bpm}));
  const title=mapped.title.replace(/\.midi?$/i,'');
  return {rows, draw(ctx,sec,width,height,zoom,reduced) {
    if (!(width>0 && height>0)) return;
    const b=beatAt(sec);
    const bar=meter.at(meter.indexAt(b*tpb+1e-7));
    const tempo=tempos[Math.max(0,upper(tempos,b)-1)]?.bpm || 120;
    const narrow=width/height<.9;
    const h=narrow?1080:720, w=h*width/height;
    const n=rows.length;
    const stride=h*Math.min(.153,.53/Math.max(1,n-1));
    const unit=Math.min(w*.085,stride*.395,narrow?55:52);
    const slope=Math.min(.28,h*.19/w);
    const px=unit*(narrow?2.36:3.2);
    const center=h*(narrow?.56:.574);
    const ax=w*(narrow?.51:.485);
    ctx.scale(height/h,height/h);
    scenery(ctx,w,h,reduced?0:b);
    ctx.save();
    if (opts.aFocus && !reduced) {
      // A smooth, time-local frame. Simultaneous onsets contribute equally
      // before and after a seek. Leave headroom above the highest performer.
      let voices=0;
      for (const {steps} of rows) {
        const k=upper(steps,b), a=steps[k-1], z=steps[k];
        const d=Math.min(a?Math.max(0,b-a.end):3,z?z.beat-b:3);
        voices+=Math.max(0,1-d/3)**2;
      }
      const factor=zoom*(1+.08*(1-voices/Math.max(1,n)));
      ctx.translate(ax*(1-factor),center*(1-factor));
      ctx.scale(factor,factor);
    }
    for (let i=0;i<n;i++) {
      const offset=i-(n-1)/2;
      const x=ax+offset*unit*.62;
      paintRow(ctx,rows[i],b,w,h,center+offset*stride,unit,px,slope,x,opts.aLabels,reduced);
    }
    ctx.restore();
    const pad=Math.min(w*.054,h*.055);
    const size=Math.min(w*.061,36);
    // Fade the moving skyline beneath the title, never the note lanes.
    const veil=ctx.createRadialGradient(pad*2,pad,0,pad*2,pad,pad*9);
    veil.addColorStop(0,'#e4eff1');
    veil.addColorStop(.5,'#e4eff1ee');
    veil.addColorStop(1,'#e4eff100');
    ctx.save();
    ctx.translate(0,pad*.55);
    ctx.scale(1,.45);
    rect(ctx,veil,0,-pad*2,w,h);
    ctx.restore();
    ctx.fillStyle=ink; ctx.textAlign='left'; ctx.textBaseline='top';
    ctx.font='600 '+size+'px Georgia,"Source Han Serif SC","SimSun",serif';
    let heading=title;
    const available=Math.min(w-2*pad,pad*6.7);
    if (ctx.measureText(heading).width>available) {
      const chars=Array.from(heading).slice(0,48);
      while (chars.length && ctx.measureText(chars.join('')+'…').width>available) chars.pop();
      heading=chars.join('')+'…';
    }
    ctx.fillText(heading,pad,pad,available);
    ctx.font='600 '+size*.49+'px "Segoe UI",sans-serif';
    ctx.fillText(Math.round(tempo)+' BPM    /    '+bar.num+'⁄'+bar.den+'    /    '+String(bar.index+1).padStart(3,'0'),pad,pad+size*1.42,w-2*pad);
  }};
}
