import { LIBRARY } from './repertoire.js';
import { MODES } from '../../../src/core/rhythm/score.js';

export function voyage(profile={}) {
  const pairs=new Set(profile.pairs||[]);
  const ways=LIBRARY.map(s=>MODES.filter(m=>pairs.has(s.id+'/'+m)));
  const main=ways.filter(w=>w.length).length;
  const all=ways.reduce((n,w)=>n+w.length,0);
  const regions=[0,1,2,3].map(i=>{
    const works=ways.slice(3*i,3*i+3);
    return {count:works.filter(v=>v.length).length,opened:works.some(v=>v.length===4),
      complete:(profile.bonus||[]).includes(i)};
  });
  const endings=[];
  if(main===12)endings.push('homecoming');
  if(main===12&&profile.paths?.includes('mirror'))endings.push('moonlight');
  if(all===48)endings.push('curtain');
  return {main,all,ways,regions,endings,paths:profile.paths||[],bonus:profile.bonus||[]};
}
export function award(previous={},source,summary){
  if(!source||!summary.cleared||summary.category!=='voyage')return previous;
  const {mode,id}=source;
  const entry=LIBRARY.find(song=>song.id===id);
  if(!entry||!MODES.includes(mode))return previous;
  const pairs=new Set(previous.pairs||[]),paths=new Set(previous.paths||[]),bonus=new Set(previous.bonus||[]);
  if(source.hidden){
    if(!voyage(previous).regions[entry.area].opened)return previous;
    bonus.add(entry.area);
  }else{
    pairs.add(id+'/'+mode);
    for(const edge of summary.choices||[])if(edge.pass)paths.add(edge.route);
  }
  return {pairs:[...pairs],paths:[...paths],bonus:[...bonus]};
}
