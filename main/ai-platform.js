'use strict';
// Explicitly selected, fixed protocol. Neither prompts nor model responses are commands.
const fs = require('node:fs/promises');
const path = require('node:path');
const {openAsBlob} = require('node:fs');
const {randomUUID} = require('node:crypto');
const MAX_MIDI = 8 * 1024 * 1024;
const AUDIO_EXT = ['wav','mp3','flac','ogg','m4a','aac','opus'];
const fail = code => { throw Object.assign(new Error(code),{publicCode:code}); };

function platformConfig(cmd,settings={}) {
  if (!['@platform','@midi-api'].includes(cmd)) return null;
  const manual=settings['ai.source']==='manual';
  const model=String((manual?settings['ai.model']:process.env.FUFUMIDI_AI_MODEL)||'').trim();
  const url=String((manual?settings['ai.endpoint']:process.env.FUFUMIDI_AI_ENDPOINT)||'').trim();
  if(url.length>2048||model.length>160||/[\r\n\0]/.test(url+model)||!/^https?:\/\//i.test(url))fail('endpoint');
  let endpoint;
  try { endpoint = new URL(url); } catch { fail('endpoint'); }
  const local = ['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname);
  if ((endpoint.protocol !== 'https:' && !(local && endpoint.protocol === 'http:')) ||
      endpoint.username || endpoint.password || endpoint.hash || endpoint.search ||
      (cmd === '@platform' && !model)) fail('endpoint');
  return {endpoint,model,local,manual,kind:cmd.slice(1)};
}

async function verifyInput(input) {
  const st = await fs.lstat(input.file).catch(()=>null);
  if (!st?.isFile() || st.ino !== input.ino || st.dev !== input.dev ||
      st.mtimeMs !== input.mtime || st.ctimeMs !== input.ctime || st.size !== input.size) fail('reselect');
}

function checkAudio(route,ext,size) {
  if (route === 'platform' && (!['mp3','wav'].includes(ext) || size > 12*1024*1024)) fail('platform-audio');
  if (route === 'midi-api' && size > 64*1024*1024) fail('api-audio');
}

function inputPicker(dialog) {
  const selected = new WeakMap();
  return {
    async pick(sender,route,replaceToken) {
      const previous = selected.get(sender);
      const replacing = replaceToken !== undefined;
      if (replacing && !previous?.has(replaceToken)) fail('reselect');
      const chat = route === 'platform';
      const choice = await dialog.showOpenDialog({
        properties:replacing ? ['openFile'] : ['openFile','multiSelections'],
        filters:[{name:'Audio',extensions:chat ? ['wav','mp3'] : AUDIO_EXT}],
      });
      if (choice.canceled || !choice.filePaths.length) return [];
      if (choice.filePaths.length > (replacing ? 1 : 32)) fail('batch-limit');
      const next = new Map(replacing ? previous : undefined), items = [];
      if (replacing) next.delete(replaceToken);
      for (const file of choice.filePaths) {
        const ext = path.extname(file).slice(1).toLowerCase();
        const stat = await fs.lstat(file);
        if (!stat.isFile() || !AUDIO_EXT.includes(ext) || !stat.size || stat.size > 512*1024*1024) fail('bad-audio');
        checkAudio(route,ext,stat.size);
        const token = randomUUID();
        next.set(token,{file,ext,size:stat.size,mtime:stat.mtimeMs,ctime:stat.ctimeMs,ino:stat.ino,dev:stat.dev});
        items.push({token,name:path.basename(file),size:stat.size});
      }
      // Never resurrect a cleared selection or commit a stale dialog result.
      if (selected.get(sender) !== previous || sender.isDestroyed?.()) fail('reselect');
      selected.set(sender,next);
      return items;
    },
    async resolve(sender,token) {
      const input = selected.get(sender)?.get(token);
      if (!input) fail('reselect');
      await verifyInput(input);
      return input;
    },
    clear(sender) { selected.set(sender,new Map()); },
  };
}

// Expose only a normalized retry time, never server error content or raw headers.
function responseFailure(res) {
  const code = 'http-'+res.status;
  const err = Object.assign(new Error(code), {publicCode:code});
  if (res.status === 429 || res.status === 503) {
    const value = res.headers?.get('retry-after')?.trim() || '';
    const now = Date.now();
    const when = /^\d+$/.test(value) ? now+Number(value)*1000
      : /^[A-Z][a-z]{2}, .+ GMT$/.test(value) ? Date.parse(value) : NaN;
    if (when > now && when <= now+7*86400000) err.retryAt = when;
  }
  throw err;
}

async function limitedBody(res,limit) {
  const tooBig = Number(res.headers?.get('content-length')) > limit;
  if (!res.ok || !res.body || tooBig) {
    // Release the connection without buffering error pages or large payloads.
    await res.body?.cancel?.().catch(()=>undefined);
    if (!res.ok) responseFailure(res);
    fail(tooBig ? 'oversize' : 'bad-result');
  }
  const parts = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size>limit) fail('oversize');
    parts.push(chunk);
  }
  return Buffer.concat(parts,size);
}
async function platformMidi(config,req,input,signal,key='') {
  const {endpoint,model,kind} = config;
  const headers = {};
  if (key) headers.Authorization = 'Bearer '+key;
  let body;
  if (kind === 'midi-api') {
    // Dedicated audio-to-MIDI services can return the original SMF without a text round trip.
    const form = new FormData();
    form.set('prompt',req.prompt);
    form.set('seed',String(req.seed));
    if (model) form.set('model',model);
    if (input) {
      checkAudio(kind,input.ext,input.size);
      // A file-backed Blob streams through native multipart encoding. Node also
      // checks that the file still matches the opened version before each read.
      const audio = await openAsBlob(input.file);
      await verifyInput(input);
      if (audio.size !== input.size) fail('reselect');
      form.set('audio',audio,'input.'+input.ext);
    }
    body = form;
  } else {
    headers['Content-Type'] = 'application/json';
    const parts = [{type:'text',text:req.prompt}];
    if (input) {
      checkAudio(kind,input.ext,input.size);
      const bytes = await fs.readFile(input.file,{signal});
      await verifyInput(input);
      parts.push({type:'input_audio',input_audio:{format:input.ext,data:bytes.toString('base64')}});
    }
    const instruction = (input ? 'Transcribe this audio to MIDI. Do not invent missing music.' : 'Compose a MIDI arrangement.') +
      ' Return ONLY JSON {"bpm":120,"tracks":[{"name":"Piano","program":0,"notes":[[0,480,60,90]]}]}. '+
      '480 ticks per quarter. Note is [start tick,duration ticks,MIDI key,velocity]. Up to 15 melodic tracks, GM program 0-127, sorted onsets. Do not return code or URLs.';
    body = JSON.stringify({model,messages:[{role:'system',content:instruction},{role:'user',content:input ? parts : req.prompt}]});
  }
  signal.throwIfAborted();
  let bytes;
  try {
    const res = await fetch(endpoint,{method:'POST',headers,body,signal,redirect:'error'});
    bytes = await limitedBody(res,MAX_MIDI);
  } catch (e) {
    if (signal.aborted || e.publicCode) throw e;
    fail('connection');
  }
  if (bytes.subarray(0,4).toString('ascii') === 'MThd') return {midi:bytes};
  try {
    const json = JSON.parse(bytes.toString('utf8'));
    if (kind === 'midi-api') return {score:json};
    const choice = json.choices[0];
    if (choice.finish_reason && choice.finish_reason !== 'stop') fail('incomplete');
    const content = choice.message.content.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
    return {score:JSON.parse(content)};
  } catch (e) { fail(e.publicCode || 'bad-result'); }
}

// Dot is a stateless help channel. It cannot read project files, run commands,
// launch workflows, send conversation history or act on text returned by a model.
const DOT_GUIDE = [
  `You are Dot, the concise help assistant for FuFumidi ${require('../package.json').version}. Answer in the language of the question.`,
  'Help with use of the app and music production. Explain uncertainty and never claim you performed an operation.',
  'Music: library, visualizer, score with MusicXML import and PDF export.',
  'Studio: MIDI editing, lyrics, analysis, arrangement, singing synthesis and voice conversion.',
  'Create: audio transcription, MIDI rendering with soundfonts, sheet recognition, file conversion.',
  'Rhythm: six-key play, practice, chart editing, themes and optional photo backgrounds.',
  'Resources: model and soundfont management, storage, plugins. Settings: AI access, GPU, shortcuts, updates.',
  'The only project information available is what the user typed. Never request secrets or invent paths.',
  'Return plain text, not links or executable commands. For generated MIDI refer to the creation assistant.',
].join('\n');

async function platformHelp(config,text,signal,key='') {
  if (config?.kind!=='platform') fail('bad-kind');
  const headers={'Content-Type':'application/json'};
  if(key)headers.Authorization='Bearer '+key;
  const body=JSON.stringify({model:config.model,stream:false,messages:[
    {role:'system',content:DOT_GUIDE},{role:'user',content:text}
  ]});
  signal.throwIfAborted();
  let bytes;
  try{
    const res=await fetch(config.endpoint,{method:'POST',headers,body,signal,redirect:'error'});
    bytes=await limitedBody(res,192*1024);
  }catch(e){
    if(signal.aborted || e.publicCode) throw e;
    fail('connection');
  }
  signal.throwIfAborted();
  let choice;
  try {choice=JSON.parse(bytes.toString('utf8'))?.choices?.[0];} catch {fail('bad-result');}
  const value=choice?.message?.content;
  if(typeof value!=='string' || !value.trim())fail('bad-result');
  return {text:value.trim().slice(0,8000),truncated:value.length>8000 || choice.finish_reason==='length'};
}

module.exports = {verifyInput, platformConfig, inputPicker, platformMidi, platformHelp, MAX_MIDI, fail};
