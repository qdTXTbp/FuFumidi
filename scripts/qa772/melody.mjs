// Read-only, aggregate comparison. The corpus has no annotated lead stem,
// so these are reproducible diagnostics, not an accuracy or listening test.
// Run with: node scripts/qa772/melody.mjs --all
import { autoChart, settings } from '../../frontend/src/core/rhythm/chart.js';
import { barAt, decodeScore } from '../../frontend/src/core/rhythm/score.js';
import { LIBRARY, readSelection, registerSelection } from '../../frontend/src/core/rhythm/repertoire.js';
import albums from '../../frontend/src/core/rhythm/albums.js';

registerSelection(albums,n=>import('../../frontend/src/core/rhythm/album-parts/batch-'+n+'.js').then(m=>m.default));
const songs=process.argv.includes('--all')?LIBRARY:LIBRARY.slice(0,19);
function anchors(music){
  const ids=[],{notes}=music;
  for(let i=0;i<notes.length;){
    const at=notes[i].at,start=i;
    let low=128,high=-1;
    while(i<notes.length&&notes[i].at===at){
      const n=notes[i++];
      if(n.drum)continue;
      low=Math.min(low,n.pitch);high=Math.max(high,n.pitch);
    }
    // At least a major sixth above a concurrent pitched note, sustained
    // for half a local beat, at moderate or greater attack velocity.
    if(high-low<9)continue;
    const bar=barAt(music,at),beat=bar.beat*(bar.den===8&&bar.num%3===0?3:1);
    for(let j=start;j<i;j++){
      const n=notes[j];
      if(!n.drum&&n.pitch===high&&n.end-at>=beat*.5&&n.vel>=52)ids.push(j);
    }
  }
  return ids;
}
function measure(chart,ids,music){
  const refs=new Set();
  let previous,leaps=0,primary=0,drums=0;
  for(const t of chart.targets){
    for(const id of t.refs)refs.add(id);
    if(t.refs.some(j=>music.notes[j].drum))drums++;
    if(t.optional)continue;
    primary++;
    if(previous&&t.at-previous.at<500&&Math.abs(t.pitch-previous.pitch)>14)leaps++;
    previous=t;
  }
  return {kept:ids.filter(id=>refs.has(id)).length,primary,leaps,drums,targets:chart.targets.length};
}
const totals={};
for(const row of songs){
  const m=await decodeScore(await readSelection(row.id)),ids=anchors(m);
  for(const [mode,level] of [['fall',4],['fall',6],['fall',10],['perform',6],['perform',15]]){
    const o=settings({mode,level,lanes:6}),key=mode+'-'+level;
    const report=totals[key]??={anchors:0,improved:0,declined:0,unchanged:0,v1:{},v2:{}};
    const a=measure(await autoChart(m,o,undefined,1),ids,m);
    const b=measure(await autoChart(m,o),ids,m);
    report.anchors+=ids.length;
    report[b.kept>a.kept?'improved':b.kept<a.kept?'declined':'unchanged']++;
    for(const k of Object.keys(a)){
      report.v1[k]=(report.v1[k]||0)+a[k];
      report.v2[k]=(report.v2[k]||0)+b[k];
    }
  }
}
for(const r of Object.values(totals)){
  for(const v of [r.v1,r.v2]){
    v.anchorPercent=+(100*v.kept/Math.max(1,r.anchors)).toFixed(2);
    v.jumpPercent=+(100*v.leaps/Math.max(1,v.primary)).toFixed(2);
  }
}
console.log(JSON.stringify({songs:songs.length,totals},null,2));
