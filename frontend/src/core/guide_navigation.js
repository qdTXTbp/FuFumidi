// Stable IDs survive translation, inserted chapters and reordered steps.
export const TOUR_CURSOR = 'fufumidi_guide_position';
export function restoreTourCursor(chapters, raw) {
  let saved;
  try { saved=JSON.parse(raw); } catch { return null; }
  const chapter=chapters.findIndex(c=>c.id===saved?.chapter);
  if (chapter<0) return null;
  const step=chapters[chapter].steps.findIndex(s=>s.id===saved?.step);
  return step<0 ? null : {chapter,step};
}

const normalize=value=>String(value||'').normalize('NFKC').toLowerCase().trim();
export function findGuideSteps(chapters, query, shortcuts=s=>s) {
  const terms=normalize(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const matches=[];
  chapters.forEach((c,chapter)=>c.steps.forEach((s,step)=>{
    const title=normalize(s.title);
    const detail=normalize(shortcuts(s.desc));
    const haystack=[title,detail,normalize(c.title)].join(' ');
    if (!terms.every(term=>haystack.includes(term))) return;
    const rank=terms.reduce((n,term)=>n+(title.includes(term)?4:detail.includes(term)?1:0),0);
    matches.push({key:c.id+'-'+s.id,chapter,step,title:s.title,group:c.title,rank});
  }));
  return matches.sort((a,b)=>b.rank-a.rank);
}

// Work in the overlay's CSS pixels. A zoomed window can have a different
// coordinate space from getBoundingClientRect(). Prefer a clear side and
// keep the dialog reachable even when the target is the entire workspace.
export function spotlightBox(bounds, width, height, scale=1) {
  if (!(width>0 && height>0 && scale>0)) return null;
  const x=Math.max(0,bounds.left/scale),y=Math.max(0,bounds.top/scale);
  const right=Math.min(width,(bounds.left+bounds.width)/scale);
  const bottom=Math.min(height,(bounds.top+bounds.height)/scale);
  if (!(right-x>=2 && bottom-y>=2)) return null;
  const left=Math.max(0,x-5),top=Math.max(0,y-5);
  return {left,top,width:Math.min(width,right+5)-left,height:Math.min(height,bottom+5)-top};
}

export function placeGuide(box, viewport, card) {
  if(!box || !card.width || !card.height)return {};
  const gap=16, w=viewport.width,h=viewport.height;
  const clamp=(v,min,max)=>Math.max(0,Math.min(Math.max(min,v),max));
  const cx=box.left+box.width/2-card.width/2, cy=box.top+box.height/2-card.height/2;
  const x=clamp(cx,gap,w-card.width-gap),y=clamp(cy,gap,h-card.height-gap);
  const right=box.left+box.width,bottom=box.top+box.height;
  // Keep controls near vertical navigation on its inside edge, not below
  // an animated button that may move through the lower viewport margin.
  const sideFirst=right<=w/4 || box.left>=w*3/4;
  const candidates=[
    {left:x,top:bottom+gap,free:h-bottom-card.height},
    {left:x,top:box.top-gap-card.height,free:box.top-card.height},
    {left:right+gap,top:y,free:w-right-card.width},
    {left:box.left-gap-card.width,top:y,free:box.left-card.width},
  ];
  if(sideFirst)candidates.push(...candidates.splice(0,2));
  // If none fits, favor the smallest overlap and keep the primary controls on screen.
  const spot=candidates.find(p=>p.free>=2*gap) || candidates.sort((a,b)=>b.free-a.free)[0];
  return {left:Math.round(clamp(spot.left,gap,w-card.width-gap))+'px',
    top:Math.round(clamp(spot.top,gap,h-card.height-gap))+'px',transform:'none'};
}
