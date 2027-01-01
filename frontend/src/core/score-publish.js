// Sequential page pipeline. A frame of RGB data exists only while encoding that page.
import { t } from './i18n.js';
export async function drawPage(svg) {
  const url=URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));
  const img=new Image();
  try { img.src=url; await img.decode(); } finally { URL.revokeObjectURL(url); }
  const w=img.naturalWidth,h=img.naturalHeight;
  if (!w || !h) throw new Error(t('生成失败'));
  const scale=Math.min(2,16384/Math.max(w,h),Math.sqrt(32000000/(w*h)));
  const cv=document.createElement('canvas');
  cv.width=Math.max(1,Math.round(w*scale));
  cv.height=Math.max(1,Math.round(h*scale));
  const ctx=cv.getContext('2d',{alpha:false,willReadFrequently:true});
  ctx.fillStyle='#fff'; // ui-tokens-allow white paper
  ctx.fillRect(0,0,cv.width,cv.height);
  ctx.drawImage(img,0,0,cv.width,cv.height);
  return cv;
}

async function encodePage(svg,mode,signal) {
  const cv=await drawPage(svg);
  const {width,height}=cv;
  try {
    if(mode!=='pdf'){
      const blob=await new Promise(resolve=>cv.toBlob(resolve,'image/png'));
      if(!blob) throw new Error(t('生成失败'));
      return {width,height,bytes:new Uint8Array(await blob.arrayBuffer())};
    }
    const ctx=cv.getContext('2d');
    const deflater=new CompressionStream('deflate');
    const compressed=new Response(deflater.readable).arrayBuffer();
    const writer=deflater.writable.getWriter();
    try {
      for(let y=0;y<height;y+=128) {
        signal.throwIfAborted();
        const raw=ctx.getImageData(0,y,width,Math.min(128,height-y)).data;
        let n=0;
        for(let i=0;i<raw.length;i+=4) {
          raw[n++]=raw[i];raw[n++]=raw[i+1];raw[n++]=raw[i+2];
        }
        await writer.write(raw.subarray(0,n));
      }
      await writer.close();
    } catch(e) {
      await writer.abort().catch(()=>{ /* worker already closed */ });
      await compressed.catch(()=>{ /* propagate original error */ });
      throw e;
    }
    return {width,height,bytes:new Uint8Array(await compressed)};
  } finally {cv.width=cv.height=1;}
}

export async function verifyPdf(size,count,read,signal,report){
  const pdf=await import('pdfjs-dist');
  const worker=await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdf.GlobalWorkerOptions.workerSrc=worker.default;
  const first=await read(0,Math.min(size,65536));
  const range=new pdf.PDFDataRangeTransport(size,first);
  // Serialize range requests. Large image streams can span multiple chunks.
  let pending=Promise.resolve(), fail;
  const failure=new Promise((_,reject)=>{fail=reject;});
  range.requestDataRange=(start,end)=>{
    pending=pending.then(async()=>{
      for(let at=start;at<end;){
        signal.throwIfAborted();
        const len=Math.min(2*1024*1024,end-at);
        const bytes=await read(at,len);
        range.onDataRange(at,bytes);
        at+=len;
      }
    }).catch(fail);
  };
  const job=pdf.getDocument({range,length:size,disableAutoFetch:true,disableStream:true,isEvalSupported:false,stopAtErrors:true});
  const abort=()=>fail(new DOMException('Cancelled','AbortError'));
  signal.addEventListener('abort',abort,{once:true});
  const wait=p=>Promise.race([p,failure]);
  try {
    const doc=await wait(job.promise);
    if(doc.numPages!==count) throw new Error(t('导出页数不一致'));
    const cv=document.createElement('canvas');
    const ctx=cv.getContext('2d',{willReadFrequently:true});
    for(let i=1;i<=count;i++){
      signal.throwIfAborted();
      report(i);
      const page=await wait(doc.getPage(i));
      const vp=page.getViewport({scale:1});
      if(Math.abs(vp.width-595.28)>1||Math.abs(vp.height-841.89)>1)throw new Error('A4 · '+i);
      cv.width=Math.ceil(vp.width);cv.height=Math.ceil(vp.height);
      await wait(page.render({canvasContext:ctx,viewport:vp}).promise);
      const data=ctx.getImageData(0,0,cv.width,cv.height).data;
      if(!data.some(x=>x<248))throw new Error(t('检测到空白页')+' '+i);
      page.cleanup();
      if(i%8===0)await wait(doc.cleanup());
    }
    cv.width=cv.height=1;
  } finally {signal.removeEventListener('abort',abort);await job.destroy();}
}

export async function publishPages(bridge,svgs,name,mode,signal,report,signature='') {
  const count=svgs.length;
  if (!count || (Array.isArray(svgs)&&svgs.some(svg=>!svg))) throw new Error(t('没有可导出的乐谱'));
  let id;
  async function send(op,data={}){
    signal.throwIfAborted();
    const response=await bridge.scorePages({id,op,...data});
    if(response.canceled)throw new DOMException('Cancelled','AbortError');
    if(!response.ok) throw new Error(response.error||op);
    return response;
  }
  try {
    id=(await send('begin',{mode,name,count,signature})).id;
    for(let index=1;index<=count;index++){
      report(t('正在写入'),index,count);
      const svg=svgs.get?await svgs.get(index-1):svgs[index-1];
      signal.throwIfAborted();
      let page;
      try {page=await encodePage(svg,mode,signal);}
      catch(e){signal.throwIfAborted();page=await encodePage(svg,mode,signal);}
      await send('append',{index,...page});
    }
    const {size}=await send('seal');
    if(mode==='pdf') await verifyPdf(size,count,async(at,length)=>{
      const r=await send('read',{at,length});
      return new Uint8Array(r.bytes);
    },signal,i=>report(t('正在校验'),i,count));
    const {path}=await send('finish',{verified:count});
    id=undefined;
    return path;
  } finally {
    if(id) await bridge.scorePages({op:'cancel',id}).catch(()=>{ /* job closed */ });
  }
}
