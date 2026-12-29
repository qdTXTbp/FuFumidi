import test from 'node:test';
import assert from 'node:assert/strict';
import {studioBlocker, studioDefaults, studioRequest, mayInstallStudio} from '../src/core/dsStudioRequest.js';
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
