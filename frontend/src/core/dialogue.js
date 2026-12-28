// A line owns its last successful take. Changing the active speaker prepares
// the next render and does not invalidate other speakers in the same scene.
export const lineLimit = 100;
export const textLimit = 300;
export const modelNames = {v2:'V2',v2Pro:'V2 Pro',v2ProPlus:'V2 Pro Plus',v4:'V4',v5dev:'V5 Dev',v5turbo:'V5 Turbo'};
export const usesSteps = version => ['v4','v5dev','v5turbo'].includes(version);
export const defaultSteps = version => version==='v5turbo' ? 4 : 32;
export const referenceValid = ref => !!ref?.key && Number.isFinite(ref.durationMs)
  && ref.durationMs>=3000 && ref.durationMs<=10000;

export function languageOf(value) {
  const name=String(value||'').trim().toLowerCase().split(/[-_]/)[0];
  if (['yue','粤语','粵語','cantonese'].includes(name)) return 'yue';
  if (['ja','jp','日文','日语','日本語','japanese'].includes(name)) return 'ja';
  if (['ko','kr','韩文','韩语','한국어','korean'].includes(name)) return 'ko';
  if (['en','英文','英语','english'].includes(name)) return 'en';
  return name==='auto' ? 'auto' : 'zh';
}

// Prefer punctuation or whitespace for long unbroken input. Keep the IPC
// length limit in UTF-16 units without cutting through a surrogate pair.
function fitLine(text,out) {
  while(text.length>textLimit && out.length<=lineLimit) {
    let n=textLimit;
    while(n>textLimit/2 && !/[，,；;：:\s]/u.test(text[n-1])) n--;
    if(n<=textLimit/2) n=textLimit;
    if(/[\uD800-\uDBFF]/u.test(text[n-1])) n--;
    out.push(text.slice(0,n).trim());
    text=text.slice(n).trim();
  }
  if(text) out.push(text);
}

export function splitDialogue(text,bySentence=false) {
  const result=[];
  for (const raw of String(text).split(/\r\n?|\n/u)) {
    const line=raw.trim();
    if(!line)continue;
    if(!bySentence) fitLine(line,result);
    else {
      const re=/(?:[。？！!?…]+|\.+(?=\s|$))[”’」』】"']*/gu;
      let first=0;
      for(const match of line.matchAll(re)){
        const end=match.index+match[0].length;
        fitLine(line.slice(first,end).trim(),result);
        first=end;
        if(result.length>lineLimit) break;
      }
      fitLine(line.slice(first).trim(),result);
    }
    if(result.length>lineLimit) break;
  }
  if(result.length>lineLimit)throw new RangeError('LINE_LIMIT');
  return result;
}

export function takeFor(row) {
  return row.take?.text===row.text.trim() ? row.take : null;
}

// Never use the generated cache filename as a project or track title.
export function dialogueTrackName(label, selected) {
  const preview = (selected[0]?.text || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/gu,' ')
    .replace(/\s+/gu,' ').trim().replace(/[。，、.！!?？…\s]+$/u,'');
  const chars=Array.from(preview);
  return (chars.length ? label+' · '+chars.slice(0,16).join('')+(chars.length>16?'…':'') : label)+'.wav';
}

export function selectionOf(rows,gapMs) {
  const selected=rows.filter(row=>row.checked && row.text.trim());
  const ready=selected.map(takeFor).filter(Boolean);
  const canSave=ready.length>0 && ready.length===selected.length &&
    Number.isInteger(gapMs) && gapMs>=0 && gapMs<=5000;
  return {selected, count:ready.length, canSave, keys:canSave ? ready.map(x=>x.key) : [],
    durationMs:canSave ? ready.reduce((n,t)=>n+t.durationMs,0)+(ready.length-1)*gapMs : 0};
}

// Every request has distinct line IDs. A late progress event from a
// cancelled job must never replace a take in a newer run.
export function dialogueBatch(rows,nonce,speaker,language) {
  if(!rows.length || rows.length>lineLimit) throw new RangeError('LINE_LIMIT');
  const lines=rows.map(({text},i)=>({id:nonce+'_'+i,text:text.trim()}));
  if(lines.some(x=>!x.text || x.text.length>textLimit)) throw new RangeError('LINE_LENGTH');
  const pending=new Map(lines.map(({id,text},i)=>[id,{row:rows[i],text}]));
  const completed=new Set();
  function accept(item) {
    const target=pending.get(item?.id);
    if(!target || typeof item.key!=='string' || !item.key || !Number.isFinite(item.durationMs) || item.durationMs<=0 ||
       target.text!==target.row.text.trim()) return null;
    const {row,text}=target;
    const discard=row.take?.key;
    row.take={key:item.key,durationMs:item.durationMs,speaker,language,text};
    pending.delete(item.id);
    completed.add(item.key);
    return {discard:discard===item.key ? undefined : discard};
  }
  return {lines,pending,completed,accept};
}
