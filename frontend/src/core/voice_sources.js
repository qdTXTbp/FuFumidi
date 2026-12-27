export const pageSize=6;
const fold=value=>String(value??'').normalize('NFKC').toLowerCase().trim();
const compact=value=>fold(value).replace(/[\s._\-·]+/gu,'');
const versionKey=value=>compact(value).replace(/\+/gu,'plus');
const variants=value=>String(value||'').split(/[\/,，、;；|]+/u).map(x=>x.trim()).filter(Boolean);

export function validSourceURL(url) {
  if(typeof url!=='string'||!/^https?:\/\//iu.test(url)||/[\s\u0000-\u001f\\]/u.test(url))return false;
  try{
    const parsed=new URL(url);
    return Boolean(parsed.hostname&&!parsed.username&&!parsed.password);
  }catch{return false;}
}

// Compute normalized text once for the catalog. Keep the actual source row
// for the download slot, including opaque package IDs and exact source URLs.
export function indexVoiceSources(rows,kindLabels={}) {
  const versions=new Map();
  const items=[];
  for(const row of rows||[]){
    if(!row?.name)continue;
    const keys=[];
    for(const value of variants(row.version)){
      const key=versionKey(value);
      if(!key)continue;
      if(!versions.has(key))versions.set(key,value);
      keys.push(key);
    }
    const fields=[row.name,row.keywords,row.source,row.lang,row.version,row.license,row.kind,
      kindLabels[row.kind],row.pack,...keys];
    items.push({row,keys,search:fields.map(compact).join(' '),link:validSourceURL(row.url)});
  }
  const choices=[...versions].map(([key,label])=>({key,label})).sort((a,b)=>a.key.localeCompare(b.key,'en',{numeric:true}));
  return {items,versions:choices};
}

export function voiceSourcePage(index,{query='',kind='',version='',page=1}={}) {
  const words=fold(query).split(/\s+/u).map(compact).filter(Boolean);
  const selected=versionKey(version);
  const matches=index.items.filter(item=>
    (!kind||item.row.kind===kind) &&
    (!selected||item.keys.includes(selected)) &&
    words.every(term=>item.search.includes(term)||item.keys.includes(versionKey(term))));
  const total=matches.length;
  const pages=Math.max(1,Math.ceil(total/pageSize));
  const current=Math.max(1,Math.min(pages,Math.trunc(Number(page))||1));
  const start=(current-1)*pageSize;
  return {current,pages,total,rows:matches.slice(start,start+pageSize)};
}
