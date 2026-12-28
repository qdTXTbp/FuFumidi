// Work and character aliases are lookup keys, never a download authority.
// Keep the selected registry id, publisher and language attached to each file.
export const games = [
  ['genshin','原神','genshin impact genshin genshinimpact 原神 げんしん'],
  ['starrail','崩坏：星穹铁道','hsr 崩铁 崩鐵 星铁 星鐵 崩坏星穹铁道 崩壞星穹鐵道 崩壊スターレイル honkai star rail starrail'],
  ['honkai3','崩坏3','崩三 崩坏三 崩壞3 崩壊3rd 崩坏3rd 崩壞三 honkai impact 3rd hi3'],
  ['zzz','绝区零','绝区零 絕區零 ゼンレスゾーンゼロ zzz zenless zone zero'],
];
const priority = ['芙宁娜','流萤','琪亚娜','铃','胡桃','三月七','丽塔','朱鸢','纳西妲','卡芙卡','雷电将军','知更鸟','昔涟','八重神子','甘雨','流浪者','哥伦比娅','丝柯克'];
const langKeys = {中文:'中文 中配 国语 普通话 Chinese mandarin zh cn',日语:'日语 日配 日本語 japanese ja jp',英语:'英语 英配 英文 English en',韩语:'韩语 韩配 韩文 한국어 korean ko kr'};
const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().trim();
const languages=new Map(Object.values(langKeys).flatMap(names=>
  names.split(/\s+/u).map(key=>[normalize(key),names])));
const compact = value => normalize(value).replace(/[\s·•・_+\-:！!,，「」“”【】()[\]、./]/gu,'');
const gameMap = new Map(games.flatMap(([id,name]) => [[id,id],[compact(name),id]]));
export function gameId(work) {
  const key=compact(work);
  return gameMap.get(key) || (key.startsWith('星穹铁道') || key.startsWith('崩坏星穹铁道') ? 'starrail'
    : key.startsWith('原神') ? 'genshin' : key.startsWith('绝区零') ? 'zzz' : key.startsWith('崩三') ? 'honkai3' : '');
}
export function matchesWork(work, filter) {
  if (!filter || filter==='all') return true;
  return filter==='hoyo' ? !!gameId(work) : work===filter;
}

export function makeVoiceIndex(aliases) {
  const dictionaries = new Map();
  for (const [id,name,other] of games) {
    const keys = new Map();
    for (const [zh,names] of Object.entries(aliases[id]||{})) {
      const words=[zh,...names];
      for (const variant of words) {
        const key=compact(variant);
        if (!key) continue;
        if (zh===variant || !keys.has(key)) keys.set(key,words);
      }
    }
    dictionaries.set(id,{keys,work:[name,id,other,'米哈游 米哈遊 mihoyo hoyoverse']});
  }
  return function index(work, name, lang, ...extra) {
    const d=dictionaries.get(gameId(work));
    const aliases=d?.keys.get(compact(name)) || [];
    const langs=String(lang || '').split(/[·、/,\s]+/gu).map(k=>languages.get(normalize(k))||k);
    const words=[work,name,...(d?.work || []),...aliases,lang,...langs,...extra].filter(Boolean);
    const raw=normalize(words.join(' '));
    return {raw,compact:words.map(compact).join(' ')};
  };
}

export function voiceFilter(query) {
  const parts=normalize(query).split(/\s+/u).map(compact).filter(Boolean);
  const checks=parts.map(part=>{
    // Short aliases such as Ei, CN and EN must not hit part of a word.
    if (/^[a-z0-9]{1,3}$/.test(part) && /[a-z]/.test(part)) {
      const word=new RegExp('(?:^|[^a-z0-9])'+part+'(?:$|[^a-z0-9])','u');
      return index=>word.test(index.raw);
    }
    return index=>index.compact.includes(part);
  });
  return index=>checks.every(matches=>matches(index));
}

// Only combine language variants from the same series, character, upstream
// and sample rate. Leave different versions and one-off models independent.
export function voiceCards(items, selected={}) {
  const buckets=new Map();
  for (const item of items) {
    const familyId=gameId(item.family);
    const group=familyId && item.character && item.source && item.kind==='voice'
      ? JSON.stringify([item.family,item.character,item.source,item.sr,item.version]) : item.id;
    let key=group;
    if (buckets.get(group)?.some(row=>row.lang===item.lang)) key=item.id;
    if (!buckets.has(key)) buckets.set(key,[]);
    buckets.get(key).push(item);
  }
  return [...buckets.entries()].map(([key,variants])=>{
    const item=variants.find(v=>v.id===selected[key]) || variants.find(v=>v.state==='ready') ||
        variants.find(v=>v.lang==='中文') || variants[0];
    const rank=priority.indexOf(item.character);
    return {key,variants,item,rank:item.kind==='asset' ? -1 :
      rank<0 ? priority.length : rank};
  }).sort((a,b)=>a.rank-b.rank);
}
