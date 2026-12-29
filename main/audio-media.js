'use strict';
// Only random, per-renderer capabilities enter the media URL. No request URL
// is ever interpreted as a path. Using an open descriptor also closes the
// replacement race between a range size check and the stream read.
const {randomBytes} = require('node:crypto');
const {open} = require('node:fs/promises');
const {Readable} = require('node:stream');
const SCHEME = 'fufu-media';

function registerMediaScheme(protocol) {
  protocol.registerSchemesAsPrivileged([{scheme:SCHEME,privileges:{
    standard:true, secure:true, stream:true, supportFetchAPI:true, corsEnabled:true,
  }}]);
}
function byteRange(input,size) {
  if (!Number.isSafeInteger(size) || size <= 0) return null;
  if (input == null) return {start:0,end:size-1,status:200};
  const match = /^bytes=(\d*)-(\d*)$/i.exec(input.trim());
  if (!match || !(match[1] || match[2])) return null;
  const first = match[1] ? Number(match[1]) : Math.max(0,size-Number(match[2]));
  const last = match[1] && match[2] ? Number(match[2]) : size-1;
  if (![first,last].every(Number.isSafeInteger) || first>last || first>=size) return null;
  return {start:first,end:Math.min(size-1,last),status:206};
}

function createMediaService() {
  const tickets = new Map();
  const release = (owner,url) => {
    const entry=tickets.get(url);
    if (!entry || entry.owner!==owner) return;
    tickets.delete(url);
    for (const s of entry.streams) s.destroy();
    entry.done?.();
  };
  function close(owner) {
    for (const [url,row] of tickets) if (owner==null || row.owner===owner) release(row.owner,url);
  }
  function issue(owner,item,done) {
    if (tickets.size>=64) throw Error('MEDIA_LIMIT');
    const url=SCHEME+'://library/'+randomBytes(24).toString('hex');
    tickets.set(url,{...item,owner,done,streams:new Set()});
    return url;
  }
  async function handle(req) {
    const row=tickets.get(req.url);
    if (!row) return new Response(null,{status:404});
    const origin=req.headers.get('origin');
    if (origin && !['null','file://','http://localhost:5173','http://127.0.0.1:5173'].includes(origin)) return new Response(null,{status:403});
    const headers={'access-control-allow-origin':'*','accept-ranges':'bytes','cache-control':'private, no-store',
      'content-type':row.mime,'x-content-type-options':'nosniff'};
    if (req.method==='OPTIONS') return new Response(null,{status:204,headers:{...headers,
      'access-control-allow-methods':'HEAD, GET','access-control-allow-headers':'Range'}});
    if (!['GET','HEAD'].includes(req.method)) return new Response(null,{status:405,headers:{Allow:'GET, HEAD'}});
    let file;
    try {
      file=await open(row.path,'r');
      const st=await file.stat();
      if(!st.isFile() || st.size!==row.size || st.mtimeMs!==row.mtimeMs ||
         (row.ino && row.ino!==st.ino) || !tickets.has(req.url)) return new Response(null,{status:410,headers});
      const range=byteRange(req.headers.get('range'),st.size);
      if (!range) return new Response(null,{status:416,headers:{...headers,'content-range':'bytes */'+st.size}});
      const {start,end,status}=range;
      if (status===206) headers['content-range']='bytes '+start+'-'+end+'/'+st.size;
      headers['content-length']=String(end-start+1);
      if(req.method==='HEAD') return new Response(null,{headers,status});
      if (req.signal.aborted) return new Response(null,{status:408});
      const stream=file.createReadStream({start,end,autoClose:true,highWaterMark:128*1024,signal:req.signal});
      file=null;
      row.streams.add(stream);
      stream.once('close',()=>row.streams.delete(stream));
      // Use a byte-counted high water mark, not the default *chunk count*
      // copied from the Node stream. This keeps a paused 4 GiB source bounded.
      const body=Readable.toWeb(stream,{strategy:{highWaterMark:256*1024,size:chunk=>chunk.byteLength}});
      return new Response(body,{headers,status});
    } catch { return new Response(null,{status:404,headers}); }
    finally { if (file) await file.close().catch(()=>{}); }
  }
  const holds=path=>Array.from(tickets.values()).some(row=>row.path===path);
  return {issue,release,close,handle,holds,scheme:SCHEME};
}
module.exports={registerMediaScheme,byteRange,createMediaService};
