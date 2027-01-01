// Optional native runs must never change the default Python device, CUDA
// preference or its last-run receipt. Persist explicit choices with the queue.
export function dettatoSettings(program,precision='f16',index=''){
  const gguf=precision==='f32'?'f32':'f16';
  if(program==='native-cpu')return {device:'cpu',dettato_native:'cpu',dettato_gguf:gguf};
  if(program==='vulkan'){
    const id=/^\d{1,3}$/.test(String(index))?':'+Number(index):'';
    return {device:'auto',dettato_native:'vulkan'+id,dettato_gguf:gguf};
  }
  return {device:program==='cpu'?'cpu':'auto'};
}
export function readDettatoSettings(params){
  const raw=String(params?.dettato_native||'off');
  const vk=/^vulkan(?::(\d{1,3}))?$/.exec(raw);
  const program=vk?'vulkan':raw==='cpu'?'native-cpu':params?.device==='cpu'?'cpu':'auto';
  return {program,precision:params?.dettato_gguf==='f32'?'f32':'f16',index:vk?.[1]||''};
}
export function isNative(options){
  return options?.model==='dettato' && /^(cpu|vulkan(?::\d{1,3})?)$/.test(options.dettato_native);
}
export function saveRun(cfg,entries,catalogId,record,execution,issue){
  const ids=isNative(cfg)?['dettato_native','dettato_'+cfg.dettato_gguf]:[catalogId(cfg.model,cfg.model_size)];
  for(const id of ids)record(entries[id],execution,issue);
}
