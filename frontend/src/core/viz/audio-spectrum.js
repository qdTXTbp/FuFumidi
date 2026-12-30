import { audioLyricIndex } from '../media-library/metadata.js';
import { fmtTime } from '../util.js';

// Use the same coordinates in a player, a high-DPI canvas and the MP4 exporter.
// Geometry is in units of 1/540 of the short side, never CSS pixels or a cached
// screen bitmap. Drawing a frame has no dependency on the previous draw call.
const tau = Math.PI * 2;
const paper = '#f0f6ff', quiet = '#9caec7', mint = '#79f3d7', lilac = '#b7a0ff';
const sans = '"Segoe UI", "Microsoft YaHei UI", sans-serif';
const mono = 'Consolas, monospace';
const level = v => Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
const sample = v => Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;
function gradient(g, colors) {
  colors.forEach((color,i) => g.addColorStop(i/(colors.length-1), color));
  return g;
}
function line(c,x,y,x1,y1,ink,thickness=1) {
  c.beginPath(); c.moveTo(x,y); c.lineTo(x1,y1);
  c.lineWidth=thickness; c.strokeStyle=ink; c.stroke();
}
function circle(c,x,y,r,ink,weight=0) {
  c.beginPath(); c.arc(x,y,r,0,tau);
  if (weight) { c.lineWidth=weight; c.strokeStyle=ink; c.stroke(); }
  else { c.fillStyle=ink; c.fill(); }
}
function wash(c,x,y,r,color,amount) {
  if (!(amount>0)) return;
  const glow=c.createRadialGradient(x,y,0,x,y,r);
  glow.addColorStop(0,color); glow.addColorStop(1,'transparent');
  c.globalAlpha=amount; c.fillStyle=glow; c.fillRect(x-r,y-r,r*2,r*2); c.globalAlpha=1;
}
function text(c,str,x,y,size,weight,color,width,align='left',face=sans) {
  if (!str || !(width>0)) return;
  c.font=weight+' '+size+'px '+face;
  c.fillStyle=color; c.textAlign=align;
  let s=String(str).slice(0,1024).trim();
  if (c.measureText(s).width>width) {
    const chars=Array.from(s);
    let lo=0, hi=chars.length;
    while (lo<hi) {
      const n=(lo+hi+1)>>>1;
      if (c.measureText(chars.slice(0,n).join('')+'…').width<=width) lo=n;
      else hi=n-1;
    }
    s=chars.slice(0,lo).join('')+'…';
  }
  c.fillText(s,x,y,width);
}
function image(c,source,x,y,d) {
  if (!source) return false;
  const w=source.naturalWidth ?? source.videoWidth ?? source.width;
  const h=source.naturalHeight ?? source.videoHeight ?? source.height;
  const size=Math.min(w,h);
  if (!(size>0)) return false;
  try {
    c.drawImage(source,(w-size)/2,(h-size)/2,size,size,x,y,d,d);
    return true;
  } catch {
    // The owner can release an ImageBitmap or video between track changes.
    return false;
  }
}
function jacket({c,f,accent},x,y,d) {
  c.save();
  c.beginPath(); c.roundRect(x,y,d,d,d*.046); c.clip();
  c.fillStyle='#111c34'; c.fillRect(x,y,d,d);
  if (!image(c,f.cover,x,y,d)) {
    // Abstract unlabelled sleeve if the local file has no art.
    c.fillStyle=gradient(c.createLinearGradient(x,y+d,x+d,y),['#15182e',accent,'#98ffea']);
    c.fillRect(x,y,d,d);
    for (let i=0;i<16;i++) {
      circle(c,x+d*.12,y+d*.22,d*(.17+i*.066),'#09132d55',d*.032);
      circle(c,x+d*.91,y+d*1.04,d*(.28+i*.066),'#e5fffe66',d*.018);
    }
  }
  c.fillStyle=gradient(c.createLinearGradient(x,y,x+d,y+d),['#ffffff17','#ffffff00','#060f280d']);
  c.fillRect(x,y,d,d);
  c.beginPath(); c.roundRect(x,y,d,d,d*.046);
  c.lineWidth=2; c.strokeStyle='#ffffff30'; c.stroke();
  c.restore();
}
function heading(s) {
  const {c,f,w,pad,time}=s;
  const x=pad+(f.cover?62:0);
  if (f.cover) jacket(s,pad,pad,48);
  text(c,f.title,x,pad+(f.artist?11:24),23,600,paper,w-x-pad-100);
  text(c,f.artist,x,pad+39,15,400,quiet,w-x-pad-100);
  text(c,fmtTime(time),w-pad,pad+24,18,400,quiet,100,'right',mono);
}
function plot(s) {
  heading(s);
  const y=s.pad+78;
  return {x:s.pad,y,w:s.w-s.pad*2,h:s.h-y-s.pad};
}
function grid(c,x,y,w,h,nx,ny) {
  for (let i=0;i<=ny;i++) line(c,x,y+h*i/ny,x+w,y+h*i/ny,'#869cc427',.8);
  for (let i=0;i<=nx;i++) line(c,x+w*i/nx,y,x+w*i/nx,y+h,'#869cc418',.8);
}
function bars(s) {
  const {c,f,accent}=s;
  const {x,y,w,h}=plot(s);
  const bottom=y+h*.85, span=h*.76, dx=w/64, width=dx*.68;
  const fill=gradient(c.createLinearGradient(0,bottom,0,bottom-span),[accent,'#5bd7fa',mint,'#f0fff4']);
  const reflect=gradient(c.createLinearGradient(0,bottom,0,y+h),[accent,'transparent']);
  grid(c,x,bottom-span,w,span,8,4);
  for (let i=0;i<64;i++) {
    const v=level(f.bands?.[i]), height=v*span, left=x+(i+.16)*dx;
    if (!height) continue;
    c.fillStyle=fill; c.fillRect(left,bottom-height,width,height);
    c.fillStyle='#e9ffff'; c.fillRect(left,bottom-height,width,Math.min(2,height));
    c.fillStyle=reflect; c.globalAlpha=.24;
    c.fillRect(left,bottom+3,width,Math.min(h*.15-3,height*.32));
    c.globalAlpha=1;
  }
  line(c,x,bottom,x+w,bottom,'#abdef463');
}
function disc(c,x,y,r,angle) {
  c.save(); c.translate(x,y); c.rotate(angle);
  const sheen=c.createConicGradient?.(0,0,0);
  const half=['#0b1020','#252d42','#515d72','#181e30','#090f20'];
  const fill=sheen?gradient(sheen,half.concat(half.slice(1))):'#151d30';
  circle(c,0,0,r,fill);
  for (let i=1;i<24;i++) circle(c,0,0,r*(.4+i*.024),'#070a146b',.8);
  circle(c,0,0,r,'#ffffff40',1);
  c.restore();
}
function ring(s) {
  const {c,f,w,h,pad,accent,time,still,rms}=s;
  const cx=w/2, cy=(h-72)/2, radius=Math.min(w,h-84)*.46;
  const inner=radius*(.55+(still?0:rms*.024));
  const ink=gradient(c.createLinearGradient(cx-radius,cy,cx+radius,cy),[mint,accent,lilac]);
  wash(c,cx,cy,radius*1.42,accent,.13+.12*rms);
  circle(c,cx,cy,radius,'#a7bfff22',.8);
  circle(c,cx,cy,inner,'#cdeaff6b',.8);
  c.lineCap='round';
  for (let i=0;i<64;i++) {
    const angle=tau*(i+.5)/64, dx=Math.sin(angle), dy=-Math.cos(angle);
    const mag=level(f.bands?.[i]);
    const tip=inner+radius*.38*mag;
    circle(c,cx+dx*(radius-5),cy+dy*(radius-5),1,'#c9eaff65');
    if (!mag) continue;
    line(c,cx+dx*(inner+6),cy+dy*(inner+6),cx+dx*(tip+6),cy+dy*(tip+6),ink,radius*.033);
    circle(c,cx+dx*(tip+6),cy+dy*(tip+6),radius*.009,paper);
  }
  disc(c,cx,cy,inner-7,still?0:time*.17);
  const r=inner*(f.cover ? .75:.37);
  c.save(); c.beginPath(); c.arc(cx,cy,r,0,tau); c.clip();
  if (!image(c,f.cover,cx-r,cy-r,r*2)) {
    circle(c,cx,cy,r,ink); circle(c,cx,cy,r*.17,'#0d1526');
  }
  c.restore();
  text(c,f.title,cx,h-62,23,600,paper,w-pad*2,'center');
  text(c,f.artist,cx,h-33,16,400,quiet,w-pad*2,'center');
}

// Time runs back into the distance. Each contour is a real 1/30-second slice.
// Do not repeat the current spectrum to fill missing history after a seek.
function waterfall(s) {
  const {c,f,accent}=s, {x,y,w,h}=plot(s);
  const n=60;
  const glow=gradient(c.createLinearGradient(x,0,x+w,0),[lilac,accent,mint]);
  const fill=gradient(c.createLinearGradient(0,y,0,y+h),['#172543','#0a172e','#080f1e']);
  const amplitude=h*.31;
  for (let j=n-1;j>=0;j--) {
    const row=f.history?.[j] ?? (j===0?f.bands:null);
    if (!row?.length) continue;
    const age=j/(n-1), base=y+h*(.95-age*.61), scale=1-age*.32;
    const left=x+w*.16*age, width=w*scale, step=width/64;
    c.beginPath(); c.moveTo(left,base);
    for (let i=0;i<64;i++) c.lineTo(left+(i+.5)*step,base-amplitude*level(row[i])*scale);
    c.lineTo(left+width,base);
    c.fillStyle=fill; c.fill();
    c.globalAlpha=1-age*.86;
    c.lineWidth=j===0?2.2:.95; c.strokeStyle=j===0?paper:glow; c.stroke();
  }
  c.globalAlpha=1;
}

// Render peaks in source order inside each display bucket. A narrow impulse
// must not disappear at small window sizes, or swap sign when downsampled.
function path(c,samples,x,mid,w,amp,pixels) {
  const n=samples.length, count=Math.max(1,Math.min(n,Math.ceil(pixels)));
  const dx=w/Math.max(1,n-1);
  c.beginPath(); c.moveTo(x,mid-sample(samples[0])*amp);
  for (let k=0;k<count;k++) {
    const a=Math.floor(k*n/count), b=Math.floor((k+1)*n/count);
    let low=a,high=a;
    for (let i=a+1;i<b;i++) {
      if (samples[i]<samples[low]) low=i;
      if (samples[i]>samples[high]) high=i;
    }
    const first=Math.min(low,high), last=Math.max(low,high);
    c.lineTo(x+dx*first,mid-sample(samples[first])*amp);
    if (first!==last) c.lineTo(x+dx*last,mid-sample(samples[last])*amp);
  }
}
function wave(s) {
  const {c,f,accent,unit}=s, {x,y,w,h}=plot(s);
  const channels=[['L',f.left],['R',f.right]].filter(([,a])=>a?.length);
  const lane=h/(channels.length||1);
  for (let i=0;i<channels.length;i++) {
    const top=y+i*lane, mid=top+lane*.5, ink=i?mint:accent;
    const start=x+34, width=w-34;
    grid(c,start,top+lane*.08,width,lane*.84,12,4);
    line(c,start,mid,x+w,mid,'#c6d6e744');
    text(c,channels[i][0],x+9,mid,16,600,ink,18,'center',mono);
    path(c,channels[i][1],start,mid,width,lane*.4,width*unit);
    c.lineCap='round';
    c.lineWidth=4.5; c.strokeStyle=ink; c.globalAlpha=.17; c.stroke();
    c.lineWidth=1.6; c.globalAlpha=1; c.stroke();
    c.lineWidth=.48; c.strokeStyle='#f1fdff'; c.stroke();
  }
}
function noise(i) {
  let n=Math.imul(i^(i>>>16),0x45d9f3b);
  n=Math.imul(n^(n>>>16),0x45d9f3b);
  return ((n^(n>>>16))>>>0)/4294967296;
}
function pulse(s) {
  const {c,f,accent,still,rms,beat,time}=s;
  const {x,y,w,h}=plot(s);
  const cx=x+w*.5, cy=y+h*.51;
  const row=f.bands;
  if (!rms && !row?.some(v=>level(v)>0)) return;
  const radius=Math.min(w,h);
  wash(c,cx,cy,radius*.62,accent,.12+rms*.34);
  const span=still?12:36;
  const history=f.history?.length>1;
  const tick=still?0:time*30;
  const light=gradient(c.createLinearGradient(x,cy,x+w,cy),[lilac,accent,'#fafcff',mint,'#6dc9ff']);
  c.strokeStyle=light; c.lineCap='round';
  // Each particle belongs to an absolute source slice. Its position is derived
  // from the audio time, not frame count, so export and seeks sample it alike.
  for (let j=0;j<span;j++) {
    const energy=history ? f.history[j] : row;
    if (!energy) continue;
    const age=(j+tick-Math.floor(tick))/span;
    const key=(Math.floor(tick)-j)*131;
    for (let k=0;k<64;k++) {
      const v=level(energy[k]);
      if (v<.025) continue;
      const a=noise(key+k+100003)*tau;
      const reach=(.25+.57*v+.18*noise(key+k+2114))*(.11+Math.sqrt(age)*.9);
      const dx=Math.cos(a)*w*.51, dy=Math.sin(a)*h*.5;
      const px=cx+reach*dx, py=cy+reach*dy;
      const length=still?0:.022*(.27+v+beat)*age;
      c.globalAlpha=(1-age*age)*(.30+.70*Math.sqrt(v));
      c.lineWidth=1+2.45*v;
      c.beginPath(); c.moveTo(px,py); c.lineTo(px+dx*length+.01,py+dy*length); c.stroke();
    }
  }
  c.globalAlpha=1;
  if (beat && !still) {
    c.globalAlpha=beat*.45;
    circle(c,cx,cy,radius*(.21-.14*beat),paper,1.6);
    c.globalAlpha=1;
  }
  wash(c,cx,cy,radius*(.055+.075*rms),mint,.52);
  circle(c,cx,cy,radius*(.009+.024*rms),paper);
}
function strip(s,x,y,w,h) {
  const {c,f,accent}=s;
  c.fillStyle=gradient(c.createLinearGradient(x,y,x+w,y),[accent,mint]);
  for (let k=0;k<64;k++) {
    const value=level(f.bands?.[k]);
    if (value) c.fillRect(x+k*w/64,y-h*value,w/90,h*value);
  }
}
function sleeve(s) {
  const {c,f,w,h,pad,rms,accent,time,still}=s;
  const wide=w/h>=1.2;
  const d=Math.min(w*(wide ? .322:.56),h*(wide ? .61:.47))*(1+(still?0:rms*.022));
  const left=wide?w*.084:w*.5-d*.697;
  const top=wide?(h-d)*.49:(h-d-154)*.49;
  wash(c,left+d*.83,top+d*.5,d*1.2,accent,.22+rms*.12);
  const cx=left+d*.90,cy=top+d*.5;
  disc(c,cx,cy,d*.487,still?0:time*.49);
  circle(c,cx,cy,d*.2,accent);
  circle(c,cx,cy,d*.14,'#b4defa66',2);
  jacket(s,left,top,d);
  const x=wide?w*.585:w*.5,y=wide?h*.415:top+d+57;
  const span=wide?w-x-pad:w-pad*2;
  const align=wide?'left':'center';
  text(c,f.title,x,y,34,600,paper,span,align);
  text(c,f.artist,x,y+45,19,400,quiet,span,align);
  const sx=wide?x:w*.5-span*.34;
  strip(s,sx,y+121,wide?span*.86:span*.68,40);
}

// Lay out actual lyric rows around the audio cursor. Untimed text is static
// and rests clear the highlight, never substituting an estimated song tempo.
function lyricRow(c,str,size,width) {
  const lines=String(str).slice(0,2048).split('\n',2);
  if (lines.length>1) return lines;
  c.font='600 '+size+'px '+sans;
  if (c.measureText(lines[0]).width<=width) return lines;
  // Balance long phrases on two lines. Keep a nearby word boundary for
  // space-separated languages, without splitting a surrogate pair in CJK.
  const chars=Array.from(lines[0]);
  let mid=Math.ceil(chars.length/2);
  for (let k=0;k<Math.min(14,mid*.4);k++) {
    if (chars[mid+k]===' ') { mid+=k; break; }
    if (chars[mid-k]===' ') { mid-=k; break; }
  }
  return [chars.slice(0,mid).join(''),chars.slice(mid).join('')];
}
function words(s) {
  const {c,f,w,h,pad,time}=s, lyrics=f.lyrics;
  if (!lyrics?.lines?.length) return sleeve(s);
  const wide=w/h>=1.18, d=wide?Math.min(w*.315,h*.60):Math.min(w*.45,h*.27);
  const left=wide?w*.082:(w-d)/2, top=wide?(h-d-64)/2:pad;
  jacket(s,left,top,d);
  text(c,f.title,left+d/2,top+d+30,21,600,paper,d+pad,'center');
  text(c,f.artist,left+d/2,top+d+58,16,400,quiet,d+pad,'center');
  const x=wide?left+d+w*.086:pad;
  const span=w-x-pad, align=wide?'left':'center', anchor=wide?x:w*.5;
  const start=wide?pad:top+d+96, end=h-pad-38;
  const mid=(start+end)/2, gap=Math.min(66,(end-start)/5);
  const active=lyrics.timed ? audioLyricIndex(lyrics.lines,time) : -1;
  let current=active;
  if (current<0) {
    if (!lyrics.timed) current=Math.min(2,Math.floor(lyrics.lines.length/2));
    else {
      let lo=0,hi=lyrics.lines.length;
      while (lo<hi) {
        const n=(lo+hi)>>>1;
        if (lyrics.lines[n].sec<=time) lo=n+1;
        else hi=n;
      }
      current=lo-1;
    }
  }
  for (let i=-2;i<=2;i++) {
    const index=current+i, str=lyrics.lines[index]?.text;
    if (!str) continue;
    const selected=index===active;
    const size=selected?Math.min(30,gap*.51):Math.min(20,gap*.39);
    const row=lyricRow(c,str,size,span), wrapped=row.length>1 && !str.includes('\n');
    const y=mid+i*gap, ink=selected?paper:quiet;
    c.globalAlpha=lyrics.timed && !selected ? (Math.abs(i)===2 ? .62:.83) : 1;
    if (wrapped) {
      const compact=Math.min(size,gap*.38);
      text(c,row[0],anchor,y-gap*.22,compact,selected?600:400,ink,span,align);
      text(c,row[1],anchor,y+gap*.22,compact,selected?600:400,ink,span,align);
    } else {
      text(c,row[0],anchor,y-(row.length>1?gap*.18:0),size,selected?600:400,ink,span,align);
      if (row[1]) text(c,row[1],anchor,y+gap*.31,Math.min(16,gap*.30),400,selected?mint:quiet,span,align);
    }
  }
  c.globalAlpha=1;
  strip(s,x,h-pad,span,26);
}

const painters={bars,ring,waterfall,wave,pulse,sleeve,lyrics:words};
export function createAudioSpectrum({mode='bars',reducedMotion=false}={}) {
  const paint=Object.hasOwn(painters,mode) ? painters[mode] : bars;
  return {
    draw(c,f,width,height) {
      if (!c || !f || !Number.isFinite(width) || !Number.isFinite(height) || width<=0 || height<=0) return;
      const unit=Math.min(width,height)/540, w=width/unit,h=height/unit;
      const time=Number.isFinite(f.time)?Math.max(0,f.time):0, rms=level(f.rms);
      c.save();
      try {
        c.scale(unit,unit); c.beginPath(); c.rect(0,0,w,h); c.clip();
        c.globalAlpha=1; c.globalCompositeOperation='source-over';
        c.lineJoin='round'; c.lineCap='butt'; c.textBaseline='middle';
        c.fillStyle='#4e9fff';
        if (typeof f.accent==='string') c.fillStyle=f.accent;
        const accent=c.fillStyle;
        c.fillStyle=gradient(c.createLinearGradient(0,0,w,h),['#101b31','#080f1c','#0e1326']);
        c.fillRect(0,0,w,h);
        wash(c,w*.14,0,Math.max(w,h)*.64,accent,.13);
        wash(c,w,h,Math.max(w,h)*.47,lilac,.09);
        paint({c,f,w,h,unit,pad:32,accent,time,rms,beat:level(f.beat),still:reducedMotion});
      } finally { c.restore(); }
    },
    // No retained bitmaps, timers, analyser nodes or arrays. Covers are owned
    // by the caller and may still be in use by an export or a second preview.
    reset() {},
    dispose() {},
  };
}
