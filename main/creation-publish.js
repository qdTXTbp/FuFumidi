'use strict';
// Atomic local releases. A renderer never chooses a path inside a release or
// learns a staging path. One job owns the encoder, page stream and file handle.
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const {createReadStream}=require('node:fs');
const {PageWriter}=require('./score-stream');
const {controller}=require('./format');
const {Codecs,TYPES,VIDEOS}=require('./production-codecs');
const MB=1024**2;
const names=Object.freeze({
  midi:'performance.mid',midi0:'single-track.mid',musicxml:'score.musicxml',mxl:'score.mxl',
  daw:'session.dawproject',pdf:'score.pdf',png:'pages.zip',level:'performance.fulevel',
  wav:'mix.wav',stems:'stems.zip',...Object.fromEntries(TYPES.map(k=>[k,'mix.'+k])),
  mp4:'performance.mp4',webm:'performance.webm'
});
const required=(test,message='invalid')=>{if(!test)throw Error(message);};
const number=(x,min,max)=>{required(Number.isFinite(x)&&x>=min&&x<=max);return x;};
const choice=(x,list)=>{required(list.includes(x));return x;};
function text(s,limit=100){
  required(typeof s==='string'&&s.length<=limit);
  return s.replace(/[\0-\x1f\x7f]/g,' ').trim();
}
const token=id=>{required(typeof id==='string'&&/^[\w-]{1,100}$/.test(id));return id;};
const hash=id=>{required(typeof id==='string'&&/^[a-f0-9]{64}$/.test(id),'checksum');return id;};
const bounded=(v,limit=8*MB)=>{
  required(v instanceof Uint8Array&&v.length>0&&v.length<=limit,'tooLarge');
  return Buffer.from(v.buffer,v.byteOffset,v.byteLength);
};
const codec=k=>TYPES.includes(k)||VIDEOS.includes(k);
function cleanSpec(d) {
  required(d?.allow===true,'permission');
  required(Array.isArray(d.formats)&&d.formats.length>0&&d.formats.length<=Object.keys(names).length);
  const formats=[...new Set(d.formats.map(k=>choice(k,Object.keys(names))))];
  required(formats.length===d.formats.length);
  const region={};
  for(const k of ['first','last','start','end','from','to'])
    region[k]=number(d.region?.[k],0,Number.MAX_SAFE_INTEGER);
  required(region.first>=1&&region.last>=region.first&&region.end>region.start&&region.to>region.from,'range');
  required(['first','last','start','end'].every(k=>Number.isSafeInteger(region[k])),'range');
  required(Array.isArray(d.inputs)&&d.inputs.length<=2048&&Array.isArray(d.muted)&&d.muted.length<=512);
  const inputs=d.inputs.map(a=>({kind:token(a.kind),sha256:hash(a.sha256)}));
  const name=text(d.name,180);
  required(!!name);
  const credit=text(d.credit,160);
  if(formats.includes('level'))required(!!credit,'permission');
  const spec={name,formats,region,inputs,credit,visibility:'local',rightsConfirmed:true,
    muted:d.muted.map(token),project:d.project?token(d.project):'',version:token(d.version),sourceHash:hash(d.sourceHash),
    midiHash:hash(d.midiHash),mode:token(d.mode),rate:choice(d.rate,[22050,32000,44100,48000,88200,96000]),
    channels:choice(d.channels,[1,2]),bits:choice(d.bits,[16,24,32]),kbps:choice(d.kbps,[96,128,192,256,320]),
    fps:choice(d.fps,[24,25,30,50,60]),height:choice(d.height,[360,540,720,1080]),crf:choice(d.crf,[16,20,24]),
    tail:number(d.tail,0,15),gain:number(d.gain,0,2),lufs:choice(d.lufs,[0,-14,-16,-18,-23]),
    stems:number(d.stems,0,128),lanes:formats.includes('level')?choice(d.lanes,[6]):6,level:number(d.level,1,15),
    instrument:safeName(text(d.instrument||d.mode,100)),voice:{mode:token(d.voice?.mode||'auto')},
    threads:2,scene:choice(d.scene,['performance','midnight','paper'])};
  for(const key of ['a','d','s','r','brightness'])if(d.voice?.[key]!=null)spec.voice[key]=number(d.voice[key],0,10);
  required(Number.isInteger(spec.stems)&&Number.isInteger(spec.level));
  if(formats.includes('stems'))required(spec.stems>0,'noNotes');
  if(formats.includes('flac'))required(spec.bits<=24,'flacDepth');
  if(formats.some(k=>codec(k)||k==='stems'||k==='wav')){
    const frames=(region.to-region.from+spec.tail)*spec.rate;
    required(frames>0&&frames<=256*1024**2/spec.channels,'tooLarge');
    if(formats.some(k=>VIDEOS.includes(k)))required(Math.ceil(frames/spec.rate*spec.fps)<=180000,'frames');
  }
  return spec;
}
function estimate(spec) {
  const sec=spec.region.to-spec.region.from+spec.tail;
  const wav=Math.ceil(sec*spec.rate)*spec.channels*spec.bits/8;
  let size=MB*4;
  if(spec.formats.some(k=>codec(k)||k==='wav'))size+=wav;
  if(spec.formats.includes('stems'))size+=wav*spec.stems*2;
  for(const k of spec.formats){
    if(TYPES.includes(k))size+=k==='flac'?wav:sec*spec.kbps*125;
    if(VIDEOS.includes(k))size+=sec*spec.height**2*spec.fps*.05;
  }
  return Math.ceil(size);
}
function safeName(s) {
  const clean=String(s).normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_')
    .slice(0,64).trim().replace(/[. ]+$/,'');
  return (!clean||/^(con|prn|aux|nul|com\d|lpt\d)([. ]|$)/i.test(clean)?'FuFumidi':clean);
}
async function identity(file) {
  const st=await fs.lstat(file);
  required(st.isDirectory()&&!st.isSymbolicLink(),'folder');
  return [st.dev,st.ino,await fs.realpath(file)].join('|');
}
async function digest(file,control){
  const st=await fs.lstat(file);
  required(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size>0,'checksum');
  const hash=createHash('sha256');
  let size=0;
  for await(const chunk of createReadStream(file,{highWaterMark:MB})){
    control.check();hash.update(chunk);size+=chunk.length;
  }
  const after=await fs.lstat(file);
  required(st.size===size&&after.size===size&&st.ino===after.ino&&after.mtimeMs===st.mtimeMs,'checksum');
  return {size,sha256:hash.digest('hex')};
}
function validateWav(header,spec,size) {
  // Master and stems must have identical plain PCM/float layouts and lengths.
  const frames=Math.ceil((spec.region.to-spec.region.from+spec.tail)*spec.rate-1e-6);
  const block=spec.channels*spec.bits/8,bytes=size-44;
  required(header.length>=44&&header.toString('ascii',0,4)==='RIFF'&&header.toString('ascii',8,16)==='WAVEfmt '&&
    header.readUInt32LE(4)===size-8&&header.readUInt32LE(16)===16&&header.readUInt16LE(20)===(spec.bits===32?3:1)&&
    header.readUInt16LE(22)===spec.channels&&header.readUInt32LE(24)===spec.rate&&header.readUInt16LE(32)===block&&
    header.readUInt16LE(34)===spec.bits&&header.toString('ascii',36,40)==='data'&&header.readUInt32LE(40)===bytes&&
    bytes%block===0&&Math.abs(bytes/block-frames)<=1,'alignment');
  return bytes/block;
}

class Publication {
  constructor(root,spec,deps) {
    this.root=root;
    this.spec=cleanSpec(spec);
    this.id=randomUUID();
    this.deps=deps;
    this.control=controller();
    this.codecs=new Codecs(this,deps.resolvePython);
    this.done=new Set();
    this.stems=[];
    this.expected=new Map();
    this.pages={};
  }
  async begin() {
    this.owner=await identity(this.root);
    const available=await fs.statfs(this.root);
    this.free=available.bavail*available.bsize;
    required(this.free>estimate(this.spec),'ENOSPC');
    this.stage=await fs.mkdtemp(path.join(this.root,'.fufumidi-work-'));
    this.stageKey=await identity(this.stage);
    this.jobs=Object.fromEntries(Object.entries(names).map(([id,file])=>[id,path.join(this.stage,file)]));
    this.control.check();
    this.task=this.deps.taskCenter?.register({id:'publish-'+this.id,title:this.spec.name,kind:'export',
      cancelable:true,onCancel:()=>this.cancel()});
  }
  async trusted(){
    this.control.check();
    required(await identity(this.root)===this.owner&&await identity(this.stage)===this.stageKey,'folder');
  }
  wants(key) {return this.spec.formats.includes(key);}
  async put({kind,data,at,total,name,sha256}) {
    const chunk=bounded(data);
    if(!this.stream){
      required(Number.isSafeInteger(total)&&total>0&&total<=1024*MB&&chunk.length<=total,'tooLarge');
      required(at===0&&!this.done.has(kind));
      let file;
      if(kind==='stem') {
        required(this.wants('stems')&&this.stems.length<this.spec.stems);
        file=path.join(this.stage,String(this.stems.length+1).padStart(3,'0')+'-'+safeName(text(name,100))+'.wav');
      }else{
        const direct=['wav','midi','midi0','musicxml','level'];
        required(direct.includes(kind)&&(this.wants(kind)||kind==='wav'&&this.spec.formats.some(codec)));
        file=this.jobs[kind];
      }
      required(kind==='wav'||kind==='stem'||total<=96*MB,'tooLarge');
      if(kind==='midi'||kind==='midi0')required(chunk.toString('ascii',0,4)==='MThd','invalidMidi');
      const frames=(kind==='wav'||kind==='stem')?validateWav(chunk,this.spec,total):null;
      if(frames){
        required(!this.samples||this.samples===frames,'alignment');
        this.samples=frames;
      }
      const expected=sha256?hash(sha256):'';
      if(kind==='midi')required(expected===this.spec.midiHash,'checksum');
      this.stream={kind,total,offset:0,file,expected,sha:createHash('sha256'),handle:await fs.open(file,'wx')};
    }
    const x=this.stream;
    required(x.kind===kind&&at===x.offset&&total===x.total&&at+chunk.length<=total,'alignment');
    await x.handle.writeFile(chunk);
    x.sha.update(chunk);
    x.offset+=chunk.length;
    if(x.offset===total) {
      await x.handle.sync();await x.handle.close();
      const actual=x.sha.digest('hex');
      required(!x.expected||x.expected===actual,'checksum');
      this.expected.set(x.file,actual);
      if(kind==='stem')this.stems.push({name:path.basename(x.file),size:x.total,sha256:actual});
      else this.done.add(kind);
      this.stream=null;
    }
  }
  async archive(kind,documents) {
    required(this.wants(kind)&&!this.done.has(kind));
    const Zip=require('adm-zip');
    const z=new Zip();
    required(Array.isArray(documents)&&documents.length===(kind==='daw'?2:1));
    if(kind==='mxl'){
      z.addFile('META-INF/container.xml',Buffer.from('<?xml version="1.0" encoding="UTF-8"?><container><rootfiles><rootfile full-path="score.musicxml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>'));
      z.addFile('score.musicxml',bounded(documents[0],64*MB));
    }else{
      required(kind==='daw');
      z.addFile('project.xml',bounded(documents[0],64*MB));
      z.addFile('metadata.xml',bounded(documents[1],MB));
    }
    const buffer=await z.toBufferPromise();
    required(new Zip(buffer).test(),'checksum');
    await fs.writeFile(this.jobs[kind],buffer,{flag:'wx'});
    this.done.add(kind);
  }
  async page(p) {
    const {op,id,mode,count}=p;
    if(op==='begin') {
      const key=choice(mode,['pdf','zip'])==='pdf'?'pdf':'png';
      required(this.wants(key)&&!this.pageWriter&&!this.done.has(key));
      this.pageKey=key;
      this.pageWriter=new PageWriter(this.jobs[key],mode,count,this.spec.sourceHash);
      await this.pageWriter.start();
      return {id:this.pageWriter.id};
    }
    const writer=this.pageWriter;
    required(writer&&writer.id===id);
    if(op==='append')await writer.append(p);
    else if(op==='seal')return {size:await writer.seal()};
    else if(op==='read') {
      required(writer.state==='verify'&&Number.isSafeInteger(p.length)&&p.length<=4*MB);
      return {bytes:await writer.read(p.at,p.length)};
    }else if(op==='finish'){
      await writer.publish(p.verified);
      this.done.add(this.pageKey);this.pages[this.pageKey]=writer.count;
      this.pageWriter=null;
      return {path:names[this.pageKey]};
    }else if(op==='cancel')this.cancel();
    else throw Error('invalid');
  }
  async handle(p) {
    if(p.op==='progress'){
      this.task?.progress(number(p.value,0,1));
      return;
    }
    if(p.op==='frame'){
      await this.codecs.frame(p.index,bounded(p.data,12*MB));
      return;
    }
    await this.trusted();
    required(!this.stream||p.op==='put');
    required(!this.pageWriter||p.op==='page');
    if(p.op==='put')await this.put(p);
    else if(p.op==='archive')await this.archive(p.kind,p.documents);
    else if(p.op==='page')return await this.page(p.page);
    else if(p.op==='movie'){
      required(this.done.has('wav')&&!this.frames);
      this.frames=Math.ceil(this.samples*this.spec.fps/this.spec.rate);
      await this.codecs.beginVideo(VIDEOS.filter(k=>this.wants(k)),this.frames);
      return {frames:this.frames};
    }else if(p.op==='endMovie'){
      await this.codecs.endVideo();
      for(const k of VIDEOS)if(this.wants(k))this.done.add(k);
    }else if(p.op==='finish')return await this.finish();
    else throw Error('invalid');
  }
  async finish() {
    const types=TYPES.filter(k=>this.wants(k));
    required(!this.codecs.video&&!this.pageWriter&&!this.stream,'missing');
    if(this.wants('stems')){
      required(this.stems.length===this.spec.stems,'alignment');
      await this.codecs.stems(this.stems.map(s=>s.name));
      for(const stem of this.stems)await fs.unlink(path.join(this.stage,stem.name));
      this.done.add('stems');
    }
    if(types.length){
      required(this.done.has('wav'),'missing');
      await this.codecs.convert(types);
      for(const k of types)this.done.add(k);
    }
    required(this.spec.formats.every(k=>this.done.has(k)),'missing');
    if(this.done.has('wav')){
      const master=await digest(this.jobs.wav,this.control);
      required(master.sha256===this.expected.get(this.jobs.wav),'checksum');
      if(!this.wants('wav'))await fs.unlink(this.jobs.wav);
    }
    const files=[];
    for(const kind of this.spec.formats){
      this.control.check();
      if(codec(kind))await this.codecs.verify(kind,this.frames);
      const file=this.jobs[kind],info=await digest(file,this.control);
      if(this.expected.has(file))required(info.sha256===this.expected.get(file),'checksum');
      files.push({kind,name:names[kind],...info});
      this.task?.progress(.94+.05*files.length/this.spec.formats.length);
    }
    const manifest={format:'fufumidi-publication',schema:1,app:this.deps.version,created:new Date().toISOString(),
      ...this.spec,samples:this.samples||0,frames:this.frames||0,stemFiles:this.stems,pages:this.pages,files};
    const data=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
    const record=path.join(this.stage,'manifest.json');
    await fs.writeFile(record,data,{flag:'wx',flush:true});
    const receipt=await digest(record,this.control);
    required(receipt.sha256===createHash('sha256').update(data).digest('hex'),'checksum');
    await this.trusted();
    const actual=await fs.readdir(this.stage);
    required(actual.length===files.length+1&&files.every(f=>actual.includes(f.name)),'changed');
    const base=safeName(this.spec.name)+' ('+this.spec.region.first+'-'+this.spec.region.last+')';
    let dest;
    for(let n=1;n<=9999;n++){
      const suggest=path.join(this.root,base+(n===1?'':' - '+n));
      try{await fs.lstat(suggest);}catch(e){if(e.code!=='ENOENT')throw e;dest=suggest;break;}
    }
    required(dest,'exists');
    this.control.check();this.control.committing=true;
    await fs.rename(this.stage,dest);
    this.published=true;
    this.task?.done({count:files.length});
    return {path:dest,receipt,manifest};
  }
  cancel(){
    if(this.control.committing||this.published)return false;
    this.control.stop();
    if(this.pageWriter)this.pageWriter.cancel=true;
    return true;
  }
  async cleanup(reason){
    if(this.published||this.cleaned)return;
    this.cleaned=true;
    const canceled=this.control.canceled;
    this.control.committing=false;
    this.cancel();
    if(this.codecs.pending)await this.codecs.pending;
    if(this.stream)await this.stream.handle.close().catch(()=>{});
    if(this.pageWriter)await this.pageWriter.discard().catch(()=>{});
    if(this.task) {
      if(canceled)this.task.cancel();
      else this.task.fail(reason||'invalid');
    }
    if(!this.stage||path.dirname(this.stage)!==this.root||!/^\.fufumidi-work-[\w-]+$/.test(path.basename(this.stage)))return;
    if(await identity(this.stage)===this.stageKey&&await identity(this.root)===this.owner)
      await fs.rm(this.stage,{recursive:true,force:true,maxRetries:4,retryDelay:120});
  }
}

function registerPublication(deps) {
  const {ipcMain,win,dialog,shell}=deps;
  const owner=win.webContents;
  let active,closing=false,picking=false,epoch=0;
  const published=new Set();
  async function release(job,reason) {
    if(!job.closed)job.closed=job.cleanup(reason).catch(e=>require('./log').write('WARN','publication staging',String(e.code||e.message)));
    clearTimeout(job.timer);
    await job.closed;
    if(job===active)active=null;
  }
  const stop=async()=>{
    epoch++;
    const job=active;
    if(job&&job.cancel()) {
      if(job.pending)await job.pending.catch(()=>{});
      await release(job,'canceled');
    }else if(job?.pending)await job.pending.catch(()=>{});
  };
  owner.once('destroyed',()=>void stop());
  owner.on('did-start-navigation',(_e,_url,inPlace,mainFrame)=>{
    if(mainFrame&&!inPlace)void stop();
  });
  ipcMain.handle('creation:publish',async(event,p={})=>{
    if(event.sender!==owner||!p||closing)return {ok:false,error:'closed'};
    if(p.op==='reveal') {
      if(!published.has(p.path))return {ok:false,error:'missing'};
      shell.showItemInFolder(path.join(p.path,'manifest.json'));
      return {ok:true};
    }
    let job;
    try {
      if(p.op==='begin') {
        if(active||picking)return {ok:false,error:'busy'};
        const spec=cleanSpec(p.spec);
        const starting=epoch;
        picking=true;
        let selection;
        try {
          selection=await dialog.showOpenDialog(win,{properties:['openDirectory','createDirectory','dontAddToRecent']});
        }finally{picking=false;}
        if(selection.canceled||!selection.filePaths?.[0]||starting!==epoch||closing)return {ok:false,canceled:true};
        const root=await fs.realpath(selection.filePaths[0]);
        if(active||starting!==epoch||closing)return {ok:false,canceled:true};
        active=job=new Publication(root,{...spec,allow:true},deps);
        job.pending=job.begin();
        await job.pending;
        return {ok:true,id:job.id,free:job.free};
      }
      if(!active||p.id!==active.id||active.closed)return {ok:false,canceled:true,error:'expired'};
      if(p.op==='cancel'){
        if(active.control.committing)return {ok:false,error:'committing'};
        await stop();
        return {ok:true,canceled:true};
      }
      if(active.pending)return {ok:false,error:'busy'};
      job=active;
      clearTimeout(job.timer);
      job.pending=job.handle(p);
      const result=await job.pending;
      if(job.published) {
        if(published.size>=128)published.delete(published.values().next().value);
        published.add(result.path);
        await release(job);
      }else job.control.check();
      return {ok:true,...result};
    }catch(e) {
      const canceled=job?.control.canceled||e.canceled;
      const error=canceled?'canceled':String(e.code||e.message||'invalid').slice(0,130);
      if(job)await release(job,error);
      return {ok:false,canceled:!!canceled,error,detail:e.detail?String(e.detail).slice(-360):''};
    }finally{
      if(job&&job===active&&!job.closed){
        job.pending=null;
        clearTimeout(job.timer);
        job.timer=setTimeout(()=>{if(active===job)void stop();},600000);
        job.timer.unref();
      }
    }
  });
  return {close(){closing=true;return stop();}};
}
module.exports={Publication,registerPublication,cleanSpec,estimate,safeName,validateWav,names};
