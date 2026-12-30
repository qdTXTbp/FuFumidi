// Keep rules local. Resolve IDs against the current audio index so removing,
// relinking and retagging never leave stale member snapshots.
export const smartText=['title','artist','album','genre','tags','folder','codec'];
export const smartLimit=4;
const text=value=>String(value??'').normalize('NFKC').toLowerCase().trim();
const collator=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'});
const numeric=['duration','c','year','sampleRate','bits','channels','trackNumber'];

function predicate(input) {
  if(!input || typeof input!=='object')return null;
  const {field,compare,value}=input;
  if(smartText.includes(field)){
    if(typeof value!=='string'||value.length>180||!text(value))return null;
    if(compare!=null&&!['contains','exact'].includes(compare))return null;
    return {field,value:value.trim(),compare:compare||'contains'};
  }
  if(numeric.includes(field)){
    if(!['min','max','exact'].includes(compare)||!Number.isSafeInteger(value)||value<0)return null;
    return {field,compare,value};
  }
  return field==='favorites'?{field}:null;
}

export function smartRule(input) {
  if(!input || ![1,2].includes(input.version))return null;
  const {order,direction}=input;
  if(!['added','title','artist','album','last',...numeric].includes(order))return null;
  if(!['asc','desc'].includes(direction))return null;
  const rows=input.version===1?[input]:input.conditions;
  if(!Array.isArray(rows)||!rows.length||rows.length>smartLimit)return null;
  const conditions=Array.from(rows,predicate);
  if(conditions.some(row=>!row))return null;
  const favorite=conditions.some(row=>row.field==='favorites');
  // Single rules remain readable by the existing player. An explicit
  // favorites condition inside an OR group is not a global intersection.
  if(conditions.length===1)return {version:1,...conditions[0],order,direction,liked:favorite||input.liked===true};
  if(!['all','any'].includes(input.match))return null;
  return {version:2,conditions,match:input.match,order,direction,liked:!favorite&&input.liked===true};
}

function compile({field,value,compare},favs,stats) {
  if(field==='favorites')return row=>favs.has(row.id);
  if(numeric.includes(field))return row=>{
    const raw=field==='c'?stats[row.id]?.c||0:row[field];
    // Unknown bit depths and dates should not be grouped with small values.
    const n=Number(raw);
    if(raw==null||raw===''||!Number.isFinite(n)||(n<=0&&field!=='c'&&field!=='duration'))return false;
    return compare==='min'?n>=value:compare==='max'?n<=value:n===value;
  };
  const needle=text(value);
  return row=>{
    const label=text(row[field]);
    if(compare==='contains')return label.includes(needle);
    if(field==='tags')return label.split(/[,;、]/).some(x=>x.trim()===needle);
    return label===needle;
  };
}

function smartFilter(rule,favs,stats){
  const filters=(rule.conditions||[rule]).map(condition=>compile(condition,favs,stats));
  return row=>{
    if(rule.liked&&!favs.has(row.id))return false;
    if(filters.length===1)return filters[0](row);
    return rule.match==='any'?filters.some(check=>check(row)):filters.every(check=>check(row));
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
