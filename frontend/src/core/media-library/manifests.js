// Never compare the current display name or member order. Both are editable.
// Missing sources must not cause another partial copy on a later scan.
export function mergeManifests(current,incoming,newId){
  if(!incoming?.length)return current;
  const seen=new Map(),added=[];
  function remember(list){
    if(!list.manifestKey||!list.sequenceKey)return;
    if(!seen.has(list.manifestKey))seen.set(list.manifestKey,new Set());
    seen.get(list.manifestKey).add(list.sequenceKey);
  }
  for(const p of current)remember(p);
  for(const p of incoming){
    const name=p.name?.trim().slice(0,120);
    if(!name||!p.songIds?.length)continue;
    const versions=seen.get(p.manifestKey);
    if(versions&&(p.incomplete||versions.has(p.sequenceKey)))continue;
    const list={id:newId(),name,songIds:p.songIds.slice()};
    if(p.manifestKey&&p.sequenceKey){
      list.manifestKey=p.manifestKey;
      list.sequenceKey=p.sequenceKey;
      remember(list);
    }
    added.push(list);
  }
  return added.length?[...current,...added]:current;
}
