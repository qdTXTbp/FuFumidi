import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { aiChange, aiDraft, aiFields, aiIssue, aiPreview } from '../src/core/ai_setup.js';
const require = createRequire(import.meta.url);
const { createAiCredentials, publicSettings } = require('../../main/ai-credentials');
const { registerAiIpc } = require('../../main/ai-generate');
const { registerSettingsIpc } = require('../../main/settings-ipc');
const { platformConfig } = require('../../main/ai-platform');

const dummy = 'test-only-value';
const manual = (extra={}) => ({'ai.provider_cmd':'@platform','ai.source':'manual',
  'ai.endpoint':'https://music.example.test/v1/chat/completions','ai.model':'score-v1','ai.enabled':true,...extra});

function fixture(t, flags={}) {
  const dir=mkdtempSync(path.join(tmpdir(),'fu-ai-settings-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const app={getPath:()=>dir};
  // Opaque stand-in. The real safeStorage store is only touched by Electron under a fresh profile.
  const values=new Map();
  const credentials=createAiCredentials(app,{
    isEncryptionAvailable:()=>!flags.disabled,
    getSelectedStorageBackend:()=>flags.weak?'basic_text':'gnome_libsecret',
    encryptString:s=>{ const n=String(values.size+1);values.set(n,s);return Buffer.from(n); },
    decryptString:b=>{if(flags.broken)throw Error('private storage detail');return values.get(b.toString());}
  });
  const handlers={},ipcMain={handle:(k,f)=>{handlers[k]=f;}};
  let settings={'ai.enabled':false},sql={};
  const readSettings=()=>structuredClone(settings);
  const writeSettings=s=>{if(flags.fail)throw Error('private write details');settings=structuredClone(s);};
  const db={kvGet:async()=>sql,kvSet:async(k,v)=>{sql=v;}};
  registerSettingsIpc({ipcMain,readSettings,writeSettings,credentials,db});
  registerAiIpc({ipcMain,readSettings,app,credentials,dialog:{}});
  const evt={sender:new EventEmitter()};
  return {dir,readSettings,credentials,sql:()=>sql,run:(key,...args)=>handlers[key](evt,...args)};
}

test('legacy source, manual draft, explicit forget and no plaintext in public fields or preview',()=>{
  assert.equal(aiDraft({'ai.provider_cmd':'@platform'}).source,'environment');
  assert.equal(aiDraft({'ai.provider_cmd':'my tool'}).command,'my tool');
  const d={...aiDraft(manual()),key:dummy};
  assert.deepEqual(aiFields(d),manual());
  assert.deepEqual(aiChange(d),{action:'replace',value:dummy});
  assert.equal(JSON.stringify(aiPreview(d)).includes(dummy),false);
  assert.equal(aiIssue({...d,key:'Bearer '+dummy}),'key-value');
  assert.equal(aiIssue({...d,route:'',command:'@midi-api'}),'command');
  d.forget=true;
  assert.deepEqual(aiChange(d),{action:'forget'});
  assert.deepEqual(publicSettings({...manual(),'ai.key_ticket':dummy,'ai.key':dummy,'ai.api_key':dummy,'ai.key_owner':dummy}),manual());
});

test('format checks are local. Keys are bound to protocol and full endpoint. Settings writes are atomic',async t=>{
  const flags={},f=fixture(t,flags),{run,readSettings,credentials}=f;
  const d={...aiDraft(manual()),key:dummy};
  const oldFetch=globalThis.fetch;
  let sent=0;
  globalThis.fetch=()=>{sent++;throw Error('network not allowed');};
  t.after(()=>{globalThis.fetch=oldFetch;});
  const preview=run('ai:check-config',...aiPreview(d));
  assert.equal(preview.ready,true);
  assert.equal(preview.destination,'https://music.example.test');
  assert.equal(sent,0);
  const saved=await run('ai:save-settings',aiFields(d),aiChange(d));
  assert.deepEqual(saved,{ok:true,settings:manual()});
  assert.equal(Object.keys(f.sql()).some(k=>k.startsWith('ai.')),false);
  const settings=readSettings(),cfg=platformConfig('@platform',settings);
  assert.equal(JSON.stringify(settings).includes(dummy),false);
  const files=path.join(f.dir,'fufumidi','ai-keys');
  const [keyFile]=readdirSync(files);
  assert.equal(readFileSync(path.join(files,keyFile),'utf8').includes(dummy),false);
  assert.deepEqual(run('ai:credential-info'),{available:true,stored:true,bound:true});
  assert.equal(credentials.read(settings,cfg),dummy);
  const elsewhere={...d,key:'',endpoint:d.endpoint+'/other'};
  assert.equal(run('ai:check-config',...aiPreview(elsewhere)).code,'key-address');
  assert.equal((await run('ai:save-settings',aiFields(elsewhere),{action:'keep'})).code,'key-address');
  assert.throws(()=>credentials.read(settings,platformConfig('@midi-api',settings)),/key-address/);
  const rev=run('ai:status').revision;
  assert.equal((await run('ai:generate',{workflow:'midi',prompt:'test',confirmed:true,revision:'stale'})).code,'confirm');
  assert.equal(sent,0);
  flags.fail=true;
  assert.equal((await run('ai:save-settings',aiFields(elsewhere),aiChange(d))).code,'save');
  assert.deepEqual(readdirSync(files),[keyFile]);
  assert.equal(run('ai:status').revision,rev);
  flags.fail=false;flags.broken=true;
  assert.throws(()=>credentials.read(settings,cfg),/^Error: key-storage$/);
  flags.broken=false;
  await run('settings:save',{theme:'ice','ai.key_ticket':'ignored'});
  assert.equal(readSettings()['ai.key_ticket'],settings['ai.key_ticket']);
  assert.equal(Object.hasOwn(await run('settings:load'),'ai.key_ticket'),false);
  assert.equal((await run('ai:save-settings',aiFields(d),{action:'forget'})).ok,true);
  assert.deepEqual(readdirSync(files),[]);
  assert.equal(credentials.read(readSettings(),cfg),'');
  assert.notEqual(run('ai:status').revision,rev);
});

test('unavailable protection refuses keys, local services without authentication still work',async t=>{
  const {run}=fixture(t,{disabled:true});
  const s=manual({'ai.provider_cmd':'@midi-api','ai.endpoint':'http://127.0.0.1:3456/score','ai.model':''});
  const d={...aiDraft(s),key:dummy};
  assert.equal(run('ai:check-config',...aiPreview(d)).code,'key-storage');
  assert.equal((await run('ai:save-settings',s,aiChange(d))).code,'key-storage');
  assert.equal((await run('ai:save-settings',s,{action:'keep'})).ok,true);
  assert.equal(run('ai:status').remote,false);
  for (const v of ['http://example.test/midi','ftp://localhost','https://a:b@example.test','https://music.example.test/?q=x','https://music.example.test/#more']){
    assert.equal(run('ai:check-config',...aiPreview({...d,endpoint:v})).code,'endpoint');
  }
});

test('confirmed workflow sends the local credential only to the selected service and returns a playable score',async t=>{
  const {run}=fixture(t);
  await run('ai:save-settings',manual(),{action:'replace',value:dummy});
  const old=globalThis.fetch;
  t.after(()=>{globalThis.fetch=old;});
  let authorized=false;
  const score={bpm:120,tracks:[{name:'Test',program:0,notes:[[0,480,60,90]]}]};
  globalThis.fetch=async (url,request)=>{
    authorized=url.href===manual()['ai.endpoint']&&request.headers.Authorization==='Bearer '+dummy&&
      request.redirect==='error'&&JSON.parse(request.body).model==='score-v1';
    return Response.json({choices:[{message:{content:JSON.stringify(score)}}]});
  };
  const revision=run('ai:status').revision;
  const result=await run('ai:generate',{workflow:'midi',kind:'midi',prompt:'test',revision,confirmed:true});
  assert.equal(authorized,true);
  assert.deepEqual(result.score,score);
  assert.equal(result.meta.aiGenerated,true);
  assert.equal(JSON.stringify(result).includes(dummy),false);
});
