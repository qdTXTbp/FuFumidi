// A string belongs to a sounding note up to its actual release. Resolve this in
// the worker once, so seeking backwards or exporting a page cannot change a fret.
const tunings = {
  guitar: [64,59,55,50,45,40],
  bass: [43,38,33,28]
};
const names = ['C','C♯','D','E♭','E','F','F♯','G','A♭','A','B♭','B'];

export function tuningFor(mode, options = {}) {
  const open = tunings[mode];
  if (!open) return null;
  const capo = mode === 'guitar' ? Math.min(12,Math.max(0,options.capo|0)) : 0;
  const base = open.map((m,i) => m - (options.tuning === 'down' ? 2 :
    options.tuning === 'drop' && i === open.length-1 ? 2 : 0));
  return {
    base, capo, strings:base.map(n=>n+capo), frets:24-capo,
    names:base.map((n,i) => i === 0 && mode === 'guitar' ? names[n%12].toLowerCase() : names[n%12]),
    position:options.position === 'low' ? 2 : options.position === 'high' ? 10 : 5,
    fold:options.fold !== false
  };
}

// A chord is a matching over <=64 string subsets. The actual pitch always
// outranks proximity, which in turn outranks string order for equal frets.
export function tabChord(notes,strings,{held=0,position=5,fold=true,frets=24}={}) {
  const result=notes.map(n=>({index:-1,label:'M'+n.midi}));
  const choices = new Array(strings.length);
  const seen = new Map();
  const states = new Map([[held,{cost:0}]]);
  for(let i=0;i<notes.length;i++) {
    const midi=notes[i].midi,count=seen.get(midi)||0;
    if(count>=strings.length) continue;
    seen.set(midi,count+1);
    let j=0;
    for(let index=0;index<strings.length;index++) {
      if(held & (1<<index)) continue;
      const raw=midi-strings[index];
      const shift=raw<0?12*Math.ceil(-raw/12):raw>frets?-12*Math.ceil((raw-frets)/12):0;
      if(shift && (!fold || Math.abs(shift)>24)) continue;
      const fret=raw+shift;
      const penalty=(shift?2200+Math.abs(shift)*4:0)+(fret?Math.abs(fret-position)*3:position>7?18:2)
        +Math.abs(index-Math.min(i,strings.length-1))*(notes.length>1?2:.1);
      choices[j++]={index,fret,shift,penalty};
    }
    if(!j)continue;
    for(const [mask,prev] of [...states]){
      for(let k=0;k<j;k++){
        const choice=choices[k],bit=1<<choice.index;
        if(mask&bit)continue;
        const cost=prev.cost+choice.penalty-20000;
        if(cost<(states.get(mask|bit)?.cost??0))states.set(mask|bit,{i,prev,cost,choice});
      }
    }
  }
  let winner=states.get(held);
  for(const s of states.values())if(s.cost<winner.cost)winner=s;
  for(let node=winner;node.choice;node=node.prev){
    const {index,fret,shift}=node.choice;
    result[node.i]={index,fret,shift,label:(shift>0?'↑':shift<0?'↓':'').repeat(Math.abs(shift)/12)+fret};
  }
  return result;
}

export function planFrets(notes,tab,tpb,auto=true) {
  const {strings}=tab;
  const assigned=new Int8Array(notes.length).fill(-1);
  const until=new Float64Array(strings.length);
  let position=tab.position, last=-Infinity;
  for(let i=0;i<notes.length;) {
    const start=notes[i].start;
    if(start-last>=tpb*2)position=tab.position;
    let end=i+1, held=0;
    while(end<notes.length && notes[end].start===start)end++;
    for(let s=0;s<until.length;s++)if(until[s]>start)held|=1<<s;
    const group=tabChord(notes.slice(i,end),strings,{held,position,fold:tab.fold,frets:tab.frets});
    let sum=0,n=0;
    for(let k=0;k<group.length;k++){
      const {index,fret}=group[k];
      if(index<0)continue;
      assigned[i+k]=index;
      until[index]=notes[i+k].end;
      if(fret){sum+=fret;n++;}
    }
    if(auto && n)position=Math.round(sum/n);
    i=end;
    last=start;
  }
  return assigned;
}

export function readFret(tab,index,midi) {
  if(index<0)return {index,label:'M'+midi,shift:0};
  const raw=midi-tab.strings[index];
  const shift=raw<0?12*Math.ceil(-raw/12):raw>tab.frets?-12*Math.ceil((raw-tab.frets)/12):0;
  return {index,label:String(raw+shift),shift};
}
