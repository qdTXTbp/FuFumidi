import { noteWindow } from './note_window.js';
import { pageForBar } from './notation-data.js';
import { scoreHeights } from './score-lru.js';

const svgNS = 'http://www.w3.org/2000/svg';

// The engraver expands the first measure for clefs/time signatures and
// stretches complex rhythms. Interpolate between actual engraved noteheads.
export function measureAxis(measure, left, right, positions) {
  const anchors = [];
  for (const [tick,x] of [...positions].sort((a,b) => a[0]-b[0])) {
    if (tick < measure.start || tick >= measure.end || !(x > left && x < right)) continue;
    const last = anchors[anchors.length-1];
    if (!last || (last[0] < tick && last[1] < x)) anchors.push([tick,x]);
  }
  if (!anchors.length || anchors[0][0] !== measure.start) anchors.unshift([measure.start,left]);
  anchors.push([measure.end,right]);
  function at(tick) {
    let lo = 0, hi = anchors.length-1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (anchors[mid][0] <= tick) lo = mid; else hi = mid;
    }
    const [a,x] = anchors[lo], [b,y] = anchors[hi];
    return x + (y-x) * Math.max(0,Math.min(1,(tick-a)/(b-a)));
  }
  return at;
}

function element(tag, attrs) {
  const node = document.createElementNS(svgNS,tag);
  for (const [name,value] of Object.entries(attrs)) node.setAttribute(name,String(value));
  return node;
}

function barGeometry(bar, measure, noteMap, tpb) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  if(bar.dataset.bounds)[left,top,right,bottom]=bar.dataset.bounds.split(',').map(Number);
  else for (const line of bar.querySelectorAll(':scope > .staff > path')) {
    const m = /^M(-?[\d.]+) +(-?[\d.]+) L(-?[\d.]+) +(-?[\d.]+)$/.exec(line.getAttribute('d'));
    if (!m || m[2] !== m[4]) continue;
    left = Math.min(left,+m[1]); right = Math.max(right,+m[3]);
    top = Math.min(top,+m[2]); bottom = Math.max(bottom,+m[4]);
  }
  if (!(right > left && bottom > top)) return null;
  const positions = new Map();
  for (const n of bar.querySelectorAll('.note')) {
    const tick = noteMap.get(n.id)?.tick;
    if (tick == null || positions.has(tick)) continue;
    if(n.dataset.x){positions.set(tick,Number(n.dataset.x));continue;}
    const m = /^translate\((-?[\d.]+)/.exec(n.querySelector('.notehead use')?.getAttribute('transform') || '');
    if (m) positions.set(tick,+m[1]+90);
  }
  const xAt = measureAxis(measure,left,right,positions);
  const rect = element('rect',{x:left, y:top-155, width:right-left, height:bottom-top+310,rx:42,class:'fu-bar-area'});
  bar.prepend(rect);
  const beat = tpb * 4 / measure.den;
  let guides = '';
  for (let b=1; b < Math.min(128,measure.num); ++b) {
    const tick = measure.start + beat*b;
    if (tick >= measure.end) break;
    guides += 'M'+Math.round(xAt(tick))+' '+(top-90)+'V'+(bottom+90);
  }
  if (guides) rect.after(element('path',{d:guides,class:'fu-guide'}));
  return { xAt, top:top-135, bottom:bottom+135, rect, left, right };
}

export function pageInfo(svg) {
  const tag = /^<svg\b[^>]*>/m.exec(svg)?.[0] || '';
  const width = Number(/\bwidth="([\d.]+)/.exec(tag)?.[1]);
  const height = Number(/\bheight="([\d.]+)/.exec(tag)?.[1]);
  const count = (svg.match(/\bclass="measure(?: |")/g) || []).length;
  if (!(width > 0 && height > 0 && count)) throw new Error('Invalid score page');
  return { width,height,count };
}

// Keep SVG source for printing. Only adjacent pages need live DOM nodes,
// their click targets, measure geometry and the playback index.
export function createScoreViewport(el, meters, noteMap, expectedPages, tpb=480, demand=null) {
  const pages=[], fields=new Map(), mounted=new Map();
  let activeBar, cursor, single=false,range=null, anchor=0;
  let heights, topGap, bottomGap, pending=[], busy=false;
  const shells=new Set();
  // Only mounted measures keep DOM state. Unseen measures need one binary
  // lookup into the worker's packed breakpoints, not a full object array.
  const bars=demand?new Proxy({length:demand.breaks[expectedPages]},{
    get(obj,key){
      if(typeof key==='symbol'||key in obj)return obj[key];
      const i=Number(key);
      if(Number.isInteger(i)&&i>=0&&i<obj.length)return fields.get(i)||{page:pageForBar(demand.breaks,i)};
    }
  }):[];
  if(demand){
    for(let i=0;i<expectedPages;i++){
      const first=demand.breaks[i];
      pages.push({first,count:demand.breaks[i+1]-first});
    }
    const estimate=Math.max(20,Math.min(demand.estimate,12000000/expectedPages));
    heights=scoreHeights(expectedPages,estimate);
    topGap=document.createElement('div');
    bottomGap=document.createElement('div');
    el.replaceChildren(topGap,bottomGap);
    el.classList.remove('fu-paged');
  }
  function gaps(){
    const a=Math.min(...shells),b=Math.max(...shells)+1;
    topGap.style.height=(single?0:heights.top(a))+'px';
    bottomGap.style.height=(single?0:heights.top(expectedPages)-heights.top(b))+'px';
  }
  function install(i,data){
    const p=pages[i];
    if(!p.sheet||mounted.has(i))return;
    const {width,height,count}=pageInfo(data.svg);
    if(count!==p.count)throw Error('Incomplete page · '+(i+1));
    const size=height*Math.min(1,demand.width/width);
    const delta=heights.set(i,size+10);
    p.sheet.style.height=size+'px';
    p.info=data.map;
    for(const [k,v] of data.map)noteMap.set(k,v);
    p.svg=data.svg;
    mount(i);
    p.svg=null;
    if(!single&&i<anchor&&delta)demand.scroll.scrollTop+=delta;
    select(range);
    demand.metrics?.(i,data);
  }
  async function pump(){
    if(busy)return;
    busy=true;
    try{
      while(pending.length&&demand.valid()){
        const i=pending.shift();
        if(mounted.has(i))continue;
        try{
          const data=await demand.read(i,()=>demand.valid()&&shells.has(i));
          if(!demand.valid()||!shells.has(i))continue;
          install(i,data);
          demand.changed(i);
        }catch(e){
          if(demand.valid()&&e.name!=='AbortError'&&shells.has(i))demand.error(e,i);
        }
      }
    }finally{busy=false;}
  }
  function windowAt(index,end){
    anchor=index;
    const a=Math.max(0,index-1),b=Math.min(expectedPages-1,Math.max(index,Math.min(end,index+3))+1);
    for(const old of shells)if(old<a||old>b){
      if(mounted.has(old))unmount(old);
      pages[old].sheet.remove();
      pages[old].sheet=null;
      shells.delete(old);
    }
    let after=bottomGap;
    for(let i=b;i>=a;--i){
      const p=pages[i];
      if(!p.sheet){
        const node=p.sheet=document.createElement('div');
        node.className='score-sheet';
        node.style.margin=single?'0':'0 0 10px';
        node.style.height=Math.max(1,heights.heights[i]-10)+'px';
        node.dataset.page=String(i+1);
        el.insertBefore(node,after);
        shells.add(i);
      }
      p.sheet.classList.toggle('sheet-visible',i===index);
      after=p.sheet;
    }
    gaps();
    pending=[];
    for(const i of [index,...Array.from({length:b-index},(_,k)=>index+k+1),index-1]){
      if(i<0||mounted.has(i))continue;
      const data=demand.peek(i);
      if(data)install(i,data);
      else pending.push(i);
    }
    pump();
  }
  function append(svg) {
    const {width,height,count} = pageInfo(svg);
    const sheet = document.createElement('div');
    sheet.className = 'score-sheet';
    sheet.style.aspectRatio = width+' / '+height;
    const page = pages.length;
    const first = bars.length;
    for (let j=0; j<count; j++) bars.push({page});
    pages.push({sheet,svg,first,count});
    el.appendChild(sheet);
    if (page === 0) mount(page);
  }
  function mount(index) {
    if (mounted.has(index)) return;
    const {sheet,svg,first} = pages[index];
    sheet.innerHTML = svg;
    const notes = [];
    let i = first;
    for (const bar of sheet.querySelectorAll('.measure')) {
      const entry=bars[i];
      if(demand)fields.set(i,entry);
      entry.line = bar.closest('.system') || bar;
      entry.node = bar;
      if (i < meters.count) {
        bar.dataset.measure = String(i);
        entry.geom = barGeometry(bar,meters.at(i),noteMap,tpb);
      }
      ++i;
    }
    for (const node of sheet.querySelectorAll('.note')) {
      const info = noteMap.get(node.id);
      if (!info) continue;
      const start = info.sourceTick ?? info.tick;
      const end = info.sourceEnd ?? (info.tick + info.dur);
      node.dataset.tick = String(start);
      if (info.hand) node.dataset.hand = info.hand;
      notes.push({start,end,node});
    }
    notes.sort((a,b) => a.start-b.start);
    mounted.set(index,noteWindow(notes));
  }
  function unmount(index) {
    const {sheet,first,count} = pages[index];
    if (activeBar?.page === index) { activeBar = null; cursor = null; }
    sheet.classList.remove('sheet-visible');
    sheet.replaceChildren();
    mounted.delete(index);
    if(demand){
      for(let i=first;i<first+count;i++)fields.delete(i);
      for(const k of pages[index].info.keys())noteMap.delete(k);
      pages[index].info=null;
    }else for(let i=first;i<first+count;i++)bars[i]={page:index};
  }
  function show(index, paged, end = index) {
    if (single !== paged) {
      single = paged;
      el.classList.toggle('fu-paged',paged);
    }
    if(demand){windowAt(index,end);return;}
    const radius = expectedPages <= 5 ? expectedPages : 1;
    const a = Math.max(index-radius,0), b = Math.min(end+radius,pages.length-1);
    for (const old of mounted.keys()) {
      if (old < a || old > b) unmount(old);
    }
    for (let i=a; i<=b; ++i) {
      mount(i);
      pages[i].sheet.classList.toggle('sheet-visible',i === index);
    }
  }
  function pageAt(clientY) {
    if(demand)return heights.at(clientY-el.getBoundingClientRect().top);
    let lo = 0, hi = pages.length;
    while (lo+1 < hi) {
      const mid = (lo+hi) >> 1;
      if (pages[mid].sheet.getBoundingClientRect().top <= clientY) lo=mid; else hi=mid;
    }
    return lo;
  }
  function mark(index,tick) {
    const bar = bars[index];
    if (activeBar !== bar || (bar?.geom && !cursor)) {
      activeBar?.node?.classList.remove('fu-current');
      cursor?.remove();
      cursor = null;
      activeBar = bar;
      if (bar?.node && bar.geom) {
        bar.node.classList.add('fu-current');
        cursor = element('path',{class:'fu-playhead', d:'M0 '+bar.geom.top+'V'+bar.geom.bottom});
        bar.node.appendChild(cursor);
      }
    }
    if (cursor) cursor.setAttribute('transform','translate('+Math.round(bar.geom.xAt(tick))+',0)');
  }
  function select(value) {
    range=value;
    for (const i of mounted.keys()) {
      const {first,count} = pages[i];
      for (let n=first; n<first+count && n<meters.count; n++) {
        const m = meters.at(n);
        bars[n].node?.classList.toggle('fu-chosen',!!range && m.end > range.from && m.start < range.to);
      }
    }
  }
  function visit(from,to,fn) { for (const fnPage of mounted.values()) fnPage(from,to,fn); }
  // All hit tests use the engraved staff rectangle, not the width of the
  // whole SVG (which also contains margins, clefs and text). Only currently
  // mounted pages have geometry. The fallback handles gaps between systems.
  function box(index) {
    const geom=bars[index]?.geom;
    const rect=geom?.rect.getBoundingClientRect();
    return rect?.width && rect.height ? { index, rect, geom } : null;
  }
  function barAt(x,y) {
    const node=el.ownerDocument.elementFromPoint(x,y)?.closest('[data-measure]');
    if(node && el.contains(node)) {
      const hit=box(Number(node.dataset.measure));
      if(hit)return hit;
    }
    let best=null,distance=Infinity;
    for(const n of mounted.keys()) {
      const {sheet,first,count}=pages[n];
      if(single&&!sheet.classList.contains('sheet-visible'))continue;
      const outer=sheet.getBoundingClientRect();
      if(outer.top-y>distance || y-outer.bottom>distance)continue;
      for(let i=first;i<first+count;i++) {
        const hit=box(i);
        if(!hit)continue;
        const r=hit.rect;
        const d=Math.max(r.left-x,x-r.right,0)+2*Math.max(r.top-y,y-r.bottom,0);
        if(d===0)return hit;
        if(d<distance) {best=hit;distance=d;}
      }
    }
    return best;
  }
  return {append,show,pageAt,visit,mark,select,box,barAt,bars,pages,noteMap,read:demand?.read};
}
