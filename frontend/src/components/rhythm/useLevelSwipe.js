import {nextTick, onBeforeUnmount, ref, watch} from 'vue';
import {pointerDrag} from '../../core/direct-manipulation.js';
import {levelOf} from '../../core/rhythm/difficulty.js';

export function useLevelSwipe(r) {
  const preview=ref(null);
  const available=()=>r.active&&!r.run&&!r.loading&&!r.o.rawNotes;
  const reset=()=>{preview.value=null;};
  const drag=pointerDrag({
    capture:false,
    start(e) {
      if(!available()) return false;
      const hit=e.target.closest('[data-level],[data-band]');
      if(!hit)return false;
      const band=!hit.hasAttribute('data-level');
      const options=[...e.currentTarget.querySelectorAll(band?'[data-band]':'[data-level]')];
      const i=options.indexOf(hit);
      const width=band?e.currentTarget.clientWidth/options.length:hit.getBoundingClientRect().width;
      return {band,options,i,width:Math.max(24,width)};
    },
    move(e,s){
      const {band,options,i,width}=s.payload;
      if(Math.abs(s.dx)<Math.max(10,Math.abs(s.dy)))return reset();
      const at=document.elementFromPoint(s.x,s.y)?.closest(band?'[data-band]':'[data-level]');
      const raw=options.includes(at)?options.indexOf(at):i+Math.round(s.dx/width);
      const end=options[Math.max(0,Math.min(options.length-1,raw))];
      const target=band?end.dataset.rank:end.dataset.level;
      preview.value=target?Number(target):null;
    },
    commit(e,s){
      if(available()&&preview.value)r.o.level=String(preview.value);
      reset();
    },cancel:reset,
  });
  function arrow(e) {
    if(e.ctrlKey||e.metaKey||e.altKey||!available())return;
    const delta={ArrowLeft:-1,ArrowRight:1,ArrowDown:1,ArrowUp:-1}[e.key];
    if(!delta)return;
    e.preventDefault();e.stopPropagation();
    const target=Number(e.target.closest('[data-level]')?.dataset.level)||levelOf(r.o.level);
    const n=Math.min(15,Math.max(1,target+delta));
    r.o.level=String(n);
    const root=e.currentTarget;
    nextTick(()=>root.querySelector('[data-level="'+n+'"]')?.focus({preventScroll:true}));
  }
  const clear=()=>drag.cancel('view');
  watch([available,()=>r.tab,()=>r.music?.key],clear);
  onBeforeUnmount(clear);
  return {drag,arrow,preview,clear};
}
