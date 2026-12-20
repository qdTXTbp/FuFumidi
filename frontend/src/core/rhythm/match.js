import { digest, decodeScore } from './score.js';
import { chartHash, adapt, autoChart, chartIssues } from './chart.js';
import { officialMidi, LIBRARY } from './repertoire.js';
import { officialChart } from './official.js';
import { get } from './archive.js';
import { validateReplay, Playback } from './session.js';

const catalog=new Map();
export async function findLocalMidi(key) {
  const original=await get('songs',key);
  if(original)return original;
  const embedded=await get('assets',key.split('.')[0]);
  if(embedded)return embedded;
  for(const song of LIBRARY) {
    if(!catalog.has(song.id)){
      const bytes=officialMidi(song.id);
      catalog.set(song.id,await digest(bytes)+'.0');
    }
    if(catalog.get(song.id)===key)return officialMidi(song.id);
  }
}
export async function loadMedia(assets=[]) {
  const entries=[];
  for(const info of assets) {
    const data=await get('assets',info.hash);
    if(data)entries.push({info,data});
  }
  return entries;
}
// A shared replay is just input data. Reconstruct the score from local content;
// never accept tallies, chart data, script, device paths or achievements from it.
export async function matchReplay(value,library={}) {
  const replay=validateReplay(value);
  const {options,musicKey}=replay;
  const official=LIBRARY.find(x=>x.id===replay.origin);
  const bytes=official?officialMidi(official.id):await findLocalMidi(musicKey);
  if(!bytes)throw Error('needMidi');
  const music=await decodeScore(bytes,{title:official?.title||replay.title,
    sequence:Number(musicKey.split('.')[1]),manualBpm:replay.manualBpm});
  if(music.key!==musicKey)throw Error('mismatch');
  const candidates=[];
  if(official)candidates.push({chart:officialChart(music,official.id,options.mode,options)});
  else if(replay.origin==='auto')candidates.push({chart:await autoChart(music,options)});
  else{
    const preserved=await get('assets','chart:'+replay.hash);
    if(preserved)candidates.push(preserved);
    for(const item of [...(library.drafts||[]),...(library.packs||[])]){
      if(item.chart.musicKey===musicKey&&item.chart.mode===options.mode)candidates.push(item);
      for(const prior of item.history||[]){
        if(prior.chart.musicKey===musicKey&&prior.chart.mode===options.mode)candidates.push(prior);
      }
    }
  }
  for(const candidate of candidates){
    let chart;
    try{chart=adapt(candidate.chart,options);}catch{continue;}
    if(chartIssues(chart,music).length||await chartHash(chart)!==replay.hash)continue;
    const summary=new Playback(music,chart,replay).result();
    return {music,bytes,chart,original:candidate.chart,hash:replay.hash,replay,summary,official,options,assets:candidate.assets||[]};
  }
  throw Error('mismatch');
}
