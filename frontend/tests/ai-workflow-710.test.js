import { test } from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp, writeFile, rm, readdir, readFile, truncate, unlink} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {registerAiIpc} from '../../main/ai-generate.js';
import {prepareAiMidi} from '../src/core/ai_midi.js';

// Only test data, never use a live service or credentials.
delete process.env.FUFUMIDI_AI_API_KEY;
delete process.env.FUFUMIDI_AI_CMD;
const score={bpm:120,tracks:[{program:40,notes:[[0,480,60,80]]}]};
const example=prepareAiMidi({ok:true,score,meta:{aiGenerated:true}});
const make=async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'fu-ai-check-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'private-name.wav');
  await writeFile(file,'synthetic');
  const handlers={},settings={'ai.enabled':true,'ai.provider_cmd':'@platform'};
  const sender=new EventEmitter();
  process.env.FUFUMIDI_AI_ENDPOINT='https://example.invalid/v1/generate';
  process.env.FUFUMIDI_AI_MODEL='unit';
  const dialog={showOpenDialog:async()=>({filePaths:[file]})};
  registerAiIpc({ipcMain:{handle:(k,fn)=>{handlers[k]=fn;}},app:{getPath:()=>dir},readSettings:()=>settings,
    dialog});
  const call=(k,v,who=sender)=>handlers['ai:'+k]({sender:who},v);
  const job=()=>({workflow:'midi',kind:'midi',prompt:'Study',confirmed:true,revision:call('status').revision});
  return {dir,file,settings,call,job,sender,dialog};
};

test('configuration is opt-in, HTTPS only off loopback, and changes invalidate consent',async t=>{
  const {settings,call,job}=await make(t);
  const request=job();
  settings['ai.enabled']=false;
  assert.equal((await call('generate',request)).code,'disabled');
  settings['ai.enabled']=true;
  settings['ai.provider_cmd']='';
  assert.equal(call('status').code,'not-configured');
  settings['ai.provider_cmd']='@platform';
  process.env.FUFUMIDI_AI_ENDPOINT='http://example.invalid/generate';
  assert.equal(call('status').code,'endpoint');
  process.env.FUFUMIDI_AI_ENDPOINT='http://127.0.0.1:9999/generate';
  assert.equal(call('status').ready,true);
  assert.equal((await call('generate',request)).code,'confirm');
  assert.equal((await call('generate',{...job(),confirmed:false})).code,'confirm');
});
test('audio tickets are bound to sender, invalidated by file changes and not exposed as paths',async t=>{
  const {call,job,file}=await make(t);
  const pick=await call('pick-audio');
  assert.equal(pick.ok,true);
  assert.equal(JSON.stringify(pick).includes(path.dirname(file)),false);
  const req={...job(),audioToken:pick.items[0].token};
  assert.equal((await call('generate',req,new EventEmitter())).code,'reselect');
  await writeFile(file,'modified synthetic');
  assert.equal((await call('generate',req)).code,'reselect');
  call('forget-audio');
  assert.equal((await call('generate',req)).code,'reselect');
});
test('chat adapter supports audio and composition, rejects truncated answers',async t=>{
  const {call,job}=await make(t);
  const bodies=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    bodies.push(JSON.parse(opts.body));
    assert.equal(opts.redirect,'error');
    return Response.json({choices:[{finish_reason:bodies.length===3?'length':'stop',message:{content:JSON.stringify(score)}}]});
  });
  const r=await call('generate',job());
  assert.equal(prepareAiMidi(r).count,1);
  assert.equal(bodies[0].messages[1].content,'Study');
  const pick=await call('pick-audio');
  const audio=await call('generate',{...job(),audioToken:pick.items[0].token});
  assert.equal(prepareAiMidi(audio).count,1);
  const parts=bodies[1].messages[1].content;
  assert.equal(parts[1].input_audio.data,Buffer.from('synthetic').toString('base64'));
  assert.ok(!JSON.stringify(bodies).includes('private-name'));
  assert.equal((await call('generate',job())).code,'incomplete');
});
test('MIDI service uses neutral filename, multipart request, and direct MIDI output',async t=>{
  const {call,job,settings}=await make(t);
  settings['ai.provider_cmd']='@midi-api';
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(opts.body.get('audio').name,'input.wav');
    assert.equal(await opts.body.get('audio').text(),'synthetic');
    return new Response(example.bytes);
  });
  const pick=await call('pick-audio');
  const r=await call('generate',{...job(),audioToken:pick.items[0].token});
  assert.equal(prepareAiMidi(r).count,1);
});
test('cancel is sender scoped, single-flight and releases listener',async t=>{
  const {call,job,sender}=await make(t);
  t.mock.method(globalThis,'fetch',async(url,{signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(new Error('cancel')),{once:true});
  }));
  const first=call('generate',job());
  assert.equal((await call('generate',job())).code,'busy');
  assert.equal(call('cancel',null,new EventEmitter()),false);
  assert.equal(call('cancel'),true);
  assert.equal((await first).code,'cancelled');
  assert.equal(sender.listenerCount('destroyed'),0);
});
test('program receives private copy and temporary job is cleaned after success and failure',async t=>{
  const {call,job,dir,settings}=await make(t);
  const script=path.join(dir,'fake provider.cjs');
  await writeFile(script,[
    "const fs=require('node:fs'),path=require('node:path');",
    "const [a,job,b,out]=process.argv.slice(2);const cfg=JSON.parse(fs.readFileSync(job));",
    "if(a!=='--job'||b!=='--outdir'||cfg.operation!=='transcribe'||fs.readFileSync(cfg.input.path,'utf8')!=='synthetic')process.exit(2);",
    "fs.writeFileSync(path.join(out,'x.mid'),Buffer.from("+JSON.stringify([...example.bytes])+"));",
    "fs.writeFileSync(path.join(out,'result.json'),JSON.stringify({files:[{kind:'midi',name:'x.mid'}]}));"
  ].join('\n'));
  settings['ai.provider_cmd']='"'+process.execPath+'" "'+script+'"';
  const pick=await call('pick-audio');
  const output=await call('generate',{...job(),audioToken:pick.items[0].token});
  assert.equal(output.ok,true,output.code);
  assert.equal(prepareAiMidi(output).count,1);
  settings['ai.provider_cmd']=JSON.stringify([process.execPath,script]);
  assert.equal((await call('generate',job())).code,'provider-failed');
  assert.equal((await readdir(dir)).length,2);
});

test('multipart uploads stream a neutral file and refuse stale selections',async t=>{
  const {call,job,file,settings}=await make(t);
  settings['ai.provider_cmd']='@midi-api';
  await truncate(file,4*1024*1024);
  const pick=await call('pick-audio');
  const token=pick.items[0].token;
  let requests=0;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    requests++;
    const req=new Request(url,opts);
    let size=0,max=0;
    for await (const chunk of req.body) {
      size+=chunk.length;
      max=Math.max(max,chunk.length);
    }
    assert.ok(size>4*1024*1024 && size<4*1024*1024+2048);
    assert.ok(max<=256*1024);
    return new Response(example.bytes);
  });
  assert.equal((await call('generate',{...job(),audioToken:token})).ok,true);
  await unlink(file);
  assert.equal((await call('generate',{...job(),audioToken:token})).code,'reselect');
  assert.equal(requests,1);
});

test('rate limits and oversized replies release unread bodies without fetching more bytes',async t=>{
  const {call,job}=await make(t);
  let cancelled=0,requests=0;
  t.mock.method(globalThis,'fetch',async()=>new Response(new ReadableStream({
    cancel(){cancelled++;}
  }),{status:++requests===1?429:200,headers:{'content-length':'10000000'}}));
  assert.equal((await call('generate',job())).code,'http-429');
  assert.equal((await call('generate',job())).code,'oversize');
  assert.equal(cancelled,2);
});

test('aborting local transcription waits for program exit and removes its copy',async t=>{
  const {call,job,dir,settings,sender}=await make(t);
  const script=path.join(dir,'provider.cjs');
  const ready=path.join(dir,'started');
  await writeFile(script,"require('node:fs').writeFileSync(process.argv[2],'ready');setTimeout(()=>{},10000);");
  settings['ai.provider_cmd']=JSON.stringify([process.execPath,script,ready]);
  const pick=await call('pick-audio');
  const task=call('generate',{...job(),audioToken:pick.items[0].token});
  for(let i=0;i<150;i++) {
    if(await readFile(ready,'utf8').catch(()=>'')) break;
    await new Promise(resolve=>setTimeout(resolve,30));
  }
  assert.equal(call('cancel'),true);
  assert.equal((await task).code,'cancelled');
  assert.equal(sender.listenerCount('destroyed'),0);
  assert.equal(await readFile(ready,'utf8'),'ready');
  assert.deepEqual((await readdir(dir)).filter(s=>s.startsWith('fufumidi-ai-')),[]);
});

test('offline settings preview does not enable AI, send requests or echo command arguments and endpoint paths',async t=>{
  const {call,settings}=await make(t);
  settings['ai.enabled']=false;
  const network=t.mock.method(globalThis,'fetch',async()=>{ throw Error('unexpected'); });
  assert.equal(call('check-config','["node",').code,'command');
  assert.equal(call('check-config','["  "]').code,'command');
  assert.equal(call('check-config','"mismatched').code,'command');
  const local=call('check-config','["node","private-argument"]');
  assert.equal(local.ready,true);
  assert.equal(local.route,'command');
  assert.equal(JSON.stringify(local).includes('private-argument'),false);
  assert.equal(call('check-config','').code,'not-configured');
  const preview=call('check-config','@platform');
  assert.equal(preview.destination,'https://example.invalid');
  assert.equal(preview.model,'unit');
  assert.equal(JSON.stringify(preview).includes('/v1/'),false);
  delete process.env.FUFUMIDI_AI_MODEL;
  assert.equal(call('check-config','@platform').code,'endpoint');
  assert.equal(call('check-config','@midi-api').ready,true);
  assert.equal(call('status').code,'disabled');
  assert.equal(network.mock.callCount(),0);
});

test('reselecting one item keeps other tickets valid, scopes replacement and invalidates only the old ticket',async t=>{
  const {call,job,dir,file,dialog}=await make(t);
  const other=path.join(dir,'other.mp3'), replacement=path.join(dir,'new.wav');
  await writeFile(other,'other');
  await writeFile(replacement,'replacement');
  dialog.showOpenDialog=async()=>({filePaths:[file,other]});
  const [one,two]=(await call('pick-audio')).items;
  await unlink(file);
  assert.equal((await call('pick-audio',one.token,new EventEmitter())).code,'reselect');
  dialog.showOpenDialog=async()=>({canceled:true});
  assert.deepEqual((await call('pick-audio',two.token)).items,[]);
  dialog.showOpenDialog=async opts=>{
    assert.deepEqual(opts.properties,['openFile']);
    assert.deepEqual(opts.filters[0].extensions,['wav','mp3']);
    return {filePaths:[replacement]};
  };
  const [fresh]=(await call('pick-audio',one.token)).items;
  assert.equal(fresh.name,'new.wav');
  assert.notEqual(fresh.token,one.token);
  assert.equal((await call('pick-audio',one.token)).code,'reselect');
  const received=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    received.push(Buffer.from(JSON.parse(opts.body).messages[1].content[1].input_audio.data,'base64').toString());
    return Response.json({choices:[{message:{content:JSON.stringify(score)}}]});
  });
  for (const item of [two,fresh]) assert.equal((await call('generate',{...job(),audioToken:item.token})).ok,true);
  assert.deepEqual(received,['other','replacement']);
});

test('audio selection enforces the current platform limit without replacing an existing batch',async t=>{
  const {call,settings,dialog,file,dir}=await make(t);
  const [old]=(await call('pick-audio')).items;
  const flac=path.join(dir,'song.flac');
  await writeFile(flac,'test');
  dialog.showOpenDialog=async()=>({filePaths:[flac]});
  assert.equal((await call('pick-audio',old.token)).code,'platform-audio');
  dialog.showOpenDialog=async()=>({filePaths:[file]});
  await truncate(file,12*1024*1024+1);
  assert.equal((await call('pick-audio')).code,'platform-audio');
  settings['ai.provider_cmd']='@midi-api';
  await truncate(file,64*1024*1024+1);
  assert.equal((await call('pick-audio')).code,'api-audio');
  dialog.showOpenDialog=async()=>({filePaths:[flac]});
  assert.equal((await call('pick-audio',old.token)).ok,true);
});

test('clearing a batch during a pending file dialog never restores its permissions',async t=>{
  const {call,dialog,file}=await make(t);
  let finish;
  dialog.showOpenDialog=()=>new Promise(resolve=>{finish=resolve;});
  const pending=call('pick-audio');
  call('forget-audio');
  finish({filePaths:[file]});
  assert.equal((await pending).code,'reselect');
});

test('loopback service handles chat, multipart, rate limit and retry through native fetch without redirects',async t=>{
  const {createServer}=await import('node:http');
  const {call,settings,job}=await make(t);
  const received=[];
  const server=createServer(async (req,res)=>{
    const chunks=[];
    for await (const part of req) chunks.push(part);
    const text=Buffer.concat(chunks).toString('utf8');
    received.push({path:req.url,method:req.method,form:req.headers['content-type'],text});
    if (req.url==='/chat') {
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(score)}}]}));
    } else if (req.url==='/redirect') {
      res.writeHead(307,{Location:'/never'}); res.end();
    } else if (received.length===2) {
      res.writeHead(429); res.end('slow down');
    } else {
      res.setHeader('Content-Type','audio/midi');
      res.end(example.bytes);
    }
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  process.env.FUFUMIDI_AI_ENDPOINT=origin+'/chat';
  assert.equal(prepareAiMidi(await call('generate',job())).count,1);
  assert.equal(JSON.parse(received[0].text).messages[1].content,'Study');
  settings['ai.provider_cmd']='@midi-api';
  process.env.FUFUMIDI_AI_ENDPOINT=origin+'/midi';
  const [input]=(await call('pick-audio')).items;
  const request={...job(),audioToken:input.token,seed:42};
  assert.equal((await call('generate',request)).code,'http-429');
  assert.equal(prepareAiMidi(await call('generate',request)).count,1);
  for (const post of received.slice(1)) {
    assert.match(post.form,/^multipart\/form-data; boundary=/);
    assert.match(post.text,/name="seed"\r\n\r\n42/);
    assert.match(post.text,/filename="input.wav"/);
    assert.match(post.text,/synthetic/);
    assert.doesNotMatch(post.text,/private-name/);
  }
  process.env.FUFUMIDI_AI_ENDPOINT=origin+'/redirect';
  assert.equal((await call('generate',job())).ok,false);
  assert.deepEqual(received.map(post=>post.path),['/chat','/midi','/midi','/redirect']);
  assert.ok(received.every(post=>post.method==='POST'));
});

test('only a bounded retry time survives rate limits, errors and network failures',async t=>{
  const {call,job}=await make(t);
  const date=new Date(Date.now()+90000).toUTCString();
  const replies=[[429,'60'],[503,date],[429,'-100'],[429,'900000000'],[502,'60']];
  t.mock.method(globalThis,'fetch',async()=>{
    if (!replies.length) throw new Error('private details');
    const [status,value]=replies.shift();
    return new Response('private details',{status,headers:{'Retry-After':value}});
  });
  const before=Date.now();
  const limit=await call('generate',job());
  assert.ok(limit.retryAt>=before+60000 && limit.retryAt<=Date.now()+60000);
  assert.equal((await call('generate',job())).retryAt,Date.parse(date));
  for (const code of ['http-429','http-429','http-502','connection']) {
    const result=await call('generate',job());
    assert.equal(result.code,code);
    assert.equal(result.retryAt,undefined);
    assert.doesNotMatch(JSON.stringify(result),/private details/);
  }
});

test('late cancellation keeps a complete MIDI response for local validation and never reissues it',async t=>{
  const {call,job,sender}=await make(t);
  let sent=0;
  t.mock.method(globalThis,'fetch',async()=>{
    sent++;
    return {ok:true,headers:new Headers(),body:{
      async *[Symbol.asyncIterator](){
        yield example.bytes;
        assert.equal(call('cancel'),true);
      }
    }};
  });
  const result=await call('generate',job());
  assert.equal(result.ok,true);
  assert.equal(prepareAiMidi(result).count,1);
  assert.equal(sent,1);
  assert.equal(sender.listenerCount('destroyed'),0);
});

test('loopback MIDI service receives only the approved prompt or anonymised audio and returns a playable score', async t=>{
  const {createServer} = await import('node:http');
  const {call,job,settings}=await make(t);
  settings['ai.provider_cmd']='@midi-api';
  const received=[];
  const server=createServer(async (req,res)=>{
    const chunks=[];
    for await (const part of req) chunks.push(part);
    received.push({body:Buffer.concat(chunks).toString(),method:req.method,auth:!!req.headers.authorization});
    if(received.length===1) res.end(JSON.stringify(score));
    else res.end(example.bytes);
  });
  t.after(()=>{server.closeAllConnections?.();server.close();});
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const prior=process.env.FUFUMIDI_AI_ENDPOINT;
  t.after(()=>{process.env.FUFUMIDI_AI_ENDPOINT=prior;});
  process.env.FUFUMIDI_AI_ENDPOINT='http://127.0.0.1:'+server.address().port+'/test';
  assert.equal((await call('generate',{...job(),confirmed:false})).ok,false);
  assert.equal(received.length,0);
  assert.equal(prepareAiMidi(await call('generate',job())).count,1);
  const pick=await call('pick-audio');
  const answer=await call('generate',{...job(),audioToken:pick.items[0].token});
  assert.equal(prepareAiMidi(answer).count,1);
  assert.equal(received.length,2);
  for(const row of received){
    assert.equal(row.method,'POST');
    assert.equal(row.auth,false);
    assert.match(row.body,/Study/);
    assert.doesNotMatch(row.body,/private-name/);
  }
  assert.doesNotMatch(received[0].body,/filename=/);
  assert.match(received[1].body,/filename="input.wav"/);
  assert.match(received[1].body,/synthetic/);
});
