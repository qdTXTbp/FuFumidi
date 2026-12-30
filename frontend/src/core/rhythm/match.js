import { mapRecording } from './recording-map.js';
import { decodeScore } from './score.js';
import { chartHash, adapt, autoChart, chartIssues } from './chart.js';
import { readSelection, builtInByKey } from './repertoire.js';
import { get, readStage } from './archive.js';
import { validateReplay, Playback } from './session.js';

export async function findLocalMidi(key) {
  const song=builtInByKey(key);
  return song?readSelection(song.id):await get('songs',key)||await get('assets',key.split('.')[0]);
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
export async function matchReplay(value,library={},localRevision) {
  if(value?.options?.lanes!==6)throw Error('badReplay');
  const replay=validateReplay(value);
  const {options,musicKey}=replay;
  const official=replay.origin==='auto'?builtInByKey(musicKey):null;
  const bytes=official?await readSelection(official.id):await findLocalMidi(musicKey);
  if(!bytes)throw Error('needMidi');
  let music=await decodeScore(bytes,{title:official?.title||replay.title,
    sequence:Number(musicKey.split('.')[1]),manualBpm:replay.manualBpm});
  if(!official && music.key!==musicKey) {
    const local=await get('metadata',musicKey);
    if(local?.recording)music=await mapRecording(music,local.recording);
  }
  if(music.key!==musicKey)throw Error('mismatch');
  const candidates=[];
  if(replay.origin==='auto'){
    if(replay.version!==1&&replay.version!==2)throw Error('badReplay');
    const chart=await autoChart(music,options,undefined,replay.version);
    if(chart.version!==replay.version)throw Error('badReplay');
    if(official)chart.scene=official.scene;
    candidates.push({chart});
  }
  else{
    const preserved=await readStage(replay.hash,localRevision);
    if(preserved)candidates.push(preserved);
    for(const item of [...(library.drafts||[]),...(library.packs||[])]){
      if(item.chart?.lanes===6&&item.chart.musicKey===musicKey&&item.chart.mode===options.mode)candidates.push(item);
      for(const prior of item.history||[]){
        if(prior.chart?.lanes===6&&prior.chart.musicKey===musicKey&&prior.chart.mode===options.mode)candidates.push(prior);
      }
    }
  }
  for(const candidate of candidates){
    if(candidate.chart?.lanes!==6)continue;
    let chart;
    try{chart=adapt(candidate.chart,options);}catch{continue;}
    if(chartIssues(chart,music).length||await chartHash(chart)!==replay.hash)continue;
    const summary=new Playback(music,chart,replay).result();
    return {music,bytes,chart,original:candidate.chart,hash:replay.hash,replay,summary,official,options,assets:candidate.assets||[]};
  }
  throw Error('mismatch');
}
