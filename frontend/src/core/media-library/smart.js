// A local smart list persists a rule only. Resolve IDs against the current audio
// index so removing, relinking and retagging never leave stale member snapshots.
export const smartText = ['title','artist','album','genre','tags','folder','codec'];
const text = value => String(value ?? '').normalize('NFKC').toLowerCase().trim();
const collator = new Intl.Collator(undefined,{numeric:true,sensitivity:'base'});

export function smartRule(input) {
  if(!input || input.version!==1)return null;
  const {field,order,direction}=input;
  if(!['added','title','artist','album','duration','c','last'].includes(order))return null;
  if(!['asc','desc'].includes(direction))return null;
  const rule={version:1,field,order,direction,liked:input.liked===true};
  if(smartText.includes(field)){
    if(typeof input.value!=='string'||input.value.length>180||!text(input.value))return null;
    rule.value=input.value.trim();
    rule.compare=input.compare==='exact'?'exact':'contains';
  }else if(field==='duration'||field==='c'){
    if(!['min','max'].includes(input.compare)||!Number.isSafeInteger(input.value)||input.value<0)return null;
    rule.value=input.value;rule.compare=input.compare;
  }else if(field==='favorites')rule.liked=true;
  else return null;
  return rule;
}

function smartFilter(rule,favs,stats){
  const match=text(rule.value);
  return row=>{
    if(rule.liked&&!favs.has(row.id))return false;
    if(rule.field==='favorites')return true;
    if(rule.field==='duration'||rule.field==='c'){
      const n=rule.field==='c'?stats[row.id]?.c||0:row.duration;
      return Number.isFinite(n)&&(rule.compare==='min'?n>=rule.value:n<=rule.value);
    }
    const value=text(row[rule.field]);
    if(rule.compare==='contains')return value.includes(match);
    if(rule.field==='tags')return value.split(/[,;]/).some(x=>x.trim()===match);
    return value===match;
  };
}

export function smartCount(input,library,favs,stats){
  const rule=smartRule(input);
  if(!rule)return 0;
  const accept=smartFilter(rule,favs,stats);
  let count=0;
  for(const row of library)if(accept(row))count++;
  return count;
}

export function smartItems(input,library,favs,stats){
  const rule=smartRule(input);
  if(!rule)return [];
  const get=rule.order==='c'||rule.order==='last'
    ? row=>stats[row.id]?.[rule.order]||0
    : row=>row[rule.order]??'';
  const sign=rule.direction==='asc'?1:-1;
  return library.filter(smartFilter(rule,favs,stats)).sort((a,b)=>{
    const aa=get(a),bb=get(b);
    const d=typeof aa==='number'&&typeof bb==='number'?aa-bb:collator.compare(aa,bb);
    return sign*d || (a.id===b.id?0:a.id<b.id?-1:1);
  });
}
