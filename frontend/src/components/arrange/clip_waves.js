import {computed,onActivated,onDeactivated,ref,shallowRef,watch} from 'vue';
import {localAudioURL,probeWave} from '../../core/cover_timeline.js';
import {audioBounds,audioLength} from '../../core/studio_clip_gesture.js';

// The file proxy is sampled in seconds. A plain SVG viewBox crop would put a
// transient at the wrong beat across tempo changes, especially after a trim.
export function clipWavePath(info,audio,clock){
  const peaks=info?.peaks;
  if(!peaks?.length||!(info.seconds>0)||!(audioLength(audio)>0))return '';
  const [from,to]=audioBounds(audio,clock);
  if(!(to>from))return '';
  const start=clock.seconds(from),skip=audio.skip/1000,end=(audio.durationMs-audio.trim)/1000;
  const dt=info.seconds/peaks.length;
  const first=Math.max(0,Math.floor(skip/dt)),last=Math.min(peaks.length,Math.ceil(end/dt));
  const stride=Math.max(1,Math.ceil((last-first)/1500)),commands=[];
  for(let i=first;i<last;i+=stride){
    let peak=0;
    for(let k=i;k<Math.min(last,i+stride);k++)peak=Math.max(peak,Number(peaks[k])||0);
    if(!peak)continue;
    const sec=(Math.max(skip,i*dt)+Math.min(end,(i+stride)*dt))/2;
    const x=100*(clock.atBeat(start+sec-skip)-from)/(to-from);
    const amp=Math.round(45*Math.sqrt(Math.min(1,peak)));
    commands.push('M'+x.toFixed(3)+' '+(50-amp)+'v'+(2*amp));
  }
  return commands.join(' ');
}

export function useClipWaves(lanes,enabled,clock){
  const active=ref(true),cache=shallowRef(new Map());
  onActivated(()=>{active.value=true;});
  onDeactivated(()=>{active.value=false;});
  const paths=computed(()=>active.value&&enabled()?[...new Set(lanes.value
    .map(tr=>tr.audio?.path).filter(path=>localAudioURL(path)))]:[]);
  // One bounded proxy job at a time. Dropping the panel, switching projects
  // or turning off the option releases its cache and ignores late results.
  watch(paths,async (list,previous,cleanup)=>{
    let stale=false;
    cleanup(()=>{stale=true;});
    const keep=new Set(list);
    cache.value=new Map([...cache.value].filter(([path])=>keep.has(path)));
    for(const path of list){
      if(cache.value.has(path))continue;
      const wave=await probeWave(path);
      if(stale)return;
      cache.value=new Map(cache.value).set(path,wave?.peaks?.length?wave:null);
    }
  },{immediate:true});
  const pathFor=audio=>clipWavePath(cache.value.get(audio.path),audio,clock);
  const rendered=computed(()=>new Map(lanes.value.filter(t=>t.audio).map(t=>[t.id,pathFor(t.audio)])));
  const loading=audio=>paths.value.includes(audio.path)&&!cache.value.has(audio.path);
  return {rendered,pathFor,loading};
}
