import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compileFunction} from 'node:vm';
import {computed,effectScope,ref,reactive,watch,onScopeDispose} from 'vue';
import {parse,compileScript,compileStyle} from 'vue/compiler-sfc';
import {createPinia,defineStore,disposePinia} from 'pinia';
import * as studioAPI from '../src/core/dsStudioRequest.js';
import {studioBlocker, studioDefaults, studioRequest, mayInstallStudio, studioIssues} from '../src/core/dsStudioRequest.js';
const form=()=>({...studioDefaults(),source:'vocals',workspace:'work',python:'python',repo:'ds',
  authorized:true,origin:'author · license',vocoder:'vocoder'});

test('recording quality and origin gate train but do not block environment or finished voice checks',()=>{
  const f=form();
  f.origin=' ';f.authorized=false; f.bank='validated';
  assert.equal(studioBlocker(studioRequest(f,'probe')),'');
  const verification=studioRequest(f,'validate');
  assert.equal(studioBlocker(verification),'');
  assert.equal(verification.source,undefined);
  assert.ok(studioBlocker(studioRequest(f,'diagnostic')));
  f.origin='source';f.authorized=true;
  for(const material of ['speech','mixed','choir','reverb','unknown']){
    f.material=material;
    assert.ok(studioBlocker(studioRequest(f,'train')));
    assert.equal(studioBlocker(studioRequest(f,'inspect')),'');
  }
});
test('a CPU diagnostic never uses the chosen checkpoint or resumes a full-length job',()=>{
  const f={...form(),pretrained:'weights',mode:'finetune',config:'danger',resume:true,target:'variance'};
  const v=studioRequest(f,'diagnostic');
  assert.equal(v.steps,2);assert.equal(v.device,'cpu');assert.equal(v.mode,'scratch');
  assert.equal(v.target,'acoustic');assert.equal(v.resume,false);assert.equal(v.smoke,true);
  assert.equal(v.pretrained,undefined);assert.equal(v.config,undefined);
  assert.equal(f.mode,'finetune');
});
test('fine-tuning is explicit and paths of inactive tools stay out of the request',()=>{
  const f={...form(),mode:'finetune',peCheckpoint:'disabled',autoAlign:false,sofaModel:'disabled'};
  assert.ok(studioBlocker(studioRequest(f,'train')));
  Object.assign(f,{pretrained:'base',config:'cfg'});
  let v=studioRequest(f,'train');
  assert.equal(studioBlocker(v),'');assert.equal(v.autoDuration,true);
  assert.equal(v.sofaModel,undefined);assert.equal(v.peCheckpoint,undefined);
  f.mode='vocoder';
  assert.ok(studioBlocker(studioRequest(f,'train')));
  f.vocoderRepo='sv';v=studioRequest(f,'train');
  assert.equal(studioBlocker(v),'');assert.equal(v.target,'vocoder');assert.equal(v.autoDuration,false);
  f.steps=0;assert.ok(studioBlocker(studioRequest(f,'train')));
});
test('installation needs a verified result for this run and never exposes diagnostic outputs',()=>{
  const verified={ok:true,output:'dir',summary:{verified:true,installable:true}};
  assert.equal(mayInstallStudio(verified,'validate'),true);
  assert.equal(mayInstallStudio(verified,'diagnostic'),false);
  assert.equal(mayInstallStudio({...verified,ok:false},'train'),false);
  verified.summary.warnings=['diagnostics_only'];
  assert.equal(mayInstallStudio(verified,'train'),false);
});
test('quality review uses the same label gates as the selected training mode',()=>{
  for(const mode of ['scratch','finetune','vocoder'])for(const target of ['acoustic','duration','variance'])
    for(const autoExport of [true,false])for(const autoDuration of [true,false]) {
      const f={...form(),mode,target,autoExport,autoDuration,config:'cfg',pretrained:'base',vocoderRepo:'sv'};
      const check=studioRequest(f,'inspect'),run=studioRequest(f,'train');
      for (const key of ['mode','target','autoDuration','material','language','autoAlign','source']) {
        assert.equal(check[key],run[key],key);
      }
      assert.equal(check.autoDuration,mode!=='vocoder' && target==='acoustic' && autoExport && autoDuration);
      assert.equal(check.target,mode==='vocoder'?'vocoder':target);
      assert.equal(studioBlocker(check),'');
      for(const key of ['config','pretrained','repo','steps','vocoderRepo','resume'])assert.ok(!(key in check));
    }
});
test('setup errors include the actual integrity and environment failure codes',()=>{
  for (const key of ['SETUP_HASH_MISMATCH','SETUP_SIZE_MISMATCH','SETUP_SOURCE_MISMATCH','SETUP_OVERSIZE',
    'SETUP_TIMEOUT','SETUP_DOWNLOAD_FAILED','SETUP_INSTALL_FAILED','SETUP_PROBE_FAILED','ENOSPC','EACCES']) {
    assert.ok(studioIssues[key],key);
  }
});

// Exercise the real component and Pinia setup without starting an app or
// reading any files outside the source tree. Only the IPC boundary is stubbed.
function wizard(t,api) {
  const id='DiffSingerMaker',pinia=createPinia(),scope=effectScope();
  t.after(()=>{scope.stop();disposePinia(pinia);});
  const load=(script,imports)=>compileFunction(script.replace(/^import .+$/gm,''),Object.keys(imports))(...Object.values(imports));
  const source=file=>readFileSync(new URL('../src/'+file,import.meta.url),'utf8');
  const use=load(source('stores/dsStudio.js').replace('export const useStudioTraining =','return'),{
    ...studioAPI,bridge:{dsStudio:api},defineStore,ref,computed,reactive,watch,onScopeDispose
  });
  const {descriptor,errors}=parse(source('components/sing/DiffSingerMaker.vue'),{filename:id+'.vue'});
  assert.deepEqual(errors,[]);
  compileScript(descriptor,{id,inlineTemplate:true});
  assert.deepEqual(compileStyle({id,source:descriptor.styles[0].content,scoped:true}).errors,[]);
  let hydrate;
  const component=load(compileScript(descriptor,{id}).content.replace('export default','return'),{
    ...studioAPI,ref,computed,watch,Icon:{},ListeningTrial:{},t:x=>x,onMounted:fn=>{hydrate=fn;},
    useStudioTraining:()=>use(pinia),useTasksStore:()=>({}),useDiffsingerStore:()=>({}),useSingerStore:()=>({}),
  });
  const state=scope.run(()=>component.setup({},{expose(){},emit(){}}));
  return {...state,ready:hydrate()};
}

test('wizard does not lose setup issues or a user path during first-run hydration',async t=>{
  const pending=Promise.withResolvers(),picks=[];
  const {studio,ready}=wizard(t,{onProgress:()=>()=>{},defaults:()=>pending.promise,
    pick:async kind=>{picks.push(kind);return {ok:true,path:'chosen'};}});
  assert.equal(studio.idle,false);
  await studio.pick('environment');
  assert.deepEqual(picks,[]);
  pending.resolve({ok:true,environment:'install',setupIssue:'SETUP_CHANGED'});
  await ready;
  assert.equal(studio.issue,'SETUP_CHANGED');
  assert.ok(studio.idle);
  await studio.pick('environment');
  assert.equal(studio.environment,'chosen');
  assert.deepEqual(picks,['environment']);
});

test('vocoder mode keeps the singing extractor and vocoder, with independent optional references',async t=>{
  const picks=[];
  const {studio,ready,f,basicPaths,extraPaths}=wizard(t,{onProgress:()=>()=>{},defaults:async()=>({ok:true}),
    pick:async kind=>{picks.push(kind);return {ok:true,path:'reference'};}});
  await ready;
  Object.assign(f,form(),{pe:'rmvpe',peCheckpoint:'weights',dictionary:'dict',sofaModel:'model'});
  assert.ok(extraPaths.value.includes('sofaModel'));
  assert.ok(basicPaths.value.includes('vocoder'));
  Object.assign(f,{mode:'vocoder',vocoderRepo:'repo2',config:'train',pretrained:'seed'});
  assert.equal(f.authorized,false,'a new base requires a new grant');
  f.authorized=true;
  assert.deepEqual(extraPaths.value,['config','vocoderRepo','pretrained','trainingVocoder']);
  assert.ok(!basicPaths.value.includes('vocoder'));
  let req=studioRequest(f,'train');
  assert.equal(req.pe,'parselmouth');
  assert.equal(req.autoAlign,false);
  for(const key of ['dictionary','sofaModel','peCheckpoint','vocoder'])assert.ok(!(key in req));
  assert.equal(studioBlocker({...req,pe:'rmvpe'}),'声码器仅支持 Parselmouth 或 Harvest');
  await studio.pick('trainingVocoder');
  assert.deepEqual(picks,['vocoder']);
  f.vocoderPe='harvest';
  req=studioRequest(f,'train');
  assert.equal(req.vocoder,'reference');
  assert.equal(req.pe,'harvest');
  f.trainingVocoder='';
  assert.ok(!studioRequest(f,'train').vocoder);
  f.mode='scratch';
  req=studioRequest(f,'train');
  assert.equal(req.vocoder,'vocoder');
  assert.equal(req.pe,'rmvpe');
  assert.equal(req.peCheckpoint,'weights');
});
