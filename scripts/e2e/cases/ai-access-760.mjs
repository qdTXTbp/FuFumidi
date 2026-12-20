// No environment key, user library, account or external provider involved.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

export default async function (app) {
  await app.waitFor('!!window.__fufumidiE2E');
  await app.completeFirstRun();
  const marker=randomUUID();
  const seen=[];
  const service=createServer((req,res)=>{
    const chunks=[];
    req.on('data',b=>chunks.push(b));
    req.on('end',()=>{
      const body=Buffer.concat(chunks).toString();
      seen.push({path:req.url,auth:req.headers.authorization==='Bearer '+marker,
        multipart:req.headers['content-type']?.startsWith('multipart/form-data'),prompt:body.includes('four notes')});
      const score={bpm:120,tracks:[{name:'Piano',program:0,notes:[[0,480,60,80],[480,480,64,80],[960,480,67,80],[1440,480,69,80]]}]};
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify(req.url==='/chat'?{choices:[{message:{content:JSON.stringify(score)}}]}:score));
    });
  });
  service.listen(0,'127.0.0.1');
  await once(service,'listening');
  const base='http://127.0.0.1:'+service.address().port;
  const call=(method,...params)=>app.eval('window.fuBridge.ai.'+method+'('+params.map(v=>JSON.stringify(v)).join(',')+')');
  const el=key=>'document.querySelector("[data-guide='+key+']")';
  const click=async key=>{
    await app.waitFor('!!'+el(key)+' && !'+el(key)+'.disabled');
    await app.eval(el(key)+'.click()');
  };
  const set=async(key,value,event='input')=>{
    await app.waitFor('!!'+el(key)+' && !'+el(key)+'.disabled');
    await app.eval('(()=>{const el='+el(key)+';el.value='+JSON.stringify(value)+';el.dispatchEvent(new Event("'+event+'",{bubbles:true}));return true})()');
  };
  const job={kind:'midi',workflow:'midi',confirmed:true,prompt:'four notes'};
  try {
    await click('topbar-settings');
    await click('set-tab-ai');
    await click('ai-generate-toggle');
    await set('ai-route','@platform','change');
    await set('ai-endpoint',base+'/chat');
    await set('ai-model','local-e2e');
    const available=(await call('credentialInfo')).available;
    if(available)await set('ai-key',marker);
    await click('ai-check');
    await app.waitFor('!!'+el('ai-config-result')+' && !'+el('ai-config-result')+'.classList.contains("warn")');
    app.assert(seen.length===0,'Configuration only checks the draft locally');
    await click('settings-save');
    await app.waitFor('!'+el('settings-save'));
    const key=await call('credentialInfo');
    app.assert(key.stored===available&&key.bound===available,'Protected credential round trip');
    const safe=await app.eval('window.fuBridge.getSettings().then(s=>!JSON.stringify(s).includes('+JSON.stringify(marker)+')&&!s["ai.key_ticket"]&&!s["ai.key_owner"])');
    app.assert(safe,'Settings do not return credentials or their handles');
    const state=await call('status');
    app.assert(state.ready&&state.route==='platform','Saved chat provider');
    const unconfirmed=await call('generate',job);
    app.assert(unconfirmed.code==='confirm'&&!seen.length,'No request before the selected route is confirmed');
    const first=await call('generate',{...job,revision:state.revision});
    app.assert(first.ok&&first.score.tracks[0].notes.length===4&&seen.length===1&&seen[0].auth===available&&seen[0].prompt,'Chat generation');
    const patch={'ai.endpoint':base+'/midi','ai.provider_cmd':'@midi-api'};
    if(available){
      const unsafe=await call('saveSettings',patch,{action:'keep'});
      app.assert(!unsafe.ok&&unsafe.code==='key-address','The key cannot follow a change of path or protocol');
    }
    const update=await call('saveSettings',patch,{action:'forget'});
    app.assert(update.ok&&!(await call('credentialInfo')).stored,'Forgetting and switching service is atomic');
    const stale=await call('generate',{...job,revision:state.revision});
    app.assert(stale.code==='confirm'&&seen.length===1,'Stale confirmation cannot generate');
    const revision=(await call('status')).revision;
    const second=await call('generate',{...job,revision});
    app.assert(second.ok&&second.score.tracks[0].notes[3][2]===69&&seen.length===2&&seen[1].path==='/midi'&&
      seen[1].prompt&&seen[1].multipart&&!seen[1].auth,'Dedicated service receives multipart without a forgotten key');
    console.log('  local providers: 2, protected test credential: '+(available?'verified':'unavailable on this system'));
  } finally {
    service.closeAllConnections?.();service.close();
    await call('saveSettings',{'ai.enabled':false,'ai.provider_cmd':'','ai.endpoint':'','ai.model':''},{action:'forget'});
  }
}
