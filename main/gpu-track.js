'use strict';
// Flavor of the single CUDA slot. The device operation in validatePack is
// authoritative. The name fallback is for older drivers without compute_cap.
function chooseGpuInstall(requested, d={}) {
  const explicit=requested==='cuda-legacy';
  const kind=explicit?'cuda':requested||({nvidia:'cuda',intel:'xpu',amd:'dml'})[d.vendor];
  if(!['cuda','dml','xpu','rvc'].includes(kind))return {error:'请选择增强包'};
  if(kind!=='cuda')return {kind,requirements:kind};
  const cap=Number(d.capability);
  const known=Number.isFinite(cap)&&cap>0;
  if(d.cuda_track==='cpu'||known&&cap<5)return {error:'此显卡的算力低于 5.0，请使用 CPU 或 ONNX DirectML'};
  if(explicit&&(known&&cap>=10||d.blackwell))return {error:'此设备需要 CUDA 12.8 或更高版本'};
  const older=known?cap<7.5:d.cuda_track==='cu126'||!d.cuda_track&&
    /\b(?:GTX\s*(?:10[5678]0|9[5678]0)(?:\s*Ti)?|Quadro\s+P[1-6]\d{2,3}|Tesla\s+[PV]\d{2}|Titan\s+[XV]p?)\b/i.test(d.name||'');
  const legacy=explicit||older;
  return {kind,track:legacy?'cu126':'cu128',requirements:legacy?'cuda-legacy':'cuda'};
}
function trackOf(manifest){
  const version=manifest?.compute?.cudaVersion;
  if(version)return 'cu'+String(version).replace('.','');
  return manifest?.track||'';
}
function reusable(selection, manifest){
  if(!manifest||manifest.compute?.ok===false||manifest.compute?.error)return false;
  const existing=trackOf(manifest);
  return !selection.track||existing===selection.track||!existing&&selection.track==='cu128';
}
function pipSources(sources,track,preference){
  const result=sources.map(src=>({...src,torch:src.torch.replace(/cu128$/,track)}));
  if(preference==='github')result.sort((a,b)=>Number(b.torch.startsWith('https://download.pytorch.org/'))-Number(a.torch.startsWith('https://download.pytorch.org/')));
  return result;
}
module.exports={chooseGpuInstall,trackOf,reusable,pipSources};
