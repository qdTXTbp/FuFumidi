import {ensure} from './creation/document.js';

// Limit PDF memory to the page tree and the streams PDF.js requests. The
// original file is never copied into one multi-hundred-MB IPC message.
async function openPdf(path,bridge){
  const pdf=await import('pdfjs-dist');
  const worker=await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdf.GlobalWorkerOptions.workerSrc=worker.default;
  const head=await bridge.scorePdfRange({path});
  ensure(head?.bytes?.length,'pdfRead');
  const chunk=256*1024;
  const transport=new pdf.PDFDataRangeTransport(head.size,new Uint8Array(head.bytes));
  let closed=false,task,failed;
  const error=new Promise((_,reject)=>{failed=reject;});
  const close=async()=>{if(!closed){closed=true;await task?.destroy().catch(()=>{});}};
  transport.requestDataRange=async(begin,end)=>{
    try{
      for(let start=begin;start<end&&!closed;start+=chunk){
        const data=await bridge.scorePdfRange({path,stamp:head.stamp,start,end:Math.min(end,start+chunk)});
        ensure(data?.bytes?.length,'pdfRead');
        if(!closed)transport.onDataRange(start,new Uint8Array(data.bytes));
      }
    }catch(e){failed(e);void close();}
  };
  task=pdf.getDocument({range:transport,rangeChunkSize:chunk,disableStream:true,disableAutoFetch:true,isEvalSupported:false});
  try{
    const doc=await Promise.race([task.promise,error]);
    return {total:doc.numPages,close,async draw(number,width){
      const page=await Promise.race([doc.getPage(number),error]);
      try{
        const base=page.getViewport({scale:1});
        const scale=Math.min(6,width/base.width,Math.sqrt(16e6/(base.width*base.height)),8192/Math.max(base.width,base.height));
        const viewport=page.getViewport({scale}),canvas=makeCanvas(viewport.width,viewport.height);
        await Promise.race([page.render({canvas,canvasContext:canvas.getContext('2d'),viewport}).promise,error]);
        return canvas;
      }finally{page.cleanup();}
    }};
  }catch(e){await close();throw e;}
}
function makeCanvas(w,h){
  const cv=document.createElement('canvas');
  cv.width=Math.max(1,Math.round(w));cv.height=Math.max(1,Math.round(h));
  const ctx=cv.getContext('2d');
  ensure(ctx,'tooLarge');
  ctx.fillStyle='white';ctx.fillRect(0,0,cv.width,cv.height);
  return cv;
}
export async function openSheets(items,bridge){
  const files=[],entries=[];
  try{
    for(const {path} of items){
      const src=/\.pdf$/i.test(path)?await openPdf(path,bridge):{total:1,close:async()=>{},async draw(n,width){
        const data=await bridge.readBinary(path);
        ensure(data,'missing');
        const bmp=await createImageBitmap(new Blob([data]));
        try{
          const k=Math.min(width/bmp.width,3,Math.sqrt(16e6/(bmp.width*bmp.height)),8192/Math.max(bmp.width,bmp.height));
          const cv=makeCanvas(bmp.width*k,bmp.height*k);
          cv.getContext('2d').drawImage(bmp,0,0,cv.width,cv.height);
          return cv;
        }finally{bmp.close();}
      }};
      files.push(src);
      ensure(src.total+entries.length<=100000,'tooLarge');
      for(let page=1;page<=src.total;page++)
        entries.push({file:files.length,page,src,path,name:path.split(/[\\/]/).pop()});
    }
    return {entries,close:()=>Promise.all(files.map(f=>f.close()))};
  }catch(e){await Promise.all(files.map(f=>f.close()));throw e;}
}
// Normalized coordinates refer to the rotated, margin-trimmed preview. Use
// the same transform at recognition resolution, including on portrait PDFs.
export function cropBounds(area,width,height){
  const x=Math.min(1,Math.max(0,Math.min(area.x,area.x2)));
  const y=Math.min(1,Math.max(0,Math.min(area.y,area.y2)));
  const right=Math.min(1,Math.max(0,Math.max(area.x,area.x2)));
  const bottom=Math.min(1,Math.max(0,Math.max(area.y,area.y2)));
  const sx=Math.round(x*width),sy=Math.round(y*height);
  const w=Math.round(right*width)-sx,h=Math.round(bottom*height)-sy;
  ensure(w>=2&&h>=2,'range');
  return {sx,sy,w,h};
}
export async function raster(entry,options,width=3200){
  const cv=await entry.src.draw(entry.page,width);
  const inset=Math.min(.2,Math.max(0,options.crop/100)),rot=options.turn%360;
  if(!inset&&!rot&&!options.area)return cv;
  const sx=Math.round(cv.width*inset),sy=Math.round(cv.height*inset);
  const w=cv.width-sx*2,h=cv.height-sy*2,swap=rot%180!==0;
  const dest=makeCanvas(swap?h:w,swap?w:h),ctx=dest.getContext('2d');
  ctx.translate(dest.width/2,dest.height/2);ctx.rotate(rot*Math.PI/180);
  ctx.drawImage(cv,sx,sy,w,h,-w/2,-h/2,w,h);
  cv.width=cv.height=1;
  if(!options.area)return dest;
  const rect=cropBounds(options.area,dest.width,dest.height);
  const region=makeCanvas(rect.w,rect.h);
  region.getContext('2d').drawImage(dest,rect.sx,rect.sy,rect.w,rect.h,0,0,rect.w,rect.h);
  dest.width=dest.height=1;
  return region;
}
