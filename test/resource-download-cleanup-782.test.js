'use strict';

// Isolated fixtures only. No Electron, external processes, network or real data folder.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const Module=require('node:module');
const crypto=require('node:crypto');
const {pure}=require('../main/fast-download');
const downloadSource=require('../main/download-source');
const msiHash='5f1b4e96a12c53c7da426814b76e599363c4181e291855996e0a6878dda95f71';

function fixture(t,kind,fast,stubs={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fu-资源测试 '));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const app={getPath:()=>dir};
  const paths={tempDir:()=>dir,dataRoot:()=>dir,cacheDir:k=>path.join(dir,k)};
  const handlers={};
  const ipcMain={handle:(name,fn)=>{handlers[name]=fn;}};
  const BrowserWindow={fromWebContents:()=>null};
  const source={...downloadSource,currentSource:()=> 'github'};
  const overrides={
    './paths':paths,'./download-source':source,'./log':{write(){}},
    './fast-download':Object.assign(()=>fast,{pure}),
    child_process:{spawn(){throw Error('unexpected process');},execFile(){throw Error('unexpected process');}},
    ...stubs,
  };
  const file=require.resolve('../main/'+kind);
  const local=Module.createRequire(file),mod=new Module(file);
  mod.filename=file;
  mod.require=id=>Object.hasOwn(overrides,id)?overrides[id]:local(id);
  mod._compile(fs.readFileSync(file,'utf8'),file);
  const context={app,fs:overrides.fs||fs,path,ipcMain,BrowserWindow,net:{}};
  mod.exports.registerOmrIpc?.(context);
  mod.exports.registerWallpaperIpc?.(context);
  return {dir,handlers,api:mod.exports,source};
}

test('Audiveris keeps interrupted ranges, serializes installs and drops only its own failed complete MSI',async t=>{
  const calls=[];
  let next;
  const {dir,handlers}=fixture(t,'omr',{downloadFast:async opts=>{
    calls.push(opts);
    if(calls.length===1) {
      fs.writeFileSync(opts.dest+'.part','resume');
      await new Promise(resolve=>{next=resolve;});
      throw Error('offline');
    }
    fs.writeFileSync(opts.dest,'short');
    return {size:5};
  }});
  const install=handlers['omr:install'];
  const first=install({});
  assert.equal((await install({})).ok,false);
  next();
  assert.match((await first).error,/offline/);
  assert.match((await install({})).error,/大小不符/);
  const [a,b]=calls;
  assert.equal(a.dest,b.dest);
  assert.equal(a.dest,path.join(dir,'audiveris-'+msiHash.slice(0,16)+'.msi'));
  assert.equal(a.preferredUrl,a.urls[0]);
  assert.equal(a.maxSize,85062430);
  assert.equal(a.expectSize,a.maxSize);
  assert.equal(a.resumeKey,msiHash);
  assert.equal(a.concurrency,2);
  assert.equal(fs.existsSync(a.dest),false);
  assert.equal(fs.readFileSync(a.dest+'.part','utf8'),'resume');
  fs.writeFileSync(a.dest,'pre-existing');
  await install({});
  assert.notEqual(calls[2].dest,a.dest);
  assert.equal(fs.readFileSync(a.dest,'utf8'),'pre-existing');
  assert.equal(fs.existsSync(calls[2].dest),false);
});

test('MSI must pass a streamed digest before extraction, and is freed after failure and success',async t=>{
  let mode='wrong',attempts=0;
  const {dir,handlers}=fixture(t,'omr',{downloadFast:async opts=>{
    fs.writeFileSync(opts.dest,'synthetic');
    return {size:opts.expectSize};
  }},{
    fs:{...fs,statSync:file=>file.endsWith('.msi')?{size:85062430}:fs.statSync(file)},
    'node:crypto':{createHash:algorithm=>{
      const hash=crypto.createHash(algorithm);
      return {update:b=>hash.update(b),digest:format=>{
        const got=hash.digest(format);
        return mode!=='wrong'&&got===crypto.createHash('sha256').update('synthetic').digest('hex')?msiHash:got;
      }};
    }},
    child_process:{execFile:(cmd,args,opts,done)=>{
      attempts++;
      assert.equal(cmd,'msiexec');
      assert.equal(fs.readFileSync(args[1],'utf8'),'synthetic');
      if(mode==='fail')return done(Error('fake extraction error'));
      const target=path.join(dir,'omr','audiveris','Audiveris');
      fs.mkdirSync(target,{recursive:true});
      fs.writeFileSync(path.join(target,'Audiveris.exe'),'fixture');
      done(null);
    }},
  });
  const install=handlers['omr:install'];
  assert.match((await install({})).error,/指纹不符/);
  assert.equal(attempts,0);
  mode='fail';
  assert.match((await install({})).error,/fake extraction error/);
  assert.deepEqual(fs.readdirSync(dir),['omr']);
  mode='ok';
  assert.equal((await install({})).installed,true);
  assert.equal(attempts,2);
  assert.deepEqual(fs.readdirSync(dir),['omr']);
});

test('super resolution and OCR do not inherit MSI length or SHA, failed replacement preserves language data',async t=>{
  const calls=[];
  const {dir,handlers}=fixture(t,'omr',{downloadFast:async o=>{calls.push(o);throw Error('offline');}});
  const dest=path.join(dir,'omr','tessdata','eng.traineddata');
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.writeFileSync(dest,'keep');
  assert.equal((await handlers['omr:srInstall']({})).ok,false);
  assert.equal((await handlers['omr:langInstall']({},['eng'])).ok,false);
  assert.equal(calls.length,2);
  assert.equal(calls[0].minSize,20*1024*1024);
  for(const o of calls) {
    assert.match(o.preferredUrl,/^https:\/\/(?:raw\.githubusercontent\.com|github\.com)\//);
    assert.equal(o.expectSize,0);
    assert.equal(o.resumeKey,undefined);
  }
  assert.equal(fs.readFileSync(dest,'utf8'),'keep');
  assert.deepEqual(fs.readdirSync(dir),['omr']);
});

test('wallpaper images use one bounded FastDL request and signed videos stay on the original URL',async t=>{
  const buffers=[],files=[];
  const {handlers}=fixture(t,'wallpaper',{
    downloadBuffer:async o=>{buffers.push(o);return {ok:true,bytes:Buffer.from('image')};},
    downloadFast:async o=>{files.push(o);return {size:100000};},
  });
  const src='https://example.invalid/hi.png?ticket=fixture';
  const image=await handlers['wallpaper:downloadUrl']({},src);
  assert.equal(image.ok,true,image.error);
  assert.equal(buffers.length,1);
  assert.equal(buffers[0].url,src);
  assert.equal(buffers[0].maxBytes,64*1024*1024);
  assert.equal(fs.readFileSync(image.path,'utf8'),'image');
  const url='https://media.githubusercontent.com/media/monologue82/Media/main/wallpapers/demo.mp4';
  const signed=url+'?ticket=fixture';
  await handlers['wallpaper:download'](null,signed,'demo.mp4');
  await handlers['wallpaper:download'](null,url,'demo.mp4');
  assert.deepEqual(files[0].urls,[signed]);
  assert.equal(files[1].preferredUrl,url);
  assert.equal(files[1].urls.length,2);
});

test('catalogue thumbnails use bounded FastDL and reuse the cached bytes',async t=>{
  const calls=[];
  const {dir,handlers}=fixture(t,'wallpaper',{
    downloadBuffer:async opts=>{calls.push(opts);return {ok:true,bytes:Buffer.from('test')};},
  });
  fs.writeFileSync(path.join(dir,'wallpaper-thumbs','wallpaper-list.json'),JSON.stringify({
    vids:[{name:'demo.mp4'}],thumbs:[{name:'demo.png'}],
  }));
  for(let i=0;i<2;i++){
    const result=await handlers['wallpaper:list']();
    assert.equal(result.list[0].thumb,'data:image/png;base64,dGVzdA==');
  }
  assert.equal(calls.length,1);
  assert.equal(calls[0].maxBytes,8*1024*1024);
});

test('plugin downloads make a single bounded original-source request and discard partial staging files',async t=>{
  const calls=[];
  const {dir,api}=fixture(t,'plugin-install',{
    downloadBuffer:async o=>{
      calls.push(o);
      return {ok:true,bytes:Buffer.from('fixture'),headers:new Headers({'content-type':'application/zip'})};
    },
  },{
    './plugin-registry':{},'./plugin-signature':{},
    fs:{...fs,writeFileSync(fd,buf){fs.writeFileSync(fd,buf);throw Error('disk full');}},
  });
  const result=await api.download({baseUrl:'https://store.invalid',slug:'fixture'});
  assert.match(result.error,/disk full/);
  assert.equal(calls.length,1);
  assert.equal(new URL(calls[0].url).hostname,'store.invalid');
  assert.equal(calls[0].maxBytes,api.MAX_DOWNLOAD_BYTES);
  assert.deepEqual(fs.readdirSync(path.join(dir,'plugin-install')),[]);
});
