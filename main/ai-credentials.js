'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {fail,platformConfig}=require('./ai-platform');

const token=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const owner=config=>createHash('sha256').update(config.kind+'\n'+config.endpoint.href).digest('hex');
const privateFields=['ai.key_ticket','ai.key_owner','ai.key','ai.api_key','ai.secret'];

function publicSettings(input){
  const copy={...input};
  for(const name of privateFields)delete copy[name];
  return copy;
}

// The settings file contains only an opaque reference. Neither the encrypted
// payload nor a key is copied to the web UI, SQLite snapshots or cloud settings.
function createAiCredentials(app,storage){
  const directory=()=>path.join(app.getPath('userData'),'fufumidi','ai-keys');
  const file=id=>path.join(directory(),id+'.bin');
  const available=()=>{
    try{
      return !!storage?.isEncryptionAvailable()&&
        !(process.platform==='linux'&&['unknown','basic_text'].includes(storage.getSelectedStorageBackend?.()));
    }catch{return false;}
  };
  const discard=id=>{
    if(!token.test(id))return;
    try{fs.unlinkSync(file(id));}catch{ /* obsolete ciphertext is no longer referenced */ }
  };
  function info(s,config){
    const stored=token.test(s['ai.key_ticket']);
    return {available:available(),stored,bound:!!config&&config.manual&&stored&&owner(config)===s['ai.key_owner']};
  }
  function read(s,config){
    if(!config.manual)return process.env.FUFUMIDI_AI_API_KEY||'';
    if(!s['ai.key_ticket'])return '';
    const state=info(s,config);
    if(!state.bound)fail('key-address');
    if(!state.available)fail('key-storage');
    try{
      const bytes=fs.readFileSync(file(s['ai.key_ticket']));
      const item=JSON.parse(storage.decryptString(bytes));
      if(item.owner===owner(config)&&typeof item.key==='string'&&item.key)return item.key;
    }catch{ /* never propagate native storage errors or file paths */ }
    fail('key-storage');
  }
  function prepare(previous,next,change){
    const operation=change?.action||'keep';
    if(!['replace','forget','keep'].includes(operation))fail('key-storage');
    const manual=next['ai.source']==='manual'&&['@platform','@midi-api'].includes(next['ai.provider_cmd']);
    const conf=manual?platformConfig(next['ai.provider_cmd'],next):null;
    const old=previous['ai.key_ticket'];
    if(operation==='keep'){
      if(old&&manual&&!info(previous,conf).bound)fail('key-address');
      return {commit(){},rollback(){}};
    }
    if(operation==='forget'){
      delete next['ai.key_ticket'];delete next['ai.key_owner'];
      return {commit:()=>discard(old),rollback(){}};
    }
    if(!manual||!conf||typeof change.value!=='string'||!/^[\x21-\x7e]{1,4096}$/.test(change.value))fail('key-value');
    if(!available())fail('key-storage');
    const id=randomUUID(),tag=owner(conf);
    try{
      const bytes=storage.encryptString(JSON.stringify({key:change.value,owner:tag}));
      fs.mkdirSync(directory(),{recursive:true,mode:0o700});
      fs.writeFileSync(file(id),bytes,{flag:'wx',mode:0o600});
    }catch{fail('key-storage');}
    next['ai.key_ticket']=id;next['ai.key_owner']=tag;
    return {commit:()=>discard(old),rollback:()=>discard(id)};
  }
  return {info,read,prepare};
}
module.exports={createAiCredentials,publicSettings};
