import {onBeforeUnmount,onDeactivated,shallowRef,nextTick} from 'vue';
import {isFileDrag, watchFileOffer} from '../../core/creation/file-drop.js';
import {pointerDrag} from '../../core/direct-manipulation.js';

// A gesture owns the viewport, not the rendered slice. Store only IDs; geometry
// is sampled again after each edge scroll and on pointer release.
export function restoreFocus(el,fallback){
  // Reordering can detach a focused row and leave shortcuts on document.body.
  nextTick(()=>{
    const target=el?.isConnected&&el!==el.ownerDocument.body?el:fallback;
    if(target?.isConnected&&target.ownerDocument.activeElement===target.ownerDocument.body)
      target.focus({preventScroll:true});
  });
}

export function audioDrag({start,hit,commit,reset,hold}){
  const preview=shallowRef(null);
  let frame=0,timer=0,last=0,heldUntil=0;
  function clear(){
    clearTimeout(timer);cancelAnimationFrame(frame);
    frame=0;last=0;preview.value=null;reset?.();
  }
  function sample(s){
    const {x,y,root,view,payload}=s;
    const el=root.ownerDocument.elementFromPoint(x,y);
    const active=hit(el,s)||{};
    const dx=x>view.innerWidth-220?-202:14;
    preview.value={...active,source:payload.id,text:active.text||payload.text,
      style:{left:Math.max(5,Math.min(x+dx,view.innerWidth-208))+'px',top:Math.max(5,Math.min(y+12,view.innerHeight-44))+'px'}};
    return active;
  }
  function scroll(now){
    const s=drag.state;
    if(!s?.moved)return;
    const el=s.root.ownerDocument.elementFromPoint(s.x,s.y)?.closest('[data-audio-scroll]');
    if(el){
      const box=el.getBoundingClientRect();
      const rim=Math.min(44,box.height*.25);
      const dy=Math.max(0,rim-box.bottom+s.y)-Math.max(0,rim+box.top-s.y);
      if(dy){
        const distance=Math.sign(dy)*Math.max(1,Math.round(Math.min(40,now-last)*(dy/rim)**2*1.05));
        el.scrollTop+=distance;
        sample(s);
      }
    }
    last=now;frame=requestAnimationFrame(scroll);
  }
  const drag=pointerDrag({
    capture:false,
    start(e,s){
      const data=start(e,s);
      if(!data)return false;
      heldUntil=0;
      if(hold&&s.kind==='touch'){
        timer=setTimeout(()=>{
          if(s!==drag.state||s.moved)return;
          heldUntil=performance.now()+850;
          drag.cancel('hold');hold(data);
        },430);
      }
      return {...data,focus:e.target.closest('[tabindex],button')};
    },
    move(e,s){
      clearTimeout(timer);
      if(s.kind==='touch'&&!s.payload.handle){drag.cancel('scroll');return;}
      sample(s);
      if(!frame){last=performance.now();frame=requestAnimationFrame(scroll);}
    },
    tap:clear,cancel:clear,
    commit(e,s){
      try{commit(sample(s),s.payload);}
      finally{restoreFocus(s.payload.focus,s.root);clear();}
    },
  });
  onBeforeUnmount(()=>drag.cancel());onDeactivated(()=>drag.cancel());
  return {drag,preview,held:()=>performance.now()<heldUntil};
}

export function beforeRow(el,y){
  const box=el.getBoundingClientRect();
  return y<box.top+box.height*.5;
}

export function historyKeys(e,audio){
  const redo=e.key.toLowerCase()==='y'||e.shiftKey;
  if(!(e.metaKey||e.ctrlKey)||e.altKey||!['z','y'].includes(e.key.toLowerCase())||
     e.target.closest('input,textarea,select,[contenteditable=true]'))return;
  e.preventDefault();e.stopPropagation();audio.undoList(redo);restoreFocus(e.target,e.currentTarget);
}

export function allowFiles(e, clear){
  if(!isFileDrag(e.dataTransfer))return false;
  if(clear)watchFileOffer(e,clear);
  e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect='copy';
  return true;
}
