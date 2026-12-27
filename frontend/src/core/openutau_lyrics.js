// A '+' must continue a sung syllable through touching note boundaries.
// Resolve a chain backwards so that a breath or an isolated '+' cannot act
// as the parent, even if notes were pasted out of order.
export function canExtendLyric(notes,note) {
  if(!note||!notes?.length)return false;
  const sorted=notes.slice().sort((a,b)=>a.startBeat-b.startBeat);
  let index=sorted.findIndex(n=>n===note || n.id!=null && n.id===note.id);
  while(index>0){
    const prev=sorted[index-1], lyric=String(prev.lyric||'').trim();
    if(!lyric||['AP','SP'].includes(lyric)||Math.abs(prev.startBeat+prev.durBeat-sorted[index].startBeat)>1e-6)return false;
    if(!lyric.startsWith('+'))return true;
    index--;
  }
  return false;
}

export function starterVowel(language) {
  return language==='zh'?'啊':language==='ja'?'あ':language==='ko'?'아':'a';
}

export function singingMark(text) {
  return /^(?:\+[~*]?|AP|SP)$/.test(String(text||'').trim());
}

// Keep breath, silence and tied notes intact even in character mode.
// Negative lookarounds prevent AP within HAPPY and SP within SPRING.
export function splitSingingMarks(text) {
  return String(text||'').split(/(\+[~*]?|(?<![A-Za-z])(?:AP|SP)(?![A-Za-z]))/u).filter(Boolean);
}
