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

// Search and Dot accept the same questions. Only stable IDs may leave this module.
const queries = [
  ['playedit.training', /制库|製庫|声库制作|聲庫製作|训练声库|訓練聲庫|音源制作|音源を作|train (?:a )?voicebank|make (?:a )?voicebank/],
  ['create.review', /转完.{0,6}找不到|轉完.{0,6}找不到|校对|校對|找结果|找結果|校正|where.{0,10}(?:transcription|result)|review (?:the )?notes/],
  ['create.engines', /显卡没跑|顯卡沒跑|gpu.{0,8}(?:回退|退回|切到|cpu|fallback|フォールバック|使われない)|没用到显卡|沒用到顯卡|cpu 跑/],
  ['create.render', /导出视频|導出影片|導出視頻|渲染视频|视频导出|輸出影片|视频怎么导出|export (?:a )?video|動画.{0,4}書き出/],
  ['create.queue', /把录音转成|把錄音轉成|音频转|音訊轉|audio to midi|音声から/],
];
export function guideIntent(query){
  const term=normalize(String(query||'').slice(0,1600));
  return queries.find(([,match])=>match.test(term))?.[0];
}
export function locateStep(chapters,key){
  for(const [chapter,group] of chapters.entries()){
    const step=group.steps.findIndex(s=>key===group.id+'.'+s.id);
    if(step>=0)return {chapter,step};
  }
  return null;
}

const normalize=value=>String(value||'').normalize('NFKC').toLowerCase().trim();
export function findGuideSteps(chapters, query, shortcuts=s=>s) {
  const terms=normalize(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const matches=[], intent=guideIntent(query);
  chapters.forEach((c,chapter)=>c.steps.forEach((s,step)=>{
    const title=normalize(s.title);
    const detail=normalize(shortcuts(s.desc));
    const synonyms={
      training:'制库 声库制作 diffsinger train voicebank 音源制作',
      review:'校对与编排 复核 转录失败 入库 导入失败 review 校正',
      engines:'gpu cuda torch 加速 cpu fallback 回退 兼容性 dettato',
      models:'模型下载 安装 权重 资源中心 download repair',
      shortcuts:'F1 帮助 快捷键 help',
    };
    const haystack=[title,detail,normalize(c.title),normalize(synonyms[s.id])].join(' ');
    const exact=intent===c.id+'.'+s.id;
    if (!exact&&!terms.every(term=>haystack.includes(term))) return;
    const rank=terms.reduce((n,term)=>n+(title.includes(term)?4:detail.includes(term)?1:0),0);
    matches.push({key:c.id+'-'+s.id,chapter,step,title:s.title,group:c.title,rank:rank+(exact?1000:0)});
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
