'use strict';
// One producer, one outstanding page. No HTML document, giant IPC payload or unbounded image queue.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { crc32, inflate } = require('node:zlib');
const { promisify } = require('node:util');
const inflateAsync = promisify(inflate);
const { exportDefaultDir } = require('./export-dir');
const MB = 1024 * 1024;
const digest = data => createHash('sha256').update(data).digest('hex');
const requireValid = (v, why) => { if (!v) throw new Error(why); };
const cancelled = () => { const err = new Error('Cancelled'); err.canceled = true; return err; };
const statTarget = async file => {
  try {
    const st = await fs.lstat(file);
    requireValid(st.isFile() && !st.isSymbolicLink(),'Invalid output file');
    return [st.dev,st.ino,st.size,st.mtimeMs].join('/');
  } catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
};

class PageWriter {
  constructor(file, mode, count, signature) {
    requireValid(['pdf','zip','png'].includes(mode) && Number.isInteger(count) && count>0 &&
      count<=10000 && (mode!=='png'||count===1),'Invalid page request');
    this.file=file; this.mode=mode; this.count=count; this.id=randomUUID();
    this.temp=path.join(path.dirname(file),'.fufu-score-'+this.id+'.part');
    this.manifest=this.temp+'.jsonl';
    this.signature=String(signature||'').slice(0,128);
    this.pages=[]; this.offsets=[0]; this.pos=0; this.state='begin';
  }
  async start() {
    this.target=await statTarget(this.file);
    if (this.target) await (await fs.open(this.file,'r+')).close();
    const stat=await fs.statfs(path.dirname(this.file));
    requireValid(stat.bavail*stat.bsize>=Math.max(65536, this.count*2048),'ENOSPC');
    this.h=await fs.open(this.temp,'wx+');
    this.log=await fs.open(this.manifest,'wx');
    await this.log.writeFile(JSON.stringify({id:this.id,count:this.count,mode:this.mode,source:this.signature})+'\n');
    if (this.mode==='pdf') {
      await this.write('%PDF-1.5\n%\xE2\xE3\xCF\xD3\n');
      await this.object(1,'<< /Type /Catalog /Pages 2 0 R >>');
      await this.object(2,'<< /Type /Pages /Count '+this.count+' /Kids ['+
        Array.from({length:this.count},(_,i)=>(3+i*3)+' 0 R').join(' ')+'] >>');
    }
    this.state='pages';
  }
  async write(raw) {
    const data=typeof raw==='string'?Buffer.from(raw,'latin1'):raw;
    requireValid(this.pos+data.length<0xffffffff,'Output exceeds 4 GiB');
    let n=0;
    while(n<data.length){
      if (this.cancel) throw cancelled();
      const {bytesWritten}=await this.h.write(data,n,data.length-n,this.pos);
      requireValid(bytesWritten,'Short write');
      this.pos+=bytesWritten; n+=bytesWritten;
    }
  }
  async object(id,body) {
    this.offsets[id]=this.pos;
    await this.write(id+' 0 obj\n'+body+'\nendobj\n');
  }
  async read(at,size) {
    requireValid(Number.isSafeInteger(at)&&Number.isSafeInteger(size)&&size>0&&size<=96*MB&&at>=0&&at+size<=this.pos,'Invalid byte range');
    const buf=Buffer.allocUnsafe(size);
    let n=0;
    while(n<size){
      const {bytesRead}=await this.h.read(buf,n,size-n,at+n);
      requireValid(bytesRead>0,'Truncated page');
      n+=bytesRead;
    }
    return buf;
  }
  async append({index,width:w,height:h,bytes}) {
    requireValid(this.state==='pages'&&index===this.pages.length+1&&index<=this.count,'Unexpected page '+index);
    requireValid(Number.isInteger(w)&&Number.isInteger(h)&&w>0&&h>0&&w*h<=32100000 &&
      bytes instanceof Uint8Array && bytes.byteLength>0&&bytes.byteLength<=96*MB,'Invalid page size');
    const data=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const start=this.pos, entry={index,w,h,size:data.length,sha256:digest(data),start};
    if (this.mode==='pdf') {
      const length=w*h*3;
      const plain=await inflateAsync(data,{maxOutputLength:length});
      requireValid(plain.length===length&&plain.some(x=>x<240),'Blank or incomplete page '+index);
      const id=3+(index-1)*3;
      // Match the original 8-mm inset, top alignment and aspect ratio, A4 portrait.
      const ratio=Math.min(549.92/w,796.53/h);
      const x=(595.28-w*ratio)/2, y=841.89-22.68-h*ratio;
      const commands='q '+[ratio*w,0,0,ratio*h,x,y].map(n=>n.toFixed(4)).join(' ')+' cm /Im Do Q\n';
      await this.object(id,'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /Im '+(id+2)+' 0 R >> >> /Contents '+(id+1)+' 0 R >>');
      await this.object(id+1,'<< /Length '+commands.length+' >>\nstream\n'+commands+'endstream');
      this.offsets[id+2]=this.pos;
      await this.write((id+2)+' 0 obj\n<< /Type /XObject /Subtype /Image /Width '+w+' /Height '+h+
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length '+data.length+' >>\nstream\n');
    } else {
      requireValid(data.length>44&&data.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&data.readUInt32BE(16)===w&&
        data.readUInt32BE(20)===h&&data.subarray(-8).toString('hex')==='49454e44ae426082','Invalid PNG');
      if(this.mode==='zip'){
        const name='score-'+String(index).padStart(3,'0')+'.png';
        const header=Buffer.alloc(30+name.length);
        header.writeUInt32LE(0x04034b50);header.writeUInt16LE(20,4);header.writeUInt16LE(33,12);
        header.writeUInt32LE(crc32(data),14);header.writeUInt32LE(data.length,18);header.writeUInt32LE(data.length,22);
        header.writeUInt16LE(name.length,26);header.write(name,30);
        const directory=Buffer.alloc(46+name.length);
        directory.writeUInt32LE(0x02014b50);directory.writeUInt16LE(20,4);header.copy(directory,6,4,30);
        directory.writeUInt32LE(start,42);directory.write(name,46);
        entry.directory=directory;
        await this.write(header);
      }
    }
    entry.offset=this.pos;
    await this.write(data);
    if(this.mode==='pdf') await this.write('\nendstream\nendobj\n');
    requireValid(digest(await this.read(entry.offset,entry.size))===entry.sha256,'Page checksum '+index);
    await this.log.writeFile(JSON.stringify({...entry,directory:undefined})+'\n');
    this.pages.push(entry);
  }
  async seal(){
    requireValid(this.state==='pages' && this.pages.length===this.count,'Missing pages');
    if(this.mode==='pdf'){
      const lines=this.offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n');
      const n=this.offsets.length;
      await this.write('xref\n0 '+n+'\n0000000000 65535 f \n'+lines.join('')+'trailer\n<< /Size '+n+' /Root 1 0 R >>\nstartxref\n'+this.pos+'\n%%EOF\n');
    } else if(this.mode==='zip'){
      const begin=this.pos;
      for(const entry of this.pages) await this.write(entry.directory);
      const end=Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50);end.writeUInt16LE(this.count,8);end.writeUInt16LE(this.count,10);
      end.writeUInt32LE(this.pos-begin,12);end.writeUInt32LE(begin,16);
      await this.write(end);
    }
    await this.h.sync();
    const snapshot=await this.h.stat({bigint:true});
    requireValid(snapshot.size===BigInt(this.pos),'Output length mismatch');
    this.sealedStamp=snapshot.mtimeNs;
    this.state='verify';
    return this.pos;
  }
  async publish(verified){
    requireValid(this.state==='verify' && verified===this.count,'Page verification required');
    if(this.cancel) throw cancelled();
    const st=await this.h.stat({bigint:true});
    requireValid(st.size===BigInt(this.pos) && st.mtimeNs===this.sealedStamp,'Output modified during verification');
    await this.h.close();
    await this.log.close();
    requireValid(await statTarget(this.file)===this.target,'Output changed since confirmation');
    if(this.cancel) throw cancelled();
    this.state='commit';
    await fs.rename(this.temp,this.file);
    this.state='done';
    await fs.unlink(this.manifest).catch(()=>{ /* file is already committed */ });
  }
  async discard(){
    for (const h of [this.h,this.log]) if(h) await h.close().catch(()=>{ /* best effort */ });
    if(this.h) await fs.unlink(this.temp).catch(()=>{ /* missing */ });
    if(this.log) await fs.unlink(this.manifest).catch(()=>{ /* missing */ });
  }
}

function registerPageJobs({ipcMain,dialog,app}){
  const jobs=new Map();
  function schedule(job){
    clearTimeout(job.timer);
    job.timer=setTimeout(job.abort,180000);
    job.timer.unref?.();
  }
  ipcMain.handle('score:pages',async (event,payload={})=>{
    const {op,id}=payload, owner=event.sender;
    let job=jobs.get(owner);
    if(op==='begin' && job) return {ok:false,error:'Export busy'};
    if(op!=='begin' && (!job||id!==job.id)) return {ok:false,error:'Export expired'};
    if(op==='cancel'){job.abort();return {ok:true,canceled:true};}
    if(job?.busy) return {ok:false,error:'Page pending'};
    try {
      if(op==='begin'){
        const {mode,count}=payload;
        requireValid(['pdf','zip','png'].includes(mode),'Unknown output');
        const save=await dialog.showSaveDialog({
          defaultPath:path.join(exportDefaultDir(app),path.basename(String(payload.name||'score')).replace(/[<>:"|?*]/g,'_')+'.'+mode),
          filters:[{name:mode.toUpperCase(),extensions:[mode]}],properties:['showOverwriteConfirmation']});
        if(save.canceled||!save.filePath||owner.isDestroyed?.()) return {ok:false,canceled:true};
        if(jobs.has(owner)) return {ok:false,error:'Export busy'};
        requireValid(path.extname(save.filePath).toLowerCase()==='.'+mode,'Output extension');
        job=new PageWriter(save.filePath,mode,count,payload.signature);
        jobs.set(owner,job);
        job.release=()=>{clearTimeout(job.timer);owner.removeListener('destroyed',job.abort);jobs.delete(owner);};
        job.abort=()=>{
          if(job.state==='commit'||job.state==='done')return;
          job.cancel=true;
          if(!job.busy){job.release();void job.discard();}
        };
        owner.once('destroyed',job.abort);
        job.busy=true;
        await job.start();
        return {ok:true,id:job.id};
      }
      job.busy=true;
      if(op==='append') await job.append(payload);
      else if(op==='seal') return {ok:true,size:await job.seal()};
      else if(op==='read'){
        requireValid(job.state==='verify'&&payload.length<=4*MB,'Verification range');
        return {ok:true,bytes:await job.read(payload.at,payload.length)};
      } else if(op==='finish'){
        await job.publish(payload.verified);
        job.release();
        return {ok:true,path:job.file};
      } else throw new Error('Unknown page operation');
      return {ok:true};
    } catch(e){
      if(job)job.cancel=true;
      return {ok:false,canceled:!!e.canceled,error:op+' · '+(payload.index||'')+' '+e.message};
    } finally {
      if(job&&jobs.get(owner)===job){
        job.busy=false;
        if(job.cancel){job.release();await job.discard();}
        else schedule(job);
      }
    }
  });
}
module.exports={PageWriter,registerPageJobs};
