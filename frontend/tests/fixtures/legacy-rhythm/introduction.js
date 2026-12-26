import { decodeScore } from '../../../src/core/rhythm/score.js';
import { makePack } from '../../../src/core/rhythm/package.js';
import { officialMidi } from './repertoire.js';
import { officialChart } from './official.js';

// This offline example uses the same export/installation path as repository levels.
export async function introduction(){
  const bytes=officialMidi('post');
  const music=await decodeScore(bytes,{title:'邮船夜航'});
  const src=officialChart(music,'post','story');
  const chart={...src,title:music.title,author:'FuFumidi',source:'custom',scene:'night',
    description:'跟随三连拍划桨，在码头回应船笛。',goal:72,
    targets:src.targets.map(t=>({...t,lane:3-t.lane})),events:src.events.map(e=>e.type==='scene'?{...e,value:'night'}:e)};
  return makePack({chart,bytes,music,id:'night-packet',kind:'light',rights:true,credit:'FuFumidi'});
}
