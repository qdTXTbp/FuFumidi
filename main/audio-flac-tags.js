'use strict';
// Native FLAC only. RFC 9639 §§8.6,8.8. Rebuild metadata blocks around
// byte-identical audio frames; no decode/re-encode, tag flattening or artwork URL.
const fs=require('node:fs');
const fsp=fs.promises;
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {inspect,unchanged,fingerprint}=require('./audio-probe');
const LIMIT=8*1024**2;
const magic=Buffer.from('fLaC');
const decoder=new TextDecoder('utf8',{fatal:true,ignoreBOM:true});
const fields={title:['TITLE'],artist:['ARTIST'],album:['ALBUM'],genre:['GENRE'],
  year:['DATE','YEAR'],trackNumber:['TRACKNUMBER','TRACK']};

function requireSafe(test,code='AUDIO_TAGS') {
  if(!test)throw Error(code);
}

function writable(row){
  return row?.container==='flac'&&row.codec==='flac'&&/\.flac$/i.test(row.path)&&
    row.startSec==null&&row.endSec==null&&!row.copied;
}
function revision(row){
  return createHash('sha256').update(JSON.stringify(row)).digest('hex');
}
function pending(row){
  const labels=Object.keys(fields).filter(k=>Object.hasOwn(row.override||{},k)
    &&row.override[k]!==row[k]&&row.override[k]);
  if(row.coverVersion&&row.coverVersion!==row.embeddedCoverVersion)labels.push('cover');
  return labels;
}

function sizedLE(data){
  const length=Buffer.alloc(4);
  length.writeUInt32LE(data.length);
  return Buffer.concat([length,data]);
}
function comment(data,changes){
  let pos=0;
  function uint(){
    requireSafe(pos+4<=data.length);
    const n=data.readUInt32LE(pos);pos+=4;
    return n;
  }
  function value(){
    const len=uint();
    requireSafe(pos+len<=data.length);
    const raw=data.subarray(pos,pos+len);pos+=len;
    try {return {raw,text:decoder.decode(raw)};}
    catch {throw Error('AUDIO_TAGS');}
  }
  const vendor=value(),count=uint();
  requireSafe(count<=16384);
  const lines=[];
  for(let i=0;i<count;i++){
    const {raw,text}=value();
    const j=text.indexOf('='),key=text.slice(0,j);
    requireSafe(j>0&&/^[\x20-\x3c\x3e-\x7d]+$/.test(key));
    lines.push({raw,name:key.toUpperCase(),key,old:text.slice(j+1)});
  }
  requireSafe(pos===data.length);
  for(const [key,v] of Object.entries(changes)){
    requireSafe(Object.hasOwn(fields,key));
    const aliases=fields[key],found=lines.filter(x=>aliases.includes(x.name));
    requireSafe(found.length<=1);
    const item=found[0]||{key:aliases[0],old:''};
    let text=String(v);
    requireSafe(text.length>0&&text.length<=300&&!/[\x00-\x1f]/.test(text)&&Buffer.from(text).toString()===text);
    if(key==='year'){
      // A four digit editor cannot safely replace a complete day or date range.
      requireSafe(/^\d{4}$/.test(text)&&(!item.old||/^\d{4}$/.test(item.old)));
    }
    if(key==='trackNumber'){
      const prior=item.old.match(/^\d+(\/\d+)?$/);
      requireSafe(/^[1-9]\d{0,4}$/.test(text)&&(!item.old||prior));
      if(prior?.[1])text+=prior[1];
    }
    item.raw=Buffer.from(item.key+'='+text);
    if(!found.length)lines.push(item);
  }
  const length=Buffer.alloc(4);
  length.writeUInt32LE(lines.length);
  return Buffer.concat([sizedLE(vendor.raw),length,...lines.map(x=>sizedLE(x.raw))]);
}

function picture(data){
  let pos=0;
  function uint(){
    requireSafe(pos+4<=data.length);
    const n=data.readUInt32BE(pos);pos+=4;
    return n;
  }
  function field(){
    const n=uint();
    requireSafe(pos+n<=data.length);
    const b=data.subarray(pos,pos+n);pos+=n;
    return b;
  }
  const type=uint(),mime=field().toString('latin1'),description=field();
  requireSafe(type<=20&&mime!=='-->'&&/^[\x20-\x7e]*$/.test(mime));
  try {decoder.decode(description);} catch {throw Error('AUDIO_TAGS');}
  pos+=16;
  requireSafe(field().length>0&&pos===data.length);
  return {type,description};
}

function uintBE(n){
  const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;
}

function makeCover(cover,description=Buffer.alloc(0)){
  const {data,width,height}=cover;
  requireSafe(Buffer.isBuffer(data)&&data.length<=2*1024**2&&data.length>=4&&
    data.readUInt16BE(0)===0xffd8&&data.readUInt16BE(data.length-2)===0xffd9&&
    [width,height].every(n=>Number.isInteger(n)&&n>0&&n<=600));
  const mime=Buffer.from('image/jpeg');
  return Buffer.concat([uintBE(3),uintBE(mime.length),mime,uintBE(description.length),description,
    ...[width,height,24,0,data.length].map(uintBE),data]);
}

function pack(blocks){
  const parts=[magic];
  for(const [i,b] of blocks.entries()){
    const head=Buffer.alloc(4);
    head[0]=b.type|(i===blocks.length-1?128:0);
    requireSafe(b.data.length<=LIMIT,'AUDIO_LIMIT');
    head.writeUIntBE(b.data.length,1,3);
    parts.push(head,b.data);
  }
  const bytes=Buffer.concat(parts);
  requireSafe(bytes.length<=LIMIT,'AUDIO_LIMIT');
  return bytes;
}
async function parseHeader(fd){
  let pos=0;
  async function read(n){
    requireSafe(pos+n<=LIMIT,'AUDIO_LIMIT');
    const data=Buffer.alloc(n);
    for(let i=0;i<n;){
      const {bytesRead}=await fd.read(data,i,n-i,pos+i);
      requireSafe(bytesRead>0);i+=bytesRead;
    }
    pos+=n;
    return data;
  }
  requireSafe((await read(4)).equals(magic));
  const blocks=[];
  let comments=0,seek=0;
  for(;;){
    requireSafe(blocks.length<512);
    const header=await read(4),type=header[0]&127;
    requireSafe(type<7&&type!==5&&(!blocks.length?type===0:type!==0));
    const data=await read(header.readUIntBE(1,3));
    if(type===0)requireSafe(data.length===34);
    if(type===2)requireSafe(data.length>=4);
    if(type===3)requireSafe(++seek===1&&data.length%18===0);
    if(type===4)requireSafe(++comments===1);
    blocks.push({type,data,picture:type===6?picture(data):null});
    if(header[0]&128)break;
  }
  requireSafe(comments===1);
  requireSafe(((await read(2)).readUInt16BE(0)&0xfffe)===0xfff8);
  return blocks;
}
function rewrite(blocks,changes,cover){
  const result=blocks.map(b=>b.type===4?{...b,data:comment(b.data,changes)}:b);
  if(cover){
    const front=result.filter(b=>b.picture?.type===3);
    requireSafe(front.length<=1);
    const previous=front[0],block={type:6,data:makeCover(cover,previous?.picture.description)};
    if(previous)result[result.indexOf(previous)]=block;
    else {
      const i=result.findIndex(b=>b.type===6);
      result.splice(i<0?result.length:i,0,block);
    }
  }
  return pack(result);
}

async function stage(row,file,changes,cover,undo,signal,onCreate){
  const src=await fsp.open(row.path,'r');
  let dest;
  try {
    const st=await src.stat();
    requireSafe(unchanged(row,st)&&st.nlink===1&&st.isFile(),'AUDIO_CHANGED');
    const blocks=await parseHeader(src),original=pack(blocks);
    const next=undo?Buffer.from(undo.header):rewrite(blocks,changes,cover);
    requireSafe(next.length>42&&next.length<=LIMIT&&!next.equals(original));
    const disk=await fsp.statfs(path.dirname(file),{bigint:true});
    requireSafe(disk.bavail*disk.bsize>BigInt(row.size+next.length+64*1024**2),'AUDIO_SPACE');
    dest=await fsp.open(file,'wx',st.mode&0o777);
    onCreate(await dest.stat());
    const oldHash=createHash('sha256').update(original);
    const newHash=createHash('sha256').update(next);
    await dest.writeFile(next);
    // Stream all frames using a bounded buffer. The expected digest is computed
    // from the new header followed only by bytes read from the original source.
    const buf=Buffer.alloc(512*1024);
    for(let pos=original.length;pos<st.size;){
      signal?.throwIfAborted();
      const {bytesRead}=await src.read(buf,0,Math.min(st.size-pos,buf.length),pos);
      requireSafe(bytesRead>0,'AUDIO_CHANGED');
      const chunk=buf.subarray(0,bytesRead);
      oldHash.update(chunk);newHash.update(chunk);
      await dest.writeFile(chunk);
      pos+=bytesRead;
    }
    const fp=newHash.digest('hex');
    requireSafe(oldHash.digest('hex')===row.fp&&(!undo||fp===undo.before_fp),'AUDIO_CHANGED');
    await dest.sync();
    return {original,fp};
  }finally{
    await src.close();
    await dest?.close();
  }
}

function matches(a,b){
  return ['container','codec','dur','channels','layout','sampleRate','bits','codecStart','peak','gain','lyrics']
    .every(k=>a[k]===b[k]);
}

async function writeFlac({row,changes,cover,undo,signal,probe,commit}){
  requireSafe(writable(row));
  requireSafe(unchanged(row,await inspect(row.path)),'AUDIO_CHANGED');
  const base=path.join(path.dirname(row.path),'.fufumidi-'+randomUUID());
  const file=base+'.tmp.flac',backup=base+'.orig';
  let owned;
  try {
    const staged=await stage(row,file,changes,cover,undo,signal,stat=>{owned=stat;});
    staged.stat=await fsp.lstat(file);
    requireSafe(staged.stat.isFile()&&staged.stat.ino===owned.ino&&staged.stat.dev===owned.dev,'AUDIO_CHANGED');
    const info=await probe.probe(file,signal);
    requireSafe(matches(row,info)&&(!cover||info.embedded));
    for(const [k,v] of Object.entries(changes))requireSafe(info[k]===v);
    requireSafe(await fingerprint(file,signal)===staged.fp,'AUDIO_CHANGED');
    signal?.throwIfAborted();
    requireSafe(unchanged(row,await inspect(row.path)),'AUDIO_CHANGED');
    // No async boundaries between checking current identity, creating the
    // rollback hard link, atomic same-directory rename and SQLite commit.
    const live=fs.lstatSync(row.path),temp=fs.lstatSync(file);
    requireSafe(live.isFile()&&temp.isFile()&&live.nlink===1&&temp.nlink===1&&
      unchanged(row,live)&&unchanged(staged.stat,temp),'AUDIO_CHANGED');
    fs.linkSync(row.path,backup);
    let preserve=false;
    try {
      requireSafe(unchanged(row,fs.lstatSync(backup))&&unchanged(row,fs.lstatSync(row.path)),'AUDIO_CHANGED');
      fs.renameSync(file,row.path);
      owned=null;
      try {
        const st=fs.lstatSync(row.path);
        requireSafe(unchanged(staged.stat,st),'AUDIO_CHANGED');
        return commit({info,fp:staged.fp,header:staged.original,
          stamp:{size:st.size,mtimeMs:st.mtimeMs,dev:st.dev,ino:st.ino}});
      }catch(e){
        preserve=true;
        requireSafe(unchanged(staged.stat,fs.lstatSync(row.path))&&unchanged(row,fs.lstatSync(backup)),'AUDIO_RECOVERY');
        try {fs.renameSync(backup,row.path);} catch {throw Error('AUDIO_RECOVERY');}
        throw e;
      }
    } finally {
      if(!preserve&&unchanged(row,fs.lstatSync(backup)))fs.unlinkSync(backup);
    }
  } finally {
    if(owned){
      const st=await fsp.lstat(file).catch(()=>null);
      if(st?.isFile()&&st.ino===owned.ino&&st.dev===owned.dev)await fsp.unlink(file).catch(()=>{});
    }
  }
}

module.exports={writable,revision,pending,writeFlac};
