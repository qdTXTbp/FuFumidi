// Keep exact start/end ticks for playback. These values only control the
// printed rhythm. Do not lengthen short notes in the MIDI to tidy the page.
const values=[];
for(let level=-2;level<=5;level++){
  const beats=2**-level;
  for(const dotted of [false,true])values.push({level,dotted,duration:beats*(dotted?1.5:1)});
}
export function figure(beats) {
  let best=values[0],error=Infinity;
  for(const option of values){
    const d=Math.abs(beats-option.duration);
    if(d<error){error=d;best=option;}
  }
  return best;
}

export function rhythmicColumns(list,m,tpb) {
  const columns=[];
  let through=m.start;
  const gap=(start,end)=>{
    if(end-start<tpb*.105)return;
    // A full measure has its own rest. In a partial bar split silence at beats.
    if(start===m.start&&end===m.end){
      columns.push({at:start,end,items:[],full:true});
      return;
    }
    const beat=tpb*4/m.den;
    for(let k=0;k<48 && end-start>=tpb*.105;k++){
      const next=m.start+(Math.floor((start-m.start)/beat+1e-6)+1)*beat;
      const stop=k===47?end:Math.min(next,end);
      if(stop<=start)break;
      columns.push({at:start,end:stop,items:[]});
      start=stop;
    }
  };
  for(const e of list) {
    const {at,n}=e;
    gap(through,at);
    let column=columns.at(-1);
    if(!column||column.at!==at){
      column={at,end:m.end,items:[]};
      columns.push(column);
    }
    column.items.push(e);
    column.end=Math.min(column.end,n.end);
    through=Math.max(through,n.end);
  }
  gap(through,m.end);
  const pulse=tpb*4/m.den, group=pulse*(m.num>=6&&m.num%3===0&&m.den>=8?3:1);
  for(let i=0;i<columns.length;i++){
    const c=columns[i], next=columns[i+1]?.at??m.end;
    c.beat=Math.floor((c.at-m.start+.001)/group);
    c.value=figure((Math.min(c.end,next)-c.at)/tpb);
  }
  // Exact, equally spaced triplets only. No guessing from a single short note.
  for(let i=0;i+2<columns.length;i++){
    const a=columns[i],b=columns[i+1],c=columns[i+2];
    const span=(columns[i+3]?.at??m.end)-a.at;
    if(![.5,1,2].some(q=>Math.abs(q*tpb-span)<=1.5))continue;
    if(Math.abs(b.at-a.at-span/3)>1||Math.abs(c.at-b.at-span/3)>1)continue;
    for(const col of [a,b,c]){
      col.triplet=a.at;col.beat='t'+a.at;
      col.value=figure(span/2/tpb);
    }
    i+=2;
  }
  return columns;
}

const sharp=['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'];
const flat=['C','D♭','D','E♭','E','F','G♭','G','A♭','A','B♭','B'];
// Only name complete, unambiguous simultaneous triads or seventh chords.
// Do not label passing notes, bare fifths or unrelated overlapping voices.
const chords = new Map([['0,4,7',''],['0,3,7','m'],['0,3,6','dim'],['0,4,7,10','7'],
  ['0,4,7,11','maj7'],['0,3,7,10','m7'],['0,3,6,10','m7♭5']]);
export function chordLabel(items,sf) {
  const pcs=[...new Set(items.map(e=>e.n.midi%12))];
  if(pcs.length<3||pcs.length>4)return '';
  const names=sf<0?flat:sharp;
  for(const root of pcs){
    const intervals=pcs.map(n=>(n-root+12)%12).sort((a,b)=>a-b).join(',');
    const suffix=chords.get(intervals);
    if(suffix==null)continue;
    const bass=items.at(-1).n.midi%12;
    return names[root]+suffix+(bass===root?'':'/'+names[bass]);
  }
  return '';
}

// Use one horizontal time axis across all staves, including inserted rests.
// Mix measured duration and a minimum character advance for readable grace notes.
export function placeColumns(rows,m,left,right,cell) {
  const ticks=new Set();
  for(const row of rows)for(const c of row)ticks.add(c.at);
  const ordered=[...ticks].sort((a,b)=>a-b);
  const step=(right-left)/(ordered.length+.3);
  const padding=Math.min(step*.6,cell*.64);
  const inner=right-left-padding;
  const positions=new Map();
  for(let i=0;i<ordered.length;i++){
    const tick=ordered[i];
    const f=(tick-m.start)/m.length;
    const x=left+padding+inner*(.65*i/ordered.length+.35*f);
    positions.set(tick,Math.round(x));
  }
  for(const row of rows)for(const col of row)col.x=col.full?Math.round((left+right)/2):positions.get(col.at);
}
