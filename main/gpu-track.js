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
  if(manifest?.compute?.ok!==true||manifest.compute.error)return false;
  const existing=trackOf(manifest);
  return !selection.track||existing===selection.track;
}
function pipSources(sources,track,preference){
  const result=sources.map(src=>({...src,torch:src.torch.replace(/cu128$/,track)}));
  if(preference==='github')result.sort((a,b)=>Number(b.torch.startsWith('https://download.pytorch.org/'))-Number(a.torch.startsWith('https://download.pytorch.org/')));
  return result;
}

// Read requirements from the application's shipped file, never from a
// downloaded manifest. Transformer families belong to individual model sites.
function requirements(text) {
  const pins=[], isolated=[];
  for (const raw of text.split(/\r?\n/)) {
    const row=raw.split('#')[0].trim();
    if(!row||row.startsWith('--extra-index-url '))continue;
    if(/^[\w-]+==[\w.+-]+$/.test(row))pins.push(row);
    else if(/^transformers>=\d+(?:\.\d+)*,<\d+(?:\.\d+)*$/.test(row))isolated.push(row);
    else throw Error('无法识别增强包依赖 '+row);
  }
  if (!pins.length) throw Error('缺少增强包版本清单');
  return {pins,isolated};
}
function missingPins(files,pins) {
  const set=new Set(files.map(n=>n.toLowerCase()));
  return pins.filter(pin=>{
    const [name,version]=pin.toLowerCase().split('==');
    const pkg=name.replace(/[-.]/g,'_');
    if (!set.has(pkg+'-'+version+'.dist-info'))return true;
    if (/^torch(?:audio|vision)?$/.test(pkg)&&!set.has(pkg))return true;
    return pkg.startsWith('onnxruntime_')&&!set.has('onnxruntime');
  });
}
function cudaReady(probe, pins) {
  if(!probe?.ok||!probe.torchPack||!probe.torchaudioPack||!probe.torchvisionPack||!probe.ortPack)return false;
  return pins.every(row=>{
    const [name,version]=row.split('==');
    const field=name.startsWith('onnxruntime-')?'ort':name;
    return probe[field]===version;
  });
}
function checkIsolated(files,range) {
  const [,min,max]=/^transformers>=([\d.]+),<([\d.]+)$/.exec(range)||[];
  if(!min)return false;
  const compare=(a,b)=>{
    const x=a.split('.').map(Number), y=b.split('.').map(Number);
    for(let i=0;i<Math.max(x.length,y.length);i++){
      const d=(x[i]||0)-(y[i]||0);
      if(d)return d;
    }
    return 0;
  };
  const versions=files.map(f=>/^transformers-(\d+(?:\.\d+)*)\.dist-info$/i.exec(f)?.[1]).filter(Boolean);
  return files.includes('transformers')&&versions.length===1&&compare(versions[0],min)>=0&&compare(versions[0],max)<0;
}
module.exports={chooseGpuInstall,trackOf,reusable,pipSources,requirements,missingPins,cudaReady,checkIsolated};
