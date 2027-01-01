import { compileManual } from './score-manual.js';
import { compileFullScore, compileTrackScore } from './musicxml_out.js';
import { pianoLayout } from './piano-staff.js';
import { notationRanges, sectionOptions, stackPages, unpackNotation } from './notation-data.js';
import { pageInfo } from './score-viewport.js';

const now=()=>performance.now();
let ready;
function getKit(url){
  return ready??=(async()=>{
    // Vite dev uses a module worker, packaged file:// uses a classic worker.
    // The URL is the application's own pinned UMD bundle, never MIDI input.
    try { importScripts(url); } catch (error) {
      if(!(error instanceof TypeError))throw error;
      await import(/* @vite-ignore */ url);
    }
    const ver=self.verovio;
    if(!ver?.toolkit||!ver.module)throw Error('Verovio unavailable');
    if(!ver.module.calledRun)await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Verovio startup timeout')),15000);
      ver.module.onRuntimeInitialized=()=>{clearTimeout(timer);resolve();};
    });
    return ver.toolkit;
  })();
}

let model,source,notationKey,layout,ranges,options,Kit,kit,current=-1,xmlStream;
let manualPages,engraving;
function compile(data,settings) {
  const {part,full,hand,split,notation}=settings;
  const song=unpackNotation(data);
  if(settings.manual){layout=null;return compileManual(song,settings);}
  const track=song.tracks[part];
  const piano=track&&!track.isDrum?pianoLayout(track,hand,split,song.tpb):null;
  layout=piano?{mode:piano.mode,staff:!!piano.staff,left:piano.left,right:piano.right}:null;
  const usePart=!full||!!piano?.staff;
  return usePart?compileTrackScore(song,part,piano,notation):compileFullScore(song,notation);
}

function release(){
  kit?.destroy?.();kit=null;current=-1;
}
async function configure(req){
  release();
  const start=now(), {settings, key, data, url, print}=req;
  // Loading WASM overlaps compilation. A MusicXML-only export has no
  // dependency on WebAssembly, fonts or a working GPU.
  const load=url&&!settings.manual&&getKit(url);
  if(load)load.catch(()=>{});
  if(data){source=data;notationKey=null;model=null;}
  if(!model||notationKey!==key){
    model=null;
    model=compile(source,settings);
    notationKey=key;
  }
  const compileMs=now()-start;
  if(!url){
    xmlStream=model.chunks();
    return {layout,compileMs,parts:model.partCount,bars:model.bars};
  }
  options={...req.options};
  engraving={hideEmpty:!!settings.notation?.hideEmpty};
  if(layout?.mode==='both')options.condense='none';
  manualPages=settings.manual?model.paginate(options,print):null;
  ranges=manualPages?.breaks||notationRanges(model,options,print);
  Kit=await load;
  return {layout,manual:!!manualPages,compileMs,readyMs:now()-start,parts:model.partCount,breaks:ranges.slice()};
}
function load(index,withMap){
  if(!Number.isInteger(index)||index<0||index>=ranges.length-1)throw Error('Invalid section');
  release();
  const start=now();
  const page=model.render(ranges[index],ranges[index+1],withMap,engraving);
  const xmlMs=now()-start;
  kit=new Kit();
  kit.setOptions(sectionOptions(options,ranges[index+1],model.bars));
  const result=kit.loadData(page.xml);
  const count=kit.getPageCount();
  if(result===false||result<0||count<1||count>10000)throw Error('MusicXML · '+(ranges[index]+1));
  current=index;
  return {map:page.noteMap,xmlMs,loadMs:now()-start-xmlMs,count};
}
function page(n) {
  const svg=kit.renderToSVG(n,{});
  return {...pageInfo(svg),svg};
}
function view(index) {
  if(manualPages){
    const start=now();
    const {map,svg}=model.render(index,manualPages,options);
    return {map,bytes:new TextEncoder().encode(svg),xmlMs:0,loadMs:0,svgMs:now()-start,physical:1};
  }
  const {map,xmlMs,loadMs,count}=load(index,true);
  try {
    const start=now(),sheets=[];
    let total=0,units=0;
    for(let i=1;i<=count;i++){
      const sheet=page(i);
      total+=sheet.count;
      units+=sheet.svg.length;
      if(units>24*1024*1024)throw Error('Score page too large');
      sheets.push(sheet);
    }
    if(total!==ranges[index+1]-ranges[index])throw Error('Measure count mismatch · '+(ranges[index]+1));
    const bytes=new TextEncoder().encode(stackPages(sheets));
    return {bytes,map,xmlMs,loadMs,svgMs:now()-start,physical:count};
  } finally {release();}
}
function nextXml(){
  let chunk='',done=false;
  while(chunk.length<196608){
    const row=xmlStream.next();
    if(row.done){done=true;break;}
    chunk+=row.value;
  }
  return {bytes:new TextEncoder().encode(chunk),done};
}
self.onmessage=async ({data:req})=>{
  const {op,index}=req;
  try {
    let result;
    if(op==='configure')result=await configure(req);
    else if(op==='view')result=view(index);
    else if(op==='count')result={count:manualPages?1:load(index,false).count};
    else if(op==='sheet'&&manualPages){
      result={bytes:new TextEncoder().encode(model.render(index,manualPages,options,true).svg)};
    }
    else if(op==='sheet'){
      if(current!==index)load(index,false);
      result={bytes:new TextEncoder().encode(page(req.sheet).svg)};
    } else if(op==='xml')result=nextXml();
    else throw Error('Unknown notation request');
    const buffer=result.bytes?.buffer||result.breaks?.buffer;
    self.postMessage(result,buffer?[buffer]:[]);
  } catch(error){
    release();
    self.postMessage({error:String(error.message||error).slice(0,220)});
  }
};
