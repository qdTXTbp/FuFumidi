const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {requirements,missingPins,checkIsolated,cudaReady,reusable}=require('../main/gpu-track');
const {pins,isolated}=requirements(fs.readFileSync(path.join(__dirname,'../engine/requirements-gpu-cuda.txt'),'utf8'));
test('old working CUDA flag, wrong ORT build and shadowed CPU wheels cannot bypass repair',()=>{
  assert.equal(reusable({track:'cu128'},{compute:{ok:true}}),false);
  const files=['torch','torchvision','torchaudio','onnxruntime',...pins.map(p=>p.replace('==','-').replace('onnxruntime-gpu','onnxruntime_gpu')+'.dist-info')];
  assert.deepEqual(missingPins(files,pins),[]);
  assert.equal(missingPins(files.map(f=>f.replace('1.26.0','1.31.0')),pins).length,1);
  const good={ok:true,torchPack:true,torchaudioPack:true,torchvisionPack:true,ortPack:true};
  for(const pin of pins){const [n,v]=pin.split('==');good[n==='onnxruntime-gpu'?'ort':n]=v;}
  assert.ok(cudaReady(good,pins));
  for(const change of [{ok:false},{ort:'1.31.0'},{torchvisionPack:false},{torchPack:false},{torchaudio:null}]){
    assert.equal(cudaReady({...good,...change},pins),false);
  }
});
test('range dependencies validated per model without shadowing global runtime',()=>{
  assert.equal(isolated.length,1);
  const valid=v=>checkIsolated(['transformers','transformers-'+v+'.dist-info'],isolated[0]);
  for(const v of ['4.44.0','4.48.3','4.45.1'])assert.ok(valid(v));
  for(const v of ['4.9.0','5.0.0','5.2.0'])assert.equal(valid(v),false);
  assert.throws(()=>requirements('torch==2.11.0+cu128\ncustom>=3.0'));
});
