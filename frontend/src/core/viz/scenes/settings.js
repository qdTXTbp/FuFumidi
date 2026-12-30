// Isolated from fufumidi_viz. Opening an existing project must never opt into
// a new renderer or reset any of the original camera / connection settings.
export const styles = {
  classic: ['original','ivory','opera','obsidian'],
  court: ['original','dynamic','dawn','day','sunset','night'],
  trail: ['original','aurora','galaxy','crystal'],
};
const pick = (items,value) => items.includes(value) ? value : items[0];
const amount = v => Number.isFinite(v) ? Math.max(0,Math.min(2,v)) : 1;
export function scenePrefs(scene,value) {
  return {
    style:pick(styles[scene],value?.style),
    stageColor:pick(['follow','original','track','pitch','vel'],value?.stageColor),
    quality:pick(['auto','high','medium','low'],value?.quality),
    byVoice:value?.byVoice!==false,
    reducedMotion:value?.reducedMotion===true,
    particles:amount(value?.particles),glow:amount(value?.glow),
  };
}
export function sceneSnapshot(input) {
  return Object.fromEntries(Object.keys(styles).map(name=>[name,scenePrefs(name,input?.[name])]));
}

// Never vary decoration while exporting. Ignore stops and seeks in the
// real-time cost history. A single cold shader compilation must not change tiers.
export function sceneQuality(quality,offline=false) {
  const grades=['high','medium','low'];
  let level=0,expensive=0,cheap=0,last=NaN;
  const automatic=quality==='auto' && !offline;
  return {
    get value(){return quality==='auto'?grades[level]:quality;},
    record(sec,cost) {
      if(!automatic || !Number.isFinite(sec) || !Number.isFinite(cost) || sec===last)return;
      const gap=sec-last;
      last=sec;
      if(!(gap>0 && gap<.35)){expensive=cheap=0;return;}
      expensive=cost>14?expensive+1:Math.max(0,expensive-1);
      cheap=cost<6?cheap+1:0;
      if(expensive>=12 || cheap>=240){
        level=Math.max(0,Math.min(2,level+(expensive>=12?1:-1)));
        expensive=cheap=0;
      }
    }
  };
}
