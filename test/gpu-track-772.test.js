'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chooseGpuInstall,reusable,trackOf,pipSources}=require('../main/gpu-track');
test('Pascal through Volta use a matching CUDA 12.6 build. Turing and later select 12.8',()=>{
  for(const [capability,track] of [['5.0','cu126'],['6.1','cu126'],['7.0','cu126'],['7.5','cu128'],['8.9','cu128'],['12.0','cu128']]){
    const plan=chooseGpuInstall(null,{vendor:'nvidia',capability});
    assert.equal(plan.kind,'cuda');assert.equal(plan.track,track);
    const text=fs.readFileSync(path.resolve(__dirname,'../engine/requirements-gpu-'+plan.requirements+'.txt'),'utf8');
    const pins=text.split(/\r?\n/).filter(line=>/^torch\w*==/.test(line));
    assert.equal(pins.length,3);assert.ok(pins.every(line=>line.endsWith('+'+track)));
    assert.ok(text.includes(track==='cu126'?'onnxruntime-directml==':'onnxruntime-gpu=='));
  }
  assert.equal(chooseGpuInstall('cuda',{name:'GeForce GTX 1080Ti'}).track,'cu126');
  assert.equal(chooseGpuInstall('cuda',{name:'GeForce GTX 1650'}).track,'cu128');
  assert.equal(chooseGpuInstall('cuda-legacy').track,'cu126');
  assert.ok(chooseGpuInstall('cuda-legacy',{capability:'12.0'}).error);
  assert.ok(chooseGpuInstall('cuda',{capability:'3.0'}).error);
  assert.equal(chooseGpuInstall(null,{vendor:'amd'}).kind,'dml');
  assert.equal(chooseGpuInstall(null,{vendor:'intel'}).kind,'xpu');
  assert.ok(chooseGpuInstall('../bad').error);
});
test('a legacy install never reuses the wrong torch site, even when Python ABI matches',()=>{
  const plan=chooseGpuInstall('cuda-legacy');
  assert.equal(reusable(plan,{track:'cu128'}),false);
  assert.equal(reusable(plan,{compute:{ok:true}}),false);
  assert.equal(reusable(plan,{track:'cu126',compute:{ok:false}}),false);
  assert.equal(reusable(plan,{track:'cu126',compute:{ok:true,cudaVersion:'12.6'}}),true);
  assert.equal(trackOf({compute:{cudaVersion:'12.8'}}),'cu128');
  const sources=[{torch:'https://mirror.invalid/cu128'},{torch:'https://download.pytorch.org/whl/cu128'}];
  assert.equal(pipSources(sources,plan.track,'github')[0].torch,'https://download.pytorch.org/whl/cu126');
  assert.equal(pipSources(sources,plan.track,'cnb')[0].torch,'https://mirror.invalid/cu126');
  assert.ok(sources.every(s=>s.torch.endsWith('128')));
});
